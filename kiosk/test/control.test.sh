#!/usr/bin/env bash
# Tests for wallcal-kiosk-control. Needs no root or systemd: systemctl and logger are fakes that log their calls, and
# every path is moved into a scratch folder.
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
CONTROL=$(cd "$HERE/.." && pwd)/bin/wallcal-kiosk-control

WORK=$(mktemp -d)
trap 'rm -rf "${WORK:?}"' EXIT

PASS=0
FAIL=0
ok() { PASS=$((PASS + 1)); echo "ok - $1"; }
not_ok() { FAIL=$((FAIL + 1)); echo "not ok - $1"; [[ -z ${2:-} ]] || echo "    $2"; }
assert_eq() { # name expected actual
  if [[ $2 == "$3" ]]; then ok "$1"; else not_ok "$1" "expected [$2], got [$3]"; fi
}
assert_true() { # name command...
  local name=$1
  shift
  if "$@" >/dev/null 2>&1; then ok "$name"; else not_ok "$name" "failed: $*"; fi
}
assert_contains() { # name file text
  if grep -qF -- "$3" "$2"; then ok "$1"; else not_ok "$1" "no [$3] in $2"; fi
}

BIN=$WORK/bin
mkdir -p "$BIN"
for name in systemctl logger; do
  printf '#!/usr/bin/env bash\necho "%s $*" >>"%s/calls"\n' "$name" "$WORK" >"$BIN/$name"
  chmod 755 "$BIN/$name"
done
# A fake loginctl with the sessions in $WORK/sessions, one "id tty" a line (none unless a test writes some).
cat >"$BIN/loginctl" <<EOF
#!/usr/bin/env bash
echo "loginctl \$*" >>"$WORK/calls"
sessions="$WORK/sessions"
case \$1 in
  list-sessions) [[ -f \$sessions ]] && awk '{print \$1 " 1000 kiosk seat0"}' "\$sessions" ;;
  show-session) [[ -f \$sessions ]] && awk -v id="\$2" '\$1 == id {print \$2}' "\$sessions" ;;
esac
exit 0
EOF
chmod 755 "$BIN/loginctl"

STATE=$WORK/run/wallcal-kiosk
REQUESTS=$WORK/run/wallcal-kiosk-control
DROPINS=$WORK/run/systemd/system/getty@tty1.service.d
DROPIN=$DROPINS/zz-wallcal-console.conf
RC=0
OUT=''
control() {
  : >"$WORK/calls"
  RC=0
  OUT=$(env PATH="$BIN:$PATH" WALLCAL_KIOSK_STATE_DIR="$STATE" WALLCAL_KIOSK_CONTROL_DIR="$REQUESTS" \
    WALLCAL_KIOSK_DROPIN_DIR="$DROPINS" "$CONTROL" "$@" 2>"$WORK/err") || RC=$?
}
systemctl_calls() { grep '^systemctl ' "$WORK/calls" || true; }
reset() {
  rm -rf "${WORK:?}/run" "${WORK:?}/sessions"
  mkdir -p "$REQUESTS"
}
loginctl_ends() { grep '^loginctl terminate-session' "$WORK/calls" || true; }
RESTART=$'systemctl daemon-reload\nsystemctl restart getty@tty1.service'

# 1. Usage
reset
control
assert_eq "no argument exits 2" 2 "$RC"
control frobnicate
assert_eq "an unknown argument exits 2" 2 "$RC"
control console kiosk
assert_eq "two arguments exit 2" 2 "$RC"
control --help
assert_eq "--help exits 0" 0 "$RC"
assert_eq "--help changes nothing" "" "$(systemctl_calls)"

# 2. The kiosk by default
control status
assert_eq "status is kiosk on a fresh boot" kiosk "$OUT"

# 3. To the console
control console
assert_eq "console exits 0" 0 "$RC"
assert_eq "status is console" console "$(env WALLCAL_KIOSK_STATE_DIR="$STATE" "$CONTROL" status)"
assert_true "the login hook's flag is there" test -e "$STATE/console"
assert_true "getty's drop-in clears ExecStart first" grep -qx 'ExecStart=' "$DROPIN"
assert_contains "getty asks for a login: no --autologin" "$DROPIN" "ExecStart=-/sbin/agetty --noclear --issue-file $STATE/issue %I \$TERM"
assert_eq "the drop-in has no --autologin" 0 "$(grep -c -- --autologin "$DROPIN" || true)"
assert_contains "the login prompt says how to get the kiosk back" "$STATE/issue" "sudo wallcal-kiosk-control kiosk"
assert_eq "getty is restarted after a reload" "$RESTART" "$(systemctl_calls)"
assert_contains "it says so in the journal" "$WORK/calls" "logger -t wallcal-kiosk -- control: stopping the kiosk"

