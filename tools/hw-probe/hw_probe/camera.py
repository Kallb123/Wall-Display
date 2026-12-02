"""`hw-probe camera`: what a USB webcam costs a Pi, for the presence camera (docs/presence-sensing-plan.md section 4).

The camera input is a motion detector that runs all the time and a person detector that runs when asked, while
Chromium draws the display on the same chip. This probe measures what that costs on this Pi, and whether the motion
detector copes with the room:

- It lists the camera's modes (`v4l2-ctl`), and times each of a few cheap ones: the frame rate the camera really gives,
  how long a read takes, the CPU the capture uses and what `MotionDetector` costs per frame at that size.
- It watches the camera with the motion detector at `--fps`, in guided steps (an empty view, someone walking past, a
  light switched, the lens covered) and then freely, to see false triggers, the lighting guard and blindness at work.
- It times the person detector (ONNX models given with `--model`, on onnxruntime and OpenCV) on a real frame.
- With `--with-render` it repeats the timings while the render probe draws the photo frame in a child process, which is
  the load the display really puts on the Pi, and samples the system's CPU use idle and under render.

Privacy: a frame is kept in memory only as long as the probe needs it (to time the motion detector, to give the person
detector a real picture) and is never logged or sent anywhere. The one exception is `--snapshot FILE`, which writes a
single frame with the ignored areas drawn on it, so you can check a `--mask`. Nothing else is ever written.

OpenCV and numpy are imported when the probe starts working with the camera, not before, so `--help` and the device
listing work without them. The motion and person detector libraries (`motion.py` and `detector.py`) are the code that
PR P.7 and P.9 lift into the agent. Capture here asks OpenCV for BGR frames, so its CPU includes the conversion from
the camera's own format, which the agent may avoid: read the capture CPU as an upper bound.

Everything that touches the world is a factory on `run(...)` (opening a capture, the process clock, starting the render
child, reading files), and the analysis is plain functions, so the tests never need a camera, never really wait and
never start a render.
"""

import argparse
import contextlib
import math
import os
import re
import shlex
import signal
import statistics
import subprocess
import sys
import tempfile
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Protocol

from . import system
from .context import Context
from .report import Section, Status, Table
from .runner import CommandMissing, CommandTimeout

DEFAULT_FPS = 5.0
RUNTIMES = ("onnxruntime", "opencv")
DEFAULT_SIZES = (256, 320)
HW_PROBE_SCRIPT = Path(__file__).resolve().parent.parent / "hw-probe"

OPENCV_HINT = "sudo apt install python3-opencv python3-numpy"
NEEDS_PERSON = "needs someone at the camera"
# The plan's expectations, which the verdict lines compare the measurements with.
MOTION_CPU_BUDGET_PCT = 5.0
DETECTOR_CPU_BUDGET_PCT = 10.0
DETECTOR_MAX_PER_MINUTE = 30

# Device names of the Pi's own video hardware (codecs, ISP, CSI camera front ends): not webcams.
NOT_WEBCAMS = ("bcm2835-codec", "bcm2835-isp", "rpivid", "pispbe", "rpi-hevc", "rp1-cfe", "unicam", "pisp")
# What to time when v4l2-ctl cannot say what the camera offers.
FALLBACK_MODES = ("YUYV 320x240@30", "YUYV 640x480@30", "MJPG 640x480@30", "MJPG 1280x720@30")

# How many of the last frames of a mode are kept in memory to time the motion detector on, and how many calls to time.
KEPT_FRAMES = 12
MOTION_TIMING_CALLS = 30
MAX_FAILED_READS = 30
WARMUP_RUNS = 3
# Seconds of an "Empty view" step in which someone is still walking out of view: not counted.
EMPTY_GRACE_SECONDS = 3.0
# Where the render probe says it has reached the photo frame, the representative load (see render.py's progress lines).
RENDER_READY_MARKER = "photo: Measuring"
RENDER_POLL_SECONDS = 1.0
RENDER_STOP_SECONDS = 15.0
RENDER_KILL_SECONDS = 5.0


# --- Modes and devices: pure parsers over `v4l2-ctl` output ---


@dataclass(frozen=True)
class Mode:
    """A capture format the camera offers: its FOURCC, a size and the frame rates it gives at that size."""

    fourcc: str
    width: int
    height: int
    fps: tuple[float, ...]


@dataclass(frozen=True)
class CaptureMode:
    """A mode to open the camera with. `fps` 0 and an empty `fourcc` mean "leave it to the driver"."""

    fourcc: str
    width: int
    height: int
    fps: float = 0.0

    @property
    def label(self) -> str:
        text = f"{self.width}x{self.height}"
        if self.fps:
            text += f"@{self.fps:g}"
        return f"{self.fourcc} {text}" if self.fourcc else text

    @property
    def pixels(self) -> int:
        return self.width * self.height


@dataclass(frozen=True)
class Device:
    name: str
    path: str


def parse_devices(text: str) -> list[Device]:
    """The `/dev/video*` nodes in `v4l2-ctl --list-devices` output, each with the name of the device they belong to.

    The output is a name line (`HD Webcam C920 (usb-0000:01:00.0-1.2):`) followed by indented device nodes.
    """
    devices = []
    name = ""
    for line in text.splitlines():
        if not line.strip():
            continue
        if line[0] not in " \t":
            name = re.sub(r"\s*\([^()]*\):?\s*$", "", line.strip()).rstrip(":").strip()
        elif line.strip().startswith("/dev/video"):
            devices.append(Device(name, line.strip()))
    return devices


def is_webcam_name(name: str) -> bool:
    """False for the Pi's own codec, ISP and camera front-end devices, which also appear as /dev/video nodes."""
    lowered = name.lower()
    return not any(part in lowered for part in NOT_WEBCAMS)


def parse_formats(text: str) -> list[Mode]:
    """The capture modes in `v4l2-ctl -d DEV --list-formats-ext` output. Only discrete sizes are listed.

    Sections for other buffer types (a metadata node's `Type: Metadata Capture`) are left out.
    """
    modes: list[Mode] = []
    capturing = True
    fourcc = ""
    size: tuple[int, int] | None = None
    rates: list[float] = []

    def flush() -> None:
        if fourcc and size is not None and capturing:
            found = tuple(sorted(set(rates), reverse=True))
            if not any(m.fourcc == fourcc and (m.width, m.height) == size for m in modes):
                modes.append(Mode(fourcc, size[0], size[1], found))

    for line in text.splitlines():
        if match := re.match(r"\s*Type:\s*(.+?)\s*$", line):
            flush()
            size, rates = None, []
            capturing = "Video Capture" in match.group(1)
            fourcc = ""
        elif match := re.match(r"\s*\[\d+\]:\s*'([^']{4})'", line):
            flush()
            size, rates = None, []
            fourcc = match.group(1)
        elif match := re.match(r"\s*Size:\s*Discrete\s+(\d+)x(\d+)", line):
            flush()
            size, rates = (int(match.group(1)), int(match.group(2))), []
        elif size is not None and (match := re.search(r"\((\d+(?:\.\d+)?)\s*fps\)", line)):
            rates.append(float(match.group(1)))
    flush()
    return modes


