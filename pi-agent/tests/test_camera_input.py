"""The camera input: `CameraEvidence`, which is pure and told the time, and `CameraInput`, the socket and its thread,
which is played against a real Unix socket in a short directory and a client standing in for `wallcal-vision`."""

import logging
import os
import shutil
import socket
import stat
import tempfile
import threading
import time
from collections.abc import Callable, Iterator
from dataclasses import replace
from datetime import datetime

import pytest

from wallcal_agent.camera_input import QUIET_S, CameraEvidence, CameraInput
from wallcal_agent.fusion import Evidence
from wallcal_agent.hardware import PresenceError
from wallcal_agent.off_hours import OffHours
from wallcal_agent.vision.protocol import (
    CameraMotion,
    CameraSettings,
    LineReader,
    VisionReport,
    decode_enabled,
    decode_settings,
    encode_report,
)

# --- CameraEvidence ---


def report(*, moving: bool = False, blind: bool = False, healthy: bool = True, motion: float = 0.0) -> VisionReport:
    return VisionReport(healthy=healthy, blind=blind, motion=motion, moving=moving, luma=90.0)


def test_the_quiet_time_is_thirty_seconds() -> None:
    assert QUIET_S == 30.0


def test_motion_is_a_motion_only_yes_with_the_motion_in_it() -> None:
    camera = CameraEvidence(dark_lux=3)

    assert camera.report(report(moving=True, motion=0.12), 10.0) == Evidence(
        present=True, confidence=0.4, healthy=True, motion=0.12, at=10.0, motion_only=True
    )


def test_stillness_stays_a_yes_until_the_quiet_time_has_passed_and_is_then_a_no() -> None:
    camera = CameraEvidence(dark_lux=3)
    camera.report(report(moving=True, motion=0.1), 100.0)

    still = report(motion=0.001)
    for at in (101.0, 120.0, 129.9):
        evidence = camera.report(still, at)
        assert (evidence.present, evidence.confidence, evidence.motion_only) == (True, 0.4, True), at
        assert evidence.motion == 0.001
    for at in (130.0, 131.0, 500.0):
        evidence = camera.report(still, at)
        assert (evidence.present, evidence.confidence, evidence.motion_only) == (False, 1.0, False), at
        assert evidence.healthy is True and evidence.blind is False and evidence.at == at


def test_new_motion_restarts_the_quiet_time() -> None:
    camera = CameraEvidence(dark_lux=3)
    camera.report(report(moving=True), 0.0)
    assert camera.report(report(), 31.0).present is False

    assert camera.report(report(moving=True), 32.0).present is True
    assert camera.report(report(), 61.9).present is True
    assert camera.report(report(), 62.0).present is False


def test_a_camera_that_has_just_connected_does_not_know_until_it_has_watched_a_still_room() -> None:
    camera = CameraEvidence(dark_lux=3)

    first = camera.report(report(), 5.0)
    assert first == Evidence(present=None, confidence=0.0, healthy=True, motion=0.0, at=5.0)
    assert camera.report(report(), 34.9).present is None
    assert camera.report(report(), 35.0) == Evidence(present=False, confidence=1.0, healthy=True, motion=0.0, at=35.0)


def test_a_blind_report_is_dont_know_with_the_motion_kept() -> None:
    camera = CameraEvidence(dark_lux=3)

    assert camera.report(report(blind=True, motion=0.02), 7.0) == Evidence(
        present=None, confidence=0.0, healthy=True, motion=0.02, at=7.0, blind=True
    )


def test_after_the_dark_the_camera_must_watch_a_lit_still_room_for_the_quiet_time_again() -> None:
    camera = CameraEvidence(dark_lux=3)
    camera.report(report(moving=True), 0.0)
    assert camera.report(report(blind=True), 10.0).blind is True

    # The motion from before the dark does not count: it is not known whether anyone is still there.
    assert camera.report(report(), 20.0).present is None
    assert camera.report(report(), 49.9).present is None
    assert camera.report(report(), 50.0).present is False


