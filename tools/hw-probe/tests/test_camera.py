import argparse
import io
import signal
import sys
from collections import deque
from importlib.util import find_spec
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from hw_probe import camera
from hw_probe.camera import (
    CaptureMode,
    CpuMeter,
    CpuTimes,
    Device,
    Mode,
    StepStats,
    cpu_busy,
    parse_devices,
    parse_formats,
    parse_mode,
    parse_proc_stat,
    select_modes,
)
from hw_probe.report import Status
from hw_probe.runner import CommandMissing

from .fakes import FakeClock, ScriptedPrompter, result

needs_cv = pytest.mark.skipif(
    find_spec("cv2") is None or find_spec("numpy") is None, reason="needs numpy and opencv-python-headless"
)

DEVICES = """\
bcm2835-codec-decode (platform:bcm2835-codec):
\t/dev/video10
\t/dev/video11
\t/dev/video12
\t/dev/video18
\t/dev/video31

rpivid (platform:rpivid):
\t/dev/video19
\t/dev/media0

HD Pro Webcam C920 (usb-0000:01:00.0-1.2):
\t/dev/video0
\t/dev/video1
\t/dev/media3
"""

FORMATS = """\
ioctl: VIDIOC_ENUM_FMT
\tType: Video Capture

\t[0]: 'YUYV' (YUYV 4:2:2)
\t\tSize: Discrete 640x480
\t\t\tInterval: Discrete 0.033s (30.000 fps)
\t\t\tInterval: Discrete 0.050s (20.000 fps)
\t\t\tInterval: Discrete 0.100s (10.000 fps)
\t\tSize: Discrete 320x240
\t\t\tInterval: Discrete 0.033s (30.000 fps)
\t\tSize: Discrete 160x120
\t\t\tInterval: Discrete 0.033s (30.000 fps)
\t[1]: 'MJPG' (Motion-JPEG, compressed)
\t\tSize: Discrete 1280x720
\t\t\tInterval: Discrete 0.033s (30.000 fps)
\t\t\tInterval: Discrete 0.067s (15.000 fps)
\t\tSize: Discrete 640x480
\t\t\tInterval: Discrete 0.033s (30.000 fps)
"""

METADATA = """\
ioctl: VIDIOC_ENUM_FMT
\tType: Video Capture

\tType: Metadata Capture

\t[0]: 'UVCH' (UVC Payload Header Metadata)
\t\tSize: Discrete 640x480
\t\t\tInterval: Discrete 0.033s (30.000 fps)
"""


# --- Parsers ---


def test_parse_formats_lists_each_size_with_its_rates():
    modes = parse_formats(FORMATS)
    assert modes[0] == Mode("YUYV", 640, 480, (30.0, 20.0, 10.0))
    assert Mode("YUYV", 320, 240, (30.0,)) in modes
    assert Mode("MJPG", 1280, 720, (30.0, 15.0)) in modes
    assert len(modes) == 5


def test_parse_formats_ignores_metadata_nodes_and_stepwise_sizes():
    assert parse_formats(METADATA) == []
    text = FORMATS + "\t[2]: 'H264' (H.264)\n\t\tSize: Stepwise 160x120 - 1920x1080 with step 16/16\n"
    assert all(m.fourcc != "H264" for m in parse_formats(text))
    assert parse_formats("") == []


def test_parse_devices_keeps_names_and_video_nodes_only():
    devices = parse_devices(DEVICES)
    assert Device("bcm2835-codec-decode", "/dev/video10") in devices
    assert Device("HD Pro Webcam C920", "/dev/video0") in devices
    assert Device("HD Pro Webcam C920", "/dev/video1") in devices
    assert all(d.path.startswith("/dev/video") for d in devices)
    webcams = [d for d in devices if camera.is_webcam_name(d.name)]
    assert [d.path for d in webcams] == ["/dev/video0", "/dev/video1"]


def test_select_modes_takes_the_cheap_ones_at_up_to_30_fps():
    chosen = select_modes(parse_formats(FORMATS))
    assert [(m.fourcc, m.width, m.height, m.fps) for m in chosen] == [
        ("YUYV", 320, 240, 30.0),
        ("YUYV", 640, 480, 30.0),
        ("MJPG", 640, 480, 30.0),
        ("MJPG", 1280, 720, 30.0),
    ]


def test_select_modes_deduplicates_and_skips_what_is_missing():
    only_vga = [Mode("YUYV", 640, 480, (60.0, 25.0, 15.0))]
    assert select_modes(only_vga) == [CaptureMode("YUYV", 640, 480, 25.0)]
    assert select_modes([Mode("YUYV", 160, 120, (30.0,))]) == []
    assert select_modes([Mode("MJPG", 640, 480, (60.0,))]) == [CaptureMode("MJPG", 640, 480, 60.0)]


def test_parse_mode_and_labels():
    assert parse_mode("640x480@30:yuyv") == CaptureMode("YUYV", 640, 480, 30.0)
    assert parse_mode("320x240") == CaptureMode("", 320, 240, 0.0)
    assert parse_mode("1280x720@15:MJPG").label == "MJPG 1280x720@15"
    assert parse_mode("320x240").label == "320x240"
    for bad in ("640", "640x480@", "640x480:YU", "0x480", "axb"):
        with pytest.raises(ValueError):
            parse_mode(bad)


