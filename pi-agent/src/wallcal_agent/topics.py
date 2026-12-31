"""MQTT topic names and payload formats the agent publishes.

contracts/mqtt.json is the source of truth. tests/test_contract.py holds everything here to it, so a topic or
payload cannot drift away from what the app and Home Assistant expect.
"""

import json
import math
import re
from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import TYPE_CHECKING, Any

from .button import DOUBLE, LONG, SINGLE

if TYPE_CHECKING:
    # Only for the type of `presence_detail_payload`'s argument. fusion is not imported at run time: this module is
    # imported by light paths (and by hw-probe) that have no need of it.
    from .fusion import FusionSnapshot

# Every topic sits under this, so one broker can serve several displays.
BASE = "wallcal/{display_id}"

AVAILABILITY = "pi/availability"
CPU_TEMPERATURE = "pi/cpu_temperature"
UPTIME = "pi/uptime"
# How busy the whole Pi is, not just the agent, each as a whole percentage: the processor since the last reading, the
# memory in use, and the disk in use. With the diagnostics: measurements, so not retained.
CPU_USAGE = "pi/cpu_usage"
MEMORY_USAGE = "pi/memory_usage"
DISK_USAGE = "pi/disk_usage"
# How fast the whole Pi has read from and written to its disks since the last reading, in whole kB/s (1000 bytes).
DISK_READ = "pi/disk_read"
DISK_WRITE = "pi/disk_write"
# Roughly what the Pi draws, in watts, with the diagnostics. The power meter (pi/power-meter) measures it on the host,
# so it is only published on a Pi 5 that has the meter.
POWER_ESTIMATE = "pi/power_estimate"
# The Wi-Fi signal in dBm, with the diagnostics: a measurement, so not retained. Not published on a Pi with no Wi-Fi.
WIFI_SIGNAL = "pi/wifi_signal"
# When the agent last connected to the broker, and how many times it has connected again since it started. An
# "offline" message can't get out while the network is down, so these say afterwards that it was: retained, so they
# stay true while the Pi is up, and Home Assistant keeps their history.
CONNECTED_AT = "pi/connected_at"
RECONNECTS = "pi/reconnects"
# What the Wi-Fi watchdog (pi/wifi-watchdog) has done since the Pi booted: how many recovery steps, and the last one.
# With the diagnostics, so not retained, and only on a Pi that has the watchdog.
WIFI_WATCHDOG_ACTIONS = "pi/wifi_watchdog_actions"
WIFI_WATCHDOG_LAST_ACTION = "pi/wifi_watchdog_last_action"
# The name of the Wi-Fi network the Pi is on, with the diagnostics. The watchdog reads it on the host and the agent
# passes it on, so it is only published on a Pi with the watchdog, and not while the Pi is on no Wi-Fi network.
WIFI_SSID = "pi/wifi_ssid"
# Every value of WIFI_WATCHDOG_LAST_ACTION: `none` before the first step, then the steps in the order they are taken.
WIFI_WATCHDOG_STEPS = ("none", "reconnect", "restart_networkmanager", "reload_driver", "reboot")
# The request to turn the panel on or off (the agent subscribes to it) and what the panel is actually doing.
SCREEN_SET = "pi/screen/set"
SCREEN_STATE = "pi/screen/state"
# The third thing pi/screen/set can say, beside "on" and "off": switch the monitor to the Pi's input and change nothing
# else (Home Assistant's "Show the wall"). Upper case, exactly, as the contract has it.
SCREEN_WALL = "WALL"
# Which screen back end the agent uses (`black`, `cec` or `output`), published on every connect so the app can warn when
# `cec` and the app's own power route (`monitor.power`) would both switch the monitor's power.
SCREEN_BACKEND = "pi/screen/backend"
# Who switches the monitor's power, as the app says: `homeassistant` when its `monitor.power` is on, `agent` otherwise.
# The agent only warns about it (with `cec`), and `doctor` reads it.
SCREEN_ROUTE = "pi/screen/route"
SCREEN_BACKENDS = ("black", "cec", "output")
ROUTE_AGENT = "agent"
ROUTE_HOME_ASSISTANT = "homeassistant"
# The screen-off windows of the schedule the display runs (schedules P.8), from the app, retained: the agent keeps them
# and its offline fallback follows them while it is in charge. See `parse_screen_schedule_payload`.
SCREEN_SCHEDULE = "pi/screen/schedule"
# Until when the app ignores the camera's presence (quiet hours, a screen-off window), from the app, retained: the
# camera is closed for it. See `parse_camera_ignored_payload`.
CAMERA_IGNORED = "pi/camera/ignored"
# The camera switch: the request to turn the camera on or off (from Home Assistant, and later the app; the agent
# subscribes to it) and the switch's own state. The state is the switch, the saved choice, not whether the camera is
# open at this moment: during the camera's `off_hours` the switch stays ON and the input's detail says `off`.
CAMERA_SET = "pi/camera/set"
CAMERA_STATE = "pi/camera/state"
# One small picture from the camera, to draw the motion mask on in the settings page (issue 219). The app asks with
# SNAPSHOT_GET and the agent answers on SNAPSHOT. Neither is retained: the picture is never kept on the broker, and a
# replayed request would take another picture nobody asked for.
CAMERA_SNAPSHOT_GET = "pi/camera/snapshot/get"
CAMERA_SNAPSHOT = "pi/camera/snapshot"
# The request to switch the Pi's own screen between the kiosk and a command-line login (the remote's Console on the Pi
# and Back to the kiosk). The agent subscribes to it and hands the request to the kiosk's control on the host, which
# does the switching: the agent's container can't restart a getty.
KIOSK_SET = "pi/kiosk/set"
# The settings the app may change on this Pi (issue 219, remote_settings.py). The state is retained, so the settings
# page has it at once; the request, its result and the restart are not, because a replayed one would act again.
SETTINGS_STATE = "pi/settings/state"
SETTINGS_SET = "pi/settings/set"
SETTINGS_RESULT = "pi/settings/result"
# Three of those settings as Home Assistant entities (settings_entities.py): the camera's light switch and its scale,
# and the offline fallback switch. Each takes Home Assistant's bare payload and is handled like a pi/settings/set
# change. Not retained, for the same reason.
SETTINGS_CAMERA_LIGHT_SET = "pi/settings/camera_light/set"
SETTINGS_CAMERA_LIGHT_SCALE_SET = "pi/settings/camera_light_scale/set"
SETTINGS_FALLBACK_SET = "pi/settings/fallback/set"
AGENT_RESTART = "pi/agent/restart"
KIOSK_CONSOLE = "console"
KIOSK_KIOSK = "kiosk"
KIOSK_MODES = (KIOSK_CONSOLE, KIOSK_KIOSK)
# A press of the physical button, already told apart as single, double or long.
BUTTON = "pi/button"
# Whether the mmWave sensor sees someone: a state, so it is retained and a late subscriber learns it at once.
PRESENCE = "pi/presence"
# More about presence, for people who want more than yes or no (the detail goes to Home Assistant as attributes):
# the fused answer with why and each input's state, as JSON; the distance in metres to the nearest person an LD2420
# sees; and how many people a camera sees (only with a camera input that has person detection on). All measurements, so
# none is retained: a stale one is worse than none, and the agent publishes the detail again every 30 s at the most.
PRESENCE_DETAIL = "pi/presence/detail"
PRESENCE_DISTANCE = "pi/presence/distance"
PRESENCE_PEOPLE = "pi/presence/people"
# What one input of several says, with `{input_id}` the id from `presence.inputs`. A state, so it is retained like
# PRESENCE. It is a template and not a topic: `presence_input_topic` fills it in. The input ids `detail`, `distance`
# and `people` are refused in the config, because they would be the topics above.
PRESENCE_INPUT = "pi/presence/{input_id}"
# The ambient light in lux: a measurement, so it is not retained.
ILLUMINANCE = "pi/illuminance"