def test_an_unhealthy_report_is_unhealthy_evidence_and_forgets_the_last_motion() -> None:
    camera = CameraEvidence(dark_lux=3)
    camera.report(report(moving=True), 0.0)

    assert camera.report(report(healthy=False), 5.0) == Evidence(present=None, confidence=0.0, healthy=False, at=5.0)
    assert camera.report(report(), 6.0).present is None
    assert camera.report(report(), 36.0).present is False


def test_silence_is_unhealthy_evidence() -> None:
    camera = CameraEvidence(dark_lux=3)
    camera.report(report(moving=True), 0.0)

    assert camera.unhealthy(12.0) == Evidence(present=None, confidence=0.0, healthy=False, at=12.0)
    assert camera.report(report(), 13.0).present is None


def test_a_dark_room_by_the_light_sensor_makes_the_camera_blind_even_when_it_does_not_say_so() -> None:
    camera = CameraEvidence(dark_lux=3)
    camera.report(report(moving=True, motion=0.2), 0.0)

    changed = camera.note_lux(1.0, 1.0)
    assert changed == Evidence(present=None, confidence=0.0, healthy=True, motion=0.2, at=1.0, blind=True)
    assert camera.report(report(motion=0.2), 2.0).blind is True
    # Light again: it can see, and starts afresh.
    back = camera.note_lux(50.0, 3.0)
    assert back is not None and back.blind is False and back.present is None


def test_a_lux_reading_that_does_not_change_blindness_gives_no_evidence() -> None:
    camera = CameraEvidence(dark_lux=3)
    camera.report(report(), 0.0)

    assert camera.note_lux(100.0, 1.0) is None
    assert camera.note_lux(50.0, 2.0) is None
    assert camera.note_lux(1.0, 3.0) is not None
    assert camera.note_lux(0.5, 4.0) is None


def test_a_lux_reading_before_the_first_report_gives_no_evidence_but_counts_afterwards() -> None:
    camera = CameraEvidence(dark_lux=3)

    assert camera.note_lux(1.0, 0.0) is None
    assert camera.report(report(moving=True), 1.0).blind is True


def test_an_old_lux_reading_is_ignored() -> None:
    camera = CameraEvidence(dark_lux=3)
    camera.note_lux(1.0, 0.0)

    assert camera.report(report(moving=True), 300.0).blind is True
    assert camera.report(report(moving=True), 300.1).blind is False


def test_lux_exactly_at_dark_lux_is_not_dark() -> None:
    camera = CameraEvidence(dark_lux=3)
    camera.note_lux(3.0, 0.0)

    assert camera.report(report(moving=True), 1.0).blind is False


def test_reset_forgets_everything_but_the_light() -> None:
    camera = CameraEvidence(dark_lux=3)
    camera.report(report(moving=True), 0.0)
    camera.reset()

    assert camera.report(report(), 1.0).present is None


# --- CameraInput, against a real socket ---

SETTINGS = CameraSettings(device="/dev/video2", dark_lux=4.0, motion=CameraMotion(fps=4.0, idle_fps=1.0))


class Evidences:
    """What the input handed in, from its thread, with a way to wait for the next."""

    def __init__(self) -> None:
        self.items: list[Evidence] = []
        self._cond = threading.Condition()

    def __call__(self, evidence: Evidence) -> None:
        with self._cond:
            self.items.append(evidence)
            self._cond.notify_all()

    def wait_for(self, count: int, timeout: float = 5.0) -> list[Evidence]:
        deadline = time.monotonic() + timeout
        with self._cond:
            while len(self.items) < count:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise AssertionError(f"wanted {count} evidences, got {self.items}")
                self._cond.wait(remaining)
            return list(self.items)


