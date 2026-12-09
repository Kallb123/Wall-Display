#!/usr/bin/env bash
# Installs the Wall Calendar Pi agent on a Raspberry Pi: a system user, a Python venv,
# a config file and a systemd service. Run it with sudo on the Pi. See pi-agent/README.md.
#
# With --vision it also installs the camera's motion and person detection (wallcal-vision), a second, sandboxed service.
#
# With --uninstall it removes the systemd install so the Docker one can take over (docs/pi-docker-plan.md). It keeps the
# config, the saved state and the users, and prints the steps for moving over to Docker.
#
# Hidden test hook (not in --help): --target DIR prefixes every path with DIR and skips
# everything that needs root or a real system (root check, apt, useradd, usermod, chown,
# the venv and pip, systemctl). It works with --uninstall too.
set -euo pipefail

SRC_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

SERVICE_USER=wallcal-agent
VENV_DIR=/opt/wallcal-agent/venv
CONFIG_DIR=/etc/wallcal-agent
CONFIG_FILE=$CONFIG_DIR/config.yaml
UNIT_FILE=/etc/systemd/system/wallcal-agent.service
# The camera's vision service runs as its own user, so it can be sandboxed apart from the agent (which holds the MQTT
# password). The socket the agent listens on is given this group, so the agent's user joins it.
VISION_USER=wallcal-vision
VISION_UNIT_FILE=/etc/systemd/system/wallcal-vision.service
# Where the person-detection model goes. No model is shipped or downloaded; this is only the folder, readable by
# everyone so that the wallcal-vision user can read the file you put in it.
MODELS_DIR=/var/lib/wallcal-agent/models
# What the agent keeps between runs (the saved camera switch in state.json, and the models). --uninstall leaves it.
STATE_DIR=/var/lib/wallcal-agent
INSTALL_DIR=/opt/wallcal-agent
# Groups that give access to the hardware: the GPIO for the button and the presence sensor's OUT pin (gpio), the
# serial port for the presence sensor's uart source (dialout), /dev/cec* (video) for the cec screen back end, and
# /dev/i2c-* (i2c) for the light sensor. Only those that exist are used.
DEVICE_GROUPS=(gpio i2c dialout video)

TARGET=''
VISION=0
UNINSTALL=0
CONFIG_CREATED=0

usage() {
  cat <<'EOF'
Usage:
  sudo ./install.sh [--vision]
  sudo ./install.sh --uninstall
  ./install.sh --help

Installs the agent into /opt/wallcal-agent, creates /etc/wallcal-agent/config.yaml from
config.example.yaml if there is none, and enables the wallcal-agent service.

The first run leaves the service stopped, because the config needs your MQTT details.
Edit the file, then start it with 'sudo systemctl restart wallcal-agent'.
Later runs upgrade the agent, keep your config and restart the service.

--vision  also installs the camera's motion and person detection: OpenCV, numpy and
          onnxruntime in the venv, a wallcal-vision user and service, the group that lets
          the agent talk to it, and the folder /var/lib/wallcal-agent/models for a person
          model (none is installed: see "Getting a model" in pi-agent/README.md). Use it
          for a presence input of type camera. Without it nothing about the camera is
          touched.

--uninstall  removes the systemd install, so that the Docker one can take over: it stops
          and disables the wallcal-agent and wallcal-vision services, removes their unit
          files and /opt/wallcal-agent, and keeps /etc/wallcal-agent (your config, with the
          MQTT password), /var/lib/wallcal-agent (the saved camera switch and the models)
          and the wallcal-agent and wallcal-vision users. It then prints the steps for
          moving to Docker. It can't be used with --vision, and it is safe to run again.
EOF
}

