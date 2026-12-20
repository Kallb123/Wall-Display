"""`wallcal-agent settings`: shows, or clears, the settings changed from the app's settings page (issue 219).

They are kept in the agent's state file as overrides over the config file (remote_settings.py). `show` prints them,
and `reset` drops them all, so the config file is all there is again: the way out if a change from the app leaves the
wall in a state the app can't reach to undo. Restart the agent after a reset (`docker compose restart agent` in `pi/`,
or `sudo systemctl restart wallcal-agent`).
"""

import argparse
import json
import sys
from collections.abc import Sequence

from .state import STATE_PATH, load_settings, save_settings


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="wallcal-agent settings",
        description="Show or clear the settings changed from the app's settings page. They are laid over the config "
        "file; clearing them leaves the file's values. Restart the agent after a reset.",
    )
    parser.add_argument("action", choices=("show", "reset"), help="show: print them; reset: clear them all")
    parser.add_argument(
        "--state", default=STATE_PATH, metavar="PATH", help="the agent's state file (default: %(default)s)"
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    overrides, revision = load_settings(args.state)
    if args.action == "show":
        if not overrides:
            print("No settings have been changed from the app: the config file has them all.")
        else:
            print(json.dumps(overrides, indent=2, sort_keys=True))
        return 0
    if not overrides:
        print("No settings have been changed from the app: nothing to reset.")
        return 0
    try:
        save_settings(args.state, {}, revision + 1)
    except OSError as error:
        print(f"wallcal-agent settings: could not write {args.state}: {error}", file=sys.stderr)
        return 1
    print(f"Cleared {len(overrides)} setting(s) changed from the app. Restart the agent to use the config file's.")
    return 0
