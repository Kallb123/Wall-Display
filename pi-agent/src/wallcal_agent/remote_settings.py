"""The settings the app may change on this Pi over MQTT (issue 219), and the messages that carry them.

Most of the agent's settings live in its config file and stay there: anything that names hardware, a file or a login
(pins, serial devices, the I2C chip, the camera device, the person model's path, the screen back end, the broker). The
rest, the ones a person tunes once the wall is up (timings, thresholds, the camera's light and off hours, the presence
fusion), may also be set from the app's settings page. Those are the paths in `ALLOWED`, and nothing else can be set
this way, whatever a message says: the allowlist is the line between "tune it" and "rewire it".

What the app sets is kept as **overrides**: a map of dotted paths to values, saved in the agent's state file
(state.py) and laid over the config file's data before it is checked (`apply_overrides`). So the file stays as the
person wrote it, a value set in the app wins over it, and "back to the file's value" is dropping the path. The order is
the built-in defaults, then the file, then the overrides, then the environment (which never sets an allowed path).

A path names an input of `presence.inputs` by its id, not its place in the list: `presence.inputs.camera.light` is the
`light` of the input whose id is `camera`. Some settings are set whole, because their parts only make sense together:
a camera's `light` (true, false or {scale, gain_unity}), its `off_hours` ({from, to} or null), its `motion.mask`, an
LD2420's `thresholds` ({arrive, stay} or null) and an input's `roles`.

The checks are the config's own: the overrides go into the file's data and the whole thing goes through
`parse_config`, so a value set in the app faces every rule a value in the file does, cross-checks included.

The messages (all JSON, see contracts/mqtt.json):

- `pi/settings/state`, from the Pi, retained: what the app needs to show the settings. `schema` (SCHEMA_VERSION),
  `revision` (goes up with every change saved), `agent_version`, `values` (each allowed path that applies to this Pi,
  with its value now), `source` (each of those paths: `default`, `file` or `remote`), `available` (which sensors are on
  and the presence inputs by id and type) and `editable` (false when the agent can't change its settings: it was
  started without a config file it can read again).
- `pi/settings/set`, to the Pi: `{"request_id": "...", "base_revision": 4, "changes": {"path": value}, "reset":
  ["path"]}`. `changes` sets paths, `reset` drops their overrides. `base_revision` is the revision the change was made
  from; a request made from an older one is refused, so two people can't overwrite each other blind. It may be null.
- `pi/settings/result`, from the Pi: `{"request_id": "...", "ok": true, "revision": 5, "applied": "reloading",
  "errors": []}`. `applied` is `reloading` (saved, and the agent is restarting to use it), `unchanged` (saved, and the
  config the agent runs is the same) or null when `ok` is false. Each error is `{"path": "...", "message": "..."}`,
  the path null when the problem isn't about one path.
- `pi/agent/restart`, to the Pi: `{"request_id": "..."}`. The agent restarts.

Pure and standard library only, apart from the config module it checks with.
"""

import copy
import json
import math
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any

from .config import Config, ConfigError, PresenceInputConfig

SCHEMA_VERSION = 1
INPUTS_PREFIX = "presence.inputs."
# The longest request id, path and message the protocol carries.
MAX_REQUEST_ID = 64
MAX_PATH = 128
MAX_MESSAGE = 300
MAX_CHANGES = 100

# Paths outside presence.inputs.
GLOBAL_PATHS: tuple[str, ...] = (
    "diagnostics_interval_seconds",
    "screen.poll_seconds",
    "screen.command_timeout_seconds",
    "button.bounce_ms",
    "button.double_press_ms",
    "button.long_press_ms",
    "light.sample_ms",
    "light.change_percent",
    "light.change_lux",
    "light.report_seconds",
    "fallback.enabled",
    "fallback.timeout_minutes",
    "fallback.off_after_minutes",
    "presence.hold_ms",
    "presence.distance_report_m",
    "presence.fusion.mode",
    "presence.fusion.hold_ms",
    "presence.fusion.confirm_window_s",
    "presence.fusion.unconfirmable",
    "presence.fusion.veto_after_s",
    "presence.fusion.on_score",
    "presence.fusion.off_score",
)

# Paths under presence.inputs.<id>, by the input types they apply to. "*" is every type.
INPUT_PATHS: dict[str, tuple[str, ...]] = {
    "*": ("hold_ms", "roles", "weight", "decay_s"),
    "ld2420_uart": ("min_m", "max_m", "thresholds", "trust_within_m"),
    "mqtt": ("stale_after_s",),
    "camera": (
        "dark_luma",
        "dark_lux",
        "screen_settle_s",
        "off_hours",
        "pause_when_ignored",
        "light",
        "motion.fps",
        "motion.idle_fps",
        "motion.learn_rate",
        "motion.min_area",
        "motion.min_frames",
        "motion.light_jump",
        "motion.mask",
        "person.enabled",
        "person.min_confidence",
        "person.active_interval_s",
        "person.still_interval_s",
        "person.max_per_minute",
    ),
}
_ALL_INPUT_PATHS = {path for paths in INPUT_PATHS.values() for path in paths}


