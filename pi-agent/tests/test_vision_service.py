"""The vision service against a fake camera, a real socket pair and a clock the test moves: it opens no camera until the
agent sends settings and says the camera is enabled, closes it the moment it is switched off, reports on a change and
once a second, slows down when nothing moves, reports a camera that fails and recovers, and lets go of the camera when
the agent goes. No real time passes and no frame is ever sent."""

import itertools
import json
import logging
import socket
import sys
from dataclasses import replace
from typing import Any

import pytest

np = pytest.importorskip("numpy")
cv2 = pytest.importorskip("cv2")

from wallcal_agent.vision import service as service_module  # noqa: E402
from wallcal_agent.vision.capture import CameraError  # noqa: E402
from wallcal_agent.vision.motion import MotionResult  # noqa: E402
from wallcal_agent.vision.protocol import (  # noqa: E402
    CameraMotion,
    CameraSettings,
    VisionReport,
    decode_report,
    encode_enabled,
    encode_settings,
)
from wallcal_agent.vision.service import (  # noqa: E402
    CONNECT_RETRY_S,
    IDLE_AFTER_S,
    MAX_FAILED_FRAMES,
    NO_FRAMES_S,
    OPEN_RETRY_S,
    SETTINGS_TIMEOUT_S,
    VisionService,
    main,
)

FRAME_S = 1 / 30  # the camera gives a frame this often
SETTINGS = CameraSettings(motion=CameraMotion(fps=5.0, idle_fps=2.0))


class FakeCamera:
    """What `capture.Camera` offers. `ok` says whether it gives frames; the frames are a recognisable flat grey."""

    def __init__(self, device: str) -> None:
        self.device = device
        self.ok = True
        self.closed = False
        self.reads = 0

    def describe(self) -> str:
        return "YUYV 320x240"

    def grab(self) -> bool:
        return self.ok

    def read_luma(self) -> Any:
        self.reads += 1
        return np.full((240, 320), 173, dtype=np.uint8) if self.ok else None

    def close(self) -> None:
        self.closed = True


class FakeDetector:
    """Gives whatever result the test has set, and notes when it was asked."""

    def __init__(self, settings: CameraSettings) -> None:
        self.settings = settings
        self.motion = 0.0
        self.moving = False
        self.blind = False
        self.calls: list[float] = []

    def process(self, gray: Any, at: float) -> MotionResult:
        assert gray.shape == (240, 320)
        self.calls.append(at)
        return MotionResult(at, self.motion, self.moving, False, self.blind, 90.0, 12)


class Harness:
    def __init__(self) -> None:
        self.now = 1000.0
        self.agent: socket.socket | None = None
        self.agent_up = True
        self.connects = 0
        self.cameras: list[FakeCamera] = []
        self.detectors: list[FakeDetector] = []
        self.open_errors: list[str] = []  # raised in turn by the next opens
        self.received = bytearray()
        self.service = VisionService(
            "/run/test/vision.sock",
            connect=self._connect,
            open_camera=self._open,
            detector_factory=self._detector,
            clock=lambda: self.now,
            sleep=lambda seconds: None,
        )

    def _connect(self, path: str) -> socket.socket:
        assert path == "/run/test/vision.sock"
        self.connects += 1
        if not self.agent_up:
            raise FileNotFoundError(2, "No such file or directory")
        ours, theirs = socket.socketpair()
        ours.setblocking(False)
        self.agent = ours
        return theirs

    def _open(self, device: str) -> FakeCamera:
        if self.open_errors:
            raise CameraError(self.open_errors.pop(0))
        camera = FakeCamera(device)
        self.cameras.append(camera)
        return camera

    def _detector(self, settings: CameraSettings) -> FakeDetector:
        detector = FakeDetector(settings)
        self.detectors.append(detector)
        return detector

    @property
    def camera(self) -> FakeCamera:
        return self.cameras[-1]

    @property
    def detector(self) -> FakeDetector:
        return self.detectors[-1]

    def tick(self, seconds: float = 0.0) -> None:
        self.now += seconds
        self.service.step(self.now)

    def run(self, seconds: float, dt: float = FRAME_S) -> None:
        end = self.now + seconds
        while self.now < end:
            self.tick(dt)

    def send(self, data: bytes) -> None:
        assert self.agent is not None
        self.agent.sendall(data)

    def start(self, settings: CameraSettings = SETTINGS, *, enabled: bool = True) -> None:
        """Connects, hands over settings and the enabled message, and steps until the camera is open (if enabled)."""
        self.tick()
        self.send(encode_settings(settings))
        self.send(encode_enabled(enabled))
        self.tick()
        self.tick()

    def lines(self) -> list[bytes]:
        assert self.agent is not None
        try:
            data = self.agent.recv(65536)
        except BlockingIOError:
            data = b""
        self.received += data
        complete, _, rest = bytes(self.received).rpartition(b"\n")
        self.received = bytearray(rest)
        return [line for line in complete.split(b"\n") if line]

    def reports(self) -> list[VisionReport]:
        return [decode_report(line) for line in self.lines()]

    def hung_up(self) -> bool:
        assert self.agent is not None
        while True:  # whatever reports are still waiting come before the end of the stream
            try:
                if self.agent.recv(65536) == b"":
                    return True
            except BlockingIOError:
                return False
            except ConnectionResetError:  # closed with something unread
                return True


