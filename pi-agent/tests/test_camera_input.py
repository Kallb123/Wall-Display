"""The camera input: `CameraEvidence`, which is pure and told the time, and `CameraInput`, the socket and its thread,
which is played against a real Unix socket in a short directory and a client standing in for `wallcal-vision`."""

import json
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
from datetime import UTC, datetime
from typing import Any

import pytest

from wallcal_agent import camera_input as camera_input_module
from wallcal_agent.camera_input import QUIET_S, CameraEvidence, CameraInput
from wallcal_agent.camera_light import CameraLight, estimate_lux
from wallcal_agent.fusion import Evidence
from wallcal_agent.hardware import PresenceError
from wallcal_agent.off_hours import OffHours
from wallcal_agent.topics import CameraIgnored
from wallcal_agent.vision.protocol import (
    DEFAULT_SCREEN_SETTLE_S,
    CameraMotion,
    CameraPerson,
    CameraSettings,
    LineReader,
    Snapshot,
    VisionReport,
    decode_enabled,
    decode_presence,
    decode_settings,
    decode_snapshot_request,
    encode_report,
    encode_snapshot,
)

# --- CameraEvidence ---


def report(
    *,
    moving: bool = False,
    blind: bool = False,
    healthy: bool = True,
    motion: float = 0.0,
    people: int | None = None,
    person_conf: float | None = None,
    largest_box: float | None = None,
    person_error: str | None = None,
) -> VisionReport:
    return VisionReport(
        healthy=healthy,
        blind=blind,
        motion=motion,
        moving=moving,
        luma=90.0,
        people=people,
        person_conf=person_conf,
        largest_box=largest_box,
        person_error=person_error,
    )


def seen(count: int = 1) -> VisionReport:
    """A report with `count` people in it (a still room: nothing moves)."""
    return report(people=count, person_conf=0.8, largest_box=0.3 if count else None)


def nobody() -> VisionReport:
    """A report whose latest run saw nobody: a count of 0, which is not the same as no count."""
    return report(people=0, person_conf=0.12)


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


def test_motion_as_the_screen_is_switched_does_not_wake_an_empty_room() -> None:
    camera = CameraEvidence(dark_lux=3)
    camera.report(report(), 0.0)
    assert camera.report(report(), 30.0).present is False

    camera.note_screen(100.0)
    for at in (100.4, 105.0, 114.9):
        evidence = camera.report(report(moving=True, motion=0.12), at)
        assert (evidence.present, evidence.motion) == (False, 0.12), at


def test_motion_counts_again_once_the_screen_has_settled() -> None:
    camera = CameraEvidence(dark_lux=3)
    camera.report(report(), 0.0)
    camera.note_screen(100.0)

    assert camera.report(report(moving=True), 100.0 + DEFAULT_SCREEN_SETTLE_S).present is True


def test_how_long_the_screen_takes_to_settle_can_be_set() -> None:
    camera = CameraEvidence(dark_lux=3, screen_settle_s=4.0)
    camera.report(report(), 0.0)
    assert camera.report(report(), 30.0).present is False

    camera.note_screen(100.0)
    assert camera.report(report(moving=True), 103.9).present is False
    assert camera.report(report(moving=True), 104.0).present is True


def test_a_settling_time_of_nothing_leaves_no_motion_out() -> None:
    camera = CameraEvidence(dark_lux=3, screen_settle_s=0.0)
    camera.note_screen(100.0)

    assert camera.report(report(moving=True), 100.0).present is True


def test_someone_who_is_there_is_not_forgotten_while_the_screen_settles() -> None:
    camera = CameraEvidence(dark_lux=3)
    camera.report(report(moving=True), 99.0)
    camera.note_screen(100.0)

    assert camera.report(report(moving=True), 114.9).present is True
    assert camera.report(report(moving=True), 115.0).present is True
    assert camera.report(report(), 144.9).present is True


def test_a_person_seen_as_the_screen_is_switched_still_counts() -> None:
    camera = CameraEvidence(dark_lux=3, person=CameraPerson())
    camera.note_screen(100.0)

    evidence = camera.report(seen(), 101.0)
    assert (evidence.present, evidence.motion_only) == (True, False)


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


# --- CameraEvidence with the person detector ---

