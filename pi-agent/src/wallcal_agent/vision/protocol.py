"""What the agent and `wallcal-vision` say to each other over the Unix socket: JSON, one object per line.

Pure and standard library only, because the agent imports it and the agent must not need numpy or OpenCV. It imports
nothing from `config` either (so no PyYAML), like the other modules the `hw-probe` sensor probes load.

The agent listens on `SOCKET_PATH` and the service connects. Six messages exist:

- **settings**, agent to service, sent as soon as the service connects (and only then):
  `{"type": "settings", "version": 4, "device": "/dev/video0", "dark_luma": 25, "dark_lux": 3, "motion": {"fps": 5,
  "idle_fps": 2, "learn_rate": 0.05, "min_area": 0.005, "min_frames": 2, "light_jump": 0.2, "mask": [[[0.7, 0], [1,
  0], [1, 0.45]]]}, "person": {"enabled": true, "model": "/var/lib/wallcal-agent/models/person.onnx",
  "model_format": "yolov8", "size": 320, "runtime": "onnxruntime", "min_confidence": 0.45, "active_interval_s": 2,
  "still_interval_s": 15, "max_per_minute": 30}}`. The camera's whole config, checked by the agent's config loader.
  The service doesn't read the agent's config file (it holds the MQTT password); it opens no camera until it has these.
- **enabled**, agent to service, sent straight after the settings and again whenever it changes:
  `{"type": "enabled", "enabled": false}`. Whether the camera may run: the camera switch (`pi/camera/set`) and the
  camera's `off_hours`, as the agent works them out. While it is false the service keeps the camera device **closed**
  (so a webcam with an activity light shows it is off), and it opens nothing on a new connection until it has been told
  `true`: off is the default.
- **presence**, agent to service, sent straight after the enabled message and again whenever it changes:
  `{"type": "presence", "present": true}`. The agent's fused presence (`pi/presence`), null before there is one. The
  person detector's gate uses it: with presence on and nothing moving, the detector looks every `still_interval_s` to
  see whether someone is still there; with presence off and nothing moving it never runs.
- **report**, service to agent, when `healthy`, `blind`, `moving` or `people` changes, and otherwise once a second
  (`REPORT_INTERVAL_S`), so silence means the service is stuck: `{"type": "report", "healthy": true, "enabled": true,
  "blind": false, "motion": 0.0812, "moving": true, "luma": 87.2, "error": null, "people": 1, "person_conf": 0.81,
  "largest_box": 0.34, "person_error": null, "scene_luma": 92.4, "exposure": 333.0, "gain": 64.0}`. Numbers only: a
  report never carries a frame or any part of one.
  `error` is a short text saying why the camera isn't healthy (for the agent's log), else null. `enabled` is false
  while the camera is closed because it was switched off; the service is then healthy (it is doing what it was told),
  and blind, moving, motion, luma, error, the person fields and the light fields are false, 0, null, null, null and
  null. It is also sent when `healthy`, `enabled`, `blind` or `moving` changes.

  The person fields are the person detector's (see `VisionReport`): `people` is how many people its latest run saw,
  null while it has no current answer (person detection is off or not working, it hasn't run since the camera could
  see, or its latest run is older than twice `still_interval_s`); `person_conf` is the best person score of that run
  (it may be below `min_confidence` when `people` is 0), null with `people`; `largest_box` is the height of the biggest
  person found as a share of the frame (a rough "how close"), null unless `people` is 1 or more; and `person_error`
  says why person detection is not working (no model at the path, the model's shapes are wrong, no runtime), else
  null, and `people` is then null. Motion keeps working when person detection doesn't.

  The light fields are for estimating the room's light (camera_light.py, issue 214): `scene_luma` is the mean
  brightness of the whole frame, 0 to 255, the motion mask left out of it (a window that is masked for motion is still
  light in the room); `exposure` is the exposure time the camera says it used, in V4L2's units of 100 microseconds,
  and `gain` its raw V4L2 gain. Each is null when there is no frame, or when the camera won't say (OpenCV gives 0 or
  less for a control the camera doesn't have).

- **snapshot_request**, agent to service, only when someone asks for one from the app's settings page, to draw the
  motion mask on (issue 219): `{"type": "snapshot_request", "id": "a1b2"}`.
- **snapshot**, service to agent, the answer: `{"type": "snapshot", "id": "a1b2", "jpeg": "<base64>", "width": 480,
  "height": 270, "error": null}`, or with `jpeg`, `width` and `height` null and `error` saying why there is none (the
  camera is switched off or not open). This is the one message that carries a picture, and only this one, made from
  the next frame after a request, at most `SNAPSHOT_MAX_WIDTH` wide and small enough for a line of
  `MAX_SERVICE_LINE_BYTES`. The service never sends one unasked, keeps none, and never makes one while the camera is
  switched off (it is closed then).

A line longer than `MAX_LINE_BYTES` is an error, and so is one that isn't a known message with sound values. Each side
treats a bad line as a broken peer: it is logged and the connection is closed.

A decoder ignores keys it doesn't know in a report (and a report without `enabled` is enabled, one without the person
fields has them null), so a newer service can talk to an older agent; what the agent sends is checked strictly, because
both ends are always installed together. Version 2 added the enabled message, version 3 the person settings, the
presence message and the person fields of the report, and version 4 the snapshot messages. The report's light
fields came later without a new version, because they are only in the report, which an older agent reads without
them.
"""