@pytest.fixture
def h():
    harness = Harness()
    yield harness
    harness.service.close()
    if harness.agent is not None:
        harness.agent.close()


# --- Connecting ---


def test_no_camera_is_opened_until_the_settings_arrive(h: Harness):
    h.tick()
    assert h.connects == 1
    h.run(2.0)
    assert h.cameras == []
    assert h.reports() == []
    h.send(encode_settings(replace(SETTINGS, device="/dev/video2")))
    h.send(encode_enabled(True))
    h.run(0.1)
    assert [camera.device for camera in h.cameras] == ["/dev/video2"]
    assert h.detector.settings.device == "/dev/video2"


def test_the_agent_missing_is_retried_every_two_seconds_and_logged_once(h: Harness, caplog: pytest.LogCaptureFixture):
    h.agent_up = False
    with caplog.at_level(logging.INFO, logger="wallcal_agent.vision.service"):
        h.run(10.0, dt=0.1)
    # At 0, then every 2 seconds, not on every poll.
    assert 5 <= h.connects <= 6
    waiting = [r for r in caplog.records if "Waiting for the agent" in r.message]
    assert len(waiting) == 1
    assert h.cameras == []
    h.agent_up = True
    h.run(CONNECT_RETRY_S + 0.2, dt=0.1)
    assert h.agent is not None


def test_a_refusal_to_connect_for_lack_of_permission_is_a_warning(h: Harness, caplog: pytest.LogCaptureFixture):
    def refuse(path: str) -> socket.socket:
        raise PermissionError(13, "Permission denied")

    service = VisionService(connect=refuse, clock=lambda: h.now)
    with caplog.at_level(logging.INFO, logger="wallcal_agent.vision.service"):
        service.step(h.now)
        service.step(h.now + 3)
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 1
    assert "must be in the socket's group" in warnings[0].message


def test_no_settings_for_ten_seconds_closes_the_connection(h: Harness):
    h.tick()
    h.run(SETTINGS_TIMEOUT_S + 0.5, dt=0.5)
    assert h.hung_up()
    assert h.cameras == []


# --- Reporting ---


def test_the_first_report_comes_with_the_camera_and_then_one_a_second(h: Harness):
    h.start()
    first = h.reports()
    assert first == [VisionReport(healthy=True, blind=False, motion=0.0, moving=False, luma=None, error=None)]
    h.run(3.5)
    reports = h.reports()
    assert 3 <= len(reports) <= 4
    assert all(r.healthy and not r.moving for r in reports)
    assert reports[0].luma == 90.0


def test_a_change_is_reported_at_once_and_carries_the_numbers(h: Harness):
    h.start()
    h.run(0.5)
    h.reports()
    h.detector.motion = 0.08
    h.detector.moving = True
    h.run(0.5)
    reports = h.reports()
    assert reports[0].moving
    assert reports[0].motion == 0.08
    assert len(reports) == 1  # one change, not one per frame
    h.detector.blind = True
    h.detector.moving = False
    h.run(0.5)
    reports = h.reports()
    assert reports[0].blind
    assert not reports[0].moving


