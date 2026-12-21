"""A few of the app's settings as Home Assistant entities (issue 219), for calibrating at the wall without the
settings page: the camera's light on or off (a switch), its scale (a number) and the offline fallback on or off (a
switch).

Each entity has a command topic of its own, because Home Assistant sends a bare `ON`, `OFF` or number. The agent turns
the command into the same change the app's settings page would send (pi/settings/set) and handles it the same way: it
is checked, saved as an override and the agent restarts to use it, and the answer goes out on pi/settings/result. The
state comes from the retained pi/settings/state, read with a template, so there is one source of truth and one way
in. The entities' discovery, and the templates that read their state, are in discovery.py. Pure: no I/O.
"""

import math
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from . import topics
from .camera_light import SCALE_RANGE
from .discovery import FALLBACK_PATH, light_path
from .remote_settings import SettingsError


@dataclass(frozen=True)
class Entity:
    """One entity's command: its name in logs, and what it changes."""

    name: str
    topic: str


CAMERA_LIGHT = Entity("Camera light", topics.SETTINGS_CAMERA_LIGHT_SET)
CAMERA_LIGHT_SCALE = Entity("Camera light scale", topics.SETTINGS_CAMERA_LIGHT_SCALE_SET)
FALLBACK = Entity("Offline fallback", topics.SETTINGS_FALLBACK_SET)
ENTITIES = (CAMERA_LIGHT, CAMERA_LIGHT_SCALE, FALLBACK)


def _switch(text: str, name: str) -> bool:
    if text == "ON":
        return True
    if text == "OFF":
        return False
    raise SettingsError(f'{name}: expected "ON" or "OFF", got {text[:32]!r}')


def entity_change(topic: str, text: str, values: Mapping[str, Any], camera_id: str | None) -> dict[str, Any] | None:
    """The settings change one command makes (path to new value), or None when it changes nothing (the switch is
    already there). Raises SettingsError for a payload that isn't one, or a camera command without a camera input.

    `values` are the settings the agent runs with (pi/settings/state's values). Turning the light on keeps a scale it
    has; a scale turns the light on, and keeps its `gain_unity`."""
    if topic == FALLBACK.topic:
        wanted = _switch(text, FALLBACK.name)
        return None if values.get(FALLBACK_PATH) is wanted else {FALLBACK_PATH: wanted}
    if topic not in (CAMERA_LIGHT.topic, CAMERA_LIGHT_SCALE.topic):
        raise SettingsError(f"not a settings entity: {topic}")
    if camera_id is None:
        raise SettingsError("there is no camera input")
    path = light_path(camera_id)
    now = values.get(path)
    if topic == CAMERA_LIGHT.topic:
        wanted = _switch(text, CAMERA_LIGHT.name)
        if wanted == isinstance(now, Mapping):
            return None
        return {path: wanted}
    try:
        scale = float(text)
    except ValueError:
        raise SettingsError(f"{CAMERA_LIGHT_SCALE.name}: expected a number, got {text[:32]!r}") from None
    low, high = SCALE_RANGE
    if not math.isfinite(scale) or not low <= scale <= high:
        raise SettingsError(f"{CAMERA_LIGHT_SCALE.name}: must be {low:g} to {high:g}, got {text[:32]!r}", path)
    light: dict[str, Any] = {"scale": scale}
    if isinstance(now, Mapping) and now.get("gain_unity") is not None:
        light["gain_unity"] = now["gain_unity"]
    if isinstance(now, Mapping) and now.get("scale") == scale:
        return None
    return {path: light}