def best_fps(mode: Mode, limit: float = 30.0) -> float:
    """The highest frame rate the mode offers up to `limit` (the lowest if all are faster), 0 if it lists none."""
    if not mode.fps:
        return 0.0
    within = [rate for rate in mode.fps if rate <= limit + 0.01]
    return max(within) if within else min(mode.fps)


def select_modes(modes: list[Mode]) -> list[CaptureMode]:
    """The modes worth timing: the smallest YUYV at or above 320x240, then 640x480 YUYV, 640x480 MJPG and 1280x720
    MJPG, whichever the camera has, each once, at the highest frame rate it offers up to 30."""
    wanted: list[Mode] = []
    big_enough = [m for m in modes if m.fourcc == "YUYV" and m.width >= 320 and m.height >= 240]
    if big_enough:
        wanted.append(min(big_enough, key=lambda m: (m.width * m.height, m.width)))
    for fourcc, width, height in (("YUYV", 640, 480), ("MJPG", 640, 480), ("MJPG", 1280, 720)):
        wanted += [m for m in modes if (m.fourcc, m.width, m.height) == (fourcc, width, height)]
    chosen: list[CaptureMode] = []
    for mode in wanted:
        pick = CaptureMode(mode.fourcc, mode.width, mode.height, best_fps(mode))
        if not any((c.fourcc, c.width, c.height) == (pick.fourcc, pick.width, pick.height) for c in chosen):
            chosen.append(pick)
    return chosen


def parse_mode(text: str) -> CaptureMode:
    """One `--modes` entry: `WIDTHxHEIGHT`, then optionally `@FPS` and `:FOURCC`, such as `640x480@30:YUYV`."""
    match = re.fullmatch(r"(\d+)x(\d+)(?:@(\d+(?:\.\d+)?))?(?::([A-Za-z0-9 ]{4}))?", text.strip())
    if match is None:
        raise ValueError(f"{text!r} is not a mode: use WIDTHxHEIGHT[@FPS][:FOURCC], such as 640x480@30:YUYV")
    width, height = int(match.group(1)), int(match.group(2))
    if width < 1 or height < 1:
        raise ValueError(f"{text!r} has an empty size")
    return CaptureMode((match.group(4) or "").upper(), width, height, float(match.group(3) or 0))


def fallback_modes() -> list[CaptureMode]:
    return [parse_mode(f"{text.split()[1]}:{text.split()[0]}") for text in FALLBACK_MODES]


def format_rates(rates: tuple[float, ...]) -> str:
    return ", ".join(f"{rate:g}" for rate in rates) + " fps" if rates else "not listed"


# --- Numbers: pure functions over measurements ---


def percentile(values: list[float], percent: float) -> float:
    """The value below which `percent` of the values fall (nearest rank). 0 for no values."""
    if not values:
        return 0.0
    ordered = sorted(values)
    rank = max(1, math.ceil(percent / 100 * len(ordered)))
    return ordered[min(rank, len(ordered)) - 1]


def cpu_percent_of_core(cpu_seconds: float, wall_seconds: float) -> float | None:
    """Process CPU time as a percentage of one core over a wall-clock interval."""
    if wall_seconds <= 0:
        return None
    return 100 * cpu_seconds / wall_seconds


def motion_cpu_percent(motion_ms: float, fps: float) -> float:
    """The share of one core that processing `fps` frames a second at `motion_ms` each takes."""
    return motion_ms * fps / 10


def format_ms(ms: float) -> str:
    """A time in milliseconds: one decimal under 10 ms (so a fast run doesn't read as 0), whole numbers above."""
    return f"{ms:.1f}" if ms < 10 else f"{ms:.0f}"


def runs_per_minute(median_ms: float, budget_percent: float = DETECTOR_CPU_BUDGET_PCT) -> float:
    """How many runs a minute fit in `budget_percent` of one core when each takes `median_ms`."""
    if median_ms <= 0:
        return math.inf
    return 60000 * budget_percent / 100 / median_ms


@dataclass(frozen=True)
class CpuTimes:
    busy: int  # jiffies
    total: int


def parse_proc_stat(text: str | None) -> CpuTimes | None:
    """The system-wide CPU times from the `cpu` line of /proc/stat. Idle is `idle` plus `iowait`."""
    for line in (text or "").splitlines():
        fields = line.split()
        if fields and fields[0] == "cpu":
            try:
                values = [int(field) for field in fields[1:]]
            except ValueError:
                return None
            if len(values) < 4:
                return None
            idle = values[3] + (values[4] if len(values) > 4 else 0)
            total = sum(values[:8])  # guest time is already counted in user
            return CpuTimes(total - idle, total)
    return None


def cpu_busy(prev: CpuTimes | None, cur: CpuTimes | None) -> float | None:
    """How busy the whole system was between two readings of /proc/stat, 0 to 100. None if it can't be told."""
    if prev is None or cur is None or cur.total <= prev.total:
        return None
    return 100 * max(0, cur.busy - prev.busy) / (cur.total - prev.total)


class CpuMeter:
    """Adds up the system's CPU use over the stretches of a pass that are measured (not the guided steps)."""

    def __init__(self, read_file: Callable[[str], str | None]) -> None:
        self._read = read_file
        self._start: CpuTimes | None = None
        self._busy = 0
        self._total = 0

    def start(self) -> None:
        self._start = parse_proc_stat(self._read("/proc/stat"))

    def stop(self) -> None:
        end = parse_proc_stat(self._read("/proc/stat"))
        if self._start is not None and end is not None and end.total > self._start.total:
            self._busy += max(0, end.busy - self._start.busy)
            self._total += end.total - self._start.total
        self._start = None

    @property
    def percent(self) -> float | None:
        return 100 * self._busy / self._total if self._total else None