def test_reports_carry_numbers_and_never_a_frame(h: Harness):
    h.start()
    h.detector.moving = True
    h.run(2.5)
    lines = h.lines()
    assert lines
    for line in lines:
        message = json.loads(line)
        assert set(message) == {"type", "healthy", "enabled", "blind", "motion", "moving", "luma", "error"}
        assert len(line) < 200
        assert b"173" not in line  # the fake camera's pixel value


# --- Adaptive rate ---


def test_the_rate_drops_when_nothing_moves_and_returns_the_moment_something_does(h: Harness):
    h.start()
    h.run(IDLE_AFTER_S + 8.0)
    calls = h.detector.calls
    opened_at = calls[0]

    def gaps(start: float, end: float) -> list[float]:
        inside = [t for t in calls if start <= t <= end]
        return [b - a for a, b in itertools.pairwise(inside)]

    busy = gaps(opened_at, opened_at + IDLE_AFTER_S - 0.5)
    idle = gaps(opened_at + IDLE_AFTER_S + 1.0, opened_at + IDLE_AFTER_S + 8.0)
    assert busy
    assert idle
    assert all(0.19 <= gap <= 0.24 for gap in busy)  # 5 a second
    assert all(0.49 <= gap <= 0.54 for gap in idle)  # 2 a second
    # One frame with something changed (not yet "moving") is enough to speed up again.
    h.detector.motion = 0.05
    h.run(1.0)
    h.detector.motion = 0.0
    before = len(calls)
    h.run(2.0)
    later = calls[before:]
    assert all(0.19 <= b - a <= 0.24 for a, b in itertools.pairwise(later))
    assert len(later) >= 8


def test_the_rate_is_never_above_fps(h: Harness):
    h.start(replace(SETTINGS, motion=CameraMotion(fps=1.0, idle_fps=0.5)))
    h.detector.moving = True
    h.run(10.0)
    assert len(h.detector.calls) <= 11


# --- The camera failing ---


def test_a_camera_that_will_not_open_is_reported_with_the_reason_and_retried(h: Harness):
    h.open_errors = [
        "cannot open /dev/video0 (in use by something else?)",
        "cannot open /dev/video0 (in use by something else?)",
    ]
    h.start()
    assert h.cameras == []
    h.run(OPEN_RETRY_S - 1.0)
    reports = h.reports()
    assert len(reports) >= 3  # the agent sees the error every second, not silence
    assert all(not r.healthy and r.error and "in use" in r.error for r in reports)
    assert all(r.luma is None and not r.moving and not r.blind for r in reports)
    h.run(OPEN_RETRY_S)  # second attempt, fails too
    assert h.cameras == []
    h.run(OPEN_RETRY_S)  # third works
    assert len(h.cameras) == 1
    h.run(1.5)
    assert h.reports()[-1].healthy
    assert h.reports() == []


def test_open_attempts_are_five_seconds_apart(h: Harness):
    attempts: list[float] = []

    def failing(device: str) -> FakeCamera:
        attempts.append(h.now)
        raise CameraError("no camera")

    h.service._open_camera = failing  # type: ignore[assignment]
    h.start()
    h.run(12.0, dt=0.1)
    gaps = [b - a for a, b in itertools.pairwise(attempts)]
    assert len(attempts) in (3, 4)
    assert all(OPEN_RETRY_S <= gap <= OPEN_RETRY_S + 0.2 for gap in gaps)


def test_a_camera_that_stops_giving_frames_is_closed_reported_and_reopened(h: Harness):
    h.start()
    first = h.camera
    h.run(1.5)
    h.reports()
    first.ok = False
    h.run(NO_FRAMES_S + 1.0)
    assert first.closed
    reports = h.reports()
    assert reports[-1] == VisionReport(healthy=False, error=reports[-1].error)
    assert reports[-1].error is not None
    assert "stopped giving frames" in reports[-1].error
    h.run(OPEN_RETRY_S + 1.0)
    assert len(h.cameras) == 2
    h.run(1.5)
    assert h.reports()[-1].healthy