# What the button publishes, written out here as the contract has them. button.py's detector produces these.
BUTTON_GESTURES = (SINGLE, DOUBLE, LONG)

# What presence publishes, as the contract has them. Upper case, because that is what Home Assistant's binary sensor
# expects by default.
PRESENCE_ON = "ON"
PRESENCE_OFF = "OFF"

# What the camera switch carries, as the contract has it. Upper case, as Home Assistant's switch expects by default.
CAMERA_ON = "ON"
CAMERA_OFF = "OFF"

# The app's own availability for this display. The app publishes it, retained, with a last will, so it reads
# `offline` when the app dies. Not to be confused with AVAILABILITY, which is the Pi's.
APP_AVAILABILITY = "availability"

ONLINE = "online"
OFFLINE = "offline"

# Each topic the agent publishes, and whether it is retained. Availability is retained so a late subscriber learns
# the state at once (and so the last will can replace it). The diagnostics are not: a stale reading is worse than none.
# The panel state is retained because it only changes when someone asks, so it can be a long time between messages.
# A button press is an event, not a state: replayed to a subscriber that connects later it would act twice. Presence
# is the other way round: a state, true until it changes, so the retained value is how the app learns it at connect.
# A light reading is a measurement, like the diagnostics: replayed to a subscriber that connects later it would be
# a stale one, which is worse than none, so it is not retained. The agent publishes it again every few seconds anyway.
# The same goes for the presence detail and distance. One input's own state is a state like PRESENCE, so it is retained.
# The camera switch's state is a state like the panel's: it only changes when someone asks, so it is retained.
# The screen back end is a state like the panel's, and is published on every connect, so it is retained.
# The people count is a measurement like the distance, so it is not retained.
PUBLISHED: dict[str, bool] = {
    AVAILABILITY: True,
    CPU_TEMPERATURE: False,
    UPTIME: False,
    CPU_USAGE: False,
    MEMORY_USAGE: False,
    DISK_USAGE: False,
    DISK_READ: False,
    DISK_WRITE: False,
    POWER_ESTIMATE: False,
    WIFI_SIGNAL: False,
    CONNECTED_AT: True,
    RECONNECTS: True,
    WIFI_WATCHDOG_ACTIONS: False,
    WIFI_WATCHDOG_LAST_ACTION: False,
    WIFI_SSID: False,
    SCREEN_STATE: True,
    SCREEN_BACKEND: True,
    CAMERA_STATE: True,
    CAMERA_SNAPSHOT: False,
    BUTTON: False,
    PRESENCE: True,
    ILLUMINANCE: False,
    PRESENCE_DETAIL: False,
    PRESENCE_DISTANCE: False,
    PRESENCE_PEOPLE: False,
    PRESENCE_INPUT: True,
    SETTINGS_STATE: True,
    SETTINGS_RESULT: False,
}