class SettingsError(Exception):
    """A request that can't be used. `path` is the setting it is about, or None."""

    def __init__(self, message: str, path: str | None = None) -> None:
        super().__init__(message)
        self.path = path


@dataclass(frozen=True)
class SetRequest:
    request_id: str
    base_revision: int | None
    changes: dict[str, Any]
    reset: tuple[str, ...]


@dataclass(frozen=True)
class Problem:
    path: str | None
    message: str


# --- Paths ---


def split_input_path(path: str) -> tuple[str, str] | None:
    """`presence.inputs.<id>.<rest>` as (id, rest), or None for a path outside the inputs."""
    if not path.startswith(INPUTS_PREFIX):
        return None
    input_id, _, rest = path[len(INPUTS_PREFIX) :].partition(".")
    return input_id, rest


def check_path(path: Any) -> str:
    """The path if the app may set it, else SettingsError. Whether the input it names exists, and is of a type the
    setting applies to, is checked against the config (`apply_overrides` and `parse_config`)."""
    if not isinstance(path, str) or not path or len(path) > MAX_PATH:
        raise SettingsError("a setting's path must be text", None)
    if path in GLOBAL_PATHS:
        return path
    split = split_input_path(path)
    if split is not None and split[0] and split[1] in _ALL_INPUT_PATHS:
        return path
    raise SettingsError("can't be set from the app: it is only in the config file", path)


def _set_in(target: dict[Any, Any], keys: list[str], value: Any, path: str) -> None:
    for key in keys[:-1]:
        child = target.get(key)
        if child is None:
            child = target[key] = {}
        if not isinstance(child, dict):
            raise SettingsError(f"can't be set: {key} in the config file is not a section", path)
        target = child
    target[keys[-1]] = copy.deepcopy(value)


def apply_overrides(data: Any, overrides: Mapping[str, Any]) -> Any:
    """The config file's data with the overrides laid over it. The data is copied, not changed. Raises SettingsError
    for a path that isn't allowed, or that names an input the file doesn't have."""
    if not overrides:
        return data
    merged: dict[Any, Any] = copy.deepcopy(data) if isinstance(data, dict) else {}
    for path, value in overrides.items():
        check_path(path)
        split = split_input_path(path)
        if split is None:
            _set_in(merged, path.split("."), value, path)
            continue
        input_id, rest = split
        presence = merged.get("presence")
        inputs = presence.get("inputs") if isinstance(presence, dict) else None
        item = None
        if isinstance(inputs, list):
            item = next((entry for entry in inputs if isinstance(entry, dict) and entry.get("id") == input_id), None)
        if item is None:
            raise SettingsError(f"there is no presence input with the id {input_id!r} in the config file", path)
        _set_in(item, rest.split("."), value, path)
    return merged


def config_path(path: str, data: Any) -> str:
    """The path as the config's own messages write it: `presence.inputs[2].light` for the input whose id is in it."""
    split = split_input_path(path)
    if split is None:
        return path
    input_id, rest = split
    presence = data.get("presence") if isinstance(data, dict) else None
    inputs = presence.get("inputs") if isinstance(presence, dict) else None
    if isinstance(inputs, list):
        for index, entry in enumerate(inputs):
            if isinstance(entry, dict) and entry.get("id") == input_id:
                return f"presence.inputs[{index}].{rest}"
    return path


def blame(message: str, paths: list[str], data: Any) -> str | None:
    """Which of `paths` a config error message is about, if one of them is: the longest whose config path starts it."""
    best: str | None = None
    best_length = -1
    for path in paths:
        written = config_path(path, data)
        # "path: ...", or a part of it: "path.key: ..." or "path[0]: ..." (one polygon of a mask).
        if message.startswith((f"{written}:", f"{written}.", f"{written}[")) and len(written) > best_length:
            best, best_length = path, len(written)
    return best


def present_in(data: Any, path: str) -> bool:
    """Whether the config file's data sets the path itself (a key that is there, even as null)."""
    split = split_input_path(path)
    if split is None:
        target, keys = data, path.split(".")
    else:
        input_id, rest = split
        presence = data.get("presence") if isinstance(data, dict) else None
        inputs = presence.get("inputs") if isinstance(presence, dict) else None
        target = None
        if isinstance(inputs, list):
            target = next((entry for entry in inputs if isinstance(entry, dict) and entry.get("id") == input_id), None)
        keys = rest.split(".")
    for key in keys:
        if not isinstance(target, dict) or key not in target:
            return False
        target = target[key]
    return True