def yaml_motion_block(fps: float, polygons: list[str]) -> str:
    """The agent config's `motion:` settings as one line of YAML, with the mask polygons as they were entered."""
    parts = [f"fps: {fps:g}"]
    if polygons:
        shapes = []
        for text in polygons:
            points = [pair.split(",") for pair in text.replace(";", " ").split()]
            shapes.append("[" + ", ".join(f"[{x}, {y}]" for x, y in points) + "]")
        parts.append("mask: [" + ", ".join(shapes) + "]")
    return "motion: {" + ", ".join(parts) + "}"


def pick_frame(frames: dict[str, Any]) -> Any | None:
    """The frame closest to 640 pixels wide (the larger on a tie), which is the size the plan feeds the detector."""
    best = None
    best_key: tuple[int, int] | None = None
    for frame in frames.values():
        width = int(frame.shape[1])
        key = (abs(width - 640), -width)
        if best_key is None or key < best_key:
            best, best_key = frame, key
    return best


def format_motion_line(result: Any) -> str:
    """One live line: `motion 0.023  moving  luma 112`, with `light guard` and `blind` where they apply."""
    state = "light guard" if result.light_guard else "moving" if result.moving else "still"
    line = f"motion {result.motion:.3f}  {state}  luma {result.luma:.0f}"
    return line + "  blind" if result.blind else line


# --- Live motion steps ---


@dataclass
class StepStats:
    """What the motion detector said during one step or watch."""

    name: str
    frames: int = 0
    peak: float = 0.0
    moving_frames: int = 0
    light_frames: int = 0
    light_events: int = 0
    blind_frames: int = 0
    luma_total: float = 0.0
    first_moving: float | None = None  # seconds into the step
    first_blind: float | None = None
    error: str = ""
    _was_light: bool = field(default=False, repr=False)

    def add(self, result: Any, seconds_in: float) -> None:
        self.frames += 1
        self.peak = max(self.peak, result.motion)
        self.luma_total += result.luma
        if result.moving:
            self.moving_frames += 1
            if self.first_moving is None:
                self.first_moving = seconds_in
        if result.light_guard:
            self.light_frames += 1
            if not self._was_light:
                self.light_events += 1
        self._was_light = result.light_guard
        if result.blind:
            self.blind_frames += 1
            if self.first_blind is None:
                self.first_blind = seconds_in

    @property
    def mean_luma(self) -> float:
        return self.luma_total / self.frames if self.frames else 0.0


def judge_empty(stats: StepStats) -> tuple[bool, str]:
    if stats.moving_frames == 0:
        return True, f"no motion in {stats.frames} frames (peak {stats.peak:.3f})"
    return False, (
        f"{stats.moving_frames} of {stats.frames} frames counted as motion with nobody there (peak {stats.peak:.3f}): "
        "find what moves (a window, a screen, a curtain, a fan) and hide it with --mask"
    )


def judge_walk(stats: StepStats) -> tuple[bool, str]:
    if stats.moving_frames:
        return True, f"motion seen after {stats.first_moving or 0:.1f} s (peak {stats.peak:.3f})"
    return False, f"no motion in {stats.frames} frames (peak {stats.peak:.3f}): is the walk in the camera's view?"


def judge_light(stats: StepStats) -> tuple[bool, str]:
    if stats.light_events:
        return True, f"the light guard fired {stats.light_events} time{'s' if stats.light_events != 1 else ''}"
    return False, (
        f"the light guard never fired (peak motion {stats.peak:.3f}, mean luma {stats.mean_luma:.0f}): "
        "the change may have been too small or too slow, or the camera's exposure hid it"
    )


def judge_cover(stats: StepStats, dark_luma: float, dark_seconds: float) -> tuple[bool, str]:
    if stats.blind_frames:
        return True, f"reported blind after {stats.first_blind or 0:.1f} s (mean luma {stats.mean_luma:.0f})"
    return False, (
        f"never reported blind (mean luma {stats.mean_luma:.0f}; blind needs it below {dark_luma:g} for "
        f"{dark_seconds:g} s): cover the lens fully, or the camera's exposure may be brightening a dark scene"
    )


# --- The camera and the render child, as the probe uses them ---


class Capture(Protocol):
    def isOpened(self) -> bool: ...
    def read(self) -> tuple[bool, Any]: ...
    def grab(self) -> bool: ...
    def retrieve(self) -> tuple[bool, Any]: ...
    def release(self) -> None: ...


class RenderChild(Protocol):
    """The render probe running as a child. Signals go to its whole process group."""

    def poll(self) -> int | None: ...
    def send_signal(self, sig: int) -> None: ...
    def wait(self, timeout: float) -> int | None:
        """The exit status, or None if it was still running after `timeout` seconds."""
        ...


class _PopenChild:
    def __init__(self, proc: subprocess.Popen[bytes]) -> None:
        self._proc = proc

    def poll(self) -> int | None:
        return self._proc.poll()

    def send_signal(self, sig: int) -> None:
        with contextlib.suppress(ProcessLookupError, PermissionError):
            os.killpg(self._proc.pid, sig)

    def wait(self, timeout: float) -> int | None:
        try:
            return self._proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            return None


def _restore_sigint() -> None:
    # A probe started in the background has SIGINT ignored, which a child inherits, and then Python would never turn
    # Ctrl-C into KeyboardInterrupt: the render probe would not clean up Chromium when stopped.
    signal.signal(signal.SIGINT, signal.SIG_DFL)


def start_render_child(argv: list[str], log_path: str) -> RenderChild:
    """Starts the command in its own session, with its output going to the log file."""
    with open(log_path, "wb") as log:
        proc = subprocess.Popen(
            argv,
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=subprocess.STDOUT,
            start_new_session=True,
            preexec_fn=_restore_sigint,
        )
    return _PopenChild(proc)


def stop_render_child(child: RenderChild) -> bool:
    """Interrupts the child (so render stops Chromium itself), waits, then kills it. True if it stopped by itself."""
    if child.poll() is not None:
        return True
    child.send_signal(signal.SIGINT)
    if child.wait(RENDER_STOP_SECONDS) is not None:
        return True
    child.send_signal(signal.SIGKILL)
    child.wait(RENDER_KILL_SECONDS)
    return False


def load_libs() -> SimpleNamespace:
    """OpenCV, numpy and the motion and detector libraries. Raises ImportError if OpenCV or numpy is missing."""
    import cv2
    import numpy

    from . import detector, motion

    return SimpleNamespace(cv2=cv2, np=numpy, motion=motion, detector=detector)