PERSON = CameraPerson()


def test_a_person_seen_is_a_yes_that_is_not_motion_only_with_the_count_and_the_confidence() -> None:
    camera = CameraEvidence(dark_lux=3, person=PERSON)

    assert camera.report(
        report(moving=True, motion=0.12, people=2, person_conf=0.81, largest_box=0.4), 10.0
    ) == Evidence(present=True, confidence=0.81, healthy=True, people=2, motion=0.12, at=10.0, motion_only=False)


def test_a_person_seen_by_a_still_room_is_a_yes_too_and_a_confirmer() -> None:
    camera = CameraEvidence(dark_lux=3, person=PERSON)

    evidence = camera.report(seen(), 10.0)

    assert (evidence.present, evidence.confidence, evidence.people, evidence.motion_only) == (True, 0.8, 1, False)


def test_a_still_reader_is_held_by_a_check_every_fifteen_seconds_and_is_a_no_thirty_seconds_after_the_last() -> None:
    camera = CameraEvidence(dark_lux=3, person=PERSON)
    # Nothing ever moves. The service looks every 15 s and repeats its latest count in every report; the looks at 0, 15,
    # 30 and 45 found the reader, so the reports count them up to 59.9.
    for at in (0.0, 1.0, 14.9, 15.0, 29.9, 30.0, 44.9, 45.0, 59.0):
        evidence = camera.report(seen(), at)
        assert (evidence.present, evidence.motion_only, evidence.people) == (True, False, 1), at
    # The look at 60 found nobody. The last report to count someone was at 59, so it is still a (person) yes until
    # 30 s after that, carrying the count it has now, and then a no.
    for at in (60.0, 88.9):
        evidence = camera.report(nobody(), at)
        assert (evidence.present, evidence.confidence, evidence.motion_only, evidence.people) == (True, 0.8, False, 0)
    for at in (89.0, 90.0, 300.0):
        evidence = camera.report(nobody(), at)
        assert (evidence.present, evidence.confidence, evidence.people) == (False, 1.0, 0), at


def test_one_look_that_misses_a_still_reader_does_not_make_the_camera_say_nobody() -> None:
    camera = CameraEvidence(dark_lux=3, person=PERSON)
    camera.report(seen(), 0.0)

    # The look at 15 misses them, the one at 30 finds them again: a yes all the way through, never motion only.
    for at, sent in ((15.0, nobody()), (29.9, nobody()), (30.0, seen()), (59.9, nobody())):
        evidence = camera.report(sent, at)
        assert (evidence.present, evidence.motion_only) == (True, False), at
    assert camera.report(nobody(), 60.0).present is False


def test_a_count_that_has_expired_still_holds_for_the_quiet_time_after_it() -> None:
    camera = CameraEvidence(dark_lux=3, person=PERSON)
    camera.report(seen(), 100.0)

    # No count at all (the service stopped looking and let it expire) is not a person seen, but not a no either yet.
    evidence = camera.report(report(), 120.0)
    assert (evidence.present, evidence.motion_only, evidence.people) == (True, False, None)
    assert camera.report(report(), 129.9).present is True
    assert camera.report(report(), 130.0).present is False


def test_blindness_forgets_the_last_person_seen() -> None:
    camera = CameraEvidence(dark_lux=3, person=PERSON)
    camera.report(seen(), 100.0)
    assert camera.report(report(blind=True), 101.0).present is None

    # Lit again with nobody counted: not a yes from the person seen before the dark.
    assert camera.report(nobody(), 102.0).present is None


def test_no_person_and_no_motion_for_twice_the_still_interval_is_a_no() -> None:
    camera = CameraEvidence(dark_lux=3, person=CameraPerson(still_interval_s=20.0))
    camera.report(report(moving=True, motion=0.1, people=0, person_conf=0.2), 100.0)

    for at in (101.0, 120.0, 139.9):
        evidence = camera.report(nobody(), at)
        assert (evidence.present, evidence.confidence, evidence.motion_only, evidence.people) == (True, 0.4, True, 0), (
            at
        )
    for at in (140.0, 141.0, 500.0):
        evidence = camera.report(nobody(), at)
        assert (evidence.present, evidence.confidence, evidence.motion_only, evidence.people) == (
            False,
            1.0,
            False,
            0,
        ), at


