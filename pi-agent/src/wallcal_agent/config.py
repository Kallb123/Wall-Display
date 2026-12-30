"""The agent's config file: what it may contain, and what is wrong when it doesn't fit.

The rules mirror the app's config (calendar-app/server/config/schema.ts), so one id or prefix works in both.
Anything unknown is an error, which catches typos such as `dicovery`. Every error names the key it is about,
and no error ever repeats the password.
"""

import copy
import math
import re
from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from pathlib import Path, PurePosixPath
from typing import Any

import yaml

# One list of modes, kept with the code that runs them. fusion.py needs no PyYAML, so this import is cheap.
from . import discovery, topics
from .camera_light import GAIN_UNITY_RANGE, SCALE_RANGE, CameraLight
from .fusion import (
    DEFAULT_DECAY_S,
    DEFAULT_ROLES,
    FUSION_MODES,
    ROLES,
    UNCONFIRMABLE,
    FusionInput,
    FusionSettings,
)
from .mqtt_input import MqttValue, values_match
from .off_hours import OffHours, parse_clock
from .vision.protocol import (
    ACTIVE_INTERVAL_RANGE,
    DARK_LUMA_RANGE,
    DARK_LUX_RANGE,
    DEFAULT_SCREEN_SETTLE_S,
    FPS_RANGE,
    LEARN_RATE_RANGE,
    LIGHT_JUMP_RANGE,
    MAX_DEVICE_LENGTH,
    MAX_MASK_POLYGONS,
    MAX_MODEL_PATH_LENGTH,
    MAX_PER_MINUTE_RANGE,
    MAX_POLYGON_POINTS,
    MIN_AREA_RANGE,
    MIN_CONFIDENCE_RANGE,
    MIN_FRAMES_RANGE,
    PERSON_FORMATS,
    PERSON_RUNTIMES,
    PERSON_SIZE_RANGE,
    PERSON_SIZE_STEP,
    SCREEN_SETTLE_RANGE,
    STILL_INTERVAL_RANGE,
    CameraMotion,
    CameraPerson,
    CameraSettings,
    Polygon,
    ProtocolError,
    check_settings,
    default_model_path,
)

DEFAULT_CONFIG_PATH = Path("/etc/wallcal-agent/config.yaml")

_DISPLAY_ID = re.compile(r"^[a-z0-9][a-z0-9-]*$")
_CLIENT_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
# One or more `/`-separated levels. No `+` or `#` (topic wildcards) and no leading or trailing slash.
_DISCOVERY_PREFIX = re.compile(r"^[A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*$")

# An output name such as HDMI-A-1, DP-2 or eDP-1. It ends up as an argument to wlopm or wlr-randr, so it must be
# one plain word that can't be mistaken for an option (no leading hyphen) and has no spaces.
_OUTPUT_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]*$")

MIN_DIAGNOSTICS_INTERVAL = 5

SCREEN_BACKENDS = ("black", "cec", "output")
OUTPUT_TOOLS = ("wlopm", "wlr-randr")
MIN_SCREEN_POLL_SECONDS = 5

PRESENCE_SOURCES = ("gpio", "uart")
# The speeds the LD2410 can be set to. 256000 is how it leaves the factory.
UART_BAUDS = (9600, 19200, 38400, 57600, 115200, 230400, 256000, 460800)
# The kinds of input `presence.inputs` can list. `mqtt` reads another sensor's topic, and `camera` is the camera, which
# the separate `wallcal-vision` service watches (there can be only one, because there is one socket to it).
PRESENCE_INPUT_TYPES = ("gpio", "ld2410_uart", "ld2420_uart", "mqtt", "camera")
# Limits on an `mqtt` input's settings. A topic can be 65535 bytes in MQTT, but nothing a sensor publishes is near this.
MAX_MQTT_TOPIC_LENGTH = 256
MAX_MQTT_JSON_PATH_KEYS = 8
MAX_MQTT_VALUES = 16
MAX_MQTT_VALUE_LENGTH = 64
# The most a camera's device path may be, as the vision protocol has it.
MAX_CAMERA_DEVICE_LENGTH = MAX_DEVICE_LENGTH
MIN_MQTT_STALE_AFTER_S = 1
MAX_MQTT_STALE_AFTER_S = 86400
# The LD2420 has 16 distance gates of 0.7 m each, so it sees out to 11.2 m. These are the same numbers as GATES and
# RANGE_METRES in hardware/ld2420.py, which this module does not import (the hardware package must stay free of the
# config loader and the other way round); a test checks that they match.
LD2420_GATES = 16
LD2420_RANGE_M = 11.2
# The most a gate's energy or threshold can be: the sensor's own values are 16-bit.
LD2420_MAX_THRESHOLD = 65535
# The id the one input of the old single-sensor form goes by.
LEGACY_PRESENCE_INPUT_ID = "presence"
# Ids an input may not have: `pi/presence/<id>` would be the same topic as one of the other presence topics.
RESERVED_PRESENCE_INPUT_IDS = ("detail", "distance", "people")
PRESENCE_INPUT_ID = re.compile(r"[A-Za-z0-9_-]{1,32}")
MAX_PRESENCE_INPUTS = 8

LIGHT_CHIPS = ("veml7700", "bh1750")
# The I2C addresses each chip can answer on. The VEML7700 has just the one. The BH1750 has two, picked by its ADDR pin
# (low is 0x23, high is 0x5c).
LIGHT_ADDRESSES = {"veml7700": (0x10,), "bh1750": (0x23, 0x5C)}


class ConfigError(Exception):
    """The config can't be used. The message is for the person who wrote it, so it reads as plain English."""


@dataclass(frozen=True)
class MqttConfig:
    host: str
    client_id: str
    port: int = 1883
    username: str | None = None
    # Left out of repr so it can't reach a log by accident.
    password: str | None = field(default=None, repr=False)
    tls: bool = False
    discovery: bool = True
    discovery_prefix: str = "homeassistant"
    # True when the host is the server profile's default and was not set by the file or the environment (for the log).
    host_from_server_profile: bool = False


@dataclass(frozen=True)
class SensorsConfig:
    """Which sensors are wired to this Pi. Their settings are in `ButtonConfig`, `PresenceConfig` and `LightConfig`."""

    button: bool = False
    presence: bool = False
    light: bool = False


@dataclass(frozen=True)
class CecConfig:
    """The `cec` back end: which device on the HDMI CEC bus to switch."""

    # CEC logical address, 0 to 15. 0 is the TV, which is what a wall panel is.
    device: int = 0
    # After turning the monitor on, also make the Pi the active source (CEC Active Source), so a monitor that had
    # switched to one of its own apps or a cast comes back to the wall. Off for a monitor that mishandles it.
    take_input: bool = True


@dataclass(frozen=True)
class OutputConfig:
    """The `output` back end: switching an output off in the kiosk's Wayland compositor."""

    tool: str = "wlopm"
    name: str = "HDMI-A-1"
    # The kiosk's Wayland socket. The service has no desktop session of its own, so it is told where to connect.
    wayland_display: str = "/run/user/1000/wayland-0"


@dataclass(frozen=True)
class ScreenConfig:
    """How the agent turns the panel on and off, and how often it checks the panel's real state."""

    backend: str = "black"
    cec: CecConfig = field(default_factory=CecConfig)
    output: OutputConfig = field(default_factory=OutputConfig)
    command_timeout_seconds: int = 10
    # 0 means never poll: the state is only published after a request, and when the agent connects.
    poll_seconds: int = 60


@dataclass(frozen=True)
class ButtonConfig:
    """The push button: where it is wired, and how long each part of a press may take. Times are milliseconds."""

    # BCM number, not the pin's place on the header. The button goes between this GPIO and ground.
    pin: int = 17
    # An edge only counts once the input has stayed that way this long, so contact bounce is not read as presses.
    bounce_ms: int = 30
    # The longest gap from letting go to pressing again that still makes a double press.
    double_press_ms: int = 400
    # Held this long, it is a long press, reported while the button is still down.
    long_press_ms: int = 1000


@dataclass(frozen=True)
class UartConfig:
    """The `uart` presence source: which serial port the LD2410 is on, and how fast."""

    # The Pi's own UART, whichever of its two it is on this model. Needs the serial port switched on in raspi-config.
    device: str = "/dev/serial0"
    baud: int = 256000


@dataclass(frozen=True)
class Ld2420Config:
    """The `ld2420_uart` input: which serial port the LD2420 is on, and the zone and thresholds that decide presence."""

    device: str = "/dev/serial0"
    # None: try the likely speeds until the sensor answers.
    baud: int | None = None
    # Only someone between these two distances counts. Metres.
    min_m: float = 0
    max_m: float = LD2420_RANGE_M
    # Energy above which someone arrives, and below which they are gone, for each of the 16 gates. None: the maker's
    # factory values, which hardware/ld2420.py holds.
    arrive: tuple[int, ...] | None = None
    stay: tuple[int, ...] | None = None


@dataclass(frozen=True)
class MqttInputConfig:
    """The `mqtt` input: another sensor's topic, and how to read a yes or a no from what it sends."""

    # The topic to read. No wildcards, and not one of this agent's own topics.
    topic: str = ""
    # One field of a JSON object payload, as its keys from the outside in (`a.b` is ("a", "b")). None: the whole payload
    # is the value.
    json_path: tuple[str, ...] | None = None
    # The values that mean someone is there, and that nobody is. Text is exact (case and all); true and 1 are different.
    on: tuple[MqttValue, ...] = (True, "ON")
    off: tuple[MqttValue, ...] = (False, "OFF")
    # No message that gives a yes or no for this long means the input has failed. None: never. Seconds.
    stale_after_s: float | None = None


