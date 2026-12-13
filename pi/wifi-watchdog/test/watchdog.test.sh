#!/usr/bin/env bash
# Tests for wallcal-wifi-watchdog and install.sh. Needs no root, network or NetworkManager: ip, ping, nmcli, systemctl
# and modprobe are fake scripts that log their calls, and the time is set by the test.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
src=$(dirname "$here")
watchdog=$src/wallcal-wifi-watchdog

tmp=$(mktemp -d)
trap 'rm -rf "${tmp:?}"' EXIT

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
    not_ok "$1"
    printf '  expected: %s\n  actual:   %s\n' "$2" "$3"
  fi
}
assert_contains() { # name haystack needle
  if [[ $2 == *"$3"* ]]; then
    ok "$1"
  else
    not_ok "$1"
    printf '  expected to find: %s\n  in: %s\n' "$3" "$2"
  fi
}

# The fakes. Each logs its command line to calls, and reads how to behave from files in ctl/.
bin=$tmp/bin
ctl=$tmp/ctl
mkdir -p "$bin" "$ctl"
fake() { # name body
  printf '#!/usr/bin/env bash\necho "%s $*" >>"%s/calls"\n%s\n' "$1" "$tmp" "$2" >"$bin/$1"
  chmod 755 "$bin/$1"
}
fake ip "cat '$ctl/route' 2>/dev/null || true"
fake ping "[[ -e '$ctl/online' ]]"
fake nmcli "case \"\$*\" in
  '-t -f TYPE connection show') cat '$ctl/types' 2>/dev/null || true ;;
  '-t -f DEVICE,STATE device') cat '$ctl/devices' 2>/dev/null || true ;;
  '-t -f ACTIVE,SSID device wifi list ifname wlan0 --rescan no') cat '$ctl/networks' 2>/dev/null || true ;;
esac"
fake systemctl 'exit 0'
fake modprobe 'exit 0'

