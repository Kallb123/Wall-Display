"""What the agent remembers between runs: the camera switch, the screen-off timetable and the settings from the app.

One small JSON file, `/var/lib/wallcal-agent/state.json` (systemd makes the directory with `StateDirectory=`, and it
stays writable under `ProtectSystem=strict`). It is an object, and the camera switch is its `"camera"` key: `"ON"` or
`"OFF"`. The config says what the camera is; this file says whether someone has switched it off, and that choice has to
outlive a restart, or the camera would quietly come back on after every power cut.

Reading is forgiving, and errs on the side of the default, which is ON (as a camera that was configured should work
out of the box): a missing file or key is the normal first run and says nothing, and a file that cannot be read, is not
JSON, is not an object or holds anything but "ON" or "OFF" is one warning, then ON. Writing is careful: the new file
is written beside the old one, flushed to disk and renamed over it, so a power cut leaves the old file or the new one
and never half of one, and any other keys in the file are kept. A write that fails raises `OSError`, and the caller
decides what to say: the switch still applies for this run.

The `"screen_schedule"` key holds the last pi/screen/schedule the app sent (schedules P.8), as its payload text, so a
Pi that restarts while the app is away still has the screen-off times to follow. It is read just as forgivingly: a
missing or bad one is no timetable.

The `"settings"` key holds what the app has set from its settings page (issue 219, remote_settings.py): the overrides
laid over the config file, and their revision. Unreadable, it is nothing: the config file's values are used.

Stdlib only, and no state of its own, so tests need nothing but a temporary directory.
"""

import contextlib
import json
import logging
import os
import tempfile
from typing import Any

logger = logging.getLogger(__name__)

STATE_PATH = "/var/lib/wallcal-agent/state.json"

_CAMERA_KEY = "camera"
_ON = "ON"
_OFF = "OFF"
_SCHEDULE_KEY = "screen_schedule"


def load_camera_switch(path: str) -> bool:
    """The saved camera switch: True for on. ON when nothing is saved, and ON with one warning when the file is bad."""
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
    except FileNotFoundError:
        return True
    except (OSError, ValueError) as error:
        # ValueError covers bad JSON and bad UTF-8 (UnicodeDecodeError is one).
        logger.warning("Could not read the saved state in %s (%s); the camera switch is ON", path, error)
        return True
    if not isinstance(data, dict):
        logger.warning("The saved state in %s is not a JSON object; the camera switch is ON", path)
        return True
    if _CAMERA_KEY not in data:
        return True
    saved = data[_CAMERA_KEY]
    if saved == _ON:
        return True
    if saved == _OFF:
        return False
    logger.warning('The saved camera switch in %s is %r, not "ON" or "OFF"; it is ON', path, saved)
    return True


def save_camera_switch(path: str, on: bool) -> None:
    """Saves the camera switch, keeping any other keys. Atomic. Raises `OSError` if it cannot write."""
    _save_key(path, _CAMERA_KEY, _ON if on else _OFF)


def load_screen_schedule(path: str) -> str | None:
    """The saved pi/screen/schedule payload text, or None when none is saved or the file can't be read."""
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
    except FileNotFoundError:
        return None
    except (OSError, ValueError):
        # Warned about once already, by the camera switch's loader, or not worth a warning: there is no timetable.
        return None
    if not isinstance(data, dict):
        return None
    saved = data.get(_SCHEDULE_KEY)
    # An empty text is the app's retained timetable cleared: no timetable.
    return saved if isinstance(saved, str) and saved != "" else None


def save_screen_schedule(path: str, payload: str) -> None:
    """Saves the pi/screen/schedule payload, keeping any other keys. Atomic. Raises `OSError` if it cannot write."""
    _save_key(path, _SCHEDULE_KEY, payload)


def _save_key(path: str, key: str, value: Any) -> None:
    data: dict[str, Any] = {}
    try:
        with open(path, encoding="utf-8") as handle:
            loaded = json.load(handle)
        if isinstance(loaded, dict):
            data = loaded
    except (OSError, ValueError):
        # Nothing there, or nothing worth keeping: the file is made again. The loaders have warned about it.
        pass
    data[key] = value
    directory = os.path.dirname(path) or "."
    # In the same directory, so the rename is within one filesystem and so atomic.
    handle_fd, temp_path = tempfile.mkstemp(prefix=".state-", suffix=".tmp", dir=directory)
    try:
        with os.fdopen(handle_fd, "w", encoding="utf-8") as handle:
            json.dump(data, handle, indent=2)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp_path, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(temp_path)
        raise


_SETTINGS_KEY = "settings"


def load_settings(path: str) -> tuple[dict[str, Any], int]:
    """The settings the app has set on this Pi (remote_settings.py), as (overrides, revision). Nothing saved is ({}, 0),
    and so is anything that isn't the shape `save_settings` writes, with one warning: the file's own values are used."""
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
    except FileNotFoundError:
        return {}, 0
    except (OSError, ValueError):
        # The camera switch's loader warns about a file that can't be read.
        return {}, 0
    if not isinstance(data, dict) or _SETTINGS_KEY not in data:
        return {}, 0
    saved = data[_SETTINGS_KEY]
    overrides = saved.get("overrides") if isinstance(saved, dict) else None
    revision = saved.get("revision") if isinstance(saved, dict) else None
    if (
        not isinstance(overrides, dict)
        or isinstance(revision, bool)
        or not isinstance(revision, int)
        or revision < 0
        or not all(isinstance(key, str) for key in overrides)
    ):
        logger.warning("The settings saved from the app in %s are not readable; using the config file's", path)
        return {}, 0
    return overrides, revision


def save_settings(path: str, overrides: dict[str, Any], revision: int) -> None:
    """Saves the app's settings and their revision, keeping any other keys. Atomic. Raises `OSError` if it cannot
    write."""
    _save_key(path, _SETTINGS_KEY, {"revision": revision, "overrides": overrides})
