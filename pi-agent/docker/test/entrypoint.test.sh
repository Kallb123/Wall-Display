#!/usr/bin/env bash
# Tests for docker/entrypoint.sh, run against a built image: test/entrypoint.test.sh IMAGE
#
# Each case starts a throwaway container as root, makes fake device nodes inside it (so the host needs no hardware
# and no root), and runs the entrypoint on a command that prints who it ended up as. Needs only Docker.
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "usage: $0 IMAGE" >&2
  exit 2
fi
image=$1

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

passed=0
failed=0
ok() {
  printf 'ok - %s\n' "$1"
  passed=$((passed + 1))
}
not_ok() {
  printf 'not ok - %s\n' "$1"
  failed=$((failed + 1))
}
assert_eq() { # name expected actual
  if [[ $2 == "$3" ]]; then
    ok "$1"
  else
    not_ok "$1 (expected '$2', got '$3')"
  fi
}

# What the agent's process is, as the entrypoint's command sees it.
# shellcheck disable=SC2016 # Expanded by the shell inside the container, not here.
report='echo "uid=$(id -u)"; echo "gid=$(id -g)"; echo "groups=$(id -G)"; grep -E "^(CapInh|CapPrm|CapEff|CapBnd|CapAmb|NoNewPrivs):" /proc/self/status'

# Fake nodes, made as root inside the container: a light sensor in group 997, a UART in group 20 with serial0
# pointing at it (as on a Pi), a CEC node in group 44, and a node in the root group.
nodes='touch /dev/i2c-1 /dev/ttyAMA0 /dev/cec0 /dev/gpiochip9
chgrp 997 /dev/i2c-1; chgrp 20 /dev/ttyAMA0; chgrp 44 /dev/cec0
ln -s ttyAMA0 /dev/serial0'

# run_entrypoint CONFIG_FILE [docker run options...]: output of the report, and the entrypoint's own line on stderr
# in $tmp/stderr.
run_entrypoint() {
  local config=$1
  shift
  docker run --rm --entrypoint sh -v "$config:/config/agent.yaml:ro" "$@" "$image" \
    -c "$nodes
exec wallcal-entrypoint sh -c '$report'" 2>"$tmp/stderr"
}

field() { # NAME OUTPUT: the value of a name=value or "Name:<tab>value" line
  sed -n -e "s/^$1=//p" -e "s/^$1:[[:space:]]*//p" <<<"$2"
}

# A config that uses the UART through /dev/serial0 and the light sensor on bus 1, and no GPIO or CEC.
good=$tmp/good.yaml
cat >"$good" <<'YAML'
display_id: ci
mqtt:
  host: broker.example
sensors:
  button: false
  presence: true
  light: true
presence:
  inputs:
    - id: mmwave
      type: ld2410_uart
      device: /dev/serial0
light:
  bus: 1
screen:
  backend: black
YAML

bad=$tmp/bad.yaml
printf 'display_id: Not_OK\n' >"$bad"

# 1. The groups of the nodes the config uses, and nothing else.
out=$(run_entrypoint "$good")
assert_eq "drops to uid 10001" 10001 "$(field uid "$out")"
assert_eq "drops to gid 10001" 10001 "$(field gid "$out")"
assert_eq "gives the groups of the nodes the config uses, and not the CEC one" "20 997" \
  "$(tr ' ' '\n' <<<"$(field groups "$out")" | grep -vx 10001 | sort -n | paste -sd' ')"
assert_eq "gives no group it doesn't need" "" "$(tr ' ' '\n' <<<"$(field groups "$out")" | grep -x 44 || true)"
for cap in CapInh CapPrm CapEff CapAmb CapBnd; do
  assert_eq "$cap is empty" 0000000000000000 "$(field "$cap" "$out")"
done
assert_eq "no-new-privs is on" 1 "$(field NoNewPrivs "$out")"
if grep -q 'with groups' "$tmp/stderr" && grep -q '/dev/ttyAMA0' "$tmp/stderr"; then
  ok "says which groups and nodes it used, with serial0 resolved"
else
  not_ok "says which groups and nodes it used ($(cat "$tmp/stderr"))"
fi

# 2. A bad config: the agent will wait for a fix, so every candidate node's group is given.
out=$(run_entrypoint "$bad")
assert_eq "a bad config gives the groups of every candidate node" "20 44 997" \
  "$(tr ' ' '\n' <<<"$(field groups "$out")" | grep -vx 10001 | sort -n | paste -sd' ')"
if grep -qi 'config\|error\|traceback' "$tmp/stderr"; then
  not_ok "keeps the config error out of its own output ($(cat "$tmp/stderr"))"
else
  ok "keeps the config error out of its own output"
fi

# 3. The root group is never handed out.
out=$(docker run --rm --entrypoint sh -v "$bad:/config/agent.yaml:ro" "$image" \
  -c "touch /dev/ttyUSB0 /dev/ttyUSB1; chgrp 55 /dev/ttyUSB1
exec wallcal-entrypoint sh -c '$report'" 2>/dev/null)
assert_eq "a node in the root group gives no group 0, and the others still count" "55" \
  "$(tr ' ' '\n' <<<"$(field groups "$out")" | grep -vx 10001 | paste -sd' ')"

# 4. With only what Compose leaves the container: SETUID and SETGID, no-new-privileges, nothing else.
out=$(docker run --rm --cap-drop ALL --cap-add SETUID --cap-add SETGID --security-opt no-new-privileges \
  --read-only --tmpfs /tmp -v "$good:/config/agent.yaml:ro" "$image" sh -c "$report" 2>"$tmp/stderr")
assert_eq "with only SETUID and SETGID it still drops to 10001" 10001 "$(field uid "$out")"
for cap in CapInh CapPrm CapEff CapAmb; do
  assert_eq "with only SETUID and SETGID, $cap is empty" 0000000000000000 "$(field "$cap" "$out")"
done
assert_eq "with only SETUID and SETGID, no-new-privs is on" 1 "$(field NoNewPrivs "$out")"

# 5. Started as another user: the command runs as given.
out=$(docker run --rm --user 10001:10001 "$image" sh -c "$report" 2>"$tmp/stderr")
assert_eq "--user runs the command as given" 10001 "$(field uid "$out")"
if [[ -s $tmp/stderr ]]; then
  not_ok "--user prints nothing of its own ($(cat "$tmp/stderr"))"
else
  ok "--user prints nothing of its own"
fi

# 6. WALLCAL_RUN_UID and WALLCAL_RUN_GID choose who to drop to.
out=$(docker run --rm -e WALLCAL_RUN_UID=10002 -e WALLCAL_RUN_GID=10003 "$image" sh -c "$report" 2>/dev/null)
assert_eq "WALLCAL_RUN_UID is used" 10002 "$(field uid "$out")"
assert_eq "WALLCAL_RUN_GID is used" 10003 "$(field gid "$out")"

printf '%d passed, %d failed\n' "$passed" "$failed"
[[ $failed -eq 0 ]]