@dataclass(frozen=True)
class PresenceConfig:
    """The mmWave presence sensor: how the agent reads it, and how long a change must last to count."""

    # gpio reads the LD2410's OUT pin as a plain input. uart reads its data frames, which tell more but need the
    # serial port.
    source: str = "gpio"
    # BCM number, not the pin's place on the header. Used by the gpio source. GPIO27 is physical pin 13.
    pin: int = 27
    # A change only counts once it has held this long, so a person walking past the edge of the beam, or the
    # sensor flickering, doesn't make the screen flap. Milliseconds.
    hold_ms: int = 500
    uart: UartConfig = field(default_factory=UartConfig)
    # The multi-input form. Empty for the old form above (`source`, `pin`, `uart`), which means one LD2410. A config
    # uses one form or the other: with `inputs`, `source`, `pin` and `uart` are left at their defaults and unused.
    inputs: tuple["PresenceInputConfig", ...] = ()
    fusion: "FusionConfig" = field(default_factory=lambda: FusionConfig())
    # `pi/presence/distance` is published when the nearest distance moves by at least this much from the last one
    # published (and when it appears or goes). Metres. Only means something with an ld2420_uart input.
    distance_report_m: float = 0.1

    def effective_inputs(self) -> tuple["PresenceInputConfig", ...]:
        """The inputs to read: `inputs`, or for the old form the one LD2410 it describes."""
        if self.inputs:
            return self.inputs
        return (
            PresenceInputConfig(
                id=LEGACY_PRESENCE_INPUT_ID,
                type="gpio" if self.source == "gpio" else "ld2410_uart",
                hold_ms=self.hold_ms,
                pin=self.pin,
                uart=self.uart,
            ),
        )


@dataclass(frozen=True)
class PresenceInputConfig:
    """One entry under `presence.inputs`: a sensor the agent reads, debounced on its own."""

    # 1 to 32 letters, digits, - and _. Used in logs, and later in topics and Home Assistant entity names.
    id: str
    # One of PRESENCE_INPUT_TYPES.
    type: str
    # This input's own hold. Left out of the config, it is `presence.hold_ms`. Milliseconds.
    hold_ms: int = 500
    # BCM number. Used by the gpio type.
    pin: int = 27
    # Used by the ld2410_uart type.
    uart: UartConfig = field(default_factory=UartConfig)
    # Used by the ld2420_uart type.
    ld2420: Ld2420Config = field(default_factory=Ld2420Config)
    # Used by the mqtt type.
    mqtt: MqttInputConfig = field(default_factory=MqttInputConfig)
    # Used by the camera type. The same object goes to `wallcal-vision` over its socket.
    camera: CameraSettings = field(default_factory=CameraSettings)
    # Used by the camera type: the hours in which the camera is off whatever its switch says. None: no such hours.
    off_hours: OffHours | None = None
    # Used by the camera type: estimate the room's light from the camera, for a Pi with no light sensor (see
    # camera_light.py). None: it doesn't.
    camera_light: CameraLight | None = None
    # Used by the camera type: how long its motion is left out after the panel is switched on or off. 0: not at all.
    screen_settle_s: float = DEFAULT_SCREEN_SETTLE_S
    # Used by the camera type: close it while the app ignores its presence (pi/camera/ignored).
    pause_when_ignored: bool = True
    # What this input does in `confirm` mode, from ROLES. None: the type's usual roles (DEFAULT_ROLES).
    roles: tuple[str, ...] | None = None
    # For `score` mode. None: the type's usual weight (fusion.DEFAULT_WEIGHTS). 0 to 10.
    weight: float | None = None
    # For `score` mode: how long its yes takes to fade out once it stops. Seconds.
    decay_s: float = DEFAULT_DECAY_S
    # The ld2420_uart type, in `confirm` mode: someone this close, in metres, needs no one to confirm them.
    trust_within_m: float | None = None

    def effective_roles(self) -> tuple[str, ...]:
        """The roles this input plays: the ones in the config, or the usual ones for its type."""
        return self.roles or DEFAULT_ROLES[self.type]

    def fusion_input(self) -> FusionInput:
        """This input as the fusion sees it. The agent builds its fusion from this, and so do the tools that run a
        config's filters off the Pi (replaying a recording), so they can't drift apart."""
        return FusionInput(
            self.id,
            self.hold_ms / 1000,
            self.type,
            self.effective_roles(),
            self.weight,
            self.decay_s,
            self.trust_within_m,
            self.mqtt.stale_after_s,
        )

    def where(self) -> str:
        """Where the sensor is, for the log: `GPIO27`, `/dev/serial0 (UART)`, `zigbee2mqtt/hall (MQTT)` or
        `/dev/video0 (camera)`."""
        if self.type == "gpio":
            return f"GPIO{self.pin}"
        if self.type == "camera":
            return f"{self.camera.device} (camera)"
        if self.type == "mqtt":
            return f"{self.mqtt.topic} (MQTT)"
        device = self.ld2420.device if self.type == "ld2420_uart" else self.uart.device
        return f"{device} (UART)"


@dataclass(frozen=True)
class FusionConfig:
    """How the inputs' answers are combined into the one `pi/presence`."""

    # One of FUSION_MODES.
    mode: str = "any"
    # One more hold on the combined answer, after each input's own. Milliseconds.
    hold_ms: int = 0
    # `confirm`: how far apart, either way, a trigger and a confirmation may be. Seconds.
    confirm_window_s: float = 5.0
    # `confirm`: one of UNCONFIRMABLE, what to do when nothing that can confirm is able to see.
    unconfirmable: str = "trust_trigger"
    # `confirm`: how long an input with the veto role must have seen nobody to end presence. None: no veto. Seconds.
    veto_after_s: float | None = None
    # `score`: on at or above `on_score`, off below `off_score`, which is lower so it doesn't flap.
    on_score: float = 1.0
    off_score: float = 0.4

    def fusion_settings(self) -> FusionSettings:
        """These settings as `PresenceFusion` takes them (the hold in seconds, not milliseconds)."""
        return FusionSettings(
            mode=self.mode,
            hold=self.hold_ms / 1000,
            confirm_window_s=self.confirm_window_s,
            unconfirmable=self.unconfirmable,
            veto_after_s=self.veto_after_s,
            on_score=self.on_score,
            off_score=self.off_score,
        )


@dataclass(frozen=True)
class LightConfig:
    """The ambient light sensor: which chip and where it is, how often it is read, and what counts as a change."""

    # veml7700 or bh1750. Both are small breakout boards on the Pi's I2C pins.
    chip: str = "veml7700"
    # The I2C bus number: /dev/i2c-<bus>. Bus 1 is the one on the header's pins 3 and 5.
    bus: int = 1
    # Left out of the config, this is the chip's own address (`parse_config` fills it in). A `LightConfig` made by
    # hand for another chip must say so.
    address: int = 0x10
    # How often the sensor is read. Most readings are not published: see `change_percent` and `report_seconds`.
    sample_ms: int = 1000
    # A reading is published when it differs from the last one published by at least this share of it...
    change_percent: int = 10
    # ...and by at least this many lux, so flicker in a dark room isn't a change.
    change_lux: float = 0.5
    # The longest a reading goes unpublished, so Home Assistant can tell a steady room from a dead sensor.
    report_seconds: int = 30


@dataclass(frozen=True)
class FallbackConfig:
    """What the agent does on its own when the app is away: take over the screen with local presence rules and the
    screen-off times of the display's schedule."""

    # Without sensors.presence it follows the screen-off times alone.
    enabled: bool = True
    # How long the app must be offline (or the broker unreachable) before the agent takes over. Minutes.
    timeout_minutes: int = 5
    # With nobody there this long (counted from the take-over at the earliest), the agent turns the screen off. Minutes.
    off_after_minutes: int = 10


@dataclass(frozen=True)
class Config:
    display_id: str
    mqtt: MqttConfig
    diagnostics_interval_seconds: int = 60
    sensors: SensorsConfig = field(default_factory=SensorsConfig)
    screen: ScreenConfig = field(default_factory=ScreenConfig)
    button: ButtonConfig = field(default_factory=ButtonConfig)
    presence: PresenceConfig = field(default_factory=PresenceConfig)
    light: LightConfig = field(default_factory=LightConfig)
    fallback: FallbackConfig = field(default_factory=FallbackConfig)

    def enabled_sensors(self) -> list[str]:
        """The names of the sensors switched on, in a fixed order."""
        return [name for name in ("button", "presence", "light") if getattr(self.sensors, name)]


def _check_keys(data: dict[Any, Any], path: str, allowed: tuple[str, ...]) -> None:
    for key in data:
        if key not in allowed:
            where = f"{path}.{key}" if path else str(key)
            raise ConfigError(f"{where}: unknown key (allowed here: {', '.join(allowed)})")


def _mapping(value: Any, path: str) -> dict[Any, Any]:
    if not isinstance(value, dict):
        raise ConfigError(f"{path}: must be a mapping of settings")
    return value


def _text(data: dict[Any, Any], key: str, path: str) -> str | None:
    """A string setting, or None when left out. Numbers are refused: a YAML `password: 1234` is an int."""
    if key not in data or data[key] is None:
        return None
    value = data[key]
    if not isinstance(value, str):
        raise ConfigError(f"{path}: must be text (put it in quotes if it looks like a number)")
    return value