def test_a_new_connection_with_the_detector_waits_twice_the_still_interval_before_a_no() -> None:
    camera = CameraEvidence(dark_lux=3, person=PERSON)

    assert camera.report(report(), 5.0).present is None
    assert camera.report(report(), 34.9).present is None
    assert camera.report(report(), 35.0).present is False


def test_a_person_error_falls_back_to_motion_alone_with_the_quiet_time() -> None:
    camera = CameraEvidence(dark_lux=3, person=CameraPerson(still_interval_s=60.0))
    broken = report(person_error="no model at /var/lib/wallcal-agent/models/person.onnx")
    camera.report(report(moving=True, person_error=broken.person_error), 0.0)

    assert camera.report(broken, 29.9).present is True
    evidence = camera.report(broken, 30.0)
    assert (evidence.present, evidence.people) == (False, None)
    # Working again, it is twice the (long) still interval, so a camera that had just given up is not given up on: the
    # motion at 40 holds it until 40 + 120.
    camera.report(report(moving=True), 40.0)
    assert camera.report(report(people=0, person_conf=0.1), 159.9).present is True
    assert camera.report(report(people=0, person_conf=0.1), 160.0).present is False


def test_with_person_detection_off_the_quiet_time_is_what_motion_alone_has() -> None:
    camera = CameraEvidence(dark_lux=3, person=CameraPerson(enabled=False, still_interval_s=60.0))
    camera.report(report(moving=True), 0.0)

    assert camera.report(report(), 29.9).present is True
    assert camera.report(report(), 30.0).present is False


def test_with_no_person_settings_the_quiet_time_is_the_default() -> None:
    camera = CameraEvidence(dark_lux=3)
    camera.report(report(moving=True), 0.0)

    assert camera.report(report(), 29.9).present is True
    assert camera.report(report(), 30.0).present is False


def test_the_count_is_carried_on_every_evidence_from_a_camera_that_can_see() -> None:
    camera = CameraEvidence(dark_lux=3, person=PERSON)

    # A new connection that has not counted yet: no count, whatever the evidence says.
    assert camera.report(report(), 0.0).people is None
    assert camera.report(report(moving=True), 1.0).people is None
    assert camera.report(nobody(), 2.0).people == 0
    assert camera.report(report(moving=True, people=0, person_conf=0.3), 3.0).people == 0
    assert camera.report(report(people=3, person_conf=0.7, largest_box=0.2), 4.0).people == 3
    assert camera.report(report(people=0, person_conf=0.3), 40.0).people == 0


def test_blind_off_and_unhealthy_evidence_carries_no_count() -> None:
    camera = CameraEvidence(dark_lux=3, person=PERSON)

    assert camera.report(report(blind=True), 1.0).people is None
    assert camera.report(report(healthy=False), 2.0).people is None
    assert camera.report(off_report(), 3.0).people is None
    assert camera.unhealthy(4.0).people is None
    assert camera.off(5.0).people is None
    camera.report(seen(), 6.0)
    assert camera.note_lux(0.5, 7.0) == Evidence(
        present=None, confidence=0.0, healthy=True, at=7.0, blind=True, motion=0.0
    )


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
    """Stands in for wallcal-vision: connects, reads the settings, enabled and presence lines, and sends lines.

    Each kind of line is read in its own order, so a test that only cares about the enabled messages is not troubled by
    the presence messages that come with them, and the other way round."""

    def __init__(self, path: str) -> None:
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(5.0)
        self.sock.connect(path)
        self._reader = LineReader()
        self._lines: dict[str, list[bytes]] = {"settings": [], "enabled": [], "presence": [], "snapshot_request": []}

    def line(self, kind: str) -> bytes:
        while not self._lines[kind]:
            data = self.sock.recv(4096)
            assert data, "the agent closed the connection"
            for line in self._reader.feed(data):
                self._lines[json.loads(line)["type"]].append(line)
        return self._lines[kind].pop(0)

    def settings(self) -> CameraSettings:
        return decode_settings(self.line("settings"))

    def enabled(self) -> bool:
        """The next enabled message: the one after the settings on a new connection, or the one sent when the answer
        changes."""
        return decode_enabled(self.line("enabled")).enabled

    def presence(self) -> bool | None:
        """The next presence message: the one after the enabled message on a new connection, or the one sent when the
        fused presence changes."""
        return decode_presence(self.line("presence")).present

    def nothing_more(self, kind: str, wait: float = 0.15) -> bool:
        """Whether no more lines of `kind` arrive in `wait` seconds (it waits a little, as the tests that send nothing
        always do)."""
        self.sock.settimeout(wait)
        try:
            self.line(kind)
        except TimeoutError:
            return True
        finally:
            self.sock.settimeout(5.0)
        return False

    def snapshot_request(self) -> str:
        """The id of the next snapshot request."""
        return decode_snapshot_request(self.line("snapshot_request")).id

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
    assert Service(make_input()[0].socket_path).settings() == replace(SETTINGS)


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