# A fresh Pi: the router at 192.168.0.1, a Wi-Fi connection, wlan0 disconnected, up for an hour, brcmfmac loaded.
reset() {
  rm -rf "${tmp:?}/state" "${tmp:?}/sys" "${tmp:?}/calls"
  rm -f "${ctl:?}"/*
  mkdir -p "$tmp/state" "$tmp/sys/brcmfmac"
  echo 'default via 192.168.0.1 dev wlan0 proto dhcp src 192.168.0.40 metric 600' >"$ctl/route"
  printf '802-3-ethernet\n802-11-wireless\nloopback\n' >"$ctl/types"
  printf 'wlan0:disconnected\neth0:unavailable\nlo:connected (externally)\n' >"$ctl/devices"
  echo '3600.12 7000.00' >"$tmp/uptime"
}
online() { touch "$ctl/online"; }
offline() { rm -f "$ctl/online"; }

OUT='' RC=0
# Runs one check at the given time, in seconds from the start of the test.
at() { # seconds [VAR=value...]
  local t=$1
  shift
  : >"$tmp/calls"
  RC=0
  OUT=$(env PATH="$bin:$PATH" WALLCAL_WIFI_TEST_NOW="$((1000000 + t))" WALLCAL_WIFI_STATE_DIR="$tmp/state" \
    WALLCAL_WIFI_UPTIME_PATH="$tmp/uptime" WALLCAL_WIFI_SYS_MODULE="$tmp/sys" WALLCAL_WIFI_SETTLE_SECONDS=0 \
    "$@" "$watchdog" --once 2>&1) || RC=$?
}
# The calls that change something: not the route, the pings or nmcli's read-only questions.
calls() { grep -v -E '^(ip|ping|nmcli -t) ' "$tmp/calls" || true; }
value() { sed -n "s/^$1=//p" "$tmp/state/status"; }
RECONNECT=$'nmcli radio wifi on\nnmcli device connect wlan0'

# 1. Online: nothing happens, and the state says so.
reset
online
at 0
assert_eq "online: exits 0" 0 "$RC"
assert_eq "online: logs nothing" "" "$OUT"
assert_eq "online: no step" "" "$(calls)"
assert_eq "online: no actions" 0 "$(value actions)"
assert_eq "online: last action none" none "$(value last_action)"
assert_contains "online: pings the default gateway" "$(cat "$tmp/calls")" "ping -n -q -c 3 -i 0.5 -W 2 192.168.0.1"

# 1b. The network's name is in the state, read at every check, with nmcli's escapes taken off.
reset
online
printf 'no:Neighbours\nyes:Home\\:2.4\\\\G\nno:Other\n' >"$ctl/networks"
at 0
assert_eq "ssid: the active network, unescaped" 'Home:2.4\G' "$(value ssid)"
printf 'no:Neighbours\n' >"$ctl/networks"
at 30
assert_eq "ssid: empty when on none" "" "$(value ssid)"
printf 'yes:Bad\tName\n' >"$ctl/networks"
at 60
assert_eq "ssid: control characters dropped" "BadName" "$(value ssid)"

# 2. The whole ladder, with the chip hung.
reset
offline
at 0
assert_contains "offline: says so" "$OUT" "Offline: no reply from 192.168.0.1"
assert_eq "offline: offline_since is now" 1000000 "$(value offline_since)"
assert_eq "offline: no step yet" "" "$(calls)"
at 170
assert_eq "offline 170s: still waiting" "" "$(calls)"
at 180
assert_eq "offline 180s: reconnects" "$RECONNECT" "$(calls)"
assert_eq "after reconnect: one action" 1 "$(value actions)"
assert_eq "after reconnect: last action" reconnect "$(value last_action)"
assert_eq "after reconnect: last action time" 1000180 "$(value last_action_at)"
at 270
assert_eq "90s after a step: waits" "" "$(calls)"
at 300
assert_eq "120s after a step: restarts NetworkManager" "systemctl restart NetworkManager" "$(calls)"
printf 'wlan0:unavailable\n' >"$ctl/devices"
mkdir -p "$tmp/sys/brcmfmac_wcc"
at 420
assert_eq "chip unavailable: reloads the driver, vendor module first" \
  $'modprobe -r brcmfmac_wcc\nmodprobe -r brcmfmac\nmodprobe brcmfmac' "$(calls)"
assert_contains "chip unavailable: logged" "$OUT" "wlan0 is unavailable, so the chip has hung"
assert_eq "after reload: three actions" 3 "$(value actions)"
at 540
assert_eq "last resort: reboots" "systemctl reboot" "$(calls)"
assert_eq "after reboot: four actions" 4 "$(value actions)"
assert_eq "after reboot: last action" reboot "$(value last_action)"

# 3. Back online after a step counts a recovery; back online on its own doesn't.
reset
offline
at 0
at 180
online
at 200
assert_contains "recovered: logged with the step" "$OUT" "Back online after 200s (the last step taken was reconnect)"
assert_eq "recovered: one recovery" 1 "$(value recoveries)"
assert_eq "recovered: when" 1000200 "$(value last_recovered_at)"
assert_eq "recovered: offline_since cleared" "" "$(value offline_since)"
assert_eq "recovered: step back to 0" 0 "$(value step)"
offline
at 300
online
at 330
assert_contains "blip: back on its own" "$OUT" "Back online after 30s, on its own"
assert_eq "blip: still one recovery" 1 "$(value recoveries)"
assert_eq "blip: actions unchanged" 1 "$(value actions)"
offline
at 400
at 580
assert_eq "next outage: starts from the first step" "$RECONNECT" "$(calls)"
assert_eq "counts carry on" 2 "$(value actions)"

# 4. A chip that isn't hung: the driver step is skipped, and not counted.
reset
offline
at 0
at 180
at 300
at 420
assert_eq "chip not hung: no driver reload" "" "$(calls)"
assert_contains "chip not hung: logged" "$OUT" "wlan0 is disconnected, not hung, so not reloading the driver"
assert_eq "chip not hung: not an action" 2 "$(value actions)"
at 540
assert_eq "reboot follows the skipped step" "systemctl reboot" "$(calls)"

# 5. A missing interface counts as hung.
reset
offline
: >"$ctl/devices"
at 0
at 180
at 300
at 420
assert_contains "missing wlan0: reloads the driver" "$(calls)" "modprobe brcmfmac"
assert_contains "missing wlan0: logged" "$OUT" "wlan0 is missing"

# 5b. No brcmfmac loaded (the on-board Wi-Fi turned off, a USB dongle instead): nothing to reload.
reset
offline
rm -r "$tmp/sys/brcmfmac"
printf 'wlan0:unavailable\n' >"$ctl/devices"
at 0
at 180
at 300
at 420
assert_eq "no brcmfmac: no driver reload" "" "$(calls)"
assert_contains "no brcmfmac: says why" "$OUT" "brcmfmac isn't loaded"

# 6. No reboot on a Pi that has only just booted, nor with WALLCAL_WIFI_REBOOT=no; the ladder starts again later.
reset
offline
echo '600.5 1000.0' >"$tmp/uptime"
at 0
at 180
at 300
at 420
at 540
assert_eq "short uptime: no reboot" "" "$(calls)"
assert_contains "short uptime: says why" "$OUT" "the Pi has only been up 600s (less than 1800s)"
assert_eq "short uptime: ladder reset" 0 "$(value step)"
at 1000
assert_eq "retry: not before 600s" "" "$(calls)"
at 1140
assert_eq "retry: starts again from reconnect" "$RECONNECT" "$(calls)"

reset
offline
for t in 0 180 300 420 540; do at "$t" WALLCAL_WIFI_REBOOT=no; done
assert_eq "reboot off: no reboot" "" "$(calls)"
assert_contains "reboot off: says so" "$OUT" "rebooting is turned off"

# 7. No default route is offline; a set target is pinged instead of the gateway.
reset
: >"$ctl/route"
at 0
assert_contains "no route: offline" "$OUT" "Offline: no default route"
reset
online
at 0 WALLCAL_WIFI_TARGET=192.168.0.23
assert_contains "target: pinged" "$(cat "$tmp/calls")" "ping -n -q -c 3 -i 0.5 -W 2 192.168.0.23"

# 8. No Wi-Fi connection (Ethernet only): it notices the outage but does nothing.
reset
offline
printf '802-3-ethernet\n' >"$ctl/types"
at 0
at 600
assert_eq "no Wi-Fi: no steps" "" "$(calls)"
assert_contains "no Wi-Fi: says so" "$OUT" "no Wi-Fi connection"

# 9. Settings are checked; a damaged state file is ignored, key by key.
reset
at 0 WALLCAL_WIFI_STEP_SECONDS=soon
assert_eq "bad number: exits 2" 2 "$RC"
assert_contains "bad number: named" "$OUT" "WALLCAL_WIFI_STEP_SECONDS"
at 0 WALLCAL_WIFI_REBOOT=maybe
assert_eq "bad reboot setting: exits 2" 2 "$RC"
at 0 'WALLCAL_WIFI_INTERFACE=wlan0;reboot'
assert_eq "bad interface: exits 2" 2 "$RC"
# shellcheck disable=SC2016 # the $( ) is meant to reach the file as text
printf 'actions=$(reboot)\nstep=99\nlast_action=rm\noffline_since=abc\nrecoveries=4\n' >"$tmp/state/status"
online
at 0
assert_eq "damaged state: bad count dropped" 0 "$(value actions)"
assert_eq "damaged state: bad step dropped" 0 "$(value step)"
assert_eq "damaged state: bad action dropped" none "$(value last_action)"
assert_eq "damaged state: good value kept" 4 "$(value recoveries)"
RC=0
OUT=$(WALLCAL_WIFI_STATE_DIR="$tmp/state" "$watchdog" --status) || RC=$?
assert_contains "--status prints the state" "$OUT" "recoveries=4"
RC=0
"$watchdog" --bogus >/dev/null 2>&1 || RC=$?
assert_eq "unknown option: exits 2" 2 "$RC"

# 10. install.sh into a scratch tree.
target=$tmp/target
RC=0
OUT=$("$src/install.sh" --target "$target" 2>&1) || RC=$?
assert_eq "install: exits 0" 0 "$RC"
assert_contains "install: tells NetworkManager to keep retrying" "$OUT" "keep retrying"
assert_eq "install: script is executable" 755 "$(stat -c %a "$target/usr/local/bin/wallcal-wifi-watchdog")"
assert_eq "install: unit installed" "$(cat "$src/wallcal-wifi-watchdog.service")" \
  "$(cat "$target/etc/systemd/system/wallcal-wifi-watchdog.service")"
assert_eq "install: settings file written" "$(cat "$src/wallcal-wifi-watchdog.default")" \
  "$(cat "$target/etc/default/wallcal-wifi-watchdog")"
echo 'WALLCAL_WIFI_REBOOT=no' >"$target/etc/default/wallcal-wifi-watchdog"
"$src/install.sh" --target "$target" >/dev/null 2>&1
assert_eq "install: a re-run keeps the settings" "WALLCAL_WIFI_REBOOT=no" "$(cat "$target/etc/default/wallcal-wifi-watchdog")"
"$src/install.sh" --target "$target" --uninstall >/dev/null 2>&1
assert_eq "uninstall: removes the script and the unit" "" \
  "$(find "$target/usr/local/bin" "$target/etc/systemd/system" -name 'wallcal*')"
assert_eq "uninstall: keeps the settings" "WALLCAL_WIFI_REBOOT=no" "$(cat "$target/etc/default/wallcal-wifi-watchdog")"
RC=0
"$src/install.sh" --frobnicate >/dev/null 2>&1 || RC=$?
assert_eq "install: unknown option exits 2" 2 "$RC"

# 11. The unit keeps the state in RAM, through restarts.
unit=$(cat "$src/wallcal-wifi-watchdog.service")
assert_contains "unit: RuntimeDirectory" "$unit" "RuntimeDirectory=wallcal-wifi-watchdog"
assert_contains "unit: kept through restarts" "$unit" "RuntimeDirectoryPreserve=yes"
assert_contains "unit: reads the settings" "$unit" "EnvironmentFile=-/etc/default/wallcal-wifi-watchdog"

printf '# %d passed, %d failed\n' "$passed" "$failed"
((failed == 0))