def test_many_failed_grabs_in_a_row_count_as_unplugged_even_if_the_clock_is_slow(h: Harness):
    h.start()
    h.camera.ok = False
    for _ in range(MAX_FAILED_FRAMES):
        h.tick(0.001)
    assert h.camera.closed


def test_a_few_failed_grabs_are_forgiven(h: Harness):
    h.start()
    h.camera.ok = False
    h.run(0.2)
    h.camera.ok = True
    h.run(2.0)
    assert not h.camera.closed
    assert len(h.cameras) == 1


def test_frames_that_cannot_be_read_are_a_failure_too(h: Harness):
    h.start()
    camera = h.camera
    camera.read_luma = lambda: None  # type: ignore[method-assign]
    h.run(NO_FRAMES_S + OPEN_RETRY_S, dt=0.05)
    assert camera.closed or len(h.cameras) > 1


# --- The agent going or changing its mind ---


def test_the_camera_is_closed_when_the_agent_hangs_up_and_reopened_on_reconnect(h: Harness):
    h.start()
    first = h.camera
    assert h.agent is not None
    h.agent.close()
    h.agent_up = False
    h.tick(0.1)
    assert first.closed
    h.run(5.0, dt=0.1)
    assert len(h.cameras) == 1  # nothing opens while the agent is away
    h.agent_up = True
    h.run(CONNECT_RETRY_S + 0.5, dt=0.1)
    h.send(encode_settings(SETTINGS))
    h.send(encode_enabled(True))
    h.run(0.5)
    assert len(h.cameras) == 2
    assert not h.camera.closed
    assert h.reports()[0].healthy


def test_bad_settings_close_the_connection_and_open_no_camera(h: Harness, caplog: pytest.LogCaptureFixture):
    h.tick()
    with caplog.at_level(logging.WARNING, logger="wallcal_agent.vision.service"):
        h.send(b'{"type": "settings", "version": 1, "device": "video0"}\n')
        h.tick(0.1)
    assert h.hung_up()
    assert h.cameras == []
    assert any("bad line from the agent" in r.message for r in caplog.records)


def test_a_line_that_is_not_a_known_message_while_running_closes_everything(h: Harness):
    h.start()
    h.send(b'{"type": "report", "healthy": true}\n')
    h.tick(0.1)
    assert h.camera.closed
    assert h.hung_up()


def test_an_overlong_line_closes_the_connection(h: Harness):
    h.start()
    h.send(b"x" * 70000)
    h.run(1.0)  # the service reads a few kilobytes at a time
    assert h.camera.closed
    assert h.hung_up()


def test_new_settings_with_another_device_reopen_the_camera(h: Harness):
    h.start()
    first = h.camera
    h.send(encode_settings(replace(SETTINGS, device="/dev/video4")))
    h.run(0.2)
    assert first.closed
    assert h.camera.device == "/dev/video4"
    assert h.detector.settings.device == "/dev/video4"


def test_new_motion_settings_rebuild_the_detector_without_reopening(h: Harness):
    h.start()
    camera = h.camera
    count = len(h.detectors)
    h.send(encode_settings(replace(SETTINGS, motion=CameraMotion(fps=3.0, idle_fps=1.0, min_area=0.05))))
    h.run(0.5)
    assert not camera.closed
    assert len(h.cameras) == 1
    assert len(h.detectors) == count + 1
    assert h.detector.settings.motion.min_area == 0.05
    # The same settings again change nothing.
    h.send(encode_settings(replace(SETTINGS, motion=CameraMotion(fps=3.0, idle_fps=1.0, min_area=0.05))))
    h.run(0.2)
    assert len(h.detectors) == count + 1


def test_settings_split_across_reads_are_put_together(h: Harness):
    h.tick()
    data = encode_settings(SETTINGS)
    h.send(data[:20])
    h.run(0.2)
    assert h.cameras == []
    h.send(data[20:])
    h.send(encode_enabled(True))
    h.run(0.2)
    assert len(h.cameras) == 1


# --- The camera switch ---


