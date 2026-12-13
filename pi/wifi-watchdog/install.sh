#!/usr/bin/env bash
# Installs the Wall Display Wi-Fi watchdog on a Raspberry Pi: the script, its settings file and a systemd service, and
# tells NetworkManager never to give up reconnecting the Wi-Fi. Run it with sudo on the Pi, with the overlay file
# system off. kiosk/setup.sh runs it for you. See pi/wifi-watchdog/README.md.
#
# Hidden test hook (not in --help): --target DIR prefixes every path with DIR and skips everything that needs root or a
# real system (root check, the overlay check, nmcli, systemctl).
set -euo pipefail

SRC_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

TARGET=''
UNINSTALL=0

usage() {
  cat <<'EOF'
Usage:
  sudo ./install.sh
  sudo ./install.sh --uninstall
  ./install.sh --help

Installs /usr/local/bin/wallcal-wifi-watchdog and the wallcal-wifi-watchdog service, writes
/etc/default/wallcal-wifi-watchdog if there is none, sets connection.autoconnect-retries 0
on every Wi-Fi connection so NetworkManager never stops retrying, and starts the service.
Run it with the overlay file system off, or none of it survives a reboot.

--uninstall  stops and removes the service and the script. It keeps the settings file.
EOF
}

step() { printf '==> %s\n' "$1"; }
warn() { printf 'install.sh: warning: %s\n' "$1" >&2; }
fail() {
  printf 'install.sh: %s\n' "$1" >&2
  exit 1
}

in_target() { [[ -n $TARGET ]]; }
run_system() {
  if in_target; then return 0; fi
  "$@"
}
path() { printf '%s%s' "$TARGET" "$1"; }

parse_args() {
  while (($#)); do
    case $1 in
      -h | --help)
        usage
        exit 0
        ;;
      --uninstall)
        UNINSTALL=1
        shift
        ;;
      --target)
        (($# >= 2)) || fail "--target needs a value"
        TARGET=${2%/}
        [[ -n $TARGET ]] || fail "--target must not be /"
        shift 2
        ;;
      *)
        printf "install.sh: unknown option: %s\nTry './install.sh --help' for usage.\n" "$1" >&2
        exit 2
        ;;
    esac
  done
}

preflight() {
  local f
  for f in wallcal-wifi-watchdog wallcal-wifi-watchdog.service wallcal-wifi-watchdog.default; do
    [[ -f $SRC_DIR/$f ]] || fail "missing $f in $SRC_DIR"
  done
  in_target && return 0
  [[ $EUID -eq 0 ]] || fail "run it with sudo"
  # With the overlay on, every change goes to RAM and is gone after a reboot.
  if [[ $(findmnt -n -o FSTYPE / 2>/dev/null) == overlay ]]; then
    fail "the overlay file system is on, so nothing installed now would survive a reboot. Turn it off (sudo raspi-config, Performance Options, Overlay File System), reboot, run this again, then turn it back on."
  fi
}

install_files() {
  step "Installing the Wi-Fi watchdog"
  install -D -m 0755 "$SRC_DIR/wallcal-wifi-watchdog" "$(path /usr/local/bin/wallcal-wifi-watchdog)"
  install -D -m 0644 "$SRC_DIR/wallcal-wifi-watchdog.service" "$(path /etc/systemd/system/wallcal-wifi-watchdog.service)"
  if [[ ! -e $(path /etc/default/wallcal-wifi-watchdog) ]]; then
    install -D -m 0644 "$SRC_DIR/wallcal-wifi-watchdog.default" "$(path /etc/default/wallcal-wifi-watchdog)"
  fi
}

# By default NetworkManager tries a connection four times and then stops until something changes, which on a Pi with
# no one at it can be never. 0 means it keeps trying.
never_give_up() {
  step "Telling NetworkManager to keep retrying the Wi-Fi"
  in_target && return 0
  if ! command -v nmcli >/dev/null; then
    warn "nmcli not found, so NetworkManager's retries are unchanged; see pi/wifi-watchdog/README.md"
    return 0
  fi
  local uuid type found=0
  while IFS=: read -r uuid type; do
    [[ $type == 802-11-wireless ]] || continue
    found=1
    nmcli connection modify "$uuid" connection.autoconnect-retries 0 ||
      warn "could not set autoconnect-retries on connection $uuid"
  done < <(nmcli -t -f UUID,TYPE connection show)
  ((found)) || warn "NetworkManager has no Wi-Fi connection yet. Once you add one, run this again."
}

start_service() {
  step "Starting the wallcal-wifi-watchdog service"
  run_system systemctl daemon-reload
  run_system systemctl enable wallcal-wifi-watchdog.service
  run_system systemctl restart wallcal-wifi-watchdog.service
}

uninstall() {
  step "Removing the Wi-Fi watchdog"
  run_system systemctl disable --now wallcal-wifi-watchdog.service || true
  rm -f "$(path /etc/systemd/system/wallcal-wifi-watchdog.service)" "$(path /usr/local/bin/wallcal-wifi-watchdog)"
  run_system systemctl daemon-reload
  printf 'Removed. The settings in /etc/default/wallcal-wifi-watchdog are kept.\n'
}

main() {
  parse_args "$@"
  preflight
  if ((UNINSTALL)); then
    uninstall
    return 0
  fi
  install_files
  never_give_up
  start_service
  printf 'Wi-Fi watchdog installed. Watch it with: journalctl -u wallcal-wifi-watchdog -f\n'
}

main "$@"