# Each topic the agent listens to. The contract's `to_pi` topics are exactly these. The agent only subscribes to
# CAMERA_SET, CAMERA_IGNORED and CAMERA_SNAPSHOT_GET when a camera is configured. SCREEN_ROUTE is the app's
# retained word on who switches the monitor's power.
# SCREEN_SCHEDULE only while the offline fallback is in use, as only it reads the timetable.
SUBSCRIBED: tuple[str, ...] = (
    SCREEN_SET,
    SCREEN_ROUTE,
    CAMERA_SET,
    CAMERA_IGNORED,
    CAMERA_SNAPSHOT_GET,
    KIOSK_SET,
    SCREEN_SCHEDULE,
    SETTINGS_SET,
    AGENT_RESTART,
    SETTINGS_CAMERA_LIGHT_SET,
    SETTINGS_CAMERA_LIGHT_SCALE_SET,
    SETTINGS_FALLBACK_SET,
)

# Each topic from the app that the agent listens to. Unlike SUBSCRIBED (requests to the Pi), these are the app's own
# state, read only by the offline fallback to tell whether the app is there.
WATCHED: tuple[str, ...] = (APP_AVAILABILITY,)


def topic_for(display_id: str, name: str) -> str:
    """The full topic for `name` (such as `pi/uptime`) on one display."""
    return f"{BASE.format(display_id=display_id)}/{name}"


def cpu_temperature_payload(celsius: float) -> str:
    """Degrees Celsius to one decimal place, as the contract wants ("48.3").

    Rounds halves away from zero, which is what people expect. Decimal avoids binary floating point's surprises,
    and a value that rounds to zero is always "0.0", never "-0.0", which the contract's pattern does not allow.
    """
    if not math.isfinite(celsius):
        raise ValueError(f"cannot format a temperature of {celsius}")
    rounded = Decimal(repr(celsius)).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP)
    if rounded.is_zero():
        return "0.0"
    return format(rounded, "f")


def uptime_payload(seconds: float) -> str:
    """Whole seconds since boot. Fractions are dropped, and a clock that steps backwards gives 0, never a minus."""
    return str(max(0, math.floor(seconds)))