# --- CameraInput and the vision service's person detector ---


def test_the_fused_presence_is_sent_with_the_settings_and_enabled_when_the_service_connects(
    make_input: Callable[..., tuple[CameraInput, Evidences]],
) -> None:
    camera, _ = make_input()
    camera.note_presence(True)
    service = Service(camera.socket_path)

    assert service.settings() == SETTINGS
    assert service.enabled() is True
    assert service.presence() is True


def test_a_service_that_connects_before_there_is_a_fused_presence_is_told_it_is_unknown(
    make_input: Callable[..., tuple[CameraInput, Evidences]],
) -> None:
    camera, _ = make_input()
    service = Service(camera.socket_path)
    service.settings()

    assert service.presence() is None


def test_a_change_of_the_fused_presence_is_sent_and_the_same_one_again_is_not(
    make_input: Callable[..., tuple[CameraInput, Evidences]],
) -> None:
    camera, _ = make_input()
    service = Service(camera.socket_path)
    service.settings()
    assert service.presence() is None

    camera.note_presence(True)
    camera.note_presence(True)
    assert service.presence() is True
    assert service.nothing_more("presence")
    camera.note_presence(False)
    assert service.presence() is False
    camera.note_presence(None)
    assert service.presence() is None
    assert service.nothing_more("presence")


def test_note_presence_never_blocks_and_can_be_called_from_another_thread(
    make_input: Callable[..., tuple[CameraInput, Evidences]],
) -> None:
    camera, _ = make_input()
    service = Service(camera.socket_path)
    service.settings()
    service.presence()

    thread = threading.Thread(target=camera.note_presence, args=(True,))
    thread.start()
    thread.join(timeout=1.0)

    assert not thread.is_alive()
    assert service.presence() is True


def test_note_presence_before_the_start_is_what_the_input_starts_with(sock_dir: str) -> None:
    camera = CameraInput(
        "camera", SETTINGS, time.monotonic, os.path.join(sock_dir, "v.sock"), "no-such-group-wallcal", poll=0.02
    )
    camera.note_presence(False)
    camera.start(Evidences())
    try:
        service = Service(camera.socket_path)
        service.settings()
        assert service.presence() is False
    finally:
        camera.stop()


def test_a_service_that_comes_back_is_told_the_presence_as_it_is_then(
    make_input: Callable[..., tuple[CameraInput, Evidences]],
) -> None:
    camera, evidences = make_input()
    service = Service(camera.socket_path)
    service.settings()
    camera.note_presence(True)
    assert service.presence() is None
    assert service.presence() is True
    service.hang_up()
    evidences.wait_for(1)
    camera.note_presence(False)

    again = Service(camera.socket_path)
    again.settings()
    assert again.enabled() is True
    assert again.presence() is False
    assert again.nothing_more("presence")


def test_the_presence_and_the_enabled_message_can_change_together(
    make_input: Callable[..., tuple[CameraInput, Evidences]],
) -> None:
    camera, _ = make_input()
    service = Service(camera.socket_path)
    service.settings()
    service.enabled()
    service.presence()

    camera.set_switch(False)
    camera.note_presence(True)

    assert service.enabled() is False
    assert service.presence() is True