def open_v4l2_capture(cv2: Any, device: str, mode: CaptureMode) -> Capture:
    """Opens the camera with V4L2 and asks for the mode and a one-frame buffer, so a frame is never stale."""
    capture = cv2.VideoCapture(device, cv2.CAP_V4L2)
    if capture.isOpened():
        if mode.fourcc:
            capture.set(cv2.CAP_PROP_FOURCC, cv2.VideoWriter_fourcc(*mode.fourcc))
        capture.set(cv2.CAP_PROP_FRAME_WIDTH, mode.width)
        capture.set(cv2.CAP_PROP_FRAME_HEIGHT, mode.height)
        if mode.fps:
            capture.set(cv2.CAP_PROP_FPS, mode.fps)
        capture.set(cv2.CAP_PROP_BUFFERSIZE, 1)
    return capture


def _video_nodes() -> list[str]:
    folder = Path("/dev")
    try:
        nodes = [p for p in folder.iterdir() if re.fullmatch(r"video\d+", p.name)]
    except OSError:
        return []
    return [str(p) for p in sorted(nodes, key=lambda p: int(p.name[5:]))]


# --- Arguments ---


def _positive(kind: type) -> Callable[[str], Any]:
    def parse(text: str) -> Any:
        try:
            value = kind(text)
        except ValueError:
            raise argparse.ArgumentTypeError(f"{text!r} is not a number") from None
        if not value > 0:
            raise argparse.ArgumentTypeError("must be above 0")
        return value

    return parse


def _not_negative(text: str) -> float:
    try:
        value = float(text)
    except ValueError:
        raise argparse.ArgumentTypeError(f"{text!r} is not a number") from None
    if value < 0:
        raise argparse.ArgumentTypeError("must not be negative")
    return value


def _modes_arg(text: str) -> list[CaptureMode]:
    try:
        return [parse_mode(part) for part in text.split(",") if part.strip()]
    except ValueError as error:
        raise argparse.ArgumentTypeError(str(error)) from None


def _sizes_arg(text: str) -> tuple[int, ...]:
    try:
        sizes = tuple(int(part) for part in text.split(",") if part.strip())
    except ValueError:
        raise argparse.ArgumentTypeError(f"{text!r} is not a list of sizes such as 256,320") from None
    if not sizes or any(size < 32 for size in sizes):
        raise argparse.ArgumentTypeError("give one or more sizes of at least 32, such as 256,320")
    return sizes


def _runtimes_arg(text: str) -> list[str]:
    names = [part.strip() for part in text.split(",") if part.strip()]
    bad = [name for name in names if name not in RUNTIMES]
    if not names or bad:
        raise argparse.ArgumentTypeError(f"use a list of {', '.join(RUNTIMES)}")
    return names