step() { printf '==> %s\n' "$1"; }
warn() { printf 'install.sh: warning: %s\n' "$1" >&2; }
fail() { printf 'install.sh: %s\n' "$1" >&2; exit 1; }
usage_error() {
  printf "install.sh: %s\nTry './install.sh --help' for usage.\n" "$1" >&2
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

parse_args() {
  while (($#)); do
    case $1 in
      -h|--help) usage; exit 0 ;;
      --vision) VISION=1; shift ;;
      --uninstall) UNINSTALL=1; shift ;;
      --target)
        (($# >= 2)) || usage_error "$1 needs a value"
        TARGET=${2%/}
        [[ -n $TARGET ]] || usage_error "--target must not be /"
        shift 2 ;;
      *) usage_error "unknown option: $1" ;;
    esac
  done
  if ((UNINSTALL && VISION)); then usage_error "--uninstall can't be used with --vision"; fi
}

# Names every missing source file at once so a half-copied checkout is obvious.
check_sources() {
  local f missing=()
  for f in pyproject.toml config.example.yaml systemd/wallcal-agent.service; do
    [[ -f $SRC_DIR/$f ]] || missing+=("$f")
  done
  if ((VISION)) && [[ ! -f $SRC_DIR/systemd/wallcal-vision.service ]]; then
    missing+=(systemd/wallcal-vision.service)
  fi
  ((${#missing[@]} == 0)) || fail "missing ${missing[*]} in $SRC_DIR"
}

preflight() {
  if ((UNINSTALL)); then
    if ! in_target; then
      [[ $EUID -eq 0 ]] || fail "run it with sudo"
      command -v systemctl >/dev/null || fail "systemctl not found; the agent runs as a systemd service"
    fi
    return 0
  fi
  if ! in_target; then
    [[ $EUID -eq 0 ]] || fail "run it with sudo"
    command -v apt-get >/dev/null || fail "apt-get not found; this script is for Raspberry Pi OS"
    command -v systemctl >/dev/null || fail "systemctl not found; the agent runs as a systemd service"
  fi
  check_sources
}

warn_if_unexpected_system() {
  in_target && return 0
  grep -qa 'Raspberry Pi' /proc/device-tree/model 2>/dev/null ||
    warn "this does not look like a Raspberry Pi; carrying on"
}

install_packages() {
  step "Installing packages"
  in_target && return 0
  apt-get update
  # cec-utils (cec-client) is for the cec screen back end, wlopm for the output one. They are small, so both
  # are installed whichever back end is chosen, and the choice can change without another install.
  # python3-lgpio is what gpiozero reads the button's GPIO with on Bookworm, Pi 5 included. It only comes from apt,
  # which is why the venv is allowed to see the system's packages (see install_agent).
  DEBIAN_FRONTEND=noninteractive apt-get install -y python3 python3-venv python3-lgpio cec-utils
  # Kept apart because not every Debian release has wlopm, and the agent works without it: the black and cec back
  # ends don't use it, and the output one can use wlr-randr instead.
  DEBIAN_FRONTEND=noninteractive apt-get install -y wlopm ||
    warn "could not install wlopm; the output screen back end needs it, or wlr-randr (set screen.output.tool)"
  python3 -c 'import sys; sys.exit(sys.version_info < (3, 11))' ||
    fail "the agent needs Python 3.11 or newer (Raspberry Pi OS Bookworm has it)"
}

create_user() {
  step "Creating the $SERVICE_USER user"
  in_target && return 0
  if ! id -u "$SERVICE_USER" >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --shell /usr/sbin/nologin "$SERVICE_USER"
  fi
  local g
  for g in "${DEVICE_GROUPS[@]}"; do
    if getent group "$g" >/dev/null; then
      usermod -aG "$g" "$SERVICE_USER"
    fi
  done
}

# The vision service's user is in video for the camera. The agent's user joins its group so the agent can give the
# socket that group (chgrp needs the owner to be a member), and nobody else can connect to it.
create_vision_user() {
  step "Creating the $VISION_USER user"
  in_target && return 0
  if ! id -u "$VISION_USER" >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --shell /usr/sbin/nologin "$VISION_USER"
  fi
  if getent group video >/dev/null; then
    usermod -aG video "$VISION_USER"
  fi
  usermod -aG "$VISION_USER" "$SERVICE_USER"
}

# Lets a venv see the system's Python packages, by setting include-system-site-packages in its pyvenv.cfg. A venv
# made by an earlier version of this script was made without that, and would not find python3-lgpio.
enable_system_site_packages() {
  local cfg=$1
  if grep -q '^include-system-site-packages' "$cfg"; then
    sed -i 's/^include-system-site-packages *=.*/include-system-site-packages = true/' "$cfg"
  else
    echo 'include-system-site-packages = true' >>"$cfg"
  fi
}

# Not editable: the venv must keep working if the checkout is moved or deleted.
install_agent() {
  step "Installing the agent into $VENV_DIR"
  in_target && return 0
  [[ -x $VENV_DIR/bin/python ]] || python3 -m venv --system-site-packages "$VENV_DIR"
  enable_system_site_packages "$VENV_DIR/pyvenv.cfg"
  # The [vision] extra is numpy, OpenCV and onnxruntime, which are large, so only a camera set-up gets them.
  if ((VISION)); then
    "$VENV_DIR/bin/pip" install --upgrade "${SRC_DIR}[vision]"
  else
    "$VENV_DIR/bin/pip" install --upgrade "$SRC_DIR"
  fi
}

# An existing config is never overwritten. Its owner and mode are still put right,
# in case it was restored from a backup, because the service cannot start without them.
install_config() {
  step "Installing the config file $CONFIG_FILE"
  local file
  file=$(path "$CONFIG_FILE")
  install -d -m 0755 "$(path "$CONFIG_DIR")"
  if [[ -e $file ]]; then
    echo "    keeping the existing file"
  else
    install -D -m 0640 "$SRC_DIR/config.example.yaml" "$file"
    CONFIG_CREATED=1
  fi
  chmod 0640 "$file"
  run_system chown "root:$SERVICE_USER" "$file"
}

install_service() {
  step "Installing the systemd service"
  install -D -m 0644 "$SRC_DIR/systemd/wallcal-agent.service" "$(path "$UNIT_FILE")"
  run_system systemctl daemon-reload
  run_system systemctl enable wallcal-agent
  # The example config points at a broker that doesn't exist, so don't start it until it is edited.
  if ((CONFIG_CREATED)); then
    return 0
  fi
  run_system systemctl restart wallcal-agent
}

# The folder for the person-detection model. Nothing is put in it: the model is the user's to get (see the README),
# and without one the camera simply uses motion alone. World-readable, because wallcal-vision is not the owner and
# it only needs to read the file. Made as root, so the sandboxed service can't change what is in it.
create_models_dir() {
  step "Creating the model folder $MODELS_DIR"
  install -d -m 0755 "$(path "$MODELS_DIR")"
}

# Restarted after the agent, which listens on the socket. The agent is restarted by install_service (except on a first
# run, when it isn't started yet), which is also what makes it pick up its new membership of the wallcal-vision group:
# a running process doesn't see a group change until it restarts.
install_vision_service() {
  step "Installing the vision service"
  install -D -m 0644 "$SRC_DIR/systemd/wallcal-vision.service" "$(path "$VISION_UNIT_FILE")"
  run_system systemctl daemon-reload
  run_system systemctl enable wallcal-vision
  # With no camera input in the config there is nothing for it to do, but it retries quietly, so it is started anyway.
  run_system systemctl restart wallcal-vision
}

print_summary() {
  if ((CONFIG_CREATED)); then
    cat <<EOF

Agent installed, but not started yet.
Edit $CONFIG_FILE (at least display_id and mqtt.host), then run:
  sudo systemctl restart wallcal-agent
EOF
  else
    cat <<EOF

Agent installed and restarted. Your config in $CONFIG_FILE was kept.
EOF
  fi
  # I2C is not switched on here: that is a change to the Pi's boot settings, and not every Pi has a light sensor.
  cat <<'EOF'

Logs:   journalctl -u wallcal-agent -f
Status: systemctl status wallcal-agent

For the light sensor, switch I2C on first: sudo raspi-config, Interface Options, I2C.
EOF
  if ((VISION)); then
    cat <<'EOF'

Camera: wallcal-vision is installed and running. Add a presence input of type camera to
the config (see the Camera section of pi-agent/README.md), then restart the agent.
Logs: journalctl -u wallcal-vision -f

The camera detects movement as it is. To count people too it needs a person-detection
model, which is not included and not downloaded. Get one (see "Getting a model" in the
README), then put it where the service reads it:
  sudo install -D -m 0644 person.onnx /var/lib/wallcal-agent/models/person.onnx
Without one, person detection says so once in the log and the camera uses movement only.
EOF
  else
    printf '\nFor a camera as a presence input, run this again with --vision.\n'
  fi
}

# Stops and disables a service, if its unit file is there. A service that isn't loaded or running is not an error.
stop_service() {
  local name=$1 unit=$2
  if [[ ! -e $(path "$unit") ]]; then
    echo "    $name: not installed, nothing to remove"
    return 0
  fi
  echo "    $name: stopping and removing"
  run_system systemctl stop "$name" || true
  run_system systemctl disable "$name" || true
  rm -f "$(path "$unit")"
}

uninstall_services() {
  step "Removing the systemd services"
  # The vision service goes first: it is the agent's helper.
  stop_service wallcal-vision "$VISION_UNIT_FILE"
  stop_service wallcal-agent "$UNIT_FILE"
  run_system systemctl daemon-reload
  run_system systemctl reset-failed wallcal-vision wallcal-agent || true
}

uninstall_venv() {
  step "Removing $INSTALL_DIR"
  if [[ -e $(path "$INSTALL_DIR") ]]; then
    rm -rf "${TARGET:?}${INSTALL_DIR}"
  else
    echo "    nothing to remove"
  fi
}

# True when the folder has anything in it.
has_files() {
  [[ -d $1 ]] && [[ -n $(find "$1" -mindepth 1 -maxdepth 1 -print -quit) ]]
}

print_uninstall_summary() {
  local kept=()
  [[ -e $(path "$CONFIG_DIR") ]] && kept+=("$CONFIG_DIR (your config, with the MQTT password)")
  [[ -e $(path "$STATE_DIR") ]] && kept+=("$STATE_DIR (the saved camera switch and the models)")
  if ((${#kept[@]})); then
    printf '\nKept:\n'
    printf '  %s\n' "${kept[@]}"
  fi
  cat <<'EOF'

The wallcal-agent and wallcal-vision users and groups are kept too, because the kiosk launcher
still looks the user up. To remove them: sudo userdel wallcal-agent; sudo userdel wallcal-vision

To move to Docker:
  1. In the repo's pi/ folder, run 'cp .env.example .env' and 'chmod 600 .env'. Fill in the
     display id and the broker, or leave the broker lines empty to use the config file's values.
  2. Give the container your config. Its agent runs as uid and gid 10001, and the file holds the
     password, so only that group may read it:
       sudo install -o root -g 10001 -m 0640 /etc/wallcal-agent/config.yaml config/agent.yaml
EOF
  local n=3
  if has_files "$(path "$MODELS_DIR")"; then
    printf "  %s. The camera doesn't run in Docker yet. Your person-detection model stays in %s,\n" "$n" "$MODELS_DIR"
    printf '       to copy into the models/ folder once it does.\n'
    n=$((n + 1))
  fi
  printf '  %s. Start it:\n       docker compose up -d\n' "$n"
  if [[ -f $(path "$STATE_DIR/state.json") ]]; then
    cat <<EOF
     Then restore the saved camera switch:
       docker compose cp $STATE_DIR/state.json agent:$STATE_DIR/
       docker compose restart agent
EOF
  fi
  printf '\nSee "Run with Docker" in pi-agent/README.md.\n'
}

uninstall() {
  uninstall_services
  uninstall_venv
  print_uninstall_summary
}

main() {
  parse_args "$@"
  preflight
  if ((UNINSTALL)); then
    uninstall
    return 0
  fi
  warn_if_unexpected_system
  install_packages
  create_user
  if ((VISION)); then create_vision_user; fi
  install_agent
  install_config
  install_service
  if ((VISION)); then create_models_dir; install_vision_service; fi
  print_summary
}

# Not when sourced, so a test can call one function at a time.
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  main "$@"
fi