class Service:
    """Stands in for wallcal-vision: connects, reads the settings line and then the enabled line, and sends lines."""

    def __init__(self, path: str) -> None:
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(5.0)
        self.sock.connect(path)
        self._reader = LineReader()
        self._lines: list[bytes] = []

    def line(self) -> bytes:
        while not self._lines:
            data = self.sock.recv(4096)
            assert data, "the agent closed the connection"
            self._lines += self._reader.feed(data)
        return self._lines.pop(0)

    def settings(self) -> CameraSettings:
        return decode_settings(self.line())

    def enabled(self) -> bool:
        """The next line, which must be an enabled message: the one after the settings on a new connection, or the one
        sent when the answer changes."""
        return decode_enabled(self.line()).enabled

    def send(self, data: VisionReport | bytes) -> None:
        self.sock.sendall(encode_report(data) if isinstance(data, VisionReport) else data)

    def hang_up(self) -> None:
        self.sock.close()

    def closed_by_agent(self) -> bool:
        """Whether the agent has closed this connection (it reads end of file)."""
        try:
            return self.sock.recv(4096) == b""
        except TimeoutError:
            return False
        except OSError:
            return True


@pytest.fixture
def sock_dir() -> Iterator[str]:
    # AF_UNIX paths are at most about 107 bytes, which pytest's tmp_path can exceed.
    path = tempfile.mkdtemp(dir="/tmp", prefix="wcam")
    yield path
    shutil.rmtree(path, ignore_errors=True)


@pytest.fixture
def make_input(sock_dir: str) -> Iterator[Callable[..., tuple[CameraInput, Evidences]]]:
    made: list[CameraInput] = []

    def build(**kwargs: object) -> tuple[CameraInput, Evidences]:
        options: dict[str, object] = {"silence": 10.0, "poll": 0.02, "socket_group": "no-such-group-wallcal"}
        options.update(kwargs)
        camera = CameraInput("camera", SETTINGS, time.monotonic, os.path.join(sock_dir, "vision.sock"), **options)  # type: ignore[arg-type]
        made.append(camera)
        evidences = Evidences()
        camera.start(evidences)
        return camera, evidences

    yield build
    for camera in made:
        camera.stop()


def test_the_settings_arrive_as_soon_as_the_service_connects(
    make_input: Callable[..., tuple[CameraInput, Evidences]],
) -> None:
    camera, _ = make_input()

    service = Service(camera.socket_path)

    assert service.settings() == SETTINGS


def test_reports_become_evidence(make_input: Callable[..., tuple[CameraInput, Evidences]]) -> None:
    camera, evidences = make_input()
    service = Service(camera.socket_path)
    service.settings()

    service.send(report(moving=True, motion=0.3))
    service.send(report(blind=True, motion=0.0))

    first, second = evidences.wait_for(2)
    assert (first.present, first.confidence, first.healthy, first.motion_only, first.motion) == (
        True,
        0.4,
        True,
        True,
        0.3,
    )
    assert (second.present, second.blind, second.healthy) == (None, True, True)


def test_a_report_in_two_pieces_is_read_once_whole(make_input: Callable[..., tuple[CameraInput, Evidences]]) -> None:
    camera, evidences = make_input()
    service = Service(camera.socket_path)
    service.settings()
    data = encode_report(report(moving=True, motion=0.5))

    service.send(data[:10])
    time.sleep(0.1)
    assert evidences.items == []
    service.send(data[10:])

    assert evidences.wait_for(1)[0].present is True


def test_the_evidence_is_stamped_with_the_agents_own_clock(sock_dir: str) -> None:
    now = [1000.0]
    camera = CameraInput(
        "camera",
        SETTINGS,
        lambda: now[0],
        os.path.join(sock_dir, "v.sock"),
        "no-such-group-wallcal",
        silence=10,
        poll=0.02,
    )
    evidences = Evidences()
    camera.start(evidences)
    try:
        service = Service(camera.socket_path)
        service.settings()
        service.send(report(moving=True))
        assert evidences.wait_for(1)[0].at == 1000.0
    finally:
        camera.stop()