def test_settings_alone_open_no_camera_and_the_service_reports_switched_off(h: Harness):
    h.tick()
    h.send(encode_settings(SETTINGS))
    h.run(3.5)
    assert h.cameras == []
    reports = h.reports()
    assert 3 <= len(reports) <= 4
    assert all(r == VisionReport(healthy=True, enabled=False) for r in reports)


def test_enabled_false_from_the_start_opens_nothing(h: Harness):
    h.start(enabled=False)
    h.run(2.0)
    assert h.cameras == []
    assert all(not r.enabled and r.healthy for r in h.reports())


def test_switching_off_closes_the_device_at_once_and_reports_once_a_second(h: Harness):
    h.start()
    camera = h.camera
    h.run(1.5)
    h.detector.moving = True
    h.run(0.5)
    h.reports()
    h.send(encode_enabled(False))
    h.tick()  # one step: the device is let go of now, not later
    assert camera.closed
    reports = h.reports()
    assert reports[0] == VisionReport(healthy=True, enabled=False)  # on the change, carrying no numbers
    h.run(3.5)
    reports = h.reports()
    assert 3 <= len(reports) <= 4
    assert all(r == VisionReport(healthy=True, enabled=False) for r in reports)
    assert len(h.cameras) == 1  # nothing was opened again


def test_switching_off_forgets_a_camera_error_and_stops_the_retries(h: Harness):
    h.open_errors = ["cannot open /dev/video0 (in use by something else?)"]
    h.start()
    assert h.reports()[-1].error is not None
    h.send(encode_enabled(False))
    h.run(OPEN_RETRY_S * 2)
    assert h.cameras == []
    assert h.reports()[-1] == VisionReport(healthy=True, enabled=False)


def test_switching_on_again_reopens_the_camera(h: Harness):
    h.start()
    first = h.camera
    h.send(encode_enabled(False))
    h.run(1.5)
    assert first.closed
    h.reports()
    h.send(encode_enabled(True))
    h.run(0.1)  # at once, not after a retry delay
    assert len(h.cameras) == 2
    assert not h.camera.closed
    h.run(1.5)
    reports = h.reports()
    assert reports[0].enabled
    assert reports[-1] == VisionReport(healthy=True, luma=90.0)


def test_a_repeated_enabled_message_changes_nothing(h: Harness):
    h.start()
    camera = h.camera
    h.send(encode_enabled(True))
    h.run(1.0)
    assert not camera.closed
    assert len(h.cameras) == 1


def test_a_reconnect_starts_switched_off_again(h: Harness):
    h.start()
    first = h.camera
    assert h.agent is not None
    h.agent.close()
    h.tick(0.1)
    assert first.closed
    h.run(CONNECT_RETRY_S + 0.5, dt=0.1)
    h.send(encode_settings(SETTINGS))  # settings, but this time no enabled message
    h.run(2.5)
    assert len(h.cameras) == 1
    assert all(r == VisionReport(healthy=True, enabled=False) for r in h.reports())
    h.send(encode_enabled(True))
    h.run(0.2)
    assert len(h.cameras) == 2


def test_enabled_sent_before_the_settings_is_remembered_but_opens_nothing_until_they_come(h: Harness):
    h.tick()
    h.send(encode_enabled(True))
    h.run(1.0)
    assert h.cameras == []
    assert h.reports() == []  # still waiting for settings: no report
    h.send(encode_settings(SETTINGS))
    h.run(0.2)
    assert len(h.cameras) == 1


def test_enabled_false_then_settings_opens_nothing(h: Harness):
    h.tick()
    h.send(encode_enabled(False))
    h.send(encode_settings(SETTINGS))
    h.run(1.0)
    assert h.cameras == []


@pytest.mark.parametrize(
    "line",
    [
        b'{"type": "enabled", "enabled": true, "extra": 1}\n',
        b'{"type": "enabled", "enabled": "yes"}\n',
        b'{"type": "enabled", "enabled": 1}\n',
        b'{"type": "enabled"}\n',
    ],
)
def test_a_malformed_enabled_message_closes_the_connection_and_the_camera(h: Harness, line: bytes):
    h.start()
    camera = h.camera
    h.send(line)
    h.tick(0.1)
    assert camera.closed
    assert h.hung_up()