def add_arguments(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--device", metavar="PATH", help="the camera, such as /dev/video0 (default: the first found)")
    parser.add_argument(
        "--modes",
        type=_modes_arg,
        metavar="LIST",
        help="modes to time, such as 640x480@30:YUYV,1280x720@30:MJPG (default: a choice of cheap ones)",
    )
    parser.add_argument(
        "--mode-seconds", type=_positive(float), default=5, metavar="N", help="how long to time each mode (default: 5)"
    )
    parser.add_argument(
        "--motion-seconds",
        type=_not_negative,
        default=60,
        metavar="N",
        help="how long the free motion watch lasts (default: 60, 0 skips it)",
    )
    parser.add_argument(
        "--step-seconds",
        type=_positive(float),
        default=10,
        metavar="N",
        help="how long each guided step lasts (default: 10)",
    )
    parser.add_argument(
        "--fps",
        type=_positive(float),
        default=DEFAULT_FPS,
        metavar="N",
        help=f"motion processing rate (default: {DEFAULT_FPS:g})",
    )
    parser.add_argument(
        "--mask",
        action="append",
        default=[],
        metavar="POLYGON",
        help='an area to ignore, as fractions of the frame: "0.7,0 1,0 1,0.45 0.7,0.45" (repeatable)',
    )
    parser.add_argument(
        "--model", action="append", default=[], metavar="PATH", help="an ONNX person detector to time (repeatable)"
    )
    parser.add_argument(
        "--runtimes",
        type=_runtimes_arg,
        metavar="LIST",
        help="runtimes to time the models on (default: each of onnxruntime and opencv that is installed)",
    )
    parser.add_argument(
        "--sizes",
        type=_sizes_arg,
        default=DEFAULT_SIZES,
        metavar="LIST",
        help="model input sizes to time when the model's size is not fixed (default: 256,320)",
    )
    parser.add_argument(
        "--runs", type=_positive(int), default=20, metavar="N", help="timed runs per model, after 3 warm-up runs (20)"
    )
    parser.add_argument(
        "--threads", type=_positive(int), default=2, metavar="N", help="threads for the person detector (default: 2)"
    )
    parser.add_argument(
        "--with-render",
        action="store_true",
        help="repeat the timings while the render probe draws the photo frame, the display's real load",
    )
    parser.add_argument(
        "--render-args", default="", metavar="STR", help="extra options for the render probe, such as '--photos DIR'"
    )
    parser.add_argument(
        "--render-warmup",
        type=_positive(float),
        default=90,
        metavar="N",
        help="how long to wait for the render probe to start measuring (default: 90)",
    )
    parser.add_argument(
        "--snapshot",
        type=Path,
        metavar="FILE",
        help="write one frame, with the --mask areas drawn on it, to check the mask (the only file written)",
    )


# --- The probe ---


@dataclass
class ModeResult:
    mode: CaptureMode
    load: str
    error: str = ""
    size: tuple[int, int] | None = None
    frames: int = 0
    fps: float = 0.0
    read_ms: float = 0.0
    cpu_pct: float | None = None
    motion_ms: float | None = None
    frame: Any = None  # the last frame, in memory only


@dataclass
class DetectorRow:
    load: str
    model: str
    runtime: str
    size: int
    median_ms: float | None = None
    p90_ms: float | None = None
    letterbox_ms: float | None = None
    score: float | None = None
    error: str = ""


def _label(text: str, load: str) -> str:
    return text if load == "idle" else f"{text} ({load})"


def _tail(text: str, lines: int = 4) -> str:
    return " | ".join(line.strip() for line in text.splitlines()[-lines:] if line.strip())


class CameraProbe:
    def __init__(
        self,
        args: argparse.Namespace,
        ctx: Context,
        section: Section,
        *,
        open_capture: Callable[[str, CaptureMode], Capture] | None,
        process_time: Callable[[], float],
        perf_counter: Callable[[], float],
        start_render: Callable[[list[str], str], RenderChild],
        read_file: Callable[[str], str | None],
        list_nodes: Callable[[], list[str]],
        load: Callable[[], SimpleNamespace],
        open_detector: Callable[..., Any] | None,
        model_info: Callable[[str], Any] | None,
        runtimes: Callable[[], list[str]] | None,
    ) -> None:
        self.args = args
        self.ctx = ctx
        self.section = section
        self._open_capture = open_capture
        self._process_time = process_time
        self._perf = perf_counter
        self._start_render = start_render
        self._read_file = read_file
        self._list_nodes = list_nodes
        self._load = load
        self._open_detector = open_detector
        self._model_info = model_info
        self._runtimes = runtimes
        self.libs: SimpleNamespace = SimpleNamespace()
        self.device = ""
        self.formats: list[Mode] | None = None
        self.mode_rows: list[list[str]] = []
        self.detector_rows: list[DetectorRow] = []
        self.results: list[ModeResult] = []
        self.steps: list[StepStats] = []
        self.polygons: tuple[Any, ...] = ()

    # --- Devices ---

    def _run_v4l2(self, *argv: str) -> str | None:
        """The standard output of a v4l2-ctl command, or None if it is missing, timed out or failed."""
        try:
            outcome = self.ctx.runner(["v4l2-ctl", *argv], timeout=15)
        except (CommandMissing, CommandTimeout):
            return None
        return outcome.stdout if outcome.ok else None

    def _devices(self) -> list[Device]:
        text = self._run_v4l2("--list-devices")
        if text is not None:
            devices = parse_devices(text)
            if devices:
                return devices
        found = []
        for node in self._list_nodes():
            name = (self._read_file(f"/sys/class/video4linux/{Path(node).name}/name") or "").strip()
            found.append(Device(name, node))
        return found

    def find_camera(self) -> bool:
        section, args = self.section, self.args
        devices = self._devices()
        if args.device:
            name = next((d.name for d in devices if d.path == args.device), "")
            candidates = [Device(name, args.device)]
        else:
            candidates = [d for d in devices if is_webcam_name(d.name)]
        skipped = sorted({d.name for d in devices if not is_webcam_name(d.name)})
        for candidate in candidates:
            text = self._run_v4l2("-d", candidate.path, "--list-formats-ext")
            formats = parse_formats(text) if text is not None else None
            if formats == [] and not args.device:
                continue  # a metadata node, or a device that cannot capture
            self.device, self.formats = candidate.path, formats
            section.fact("Camera device", candidate.path)
            section.fact("Camera name", candidate.name or "unknown")
            section.add("Camera", Status.PASS, f"{candidate.name or 'unnamed'} at {candidate.path}")
            if formats is None:
                section.notes.append(
                    "v4l2-ctl did not answer, so the camera's modes are not listed and a standard few are tried: "
                    "sudo apt install v4l-utils"
                )
            elif formats:
                section.tables.append(
                    Table(
                        "Camera modes",
                        ["Format", "Size", "Frame rates"],
                        [[m.fourcc, f"{m.width}x{m.height}", format_rates(m.fps)] for m in formats],
                    )
                )
            else:
                section.notes.append(f"{candidate.path} listed no capture modes; a standard few are tried.")
            return True
        if devices and not candidates:
            detail = f"only the Pi's own video devices were found ({', '.join(skipped)}), no webcam"
        elif candidates:
            detail = "no device that can capture video was found"
        else:
            detail = "no /dev/video* device was found"
        section.add("Camera", Status.FAIL, detail)
        section.notes.append(
            "Is the webcam plugged in (check `lsusb`, and `ls /dev/video*`)? Is your user in the video group "
            "(sudo adduser $USER video, then log in again)? A Pi camera module on the CSI connector needs libcamera "
            "and is not a V4L2 webcam this probe can use. The v4l2-ctl tool comes from: sudo apt install v4l-utils"
        )
        return False

    # --- Libraries ---

    def load_libraries(self) -> bool:
        try:
            self.libs = self._load()
        except ImportError as error:
            self.section.add("OpenCV", Status.FAIL, f"cannot import it ({error}): {OPENCV_HINT}")
            return False
        cv2, np = self.libs.cv2, self.libs.np
        self.section.fact("OpenCV", f"{cv2.__version__}, numpy {np.__version__}")
        if self._open_capture is None:
            self._open_capture = lambda device, mode: open_v4l2_capture(cv2, device, mode)
        return True

    def parse_masks(self) -> bool:
        polygons = []
        for text in self.args.mask:
            try:
                polygons.append(self.libs.motion.parse_polygon(text))
            except ValueError as error:
                self.section.add("Mask", Status.FAIL, f"--mask {text!r}: {error}")
                return False
        self.polygons = tuple(polygons)
        if polygons:
            self.section.add("Mask", Status.INFO, f"{len(polygons)} area{'s' if len(polygons) != 1 else ''} ignored")
        return True

    def _settings(self) -> Any:
        return self.libs.motion.MotionSettings(mask=self.polygons)

    # --- Timing the camera modes ---

    def time_mode(self, mode: CaptureMode, load: str) -> ModeResult:
        """Reads for `--mode-seconds`, then times the motion detector on the frames it kept in memory."""
        ctx, perf = self.ctx, self._perf
        result = ModeResult(mode, load)
        assert self._open_capture is not None
        try:
            capture = self._open_capture(self.device, mode)
        except Exception as error:
            result.error = f"could not open: {error}"
            return result
        kept: deque[Any] = deque(maxlen=KEPT_FRAMES)
        reading = 0.0
        try:
            if not capture.isOpened():
                result.error = f"could not open {self.device} in this mode"
                return result
            started, cpu_started = ctx.monotonic(), self._process_time()
            failures = 0
            while ctx.monotonic() - started < self.args.mode_seconds:
                before = perf()
                ok, frame = capture.read()
                took = perf() - before
                if not ok or frame is None:
                    failures += 1
                    if failures >= MAX_FAILED_READS:
                        break
                    ctx.sleep(0.05)
                    continue
                failures = 0
                result.frames += 1
                reading += took
                kept.append(frame)
            elapsed = ctx.monotonic() - started
            cpu = self._process_time() - cpu_started
        finally:
            with contextlib.suppress(Exception):
                capture.release()
        if not kept:
            result.error = "no frames came"
            return result
        last = kept[-1]
        result.frame = last
        result.size = (int(last.shape[1]), int(last.shape[0]))
        result.fps = result.frames / elapsed if elapsed > 0 else 0.0
        result.read_ms = 1000 * reading / result.frames
        result.cpu_pct = cpu_percent_of_core(cpu, elapsed)
        result.motion_ms = self._time_motion(list(kept))
        return result

    def _time_motion(self, frames: list[Any]) -> float:
        detector = self.libs.motion.MotionDetector(self._settings())
        detector.process(frames[0], 0.0)  # the first frame only seeds the background
        times = []
        for index in range(MOTION_TIMING_CALLS):
            frame = frames[index % len(frames)]
            before = self._perf()
            detector.process(frame, 0.2 * (index + 1))
            times.append(1000 * (self._perf() - before))
        return statistics.median(times)

    def time_modes(self, modes: list[CaptureMode], load: str, meter: CpuMeter) -> list[ModeResult]:
        results = []
        rows = []
        meter.start()
        try:
            for mode in modes:
                self.ctx.say(
                    f"Timing {mode.label} for {self.args.mode_seconds:g} s{'' if load == 'idle' else ' under render'}."
                )
                result = self.time_mode(mode, load)
                results.append(result)
                rows.append(self._mode_row(result))
                self._mode_check(result)
        finally:
            meter.stop()
        self.section.tables.append(
            Table(
                _label("Capture", load),
                [
                    "Mode",
                    "Got size",
                    "FPS",
                    "Read ms",
                    "Capture CPU %",
                    "Motion ms/frame",
                    f"CPU % at {self.args.fps:g} fps",
                ],
                rows,
            )
        )
        return results

    def _mode_row(self, result: ModeResult) -> list[str]:
        if result.error or result.size is None:
            return [result.mode.label, result.error or "no frames", "", "", "", "", ""]
        motion = result.motion_ms or 0.0
        return [
            result.mode.label,
            f"{result.size[0]}x{result.size[1]}",
            f"{result.fps:.1f}",
            f"{result.read_ms:.1f}",
            "n/a" if result.cpu_pct is None else f"{result.cpu_pct:.0f}",
            f"{motion:.2f}",
            f"{motion_cpu_percent(motion, self.args.fps):.1f}",
        ]

    def _mode_check(self, result: ModeResult) -> None:
        name = _label(f"Capture {result.mode.label}", result.load)
        if result.error or result.size is None:
            self.section.add(name, Status.FAIL, result.error or "no frames")
            return
        detail = f"{result.size[0]}x{result.size[1]} at {result.fps:.1f} fps"
        if result.size != (result.mode.width, result.mode.height):
            detail += f" (asked for {result.mode.width}x{result.mode.height})"
        self.section.add(name, Status.PASS, detail)

    # --- Motion, live ---

    def _watch(
        self,
        capture: Capture,
        detector: Any,
        name: str,
        seconds: float,
        *,
        lines: bool = False,
        enter_stops: bool = False,
        grace: float = 0.0,
    ) -> StepStats:
        ctx = self.ctx
        stats = StepStats(name)
        period = 1 / self.args.fps
        started = ctx.monotonic()
        end = started + seconds
        process_at = started
        say_at = started + 1
        failures = 0
        last = None
        while ctx.monotonic() < end:
            if not capture.grab():
                failures += 1
                if failures >= MAX_FAILED_READS:
                    stats.error = "the camera stopped giving frames"
                    break
                ctx.sleep(0.05)
                continue
            failures = 0
            now = ctx.monotonic()
            if now >= process_at:
                ok, frame = capture.retrieve()
                process_at = now + period
                if ok and frame is not None:
                    last = detector.process(frame, now)
                    if now - started >= grace:
                        stats.add(last, now - started)
            if lines and last is not None and now >= say_at:
                say_at = now + 1
                ctx.say(f"{now - started:5.1f} s  {format_motion_line(last)}")
            if enter_stops and ctx.prompter.poll_enter(0):
                break
        return stats

    def motion_live(self, results: list[ModeResult]) -> None:
        section, args, ctx = self.section, self.args, self.ctx
        usable = [r for r in results if not r.error and r.size is not None]
        if not usable:
            section.add("Motion", Status.SKIP, "no camera mode worked")
            return
        mode = min(usable, key=lambda r: r.mode.pixels).mode
        assert self._open_capture is not None
        try:
            capture = self._open_capture(self.device, mode)
        except Exception as error:
            section.add("Motion", Status.FAIL, f"could not open the camera: {error}")
            return
        try:
            if not capture.isOpened():
                section.add("Motion", Status.FAIL, f"could not open {self.device} in {mode.label}")
                return
            ctx.say(f"Watching for motion in {mode.label} at {args.fps:g} fps.")
            detector = self.libs.motion.MotionDetector(self._settings())
            self._guided(capture, detector)
            self._free_watch(capture, detector)
        finally:
            with contextlib.suppress(Exception):
                capture.release()
        if self.steps:
            section.tables.append(
                Table(
                    "Motion",
                    [
                        "Step",
                        "Frames",
                        "Peak motion",
                        "Moving frames",
                        "Light-guard frames",
                        "Blind frames",
                        "Mean luma",
                    ],
                    [
                        [
                            s.name,
                            str(s.frames),
                            f"{s.peak:.3f}",
                            str(s.moving_frames),
                            f"{s.light_frames} ({s.light_events} change{'s' if s.light_events != 1 else ''})",
                            str(s.blind_frames),
                            f"{s.mean_luma:.0f}",
                        ]
                        for s in self.steps
                    ],
                )
            )

    def _guided(self, capture: Capture, detector: Any) -> None:
        section, args, ctx = self.section, self.args, self.ctx
        settings = detector.settings
        steps = [
            (
                "Empty view",
                "Leave the camera's view and stay out of it. Press Enter, then step out of view.",
                judge_empty,
            ),
            ("Walk past", "Press Enter, then walk across the camera's view.", judge_walk),
            (
                "Light",
                "Press Enter, then switch the room light off and on, or open and close a curtain.",
                judge_light,
            ),
            (
                "Cover",
                "Press Enter, then cover the camera's lens with your hand and keep it there.",
                lambda s: judge_cover(s, settings.dark_luma, settings.dark_seconds),
            ),
        ]
        if not ctx.prompter.interactive:
            for name, _, _ in steps:
                section.add(name, Status.SKIP, NEEDS_PERSON)
            return
        for name, request, judge in steps:
            ctx.prompter.pause(request)
            ctx.say(f"Go: {args.step_seconds:g} s")
            grace = EMPTY_GRACE_SECONDS if name == "Empty view" and args.step_seconds > 2 * EMPTY_GRACE_SECONDS else 0.0
            stats = self._watch(capture, detector, name, args.step_seconds, grace=grace)
            self.steps.append(stats)
            if stats.error or not stats.frames:
                section.add(name, Status.FAIL, stats.error or "no frames were processed")
                continue
            ok, detail = judge(stats)
            section.add(name, Status.PASS if ok else Status.FAIL, detail)

    def _free_watch(self, capture: Capture, detector: Any) -> None:
        seconds = self.args.motion_seconds
        if seconds <= 0:
            return
        interactive = self.ctx.prompter.interactive
        self.ctx.say(f"Watching for {seconds:g} s." + (" Press Enter to stop." if interactive else ""))
        stats = self._watch(capture, detector, "Free watch", seconds, lines=True, enter_stops=interactive)
        self.steps.append(stats)
        if stats.error:
            self.section.add("Motion watch", Status.FAIL, stats.error)
            return
        self.section.add(
            "Motion watch",
            Status.INFO,
            f"{stats.frames} frames, {stats.moving_frames} counted as motion, the light guard fired "
            f"{stats.light_events} time{'s' if stats.light_events != 1 else ''}, {stats.blind_frames} blind",
        )

    # --- The person detector ---

    def detect(self, frame: Any, load: str) -> None:
        args, section, ctx = self.args, self.section, self.ctx
        if not args.model:
            return
        if frame is None:
            if load == "idle":
                section.add("Person detector", Status.SKIP, "no camera frame to run it on")
            return
        detector_lib = self.libs.detector
        open_detector = self._open_detector or detector_lib.open_detector
        model_info = self._model_info or detector_lib.model_info
        available = (self._runtimes or detector_lib.available_runtimes)()
        runtimes = args.runtimes or available
        if load == "idle" and "onnxruntime" not in (args.runtimes or available):
            section.notes.append(detector_lib.ONNXRUNTIME_HINT)
        under = "" if load == "idle" else " under render"
        for path in args.model:
            name = Path(path).name
            try:
                info = model_info(path)
            except Exception as error:
                self.detector_rows.append(DetectorRow(load, name, "-", 0, error=f"cannot read the model: {error}"))
                continue
            if info.fixed_size:
                sizes = [info.fixed_size]
                if load == "idle" and any(s != info.fixed_size for s in args.sizes):
                    section.notes.append(
                        f"{name} has a fixed input size of {info.fixed_size}; the other sizes need their own export."
                    )
            else:
                sizes = list(args.sizes)
            for runtime in runtimes:
                for size in sizes:
                    ctx.say(f"Timing {name} on {runtime} at {size} ({args.runs} runs){under}.")
                    self.detector_rows.append(
                        self._time_detector(open_detector, frame, load, path, name, runtime, size)
                    )
        rows = [row for row in self.detector_rows if row.load == load]
        for row in rows:
            if row.error and "not installed" in row.error and load == "idle":
                section.notes.append(f"{row.runtime}: {row.error}")
        section.tables.append(
            Table(
                _label("Person detector", load),
                ["Model", "Runtime", "Size", "Median ms", "p90 ms", "Letterbox ms", "Best person score"],
                [self._detector_cells(row) for row in rows],
            )
        )

    def _time_detector(
        self, open_detector: Callable[..., Any], frame: Any, load: str, path: str, name: str, runtime: str, size: int
    ) -> DetectorRow:
        row = DetectorRow(load, name, runtime, size)
        lib = self.libs.detector
        try:
            session = open_detector(runtime, path, size, self.args.threads)
        except lib.RuntimeMissing as error:
            row.error = f"not installed: {error}"
            return row
        except Exception as error:
            row.error = f"could not open: {error}"
            return row
        perf = self._perf
        totals: list[float] = []
        boxes: list[float] = []
        output = None
        try:
            for index in range(WARMUP_RUNS + self.args.runs):
                before = perf()
                blob, _, _ = lib.letterbox(frame, size)
                between = perf()
                output = session.run(blob)
                after = perf()
                if index >= WARMUP_RUNS:
                    totals.append(1000 * (after - before))
                    boxes.append(1000 * (between - before))
        except Exception as error:
            row.error = f"failed: {error}"
            return row
        row.median_ms = statistics.median(totals)
        row.p90_ms = percentile(totals, 90)
        row.letterbox_ms = statistics.median(boxes)
        try:
            row.score = lib.best_person_yolov8(output)[1]
        except Exception:
            row.score = None  # the output is not in the YOLOv8 layout
        return row

    @staticmethod
    def _detector_cells(row: DetectorRow) -> list[str]:
        if row.error or row.median_ms is None:
            return [row.model, row.runtime, str(row.size or ""), row.error or "no result", "", "", ""]
        score = "n/a" if row.score is None else f"{row.score:.2f}"
        return [
            row.model,
            row.runtime,
            str(row.size),
            format_ms(row.median_ms),
            format_ms(row.p90_ms or 0.0),
            f"{row.letterbox_ms or 0:.1f}",
            score,
        ]

    # --- One pass of the timings ---

    def measure(self, modes: list[CaptureMode], load: str, meter: CpuMeter) -> list[ModeResult]:
        results = self.time_modes(modes, load, meter)
        self.results += results
        return results

    def detector_pass(self, results: list[ModeResult], load: str, meter: CpuMeter) -> None:
        frame = pick_frame({r.mode.label: r.frame for r in results if r.frame is not None})
        meter.start()
        try:
            self.detect(frame, load)
        finally:
            meter.stop()

    # --- Under render load ---

    def render_seconds(self, modes: int) -> int:
        """How long the render child should draw the photo frame: the loaded pass, with plenty of margin."""
        args = self.args
        runtimes = len(args.runtimes) if args.runtimes else len(RUNTIMES)
        detector_runs = len(args.model) * runtimes * len(args.sizes) * (args.runs + WARMUP_RUNS)
        return math.ceil(300 + modes * args.mode_seconds * 2 + detector_runs * 3)

    def with_render(self, modes: list[CaptureMode], meter: CpuMeter) -> None:
        section, ctx, args = self.section, self.ctx, self.args
        try:
            extra = shlex.split(args.render_args)
        except ValueError as error:
            section.add("Render load", Status.FAIL, f"cannot read --render-args: {error}")
            return
        argv = [
            sys.executable,
            str(HW_PROBE_SCRIPT),
            "render",
            "--no-report",
            "--no-prompt",
            "--seconds",
            str(self.render_seconds(len(modes))),
            *extra,
        ]
        log_fd, log_path = tempfile.mkstemp(prefix="hw-probe-render-", suffix=".log")
        os.close(log_fd)
        child: RenderChild | None = None
        try:
            ctx.say("Starting the render probe to put the display's load on the Pi.")
            child = self._start_render(argv, log_path)
            ok, detail = self._wait_for_render(child, log_path)
            if not ok:
                section.add("Render load", Status.FAIL, detail)
                return
            section.add("Render load", Status.PASS, "the photo frame was drawing while the timings below were taken")
            results = self.measure(modes, "render", meter)
            self.detector_pass(results, "render", meter)
            if child.poll() is not None:
                section.notes.append(
                    "The render probe finished before the loaded timings did, so the last of them ran with less "
                    "load: give --render-args a longer --seconds."
                )
        finally:
            if child is not None and not stop_render_child(child):
                section.notes.append("The render probe did not stop when interrupted and was killed.")
            with contextlib.suppress(OSError):
                os.unlink(log_path)

    def _wait_for_render(self, child: RenderChild, log_path: str) -> tuple[bool, str]:
        ctx, warmup = self.ctx, self.args.render_warmup
        deadline = ctx.monotonic() + warmup
        while True:
            text = self._read_file(log_path) or ""
            if RENDER_READY_MARKER in text:
                return True, ""
            code = child.poll()
            if code is not None:
                return False, f"the render probe exited with status {code} before it started measuring: {_tail(text)}"
            if ctx.monotonic() >= deadline:
                return False, f"the render probe had not started measuring after {warmup:g} s: {_tail(text)}"
            ctx.sleep(RENDER_POLL_SECONDS)

    # --- Snapshot and notes ---

    def snapshot(self) -> None:
        path = self.args.snapshot
        if path is None:
            return
        idle = [r for r in self.results if r.load == "idle" and r.frame is not None]
        if not idle:
            self.section.add("Snapshot", Status.FAIL, "no camera frame to write")
            return
        frame = max(idle, key=lambda r: r.mode.pixels).frame
        try:
            image = self.libs.motion.draw_mask(frame, self.polygons)
            written = bool(self.libs.cv2.imwrite(os.fspath(path), image))
        except Exception as error:
            self.section.add("Snapshot", Status.FAIL, f"could not write {path}: {error}")
            return
        if written:
            self.section.add("Snapshot", Status.PASS, f"{path}: {image.shape[1]}x{image.shape[0]}, grid every 10 %")
        else:
            self.section.add("Snapshot", Status.FAIL, f"could not write {path} (does the folder exist?)")

    def verdicts(self, cpu: dict[str, CpuMeter]) -> None:
        section, args = self.section, self.args
        for load in ("idle", "render"):
            usable = [r for r in self.results if r.load == load and not r.error and r.motion_ms is not None]
            if usable:
                cheapest = min(usable, key=lambda r: r.mode.pixels)
                pct = motion_cpu_percent(cheapest.motion_ms or 0.0, args.fps)
                verdict = "within" if pct <= MOTION_CPU_BUDGET_PCT else "over"
                section.notes.append(
                    f"{'Idle' if load == 'idle' else 'Under render'}: motion at {args.fps:g} fps on "
                    f"{cheapest.mode.label} costs about {pct:.1f} % of one core, {verdict} the plan's "
                    f"{MOTION_CPU_BUDGET_PCT:g} % (capture itself {cheapest.cpu_pct or 0:.0f} %)."
                )
            done = [row for row in self.detector_rows if row.load == load and row.median_ms]
            if done:
                fastest = min(done, key=lambda row: row.median_ms or math.inf)
                per_minute = runs_per_minute(fastest.median_ms or 0.0)
                section.notes.append(
                    f"{'Idle' if load == 'idle' else 'Under render'}: the fastest person detector run was "
                    f"{fastest.model} on {fastest.runtime} at {fastest.size}, "
                    f"{format_ms(fastest.median_ms or 0.0)} ms: about "
                    f"{per_minute:.0f} runs a minute fit in {DETECTOR_CPU_BUDGET_PCT:g} % of a core (the plan's "
                    f"gate allows at most {DETECTOR_MAX_PER_MINUTE} a minute)."
                )
        if not args.model:
            section.add("Person detector", Status.SKIP, "no --model given")
            section.notes.append(
                "No person detector model was given, so none was timed. The repo ships none: export YOLOv8n or "
                "YOLO11n to ONNX at 320 (Ultralytics, AGPL-3.0: whether that suits you is your call), or use "
                "YOLOX-Nano (Apache-2.0), and pass the file with --model. The probe never downloads a model."
            )
        for load, label in (("idle", "CPU busy (idle)"), ("render", "CPU busy (under render)")):
            percent = cpu[load].percent
            if percent is not None:
                section.fact(label, f"{percent:.0f} %")
        section.notes.append(
            "For the agent's config (P.7), once it reads these: " + yaml_motion_block(args.fps, args.mask)
        )


def run(
    args: argparse.Namespace,
    ctx: Context,
    *,
    open_capture: Callable[[str, CaptureMode], Capture] | None = None,
    process_time: Callable[[], float] = time.process_time,
    perf_counter: Callable[[], float] = time.perf_counter,
    start_render: Callable[[list[str], str], RenderChild] = start_render_child,
    read_file: Callable[[str], str | None] = system.read_text,
    list_nodes: Callable[[], list[str]] = _video_nodes,
    load: Callable[[], SimpleNamespace] = load_libs,
    open_detector: Callable[..., Any] | None = None,
    model_info: Callable[[str], Any] | None = None,
    runtimes: Callable[[], list[str]] | None = None,
) -> Section:
    section = Section("Camera probe")
    probe = CameraProbe(
        args,
        ctx,
        section,
        open_capture=open_capture,
        process_time=process_time,
        perf_counter=perf_counter,
        start_render=start_render,
        read_file=read_file,
        list_nodes=list_nodes,
        load=load,
        open_detector=open_detector,
        model_info=model_info,
        runtimes=runtimes,
    )
    if not probe.find_camera() or not probe.load_libraries() or not probe.parse_masks():
        return section

    modes = args.modes or select_modes(probe.formats or []) or fallback_modes()
    cpu = {"idle": CpuMeter(read_file), "render": CpuMeter(read_file)}
    results = probe.measure(modes, "idle", cpu["idle"])
    probe.motion_live(results)
    probe.detector_pass(results, "idle", cpu["idle"])
    if args.with_render:
        probe.with_render(modes, cpu["render"])
    probe.snapshot()
    probe.verdicts(cpu)
    return section