# --- Values ---


def _number(value: float | None) -> float | int | None:
    """A float as JSON writes it best: a whole number as an int."""
    if value is None:
        return None
    if isinstance(value, float) and math.isfinite(value) and value.is_integer():
        return int(value)
    return value


def _clock(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def _input_values(item: PresenceInputConfig) -> dict[str, Any]:
    values: dict[str, Any] = {
        "hold_ms": item.hold_ms,
        "roles": list(item.roles) if item.roles is not None else None,
        "weight": _number(item.weight),
        "decay_s": _number(item.decay_s),
    }
    if item.type == "ld2420_uart":
        zone = item.ld2420
        values["min_m"] = _number(zone.min_m)
        values["max_m"] = _number(zone.max_m)
        values["thresholds"] = (
            {"arrive": list(zone.arrive), "stay": list(zone.stay)}
            if zone.arrive is not None and zone.stay is not None
            else None
        )
        values["trust_within_m"] = _number(item.trust_within_m)
    elif item.type == "mqtt":
        values["stale_after_s"] = _number(item.mqtt.stale_after_s)
    elif item.type == "camera":
        camera = item.camera
        motion = camera.motion
        person = camera.person
        light = item.camera_light
        values.update(
            {
                "dark_luma": _number(camera.dark_luma),
                "dark_lux": _number(camera.dark_lux),
                "screen_settle_s": _number(item.screen_settle_s),
                "off_hours": None
                if item.off_hours is None
                else {"from": _clock(item.off_hours.start), "to": _clock(item.off_hours.end)},
                "pause_when_ignored": item.pause_when_ignored,
                "light": False
                if light is None
                else {"scale": _number(light.scale), "gain_unity": _number(light.gain_unity)},
                "motion.fps": _number(motion.fps),
                "motion.idle_fps": _number(motion.idle_fps),
                "motion.learn_rate": _number(motion.learn_rate),
                "motion.min_area": _number(motion.min_area),
                "motion.min_frames": motion.min_frames,
                "motion.light_jump": _number(motion.light_jump),
                "motion.mask": [[[_number(x), _number(y)] for x, y in polygon] for polygon in motion.mask],
                "person.enabled": person.enabled,
                "person.min_confidence": _number(person.min_confidence),
                "person.active_interval_s": _number(person.active_interval_s),
                "person.still_interval_s": _number(person.still_interval_s),
                "person.max_per_minute": person.max_per_minute,
            }
        )
    return values


def effective_values(config: Config) -> dict[str, Any]:
    """Every allowed path that applies to this config, with the value the agent runs with, as JSON values."""
    fusion = config.presence.fusion
    values: dict[str, Any] = {
        "diagnostics_interval_seconds": config.diagnostics_interval_seconds,
        "screen.poll_seconds": config.screen.poll_seconds,
        "screen.command_timeout_seconds": config.screen.command_timeout_seconds,
        "button.bounce_ms": config.button.bounce_ms,
        "button.double_press_ms": config.button.double_press_ms,
        "button.long_press_ms": config.button.long_press_ms,
        "light.sample_ms": config.light.sample_ms,
        "light.change_percent": config.light.change_percent,
        "light.change_lux": _number(config.light.change_lux),
        "light.report_seconds": config.light.report_seconds,
        "fallback.enabled": config.fallback.enabled,
        "fallback.timeout_minutes": config.fallback.timeout_minutes,
        "fallback.off_after_minutes": config.fallback.off_after_minutes,
        "presence.hold_ms": config.presence.hold_ms,
        "presence.distance_report_m": _number(config.presence.distance_report_m),
        "presence.fusion.mode": fusion.mode,
        "presence.fusion.hold_ms": fusion.hold_ms,
        "presence.fusion.confirm_window_s": _number(fusion.confirm_window_s),
        "presence.fusion.unconfirmable": fusion.unconfirmable,
        "presence.fusion.veto_after_s": _number(fusion.veto_after_s),
        "presence.fusion.on_score": _number(fusion.on_score),
        "presence.fusion.off_score": _number(fusion.off_score),
    }
    for item in config.presence.inputs:
        for key, value in _input_values(item).items():
            values[f"{INPUTS_PREFIX}{item.id}.{key}"] = value
    return values


# --- Messages ---


def _json(message: dict[str, Any]) -> str:
    return json.dumps(message, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def state_payload(
    config: Config,
    file_data: Any,
    overrides: Mapping[str, Any],
    revision: int,
    agent_version: str,
    editable: bool,
) -> str:
    """The pi/settings/state payload."""
    values = effective_values(config)
    source = {
        path: "remote" if path in overrides else "file" if present_in(file_data, path) else "default" for path in values
    }
    return _json(
        {
            "schema": SCHEMA_VERSION,
            "revision": revision,
            "agent_version": agent_version,
            "editable": editable,
            "available": {
                "sensors": {
                    "button": config.sensors.button,
                    "presence": config.sensors.presence,
                    "light": config.sensors.light,
                },
                "inputs": [{"id": item.id, "type": item.type} for item in config.presence.inputs],
            },
            "values": values,
            "source": source,
        }
    )


def result_payload(
    request_id: str | None, ok: bool, revision: int, applied: str | None, problems: list[Problem]
) -> str:
    """The pi/settings/result payload."""
    return _json(
        {
            "request_id": request_id,
            "ok": ok,
            "revision": revision,
            "applied": applied,
            "errors": [{"path": problem.path, "message": problem.message[:MAX_MESSAGE]} for problem in problems],
        }
    )


def _request_id(message: dict[str, Any]) -> str:
    request_id = message.get("request_id")
    if not isinstance(request_id, str) or not 1 <= len(request_id) <= MAX_REQUEST_ID:
        raise SettingsError(f"request_id must be text of 1 to {MAX_REQUEST_ID} characters")
    return request_id


def _object(payload: bytes | str) -> dict[str, Any]:
    try:
        message = json.loads(payload)
    except (UnicodeDecodeError, ValueError, RecursionError):
        raise SettingsError("not a JSON object") from None
    if not isinstance(message, dict):
        raise SettingsError("not a JSON object")
    return message


def request_id_of(payload: bytes | str) -> str | None:
    """The request id in a payload, if it has a usable one, so that even a refusal can be matched to its request."""
    try:
        return _request_id(_object(payload))
    except SettingsError:
        return None


def parse_set(payload: bytes | str) -> SetRequest:
    """A pi/settings/set payload, or SettingsError. Each path is checked against the allowlist."""
    message = _object(payload)
    unknown = sorted(str(key) for key in message if key not in ("request_id", "base_revision", "changes", "reset"))
    if unknown:
        raise SettingsError(f"unknown keys: {', '.join(unknown)}")
    request_id = _request_id(message)
    base = message.get("base_revision")
    if base is not None and (isinstance(base, bool) or not isinstance(base, int) or base < 0):
        raise SettingsError("base_revision must be a whole number of 0 or more, or null")
    changes = message.get("changes", {})
    if not isinstance(changes, dict):
        raise SettingsError("changes must be an object of paths and values")
    reset = message.get("reset", [])
    if not isinstance(reset, list):
        raise SettingsError("reset must be a list of paths")
    if not changes and not reset:
        raise SettingsError("nothing to change: give changes or reset")
    if len(changes) + len(reset) > MAX_CHANGES:
        raise SettingsError(f"at most {MAX_CHANGES} settings in one request")
    for path in [*changes, *reset]:
        check_path(path)
    both = sorted(set(changes) & set(reset))
    if both:
        raise SettingsError("can't be both changed and reset", both[0])
    return SetRequest(request_id, base, dict(changes), tuple(reset))


def parse_restart(payload: bytes | str) -> str:
    """A pi/agent/restart payload's request id, or SettingsError."""
    message = _object(payload)
    unknown = sorted(str(key) for key in message if key != "request_id")
    if unknown:
        raise SettingsError(f"unknown keys: {', '.join(unknown)}")
    return _request_id(message)


# --- Deciding a change ---


@dataclass(frozen=True)
class Outcome:
    """What a request comes to: the overrides and the config to save and run, or the problems."""

    problems: tuple[Problem, ...]
    overrides: dict[str, Any] | None = None
    config: Config | None = None


def decide(
    request: SetRequest,
    revision: int,
    overrides: Mapping[str, Any],
    file_data: Any,
    load: Callable[[Mapping[str, Any]], Config],
) -> Outcome:
    """Works out a request against the overrides there are and the config file's data. `load` makes the config from
    a set of overrides, as the agent would start with them, or raises ConfigError (or SettingsError)."""
    if request.base_revision is not None and request.base_revision != revision:
        return Outcome(
            (
                Problem(
                    None,
                    f"the settings have changed since revision {request.base_revision} (they are at {revision}): "
                    "look again and retry",
                ),
            )
        )
    new = {path: value for path, value in overrides.items() if path not in request.reset}
    new.update(copy.deepcopy(request.changes))
    try:
        config = load(new)
    except SettingsError as error:
        return Outcome((Problem(error.path, str(error)),))
    except ConfigError as error:
        message = str(error)
        return Outcome((Problem(blame(message, [*request.changes, *request.reset], file_data), message),))
    return Outcome((), new, config)
