"""What the agent and `wallcal-vision` say to each other over the Unix socket: JSON, one object per line.

Pure and standard library only, because the agent imports it and the agent must not need numpy or OpenCV. It imports
nothing from `config` either (so no PyYAML), like the other modules the `hw-probe` sensor probes load.

The agent listens on `SOCKET_PATH` and the service connects. Three messages exist:

- **settings**, agent to service, sent as soon as the service connects (and only then):
  `{"type": "settings", "version": 1, "device": "/dev/video0", "dark_luma": 25, "dark_lux": 3, "motion": {"fps": 5,
  "idle_fps": 2, "learn_rate": 0.05, "min_area": 0.005, "min_frames": 2, "light_jump": 0.2, "mask": [[[0.7, 0], [1,
  0], [1, 0.45]]]}}`. The camera's whole config, checked by the agent's config loader. The service doesn't read the
  agent's config file (it holds the MQTT password); it opens no camera until it has these.
- **enabled**, agent to service, sent straight after the settings and again whenever it changes:
  `{"type": "enabled", "enabled": false}`. Whether the camera may run: the camera switch (`pi/camera/set`) and the
  camera's `off_hours`, as the agent works them out. While it is false the service keeps the camera device **closed**
  (so a webcam with an activity light shows it is off), and it opens nothing on a new connection until it has been told
  `true`: off is the default.
- **report**, service to agent, when `healthy`, `blind` or `moving` changes, and otherwise once a second
  (`REPORT_INTERVAL_S`), so silence means the service is stuck: `{"type": "report", "healthy": true, "enabled": true,
  "blind": false, "motion": 0.0812, "moving": true, "luma": 87.2, "error": null}`. Numbers only: a report never carries
  a frame or any part of one. `error` is a short text saying why the camera isn't healthy (for the agent's log), else
  null. `enabled` is false while the camera is closed because it was switched off; the service is then healthy (it is
  doing what it was told), and blind, moving, motion, luma and error are false, 0, null and null. It is also sent when
  `healthy`, `enabled`, `blind` or `moving` changes.

A line longer than `MAX_LINE_BYTES` is an error, and so is one that isn't a known message with sound values. Each side
treats a bad line as a broken peer: it is logged and the connection is closed.

Later PRs add to this: P.9 the person detector's numbers in the report and the fused presence for its gate. A decoder
ignores keys it doesn't know in a report (and a report without `enabled` is enabled), so a newer service can talk to an
older agent; what the agent sends is checked strictly, because both ends are always installed together. Version 2 added
the enabled message.
"""

import json
import math
from dataclasses import dataclass, field
from typing import Any

# The agent's runtime directory (systemd's RuntimeDirectory=wallcal-agent), which is removed when the agent stops.
SOCKET_PATH = "/run/wallcal-agent/vision.sock"
# The group the socket is given, so the service (running as its own user, in this group) may connect and nobody else.
SOCKET_GROUP = "wallcal-vision"
PROTOCOL_VERSION = 2
# Settings with a full mask are the longest message, a few kilobytes at most.
MAX_LINE_BYTES = 65536
# The service reports at least this often.
REPORT_INTERVAL_S = 1.0
# No report for this long and the agent counts the camera as failed.
SILENCE_SECONDS = 10.0
# The most a report's `error` text may be. Longer ones are cut, not refused.
MAX_ERROR_LENGTH = 200

# Limits on the settings. The agent's config loader uses the same ones, so a config it accepts always encodes.
DARK_LUMA_RANGE = (0.0, 255.0)
DARK_LUX_RANGE = (0.0, 100000.0)
FPS_RANGE = (0.2, 30.0)
LEARN_RATE_RANGE = (0.001, 1.0)
MIN_AREA_RANGE = (0.0, 1.0)
MIN_FRAMES_RANGE = (1, 100)
LIGHT_JUMP_RANGE = (0.01, 10.0)
MAX_MASK_POLYGONS = 16
MAX_POLYGON_POINTS = 64
MAX_DEVICE_LENGTH = 256

# A polygon to ignore, as (x, y) points in fractions of the frame, (0, 0) at the top left. At least three points.
Polygon = tuple[tuple[float, float], ...]


class ProtocolError(Exception):
    """A line that isn't a message this side understands. The text says what is wrong, for the log."""


