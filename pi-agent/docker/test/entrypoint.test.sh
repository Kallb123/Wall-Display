#!/usr/bin/env bash
# Tests for docker/entrypoint.sh, run against built images: test/entrypoint.test.sh IMAGE [VISION_IMAGE]
#
# IMAGE is the agent's. VISION_IMAGE, if given, is the vision service's, and gets the cases for its own settings.
#
# Each case starts a throwaway container as root, makes fake device nodes inside it (so the host needs no hardware
# and no root), and runs the entrypoint on a command that prints who it ended up as. Needs only Docker.
set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 ]]; then
  echo "usage: $0 IMAGE [VISION_IMAGE]" >&2
  exit 2
fi
image=$1
vision_image=${2:-}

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

# The supplementary groups in OUTPUT, sorted, without the agent's own gid. The socket's group, 10003, is kept in: the
# agent image always gives it.
others() { # OUTPUT
  tr ' ' '\n' <<<"$(field groups "$1")" | grep -vx 10001 | sort -n | paste -sd' ' || true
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
assert_eq "gives the groups of the nodes the config uses, and the socket's, and not the CEC one" "20 997 10003" \
  "$(others "$out")"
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
assert_eq "a bad config gives the groups of every candidate node" "20 44 997 10003" "$(others "$out")"
if grep -qi 'config\|error\|traceback' "$tmp/stderr"; then
  not_ok "keeps the config error out of its own output ($(cat "$tmp/stderr"))"
else
  ok "keeps the config error out of its own output"
fi

# 3. The root group is never handed out.
out=$(docker run --rm --entrypoint sh -v "$bad:/config/agent.yaml:ro" "$image" \
  -c "touch /dev/ttyUSB0 /dev/ttyUSB1; chgrp 55 /dev/ttyUSB1
exec wallcal-entrypoint sh -c '$report'" 2>/dev/null)
assert_eq "a node in the root group gives no group 0, and the others still count" "55 10003" "$(others "$out")"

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

# 7. WALLCAL_EXTRA_GROUPS: always given, even with no node, and joined with the node groups without repeats.
out=$(run_entrypoint "$good" -e WALLCAL_EXTRA_GROUPS=777,20,0,00,888,777)
assert_eq "extra groups are given with the node groups, once each, and 0 is skipped" "20 777 888 997" "$(others "$out")"

out=$(docker run --rm -e WALLCAL_EXTRA_GROUPS=0 "$image" sh -c "$report" 2>/dev/null)
assert_eq "an extra group of only 0 gives nothing (not even root's)" "" "$(others "$out")"

out=$(docker run --rm -e WALLCAL_EXTRA_GROUPS= "$image" sh -c "$report" 2>/dev/null)
assert_eq "an empty WALLCAL_EXTRA_GROUPS is ignored" "" "$(others "$out")"

out=$(docker run --rm -e WALLCAL_EXTRA_GROUPS=044 "$image" sh -c "$report" 2>/dev/null)
assert_eq "leading zeros do not make another group" "44" "$(others "$out")"

for bad_groups in video 10003,video 44,,45 -5 '10 03'; do
  code=0
  docker run --rm -e "WALLCAL_EXTRA_GROUPS=$bad_groups" "$image" sh -c "$report" >"$tmp/stdout" 2>"$tmp/stderr" || code=$?
  assert_eq "WALLCAL_EXTRA_GROUPS='$bad_groups' is refused with exit 2" 2 "$code"
  if grep -q WALLCAL_EXTRA_GROUPS "$tmp/stderr" && [[ ! -s $tmp/stdout ]]; then
    ok "'$bad_groups' says which variable is wrong and starts nothing"
  else
    not_ok "'$bad_groups' says which variable is wrong and starts nothing ($(cat "$tmp/stderr"))"
  fi
done

# 8. WALLCAL_DEVICES: look at these nodes, and not at the config (here, one that would give other groups).
out=$(run_entrypoint "$good" -e 'WALLCAL_DEVICES=/dev/cec* /dev/nothing-here')
assert_eq "WALLCAL_DEVICES is used in place of the config" "44 10003" "$(others "$out")"

# 9. The vision image: its own user, the camera's group (whichever it is) and the socket's, and nothing else.
if [[ -n $vision_image ]]; then
  # CHOWN is only so the test can give its fake nodes their groups. The entrypoint drops it with everything else.
  vision_out=$(docker run --rm --entrypoint sh --cap-drop ALL --cap-add SETUID --cap-add SETGID --cap-add CHOWN \
    --security-opt no-new-privileges "$vision_image" \
    -c "touch /dev/video0 /dev/video1 /dev/i2c-1; chgrp 44 /dev/video0; chgrp 39 /dev/video1; chgrp 997 /dev/i2c-1
exec wallcal-entrypoint sh -c '$report'" 2>"$tmp/stderr")
  assert_eq "the vision image runs as uid 10002" 10002 "$(field uid "$vision_out")"
  assert_eq "the vision image runs as gid 10002" 10002 "$(field gid "$vision_out")"
  assert_eq "the vision image gets the groups of the cameras and the socket's, and no other node's" \
    "39 44 10003" "$(tr ' ' '\n' <<<"$(field groups "$vision_out")" | grep -vx 10002 | sort -n | paste -sd' ')"
  for cap in CapInh CapPrm CapEff CapAmb; do
    assert_eq "the vision image's $cap is empty" 0000000000000000 "$(field "$cap" "$vision_out")"
  done
  assert_eq "the vision image's no-new-privs is on" 1 "$(field NoNewPrivs "$vision_out")"

  # No camera at all: still starts, with the groups its camera would need once it is plugged in.
  vision_out=$(docker run --rm "$vision_image" sh -c "$report" 2>/dev/null)
  assert_eq "the vision image with no camera still gets the video and socket groups" "44 10003" \
    "$(tr ' ' '\n' <<<"$(field groups "$vision_out")" | grep -vx 10002 | sort -n | paste -sd' ')"

  # Compose's WALLCAL_VIDEO_GID replaces 44.
  vision_out=$(docker run --rm -e WALLCAL_EXTRA_GROUPS=10003,39 "$vision_image" sh -c "$report" 2>/dev/null)
  assert_eq "WALLCAL_EXTRA_GROUPS can name another video group" "39 10003" \
    "$(tr ' ' '\n' <<<"$(field groups "$vision_out")" | grep -vx 10002 | sort -n | paste -sd' ')"
fi

printf '%d passed, %d failed\n' "$passed" "$failed"
[[ $failed -eq 0 ]]