def _flag(data: dict[Any, Any], key: str, path: str, default: bool) -> bool:
    if key not in data or data[key] is None:
        return default
    value = data[key]
    if not isinstance(value, bool):
        raise ConfigError(f"{path}: must be true or false")
    return value


def _whole_number(data: dict[Any, Any], key: str, path: str, default: int, message: str) -> int:
    if key not in data or data[key] is None:
        return default
    value = data[key]
    # bool is a kind of int in Python, so `port: true` would otherwise slip through.
    if isinstance(value, bool) or not isinstance(value, int):
        raise ConfigError(f"{path}: {message}")
    return value


def _parse_mqtt(data: Any, display_id: str) -> MqttConfig:
    section = _mapping(data, "mqtt")
    _check_keys(
        section,
        "mqtt",
        ("host", "port", "username", "password", "tls", "client_id", "discovery", "discovery_prefix"),
    )

    host = _text(section, "host", "mqtt.host")
    if host is None or host.strip() == "":
        raise ConfigError("mqtt.host: is required (the broker's host name or address)")
    if re.search(r"\s", host) or "://" in host:
        raise ConfigError("mqtt.host: must be just a host name or address, such as homeserver.local")

    port = _whole_number(section, "port", "mqtt.port", 1883, "must be 1 to 65535")
    if not 1 <= port <= 65535:
        raise ConfigError("mqtt.port: must be 1 to 65535")

    username = _text(section, "username", "mqtt.username")
    if username is not None and username == "":
        raise ConfigError("mqtt.username: must not be empty (leave it out for no login)")
    password = _text(section, "password", "mqtt.password")
    if password is not None and password == "":
        raise ConfigError("mqtt.password: must not be empty (leave it out for no password)")
    if password is not None and username is None:
        raise ConfigError("mqtt.password: needs a username as well (a password on its own is not sent)")

    client_id = _text(section, "client_id", "mqtt.client_id")
    if client_id is None:
        client_id = f"wallcal-pi-{display_id}"
    if not _CLIENT_ID.match(client_id):
        raise ConfigError("mqtt.client_id: must be 1 to 64 letters, digits, hyphens and underscores")

    prefix = _text(section, "discovery_prefix", "mqtt.discovery_prefix")
    if prefix is None:
        prefix = "homeassistant"
    if not _DISCOVERY_PREFIX.match(prefix):
        raise ConfigError(
            "mqtt.discovery_prefix: must be one or more topic levels of letters, digits, hyphens and underscores, "
            "such as homeassistant (no wildcards, no leading or trailing slash)"
        )

    return MqttConfig(
        host=host.strip(),
        client_id=client_id,
        port=port,
        username=username,
        password=password,
        tls=_flag(section, "tls", "mqtt.tls", False),
        discovery=_flag(section, "discovery", "mqtt.discovery", True),
        discovery_prefix=prefix,
    )


def _parse_sensors(data: Any) -> SensorsConfig:
    if data is None:
        return SensorsConfig()
    section = _mapping(data, "sensors")
    _check_keys(section, "sensors", ("button", "presence", "light"))
    return SensorsConfig(
        button=_flag(section, "button", "sensors.button", False),
        presence=_flag(section, "presence", "sensors.presence", False),
        light=_flag(section, "light", "sensors.light", False),
    )


def _parse_cec(data: Any) -> CecConfig:
    if data is None:
        return CecConfig()
    section = _mapping(data, "screen.cec")
    _check_keys(section, "screen.cec", ("device", "take_input"))
    device = _whole_number(section, "device", "screen.cec.device", 0, "must be a CEC logical address, 0 to 15")
    if not 0 <= device <= 15:
        raise ConfigError("screen.cec.device: must be a CEC logical address, 0 to 15")
    return CecConfig(device=device, take_input=_flag(section, "take_input", "screen.cec.take_input", True))


def _parse_output(data: Any) -> OutputConfig:
    if data is None:
        return OutputConfig()
    section = _mapping(data, "screen.output")
    _check_keys(section, "screen.output", ("tool", "name", "wayland_display"))

    tool = _text(section, "tool", "screen.output.tool")
    if tool is None:
        tool = "wlopm"
    if tool not in OUTPUT_TOOLS:
        raise ConfigError(f"screen.output.tool: must be one of {', '.join(OUTPUT_TOOLS)}")

    name = _text(section, "name", "screen.output.name")
    if name is None:
        name = "HDMI-A-1"
    if not _OUTPUT_NAME.match(name):
        raise ConfigError(
            "screen.output.name: must be one output name such as HDMI-A-1 "
            "(letters, digits and - _ . :, no spaces, not starting with a hyphen)"
        )

    wayland_display = _text(section, "wayland_display", "screen.output.wayland_display")
    if wayland_display is None:
        wayland_display = "/run/user/1000/wayland-0"
    path = PurePosixPath(wayland_display)
    if not path.is_absolute() or wayland_display.endswith("/") or "\0" in wayland_display:
        raise ConfigError(
            "screen.output.wayland_display: must be the absolute path of the Wayland socket, "
            "such as /run/user/1000/wayland-0"
        )
    return OutputConfig(tool=tool, name=name, wayland_display=wayland_display)


def _parse_screen(data: Any) -> ScreenConfig:
    if data is None:
        return ScreenConfig()
    section = _mapping(data, "screen")
    _check_keys(section, "screen", ("backend", "cec", "output", "command_timeout_seconds", "poll_seconds"))

    backend = _text(section, "backend", "screen.backend")
    if backend is None:
        backend = "black"
    if backend not in SCREEN_BACKENDS:
        raise ConfigError(f"screen.backend: must be one of {', '.join(SCREEN_BACKENDS)}")

    timeout = _whole_number(
        section,
        "command_timeout_seconds",
        "screen.command_timeout_seconds",
        10,
        "must be a whole number of seconds, 1 to 60",
    )
    if not 1 <= timeout <= 60:
        raise ConfigError("screen.command_timeout_seconds: must be a whole number of seconds, 1 to 60")

    poll = _whole_number(
        section,
        "poll_seconds",
        "screen.poll_seconds",
        60,
        f"must be a whole number of seconds, at least {MIN_SCREEN_POLL_SECONDS} (or 0 to never check)",
    )
    if poll != 0 and poll < MIN_SCREEN_POLL_SECONDS:
        raise ConfigError(f"screen.poll_seconds: must be at least {MIN_SCREEN_POLL_SECONDS} (or 0 to never check)")

    # Both sub-blocks are checked whichever back end is chosen, so a mistake is found now and not on the day
    # someone switches back end.
    return ScreenConfig(
        backend=backend,
        cec=_parse_cec(section.get("cec")),
        output=_parse_output(section.get("output")),
        command_timeout_seconds=timeout,
        poll_seconds=poll,
    )


def _milliseconds(data: dict[Any, Any], key: str, default: int, low: int, high: int) -> int:
    """A `button.<key>` setting in milliseconds, which must be a whole number from `low` to `high`."""
    path = f"button.{key}"
    message = f"must be a whole number of milliseconds, {low} to {high}"
    value = _whole_number(data, key, path, default, message)
    if not low <= value <= high:
        raise ConfigError(f"{path}: {message}")
    return value


def _parse_button(data: Any) -> ButtonConfig:
    if data is None:
        return ButtonConfig()
    section = _mapping(data, "button")
    _check_keys(section, "button", ("pin", "bounce_ms", "double_press_ms", "long_press_ms"))

    pin = _whole_number(section, "pin", "button.pin", 17, "must be a BCM GPIO number, 0 to 27")
    if not 0 <= pin <= 27:
        raise ConfigError("button.pin: must be a BCM GPIO number, 0 to 27")

    return ButtonConfig(
        pin=pin,
        bounce_ms=_milliseconds(section, "bounce_ms", 30, 0, 200),
        double_press_ms=_milliseconds(section, "double_press_ms", 400, 100, 2000),
        long_press_ms=_milliseconds(section, "long_press_ms", 1000, 300, 10000),
    )


def _parse_uart(data: Any) -> UartConfig:
    if data is None:
        return UartConfig()
    section = _mapping(data, "presence.uart")
    _check_keys(section, "presence.uart", ("device", "baud"))

    return UartConfig(
        device=_serial_device(section, "presence.uart.device"),
        baud=_serial_baud(section, "presence.uart.baud"),
    )


def _serial_device(data: dict[Any, Any], path: str) -> str:
    device = _text(data, "device", path)
    if device is None:
        device = "/dev/serial0"
    # The path is opened as it stands, so it must be one plain absolute path to a device.
    if not PurePosixPath(device).is_absolute() or device.endswith("/") or "\0" in device:
        raise ConfigError(f"{path}: must be the absolute path of the serial port, such as /dev/serial0")
    return device


def _serial_baud(data: dict[Any, Any], path: str) -> int:
    message = f"must be one of {', '.join(str(baud) for baud in UART_BAUDS)}"
    baud = _whole_number(data, "baud", path, 256000, message)
    if baud not in UART_BAUDS:
        raise ConfigError(f"{path}: {message}")
    return baud


def _gpio_pin(data: dict[Any, Any], path: str) -> int:
    pin = _whole_number(data, "pin", path, 27, "must be a BCM GPIO number, 0 to 27")
    if not 0 <= pin <= 27:
        raise ConfigError(f"{path}: must be a BCM GPIO number, 0 to 27")
    return pin


