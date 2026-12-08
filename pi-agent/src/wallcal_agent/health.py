"""The agent's heartbeat file and `wallcal-agent health`, which reads it.

A container has no systemd to say whether the agent is well, so the agent writes a small file every few seconds and
Docker's healthcheck reads it. It uses only the standard library, so the check starts fast and can't fail on an import.
"""

import argparse
import contextlib
import json
import logging
import os
import sys
import tempfile
import time
from collections.abc import Callable, Sequence
from pathlib import Path

logger = logging.getLogger(__name__)

HEARTBEAT_PATH = "/run/wallcal-agent/heartbeat"
# How often the agent writes it, and how old it may be before `health` calls the agent stuck.
HEARTBEAT_SECONDS = 10
MAX_AGE_SECONDS = 30

STATUS_OK = "ok"
STATUS_CONFIG_ERROR = "config-error"


def heartbeat_path(environ: dict[str, str] | os._Environ[str] | None = None) -> str:
    """Where the heartbeat is: `WALLCAL_HEARTBEAT_FILE` if it is set and not empty, else the usual place."""
    source = os.environ if environ is None else environ
    return source.get("WALLCAL_HEARTBEAT_FILE", "").strip() or HEARTBEAT_PATH


class Heartbeat:
    """Writes the heartbeat file. A write that fails never stops the agent: it runs under systemd or on a laptop too,
    where nothing reads the file and the folder may not exist."""

    def __init__(self, path: str | os.PathLike[str]) -> None:
        self._path = Path(path)
        self._warned = False

    def beat(self, status: str, *, detail: str | None = None, mqtt_connected: bool | None = None) -> None:
        """Replaces the file with the current status. `detail` is the config error's message (never a secret: the
        config's own errors leave values out)."""
        record: dict[str, object] = {
            "status": status,
            # The monotonic clock is the same for every process on the machine and doesn't jump when NTP sets the
            # time, which matters on a Pi with no clock of its own. The wall time is only for a person reading it.
            "monotonic": time.monotonic(),
            "time": time.time(),
            "pid": os.getpid(),
        }
        if mqtt_connected is not None:
            record["mqtt"] = "connected" if mqtt_connected else "disconnected"
        if detail is not None:
            record["detail"] = detail
        try:
            self._write(json.dumps(record))
        except OSError as error:
            # Once at WARNING, so a missing folder is noticed without a line every ten seconds.
            log = logger.debug if self._warned else logger.warning
            self._warned = True
            log("Could not write the heartbeat file %s: %s", self._path, error.strerror or type(error).__name__)

    def _write(self, text: str) -> None:
        """Writes a temporary file beside it and renames it, so a reader never sees half a file."""
        descriptor, temporary = tempfile.mkstemp(dir=self._path.parent, prefix=".heartbeat-")
        try:
            with os.fdopen(descriptor, "w", encoding="utf-8") as file:
                file.write(text)
            # mkstemp makes it 0600. The healthcheck may run as another user.
            os.chmod(temporary, 0o644)
            os.replace(temporary, self._path)
        except BaseException:
            with contextlib.suppress(OSError):
                os.unlink(temporary)
            raise


def check(
    path: str | os.PathLike[str] = HEARTBEAT_PATH,
    max_age: float = MAX_AGE_SECONDS,
    now: Callable[[], float] = time.monotonic,
) -> tuple[bool, str]:
    """Whether the agent is well, and a one-line reason. Well means: a heartbeat file that says `ok` and is fresh."""
    try:
        text = Path(path).read_text(encoding="utf-8")
    except FileNotFoundError:
        return False, "unhealthy: no heartbeat yet (is the agent running?)"
    except (OSError, UnicodeDecodeError):
        return False, "unhealthy: the heartbeat file can't be read"
    try:
        record = json.loads(text)
        status = record["status"]
        age = now() - float(record["monotonic"])
    except (ValueError, KeyError, TypeError):
        return False, "unhealthy: the heartbeat file can't be read"
    # A negative age is a file left from before a reboot: the monotonic clock started again.
    if age < 0 or age > max_age:
        return False, f"unhealthy: the last heartbeat was {_describe_age(age)}"
    if status == STATUS_CONFIG_ERROR:
        # Still beating, so the agent is alive. It is the config that is the problem, and the message says which.
        return False, f"unhealthy: the config has a problem: {record.get('detail')}"
    if status != STATUS_OK:
        return False, "unhealthy: the heartbeat file can't be read"
    if record.get("mqtt") == "disconnected":
        return True, "healthy (MQTT not connected)"
    if record.get("mqtt") == "connected":
        return True, "healthy (MQTT connected)"
    return True, "healthy"


def _describe_age(age: float) -> str:
    if age < 0:
        return "from before this boot"
    return f"{round(age)} s ago"


def main(argv: Sequence[str] | None = None) -> int:
    """`wallcal-agent health`: prints whether the agent is well and exits 0 if so, 1 if not (Docker's meaning)."""
    parser = argparse.ArgumentParser(
        prog="wallcal-agent health",
        description="Says whether the agent is running well, from the heartbeat file it writes. Exits 0 if it is "
        "and 1 if not, which is what a Docker healthcheck expects.",
    )
    parser.add_argument(
        "--heartbeat",
        metavar="PATH",
        default=heartbeat_path(),
        help="the heartbeat file (default: $WALLCAL_HEARTBEAT_FILE, else %(default)s)",
    )
    parser.add_argument(
        "--max-age",
        type=float,
        default=MAX_AGE_SECONDS,
        metavar="SECONDS",
        help="how old the heartbeat may be (default: %(default)s)",
    )
    args = parser.parse_args(sys.argv[1:] if argv is None else list(argv))
    healthy, message = check(args.heartbeat, args.max_age)
    print(message)
    return 0 if healthy else 1