def test_a_malformed_enabled_message_before_any_camera_opens_nothing(h: Harness):
    h.tick()
    h.send(encode_settings(SETTINGS))
    h.send(b'{"type": "enabled", "enabled": null}\n')
    h.run(0.5)
    assert h.cameras == []
    assert h.hung_up()


def test_reports_while_switched_off_carry_no_numbers(h: Harness):
    h.start()
    h.detector.motion = 0.3
    h.detector.moving = True
    h.detector.blind = True
    h.run(1.5)
    h.lines()
    h.send(encode_enabled(False))
    h.run(2.5)
    lines = h.lines()
    assert lines
    for line in lines:
        message = json.loads(line)
        assert message == {
            "type": "report",
            "healthy": True,
            "enabled": False,
            "blind": False,
            "motion": 0.0,
            "moving": False,
            "luma": None,
            "error": None,
        }


# --- The real detector and the loop ---


def test_with_the_real_detector_a_moving_block_is_reported_as_moving():
    now = [0.0]
    ours, theirs = socket.socketpair()
    ours.setblocking(False)
    rng = np.random.default_rng(1)
    state = {"frame": 0}

    class Scene(FakeCamera):
        def read_luma(self) -> Any:
            state["frame"] += 1
            frame = np.full((240, 320), 100, dtype=np.float32) + rng.normal(0, 2, (240, 320))
            frame = np.clip(frame, 0, 255).astype(np.uint8)
            if state["frame"] > 10:
                x = 10 + (state["frame"] - 10) * 20
                frame[80:160, x % 240 : x % 240 + 60] = 230
            return frame

    service = VisionService(
        connect=lambda path: theirs,
        open_camera=lambda device: Scene(device),
        clock=lambda: now[0],
        sleep=lambda s: None,
    )
    ours.sendall(encode_settings(SETTINGS) + encode_enabled(True))
    seen: list[VisionReport] = []
    for _ in range(300):
        now[0] += FRAME_S
        service.step(now[0])
        try:
            data = ours.recv(65536)
        except BlockingIOError:
            continue
        seen += [decode_report(line) for line in data.split(b"\n") if line]
    service.close()
    ours.close()
    assert any(r.healthy and not r.moving for r in seen)
    assert any(r.moving for r in seen)


def test_run_steps_until_stopped_and_then_closes_the_camera(h: Harness):
    h.start()
    camera = h.camera
    sleeps: list[float] = []

    def sleep(seconds: float) -> None:
        sleeps.append(seconds)
        h.now += seconds
        if len(sleeps) == 3:
            h.service.stop()

    h.service._sleep = sleep
    h.camera.ok = False  # failed grabs make `step` ask for a wait
    h.service.run()
    assert len(sleeps) == 3
    assert camera.closed


# --- The command line ---


def test_main_says_what_is_missing_when_opencv_is_not_installed(monkeypatch: pytest.MonkeyPatch, capsys):
    monkeypatch.setitem(sys.modules, "cv2", None)
    assert main(["--socket", "/nonexistent/vision.sock"]) == 1
    error = capsys.readouterr().err
    assert "wallcal-vision needs OpenCV and numpy" in error
    assert "install.sh --vision" in error


def test_main_help_works_and_lists_the_flags(capsys):
    with pytest.raises(SystemExit) as stop:
        main(["--help"])
    assert stop.value.code == 0
    out = capsys.readouterr().out
    assert "--socket" in out
    assert "--verbose" in out


def test_main_runs_until_stopped_and_exits_zero(monkeypatch: pytest.MonkeyPatch):
    built: list[VisionService] = []
    real = service_module.VisionService

    class Quick(real):  # type: ignore[valid-type, misc]
        def __init__(self, socket_path: str) -> None:
            super().__init__(socket_path, connect=self._nowhere, sleep=lambda s: self.stop())
            built.append(self)

        @staticmethod
        def _nowhere(path: str) -> socket.socket:
            raise FileNotFoundError(2, "No such file or directory")

    monkeypatch.setattr(service_module, "VisionService", Quick)
    assert main(["--socket", "/nonexistent/vision.sock", "--verbose"]) == 0
    assert len(built) == 1