def _presence_hold(data: dict[Any, Any], path: str, default: int) -> int:
    message = "must be a whole number of milliseconds, 0 to 10000"
    hold = _whole_number(data, "hold_ms", path, default, message)
    if not 0 <= hold <= 10000:
        raise ConfigError(f"{path}: {message}")
    return hold


def _parse_presence_input(data: Any, index: int, default_hold: int) -> PresenceInputConfig:
    path = f"presence.inputs[{index}]"
    section = _mapping(data, path)

    input_id = _text(section, "id", f"{path}.id")
    if input_id is None:
        raise ConfigError(f"{path}.id: is required")
    if not PRESENCE_INPUT_ID.fullmatch(input_id):
        raise ConfigError(f"{path}.id: must be 1 to 32 letters, digits, - and _")
    if input_id in RESERVED_PRESENCE_INPUT_IDS:
        raise ConfigError(
            f"{path}.id: {input_id} is the name of a presence topic (pi/presence/{input_id}), so an input can't "
            f"have it. Not allowed: {', '.join(RESERVED_PRESENCE_INPUT_IDS)}"
        )

    kind = _text(section, "type", f"{path}.type")
    if kind is None:
        raise ConfigError(f"{path}.type: is required")
    if kind not in PRESENCE_INPUT_TYPES:
        raise ConfigError(f"{path}.type: must be one of {', '.join(PRESENCE_INPUT_TYPES)}")

    # YAML 1.1, which PyYAML follows, reads an unquoted `on:` and `off:` as the booleans true and false. They are the
    # mqtt type's keys, so they are put back (a key that is a bool means nothing anywhere else).
    if kind == "mqtt":
        section = {("on" if key is True else "off" if key is False else key): value for key, value in section.items()}

    # Each type has its own settings, so a pin on a serial input is a mistake worth naming rather than ignoring.
    type_keys = {
        "gpio": ("pin",),
        "ld2410_uart": ("device", "baud"),
        "ld2420_uart": ("device", "baud", "min_m", "max_m", "thresholds", "trust_within_m"),
        "mqtt": ("topic", "json_path", "on", "off", "stale_after_s"),
        "camera": (
            "device",
            "dark_luma",
            "dark_lux",
            "motion",
            "person",
            "off_hours",
            "light",
            "screen_settle_s",
            "pause_when_ignored",
        ),
    }[kind]
    fusion_keys = ("roles", "weight", "decay_s")
    _check_keys(section, path, ("id", "type", "hold_ms", *type_keys, *fusion_keys))

    hold = _presence_hold(section, f"{path}.hold_ms", default_hold)
    fusion = {
        "roles": _parse_roles(section.get("roles"), f"{path}.roles"),
        "weight": _optional_number(section, "weight", f"{path}.weight", 0, 10, "must be a number, 0 to 10"),
        "decay_s": _number_between(
            section, "decay_s", f"{path}.decay_s", DEFAULT_DECAY_S, 0, 600, "must be a number of seconds, 0 to 600"
        ),
    }
    if kind == "gpio":
        return PresenceInputConfig(
            id=input_id, type=kind, hold_ms=hold, pin=_gpio_pin(section, f"{path}.pin"), **fusion
        )
    if kind == "ld2420_uart":
        return PresenceInputConfig(
            id=input_id,
            type=kind,
            hold_ms=hold,
            ld2420=_parse_ld2420(section, path),
            trust_within_m=_parse_trust_within(section, path),
            **fusion,
        )
    if kind == "mqtt":
        return PresenceInputConfig(
            id=input_id, type=kind, hold_ms=hold, mqtt=_parse_mqtt_input(section, path), **fusion
        )
    if kind == "camera":
        return PresenceInputConfig(
            id=input_id,
            type=kind,
            hold_ms=hold,
            camera=_parse_camera(section, path),
            off_hours=_parse_off_hours(section.get("off_hours"), f"{path}.off_hours"),
            camera_light=_parse_camera_light(section.get("light"), f"{path}.light"),
            screen_settle_s=_bounded(
                section,
                "screen_settle_s",
                path,
                DEFAULT_SCREEN_SETTLE_S,
                SCREEN_SETTLE_RANGE,
                "a number of seconds",
            ),
            pause_when_ignored=_flag(section, "pause_when_ignored", f"{path}.pause_when_ignored", True),
            **fusion,
        )
    uart = UartConfig(device=_serial_device(section, f"{path}.device"), baud=_serial_baud(section, f"{path}.baud"))
    return PresenceInputConfig(id=input_id, type=kind, hold_ms=hold, uart=uart, **fusion)


def _parse_camera(section: dict[Any, Any], path: str) -> CameraSettings:
    """The `camera` input's settings. The limits are the vision protocol's own, so a camera that loads always encodes:
    `check_settings` has the last word, and turns what it finds into a config error."""
    defaults = CameraSettings()
    device = _text(section, "device", f"{path}.device")
    if device is None:
        device = defaults.device
    # The service opens it as it stands, from a sandbox that allows video devices only.
    if (
        not PurePosixPath(device).is_absolute()
        or not device.startswith("/dev/")
        or device.endswith("/")
        or "\0" in device
        or "\n" in device
        or len(device) > MAX_CAMERA_DEVICE_LENGTH
    ):
        raise ConfigError(
            f"{path}.device: must be the absolute path of a video device under /dev/, "
            "such as /dev/video0 or /dev/v4l/by-id/usb-...-video-index0"
        )
    dark_luma = _bounded(section, "dark_luma", path, defaults.dark_luma, DARK_LUMA_RANGE, "a brightness")
    dark_lux = _bounded(section, "dark_lux", path, defaults.dark_lux, DARK_LUX_RANGE, "a number of lux")
    camera = CameraSettings(
        device=device,
        dark_luma=dark_luma,
        dark_lux=dark_lux,
        motion=_parse_camera_motion(section.get("motion"), f"{path}.motion"),
        person=_parse_camera_person(section.get("person"), f"{path}.person"),
    )
    try:
        check_settings(camera)
    except ProtocolError as error:
        raise ConfigError(f"{path}: {error}") from None
    return camera


def _parse_camera_light(data: Any, path: str) -> CameraLight | None:
    """`light: true`, or `light: {scale: 1.2, gain_unity: 32}`: estimate the room's light from this camera. Left out,
    `false` or null: it doesn't."""
    if data is None or data is False:
        return None
    if data is True:
        return CameraLight()
    section = _mapping(data, path)
    _check_keys(section, path, ("scale", "gain_unity"))
    low, high = SCALE_RANGE
    scale = _number_between(section, "scale", f"{path}.scale", 1.0, low, high, f"must be a number, {low:g} to {high:g}")
    low, high = GAIN_UNITY_RANGE
    gain_unity = _optional_number(
        section,
        "gain_unity",
        f"{path}.gain_unity",
        low,
        high,
        f"must be the camera's raw gain at 1x, {low:g} to {high:g}",
    )
    return CameraLight(scale=scale, gain_unity=gain_unity)


def _parse_off_hours(data: Any, path: str) -> OffHours | None:
    """`off_hours: {from: "23:00", to: "06:30"}`: both times, as quoted `HH:MM` text, which may cross midnight."""
    if data is None:
        return None
    section = _mapping(data, path)
    _check_keys(section, path, ("from", "to"))
    minutes = {}
    for key in ("from", "to"):
        if section.get(key) is None:
            raise ConfigError(f"{path}.{key}: is required")
        value = section[key]
        if not isinstance(value, str):
            # PyYAML reads an unquoted 23:00 as a base 60 number (1380), so the time never arrives as text.
            raise ConfigError(f'{path}.{key}: must be text, so put the time in quotes, such as "23:00"')
        try:
            minutes[key] = parse_clock(value.strip())
        except ValueError as error:
            raise ConfigError(f"{path}.{key}: {error}") from None
    if minutes["from"] == minutes["to"]:
        raise ConfigError(
            f"{path}: from and to must be different times (the same time would be none of the day or all)"
        )
    return OffHours(start=minutes["from"], end=minutes["to"])


def _bounded(
    data: dict[Any, Any], key: str, path: str, default: float, bounds: tuple[float, float], what: str
) -> float:
    """A camera setting that must be a number within the protocol's limits for it."""
    low, high = bounds
    return _number_between(data, key, f"{path}.{key}", default, low, high, f"must be {what}, {low:g} to {high:g}")


def _parse_camera_motion(data: Any, path: str) -> CameraMotion:
    defaults = CameraMotion()
    if data is None:
        return defaults
    section = _mapping(data, path)
    _check_keys(section, path, ("fps", "idle_fps", "learn_rate", "min_area", "min_frames", "light_jump", "mask"))
    fps = _bounded(section, "fps", path, defaults.fps, FPS_RANGE, "a number of frames a second")
    idle_fps = _bounded(section, "idle_fps", path, defaults.idle_fps, FPS_RANGE, "a number of frames a second")
    if idle_fps > fps:
        raise ConfigError(f"{path}.idle_fps: must not be more than fps ({fps:g})")
    low, high = MIN_FRAMES_RANGE
    frames_message = f"must be a whole number of frames, {low} to {high}"
    min_frames = _whole_number(section, "min_frames", f"{path}.min_frames", defaults.min_frames, frames_message)
    if not low <= min_frames <= high:
        raise ConfigError(f"{path}.min_frames: {frames_message}")
    return CameraMotion(
        fps=fps,
        idle_fps=idle_fps,
        learn_rate=_bounded(section, "learn_rate", path, defaults.learn_rate, LEARN_RATE_RANGE, "a share"),
        min_area=_bounded(section, "min_area", path, defaults.min_area, MIN_AREA_RANGE, "a share of the frame"),
        min_frames=min_frames,
        light_jump=_bounded(section, "light_jump", path, defaults.light_jump, LIGHT_JUMP_RANGE, "a share"),
        mask=_parse_camera_mask(section.get("mask"), f"{path}.mask"),
    )