def test_the_people_a_report_counts_are_on_the_evidence(
    make_input: Callable[..., tuple[CameraInput, Evidences]],
) -> None:
    camera, evidences = make_input()
    service = Service(camera.socket_path)
    service.settings()

    service.send(seen(2))
    service.send(nobody())
    service.send(report(moving=True))

    people, none, unknown = evidences.wait_for(3)
    assert (people.present, people.people, people.motion_only, people.confidence) == (True, 2, False, 0.8)
    assert (none.people, unknown.people) == (0, None)


def test_a_person_error_is_one_warning_and_working_again_is_one_line(
    make_input: Callable[..., tuple[CameraInput, Evidences]], caplog: pytest.LogCaptureFixture
) -> None:
    camera, evidences = make_input()
    service = Service(camera.socket_path)
    service.settings()
    broken = report(moving=True, person_error="no model at /var/lib/wallcal-agent/models/person.onnx")

    with caplog.at_level(logging.INFO, logger="wallcal_agent.camera_input"):
        service.send(broken)
        service.send(broken)
        service.send(report(person_error="the model won't load: bad file"))
        service.send(broken)
        # Not counted yet (no error, no count): it is not working again until it has counted.
        service.send(report())
        service.send(nobody())
        service.send(nobody())
        evidences.wait_for(7)

    messages = [(r.levelno, r.getMessage()) for r in caplog.records]
    no_model = (
        "Camera input camera: person detection is not working: no model at /var/lib/wallcal-agent/models/person.onnx; "
        "using motion only"
    )
    assert messages == [
        (logging.WARNING, no_model),
        (
            logging.WARNING,
            "Camera input camera: person detection is not working: the model won't load: bad file; using motion only",
        ),
        (logging.WARNING, no_model),
        (logging.INFO, "Camera input camera: person detection is working again"),
    ]
    # Motion carried on through it.
    assert evidences.items[0].present is True and evidences.items[0].motion_only is True


def test_a_camera_that_never_had_a_person_error_says_nothing_about_person_detection(
    make_input: Callable[..., tuple[CameraInput, Evidences]], caplog: pytest.LogCaptureFixture
) -> None:
    camera, evidences = make_input()
    service = Service(camera.socket_path)
    service.settings()

    with caplog.at_level(logging.INFO, logger="wallcal_agent.camera_input"):
        service.send(nobody())
        service.send(seen())
        evidences.wait_for(2)

    assert [r.getMessage() for r in caplog.records] == []


# --- The room's light ---


class Luxes:
    """The estimates the input handed to its lux listener, with a way to wait for them."""

    def __init__(self) -> None:
        self.items: list[float] = []
        self._cond = threading.Condition()

    def __call__(self, lux: float, at: float) -> None:
        with self._cond:
            self.items.append(lux)
            self._cond.notify_all()

    def wait_for(self, count: int, timeout: float = 5.0) -> list[float]:
        deadline = time.monotonic() + timeout
        with self._cond:
            while len(self.items) < count:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise AssertionError(f"wanted {count} estimates, got {self.items}")
                self._cond.wait(remaining)
            return list(self.items)


def test_a_camera_with_light_on_estimates_the_room_from_each_report(
    make_input: Callable[..., tuple[CameraInput, Evidences]],
) -> None:
    camera, _ = make_input(light=CameraLight())
    luxes = Luxes()
    camera.set_lux_listener(luxes)
    assert camera.estimates_light
    service = Service(camera.socket_path)
    service.settings()

    service.send(replace(report(), scene_luma=117.0, exposure=333.0, gain=0.0))
    # A blind camera still says how dark it is: that is what the light is for.
    service.send(replace(report(blind=True), scene_luma=20.0, exposure=1250.0))

    first, second = luxes.wait_for(2)
    assert first == estimate_lux(117.0, 333.0, 0.0, CameraLight())
    assert second == estimate_lux(20.0, 1250.0, None, CameraLight())
    assert second < first / 50


