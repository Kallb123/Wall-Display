#!/usr/bin/env bash
# Installs the Wall Display power meter on a Raspberry Pi 5: the script and a systemd service. Run it with sudo on the
# Pi, with the overlay file system off. kiosk/setup.sh runs it for you. See pi/power-meter/README.md.
#
# Hidden test hook (not in --help): --target DIR prefixes every path with DIR and skips everything that needs root or a
# real system (root check, the overlay check, systemctl).
set -euo pipefail

SRC_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

TARGET=''
UNINSTALL=0

usage() {
  cat <<'USAGE'
Usage:
  sudo ./install.sh
  sudo ./install.sh --uninstall
  ./install.sh --help

Installs /usr/local/bin/wallcal-power-meter and the wallcal-power-meter service, and starts it.
Run it with the overlay file system off, or none of it survives a reboot.

--uninstall  stops and removes the service and the script.
USAGE
}

step() { printf '==> %s\n' "$1"; }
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
  in_target && return 0
  [[ $EUID -eq 0 ]] || fail "run it with sudo"
  # With the overlay on, every change goes to RAM and is gone after a reboot.
  if [[ $(findmnt -n -o FSTYPE / 2>/dev/null) == overlay ]]; then
    fail "the overlay file system is on, so nothing installed now would survive a reboot. Turn it off (sudo raspi-config, Performance Options, Overlay File System), reboot, run this again, then turn it back on."
  fi
}

main() {
  parse_args "$@"
  preflight
  if ((UNINSTALL)); then
    step "Removing the power meter"
    run_system systemctl disable --now wallcal-power-meter.service || true
    rm -f "$(path /etc/systemd/system/wallcal-power-meter.service)" "$(path /usr/local/bin/wallcal-power-meter)"
    run_system systemctl daemon-reload
    return 0
  fi
  step "Installing the power meter"
  install -D -m 0755 "$SRC_DIR/wallcal-power-meter" "$(path /usr/local/bin/wallcal-power-meter)"
  install -D -m 0644 "$SRC_DIR/wallcal-power-meter.service" "$(path /etc/systemd/system/wallcal-power-meter.service)"
  run_system systemctl daemon-reload
  run_system systemctl enable wallcal-power-meter.service
  run_system systemctl restart wallcal-power-meter.service
  printf 'Power meter installed. See its figure with: cat /run/wallcal-power-meter/status\n'
}

main "$@"