def _parse_camera_person(data: Any, path: str) -> CameraPerson:
    """The camera's optional `person:` block, for the person detector in `wallcal-vision`. Every value is checked
    even with `enabled: false`, so a mistake shows now and not the day someone switches it on. The limits are the
    protocol's. Whether the model file is there is not checked: the service reads it, in its sandbox, and says in its
    reports (and so in the agent's log) when it can't."""
    defaults = CameraPerson()
    if data is None:
        return defaults
    section = _mapping(data, path)
    _check_keys(
        section,
        path,
        (
            "enabled",
            "model",
            "model_format",
            "size",
            "runtime",
            "min_confidence",
            "active_interval_s",
            "still_interval_s",
            "max_per_minute",
        ),
    )
    model = _text(section, "model", f"{path}.model")
    if model is None:
        model = defaults.model
    if (
        not PurePosixPath(model).is_absolute()
        or model.endswith("/")
        or "\0" in model
        or "\n" in model
        or len(model) > MAX_MODEL_PATH_LENGTH
    ):
        raise ConfigError(f"{path}.model: must be the absolute path of a model file, such as {default_model_path()}")
    model_format = _text(section, "model_format", f"{path}.model_format")
    if model_format is None:
        model_format = defaults.model_format
    if model_format not in PERSON_FORMATS:
        raise ConfigError(f"{path}.model_format: must be one of {', '.join(PERSON_FORMATS)}")
    runtime = _text(section, "runtime", f"{path}.runtime")
    if runtime is None:
        runtime = defaults.runtime
    if runtime not in PERSON_RUNTIMES:
        raise ConfigError(f"{path}.runtime: must be one of {', '.join(PERSON_RUNTIMES)}")
    low, high = PERSON_SIZE_RANGE
    size_message = f"must be a multiple of {PERSON_SIZE_STEP} pixels, {low} to {high}"
    size = _whole_number(section, "size", f"{path}.size", defaults.size, size_message)
    if not low <= size <= high or size % PERSON_SIZE_STEP:
        raise ConfigError(f"{path}.size: {size_message}")
    low, high = MAX_PER_MINUTE_RANGE
    runs_message = f"must be a whole number of runs, {low} to {high}"
    max_per_minute = _whole_number(
        section, "max_per_minute", f"{path}.max_per_minute", defaults.max_per_minute, runs_message
    )
    if not low <= max_per_minute <= high:
        raise ConfigError(f"{path}.max_per_minute: {runs_message}")
    active = _bounded(
        section, "active_interval_s", path, defaults.active_interval_s, ACTIVE_INTERVAL_RANGE, "a number of seconds"
    )
    still = _bounded(
        section, "still_interval_s", path, defaults.still_interval_s, STILL_INTERVAL_RANGE, "a number of seconds"
    )
    if active > still:
        raise ConfigError(f"{path}.active_interval_s: must not be more than still_interval_s ({still:g})")
    return CameraPerson(
        enabled=_flag(section, "enabled", f"{path}.enabled", defaults.enabled),
        model=model,
        model_format=model_format,
        size=size,
        runtime=runtime,
        min_confidence=_bounded(
            section, "min_confidence", path, defaults.min_confidence, MIN_CONFIDENCE_RANGE, "a score"
        ),
        active_interval_s=active,
        still_interval_s=still,
        max_per_minute=max_per_minute,
    )


def _parse_camera_mask(data: Any, path: str) -> tuple[Polygon, ...]:
    """Areas to ignore: up to MAX_MASK_POLYGONS polygons, each 3 or more [x, y] points as fractions of the frame."""
    if data is None:
        return ()
    if not isinstance(data, list) or len(data) > MAX_MASK_POLYGONS:
        raise ConfigError(
            f"{path}: must be a list of at most {MAX_MASK_POLYGONS} polygons, each a list of [x, y] points"
        )
    polygons: list[Polygon] = []
    for index, polygon in enumerate(data):
        polygon_path = f"{path}[{index}]"
        if not isinstance(polygon, list) or not 3 <= len(polygon) <= MAX_POLYGON_POINTS:
            raise ConfigError(f"{polygon_path}: must be a list of 3 to {MAX_POLYGON_POINTS} [x, y] points")
        points: list[tuple[float, float]] = []
        for number, point in enumerate(polygon):
            point_path = f"{polygon_path}[{number}]"
            message = "must be [x, y], two numbers from 0 to 1 (fractions of the frame, 0, 0 at the top left)"
            if not isinstance(point, list) or len(point) != 2:
                raise ConfigError(f"{point_path}: {message}")
            for axis, value in zip("xy", point, strict=True):
                if isinstance(value, bool) or not isinstance(value, int | float) or not 0 <= value <= 1:
                    raise ConfigError(f"{point_path}: {axis} {message}")
            points.append((float(point[0]), float(point[1])))
        polygons.append(tuple(points))
    return tuple(polygons)


def _parse_mqtt_input(section: dict[Any, Any], path: str) -> MqttInputConfig:
    topic = _text(section, "topic", f"{path}.topic")
    if topic is None:
        raise ConfigError(f"{path}.topic: is required (the topic the sensor publishes to)")
    _check_mqtt_topic(topic, f"{path}.topic")

    json_path: tuple[str, ...] | None = None
    path_text = _text(section, "json_path", f"{path}.json_path")
    if path_text is not None:
        json_path = tuple(path_text.split("."))
        if len(json_path) > MAX_MQTT_JSON_PATH_KEYS or "" in json_path:
            raise ConfigError(
                f"{path}.json_path: must be 1 to {MAX_MQTT_JSON_PATH_KEYS} field names with dots between them, "
                "such as occupancy or state.motion"
            )

    on = _parse_mqtt_values(section.get("on"), f"{path}.on", MqttInputConfig.on)
    off = _parse_mqtt_values(section.get("off"), f"{path}.off", MqttInputConfig.off)
    for index, value in enumerate(off):
        if any(values_match(value, other) for other in on):
            raise ConfigError(f"{path}.off[{index}]: {_show_value(value)} is also in {path}.on")

    stale_after = _optional_number(
        section,
        "stale_after_s",
        f"{path}.stale_after_s",
        MIN_MQTT_STALE_AFTER_S,
        MAX_MQTT_STALE_AFTER_S,
        f"must be a number of seconds, {MIN_MQTT_STALE_AFTER_S} to {MAX_MQTT_STALE_AFTER_S}",
    )
    return MqttInputConfig(topic=topic, json_path=json_path, on=on, off=off, stale_after_s=stale_after)


def _check_mqtt_topic(topic: str, path: str) -> None:
    """What a topic to read must look like, wherever this Pi is. Which are the agent's own is `parse_config`'s call."""
    if topic == "":
        raise ConfigError(f"{path}: must not be empty")
    if len(topic) > MAX_MQTT_TOPIC_LENGTH:
        raise ConfigError(f"{path}: must be at most {MAX_MQTT_TOPIC_LENGTH} characters")
    if "+" in topic or "#" in topic:
        raise ConfigError(f"{path}: must be one topic, with no + or # wildcards")
    if topic.startswith("$"):
        raise ConfigError(f"{path}: must not start with $ (those topics belong to the broker)")
    if "\0" in topic:
        raise ConfigError(f"{path}: must not contain a NUL character")