@dataclass(frozen=True)
class CameraMotion:
    """How the motion detector runs (presence-sensing-plan section 4.3). The defaults are the plan's."""

    # Frames processed a second while something moves, and once nothing has for a while.
    fps: float = 5.0
    idle_fps: float = 2.0
    # How fast the background learns the scene, 0 to 1 a frame.
    learn_rate: float = 0.05
    # The share of the watched area that must change, for `min_frames` frames in a row, to count as motion.
    min_area: float = 0.005
    min_frames: int = 2
    # A jump in mean brightness of more than this share between frames is a light, not a person.
    light_jump: float = 0.2
    # Areas to ignore: windows, a TV, a fish tank.
    mask: tuple[Polygon, ...] = ()


@dataclass(frozen=True)
class CameraSettings:
    """A camera input's settings, as the agent's config gives them and the service receives them."""

    # The V4L2 device, such as /dev/video0 or a stable /dev/v4l/by-id/... path.
    device: str = "/dev/video0"
    # Mean brightness (0-255) below which the camera can't see: blind, which is "don't know", never "nobody".
    dark_luma: float = 25.0
    # With the light sensor on, the agent also counts the camera blind below this many lux. The service ignores it.
    dark_lux: float = 3.0
    motion: CameraMotion = field(default_factory=CameraMotion)


@dataclass(frozen=True)
class VisionReport:
    """What the service says about the camera, once a second or on a change."""

    # False: the camera can't be opened or read. The other fields then mean nothing.
    healthy: bool
    # False: the camera is closed because it was switched off (the enabled message). It is then healthy, and the
    # fields below are their defaults.
    enabled: bool = True
    # It works but it is too dark to see.
    blind: bool = False
    # The share of the watched area that moved in the latest frame, 0 to 1.
    motion: float = 0.0
    # Motion above `min_area` for `min_frames` frames in a row, and not a lighting change.
    moving: bool = False
    # The mean brightness of the watched area, 0 to 255. None before the first frame.
    luma: float | None = None
    # Why it isn't healthy, short, for the agent's log.
    error: str | None = None


@dataclass(frozen=True)
class Enabled:
    """The enabled message: whether the camera may run at all."""

    enabled: bool


# --- Encoding ---