def test_no_estimate_while_switched_off_unhealthy_or_without_an_exposure(
    make_input: Callable[..., tuple[CameraInput, Evidences]], caplog: pytest.LogCaptureFixture
) -> None:
    camera, _ = make_input(light=CameraLight())
    luxes = Luxes()
    camera.set_lux_listener(luxes)
    service = Service(camera.socket_path)
    service.settings()

    with caplog.at_level(logging.WARNING, logger="wallcal_agent.camera_input"):
        service.send(off_report())
        service.send(replace(report(healthy=False), scene_luma=200.0, exposure=50.0))
        service.send(replace(report(), scene_luma=100.0, exposure=None))
        service.send(replace(report(), scene_luma=100.0, exposure=None))
        service.send(replace(report(), scene_luma=100.0, exposure=200.0))
        assert luxes.wait_for(1) == [estimate_lux(100.0, 200.0, None, CameraLight())]
    warnings = [r.getMessage() for r in caplog.records if "exposure" in r.getMessage()]
    assert warnings == [
        "Camera input camera: the camera doesn't say what exposure it uses, so it can't estimate the room's light"
    ]


def test_a_camera_without_light_estimates_nothing(make_input: Callable[..., tuple[CameraInput, Evidences]]) -> None:
    camera, evidences = make_input()
    luxes = Luxes()
    camera.set_lux_listener(luxes)
    assert not camera.estimates_light
    service = Service(camera.socket_path)
    service.settings()

    service.send(replace(report(), scene_luma=117.0, exposure=333.0))
    evidences.wait_for(1)
    time.sleep(0.1)
    assert luxes.items == []


# --- Snapshots (issue 219) ---


class Answers:
    """The snapshot answers handed to `done`, with a way to wait for the next."""

    def __init__(self) -> None:
        self.items: list[Snapshot] = []
        self._ready = threading.Event()

    def __call__(self, snapshot: Snapshot) -> None:
        self.items.append(snapshot)
        self._ready.set()

    def wait(self, timeout: float = 5.0) -> Snapshot:
        assert self._ready.wait(timeout), "no answer came"
        return self.items[-1]


def test_a_snapshot_is_asked_of_the_service_and_its_answer_handed_back(
    make_input: Callable[..., tuple[CameraInput, Evidences]],
) -> None:
    camera, _ = make_input()
    service = Service(camera.socket_path)
    service.settings()
    answers = Answers()

    camera.request_snapshot(answers)
    request_id = service.snapshot_request()
    service.send(encode_snapshot(Snapshot("someone-elses", None, None, None, "x")))  # not ours: ignored
    service.send(encode_snapshot(Snapshot(request_id, "/9j/AAAA", 480, 270, None)))

    assert answers.wait() == Snapshot(request_id, "/9j/AAAA", 480, 270, None)
    assert len(answers.items) == 1


def test_a_snapshot_is_refused_at_once_while_switched_off(
    make_input: Callable[..., tuple[CameraInput, Evidences]],
) -> None:
    camera, _ = make_input()
    service = Service(camera.socket_path)
    service.settings()
    camera.set_switch(False)
    answers = Answers()

    camera.request_snapshot(answers)

    assert answers.items == [Snapshot("", None, None, None, "the camera is switched off")]
    assert service.nothing_more("snapshot_request")


def test_a_snapshot_is_refused_in_the_off_hours(sock_dir: str) -> None:
    camera = CameraInput(
        "camera",
        SETTINGS,
        time.monotonic,
        os.path.join(sock_dir, "v.sock"),
        "no-such-group-wallcal",
        silence=10,
        poll=0.02,
        off_hours=OffHours(23 * 60, 6 * 60),
        wall_clock=lambda: datetime(2026, 1, 5, 23, 30),
    )
    answers = Answers()
    camera.request_snapshot(answers)
    assert answers.items == [Snapshot("", None, None, None, "the camera is in its off hours")]


def test_a_snapshot_without_the_service_says_it_isnt_connected(
    make_input: Callable[..., tuple[CameraInput, Evidences]],
) -> None:
    camera, _ = make_input()
    answers = Answers()

    camera.request_snapshot(answers)

    assert answers.wait().error == "the camera's vision service isn't connected"