def _show_value(value: MqttValue) -> str:
    """A value as it is written in the config, for an error message: `true`, `1`, `"ON"`."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, str):
        return f'"{value}"'
    return str(value)


def _parse_mqtt_values(value: Any, path: str, default: tuple[MqttValue, ...]) -> tuple[MqttValue, ...]:
    """An `on` or `off` list: 1 to 16 different values, each text, true/false or a number. Left out: the default."""
    if value is None:
        return default
    if not isinstance(value, list) or not 1 <= len(value) <= MAX_MQTT_VALUES:
        raise ConfigError(f"{path}: must be a list of 1 to {MAX_MQTT_VALUES} values (text, true, false or numbers)")
    for index, item in enumerate(value):
        item_path = f"{path}[{index}]"
        if isinstance(item, str):
            if item == "" or len(item) > MAX_MQTT_VALUE_LENGTH:
                raise ConfigError(f"{item_path}: text must be 1 to {MAX_MQTT_VALUE_LENGTH} characters")
        elif isinstance(item, float) and not math.isfinite(item):
            raise ConfigError(f"{item_path}: must be a finite number")
        elif not isinstance(item, bool | int | float):
            raise ConfigError(f"{item_path}: must be text, true, false or a number")
        if any(values_match(item, earlier) for earlier in value[:index]):
            raise ConfigError(f"{item_path}: {_show_value(item)} is listed twice")
    return tuple(value)


def _parse_roles(value: Any, path: str) -> tuple[str, ...] | None:
    if value is None:
        return None
    if not isinstance(value, list) or not 1 <= len(value) <= len(ROLES):
        raise ConfigError(f"{path}: must be a list of 1 to {len(ROLES)} different roles from {', '.join(ROLES)}")
    for index, role in enumerate(value):
        if not isinstance(role, str) or role not in ROLES:
            raise ConfigError(f"{path}[{index}]: must be one of {', '.join(ROLES)}")
        if role in value[:index]:
            raise ConfigError(f"{path}[{index}]: {role} is listed twice")
    return tuple(value)


def _parse_trust_within(section: dict[Any, Any], path: str) -> float | None:
    message = f"must be a number of metres, more than 0 and at most {LD2420_RANGE_M}"
    distance = _optional_number(section, "trust_within_m", f"{path}.trust_within_m", 0, LD2420_RANGE_M, message)
    if distance == 0:
        raise ConfigError(f"{path}.trust_within_m: {message}")
    return distance


def _parse_ld2420(section: dict[Any, Any], path: str) -> Ld2420Config:
    device = _serial_device(section, f"{path}.device")

    # `auto` is the default, and the only way to say "try the likely speeds" (a number is one speed).
    baud: int | None = None
    if section.get("baud") is not None and section["baud"] != "auto":
        baud = _serial_baud(section, f"{path}.baud")

    range_message = f"must be a number of metres, 0 to {LD2420_RANGE_M}"
    min_m = _number(section, "min_m", f"{path}.min_m", 0, range_message)
    max_m = _number(section, "max_m", f"{path}.max_m", LD2420_RANGE_M, range_message)
    for key, value in (("min_m", min_m), ("max_m", max_m)):
        if not 0 <= value <= LD2420_RANGE_M:
            raise ConfigError(f"{path}.{key}: {range_message}")
    if min_m >= max_m:
        raise ConfigError(f"{path}.min_m: must be less than max_m ({max_m})")

    arrive, stay = _parse_ld2420_thresholds(section.get("thresholds"), f"{path}.thresholds")
    return Ld2420Config(device=device, baud=baud, min_m=min_m, max_m=max_m, arrive=arrive, stay=stay)


def _parse_ld2420_thresholds(data: Any, path: str) -> tuple[tuple[int, ...] | None, tuple[int, ...] | None]:
    if data is None:
        return None, None
    section = _mapping(data, path)
    _check_keys(section, path, ("arrive", "stay"))
    levels: dict[str, tuple[int, ...]] = {}
    for key in ("arrive", "stay"):
        if section.get(key) is None:
            raise ConfigError(f"{path}.{key}: is required when thresholds is given (both arrive and stay)")
        levels[key] = _threshold_list(section[key], f"{path}.{key}")
    arrive, stay = levels["arrive"], levels["stay"]
    for gate in range(LD2420_GATES):
        # Someone who has arrived must not be lost at once by a level higher than the one that brought them in.
        if stay[gate] > arrive[gate]:
            raise ConfigError(f"{path}.stay[{gate}]: must not be more than arrive[{gate}] ({arrive[gate]})")
    return arrive, stay


def _threshold_list(value: Any, path: str) -> tuple[int, ...]:
    if not isinstance(value, list) or len(value) != LD2420_GATES:
        raise ConfigError(f"{path}: must be a list of {LD2420_GATES} whole numbers, 0 to {LD2420_MAX_THRESHOLD}")
    for gate, item in enumerate(value):
        if isinstance(item, bool) or not isinstance(item, int) or not 0 <= item <= LD2420_MAX_THRESHOLD:
            raise ConfigError(f"{path}[{gate}]: must be a whole number, 0 to {LD2420_MAX_THRESHOLD}")
    return tuple(value)


def _parse_presence_inputs(data: Any, default_hold: int) -> tuple[PresenceInputConfig, ...]:
    if not isinstance(data, list) or not 1 <= len(data) <= MAX_PRESENCE_INPUTS:
        raise ConfigError(f"presence.inputs: must be a list of 1 to {MAX_PRESENCE_INPUTS} inputs")
    inputs = tuple(_parse_presence_input(item, index, default_hold) for index, item in enumerate(data))

    # Two inputs can't share an id, a pin or a serial port: the id names the input in logs and later in topics, and
    # one wire or port can only be read by one input.
    ids: dict[str, int] = {}
    pins: dict[int, int] = {}
    devices: dict[str, int] = {}
    sources: dict[tuple[str, tuple[str, ...] | None], int] = {}
    camera: int | None = None
    for index, item in enumerate(inputs):
        if item.id in ids:
            raise ConfigError(
                f"presence.inputs[{index}].id: {item.id} is already the id of presence.inputs[{ids[item.id]}]"
            )
        ids[item.id] = index
        if item.type == "gpio":
            if item.pin in pins:
                raise ConfigError(
                    f"presence.inputs[{index}].pin: GPIO{item.pin} is already used by presence.inputs[{pins[item.pin]}]"
                )
            pins[item.pin] = index
        elif item.type == "mqtt":
            # The same topic twice is fine for two different fields of one JSON payload, but not for the same thing.
            source = (item.mqtt.topic, item.mqtt.json_path)
            if source in sources:
                raise ConfigError(
                    f"presence.inputs[{index}].topic: {item.mqtt.topic} is already read by "
                    f"presence.inputs[{sources[source]}] (to read two fields of one topic, give each its own json_path)"
                )
            sources[source] = index
        else:
            if item.type == "camera":
                # One socket, one `wallcal-vision`, one camera. The id would also be the second one's name in topics.
                if camera is not None:
                    raise ConfigError(
                        f"presence.inputs[{index}].type: camera is already presence.inputs[{camera}] "
                        "(only one camera input is possible: wallcal-vision watches one camera)"
                    )
                camera = index
                device = item.camera.device
            elif item.type == "ld2420_uart":
                device = item.ld2420.device
            else:
                device = item.uart.device
            if device in devices:
                raise ConfigError(
                    f"presence.inputs[{index}].device: {device} is already used by presence.inputs[{devices[device]}]"
                )
            devices[device] = index
    return inputs


def _parse_fusion(data: Any) -> FusionConfig:
    section = _mapping(data, "presence.fusion")
    _check_keys(
        section,
        "presence.fusion",
        ("mode", "hold_ms", "confirm_window_s", "unconfirmable", "veto_after_s", "on_score", "off_score"),
    )
    mode = _text(section, "mode", "presence.fusion.mode")
    if mode is None:
        mode = "any"
    if mode not in FUSION_MODES:
        raise ConfigError(f"presence.fusion.mode: must be one of {', '.join(FUSION_MODES)}")

    hold = _presence_hold(section, "presence.fusion.hold_ms", 0)
    window = _number_between(
        section,
        "confirm_window_s",
        "presence.fusion.confirm_window_s",
        5,
        0,
        60,
        "must be a number of seconds, 0 to 60",
    )
    unconfirmable = _text(section, "unconfirmable", "presence.fusion.unconfirmable")
    if unconfirmable is None:
        unconfirmable = "trust_trigger"
    if unconfirmable not in UNCONFIRMABLE:
        raise ConfigError(f"presence.fusion.unconfirmable: must be one of {', '.join(UNCONFIRMABLE)}")

    veto_after = _optional_number(
        section, "veto_after_s", "presence.fusion.veto_after_s", 1, 3600, "must be a number of seconds, 1 to 3600"
    )
    # The veto must not beat the confirmation it overrules: someone confirmed at the wall would be vetoed in the
    # same breath.
    if veto_after is not None and veto_after <= window:
        raise ConfigError(f"presence.fusion.veto_after_s: must be more than confirm_window_s ({window:g})")

    on_score = _number_between(
        section,
        "on_score",
        "presence.fusion.on_score",
        1,
        0,
        100,
        "must be a number, more than 0 and at most 100",
    )
    if on_score == 0:
        raise ConfigError("presence.fusion.on_score: must be a number, more than 0 and at most 100")
    off_message = f"must be a number, 0 or more and less than on_score ({on_score:g})"
    off_score = _number_between(section, "off_score", "presence.fusion.off_score", 0.4, 0, 100, off_message)
    if off_score >= on_score:
        raise ConfigError(f"presence.fusion.off_score: {off_message}")

    return FusionConfig(
        mode=mode,
        hold_ms=hold,
        confirm_window_s=window,
        unconfirmable=unconfirmable,
        veto_after_s=veto_after,
        on_score=on_score,
        off_score=off_score,
    )


def _check_fusion_roles(inputs: tuple[PresenceInputConfig, ...], fusion: FusionConfig) -> None:
    """Settings that only make sense together: the roles the inputs play and what `fusion` asks of them."""
    roles = [item.effective_roles() for item in inputs]
    # With one input, every mode passes its answer through, so there is nothing to confirm with.
    if fusion.mode == "confirm" and len(inputs) > 1:
        for role in ("trigger", "confirm", "hold"):
            if not any(role in each for each in roles):
                hint = ", such as the camera" if role == "confirm" else ""
                raise ConfigError(
                    f"presence.fusion.mode: confirm needs an input with the {role} role (add roles: [...] to one{hint})"
                )
    for index, each in enumerate(roles):
        if "veto" in each and fusion.veto_after_s is None:
            raise ConfigError(f"presence.inputs[{index}].roles: veto needs presence.fusion.veto_after_s")
    if fusion.veto_after_s is not None and not any("veto" in each for each in roles):
        raise ConfigError("presence.fusion.veto_after_s: needs an input with the veto role (add roles: [...] to one)")


def _check_own_topics(inputs: tuple[PresenceInputConfig, ...], display_id: str, discovery_prefix: str) -> None:
    """An mqtt input may not read a topic this agent publishes or listens to: it would hear itself, or the app."""
    own = topics.topic_for(display_id, "pi")
    node = f"wallcal_pi_{display_id}"
    watched = {topics.topic_for(display_id, name) for name in topics.WATCHED}
    for index, item in enumerate(inputs):
        if item.type != "mqtt":
            continue
        topic = item.mqtt.topic
        # Discovery configs are at `<prefix>/<component>/wallcal_pi_<id>/<object>/config`.
        rest = topic[len(discovery_prefix) + 1 :].split("/") if topic.startswith(f"{discovery_prefix}/") else []
        if topic == own or topic.startswith(f"{own}/"):
            what = "one of this agent's own topics"
        elif topic in watched:
            what = "a topic this agent watches to see whether the app is up"
        elif topic == discovery.birth_topic(discovery_prefix):
            what = "the topic Home Assistant announces itself on, which this agent watches"
        elif len(rest) >= 2 and rest[1] == node:
            what = "one of this agent's Home Assistant discovery topics"
        else:
            continue
        raise ConfigError(f"presence.inputs[{index}].topic: {topic} is {what}, so it can't be read as a sensor")


def _distance_report(section: dict[Any, Any]) -> float:
    message = f"must be a number of metres, more than 0 and at most {LD2420_RANGE_M}"
    default = PresenceConfig.distance_report_m
    value = _number(section, "distance_report_m", "presence.distance_report_m", default, message)
    # Written so that a NaN fails too.
    if not 0 < value <= LD2420_RANGE_M:
        raise ConfigError(f"presence.distance_report_m: {message}")
    return value


def _parse_presence(data: Any) -> PresenceConfig:
    if data is None:
        return PresenceConfig()
    section = _mapping(data, "presence")
    _check_keys(section, "presence", ("source", "pin", "hold_ms", "uart", "inputs", "fusion", "distance_report_m"))
    distance_report = _distance_report(section)

    if section.get("inputs") is not None:
        # A config uses the old single-sensor form or the list of inputs, never a mix: a `pin` next to the list
        # would leave the reader wondering which sensor it belongs to.
        for key in ("source", "pin", "uart"):
            if key in section:
                raise ConfigError(
                    f"presence.{key}: can't be used with presence.inputs (give each input its own settings)"
                )
        hold = _presence_hold(section, "presence.hold_ms", 500)
        fusion = _parse_fusion(section["fusion"]) if section.get("fusion") is not None else FusionConfig()
        inputs = _parse_presence_inputs(section["inputs"], hold)
        _check_fusion_roles(inputs, fusion)
        return PresenceConfig(hold_ms=hold, inputs=inputs, fusion=fusion, distance_report_m=distance_report)

    if section.get("fusion") is not None:
        raise ConfigError("presence.fusion: only goes with presence.inputs")

    source = _text(section, "source", "presence.source")
    if source is None:
        source = "gpio"
    if source not in PRESENCE_SOURCES:
        raise ConfigError(f"presence.source: must be one of {', '.join(PRESENCE_SOURCES)}")

    pin = _gpio_pin(section, "presence.pin")
    hold = _presence_hold(section, "presence.hold_ms", 500)

    # The uart block is checked whichever source is chosen, like the settings of a screen back end that isn't.
    return PresenceConfig(
        source=source, pin=pin, hold_ms=hold, uart=_parse_uart(section.get("uart")), distance_report_m=distance_report
    )


def _number(data: dict[Any, Any], key: str, path: str, default: float, message: str) -> float:
    """A setting that may be a whole or a fractional number. A YAML `0.5` is a float and `1` is an int."""
    if key not in data or data[key] is None:
        return default
    value = data[key]
    if isinstance(value, bool) or not isinstance(value, int | float):
        raise ConfigError(f"{path}: {message}")
    return value


def _number_between(
    data: dict[Any, Any], key: str, path: str, default: float, low: float, high: float, message: str
) -> float:
    """A number setting that must lie from `low` to `high`. Written so that a NaN fails too."""
    value = _number(data, key, path, default, message)
    if not low <= value <= high:
        raise ConfigError(f"{path}: {message}")
    return value


def _optional_number(data: dict[Any, Any], key: str, path: str, low: float, high: float, message: str) -> float | None:
    """Like `_number_between`, but a setting that is left out stays None."""
    if data.get(key) is None:
        return None
    return _number_between(data, key, path, low, low, high, message)


def _parse_light(data: Any) -> LightConfig:
    if data is None:
        return LightConfig()
    section = _mapping(data, "light")
    _check_keys(
        section, "light", ("chip", "bus", "address", "sample_ms", "change_percent", "change_lux", "report_seconds")
    )

    chip = _text(section, "chip", "light.chip")
    if chip is None:
        chip = "veml7700"
    if chip not in LIGHT_CHIPS:
        raise ConfigError(f"light.chip: must be one of {', '.join(LIGHT_CHIPS)}")

    bus_message = "must be an I2C bus number, 0 to 31"
    bus = _whole_number(section, "bus", "light.bus", 1, bus_message)
    if not 0 <= bus <= 31:
        raise ConfigError(f"light.bus: {bus_message}")

    # Checked against the chip chosen above. YAML reads `0x23` as a number, so it is written the way the chip's
    # datasheet does.
    allowed = LIGHT_ADDRESSES[chip]
    address_message = f"must be {' or '.join(f'0x{address:02x}' for address in allowed)} for the {chip}"
    address = _whole_number(section, "address", "light.address", allowed[0], address_message)
    if address not in allowed:
        raise ConfigError(f"light.address: {address_message}")

    sample_message = "must be a whole number of milliseconds, 200 to 60000"
    sample = _whole_number(section, "sample_ms", "light.sample_ms", 1000, sample_message)
    if not 200 <= sample <= 60000:
        raise ConfigError(f"light.sample_ms: {sample_message}")

    percent_message = "must be a whole number of percent, 1 to 100"
    percent = _whole_number(section, "change_percent", "light.change_percent", 10, percent_message)
    if not 1 <= percent <= 100:
        raise ConfigError(f"light.change_percent: {percent_message}")

    lux_message = "must be a number of lux, 0 to 1000"
    lux = _number(section, "change_lux", "light.change_lux", 0.5, lux_message)
    # Written so that NaN, which is neither above nor below anything, is refused too.
    if not 0 <= lux <= 1000:
        raise ConfigError(f"light.change_lux: {lux_message}")

    report_message = "must be a whole number of seconds, 5 to 3600"
    report = _whole_number(section, "report_seconds", "light.report_seconds", 30, report_message)
    if not 5 <= report <= 3600:
        raise ConfigError(f"light.report_seconds: {report_message}")

    return LightConfig(
        chip=chip,
        bus=bus,
        address=address,
        sample_ms=sample,
        change_percent=percent,
        change_lux=float(lux),
        report_seconds=report,
    )


def _parse_fallback(data: Any) -> FallbackConfig:
    if data is None:
        return FallbackConfig()
    section = _mapping(data, "fallback")
    _check_keys(section, "fallback", ("enabled", "timeout_minutes", "off_after_minutes"))

    minutes_message = "must be a whole number of minutes, 1 to 1440"
    timeout = _whole_number(section, "timeout_minutes", "fallback.timeout_minutes", 5, minutes_message)
    if not 1 <= timeout <= 1440:
        raise ConfigError(f"fallback.timeout_minutes: {minutes_message}")
    off_after = _whole_number(section, "off_after_minutes", "fallback.off_after_minutes", 10, minutes_message)
    if not 1 <= off_after <= 1440:
        raise ConfigError(f"fallback.off_after_minutes: {minutes_message}")

    return FallbackConfig(
        enabled=_flag(section, "enabled", "fallback.enabled", True),
        timeout_minutes=timeout,
        off_after_minutes=off_after,
    )


def _check_light_source(sensors: SensorsConfig, presence: PresenceConfig) -> None:
    """The room's light has one source: the light sensor or the camera. Both would publish to the same topic. (There
    is at most one camera input, which `_parse_presence` checks.)"""
    cameras = [index for index, item in enumerate(presence.inputs) if item.camera_light is not None]
    if cameras and sensors.light:
        raise ConfigError(
            f"presence.inputs[{cameras[0]}].light: the light sensor is on (sensors.light), and the room's light comes "
            "from one place: switch one of them off"
        )


def parse_config(data: Any) -> Config:
    """Checks a config that has already been read from YAML. Raises ConfigError naming the first problem."""
    top = _mapping(data, "config") if data is not None else {}
    _check_keys(
        top,
        "",
        (
            "display_id",
            "mqtt",
            "diagnostics_interval_seconds",
            "sensors",
            "screen",
            "button",
            "presence",
            "light",
            "fallback",
        ),
    )

    display_id = _text(top, "display_id", "display_id")
    if display_id is None:
        raise ConfigError("display_id: is required (the id of this display in the app's config)")
    if not _DISPLAY_ID.match(display_id):
        raise ConfigError("display_id: must be lowercase letters, digits and hyphens, starting with a letter or digit")

    if "mqtt" not in top or top["mqtt"] is None:
        raise ConfigError("mqtt: is required (at least the broker's host)")

    interval = _whole_number(
        top,
        "diagnostics_interval_seconds",
        "diagnostics_interval_seconds",
        60,
        f"must be a whole number of seconds, at least {MIN_DIAGNOSTICS_INTERVAL}",
    )
    if interval < MIN_DIAGNOSTICS_INTERVAL:
        raise ConfigError(f"diagnostics_interval_seconds: must be at least {MIN_DIAGNOSTICS_INTERVAL}")

    sensors = _parse_sensors(top.get("sensors"))
    # Checked whether or not the sensor is on, like the settings of a screen back end that isn't chosen.
    button = _parse_button(top.get("button"))
    presence = _parse_presence(top.get("presence"))
    light = _parse_light(top.get("light"))
    fallback = _parse_fallback(top.get("fallback"))
    mqtt = _parse_mqtt(top["mqtt"], display_id)
    _check_own_topics(presence.inputs, display_id, mqtt.discovery_prefix)
    # One wire can't be two inputs. Only when both sensors are on: with either off nothing opens the pin.
    if sensors.button and sensors.presence and presence.source == "gpio" and presence.pin == button.pin:
        raise ConfigError(f"presence.pin: GPIO{presence.pin} is already the button's pin (button.pin)")
    _check_light_source(sensors, presence)
    if sensors.button and sensors.presence:
        for index, item in enumerate(presence.inputs):
            if item.type == "gpio" and item.pin == button.pin:
                raise ConfigError(
                    f"presence.inputs[{index}].pin: GPIO{item.pin} is already the button's pin (button.pin)"
                )

    return Config(
        display_id=display_id,
        mqtt=mqtt,
        diagnostics_interval_seconds=interval,
        sensors=sensors,
        screen=_parse_screen(top.get("screen")),
        button=button,
        presence=presence,
        light=light,
        fallback=fallback,
    )


# The settings the environment can give, as environment variable -> config key. They are applied on top of the file, so
# the common case (an id, a broker and its login) needs no file at all. Everything else stays in the file.
ENV_SETTINGS = {
    "WALLCAL_DISPLAY_ID": "display_id",
    "WALLCAL_MQTT_HOST": "mqtt.host",
    "WALLCAL_MQTT_PORT": "mqtt.port",
    "WALLCAL_MQTT_USERNAME": "mqtt.username",
    "WALLCAL_MQTT_PASSWORD": "mqtt.password",
    "WALLCAL_MQTT_TLS": "mqtt.tls",
    "WALLCAL_SENSORS": "sensors",
    "WALLCAL_SCREEN_BACKEND": "screen.backend",
}

# The Compose profiles the Pi runs with (Compose passes COMPOSE_PROFILES in as this), a comma-separated list. With the
# server profile the broker is Mosquitto in the same Compose project, whose service name is the host name.
PROFILES_VARIABLE = "WALLCAL_COMPOSE_PROFILES"
SERVER_PROFILE = "server"
SERVER_PROFILE_BROKER = "mosquitto"

_ENV_FLAGS = {"true": True, "1": True, "yes": True, "on": True, "false": False, "0": False, "no": False, "off": False}
_SENSOR_NAMES = ("button", "presence", "light")


def _env_value(environ: Mapping[str, str], name: str) -> str | None:
    """What the environment says for `name`, or None when it is unset or empty. An empty value counts as unset because
    a `.env` file has lines such as `WALLCAL_MQTT_USERNAME=` that mean "use the file's value"."""
    value = environ.get(name)
    if value is None or value.strip() == "":
        return None
    return value.strip()


def env_keys(environ: Mapping[str, str]) -> list[str]:
    """The config keys the environment sets, in ENV_SETTINGS order. For the start-up log, so it has key names only and
    never a value."""
    return [key for name, key in ENV_SETTINGS.items() if _env_value(environ, name) is not None]


def _profiles(environ: Mapping[str, str]) -> list[str]:
    """The words of WALLCAL_COMPOSE_PROFILES, trimmed and in lower case."""
    value = environ.get(PROFILES_VARIABLE) or ""
    return [word.strip().lower() for word in value.split(",") if word.strip()]


def _uses_server_broker(data: Any, environ: Mapping[str, str]) -> bool:
    """True when the server profile is on and nothing else (the environment or the file) says where the broker is. A
    file whose `mqtt` isn't a mapping is left for `parse_config` to report."""
    if SERVER_PROFILE not in _profiles(environ) or _env_value(environ, "WALLCAL_MQTT_HOST") is not None:
        return False
    if data is None:
        return True
    if not isinstance(data, dict):
        return False
    section = data.get("mqtt")
    if section is None:
        return True
    return isinstance(section, dict) and section.get("host") is None