def test_fallback_modes_parse():
    assert next(m.label for m in camera.fallback_modes()) == "YUYV 320x240@30"


# --- Numbers ---


def test_percentile_uses_nearest_rank():
    values = [float(n) for n in range(1, 21)]
    assert camera.percentile(values, 90) == 18.0
    assert camera.percentile(values, 50) == 10.0
    assert camera.percentile([5.0], 90) == 5.0
    assert camera.percentile([], 90) == 0.0


def test_cpu_arithmetic():
    assert camera.cpu_percent_of_core(0.5, 5.0) == pytest.approx(10.0)
    assert camera.cpu_percent_of_core(1.0, 0.0) is None
    assert camera.motion_cpu_percent(2.0, 5) == pytest.approx(1.0)
    assert camera.runs_per_minute(200.0) == pytest.approx(30.0)
    assert camera.runs_per_minute(200.0, 20) == pytest.approx(60.0)
    assert camera.runs_per_minute(0.0) == float("inf")


def test_proc_stat_parsing_and_busy_share():
    first = parse_proc_stat("cpu  100 0 100 700 100 0 0 0 0 0\ncpu0 1 2 3 4 5 6 7 8 9 10\nintr 5\n")
    assert first == CpuTimes(busy=200, total=1000)
    second = parse_proc_stat("cpu  300 0 200 1100 100 0 0 0 0 0\n")
    assert cpu_busy(first, second) == pytest.approx(100 * 300 / 700)
    assert cpu_busy(first, first) is None
    assert cpu_busy(None, second) is None
    assert parse_proc_stat("") is None
    assert parse_proc_stat("cpu a b c d\n") is None
    assert parse_proc_stat("cpu 1 2\n") is None


def test_cpu_meter_adds_up_the_segments():
    texts = deque(
        [
            "cpu 0 0 0 0 0 0 0 0\n",
            "cpu 10 0 0 90 0 0 0 0\n",  # 10 busy of 100
            "cpu 10 0 0 500 0 0 0 0\n",  # not measured
            "cpu 50 0 0 560 0 0 0 0\n",  # 40 busy of 100... from (10, 500): 40 of 100
        ]
    )
    meter = CpuMeter(lambda path: texts.popleft())
    assert meter.percent is None
    meter.start()
    meter.stop()
    meter.start()
    meter.stop()
    assert meter.percent == pytest.approx(25.0)


def test_yaml_block_keeps_the_masks_as_entered():
    assert camera.yaml_motion_block(5, []) == "motion: {fps: 5}"
    assert camera.yaml_motion_block(2.5, ["0.7,0 1,0 1,0.45 0.7,0.45"]) == (
        "motion: {fps: 2.5, mask: [[[0.7, 0], [1, 0], [1, 0.45], [0.7, 0.45]]]}"
    )


def test_motion_line_and_step_stats():
    def seen(motion=0.0, moving=False, light=False, blind=False, luma=100.0):
        return SimpleNamespace(motion=motion, moving=moving, light_guard=light, blind=blind, luma=luma)

    assert camera.format_motion_line(seen(0.0234, True, luma=112)) == "motion 0.023  moving  luma 112"
    assert camera.format_motion_line(seen(0.6, light=True)) == "motion 0.600  light guard  luma 100"
    assert camera.format_motion_line(seen(blind=True, luma=3)).endswith("luma 3  blind")
    stats = StepStats("x")
    for second, result_ in enumerate(
        [seen(), seen(0.1, True), seen(0.7, light=True), seen(0.7, light=True), seen(), seen(blind=True)]
    ):
        stats.add(result_, float(second))
    assert (stats.frames, stats.moving_frames, stats.light_frames, stats.light_events, stats.blind_frames) == (
        6,
        1,
        2,
        1,
        1,
    )
    assert (stats.first_moving, stats.first_blind, stats.peak) == (1.0, 5.0, 0.7)
    assert stats.mean_luma == pytest.approx(100.0)


def test_step_judgements():
    quiet, busy = StepStats("a", frames=10), StepStats("a", frames=10, moving_frames=3, peak=0.04, first_moving=1.5)
    assert camera.judge_empty(quiet)[0] is True
    ok, detail = camera.judge_empty(busy)
    assert not ok and "--mask" in detail
    assert camera.judge_walk(busy)[0] is True
    assert camera.judge_walk(quiet)[0] is False
    flashed = StepStats("l", frames=10, light_frames=3, light_events=2)
    assert camera.judge_light(flashed) == (True, "the light guard fired 2 times")
    assert camera.judge_light(quiet)[0] is False
    dark = StepStats("c", frames=10, blind_frames=4, first_blind=3.2, luma_total=50)
    assert camera.judge_cover(dark, 25, 3)[0] is True
    ok, detail = camera.judge_cover(quiet, 25, 3)
    assert not ok and "below 25" in detail


def test_pick_frame_prefers_the_width_nearest_640():
    def frame(width: int) -> Any:
        return SimpleNamespace(shape=(480, width, 3))

    frames = {"a": frame(320), "b": frame(800), "c": frame(1280)}
    assert camera.pick_frame(frames) is frames["b"]
    assert camera.pick_frame({"a": frame(480), "b": frame(800)}) is not None
    assert camera.pick_frame({}) is None


# --- Arguments ---


def make_args(*argv: str) -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    camera.add_arguments(parser)
    return parser.parse_args(list(argv))


