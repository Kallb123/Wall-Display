#!/usr/bin/env bash
# Installs the wall-display kiosk on a Raspberry Pi: auto-login on tty1, labwc (or cage)
# and Chromium in kiosk mode, the kiosk's control (so the remote can switch tty1 to a console login and back), and the
# Wi-Fi watchdog and power meter from pi/. Run it with sudo on the Pi. See kiosk/README.md.
#
# Hidden test hook (not in --help): --target DIR prefixes every path with DIR and skips
# everything that needs root or a real system (root check, apt, usermod, chown, systemctl).
# The home directory is then always DIR/home/USER.
set -euo pipefail

SRC_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

DEFAULT_COMPOSITOR=labwc
DEFAULT_MODE=2560x1440
DEFAULT_ROTATE=0
HOOK_BEGIN='# >>> wallcal-kiosk >>>'
HOOK_END='# <<< wallcal-kiosk <<<'

URL=''
KIOSK_USER=''
COMPOSITOR=''
MODE=''
ROTATE=''
TARGET=''
WORK=''

usage() {
  cat <<'EOF'
Usage:
  sudo ./setup.sh --url URL [--user NAME] [--compositor labwc|cage] [--mode WxH[@R]|auto]
                    [--rotate 0|90|180|270]
  ./setup.sh --help

Options:
  --url URL          Display page to show, e.g. 'http://homeserver:8080/display?id=hallway'.
                     Required on the first run; later runs keep the saved value.
  --user NAME        Account that is logged in on tty1 and runs the kiosk.
                     Default: the user who ran sudo.
  --compositor NAME  labwc (default) or cage.
  --mode MODE        HDMI mode, WIDTHxHEIGHT or WIDTHxHEIGHT@RATE (default 2560x1440),
                     or 'auto' to keep the monitor's preferred mode.
  --rotate DEGREES   Turn the picture: 0 (default), 90, 180 or 270. Use 90 or 270 for a
                     panel mounted in portrait.

Options left out keep the values saved in /etc/wallcal-kiosk/kiosk.conf.
Quote the URL: it usually contains ? and &.
EOF
}

step() { printf '==> %s\n' "$1"; }
warn() { printf 'setup.sh: warning: %s\n' "$1" >&2; }
fail() { printf 'setup.sh: %s\n' "$1" >&2; exit 1; }
usage_error() {
  printf "setup.sh: %s\nTry './setup.sh --help' for usage.\n" "$1" >&2
  exit 2
}

# True when running against a scratch directory instead of the real system.
in_target() { [[ -n $TARGET ]]; }

# Runs a command that changes the real system; a no-op in --target mode.
run_system() {
  if in_target; then return 0; fi
  "$@"
}

# Maps a system path to where it really goes (the same path, or under --target).
path() { printf '%s%s' "$TARGET" "$1"; }

user_home() {
  if in_target; then
    printf '/home/%s' "$KIOSK_USER"
  else
    getent passwd "$KIOSK_USER" | cut -d: -f6
  fi
}

# Writes stdin to a file with the given mode, creating parent directories.
write_file() { install -D -m "$1" /dev/stdin "$2"; }

parse_args() {
  while (($#)); do
    case $1 in
      -h|--help) usage; exit 0 ;;
      --url|--user|--compositor|--mode|--rotate|--target)
        (($# >= 2)) || usage_error "$1 needs a value"
        case $1 in
          --url) URL=$2 ;;
          --user) KIOSK_USER=$2 ;;
          --compositor) COMPOSITOR=$2 ;;
          --mode) MODE=$2 ;;
          --rotate) ROTATE=$2 ;;
          --target) TARGET=${2%/}
            [[ -n $TARGET ]] || usage_error "--target must not be /" ;;
        esac
        shift 2 ;;
      *) usage_error "unknown option: $1" ;;
    esac
  done
}

# Value saved by a previous run, or nothing. Read in a subshell so it cannot leak variables.
saved_value() {
  local conf
  conf=$(path /etc/wallcal-kiosk/kiosk.conf)
  [[ -r $conf ]] || return 0
  # shellcheck disable=SC1090 # the config only exists at run time
  ( source "$conf" && printf '%s' "${!1:-}" ) || fail "cannot read $conf"
}

# Options left out keep the saved value, then the default.
resolve_settings() {
  : "${URL:=$(saved_value WALLCAL_URL)}"
  : "${COMPOSITOR:=$(saved_value WALLCAL_COMPOSITOR)}"
  : "${COMPOSITOR:=$DEFAULT_COMPOSITOR}"
  : "${MODE:=$(saved_value WALLCAL_MODE)}"
  : "${MODE:=$DEFAULT_MODE}"
  : "${ROTATE:=$(saved_value WALLCAL_ROTATE)}"
  : "${ROTATE:=$DEFAULT_ROTATE}"
  : "${KIOSK_USER:=${SUDO_USER:-}}"
}