def _env_to_setting(name: str, value: str) -> Any:
    """One environment value as the YAML value it stands for. Text stays text, so `WALLCAL_MQTT_PASSWORD=1234` is the
    password "1234", which the file can only say with quotes. The messages name the variable, never the value."""
    if name == "WALLCAL_MQTT_PORT":
        if not re.fullmatch(r"[0-9]+", value):
            raise ConfigError(f"{name}: must be a whole number, 1 to 65535")
        return int(value)
    if name == "WALLCAL_MQTT_TLS":
        flag = _ENV_FLAGS.get(value.lower())
        if flag is None:
            raise ConfigError(f"{name}: must be true or false (also 1 or 0, yes or no, on or off)")
        return flag
    if name == "WALLCAL_SENSORS":
        wanted = [] if value.lower() == "none" else [word.strip().lower() for word in value.split(",")]
        for word in wanted:
            if word not in _SENSOR_NAMES:
                raise ConfigError(
                    f"{name}: unknown sensor '{word}' (use button, presence and light, separated by commas, or none)"
                )
        return {sensor: sensor in wanted for sensor in _SENSOR_NAMES}
    return value


def _apply_env(data: Any, environ: Mapping[str, str]) -> Any:
    """The file's data with the environment's settings on top. The data is copied, not changed. A part that isn't the
    mapping it should be is left as it is, so `parse_config` reports the file's own mistake."""
    settings = [
        (key, _env_to_setting(name, value))
        for name, key in ENV_SETTINGS.items()
        if (value := _env_value(environ, name)) is not None
    ]
    if _uses_server_broker(data, environ):
        settings.append(("mqtt.host", SERVER_PROFILE_BROKER))
    if not settings:
        return data
    if data is None:
        data = {}
    if not isinstance(data, dict):
        return data
    data = copy.deepcopy(data)
    for key, value in settings:
        section, _, leaf = key.partition(".")
        if not leaf:
            data[section] = value
            continue
        if data.get(section) is None:
            data[section] = {}
        if isinstance(data[section], dict):
            data[section][leaf] = value
    return data