# 4. Console again leaves whoever is logged in alone
control console
assert_eq "a second console exits 0" 0 "$RC"
assert_eq "a second console restarts nothing" "" "$(systemctl_calls)"

# 5. Back to the kiosk
control kiosk
assert_eq "kiosk exits 0" 0 "$RC"
assert_eq "status is kiosk again" kiosk "$(env WALLCAL_KIOSK_STATE_DIR="$STATE" "$CONTROL" status)"
assert_true "the flag is gone" test ! -e "$STATE/console"
assert_true "the drop-in is gone" test ! -e "$DROPIN"
assert_true "the issue file is gone" test ! -e "$STATE/issue"
assert_eq "getty is restarted, which starts the kiosk" "$RESTART" "$(systemctl_calls)"

# 6. Kiosk while the kiosk is on restarts it
control kiosk
assert_eq "kiosk on the kiosk restarts getty" "$RESTART" "$(systemctl_calls)"

# 7. Requests from the Pi agent
reset
control --request
assert_eq "no request exits 0" 0 "$RC"
assert_eq "no request does nothing" "" "$(systemctl_calls)"

echo console >"$REQUESTS/request"
control --request
assert_eq "a console request exits 0" 0 "$RC"
assert_true "a console request shows the console" test -e "$STATE/console"
assert_true "the request is deleted" test ! -e "$REQUESTS/request"

printf 'kiosk' >"$REQUESTS/request"
control --request
assert_true "a kiosk request, with no newline, brings the kiosk back" test ! -e "$STATE/console"
assert_true "that request is deleted too" test ! -e "$REQUESTS/request"

for bad in wall CONSOLE '' 'consolex' 'kiosk please'; do
  printf '%s\n' "$bad" >"$REQUESTS/request"
  control --request
  assert_eq "a [$bad] request exits 0" 0 "$RC"
  assert_eq "a [$bad] request does nothing" "" "$(systemctl_calls)"
  assert_true "a [$bad] request is deleted" test ! -e "$REQUESTS/request"
done
assert_contains "a bad request is logged" "$WORK/calls" "ignoring a request that isn't console or kiosk"

# A link is never followed, even to a file that says console.
echo console >"$WORK/elsewhere"
ln -s "$WORK/elsewhere" "$REQUESTS/request"
control --request
assert_eq "a link request does nothing" "" "$(systemctl_calls)"
assert_true "the link is deleted" test ! -L "$REQUESTS/request"
assert_true "the file it pointed at is left alone" test -f "$WORK/elsewhere"

mkdir "$REQUESTS/request"
control --request
assert_eq "a folder named request exits 0" 0 "$RC"
assert_eq "a folder named request does nothing" "" "$(systemctl_calls)"
assert_true "the folder is deleted, so the path unit stops" test ! -e "$REQUESTS/request"

# A request bigger than any word: only the start is read.
{ echo console; head -c 100000 /dev/zero; } >"$REQUESTS/request"
control --request
assert_true "a long request is read from its first line" test -e "$STATE/console"

# The kiosk's login session on tty1 is ended before getty restarts: restarting getty alone leaves labwc running.
reset
printf '3 tty1\n7 pts/0\n' >"$WORK/sessions"
control console
assert_eq "console ends the tty1 session and no other" "loginctl terminate-session 3" "$(loginctl_ends)"
assert_eq "the session is ended before getty restarts" "loginctl terminate-session 3" \
  "$(grep -E '^(loginctl terminate|systemctl)' "$WORK/calls" | head -n 1)"
assert_contains "it says so in the journal" "$WORK/calls" "ending session 3 on tty1"
control kiosk
assert_eq "kiosk ends the console login on tty1 too" "loginctl terminate-session 3" "$(loginctl_ends)"
rm -f "$WORK/sessions"
control kiosk
assert_eq "with no session on tty1 nothing is ended" "" "$(loginctl_ends)"

echo "# $PASS passed, $FAIL failed"
((FAIL == 0))