validate_settings() {
  local url_re='^https?://[^[:space:][:cntrl:]]+$'
  local mode_re='^[0-9]+x[0-9]+(@[0-9]+(\.[0-9]+)?)?$'
  local user_re='^[a-z_][a-z0-9_-]*$'

  [[ -n $URL ]] || usage_error "--url is required"
  [[ $URL =~ $url_re ]] || usage_error "--url must start with http:// or https:// and contain no spaces"
  [[ $COMPOSITOR == labwc || $COMPOSITOR == cage ]] || usage_error "--compositor must be labwc or cage"
  [[ $MODE == auto || $MODE =~ $mode_re ]] || usage_error "--mode must be auto, WIDTHxHEIGHT or WIDTHxHEIGHT@RATE"
  [[ $ROTATE == 0 || $ROTATE == 90 || $ROTATE == 180 || $ROTATE == 270 ]] || usage_error "--rotate must be 0, 90, 180 or 270"
  [[ -n $KIOSK_USER ]] || usage_error "--user is required (SUDO_USER is not set)"
  [[ $KIOSK_USER =~ $user_re ]] || usage_error "--user '$KIOSK_USER' is not a valid account name"
  [[ $KIOSK_USER != root ]] || usage_error "--user must not be root"

  if ! in_target; then
    id -u "$KIOSK_USER" >/dev/null 2>&1 || usage_error "user '$KIOSK_USER' does not exist"
    [[ $(id -u "$KIOSK_USER") -ne 0 ]] || usage_error "--user must not be root"
  fi
}

