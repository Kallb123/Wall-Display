#!/bin/sh
# Starts the agent as the unprivileged user, with the device groups its config needs.
#
# The device nodes belong to host groups (gpio, i2c, dialout) whose numbers differ from one Pi to the next, so they
# can't be baked into the image. This runs as root with only CAP_SETUID and CAP_SETGID, finds the groups of the nodes
# the agent will open, and drops to the agent's uid with exactly those as its supplementary groups.
#
# WALLCAL_RUN_UID and WALLCAL_RUN_GID pick who to drop to (10001 by default, the wallcal user). The vision service
# will use 10002.
set -eu

# Started with `docker run --user`, or already unprivileged: nothing to give out, so run the command as it is.
if [ "$(id -u)" -ne 0 ]; then
  exec "$@"
fi

uid=${WALLCAL_RUN_UID:-10001}
gid=${WALLCAL_RUN_GID:-10001}

# Every device node of a kind the agent can use. Used when the config can't say which it needs.
candidates='/dev/gpiochip* /dev/i2c-* /dev/serial0 /dev/serial1 /dev/ttyAMA* /dev/ttyS* /dev/ttyUSB* /dev/ttyACM* /dev/cec*'

# The nodes this config uses. If the config is bad or missing, the agent waits for it to be fixed, and this can't
# know yet. So give it the groups of every candidate, and a corrected config then works without a restart.
# The agent reports the config error itself, so its stderr is dropped here.
if ! paths=$(wallcal-agent devices 2>/dev/null); then
  # shellcheck disable=SC2086 # The patterns are meant to be expanded.
  paths=$(for p in $candidates; do [ -e "$p" ] && printf '%s\n' "$p"; done || true)
fi

groups=''
used=''
# One node per line; the paths have no spaces.
for path in $paths; do
  # A node that isn't there is skipped. The agent says "will keep trying" itself, and a sensor plugged in later works.
  [ -e "$path" ] || continue
  # /dev/serial0 is a symlink. The group that matters is the node's.
  real=$(readlink -f "$path")
  group=$(stat -c %g "$real")
  # Never hand out the root group.
  [ "$group" -ne 0 ] || continue
  case ",$groups," in
    *",$group,"*) ;;
    *)
      groups=${groups:+$groups,}$group
      used=${used:+$used, }$real
      ;;
  esac
done

if [ -n "$groups" ]; then
  group_args="--groups=$groups"
  summary="groups $groups (for $used)"
else
  group_args="--clear-groups"
  summary="no device groups"
fi
printf 'wallcal-entrypoint: running as %s:%s with %s\n' "$uid" "$gid" "$summary" >&2

# The agent ends with no capabilities: the change of uid clears the permitted, effective and ambient sets, and
# --inh-caps=-all clears the inheritable one. no-new-privs stops it gaining any later. Dropping the bounding set as
# well needs CAP_SETPCAP, which Compose's cap_drop leaves out (only SETUID and SETGID stay), so try it first and
# add it only where it works. Without it the bounding set stays, but nothing can use it with no-new-privs on.
bounding=''
if setpriv --bounding-set=-all true 2>/dev/null; then
  bounding='--bounding-set=-all'
fi

# $group_args and $bounding are single options, so they are meant to be split from their (empty) neighbours.
# shellcheck disable=SC2086
exec setpriv --reuid="$uid" --regid="$gid" $group_args --inh-caps=-all --no-new-privs $bounding -- "$@"