import json
import math
import os
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

# The agent's runtime directory (systemd's RuntimeDirectory=wallcal-agent), which is removed when the agent stops.
SOCKET_PATH = "/run/wallcal-agent/vision.sock"
# The group the socket is given, so the service (running as its own user, in this group) may connect and nobody else.
SOCKET_GROUP = "wallcal-vision"
PROTOCOL_VERSION = 4
# Settings with a full mask are the longest message but a snapshot, a few kilobytes at most.
MAX_LINE_BYTES = 65536
# A snapshot may be longer: the agent reads the service's lines with this limit.
MAX_SERVICE_LINE_BYTES = 196608
# The widest snapshot the service sends, in pixels. Enough to draw a mask on, small enough for MQTT and a line.
SNAPSHOT_MAX_WIDTH = 480
# A snapshot request's id: short text, as the agent makes it.
SNAPSHOT_ID_MAX = 64
# The service reports at least this often.
REPORT_INTERVAL_S = 1.0
# No report for this long and the agent counts the camera as failed.
SILENCE_SECONDS = 10.0
# The most a report's `error` text may be. Longer ones are cut, not refused.
MAX_ERROR_LENGTH = 200

# Limits on the settings. The agent's config loader uses the same ones, so a config it accepts always encodes.
DARK_LUMA_RANGE = (0.0, 255.0)
DARK_LUX_RANGE = (0.0, 100000.0)
# How long after the panel is switched on or off a camera's motion says nothing, unless its `screen_settle_s` is set.
# The agent's own: the service is never told. The panel lights the room, so a switch changes the picture, too little
# for the motion detector's lighting guard to catch, and that would read as someone arriving: the screen would go off
# and straight back on. On a Samsung M80F in a lit room at night the motion was over about 6 seconds after a switch
# (docs/hardware-findings.md). Seconds.
DEFAULT_SCREEN_SETTLE_S = 15.0
SCREEN_SETTLE_RANGE = (0.0, 60.0)
FPS_RANGE = (0.2, 30.0)
LEARN_RATE_RANGE = (0.001, 1.0)
MIN_AREA_RANGE = (0.0, 1.0)
MIN_FRAMES_RANGE = (1, 100)
LIGHT_JUMP_RANGE = (0.01, 10.0)
MAX_MASK_POLYGONS = 16
MAX_POLYGON_POINTS = 64
MAX_DEVICE_LENGTH = 256
# The person detector's limits. The model's square input is a multiple of 32 (the YOLO strides are 8, 16 and 32).
PERSON_FORMATS = ("yolov8", "yolox")
PERSON_RUNTIMES = ("onnxruntime", "opencv")
PERSON_SIZE_RANGE = (128, 640)
PERSON_SIZE_STEP = 32
MIN_CONFIDENCE_RANGE = (0.05, 0.99)
ACTIVE_INTERVAL_RANGE = (0.5, 60.0)
STILL_INTERVAL_RANGE = (1.0, 600.0)
MAX_PER_MINUTE_RANGE = (1, 600)
MAX_MODEL_PATH_LENGTH = 256
# Where the model is when the agent is installed with systemd. In Docker the image sets MODELS_DIR_ENV instead.
DEFAULT_MODEL_PATH = "/var/lib/wallcal-agent/models/person.onnx"
# The Docker images set this to /models, where Compose mounts pi/models read-only into both containers.
MODELS_DIR_ENV = "WALLCAL_MODELS_DIR"
MODEL_FILE_NAME = "person.onnx"
# What a report's exposure (V4L2's 100 microsecond units: up to 1000 s) and raw gain may be.
EXPOSURE_RANGE = (0.0, 10000000.0)
GAIN_RANGE = (0.0, 1000000.0)
# The most people a report may count. Far more than a room holds; it only bounds a bad value.
MAX_PEOPLE = 100