def test_a_bad_line_closes_that_connection_with_one_warning_and_unhealthy_evidence(
    make_input: Callable[..., tuple[CameraInput, Evidences]], caplog: pytest.LogCaptureFixture
) -> None:
    camera, evidences = make_input()
    service = Service(camera.socket_path)
    service.settings()

    with caplog.at_level(logging.WARNING, logger="wallcal_agent.camera_input"):
        service.send(b'{"type":"nonsense"}\n')
        items = evidences.wait_for(1)

    assert items[0].healthy is False
    # The connection is closed from the agent's side.
    assert service.closed_by_agent()
    warnings = [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 1
    assert warnings[0].startswith("Camera input camera: the vision service sent something that is not a report")


def test_a_hang_up_is_unhealthy_at_once_and_a_reconnect_is_healthy_again(
    make_input: Callable[..., tuple[CameraInput, Evidences]], caplog: pytest.LogCaptureFixture
) -> None:
    camera, evidences = make_input()
    service = Service(camera.socket_path)
    service.settings()
    service.send(report(moving=True))
    evidences.wait_for(1)

    with caplog.at_level(logging.INFO, logger="wallcal_agent.camera_input"):
        service.hang_up()
        items = evidences.wait_for(2)
        assert items[1].healthy is False and items[1].present is None

        again = Service(camera.socket_path)
        assert again.settings() == SETTINGS
        again.send(report(moving=True))
        items = evidences.wait_for(3)

    assert items[2].healthy is True and items[2].present is True
    messages = [(r.levelno, r.getMessage()) for r in caplog.records]
    assert messages == [
        (logging.WARNING, "Camera input camera: the vision service hung up"),
        (logging.INFO, "Camera input camera: working again"),
    ]


def test_a_newer_connection_replaces_an_older_one(make_input: Callable[..., tuple[CameraInput, Evidences]]) -> None:
    camera, evidences = make_input()
    old = Service(camera.socket_path)
    old.settings()
    new = Service(camera.socket_path)
    assert new.settings() == SETTINGS

    new.send(report(moving=True))
    assert evidences.wait_for(1)[0].present is True
    assert old.closed_by_agent()
    # The old one going away is not a hang-up of the service.
    time.sleep(0.1)
    assert len(evidences.items) == 1


def test_a_camera_the_service_cannot_open_is_unhealthy_with_its_reason_warned_once(
    make_input: Callable[..., tuple[CameraInput, Evidences]], caplog: pytest.LogCaptureFixture
) -> None:
    camera, evidences = make_input()
    service = Service(camera.socket_path)
    service.settings()
    broken = VisionReport(healthy=False, error="cannot open /dev/video2")

    with caplog.at_level(logging.INFO, logger="wallcal_agent.camera_input"):
        for _ in range(3):
            service.send(broken)
        items = evidences.wait_for(3)
        service.send(report())
        evidences.wait_for(4)

    assert [item.healthy for item in items] == [False, False, False]
    assert [(r.levelno, r.getMessage()) for r in caplog.records] == [
        (logging.WARNING, "Camera input camera: the camera is not working: cannot open /dev/video2"),
        (logging.INFO, "Camera input camera: working again"),
    ]


def test_a_service_that_never_connects_is_unhealthy_once_with_a_warning(
    make_input: Callable[..., tuple[CameraInput, Evidences]], caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.WARNING, logger="wallcal_agent.camera_input"):
        _, evidences = make_input(silence=0.2)
        items = evidences.wait_for(1)
        time.sleep(0.5)

    assert len(evidences.items) == 1
    assert items[0].healthy is False
    assert [r.getMessage() for r in caplog.records] == [
        "Camera input camera: the vision service has not connected; is wallcal-vision running? (install.sh --vision)"
    ]


def test_a_service_that_stops_reporting_is_unhealthy_once_and_healthy_again_with_its_next_report(
    make_input: Callable[..., tuple[CameraInput, Evidences]], caplog: pytest.LogCaptureFixture
) -> None:
    camera, evidences = make_input(silence=0.3)
    service = Service(camera.socket_path)
    service.settings()
    service.send(report(moving=True))
    evidences.wait_for(1)

    with caplog.at_level(logging.INFO, logger="wallcal_agent.camera_input"):
        items = evidences.wait_for(2)
        time.sleep(0.5)
        assert len(evidences.items) == 2
        service.send(report(moving=True))
        items = evidences.wait_for(3)

    assert items[1].healthy is False
    assert items[2].healthy is True
    assert [(r.levelno, r.getMessage()) for r in caplog.records] == [
        (logging.WARNING, "Camera input camera: no report for 0.3 s"),
        (logging.INFO, "Camera input camera: working again"),
    ]


def test_a_dark_room_from_the_light_sensor_reaches_the_evidence(
    make_input: Callable[..., tuple[CameraInput, Evidences]],
) -> None:
    camera, evidences = make_input()
    service = Service(camera.socket_path)
    service.settings()
    service.send(report(moving=True, motion=0.2))
    evidences.wait_for(1)

    camera.note_lux(1.0, time.monotonic())

    blind = evidences.wait_for(2)[1]
    assert blind.blind is True and blind.present is None and blind.motion == 0.2


def test_a_stale_socket_file_is_removed_and_the_socket_is_ours(sock_dir: str) -> None:
    path = os.path.join(sock_dir, "vision.sock")
    old = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    old.bind(path)
    old.close()
    assert stat.S_ISSOCK(os.lstat(path).st_mode)

    camera = CameraInput("camera", SETTINGS, time.monotonic, path, "no-such-group-wallcal", silence=10, poll=0.02)
    camera.start(Evidences())
    try:
        assert Service(path).settings() == SETTINGS
        assert stat.S_IMODE(os.lstat(path).st_mode) == 0o660
    finally:
        camera.stop()


def test_something_that_is_not_a_socket_is_not_removed(sock_dir: str) -> None:
    path = os.path.join(sock_dir, "vision.sock")
    with open(path, "w") as handle:
        handle.write("mine")
    camera = CameraInput("camera", SETTINGS, time.monotonic, path)

    with pytest.raises(PresenceError, match="not a socket"):
        camera.start(Evidences())

    assert os.path.exists(path)


def test_a_missing_directory_is_a_presence_error(sock_dir: str) -> None:
    camera = CameraInput("camera", SETTINGS, time.monotonic, os.path.join(sock_dir, "missing", "vision.sock"))

    with pytest.raises(PresenceError, match="can't listen on"):
        camera.start(Evidences())


def test_stop_removes_the_socket_file_and_is_safe_twice_or_before_start(sock_dir: str) -> None:
    path = os.path.join(sock_dir, "vision.sock")
    camera = CameraInput("camera", SETTINGS, time.monotonic, path, "no-such-group-wallcal", silence=10, poll=0.02)
    camera.stop()
    camera.start(Evidences())
    assert os.path.exists(path)
    service = Service(path)
    service.settings()

    camera.stop()
    camera.stop()

    assert not os.path.exists(path)
    assert service.closed_by_agent()


def test_giving_the_socket_to_a_group_the_agent_is_not_in_is_one_warning(
    sock_dir: str, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    import grp

    path = os.path.join(sock_dir, "vision.sock")
    monkeypatch.setattr(grp, "getgrnam", lambda name: type("G", (), {"gr_gid": 12345})())

    def refuse(*args: object, **kwargs: object) -> None:
        raise PermissionError(1, "Operation not permitted")

    monkeypatch.setattr(os, "chown", refuse)
    camera = CameraInput("camera", SETTINGS, time.monotonic, path, "wallcal-vision", silence=10, poll=0.02)

    with caplog.at_level(logging.WARNING, logger="wallcal_agent.camera_input"):
        camera.start(Evidences())
        camera.stop()

    warnings = [r.getMessage() for r in caplog.records]
    assert len(warnings) == 1
    assert "wallcal-vision" in warnings[0] and "install.sh --vision" in warnings[0]


def test_a_missing_group_is_not_a_problem(sock_dir: str, caplog: pytest.LogCaptureFixture) -> None:
    camera = CameraInput("camera", SETTINGS, time.monotonic, os.path.join(sock_dir, "v.sock"), "no-such-group-wallcal")

    with caplog.at_level(logging.WARNING, logger="wallcal_agent.camera_input"):
        camera.start(Evidences())
        camera.stop()

    assert caplog.records == []


def test_the_settings_in_use_are_the_ones_sent(make_input: Callable[..., tuple[CameraInput, Evidences]]) -> None:
    # replace() keeps this honest: a CameraSettings field added later must be in the line too.
    assert decode_settings(Service(make_input()[0].socket_path).line()) == replace(SETTINGS)


# --- The switch and the off hours ---


def off_report() -> VisionReport:
    return VisionReport(healthy=True, enabled=False)


def test_the_report_of_a_switched_off_service_is_off_evidence() -> None:
    camera = CameraEvidence(dark_lux=3)
    camera.report(report(moving=True), 10.0)

    evidence = camera.report(off_report(), 11.0)

    assert evidence == Evidence(present=None, confidence=0.0, healthy=True, at=11.0, blind=True, off=True)


def test_off_evidence_forgets_the_last_motion() -> None:
    camera = CameraEvidence(dark_lux=3)
    camera.report(report(moving=True), 10.0)
    camera.report(off_report(), 11.0)

    # Back on and still: the motion from before is not a reason to say someone is there.
    evidence = camera.report(report(), 12.0)

    assert evidence.present is None and evidence.off is False


def test_off_is_not_unhealthy_and_is_not_nobody() -> None:
    evidence = CameraEvidence(dark_lux=3).off(5.0)

    assert (evidence.healthy, evidence.present, evidence.blind, evidence.off) == (True, None, True, True)


def test_a_report_while_not_allowed_is_off_whatever_it_says() -> None:
    camera = CameraEvidence(dark_lux=3)
    camera.report(report(moving=True), 10.0)

    assert camera.allow(False, 11.0) == camera.off(11.0)
    assert camera.report(report(moving=True), 12.0).off is True
    assert camera.report(report(blind=True), 13.0).off is True

    evidence = camera.allow(True, 14.0)
    assert evidence is not None and evidence.off is False


def test_allowing_with_no_report_yet_has_nothing_to_say() -> None:
    camera = CameraEvidence(dark_lux=3)

    assert camera.allow(True, 1.0) is None


def test_the_camera_is_on_by_default_and_enabled_follows_the_settings(
    make_input: Callable[..., tuple[CameraInput, Evidences]],
) -> None:
    camera, evidences = make_input()
    service = Service(camera.socket_path)

    assert service.settings() == SETTINGS
    assert service.enabled() is True
    service.send(report(moving=True))
    assert evidences.wait_for(1)[0].off is False


def test_a_camera_switched_off_before_the_start_connects_disabled_and_says_off(
    sock_dir: str, caplog: pytest.LogCaptureFixture
) -> None:
    camera = CameraInput(
        "camera", SETTINGS, time.monotonic, os.path.join(sock_dir, "v.sock"), "no-such-group-wallcal", poll=0.02
    )
    evidences = Evidences()
    camera.set_switch(False)
    with caplog.at_level(logging.INFO, logger="wallcal_agent.camera_input"):
        camera.start(evidences)
        try:
            service = Service(camera.socket_path)
            assert service.settings() == SETTINGS
            assert service.enabled() is False
            item = evidences.wait_for(1)[0]
            service.send(off_report())
            time.sleep(0.1)
        finally:
            camera.stop()

    assert (item.healthy, item.present, item.blind, item.off) == (True, None, True, True)
    assert "Camera input camera: switched off" in [r.getMessage() for r in caplog.records]


def test_switching_off_and_on_while_connected_tells_the_service_and_hands_in_evidence(
    make_input: Callable[..., tuple[CameraInput, Evidences]], caplog: pytest.LogCaptureFixture
) -> None:
    camera, evidences = make_input()
    service = Service(camera.socket_path)
    service.settings()
    assert service.enabled() is True
    service.send(report(moving=True))
    evidences.wait_for(1)

    with caplog.at_level(logging.INFO, logger="wallcal_agent.camera_input"):
        camera.set_switch(False)
        assert service.enabled() is False
        off = evidences.wait_for(2)[1]
        # The service's reports while switched off, and any it sent before it heard, are all off.
        service.send(report(moving=True))
        service.send(off_report())
        later = evidences.wait_for(4)[2:]

        camera.set_switch(True)
        assert service.enabled() is True
        service.send(report(moving=True))
        back = evidences.wait_for(6)[4:]

    assert (off.healthy, off.present, off.blind, off.off) == (True, None, True, True)
    assert all(item.off for item in later)
    # The change itself hands in evidence, and then the report is the next one.
    assert back[-1].off is False and back[-1].present is True
    assert [r.getMessage() for r in caplog.records if r.levelno == logging.INFO] == [
        "Camera input camera: switched off",
        "Camera input camera: switched on",
    ]


def test_the_same_switch_value_again_sends_nothing(make_input: Callable[..., tuple[CameraInput, Evidences]]) -> None:
    camera, evidences = make_input()
    service = Service(camera.socket_path)
    service.settings()
    service.enabled()

    camera.set_switch(True)
    camera.set_switch(True)
    time.sleep(0.15)
    camera.set_switch(False)

    assert service.enabled() is False
    assert evidences.wait_for(1)[0].off is True


def test_the_off_hours_follow_the_wall_clock(sock_dir: str, caplog: pytest.LogCaptureFixture) -> None:
    moment = [datetime(2026, 1, 5, 12, 0)]
    camera = CameraInput(
        "camera",
        SETTINGS,
        time.monotonic,
        os.path.join(sock_dir, "v.sock"),
        "no-such-group-wallcal",
        silence=10,
        poll=0.02,
        off_hours=OffHours(23 * 60, 6 * 60 + 30),
        wall_clock=lambda: moment[0],
    )
    evidences = Evidences()
    with caplog.at_level(logging.INFO, logger="wallcal_agent.camera_input"):
        camera.start(evidences)
        try:
            service = Service(camera.socket_path)
            service.settings()
            assert service.enabled() is True

            moment[0] = datetime(2026, 1, 5, 23, 0)
            assert service.enabled() is False
            assert evidences.wait_for(1)[0].off is True

            # Off hours win over the switch being on, and the switch being off wins when they are over.
            moment[0] = datetime(2026, 1, 6, 6, 30)
            assert service.enabled() is True
            service.send(report(moving=True))
            assert evidences.wait_for(2)[1].off is False
        finally:
            camera.stop()

    assert [r.getMessage() for r in caplog.records if r.levelno == logging.INFO] == [
        "Camera input camera: off for its off_hours (23:00-06:30)",
        "Camera input camera: off_hours are over",
    ]


def test_the_switch_and_the_off_hours_must_both_allow_the_camera(sock_dir: str) -> None:
    moment = [datetime(2026, 1, 5, 23, 30)]
    camera = CameraInput(
        "camera",
        SETTINGS,
        time.monotonic,
        os.path.join(sock_dir, "v.sock"),
        "no-such-group-wallcal",
        silence=10,
        poll=0.02,
        off_hours=OffHours(23 * 60, 6 * 60),
        wall_clock=lambda: moment[0],
    )
    camera.set_switch(False)
    camera.start(Evidences())
    try:
        service = Service(camera.socket_path)
        service.settings()
        assert service.enabled() is False

        # The hours are over but the switch is still off: nothing is sent, and the next change is the switch.
        moment[0] = datetime(2026, 1, 6, 7, 0)
        time.sleep(0.15)
        camera.set_switch(True)
        assert service.enabled() is True
    finally:
        camera.stop()


def test_losing_the_service_while_switched_off_is_still_unhealthy(
    make_input: Callable[..., tuple[CameraInput, Evidences]],
) -> None:
    camera, evidences = make_input()
    service = Service(camera.socket_path)
    service.settings()
    service.enabled()
    camera.set_switch(False)
    service.enabled()
    evidences.wait_for(1)

    service.hang_up()

    gone = evidences.wait_for(2)[1]
    assert gone.healthy is False and gone.off is False

    # It comes back, still switched off, and is told so as it connects.
    again = Service(camera.socket_path)
    again.settings()
    assert again.enabled() is False
    assert evidences.wait_for(3)[2].off is True


def test_set_switch_never_blocks_and_can_be_called_from_another_thread(
    make_input: Callable[..., tuple[CameraInput, Evidences]],
) -> None:
    camera, _ = make_input()
    service = Service(camera.socket_path)
    service.settings()
    service.enabled()

    thread = threading.Thread(target=camera.set_switch, args=(False,))
    thread.start()
    thread.join(timeout=1.0)

    assert not thread.is_alive()
    assert service.enabled() is False