# Names every missing source file at once so a half-copied checkout is obvious.
check_sources() {
  local f missing=()
  for f in bin/wallcal-kiosk bin/wallcal-kiosk-session startup.html chromium-flags.conf chromium-policy.json; do
    [[ -f $SRC_DIR/$f ]] || missing+=("$f")
  done
  ((${#missing[@]} == 0)) || fail "missing ${missing[*]} in $SRC_DIR"
}

preflight() {
  if ! in_target; then
    [[ $EUID -eq 0 ]] || fail "run it with sudo"
    command -v apt-get >/dev/null || fail "apt-get not found; this script is for Raspberry Pi OS"
  fi
  check_sources
}

warn_if_unexpected_system() {
  in_target && return 0
  local codename
  grep -qa 'Raspberry Pi' /proc/device-tree/model 2>/dev/null ||
    warn "this does not look like a Raspberry Pi; carrying on"
  codename=$(sed -n 's/^VERSION_CODENAME=//p' /etc/os-release 2>/dev/null | tr -d '"')
  [[ $codename == bookworm || $codename == trixie ]] ||
    warn "untested OS release '${codename:-unknown}' (expected bookworm or trixie); carrying on"
}

# Raspberry Pi OS Bookworm ships 'chromium-browser'; Debian and newer images use 'chromium'.
chromium_package() {
  local candidate
  candidate=$(apt-cache policy chromium-browser 2>/dev/null | awk '/Candidate:/ {print $2}')
  if [[ -n $candidate && $candidate != '(none)' ]]; then
    echo chromium-browser
  else
    echo chromium
  fi
}

install_packages() {
  step "Installing packages"
  in_target && return 0
  apt-get update
  # acl provides setfacl, which the launcher uses to let the Pi agent reach the Wayland socket.
  DEBIAN_FRONTEND=noninteractive apt-get install -y \
    "$COMPOSITOR" wlr-randr acl curl fonts-noto-color-emoji "$(chromium_package)"
}

add_user_to_groups() {
  step "Giving $KIOSK_USER access to the GPU and input devices"
  run_system usermod -aG video,render,input "$KIOSK_USER"
}

write_conf() {
  {
    cat <<'EOF'
# Written by wall-display kiosk/setup.sh.
# Edit it, or re-run setup.sh with new options; then reboot or run
# 'sudo systemctl restart getty@tty1' to apply the change.
# WALLCAL_MODE is WIDTHxHEIGHT, WIDTHxHEIGHT@RATE or auto.
# WALLCAL_ROTATE is 0, 90, 180 or 270 (degrees).
EOF
    printf '%s=%q\n' \
      WALLCAL_URL "$URL" \
      WALLCAL_COMPOSITOR "$COMPOSITOR" \
      WALLCAL_MODE "$MODE" \
      WALLCAL_ROTATE "$ROTATE"
  } | write_file 0644 "$(path /etc/wallcal-kiosk/kiosk.conf)"
}

install_files() {
  step "Installing the launcher, startup page, Chromium flags, policy and config"
  local bin etc policy
  bin=$(path /usr/local/bin)
  etc=$(path /etc/wallcal-kiosk)
  install -d -m 0755 "$etc"
  install -D -m 0755 "$SRC_DIR/bin/wallcal-kiosk" "$bin/wallcal-kiosk"
  install -D -m 0755 "$SRC_DIR/bin/wallcal-kiosk-session" "$bin/wallcal-kiosk-session"
  install -D -m 0755 "$SRC_DIR/bin/wallcal-kiosk-control" "$bin/wallcal-kiosk-control"
  install -D -m 0644 "$SRC_DIR/startup.html" "$(path /usr/local/share/wallcal-kiosk)/startup.html"
  install -D -m 0644 "$SRC_DIR/chromium-flags.conf" "$etc/chromium-flags.conf"
  # Debian's chromium and Raspberry Pi OS's chromium-browser read different directories.
  for policy in /etc/chromium /etc/chromium-browser; do
    install -D -m 0644 "$SRC_DIR/chromium-policy.json" "$(path "$policy")/policies/managed/wallcal-kiosk.json"
  done
  write_conf
}

# Prints a little-endian 32-bit number as printf escapes, for le32s below.
le32() { printf '\\x%02x\\x%02x\\x%02x\\x%02x' $(($1 & 255)) $(($1 >> 8 & 255)) $(($1 >> 16 & 255)) $(($1 >> 24 & 255)); }
# Writes the given 32-bit numbers to stdout as little-endian bytes. NUL bytes are fine:
# printf makes them from the escapes, and they never sit in a shell variable.
le32s() {
  local n fmt=''
  for n in "$@"; do fmt+=$(le32 "$n"); done
  # shellcheck disable=SC2059 # the format is the escapes built above
  printf "$fmt"
}

# A 24x24 Xcursor image with every pixel transparent: file header, one table entry, then
# the image chunk (header, then width*height ARGB pixels). See Xcursor(3).
blank_xcursor() {
  local size=24 image=0xfffd0002
  printf 'Xcur'
  le32s 16 0x10000 1                  # header size, version, entries
  le32s "$image" "$size" 28           # entry: type, nominal size, offset of the chunk
  le32s 36 "$image" "$size" 1 "$size" "$size" 0 0 0 # chunk header, w, h, hotspot, delay
  head -c $((size * size * 4)) /dev/zero
}

# Every cursor name a compositor or Chromium might ask for: the CSS / cursor-shape-v1
# names and the older X11 ones. All point at the same blank image.
BLANK_CURSOR_NAMES=(
  context-menu help pointer progress wait cell crosshair text vertical-text alias copy
  move no-drop not-allowed grab grabbing all-scroll col-resize row-resize zoom-in
  zoom-out e-resize n-resize ne-resize nw-resize s-resize se-resize sw-resize w-resize
  ew-resize ns-resize nesw-resize nwse-resize
  left_ptr arrow top_left_arrow hand1 hand2 xterm watch left_ptr_watch question_arrow
  fleur cross tcross top_side bottom_side left_side right_side top_left_corner
  top_right_corner bottom_left_corner bottom_right_corner sb_h_double_arrow
  sb_v_double_arrow
)

# The kiosk has no use for a pointer, but the compositor draws one even with no mouse
# plugged in. wallcal-kiosk-session selects this theme, which makes it invisible.
install_blank_cursor_theme() {
  step "Installing a blank cursor theme to hide the mouse pointer"
  local dir name
  dir=$(path /usr/share/icons/wallcal-blank)
  install -d -m 0755 "$dir/cursors"
  write_file 0644 "$dir/index.theme" <<'EOF'
# Written by wall-display kiosk/setup.sh: a cursor theme where every cursor is invisible.
[Icon Theme]
Name=wallcal-blank
Comment=Invisible cursors for the wall-display kiosk
EOF
  blank_xcursor | write_file 0644 "$dir/cursors/default"
  for name in "${BLANK_CURSOR_NAMES[@]}"; do
    ln -sfn default "$dir/cursors/$name"
  done
}

# The file name sorts after raspi-config's autologin.conf, so this drop-in wins.
write_autologin() {
  step "Setting up console auto-login for $KIOSK_USER on tty1"
  write_file 0644 "$(path /etc/systemd/system/getty@tty1.service.d/wallcal-autologin.conf)" <<EOF
# Written by wall-display kiosk/setup.sh: log $KIOSK_USER in on tty1, where ~/.profile starts the kiosk.
[Service]
ExecStart=
ExecStart=-/sbin/agetty --autologin $KIOSK_USER --noclear %I \$TERM
EOF
}

login_hook_block() {
  cat <<EOF
$HOOK_BEGIN
# Added by wall-display kiosk/setup.sh: start the kiosk on the auto-login console.
# Not while wallcal-kiosk-control has tty1 showing a console login (/run/wallcal-kiosk/console).
if [ "\$(tty)" = /dev/tty1 ] && [ -z "\${WAYLAND_DISPLAY:-}" ] && [ ! -e /etc/wallcal-kiosk/disabled ] &&
  [ ! -e /run/wallcal-kiosk/console ]; then
  exec /usr/local/bin/wallcal-kiosk-session
fi
$HOOK_END
EOF
}

# Bash reads .bash_profile instead of .profile when both exist, so use whichever is live.
login_hook_file() {
  local home
  home=$(path "$(user_home)")
  if [[ -e $home/.bash_profile ]]; then
    printf '%s' "$home/.bash_profile"
  else
    printf '%s' "$home/.profile"
  fi
}

write_login_hook() {
  local file tmp
  file=$(login_hook_file)
  step "Adding the kiosk start-up hook to $file"
  tmp=$WORK/login-hook

  if [[ ! -e $file ]]; then
    install -D -m 0644 /dev/null "$file"
    run_system chown "$KIOSK_USER:" "$file"
  fi
  # Drop any old block, keep everything else, then append a fresh one.
  # No blank separator line: it would pile up on every re-run.
  awk -v b="$HOOK_BEGIN" -v e="$HOOK_END" \
    '$0 == b {skip = 1; next} $0 == e {skip = 0; next} !skip' "$file" >"$tmp"
  login_hook_block >>"$tmp"
  cat "$tmp" >"$file" # not mv: keeps the owner and mode
}

cmdline_file() {
  local c
  for c in /boot/firmware/cmdline.txt /boot/cmdline.txt; do
    if [[ -f $(path "$c") ]]; then
      path "$c"
      return 0
    fi
  done
  return 1
}

# The kernel console blanker is the only idle blanking left: labwc and cage have none.
disable_console_blanking() {
  step "Turning off console blanking"
  local file line word words=() out=() seen=0
  if ! file=$(cmdline_file); then
    warn "no cmdline.txt found; add consoleblank=0 to the kernel command line yourself"
    return 0
  fi
  IFS= read -r line <"$file" || true # the last line may lack a newline
  read -ra words <<<"$line"
  for word in "${words[@]}"; do
    if [[ $word == consoleblank=* ]]; then
      ((seen)) && continue
      word=consoleblank=0
      seen=1
    fi
    out+=("$word")
  done
  ((seen)) || out+=(consoleblank=0)
  echo "${out[*]}" >"$file"
}

# The path unit runs wallcal-kiosk-control when the Pi agent leaves it a request: the remote's Console on the Pi and
# Back to the kiosk. Started now too, so a Pi that already runs the kiosk has it without a reboot.
install_kiosk_control() {
  step "Installing the kiosk's control, for the remote's Console on the Pi"
  local unit
  for unit in wallcal-kiosk-control.path wallcal-kiosk-control.service; do
    install -D -m 0644 "$SRC_DIR/systemd/$unit" "$(path "/etc/systemd/system/$unit")"
  done
  run_system systemctl daemon-reload
  # The path unit makes the folder at boot, but not over one Docker has already made for the agent's mount (root's,
  # 0755, which the agent can't write), so set it here too.
  run_system install -d -m 0733 /run/wallcal-kiosk-control
  run_system systemctl enable --now wallcal-kiosk-control.path
}

# The Wi-Fi watchdog and the power meter live with the rest of the Pi's set-up in pi/, so this works from a clone of the
# whole repo. With only this folder copied to the Pi they are skipped, with a warning for each.
install_from_pi() { # folder what-it-is
  local installer
  installer=$(cd "$SRC_DIR/.." && pwd)/pi/$1/install.sh
  if [[ ! -f $installer ]]; then
    warn "no $installer, so the $2 is not installed; copy the repo's pi/$1 folder too and run its install.sh"
    return 0
  fi
  if in_target; then
    bash "$installer" --target "$TARGET"
  else
    bash "$installer"
  fi
}

set_boot_target() {
  step "Booting to the console, not a desktop"
  run_system systemctl set-default multi-user.target
  run_system systemctl daemon-reload
}

print_summary() {
  cat <<EOF

Kiosk installed.
  User:       $KIOSK_USER
  URL:        $URL
  Compositor: $COMPOSITOR
  Mode:       $MODE
  Rotate:     $ROTATE

Reboot to start the kiosk: sudo reboot
EOF
}

main() {
  parse_args "$@"
  resolve_settings
  validate_settings
  preflight
  warn_if_unexpected_system

  WORK=$(mktemp -d)
  trap 'rm -rf "$WORK"' EXIT

  install_packages
  add_user_to_groups
  install_files
  install_blank_cursor_theme
  write_autologin
  write_login_hook
  disable_console_blanking
  install_kiosk_control
  install_from_pi wifi-watchdog "Wi-Fi watchdog"
  install_from_pi power-meter "power meter"
  set_boot_target
  print_summary
}

main "$@"