# A polygon to ignore, as (x, y) points in fractions of the frame, (0, 0) at the top left. At least three points.
Polygon = tuple[tuple[float, float], ...]


def default_model_path(environ: Mapping[str, str] | None = None) -> str:
    """Where the person model is unless the config says otherwise.

    `<WALLCAL_MODELS_DIR>/person.onnx` when that variable names an absolute folder (the Docker images do), else
    `DEFAULT_MODEL_PATH`. An empty or relative value is ignored, because a relative path would depend on where the
    process happened to start. `environ` is os.environ when not given, so that a test can pass its own.
    """
    values = os.environ if environ is None else environ
    folder = values.get(MODELS_DIR_ENV, "").strip()
    if not folder.startswith("/"):
        return DEFAULT_MODEL_PATH
    return f"{folder.rstrip('/')}/{MODEL_FILE_NAME}"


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
class CameraPerson:
    """How the person detector runs (presence-sensing-plan section 4.4). The defaults are the plan's."""

    # False: motion only. The detector is never loaded.
    enabled: bool = True
    # The ONNX model file. Not shipped: the user downloads or exports one (see the README).
    model: str = field(default_factory=default_model_path)
    # The layout of the model's output: one of PERSON_FORMATS.
    model_format: str = "yolov8"
    # The model's square input, in pixels: a multiple of 32 within PERSON_SIZE_RANGE.
    size: int = 320
    # What runs the model: one of PERSON_RUNTIMES.
    runtime: str = "onnxruntime"
    # A person counts at or above this score, after non-maximum suppression.
    min_confidence: float = 0.45
    # While something moves and no person has been seen, the detector looks this often. Seconds.
    active_interval_s: float = 2.0
    # With presence on and nothing moving, it looks this often to see whether someone is still there. Seconds.
    still_interval_s: float = 15.0
    # The most runs in any 60 seconds, whatever else asks.
    max_per_minute: int = 30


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
    person: CameraPerson = field(default_factory=CameraPerson)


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
    # How many people the person detector's latest current run saw. None: no current answer (off, not working, not
    # run since the camera could see, or the run is older than twice `still_interval_s`).
    people: int | None = None
    # The best person score in that run, 0 to 1, even when it is below `min_confidence`. None with `people`.
    person_conf: float | None = None
    # The height of the largest person found, as a share of the frame, 0 to 1. None unless `people` is 1 or more.
    largest_box: float | None = None
    # Why person detection isn't working (no model, wrong shapes, no runtime), short, for the agent's log. `people` is
    # None with it.
    person_error: str | None = None
    # The mean brightness of the whole frame, mask or no mask, 0 to 255. None before the first frame.
    scene_luma: float | None = None
    # The exposure time the camera used, in V4L2's units of 100 microseconds. None: no frame, or the camera won't say.
    exposure: float | None = None
    # The camera's raw V4L2 gain. None: no frame, or the camera won't say.
    gain: float | None = None


@dataclass(frozen=True)
class Enabled:
    """The enabled message: whether the camera may run at all."""

    enabled: bool


@dataclass(frozen=True)
class FusedPresence:
    """The presence message: the agent's fused presence, None before there is one."""

    present: bool | None


@dataclass(frozen=True)
class SnapshotRequest:
    """The snapshot_request message: the agent wants one picture."""

    id: str