def test_defaults_match_the_plan():
    args = make_args()
    assert (args.mode_seconds, args.motion_seconds, args.step_seconds, args.fps) == (5, 60, 10, 5)
    assert (args.runs, args.threads, args.sizes, args.render_warmup) == (20, 2, (256, 320), 90)
    assert args.modes is None and args.runtimes is None and args.snapshot is None and not args.with_render


def test_arguments_are_parsed():
    args = make_args(
        "--modes", "640x480@30:YUYV,1280x720@30:MJPG", "--sizes", "320", "--runtimes", "opencv",
        "--mask", "0,0 1,0 1,1", "--mask", "0,0 1,0 0,1",
        "--model", "a.onnx", "--model", "b.onnx", "--snapshot", "s.jpg",
    )  # fmt: skip
    assert [m.label for m in args.modes] == ["YUYV 640x480@30", "MJPG 1280x720@30"]
    assert args.sizes == (320,) and args.runtimes == ["opencv"] and len(args.mask) == 2 and len(args.model) == 2
    assert args.snapshot == Path("s.jpg")


@pytest.mark.parametrize(
    "argv",
    [
        ["--modes", "bogus"],
        ["--sizes", "x"],
        ["--sizes", "8"],
        ["--runtimes", "tensorrt"],
        ["--fps", "0"],
        ["--runs", "0"],
        ["--mode-seconds", "-1"],
        ["--motion-seconds", "-1"],
    ],
)
def test_bad_arguments_are_refused(argv: list[str], capsys: pytest.CaptureFixture[str]):
    with pytest.raises(SystemExit):
        make_args(*argv)
    capsys.readouterr()


