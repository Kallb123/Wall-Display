"""Handing a request to switch the Pi's own screen between the kiosk and a command-line login to the host.

The agent can't do the switching itself: in Docker it has no way to restart the host's getty, and as a service it runs
as a user that mustn't. So it writes the request, `console` or `kiosk`, into a file that the kiosk's control on the host
(kiosk/bin/wallcal-kiosk-control, started by a systemd path unit) watches. The control reads the file, deletes it and
does the switching. The folder is in RAM on the host (/run), so nothing here touches the SD card.
"""

import os
import tempfile
from pathlib import Path

from .topics import KIOSK_MODES

# Where the request goes. The Compose file mounts the host's folder into the container and points this variable at the
# file in it. A native install writes the host's own folder.
REQUEST_PATH_VARIABLE = "WALLCAL_KIOSK_CONTROL_PATH"
REQUEST_PATH = Path("/run/wallcal-kiosk-control/request")


def default_request_path() -> Path:
    """The request file: the variable's path when it is set, otherwise the host's own."""
    return Path(os.environ.get(REQUEST_PATH_VARIABLE) or REQUEST_PATH)


def write_request(path: Path, mode: str) -> None:
    """Writes `mode` ("console" or "kiosk") to `path` in one step, so the control never reads half a request.

    It goes into a temporary file beside it first, then takes the request's name, which replaces any request the
    control hasn't read yet: the newest one wins. Raises OSError when the folder isn't there (the kiosk's control isn't
    installed) or can't be written, and ValueError for a mode that isn't one.
    """
    if mode not in KIOSK_MODES:
        raise ValueError(f"not a kiosk mode: {mode!r}")
    descriptor, temporary = tempfile.mkstemp(prefix=".request-", dir=path.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="ascii") as file:
            file.write(mode + "\n")
        # The control runs as root and reads it whoever wrote it, so the mode doesn't matter. 0644 says so plainly.
        os.chmod(temporary, 0o644)
        os.replace(temporary, path)
    except BaseException:
        Path(temporary).unlink(missing_ok=True)
        raise