@dataclass(frozen=True)
class Snapshot:
    """The snapshot message: one JPEG (as base64 text) and its size, or why there is none."""

    id: str
    jpeg: str | None
    width: int | None
    height: int | None
    error: str | None


# --- Encoding ---


def _line(message: dict[str, Any], limit: int = MAX_LINE_BYTES) -> bytes:
    data = json.dumps(message, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8") + b"\n"
    if len(data) > limit:
        raise ProtocolError(f"message is longer than {limit} bytes")
    return data


def encode_settings(settings: CameraSettings) -> bytes:
    """One line, newline included. Raises ProtocolError if the settings are out of range (see `check_settings`)."""
    check_settings(settings)
    motion = settings.motion
    person = settings.person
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
            "person": {
                "enabled": person.enabled,
                "model": person.model,
                "model_format": person.model_format,
                "size": person.size,
                "runtime": person.runtime,
                "min_confidence": person.min_confidence,
                "active_interval_s": person.active_interval_s,
                "still_interval_s": person.still_interval_s,
                "max_per_minute": person.max_per_minute,
            },
        }
    )


def encode_enabled(enabled: bool) -> bytes:
    """One line, newline included: the enabled message."""
    return _line({"type": "enabled", "enabled": bool(enabled)})


def encode_presence(present: bool | None) -> bytes:
    """One line, newline included: the presence message."""
    return _line({"type": "presence", "present": None if present is None else bool(present)})


def _cut(text: str | None) -> str | None:
    if text is not None and len(text) > MAX_ERROR_LENGTH:
        return text[: MAX_ERROR_LENGTH - 3] + "..."
    return text


def encode_snapshot_request(request_id: str) -> bytes:
    """The snapshot_request message as one line."""
    if not request_id or len(request_id) > SNAPSHOT_ID_MAX:
        raise ProtocolError("a snapshot request's id must be 1 to 64 characters")
    return _line({"type": "snapshot_request", "id": request_id})


def encode_snapshot(snapshot: Snapshot) -> bytes:
    """The snapshot message as one line. Raises ProtocolError when the picture is too big for a line."""
    return _line(
        {
            "type": "snapshot",
            "id": snapshot.id,
            "jpeg": snapshot.jpeg,
            "width": snapshot.width,
            "height": snapshot.height,
            "error": _cut(snapshot.error),
        },
        MAX_SERVICE_LINE_BYTES,
    )