def _line(message: dict[str, Any]) -> bytes:
    data = json.dumps(message, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8") + b"\n"
    if len(data) > MAX_LINE_BYTES:
        raise ProtocolError(f"message is longer than {MAX_LINE_BYTES} bytes")
    return data


def encode_settings(settings: CameraSettings) -> bytes:
    """One line, newline included. Raises ProtocolError if the settings are out of range (see `check_settings`)."""
    check_settings(settings)
    motion = settings.motion
    return _line(
        {
            "type": "settings",
            "version": PROTOCOL_VERSION,
            "device": settings.device,
            "dark_luma": settings.dark_luma,
            "dark_lux": settings.dark_lux,
            "motion": {
                "fps": motion.fps,
                "idle_fps": motion.idle_fps,
                "learn_rate": motion.learn_rate,
                "min_area": motion.min_area,
                "min_frames": motion.min_frames,
                "light_jump": motion.light_jump,
                "mask": [[[x, y] for x, y in polygon] for polygon in motion.mask],
            },
        }
    )


def encode_enabled(enabled: bool) -> bytes:
    """One line, newline included: the enabled message."""
    return _line({"type": "enabled", "enabled": bool(enabled)})


def encode_report(report: VisionReport) -> bytes:
    """One line, newline included. Raises ProtocolError for values out of range."""
    _check_report(report)
    error = report.error
    if error is not None and len(error) > MAX_ERROR_LENGTH:
        error = error[: MAX_ERROR_LENGTH - 3] + "..."
    return _line(
        {
            "type": "report",
            "healthy": report.healthy,
            "enabled": report.enabled,
            "blind": report.blind,
            "motion": round(report.motion, 4),
            "moving": report.moving,
            "luma": None if report.luma is None else round(report.luma, 1),
            "error": error,
        }
    )


# --- Checking ---


def _check_range(value: float, bounds: tuple[float, float], name: str) -> None:
    low, high = bounds
    if not (math.isfinite(value) and low <= value <= high):
        raise ProtocolError(f"{name} must be {low:g} to {high:g}, got {value!r}")


def check_polygon(points: Polygon, name: str) -> None:
    """Raises ProtocolError unless `points` is 3 to MAX_POLYGON_POINTS points, each within the frame."""
    if not 3 <= len(points) <= MAX_POLYGON_POINTS:
        raise ProtocolError(f"{name} must have 3 to {MAX_POLYGON_POINTS} points")
    for index, (x, y) in enumerate(points):
        _check_range(x, (0.0, 1.0), f"{name}[{index}] x")
        _check_range(y, (0.0, 1.0), f"{name}[{index}] y")


def check_settings(settings: CameraSettings) -> None:
    """Raises ProtocolError naming the first setting out of range."""
    device = settings.device
    if not device.startswith("/dev/") or len(device) > MAX_DEVICE_LENGTH or any(c in device for c in "\0\n"):
        raise ProtocolError("device must be a path under /dev/")
    _check_range(settings.dark_luma, DARK_LUMA_RANGE, "dark_luma")
    _check_range(settings.dark_lux, DARK_LUX_RANGE, "dark_lux")
    motion = settings.motion
    _check_range(motion.fps, FPS_RANGE, "motion.fps")
    _check_range(motion.idle_fps, FPS_RANGE, "motion.idle_fps")
    if motion.idle_fps > motion.fps:
        raise ProtocolError("motion.idle_fps must not be more than motion.fps")
    _check_range(motion.learn_rate, LEARN_RATE_RANGE, "motion.learn_rate")
    _check_range(motion.min_area, MIN_AREA_RANGE, "motion.min_area")
    low, high = MIN_FRAMES_RANGE
    if not low <= motion.min_frames <= high:
        raise ProtocolError(f"motion.min_frames must be {low} to {high}, got {motion.min_frames!r}")
    _check_range(motion.light_jump, LIGHT_JUMP_RANGE, "motion.light_jump")
    if len(motion.mask) > MAX_MASK_POLYGONS:
        raise ProtocolError(f"motion.mask must have at most {MAX_MASK_POLYGONS} polygons")
    for index, polygon in enumerate(motion.mask):
        check_polygon(polygon, f"motion.mask[{index}]")


def _check_report(report: VisionReport) -> None:
    if not report.enabled and not (
        report.healthy
        and not report.blind
        and not report.moving
        and report.motion == 0.0
        and report.luma is None
        and report.error is None
    ):
        raise ProtocolError("a camera that is switched off is healthy and reports nothing else")
    _check_range(report.motion, (0.0, 1.0), "motion")
    if report.luma is not None:
        _check_range(report.luma, (0.0, 255.0), "luma")


# --- Decoding ---


def _object(line: bytes) -> dict[str, Any]:
    if len(line) > MAX_LINE_BYTES:
        raise ProtocolError(f"line is longer than {MAX_LINE_BYTES} bytes")
    try:
        message = json.loads(line.decode("utf-8"))
    except (UnicodeDecodeError, ValueError, RecursionError):
        raise ProtocolError("not a line of JSON") from None
    if not isinstance(message, dict):
        raise ProtocolError("not a JSON object")
    return message


def _bool(message: dict[str, Any], key: str, default: bool | None = None) -> bool:
    value = message.get(key, default)
    if not isinstance(value, bool):
        raise ProtocolError(f"{key} must be true or false")
    return value


def _float(message: dict[str, Any], key: str) -> float:
    value = message.get(key)
    if isinstance(value, bool) or not isinstance(value, int | float) or not math.isfinite(value):
        raise ProtocolError(f"{key} must be a number")
    return float(value)


def _int(message: dict[str, Any], key: str) -> int:
    value = message.get(key)
    if isinstance(value, bool) or not isinstance(value, int):
        raise ProtocolError(f"{key} must be a whole number")
    return value


def _keys(message: dict[str, Any], allowed: tuple[str, ...], name: str) -> None:
    unknown = sorted(str(key) for key in message if key not in allowed)
    if unknown:
        raise ProtocolError(f"{name} has unknown keys: {', '.join(unknown)}")


def _polygon(value: Any, name: str) -> Polygon:
    if not isinstance(value, list):
        raise ProtocolError(f"{name} must be a list of points")
    points: list[tuple[float, float]] = []
    for index, point in enumerate(value):
        if not (isinstance(point, list) and len(point) == 2):
            raise ProtocolError(f"{name}[{index}] must be an [x, y] pair")
        pair = dict(zip(("x", "y"), point, strict=True))
        points.append((_float(pair, "x"), _float(pair, "y")))
    polygon = tuple(points)
    check_polygon(polygon, name)
    return polygon


def decode_settings(line: bytes) -> CameraSettings:
    """The settings in one line, or ProtocolError. Strict: unknown keys and values out of range are errors."""
    message = _object(line)
    if message.get("type") != "settings":
        raise ProtocolError("not a settings message")
    if message.get("version") != PROTOCOL_VERSION:
        raise ProtocolError(f"protocol version {message.get('version')!r}, expected {PROTOCOL_VERSION}")
    _keys(message, ("type", "version", "device", "dark_luma", "dark_lux", "motion"), "settings")
    device = message.get("device")
    if not isinstance(device, str):
        raise ProtocolError("device must be text")
    motion = message.get("motion")
    if not isinstance(motion, dict):
        raise ProtocolError("motion must be an object")
    _keys(motion, ("fps", "idle_fps", "learn_rate", "min_area", "min_frames", "light_jump", "mask"), "motion")
    mask = motion.get("mask")
    if not isinstance(mask, list):
        raise ProtocolError("motion.mask must be a list of polygons")
    if len(mask) > MAX_MASK_POLYGONS:
        raise ProtocolError(f"motion.mask must have at most {MAX_MASK_POLYGONS} polygons")
    settings = CameraSettings(
        device=device,
        dark_luma=_float(message, "dark_luma"),
        dark_lux=_float(message, "dark_lux"),
        motion=CameraMotion(
            fps=_float(motion, "fps"),
            idle_fps=_float(motion, "idle_fps"),
            learn_rate=_float(motion, "learn_rate"),
            min_area=_float(motion, "min_area"),
            min_frames=_int(motion, "min_frames"),
            light_jump=_float(motion, "light_jump"),
            mask=tuple(_polygon(polygon, f"motion.mask[{index}]") for index, polygon in enumerate(mask)),
        ),
    )
    check_settings(settings)
    return settings


def decode_enabled(line: bytes) -> Enabled:
    """The enabled message in one line, or ProtocolError. Strict, like the settings."""
    message = _object(line)
    if message.get("type") != "enabled":
        raise ProtocolError("not an enabled message")
    _keys(message, ("type", "enabled"), "enabled")
    return Enabled(enabled=_bool(message, "enabled"))


def decode_from_agent(line: bytes) -> CameraSettings | Enabled:
    """Whichever of the agent's two messages the line is, or ProtocolError."""
    kind = _object(line).get("type")
    if kind == "settings":
        return decode_settings(line)
    if kind == "enabled":
        return decode_enabled(line)
    raise ProtocolError("not a message from the agent")


def decode_report(line: bytes) -> VisionReport:
    """The report in one line, or ProtocolError. Keys it doesn't know are ignored (see the module text)."""
    message = _object(line)
    if message.get("type") != "report":
        raise ProtocolError("not a report")
    luma = message.get("luma")
    error = message.get("error")
    if error is not None and not isinstance(error, str):
        raise ProtocolError("error must be text or null")
    if error is not None and len(error) > MAX_ERROR_LENGTH:
        error = error[: MAX_ERROR_LENGTH - 3] + "..."
    report = VisionReport(
        healthy=_bool(message, "healthy"),
        enabled=_bool(message, "enabled", True),
        blind=_bool(message, "blind"),
        motion=_float(message, "motion"),
        moving=_bool(message, "moving"),
        luma=None if luma is None else _float(message, "luma"),
        error=error,
    )
    _check_report(report)
    return report


class LineReader:
    """Splits what a stream socket delivers into lines. Not thread safe: one per connection, on one thread."""

    def __init__(self, max_line: int = MAX_LINE_BYTES) -> None:
        self._max = max_line
        self._buffer = bytearray()

    def feed(self, data: bytes) -> list[bytes]:
        """The complete lines in `data` and what came before it, without their newlines. Empty lines are dropped.
        Raises ProtocolError when a line grows past the limit (the connection should then be closed)."""
        self._buffer += data
        lines: list[bytes] = []
        while True:
            end = self._buffer.find(b"\n")
            if end < 0:
                break
            line = bytes(self._buffer[:end]).strip()
            del self._buffer[: end + 1]
            if len(line) > self._max:
                raise ProtocolError(f"line is longer than {self._max} bytes")
            if line:
                lines.append(line)
        if len(self._buffer) > self._max:
            raise ProtocolError(f"line is longer than {self._max} bytes")
        return lines