def test_cv2_and_numpy_are_only_imported_when_needed(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setitem(sys.modules, "cv2", None)
    monkeypatch.setitem(sys.modules, "numpy", None)
    monkeypatch.delitem(sys.modules, "hw_probe.motion", raising=False)
    monkeypatch.delitem(sys.modules, "hw_probe.detector", raising=False)
    with pytest.raises(ImportError):
        camera.load_libs()
    make_args()  # add_arguments works too


# --- Fakes for the probe ---


class Scene:
    """What the fake camera sees, by name: `empty`, `walk` (a block crossing the view), `light` (the room light
    switching) or `cover` (a hand over the lens)."""

    def __init__(self, clock: FakeClock) -> None:
        import numpy as np

        self.clock = clock
        self.name = "empty"
        self.rng = np.random.default_rng(7)

    def frame(self, width: int, height: int) -> Any:
        import numpy as np

        t = self.clock.now
        level = 100.0
        if self.name == "light":
            level = 100.0 if int(t / 1.5) % 2 == 0 else 200.0
        elif self.name == "cover":
            level = 5.0
        image = np.full((height, width, 3), level, dtype=np.float32)
        image += self.rng.normal(0, 3.0, (height, width, 1)).astype(np.float32)
        image = np.clip(image, 0, 255).astype(np.uint8)
        if self.name == "walk":
            x = int(t * 60) % max(1, width - 60)
            image[height // 3 : height // 3 + 60, x : x + 60] = 230
        return image


class FakeCapture:
    def __init__(self, clock: FakeClock, scene: Scene, size: tuple[int, int], opened: bool = True) -> None:
        self.clock, self.scene, self.size, self.opened = clock, scene, size, opened
        self.released = False
        self.reads = 0

    def isOpened(self) -> bool:
        return self.opened

    def _tick(self) -> None:
        self.clock.now += 1 / 30

    def read(self) -> tuple[bool, Any]:
        self._tick()
        self.reads += 1
        return True, self.scene.frame(*self.size)

    def grab(self) -> bool:
        self._tick()
        return True

    def retrieve(self) -> tuple[bool, Any]:
        return True, self.scene.frame(*self.size)

    def release(self) -> None:
        self.released = True


class Cameras:
    """The `open_capture` factory: hands out fake captures and remembers them and the modes asked for."""

    def __init__(self, clock: FakeClock, scene: Scene | None = None) -> None:
        self.clock = clock
        self.scene = scene or Scene(clock)
        self.captures: list[FakeCapture] = []
        self.modes: list[CaptureMode] = []
        self.refuse: set[str] = set()
        self.before_open: Any = None

    def __call__(self, device: str, mode: CaptureMode) -> FakeCapture:
        if self.before_open is not None:
            self.before_open()
        self.modes.append(mode)
        capture = FakeCapture(self.clock, self.scene, (mode.width, mode.height), mode.label not in self.refuse)
        self.captures.append(capture)
        return capture


class Perf:
    """A clock that moves 1 ms every time it is read, so each timed pair of reads is 1 ms."""

    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        self.now += 0.001
        return self.now


class SceneKeeper(ScriptedPrompter):
    """A prompter that changes what the camera sees each time a guided step is announced."""

    def __init__(self, scene: Scene, order: list[str], **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self.scene, self.order = scene, list(order)

    def pause(self, message: str) -> None:
        super().pause(message)
        self.scene.name = self.order.pop(0)


class FakeDetector:
    runtime = "fake"
    size = 320

    def __init__(self, score: float = 0.8) -> None:
        import numpy as np

        self.output = np.zeros((1, 5, 10), dtype=np.float32)
        self.output[0, 4, 3] = score
        self.runs = 0

    def run(self, blob: Any) -> Any:
        self.runs += 1
        assert blob.shape[0] == 1 and blob.shape[2] == blob.shape[3]
        return self.output


class FakeChild:
    def __init__(self, exit_code: int | None = None, stops: bool = True) -> None:
        self.exit_code, self.stops = exit_code, stops
        self.signals: list[int] = []
        self.waits: list[float] = []

    def poll(self) -> int | None:
        return self.exit_code

    def send_signal(self, sig: int) -> None:
        self.signals.append(sig)
        if sig == signal.SIGKILL or (sig == signal.SIGINT and self.stops):
            self.exit_code = 130 if sig == signal.SIGINT else -9

    def wait(self, timeout: float) -> int | None:
        self.waits.append(timeout)
        return self.exit_code


class RenderStarter:
    """The `start_render` factory: writes what the render probe would print to the log and returns a fake child."""

    def __init__(
        self, log: str = "  fonts: loaded\n  photo: Measuring the photo frame for 600 s\n", **child: Any
    ) -> None:
        self.log, self.child = log, FakeChild(**child)
        self.argv: list[str] = []
        self.log_path = ""
        self.started = False

    def __call__(self, argv: list[str], log_path: str) -> FakeChild:
        self.argv, self.log_path = argv, log_path
        self.started = True
        Path(log_path).write_text(self.log, encoding="utf-8")
        return self.child


def fake_proc_stat(starter: RenderStarter | None = None) -> Any:
    """A `read_file` whose /proc/stat is 10 % busy per measured stretch, and 50 % once the render child has started."""
    state = {"reads": 0, "busy": 0}

    def read(path: str) -> str | None:
        if path != "/proc/stat":
            return camera.system.read_text(path)
        state["reads"] += 1
        state["busy"] += 500 if starter is not None and starter.started else 100
        total = 1000 * state["reads"]
        return f"cpu {state['busy']} 0 0 {total - state['busy']} 0 0 0 0\n"

    return read


@pytest.fixture
def webcam(runner: Any) -> None:
    runner.on(("v4l2-ctl", "--list-devices"), DEVICES)
    runner.on(("v4l2-ctl", "-d", "/dev/video0", "--list-formats-ext"), FORMATS)


class Setup:
    def __init__(self, ctx: Any, clock: FakeClock) -> None:
        self.ctx, self.clock = ctx, clock
        self.cameras = Cameras(clock)
        self.starter = RenderStarter()

    def run(self, *argv: str, **hooks: Any) -> Any:
        args = make_args("--mode-seconds", "1", "--motion-seconds", "3", "--step-seconds", "6", *argv)
        settings: dict[str, Any] = {
            "open_capture": self.cameras,
            "perf_counter": Perf(),
            "process_time": lambda: self.clock.now * 0.1,
            "start_render": self.starter,
            "read_file": fake_proc_stat(self.starter),
        }
        settings.update(hooks)
        return camera.run(args, self.ctx, **settings)


@pytest.fixture
def probe(ctx: Any, clock: FakeClock, webcam: None) -> Setup:
    return Setup(ctx, clock)


def checks(section: Any) -> dict[str, Any]:
    return {check.name: check for check in section.checks}


def table(section: Any, title: str) -> Any:
    return next(t for t in section.tables if t.title == title)


# --- The probe ---


@needs_cv
def test_full_run_with_someone_at_the_camera(probe: Setup, ctx: Any, out: io.StringIO):
    scene = probe.cameras.scene
    ctx.prompter = SceneKeeper(scene, ["empty", "walk", "light", "cover"])
    section = probe.run()

    found = checks(section)
    assert found["Camera"].status is Status.PASS and "HD Pro Webcam C920" in found["Camera"].detail
    assert section.fact_value("Camera device") == "/dev/video0"
    assert section.fact_value("OpenCV")
    for mode in ("YUYV 320x240@30", "YUYV 640x480@30", "MJPG 640x480@30", "MJPG 1280x720@30"):
        assert found[f"Capture {mode}"].status is Status.PASS, found[f"Capture {mode}"].detail
    for name in ("Empty view", "Walk past", "Light", "Cover"):
        assert found[name].status is Status.PASS, (name, found[name].detail)
    assert found["Motion watch"].status is Status.INFO
    assert section.fact_value("Camera name") == "HD Pro Webcam C920"
    assert not section.failed, [(c.name, c.detail) for c in section.checks if c.status is Status.FAIL]

    # The modes are timed in turn, each asked for as the camera lists it.
    assert [m.label for m in probe.cameras.modes[:4]] == [
        "YUYV 320x240@30",
        "YUYV 640x480@30",
        "MJPG 640x480@30",
        "MJPG 1280x720@30",
    ]
    capture = table(section, "Capture")
    assert [row[0] for row in capture.rows] == [m.label for m in probe.cameras.modes[:4]]
    first = capture.rows[0]
    assert first[1] == "320x240"
    assert 29 <= float(first[2]) <= 31  # about 30 fps
    assert first[3] == "1.0"  # one 1 ms tick per read
    assert first[4] == "10"  # the fake process clock runs at 10 % of the wall clock
    assert first[5] == "1.00" and first[6] == "0.5"  # 1 ms a frame at 5 fps is half a per cent of a core
    modes = table(section, "Camera modes")
    assert modes.rows[0] == ["YUYV", "640x480", "30, 20, 10 fps"]

    motion = {row[0]: row for row in table(section, "Motion").rows}
    assert set(motion) == {"Empty view", "Walk past", "Light", "Cover", "Free watch"}
    assert motion["Empty view"][3] == "0"
    assert int(motion["Walk past"][3]) > 0
    assert int(motion["Cover"][5]) > 0
    assert "motion 0." in out.getvalue()  # live lines were printed

    # Every capture that was opened was released, and the only things to do with the render are in the notes.
    assert probe.cameras.captures and all(c.released for c in probe.cameras.captures)
    assert any("motion: {fps: 5}" in note for note in section.notes)
    assert any("Idle: motion at 5 fps on YUYV 320x240@30" in note for note in section.notes)
    assert any("No person detector model" in note for note in section.notes)
    assert found["Person detector"].status is Status.SKIP


@needs_cv
def test_without_anyone_the_guided_steps_are_skipped(probe: Setup, ctx: Any, out: io.StringIO):
    ctx.prompter = ScriptedPrompter(interactive=False)
    section = probe.run("--modes", "320x240@30:YUYV")
    found = checks(section)
    for name in ("Empty view", "Walk past", "Light", "Cover"):
        assert found[name].status is Status.SKIP and "needs someone" in found[name].detail
    assert found["Motion watch"].status is Status.INFO
    assert [row[0] for row in table(section, "Motion").rows] == ["Free watch"]
    assert [row[0] for row in table(section, "Capture").rows] == ["YUYV 320x240@30"]


@needs_cv
def test_a_free_watch_can_be_skipped(probe: Setup, ctx: Any):
    ctx.prompter = ScriptedPrompter(interactive=False)
    section = probe.run("--modes", "320x240@30:YUYV", "--motion-seconds", "0")
    assert "Motion watch" not in checks(section)
    assert all(t.title != "Motion" for t in section.tables)


@needs_cv
def test_a_mode_that_will_not_open_fails_and_the_rest_are_timed(probe: Setup, ctx: Any):
    ctx.prompter = ScriptedPrompter(interactive=False)
    probe.cameras.refuse = {"YUYV 640x480@30"}
    section = probe.run("--modes", "640x480@30:YUYV,320x240@30:YUYV", "--motion-seconds", "0")
    found = checks(section)
    assert found["Capture YUYV 640x480@30"].status is Status.FAIL
    assert found["Capture YUYV 320x240@30"].status is Status.PASS
    assert all(c.released for c in probe.cameras.captures)
    assert section.failed


@needs_cv
def test_motion_uses_the_smallest_working_mode(probe: Setup, ctx: Any):
    ctx.prompter = ScriptedPrompter(interactive=False)
    probe.run("--modes", "640x480@30:YUYV,320x240@30:YUYV", "--motion-seconds", "1")
    assert [m.label for m in probe.cameras.modes] == ["YUYV 640x480@30", "YUYV 320x240@30", "YUYV 320x240@30"]


@needs_cv
def test_a_camera_that_gives_no_frames_is_a_failure(probe: Setup, ctx: Any):
    ctx.prompter = ScriptedPrompter(interactive=False)

    class Silent(FakeCapture):
        def read(self) -> tuple[bool, Any]:
            self._tick()
            return False, None

    opened: list[Silent] = []

    def silent(device: str, mode: CaptureMode) -> Silent:
        opened.append(Silent(probe.clock, probe.cameras.scene, (mode.width, mode.height)))
        return opened[-1]

    section = probe.run("--modes", "320x240@30:YUYV", open_capture=silent)
    found = checks(section)
    assert (
        found["Capture YUYV 320x240@30"].status is Status.FAIL
        and "no frames" in found["Capture YUYV 320x240@30"].detail
    )
    assert found["Motion"].status is Status.SKIP
    assert opened and all(c.released for c in opened)


@needs_cv
def test_capture_is_released_when_interrupted(probe: Setup, ctx: Any):
    ctx.prompter = ScriptedPrompter(interactive=False)

    class Interrupted(FakeCapture):
        def read(self) -> tuple[bool, Any]:
            raise KeyboardInterrupt

    captures: list[Interrupted] = []

    def factory(device: str, mode: CaptureMode) -> Interrupted:
        captures.append(Interrupted(probe.clock, probe.cameras.scene, (mode.width, mode.height)))
        return captures[-1]

    with pytest.raises(KeyboardInterrupt):
        probe.run("--modes", "320x240@30:YUYV", open_capture=factory)
    assert len(captures) == 1 and captures[0].released


@needs_cv
def test_the_live_watch_releases_the_camera_when_interrupted(probe: Setup, ctx: Any):
    ctx.prompter = ScriptedPrompter(interactive=False)

    class StopsLater(FakeCapture):
        def grab(self) -> bool:
            raise KeyboardInterrupt

    captures: list[FakeCapture] = []

    def factory(device: str, mode: CaptureMode) -> FakeCapture:
        cls = StopsLater if captures else FakeCapture  # the first is the mode timing
        captures.append(cls(probe.clock, probe.cameras.scene, (mode.width, mode.height)))
        return captures[-1]

    with pytest.raises(KeyboardInterrupt):
        probe.run("--modes", "320x240@30:YUYV", open_capture=factory)
    assert len(captures) == 2 and all(c.released for c in captures)


# --- Finding the camera ---


def test_no_camera_fails_with_hints(ctx: Any, runner: Any):
    runner.on(("v4l2-ctl", "--list-devices"), result("", "Cannot open device", returncode=1))
    section = camera.run(
        make_args(), ctx, list_nodes=lambda: [], load=lambda: pytest.fail("OpenCV is not needed without a camera")
    )
    assert section.checks[0].name == "Camera" and section.checks[0].status is Status.FAIL
    assert "no /dev/video* device" in section.checks[0].detail
    assert any("video group" in note and "lsusb" in note for note in section.notes)


def test_only_the_pis_codec_devices_is_not_a_webcam(ctx: Any, runner: Any):
    runner.on(("v4l2-ctl", "--list-devices"), DEVICES.split("HD Pro")[0])
    section = camera.run(make_args(), ctx, load=lambda: pytest.fail("not reached"))
    assert (
        section.failed
        and "bcm2835-codec-decode" in section.checks[0].detail
        and "no webcam" in section.checks[0].detail
    )


def test_a_metadata_node_is_passed_over(ctx: Any, runner: Any):
    runner.on(("v4l2-ctl", "--list-devices"), DEVICES)
    runner.on(("v4l2-ctl", "-d", "/dev/video0", "--list-formats-ext"), METADATA)
    runner.on(("v4l2-ctl", "-d", "/dev/video1", "--list-formats-ext"), FORMATS)
    seen: list[str] = []

    def stop() -> Any:
        seen.append("loaded")
        raise ImportError("no cv2")

    section = camera.run(make_args(), ctx, load=stop)
    assert section.fact_value("Camera device") == "/dev/video1"
    assert [t.title for t in section.tables] == ["Camera modes"]  # the listing works without OpenCV
    found = checks(section)
    assert found["OpenCV"].status is Status.FAIL
    assert "sudo apt install python3-opencv python3-numpy" in found["OpenCV"].detail
    assert seen == ["loaded"]


def test_device_option_is_used_as_given(ctx: Any, runner: Any):
    runner.on(("v4l2-ctl", "--list-devices"), DEVICES)
    runner.on(("v4l2-ctl", "-d", "/dev/video7", "--list-formats-ext"), "")
    section = camera.run(
        make_args("--device", "/dev/video7"), ctx, load=lambda: (_ for _ in ()).throw(ImportError("x"))
    )
    assert section.fact_value("Camera device") == "/dev/video7"
    assert any("listed no capture modes" in note for note in section.notes)


def test_without_v4l2_ctl_the_dev_nodes_are_listed(ctx: Any, runner: Any):
    runner.on(("v4l2-ctl", "--list-devices"), CommandMissing("v4l2-ctl"))
    runner.on(("v4l2-ctl", "-d", "/dev/video2", "--list-formats-ext"), CommandMissing("v4l2-ctl"))
    names = {
        "/sys/class/video4linux/video0/name": "bcm2835-codec-decode\n",
        "/sys/class/video4linux/video2/name": "USB Camera: USB Camera\n",
    }
    section = camera.run(
        make_args(),
        ctx,
        list_nodes=lambda: ["/dev/video0", "/dev/video2"],
        read_file=names.get,
        load=lambda: (_ for _ in ()).throw(ImportError("x")),
    )
    assert section.fact_value("Camera device") == "/dev/video2"
    assert any("v4l2-ctl did not answer" in note for note in section.notes)


# --- The person detector ---


@needs_cv
def test_detector_timing_on_a_fixed_and_a_dynamic_model(probe: Setup, ctx: Any):
    from hw_probe.detector import ModelInfo, RuntimeMissing

    ctx.prompter = ScriptedPrompter(interactive=False)
    opened: list[tuple[str, str, int, int]] = []
    detectors: list[FakeDetector] = []

    def open_detector(runtime: str, path: str, size: int, threads: int) -> FakeDetector:
        if runtime == "onnxruntime":
            raise RuntimeMissing("onnxruntime is not installed. On a Raspberry Pi: ...")
        opened.append((runtime, Path(path).name, size, threads))
        detectors.append(FakeDetector())
        return detectors[-1]

    def model_info(path: str) -> ModelInfo:
        if path.endswith("fixed.onnx"):
            return ModelInfo(path, "images", (1, 3, 320, 320), (1, 84, 2100), 320)
        return ModelInfo(path, "images", (1, 3, None, None), (1, 84, None), None)

    section = probe.run(
        "--modes", "640x480@30:YUYV", "--motion-seconds", "0", "--runs", "5", "--threads", "3",
        "--model", "/m/fixed.onnx", "--model", "/m/dynamic.onnx",
        open_detector=open_detector, model_info=model_info, runtimes=lambda: ["onnxruntime", "opencv"],
    )  # fmt: skip
    assert opened == [
        ("opencv", "fixed.onnx", 320, 3),
        ("opencv", "dynamic.onnx", 256, 3),
        ("opencv", "dynamic.onnx", 320, 3),
    ]
    assert [d.runs for d in detectors] == [8, 8, 8]  # 3 warm-up and 5 timed
    rows = table(section, "Person detector").rows
    assert [r[:3] for r in rows] == [
        ["fixed.onnx", "onnxruntime", "320"],
        ["fixed.onnx", "opencv", "320"],
        ["dynamic.onnx", "onnxruntime", "256"],
        ["dynamic.onnx", "onnxruntime", "320"],
        ["dynamic.onnx", "opencv", "256"],
        ["dynamic.onnx", "opencv", "320"],
    ]
    assert rows[0][3].startswith("not installed")
    assert rows[1][3:] == ["2.0", "2.0", "1.0", "0.80"]  # each run is two 1 ms ticks, the letterbox one of them
    assert any("fixed input size of 320" in n for n in section.notes)
    assert any("fastest person detector run" in n and "fixed.onnx on opencv" in n for n in section.notes)
    assert not any(c.name == "Person detector" for c in section.checks)


@needs_cv
def test_detector_failures_are_rows_not_crashes(probe: Setup, ctx: Any):
    from hw_probe.detector import ModelInfo

    ctx.prompter = ScriptedPrompter(interactive=False)

    def open_detector(runtime: str, path: str, size: int, threads: int) -> Any:
        if "broken" in path:
            raise RuntimeError("bad model")
        detector = FakeDetector()
        detector.output = detector.output.reshape(1, 50)  # not a YOLOv8 layout
        return detector

    def model_info(path: str) -> ModelInfo:
        if "unreadable" in path:
            raise RuntimeError("cannot parse")
        return ModelInfo(path, "images", (1, 3, 320, 320), (1, 50), 320)

    section = probe.run(
        "--modes", "640x480@30:YUYV", "--motion-seconds", "0", "--runs", "2", "--runtimes", "opencv",
        "--model", "unreadable.onnx", "--model", "broken.onnx", "--model", "odd.onnx",
        open_detector=open_detector, model_info=model_info,
    )  # fmt: skip
    rows = table(section, "Person detector").rows
    assert "cannot read the model" in rows[0][3]
    assert "could not open: bad model" in rows[1][3]
    assert rows[2][6] == "n/a"


@needs_cv
def test_a_missing_onnxruntime_gets_the_venv_note(probe: Setup, ctx: Any):
    from hw_probe.detector import ModelInfo

    ctx.prompter = ScriptedPrompter(interactive=False)
    section = probe.run(
        "--modes", "640x480@30:YUYV", "--motion-seconds", "0", "--runs", "1", "--model", "m.onnx",
        open_detector=lambda *a: FakeDetector(), runtimes=lambda: ["opencv"],
        model_info=lambda p: ModelInfo(p, "", (None,) * 4, (None,) * 3, None),
    )  # fmt: skip
    assert any("hwp-venv" in note for note in section.notes)
    assert [r[1] for r in table(section, "Person detector").rows] == ["opencv", "opencv"]


# --- Under render load ---


@needs_cv
def test_under_render_repeats_the_timings_and_stops_the_child(probe: Setup, ctx: Any):
    ctx.prompter = ScriptedPrompter(interactive=False)
    section = probe.run(
        "--modes", "320x240@30:YUYV", "--motion-seconds", "0", "--runs", "2", "--model", "m.onnx",
        "--runtimes", "opencv", "--sizes", "320", "--with-render", "--render-args", "--photos '/my photos'",
        open_detector=lambda *a: FakeDetector(), model_info=lambda p: SimpleNamespace(fixed_size=320),
    )  # fmt: skip
    argv = probe.starter.argv
    assert (
        argv[0] == sys.executable
        and argv[1].endswith("hw-probe")
        and argv[2:5] == ["render", "--no-report", "--no-prompt"]
    )
    assert argv[5] == "--seconds" and int(argv[6]) >= 300 and argv[7:] == ["--photos", "/my photos"]
    assert checks(section)["Render load"].status is Status.PASS
    assert checks(section)["Capture YUYV 320x240@30 (render)"].status is Status.PASS
    assert [t.title for t in section.tables if "render" in t.title] == ["Capture (render)", "Person detector (render)"]
    assert probe.starter.child.signals == [signal.SIGINT]
    assert section.fact_value("CPU busy (idle)") == "10 %"
    assert section.fact_value("CPU busy (under render)") == "50 %"
    assert any(n.startswith("Under render: motion at 5 fps") for n in section.notes)
    assert not Path(probe.starter.log_path).exists()  # the log is removed
    assert all(c.released for c in probe.cameras.captures)


@needs_cv
def test_render_that_exits_early_is_a_failure_with_its_log(probe: Setup, ctx: Any):
    ctx.prompter = ScriptedPrompter(interactive=False)
    probe.starter = RenderStarter(log="  fonts: loaded\nChromium exited with status 1\n", exit_code=3)
    section = probe.run("--modes", "320x240@30:YUYV", "--motion-seconds", "0", "--with-render")
    found = checks(section)["Render load"]
    assert found.status is Status.FAIL
    assert "status 3" in found.detail and "Chromium exited" in found.detail
    assert all(t.title != "Capture (render)" for t in section.tables)
    assert section.failed


@needs_cv
def test_render_that_never_starts_measuring_times_out_and_is_stopped(probe: Setup, ctx: Any, clock: FakeClock):
    ctx.prompter = ScriptedPrompter(interactive=False)
    probe.starter = RenderStarter(log="  fonts: loaded\n")
    before = clock.now
    section = probe.run("--modes", "320x240@30:YUYV", "--motion-seconds", "0", "--with-render", "--render-warmup", "7")
    found = checks(section)["Render load"]
    assert found.status is Status.FAIL and "after 7 s" in found.detail
    assert clock.now - before >= 7
    assert probe.starter.child.signals == [signal.SIGINT]


@needs_cv
def test_render_child_is_stopped_on_keyboard_interrupt(probe: Setup, ctx: Any):
    ctx.prompter = ScriptedPrompter(interactive=False)

    def interrupt() -> None:
        if probe.starter.started:
            raise KeyboardInterrupt

    probe.cameras.before_open = interrupt
    with pytest.raises(KeyboardInterrupt):
        probe.run("--modes", "320x240@30:YUYV", "--motion-seconds", "0", "--with-render")
    assert probe.starter.child.signals == [signal.SIGINT]


def test_a_render_child_that_ignores_sigint_is_killed():
    child = FakeChild(stops=False)
    assert camera.stop_render_child(child) is False
    assert child.signals == [signal.SIGINT, signal.SIGKILL]
    assert child.waits == [camera.RENDER_STOP_SECONDS, camera.RENDER_KILL_SECONDS]
    gone = FakeChild(exit_code=0)
    assert camera.stop_render_child(gone) is True and gone.signals == []


def test_bad_render_args_fail_before_anything_starts(ctx: Any):
    probe = camera.CameraProbe(
        make_args("--render-args", "'unbalanced"),
        ctx,
        camera.Section("Camera probe"),
        open_capture=None,
        process_time=lambda: 0.0,
        perf_counter=lambda: 0.0,
        start_render=lambda *a: pytest.fail("must not start"),
        read_file=lambda p: None,
        list_nodes=lambda: [],
        load=lambda: SimpleNamespace(),
        open_detector=None,
        model_info=None,
        runtimes=None,
    )
    probe.with_render([], CpuMeter(lambda p: None))
    assert probe.section.checks[0].status is Status.FAIL


def test_the_real_render_starter_logs_and_runs_in_its_own_group(tmp_path: Path):
    log = tmp_path / "child.log"
    child = camera.start_render_child([sys.executable, "-c", "print('photo: Measuring')"], str(log))
    assert child.wait(20) == 0
    assert "photo: Measuring" in log.read_text()
    assert child.poll() == 0


# --- Snapshot and privacy ---


@needs_cv
def test_snapshot_is_the_only_file_written(probe: Setup, ctx: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    import cv2

    ctx.prompter = ScriptedPrompter(interactive=False)
    elsewhere = tmp_path / "cwd"
    elsewhere.mkdir()
    monkeypatch.chdir(elsewhere)
    target = tmp_path / "view.png"
    section = probe.run(
        "--modes", "320x240@30:YUYV,640x480@30:YUYV", "--motion-seconds", "1", "--snapshot", str(target),
        "--mask", "0.7,0 1,0 1,0.45 0.7,0.45",
    )  # fmt: skip
    assert checks(section)["Snapshot"].status is Status.PASS
    image = cv2.imread(str(target))
    assert image.shape[:2] == (480, 640)  # the largest mode timed
    assert sorted(p.name for p in tmp_path.iterdir()) == ["cwd", "view.png"]
    assert list(elsewhere.iterdir()) == []
    assert section.notes and any("mask: [[[0.7, 0], [1, 0], [1, 0.45], [0.7, 0.45]]]" in n for n in section.notes)
    assert checks(section)["Mask"].status is Status.INFO


@needs_cv
def test_no_snapshot_means_nothing_is_written(probe: Setup, ctx: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    ctx.prompter = ScriptedPrompter(interactive=False)
    monkeypatch.chdir(tmp_path)
    section = probe.run("--modes", "320x240@30:YUYV", "--motion-seconds", "1")
    assert list(tmp_path.iterdir()) == []
    assert "Snapshot" not in checks(section)


@needs_cv
def test_snapshot_into_a_missing_folder_fails(probe: Setup, ctx: Any, tmp_path: Path):
    ctx.prompter = ScriptedPrompter(interactive=False)
    section = probe.run(
        "--modes", "320x240@30:YUYV", "--motion-seconds", "0", "--snapshot", str(tmp_path / "nope" / "a.png")
    )
    found = checks(section)["Snapshot"]
    assert found.status is Status.FAIL and "could not write" in found.detail


@needs_cv
def test_a_bad_mask_stops_before_the_camera_is_opened(probe: Setup, ctx: Any):
    ctx.prompter = ScriptedPrompter(interactive=False)
    section = probe.run("--mask", "0.7,0 1,0")
    assert checks(section)["Mask"].status is Status.FAIL and "three points" in checks(section)["Mask"].detail
    assert probe.cameras.captures == []


@needs_cv
def test_the_mask_reaches_the_motion_detector(probe: Setup, ctx: Any):
    ctx.prompter = ScriptedPrompter(interactive=False)
    probe.cameras.scene.name = "walk"
    # Ignoring the whole frame but a sliver means the walking block cannot count as motion.
    section = probe.run(
        "--modes", "320x240@30:YUYV", "--motion-seconds", "4", "--mask", "0,0 1,0 1,0.98 0,0.98",
    )  # fmt: skip
    motion = {row[0]: row for row in table(section, "Motion").rows}
    assert motion["Free watch"][3] == "0"


def test_format_ms_keeps_a_decimal_for_fast_runs():
    assert camera.format_ms(0.42) == "0.4"
    assert camera.format_ms(9.94) == "9.9"
    assert camera.format_ms(123.4) == "123"