def _env_hint(message: str, environ: Mapping[str, str]) -> str:
    """The message with a note on which variable could fix it, when it is about a key the environment can set."""
    for name, key in ENV_SETTINGS.items():
        # `mqtt: is required` is the section missing, which the host variable fills in. A section of the wrong kind is
        # the file's own mistake, so it gets no hint.
        about = (
            message.startswith(f"{key}:")
            or (key == "sensors" and message.startswith("sensors"))
            or (key == "mqtt.host" and message.startswith("mqtt: is required"))
        )
        if about:
            return f"{message} ({'set by' if _env_value(environ, name) is not None else 'or set'} {name})"
    return message


def load_config(path: Path | str, environ: Mapping[str, str] | None = None) -> Config:
    """Reads and checks the config file. Raises ConfigError, whose message leaves out the path and the file's text.

    With `environ`, the WALLCAL_* settings in it go on top of the file's data before the checks, so they face every
    rule the file does, and a missing file is fine when the environment gives something to go on. With the server
    profile in WALLCAL_COMPOSE_PROFILES the broker defaults to Mosquitto, unless the environment or the file names one.
    Without `environ` nothing from the environment is read."""
    return config_from_data(read_config_data(path, environ), environ)


def read_config_data(path: Path | str, environ: Mapping[str, str] | None = None) -> Any:
    """The config file's data, as YAML read it, not yet checked. None for an empty file, or a missing one when the
    environment gives something to go on (see `load_config`). Raises ConfigError if it can't be read."""
    try:
        text = Path(path).read_text(encoding="utf-8")
    except FileNotFoundError:
        if environ is None or not env_keys(environ):
            raise ConfigError("file not found") from None
        text = ""
    except PermissionError:
        raise ConfigError("not readable (is the service user in the file's group?)") from None
    except (OSError, UnicodeDecodeError) as error:
        raise ConfigError(f"could not be read: {type(error).__name__}") from None

    try:
        data = yaml.safe_load(text)
    except yaml.YAMLError as error:
        # Not str(error): its snippet of the file could show the password.
        mark = getattr(error, "problem_mark", None)
        where = f" (line {mark.line + 1}, column {mark.column + 1})" if mark is not None else ""
        problem = getattr(error, "problem", None) or "invalid YAML"
        raise ConfigError(f"is not valid YAML{where}: {problem}") from None
    return data


def config_from_data(data: Any, environ: Mapping[str, str] | None = None) -> Config:
    """Checks the config file's data (from `read_config_data`, perhaps with the app's settings laid over it), with
    the environment's settings on top as `load_config` puts them. Raises ConfigError."""
    if environ is None:
        return parse_config(data)
    try:
        config = parse_config(_apply_env(data, environ))
        if _uses_server_broker(data, environ):
            config = replace(config, mqtt=replace(config.mqtt, host_from_server_profile=True))
        return config
    except ConfigError as error:
        raise ConfigError(_env_hint(str(error), environ)) from None