def test_a_snapshot_that_never_comes_times_out(
    make_input: Callable[..., tuple[CameraInput, Evidences]], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(camera_input_module, "SNAPSHOT_TIMEOUT_S", 0.2)
    camera, _ = make_input()
    service = Service(camera.socket_path)
    service.settings()
    answers = Answers()

    camera.request_snapshot(answers)
    service.snapshot_request()

    assert answers.wait().error == "the camera didn't send a picture in time"


def test_a_waiting_snapshot_fails_when_the_service_goes(
    make_input: Callable[..., tuple[CameraInput, Evidences]],
) -> None:
    camera, _ = make_input()
    service = Service(camera.socket_path)
    service.settings()
    answers = Answers()

    camera.request_snapshot(answers)
    service.snapshot_request()
    service.hang_up()

    assert answers.wait().error == "the camera's vision service went away"


def test_the_input_leaves_motion_out_after_being_told_the_screen_was_switched(sock_dir: str) -> None:
    now = [100.0]
    path = os.path.join(sock_dir, "v.sock")
    camera = CameraInput("camera", CameraSettings(), lambda: now[0], path, screen_settle_s=5.0)
    camera.note_screen()

    # The thread isn't started: this is the evidence it would hand in.
    assert camera._evidence.report(report(moving=True), 101.0).present is None
    assert camera._evidence.report(report(moving=True), 105.0).present is True


NIGHT = CameraIgnored(datetime(2026, 1, 6, 6, 30).astimezone(UTC), light_used=True)


def ignored_input(sock_dir: str, moment: list[datetime], **options: Any) -> CameraInput:
    return CameraInput(
        "camera",
        SETTINGS,
        time.monotonic,
        os.path.join(sock_dir, "v.sock"),
        "no-such-group-wallcal",
        silence=10,
        poll=0.02,
        wall_clock=lambda: moment[0],
        **options,
    )


def test_the_camera_is_closed_while_the_app_ignores_it_and_opened_two_minutes_before_the_end(
    sock_dir: str, caplog: pytest.LogCaptureFixture
) -> None:
    moment = [datetime(2026, 1, 5, 23, 0)]
    camera = ignored_input(sock_dir, moment)
    evidences = Evidences()
    with caplog.at_level(logging.INFO, logger="wallcal_agent.camera_input"):
        camera.start(evidences)
        try:
            service = Service(camera.socket_path)
            service.settings()
            assert service.enabled() is True

            camera.set_ignored(NIGHT)
            assert service.enabled() is False
            assert evidences.wait_for(1)[0].off is True

            answers = Answers()
            camera.request_snapshot(answers)
            assert answers.items[0].error == "the camera is off while quiet hours or a screen-off window ignore it"

            # With nothing more from the app: the Pi's own clock opens it.
            moment[0] = datetime(2026, 1, 6, 6, 27, 59)
            assert camera._allowed() is False
            moment[0] = datetime(2026, 1, 6, 6, 28)
            assert service.enabled() is True
        finally:
            camera.stop()

    assert [r.getMessage() for r in caplog.records if r.levelno == logging.INFO] == [
        "Camera input camera: off while quiet hours or a screen-off window ignore it",
        "Camera input camera: no longer ignored",
    ]


def test_the_camera_comes_back_when_the_app_uses_it_again_early(sock_dir: str) -> None:
    camera = ignored_input(sock_dir, [datetime(2026, 1, 5, 23, 0)])
    camera.set_ignored(NIGHT)
    assert camera._allowed() is False
    camera.set_ignored(CameraIgnored())
    assert camera._allowed() is True


def test_the_switch_still_wins_over_a_camera_that_is_not_ignored(sock_dir: str) -> None:
    camera = ignored_input(sock_dir, [datetime(2026, 1, 6, 6, 29)])
    camera.set_ignored(NIGHT)
    assert camera._allowed() is True
    camera.set_switch(False)
    assert camera._allowed() is False


def test_an_ignored_camera_stays_open_when_told_to(sock_dir: str) -> None:
    camera = ignored_input(sock_dir, [datetime(2026, 1, 5, 23, 0)], pause_when_ignored=False)
    camera.set_ignored(NIGHT)
    assert camera._allowed() is True


def test_an_ignored_camera_stays_open_for_its_light_only_while_the_app_uses_it(sock_dir: str) -> None:
    camera = ignored_input(sock_dir, [datetime(2026, 1, 5, 23, 0)], light=CameraLight())
    camera.set_ignored(NIGHT)
    assert camera._allowed() is True
    camera.set_ignored(replace(NIGHT, light_used=False))
    assert camera._allowed() is False