def encode_report(report: VisionReport) -> bytes:
    """One line, newline included. Raises ProtocolError for values out of range."""
    _check_report(report)
    return _line(
        {
            "type": "report",
            "healthy": report.healthy,
            "enabled": report.enabled,
            "blind": report.blind,
            "motion": round(report.motion, 4),
            "moving": report.moving,
            "luma": None if report.luma is None else round(report.luma, 1),
            "error": _cut(report.error),
            "people": report.people,
            "person_conf": None if report.person_conf is None else round(report.person_conf, 3),
            "largest_box": None if report.largest_box is None else round(report.largest_box, 3),
            "person_error": _cut(report.person_error),
            "scene_luma": None if report.scene_luma is None else round(report.scene_luma, 2),
            "exposure": None if report.exposure is None else round(report.exposure, 2),
            "gain": None if report.gain is None else round(report.gain, 2),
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
    check_person(settings.person)


def check_model_path(path: str, name: str = "person.model") -> None:
    """Raises ProtocolError unless `path` is an absolute path, not a directory, of at most MAX_MODEL_PATH_LENGTH."""
    if (
        not path.startswith("/")
        or path.endswith("/")
        or len(path) > MAX_MODEL_PATH_LENGTH
        or any(c in path for c in "\0\n")
    ):
        raise ProtocolError(f"{name} must be the absolute path of a model file")


def check_person(person: CameraPerson) -> None:
    """Raises ProtocolError naming the first person setting out of range."""
    check_model_path(person.model)
    if person.model_format not in PERSON_FORMATS:
        raise ProtocolError(f"person.model_format must be one of {', '.join(PERSON_FORMATS)}")
    low, high = PERSON_SIZE_RANGE
    if not low <= person.size <= high or person.size % PERSON_SIZE_STEP:
        raise ProtocolError(f"person.size must be a multiple of {PERSON_SIZE_STEP} from {low} to {high}")
    if person.runtime not in PERSON_RUNTIMES:
        raise ProtocolError(f"person.runtime must be one of {', '.join(PERSON_RUNTIMES)}")
    _check_range(person.min_confidence, MIN_CONFIDENCE_RANGE, "person.min_confidence")
    _check_range(person.active_interval_s, ACTIVE_INTERVAL_RANGE, "person.active_interval_s")
    _check_range(person.still_interval_s, STILL_INTERVAL_RANGE, "person.still_interval_s")
    if person.active_interval_s > person.still_interval_s:
        raise ProtocolError("person.active_interval_s must not be more than person.still_interval_s")
    low, high = MAX_PER_MINUTE_RANGE
    if not low <= person.max_per_minute <= high:
        raise ProtocolError(f"person.max_per_minute must be {low} to {high}, got {person.max_per_minute!r}")


def _check_report(report: VisionReport) -> None:
    if not report.enabled and not (
        report.healthy
        and not report.blind
        and not report.moving
        and report.motion == 0.0
        and report.luma is None
        and report.error is None
        and report.people is None
        and report.person_error is None
        and report.scene_luma is None
        and report.exposure is None
        and report.gain is None
    ):
        raise ProtocolError("a camera that is switched off is healthy and reports nothing else")
    _check_range(report.motion, (0.0, 1.0), "motion")
    if report.luma is not None:
        _check_range(report.luma, (0.0, 255.0), "luma")
    if report.scene_luma is not None:
        _check_range(report.scene_luma, (0.0, 255.0), "scene_luma")
    if report.exposure is not None:
        _check_range(report.exposure, EXPOSURE_RANGE, "exposure")
    if report.gain is not None:
        _check_range(report.gain, GAIN_RANGE, "gain")
    if report.people is None:
        if report.person_conf is not None or report.largest_box is not None:
            raise ProtocolError("person_conf and largest_box come only with people")
    else:
        if isinstance(report.people, bool) or not 0 <= report.people <= MAX_PEOPLE:
            raise ProtocolError(f"people must be 0 to {MAX_PEOPLE}")
        if report.person_error is not None:
            raise ProtocolError("people is null while there is a person_error")
        if report.person_conf is None:
            raise ProtocolError("person_conf comes with people")
        _check_range(report.person_conf, (0.0, 1.0), "person_conf")
        if report.people == 0:
            if report.largest_box is not None:
                raise ProtocolError("largest_box is null when people is 0")
        else:
            if report.largest_box is None:
                raise ProtocolError("largest_box comes with people above 0")
            _check_range(report.largest_box, (0.0, 1.0), "largest_box")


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
    _keys(message, ("type", "version", "device", "dark_luma", "dark_lux", "motion", "person"), "settings")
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
        person=_decode_person(message.get("person")),
    )
    check_settings(settings)
    return settings


def _decode_person(person: Any) -> CameraPerson:
    if not isinstance(person, dict):
        raise ProtocolError("person must be an object")
    _keys(
        person,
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
        "person",
    )
    texts = {}
    for key in ("model", "model_format", "runtime"):
        value = person.get(key)
        if not isinstance(value, str):
            raise ProtocolError(f"person.{key} must be text")
        texts[key] = value
    return CameraPerson(
        enabled=_bool(person, "enabled"),
        model=texts["model"],
        model_format=texts["model_format"],
        size=_int(person, "size"),
        runtime=texts["runtime"],
        min_confidence=_float(person, "min_confidence"),
        active_interval_s=_float(person, "active_interval_s"),
        still_interval_s=_float(person, "still_interval_s"),
        max_per_minute=_int(person, "max_per_minute"),
    )


def decode_enabled(line: bytes) -> Enabled:
    """The enabled message in one line, or ProtocolError. Strict, like the settings."""
    message = _object(line)
    if message.get("type") != "enabled":
        raise ProtocolError("not an enabled message")
    _keys(message, ("type", "enabled"), "enabled")
    return Enabled(enabled=_bool(message, "enabled"))


def decode_presence(line: bytes) -> FusedPresence:
    """The presence message in one line, or ProtocolError. Strict, like the settings."""
    message = _object(line)
    if message.get("type") != "presence":
        raise ProtocolError("not a presence message")
    _keys(message, ("type", "present"), "presence")
    if "present" not in message:
        raise ProtocolError("present must be true, false or null")
    present = message["present"]
    if present is not None and not isinstance(present, bool):
        raise ProtocolError("present must be true, false or null")
    return FusedPresence(present=present)


def decode_snapshot_request(line: bytes) -> SnapshotRequest:
    """The snapshot_request message in one line, or ProtocolError. Strict, like the settings."""
    message = _object(line)
    if message.get("type") != "snapshot_request":
        raise ProtocolError("not a snapshot request")
    _keys(message, ("type", "id"), "snapshot_request")
    request_id = message.get("id")
    if not isinstance(request_id, str) or not request_id or len(request_id) > SNAPSHOT_ID_MAX:
        raise ProtocolError("id must be 1 to 64 characters")
    return SnapshotRequest(id=request_id)


def decode_from_agent(line: bytes) -> CameraSettings | Enabled | FusedPresence | SnapshotRequest:
    """Whichever of the agent's four messages the line is, or ProtocolError."""
    kind = _object(line).get("type")
    if kind == "snapshot_request":
        return decode_snapshot_request(line)
    if kind == "settings":
        return decode_settings(line)
    if kind == "enabled":
        return decode_enabled(line)
    if kind == "presence":
        return decode_presence(line)
    raise ProtocolError("not a message from the agent")


def _optional_text(message: dict[str, Any], key: str) -> str | None:
    value = message.get(key)
    if value is not None and not isinstance(value, str):
        raise ProtocolError(f"{key} must be text or null")
    return _cut(value)


def _optional_float(message: dict[str, Any], key: str) -> float | None:
    return None if message.get(key) is None else _float(message, key)


def decode_report(line: bytes) -> VisionReport:
    """The report in one line, or ProtocolError. Keys it doesn't know are ignored (see the module text)."""
    message = _object(line)
    if message.get("type") != "report":
        raise ProtocolError("not a report")
    luma = message.get("luma")
    report = VisionReport(
        healthy=_bool(message, "healthy"),
        enabled=_bool(message, "enabled", True),
        blind=_bool(message, "blind"),
        motion=_float(message, "motion"),
        moving=_bool(message, "moving"),
        luma=None if luma is None else _float(message, "luma"),
        error=_optional_text(message, "error"),
        people=None if message.get("people") is None else _int(message, "people"),
        person_conf=None if message.get("person_conf") is None else _float(message, "person_conf"),
        largest_box=None if message.get("largest_box") is None else _float(message, "largest_box"),
        person_error=_optional_text(message, "person_error"),
        scene_luma=_optional_float(message, "scene_luma"),
        exposure=_optional_float(message, "exposure"),
        gain=_optional_float(message, "gain"),
    )
    _check_report(report)
    return report


def decode_snapshot(line: bytes) -> Snapshot:
    """The snapshot message in one line, or ProtocolError. A picture comes with its size, or there is an error."""
    message = _object(line)
    if message.get("type") != "snapshot":
        raise ProtocolError("not a snapshot")
    request_id = message.get("id")
    if not isinstance(request_id, str) or not request_id or len(request_id) > SNAPSHOT_ID_MAX:
        raise ProtocolError("id must be 1 to 64 characters")
    jpeg = message.get("jpeg")
    error = _optional_text(message, "error")
    if jpeg is None:
        if error is None:
            raise ProtocolError("a snapshot without a picture must say why")
        return Snapshot(id=request_id, jpeg=None, width=None, height=None, error=error)
    if not isinstance(jpeg, str) or not jpeg:
        raise ProtocolError("jpeg must be base64 text or null")
    width, height = _int(message, "width"), _int(message, "height")
    if not (0 < width <= 4096 and 0 < height <= 4096):
        raise ProtocolError("width and height must be 1 to 4096")
    return Snapshot(id=request_id, jpeg=jpeg, width=width, height=height, error=None)


def decode_from_service(line: bytes) -> VisionReport | Snapshot:
    """A report or a snapshot, or ProtocolError."""
    if _object(line).get("type") == "snapshot":
        return decode_snapshot(line)
    return decode_report(line)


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