def percentage_payload(percent: float) -> str:
    """A whole percentage ("0" to "100"), for the CPU, memory and disk usage. A value outside that is clamped."""
    if not math.isfinite(percent):
        raise ValueError(f"cannot format a percentage of {percent}")
    rounded = int(Decimal(repr(percent)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    return str(min(100, max(0, rounded)))


def data_rate_payload(bytes_per_second: float) -> str:
    """A speed in whole kB/s ("0", "1250"), where a kB is 1000 bytes, as Home Assistant has it."""
    if not math.isfinite(bytes_per_second) or bytes_per_second < 0:
        raise ValueError(f"cannot format a speed of {bytes_per_second}")
    return str(int(Decimal(repr(bytes_per_second / 1000)).quantize(Decimal("1"), rounding=ROUND_HALF_UP)))


def power_payload(watts: float) -> str:
    """Watts to one decimal place ("4.2")."""
    if not math.isfinite(watts) or watts < 0:
        raise ValueError(f"cannot format a power of {watts}")
    return format(Decimal(repr(watts)).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP), "f")


def wifi_signal_payload(dbm: float) -> str:
    """The signal in whole dBm ("-56"). Wi-Fi signals are always below 0; 0 or more is clamped to "0"."""
    if not math.isfinite(dbm):
        raise ValueError(f"cannot format a signal of {dbm}")
    rounded = int(Decimal(repr(dbm)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    return str(min(0, rounded))


def connected_at_payload(when: datetime) -> str:
    """An ISO 8601 time in UTC to the second, such as "2026-12-12T19:40:05+00:00", as Home Assistant's timestamp
    sensors want. A time with no zone is refused rather than guessed at."""
    if when.tzinfo is None:
        raise ValueError("connected_at needs a time with a zone")
    return when.astimezone(UTC).replace(microsecond=0).isoformat()


def reconnects_payload(count: int) -> str:
    """A whole number, 0 or more."""
    if count < 0:
        raise ValueError(f"cannot publish {count} reconnects")
    return str(count)


def wifi_watchdog_actions_payload(count: int) -> str:
    """A whole number, 0 or more."""
    if count < 0:
        raise ValueError(f"cannot publish {count} watchdog actions")
    return str(count)


def wifi_watchdog_last_action_payload(action: str) -> str:
    """One of WIFI_WATCHDOG_STEPS, as it is."""
    if action not in WIFI_WATCHDOG_STEPS:
        raise ValueError(f"unknown watchdog action {action!r}")
    return action


def wifi_ssid_payload(ssid: str) -> str:
    """The network's name as it is. A Wi-Fi name is 1 to 32 bytes, so an empty one, or one longer than 32 characters,
    is refused."""
    if not ssid or len(ssid) > 32:
        raise ValueError(f"not a Wi-Fi network name: {ssid!r}")
    return ssid


def parse_screen_payload(text: str) -> bool | None:
    """True for "on", False for "off", and None for anything else. Exact: "ON" and " on" are not valid."""
    if text == "on":
        return True
    if text == "off":
        return False
    return None


def is_screen_wall_payload(text: str) -> bool:
    """Whether a pi/screen/set payload is the request to show the wall: exactly "WALL". It is not an on or off, so
    `parse_screen_payload` gives None for it; the agent asks this first."""
    return text == SCREEN_WALL


def parse_route_payload(text: str) -> str | None:
    """ "agent" or "homeassistant", and None for anything else. Exact: "HA" and "Agent" are not valid. An empty text
    (a cleared retained message) is None too; the caller tells that from a bad one."""
    if text in (ROUTE_AGENT, ROUTE_HOME_ASSISTANT):
        return text
    return None


@dataclass(frozen=True)
class ScreenWindow:
    """One screen-off window of the display's schedule: from `start` to `end` (aware UTC datetimes), and whether
    presence may wake the screen during it."""

    start: datetime
    end: datetime
    wake_on_presence: bool


# The contract's instant: ISO 8601 in UTC with milliseconds, such as 2026-10-28T21:00:00.000Z.
_INSTANT = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$")


def _parse_instant(value: Any) -> datetime | None:
    if not isinstance(value, str) or not _INSTANT.match(value):
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def parse_screen_schedule_payload(text: str) -> tuple[ScreenWindow, ...] | None:
    """The windows of a pi/screen/schedule payload, in order, or None when it is not one the contract allows (an empty
    text, a cleared retained message, is None too; the caller tells that from a bad one). A window that ends before it
    starts is not one either. An empty tuple is a display with no screen-off times."""
    try:
        data = json.loads(text)
    except ValueError:
        return None
    if not isinstance(data, dict) or set(data) != {"windows", "generated_at"}:
        return None
    if _parse_instant(data["generated_at"]) is None or not isinstance(data["windows"], list):
        return None
    windows: list[ScreenWindow] = []
    for item in data["windows"]:
        if not isinstance(item, dict) or set(item) != {"start", "end", "wake_on_presence"}:
            return None
        start, end, wake = _parse_instant(item["start"]), _parse_instant(item["end"]), item["wake_on_presence"]
        if start is None or end is None or not isinstance(wake, bool) or end <= start:
            return None
        windows.append(ScreenWindow(start, end, wake))
    return tuple(sorted(windows, key=lambda window: window.start))


@dataclass(frozen=True)
class CameraIgnored:
    """What the app does with the camera: until when it ignores its presence (an aware UTC datetime, None for not now),
    and whether it uses the room's light, which a camera can estimate."""

    until: datetime | None = None
    light_used: bool = True


def parse_camera_ignored_payload(text: str) -> CameraIgnored | None:
    """What a pi/camera/ignored payload says, or None when it is not one the contract allows (an empty text, a cleared
    retained message, is None too; the caller tells that from a bad one)."""
    try:
        data = json.loads(text)
    except ValueError:
        return None
    if not isinstance(data, dict) or set(data) != {"until", "light_used"} or not isinstance(data["light_used"], bool):
        return None
    if data["until"] is None:
        return CameraIgnored(None, data["light_used"])
    until = _parse_instant(data["until"])
    return None if until is None else CameraIgnored(until, data["light_used"])


def screen_backend_payload(backend: str) -> str:
    """The payload for the screen back end: "black", "cec" or "output", exactly. Anything else is a bug and raises."""
    if backend not in SCREEN_BACKENDS:
        raise ValueError(f"not a screen back end: {backend!r}")
    return backend


def parse_camera_payload(text: str) -> bool | None:
    """True for "ON", False for "OFF", and None for anything else. Exact: "on" and " ON" are not valid."""
    if text == CAMERA_ON:
        return True
    if text == CAMERA_OFF:
        return False
    return None


SNAPSHOT_REQUEST_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")


@dataclass(frozen=True)
class CameraSnapshotRequest:
    """A request on `pi/camera/snapshot/get`: the app's id for it, echoed in the answer, and which camera input (None
    means the only one, or the first)."""

    request_id: str
    input: str | None


def parse_snapshot_request(text: str) -> CameraSnapshotRequest | None:
    """`{"request_id": "...", "input": "..."}` (input optional), or None when it is not that."""
    try:
        value = json.loads(text)
    except ValueError:
        return None
    if not isinstance(value, dict):
        return None
    request_id = value.get("request_id")
    if not isinstance(request_id, str) or not SNAPSHOT_REQUEST_ID.fullmatch(request_id):
        return None
    wanted = value.get("input")
    if wanted is not None and (not isinstance(wanted, str) or not 0 < len(wanted) <= 64):
        return None
    return CameraSnapshotRequest(request_id, wanted)


def snapshot_payload(
    request_id: str,
    input_id: str | None,
    jpeg: str | None,
    width: int | None,
    height: int | None,
    error: str | None,
) -> str:
    """The answer on `pi/camera/snapshot`: the picture as base64 JPEG with its size, or why there is none."""
    if jpeg is not None and width is not None and height is not None:
        body: dict[str, Any] = {"request_id": request_id, "input": input_id, "ok": True}
        body.update(jpeg=jpeg, width=width, height=height)
    else:
        body = {"request_id": request_id, "input": input_id, "ok": False, "error": error or "no picture"}
    return json.dumps(body, separators=(",", ":"))


def parse_kiosk_payload(text: str) -> str | None:
    """ "console" or "kiosk", and None for anything else. Exact: "CONSOLE" and " kiosk" are not valid."""
    if text in KIOSK_MODES:
        return text
    return None


def parse_availability_payload(text: str) -> bool | None:
    """True for "online", False for "offline", and None for anything else (including an empty, cleared message)."""
    if text == ONLINE:
        return True
    if text == OFFLINE:
        return False
    return None


def screen_payload(on: bool) -> str:
    """The payload for a panel that is on or off."""
    return "on" if on else "off"


def camera_payload(on: bool) -> str:
    """The payload for the camera switch: "ON" or "OFF"."""
    return CAMERA_ON if on else CAMERA_OFF


def button_payload(gesture: str) -> str:
    """The payload for a press: "single", "double" or "long", exactly. Anything else is a bug and raises."""
    if gesture not in BUTTON_GESTURES:
        raise ValueError(f"not a button gesture: {gesture!r}")
    return gesture


def presence_payload(present: bool) -> str:
    """The payload for someone there or nobody: "ON" or "OFF"."""
    return PRESENCE_ON if present else PRESENCE_OFF


def illuminance_payload(lux: float) -> str:
    """Lux to at most two decimal places, with no trailing zeros, as the contract wants ("0", "0.25", "12.5", "430").

    Rounds halves away from zero, as the temperature does. A reading below zero, or one that is not a number, is a bug
    in whatever read the sensor, so it raises and nothing is published. A value that rounds to zero is always "0",
    never "-0", and the text is never in exponent form, which the contract's pattern does not allow.
    """
    if not math.isfinite(lux) or lux < 0:
        raise ValueError(f"cannot format an illuminance of {lux}")
    rounded = Decimal(repr(lux)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    if rounded.is_zero():
        return "0"
    # Always written with two decimals, so there is a point to stop at: "12.50" is "12.5" and "100.00" is "100".
    return format(rounded, "f").rstrip("0").rstrip(".")


def presence_input_topic(input_id: str) -> str:
    """The name of one input's state topic, such as `pi/presence/radar`. The id is the one in the config."""
    return PRESENCE_INPUT.format(input_id=input_id)


def presence_input_payload(state: bool | None) -> str:
    """One input's state: "ON", "OFF", or "" for unknown (no reading yet, failed or blind), which is never "OFF"."""
    if state is None:
        return ""
    return presence_payload(state)


def presence_distance_payload(metres: float | None) -> str:
    """Metres to the nearest person, always with two decimals ("2.10", "0.35"), or "" for nobody in a zone.

    Rounds halves away from zero, as the illuminance does. A distance below zero or one that is not a number is a bug in
    whatever read the sensor, so it raises and nothing is published. The text never has an exponent or a minus sign, so
    a value that rounds to zero is "0.00".
    """
    if metres is None:
        return ""
    if not math.isfinite(metres) or metres < 0:
        raise ValueError(f"cannot format a distance of {metres}")
    return format(Decimal(repr(metres)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP), "f")


def presence_people_payload(people: int) -> str:
    """How many people the camera sees, as a whole number ("0", "2"). Never empty: a camera that has not counted, or
    can't, publishes nothing. A count below zero, or one that is not a whole number, is a bug and raises."""
    if isinstance(people, bool) or not isinstance(people, int) or people < 0:
        raise ValueError(f"cannot format a people count of {people!r}")
    return str(people)


# The contract's longest reason. The fusion's are short, so this only guards the limit.
MAX_REASON_LENGTH = 500
# What the detail says when the fusion has no answer yet, so `reason` is never empty.
NO_READING_REASON = "no reading yet"
# The input types whose distance is in the detail: a gpio pin or an LD2410 has none to give.
_DISTANCE_TYPES = ("ld2420_uart",)
_MOTION_TYPES = ("camera",)


def presence_detail_payload(snapshot: "FusionSnapshot") -> str:
    """The JSON for `pi/presence/detail`, from `PresenceFusion.snapshot()`: compact, and not ASCII-escaped.

    Every input has `present` (its own state, null when it has no reading, failed or blind: what `pi/presence/<id>`
    carries), `healthy`, `blind` and `ghosts`. An `ld2420_uart` input also has `distance_m` (two decimals, or null), and
    a `camera` input has `motion` (the share of the watched area that moved, three decimals, or null), `off` and
    `people` (how many people its person detector counted in its latest current run, or null: it has no current answer,
    or person detection is off or not working).
    """
    inputs: dict[str, dict[str, Any]] = {}
    for item in snapshot.inputs:
        entry: dict[str, Any] = {
            "present": item.present,
            "healthy": item.healthy,
            "blind": item.blind,
            "ghosts": item.ghosts,
        }
        if item.type in _DISTANCE_TYPES:
            entry["distance_m"] = _rounded_distance(item.distance_m)
        elif item.type in _MOTION_TYPES:
            entry["motion"] = None if item.motion is None else round(item.motion, 3)
            entry["people"] = item.people
            entry["off"] = item.off
        inputs[item.id] = entry
    detail = {
        "state": None if snapshot.state is None else presence_payload(snapshot.state),
        "mode": snapshot.mode,
        "reason": (snapshot.reason or NO_READING_REASON)[:MAX_REASON_LENGTH],
        "failed": snapshot.failed,
        "inputs": inputs,
    }
    return json.dumps(detail, separators=(",", ":"), ensure_ascii=False)


def _rounded_distance(metres: float | None) -> float | None:
    """A distance to two decimals as a number, for the JSON. Raises like `presence_distance_payload`."""
    if metres is None:
        return None
    return float(presence_distance_payload(metres))
