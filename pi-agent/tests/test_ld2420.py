"""The LD2420's frame parser, with byte strings, its zone, with frames, and its reader thread, against a fake sensor on
a fake serial port that answers the commands it is sent."""

import logging
import threading
import time
from collections import deque
from collections.abc import Callable
from typing import Any

import pytest

from wallcal_agent.fusion import Evidence
from wallcal_agent.hardware import PresenceError
from wallcal_agent.hardware.ld2420 import (
    ACK_FOOTER,
    ACK_HEADER,
    BAUD_CANDIDATES,
    CMD_ENABLE_CONFIG,
    CMD_END_CONFIG,
    CMD_READ_VERSION,
    CMD_WRITE_SYSTEM,
    ENERGY_FOOTER,
    ENERGY_HEADER,
    FACTORY_ARRIVE,
    FACTORY_STAY,
    GATE_METRES,
    GATES,
    MAX_TEXT_LINE,
    MODE_ENERGY,
    RANGE_METRES,
    READ_TIMEOUT,
    Ld2420Ack,
    Ld2420Energy,
    Ld2420Parser,
    Ld2420Text,
    Ld2420Uart,
    Ld2420Unknown,
    Ld2420Zone,
    Reading,
    command_frame,
    enable_config,
    end_config,
    parse_version,
    read_version,
    set_mode,
)


def u16(value: int) -> bytes:
    return value.to_bytes(2, "little")


def energy_data(present: int = 1, distance: int = 210, gates: tuple[int, ...] = (100,) * GATES) -> bytes:
    return bytes((present,)) + u16(distance) + b"".join(u16(gate) for gate in gates)


def energy_frame(present: int = 1, distance: int = 210, gates: tuple[int, ...] = (100,) * GATES) -> bytes:
    data = energy_data(present, distance, gates)
    return ENERGY_HEADER + u16(len(data)) + data + ENERGY_FOOTER


def ack_frame(command: int, status: int = 0, data: bytes = b"") -> bytes:
    body = u16(command | 0x0100) + u16(status) + data
    return ACK_HEADER + u16(len(body)) + body + ACK_FOOTER


def at_gate(gate: int, energy: int, others: int = 0) -> tuple[int, ...]:
    """Sixteen gate energies: `energy` in one gate and `others` in the rest."""
    return tuple(energy if index == gate else others for index in range(GATES))


# The parser


def test_the_constants_are_the_maker_s() -> None:
    assert GATES == 16
    assert GATE_METRES == 0.7
    assert RANGE_METRES == pytest.approx(11.2)  # noqa: SIM300
    assert len(FACTORY_ARRIVE) == len(FACTORY_STAY) == GATES
    assert all(stay <= arrive for stay, arrive in zip(FACTORY_STAY, FACTORY_ARRIVE, strict=True))
    assert BAUD_CANDIDATES[0] == 115200
    assert len(set(BAUD_CANDIDATES)) == len(BAUD_CANDIDATES)


def test_an_energy_frame_gives_presence_distance_and_every_gate() -> None:
    (item,) = Ld2420Parser().feed(energy_frame(1, 210, tuple(range(100, 116))))

    assert isinstance(item, Ld2420Energy)
    assert (item.present, item.distance_cm, item.gates) == (True, 210, tuple(range(100, 116)))


def test_a_frame_split_at_every_byte_is_found_once() -> None:
    data = energy_frame() + ack_frame(CMD_ENABLE_CONFIG, 0, u16(2) + u16(64)) + b"ON\r\n"
    parser = Ld2420Parser()
    items: list[Any] = []
    for index in range(len(data)):
        items += parser.feed(data[index : index + 1])

    assert [type(item) for item in items] == [Ld2420Energy, Ld2420Ack, Ld2420Text]


def test_garbage_and_a_false_header_before_a_frame_are_skipped() -> None:
    noise = b"\x00\xff" + ENERGY_HEADER + b"\xff\xff"  # a header claiming far more data than any frame holds
    items = Ld2420Parser().feed(noise + energy_frame(1, 50))

    assert [item.distance_cm for item in items if isinstance(item, Ld2420Energy)] == [50]


def test_a_header_without_a_footer_where_it_should_be_does_not_lose_the_frame_inside_it() -> None:
    inner = energy_frame(1, 77)
    broken = ENERGY_HEADER + u16(len(inner)) + inner  # claims a longer frame; its footer is not where it says
    items = Ld2420Parser().feed(broken + b"\x00" * 20)

    assert [item.distance_cm for item in items if isinstance(item, Ld2420Energy)] == [77]


def test_text_lines_are_read_between_frames_and_unknown_text_is_kept_as_unknown() -> None:
    items = Ld2420Parser().feed(b"ON\r\n" + energy_frame() + b"Range 150\r\nOFF\r\nhello\r\n")

    texts = [item for item in items if isinstance(item, Ld2420Text)]
    assert [(t.present, t.distance_cm, t.known) for t in texts] == [
        (True, None, True),
        (None, 150, True),
        (False, None, True),
        (None, None, False),
    ]


def test_a_line_with_no_end_yet_waits_for_it() -> None:
    parser = Ld2420Parser()

    assert parser.feed(b"Range 1") == []
    (item,) = parser.feed(b"20\r\n")
    assert isinstance(item, Ld2420Text) and item.distance_cm == 120


def test_a_short_energy_frame_has_no_gates_and_a_stub_is_unknown() -> None:
    short = ENERGY_HEADER + u16(3) + bytes((1,)) + u16(90) + ENERGY_FOOTER
    stub = ENERGY_HEADER + u16(1) + b"\x01" + ENERGY_FOOTER
    short_item, stub_item = Ld2420Parser().feed(short + stub)

    assert isinstance(short_item, Ld2420Energy) and short_item.gates == () and short_item.distance_cm == 90
    assert isinstance(stub_item, Ld2420Unknown)


def test_the_buffer_stays_small_however_much_noise_is_fed() -> None:
    parser = Ld2420Parser()
    for _ in range(200):
        parser.feed(b"x" * 100)
    parser.feed(ENERGY_HEADER[:3])

    assert len(parser._buffer) <= MAX_TEXT_LINE
    (item,) = parser.feed(ENERGY_HEADER[3:] + u16(len(energy_data())) + energy_data() + ENERGY_FOOTER)
    assert isinstance(item, Ld2420Energy)  # what was kept of the header's start was enough to find the frame


def test_the_commands_the_agent_sends_are_built_as_the_sensor_expects() -> None:
    assert enable_config() == command_frame(CMD_ENABLE_CONFIG, u16(2))
    assert read_version() == command_frame(CMD_READ_VERSION)
    assert set_mode(MODE_ENERGY) == command_frame(CMD_WRITE_SYSTEM, u16(0) + (4).to_bytes(4, "little"))
    assert end_config() == command_frame(CMD_END_CONFIG)
    assert enable_config()[:4] == ACK_HEADER and enable_config()[-4:] == ACK_FOOTER


def test_the_version_is_read_from_its_reply() -> None:
    (ack,) = Ld2420Parser().feed(ack_frame(CMD_READ_VERSION, 0, u16(6) + b"v1.5.4"))
    assert isinstance(ack, Ld2420Ack)
    assert parse_version(ack) == "v1.5.4"


# The zone


def zone(min_m: float = 0.0, max_m: float = RANGE_METRES) -> Ld2420Zone:
    return Ld2420Zone(min_m, max_m, FACTORY_ARRIVE, FACTORY_STAY)


def energy(present: bool = True, distance: int = 210, gates: tuple[int, ...] = ()) -> Ld2420Energy:
    return Ld2420Energy(present, distance, gates, 3 + 2 * len(gates))


def test_someone_arrives_only_above_the_arrive_level_and_stays_above_the_stay_level() -> None:
    z = zone()
    gate = 5  # arrive 250, stay 200

    assert z.from_energy(energy(gates=at_gate(gate, 250))).present is False  # not strictly above
    assert z.from_energy(energy(gates=at_gate(gate, 251))).present is True
    assert z.from_energy(energy(gates=at_gate(gate, 201))).present is True  # below arrive, above stay: kept
    assert z.from_energy(energy(gates=at_gate(gate, 200))).present is False  # not strictly above stay
    assert z.from_energy(energy(gates=at_gate(gate, 201))).present is False  # and back under arrive: not back


def test_only_the_gates_inside_the_zone_count() -> None:
    # Gate 0 covers 0 to 0.7 m and gate 5 covers 3.5 to 4.2 m.
    z = zone(min_m=1.0, max_m=3.0)

    assert z.from_energy(energy(gates=at_gate(0, 60000))).present is False
    assert z.from_energy(energy(gates=at_gate(5, 60000))).present is False
    assert z.from_energy(energy(gates=at_gate(1, 60000))).present is True  # 0.7 to 1.4 overlaps 1.0
    z.reset()
    assert z.from_energy(energy(gates=at_gate(4, 60000))).present is True  # 2.8 to 3.5 overlaps 3.0


def test_confidence_grows_with_how_far_past_the_level_the_energy_is() -> None:
    z = zone()
    arrive = FACTORY_ARRIVE[5]

    assert z.from_energy(energy(gates=at_gate(5, arrive + 1))).confidence == pytest.approx(0.5, abs=0.01)  # barely over
    z.reset()
    assert z.from_energy(energy(gates=at_gate(5, int(arrive * 1.5)))).confidence == pytest.approx(0.75)
    z.reset()
    assert z.from_energy(energy(gates=at_gate(5, arrive * 5))).confidence == 1.0


def test_an_empty_room_is_surer_the_quieter_it_is() -> None:
    z = zone()

    assert z.from_energy(energy(gates=(0,) * GATES)).confidence == 1.0
    assert z.from_energy(energy(gates=at_gate(5, 200))).confidence == pytest.approx(0.6)  # 0.8 of arrive: half of 1-0.4
    assert z.from_energy(energy(gates=at_gate(5, 250))).confidence == 0.5


def test_a_level_of_zero_counts_any_energy_as_twice_over() -> None:
    z = Ld2420Zone(0, RANGE_METRES, (0,) * GATES, (0,) * GATES)

    quiet = z.from_energy(energy(gates=(0,) * GATES))
    loud = z.from_energy(energy(gates=at_gate(2, 1)))

    assert (quiet.present, quiet.confidence) == (False, 1.0)
    assert (loud.present, loud.confidence) == (True, 1.0)


def test_the_distance_is_given_when_present_flagged_and_inside_the_zone() -> None:
    z = zone(min_m=0.5, max_m=3.0)
    loud = at_gate(2, 60000)

    assert z.from_energy(energy(True, 210, loud)).distance_m == pytest.approx(2.1)
    assert z.from_energy(energy(False, 210, loud)).distance_m is None  # the frame's own flag is clear
    assert z.from_energy(energy(True, 400, loud)).distance_m is None  # beyond the zone
    assert z.from_energy(energy(True, 20, loud)).distance_m is None  # in front of it
    assert z.from_energy(energy(True, 210, (0,) * GATES)).distance_m is None  # nobody by the thresholds


def test_a_short_frame_uses_the_sensor_s_own_flag_unless_the_distance_is_outside_the_zone() -> None:
    z = zone(min_m=0.5, max_m=3.0)

    assert z.from_energy(energy(True, 210)) == Reading(True, 1.0, pytest.approx(2.1))
    assert z.from_energy(energy(True, 500)) == Reading(False, 1.0, None)
    assert z.from_energy(energy(False, 210)) == Reading(False, 1.0, None)


def test_text_lines_give_the_flag_and_the_distance_once_there_is_a_flag() -> None:
    z = zone(min_m=0.5, max_m=3.0)

    assert z.from_text(Ld2420Text("Range 150", distance_cm=150)) is None  # no ON or OFF yet
    assert z.from_text(Ld2420Text("hello")) is None
    assert z.from_text(Ld2420Text("ON", present=True)) == Reading(True, 1.0, pytest.approx(1.5))
    assert z.from_text(Ld2420Text("Range 600", distance_cm=600)) == Reading(False, 1.0, None)  # moved out of the zone
    assert z.from_text(Ld2420Text("Range 100", distance_cm=100)) == Reading(True, 1.0, pytest.approx(1.0))
    assert z.from_text(Ld2420Text("OFF", present=False)) == Reading(False, 1.0, None)


def test_reset_forgets_the_flag_the_distance_and_who_was_there() -> None:
    z = zone()
    z.from_text(Ld2420Text("ON", present=True))
    z.from_energy(energy(gates=at_gate(5, 60000)))

    z.reset()

    assert z.from_text(Ld2420Text("Range 100", distance_cm=100)) is None
    assert z.from_energy(energy(gates=at_gate(5, 201))).present is False  # between stay and arrive: not present yet


# The reader thread, against a fake sensor


class FakeSensor:
    """What is on the other end of the fake port. It answers the commands it is sent, as the real one does, but only at
    its own baud rate (at another one the real sensor is just noise). Tell it what to do with the options.

    `answer_commands` False: ignores them. `refuse_mode`: answers the mode write with a failure. `after_config`: what
    it streams once configuration has ended. `streaming`: what it sends as soon as a port is opened at its baud rate,
    commands or not. `version`: the text its version reply carries. `writes` notes (baud, command) for every command.
    """

    def __init__(
        self,
        baud: int = 115200,
        *,
        answer_commands: bool = True,
        refuse_mode: bool = False,
        after_config: bytes = b"",
        streaming: bytes = b"",
        version: bytes = b"v1.5.4",
    ) -> None:
        self.baud = baud
        self.answer_commands = answer_commands
        self.refuse_mode = refuse_mode
        self.after_config = after_config
        self.streaming = streaming
        self.version = version
        self.writes: list[tuple[int, int]] = []
        self.frames: list[bytes] = []
        self.ports: list[FakePort] = []

    @property
    def current(self) -> "FakePort":
        return self.ports[-1]

    def commands(self) -> list[int]:
        return [command for _, command in self.writes]

    def send(self, data: bytes) -> None:
        """Bytes for the open port to read next."""
        self.current.queue.append(data)

    def answer(self, port: "FakePort", command: int) -> None:
        if not self.answer_commands or port.baud != self.baud:
            return
        if command == CMD_ENABLE_CONFIG:
            port.queue.append(ack_frame(command, 0, u16(2) + u16(64)))
        elif command == CMD_READ_VERSION:
            port.queue.append(ack_frame(command, 0, u16(len(self.version)) + self.version))
        elif command == CMD_WRITE_SYSTEM:
            port.queue.append(ack_frame(command, 1 if self.refuse_mode else 0))
        elif command == CMD_END_CONFIG:
            port.queue.append(ack_frame(command))
            if self.after_config:
                port.queue.append(self.after_config)


class FakePort:
    """A serial port: `read` hands out what is queued and blocks briefly when there is nothing, as a real one does until
    its timeout, so the reader thread does not spin. `queue` may also hold an exception, which a read raises."""

    def __init__(self, sensor: FakeSensor, baud: int) -> None:
        self.sensor = sensor
        self.baud = baud
        self.queue: deque[bytes | Exception] = deque()
        self.closed = False
        if baud == sensor.baud and sensor.streaming:
            self.queue.append(sensor.streaming)

    def read(self, size: int = 1) -> bytes:
        try:
            item = self.queue.popleft()
        except IndexError:
            time.sleep(0.002)
            return b""
        if isinstance(item, Exception):
            raise item
        return item

    def write(self, data: bytes) -> int:
        # One command frame per write: header, length, then the command word.
        assert data[:4] == ACK_HEADER and data[-4:] == ACK_FOOTER, data
        command = int.from_bytes(data[6:8], "little")
        self.sensor.frames.append(data)
        self.sensor.writes.append((self.baud, command))
        self.sensor.answer(self, command)
        return len(data)

    def close(self) -> None:
        self.closed = True


class FakePorts:
    """A port factory for one sensor: every open gives a new port. A queued exception is raised by the next open."""

    def __init__(self, sensor: FakeSensor) -> None:
        self.sensor = sensor
        self.calls: list[tuple[str, int, float]] = []
        self.failures: deque[Exception] = deque()

    def __call__(self, device: str, baud: int, timeout: float) -> FakePort:
        self.calls.append((device, baud, timeout))
        if self.failures:
            raise self.failures.popleft()
        port = FakePort(self.sensor, baud)
        self.sensor.ports.append(port)
        return port

    @property
    def bauds(self) -> list[int]:
        return [baud for _, baud, _ in self.calls]


class Seen:
    """The evidence the reader reported, from its own thread."""

    def __init__(self) -> None:
        self.evidence: list[Evidence] = []
        self.threads: set[str] = set()

    def __call__(self, evidence: Evidence) -> None:
        self.evidence.append(evidence)
        self.threads.add(threading.current_thread().name)

    def healthy(self) -> list[Evidence]:
        return [e for e in self.evidence if e.healthy]

    def unhealthy(self) -> list[Evidence]:
        return [e for e in self.evidence if not e.healthy]


# How long `stop()` may take in these tests: far less than the 30 s a stuck wait would.
STOP_PROMPTLY = 2.0


def wait_until(condition: Callable[[], bool], timeout: float = 5.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if condition():
            return True
        time.sleep(0.002)
    return condition()


def make_reader(
    sensor: FakeSensor, baud: int | None = 115200, ld_zone: Ld2420Zone | None = None, **kwargs: Any
) -> tuple[Ld2420Uart, FakePorts, Seen]:
    kwargs.setdefault("retry", 0.01)
    kwargs.setdefault("silence", 1000.0)
    kwargs.setdefault("ack_timeout", 0.02)
    kwargs.setdefault("baud_wait", 0.02)
    ports = FakePorts(sensor)
    uart = Ld2420Uart("/dev/serial0", baud, ld_zone or zone(), port_factory=ports, **kwargs)
    return uart, ports, Seen()


def warnings_of(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]


LOUD = energy_frame(1, 210, at_gate(5, 5000))
QUIET = energy_frame(0, 0, (0,) * GATES)


def test_start_sets_the_sensor_up_in_energy_mode_and_reports_what_it_sees(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO)
    sensor = FakeSensor(after_config=LOUD)
    uart, ports, seen = make_reader(sensor, clock=lambda: 42.0)

    uart.start(seen)
    try:
        assert wait_until(lambda: seen.evidence != [])
    finally:
        uart.stop()

    assert ports.calls[0] == ("/dev/serial0", 115200, READ_TIMEOUT)
    assert sensor.commands() == [CMD_ENABLE_CONFIG, CMD_READ_VERSION, CMD_WRITE_SYSTEM, CMD_END_CONFIG]
    first = seen.evidence[0]
    assert (first.present, first.healthy, first.at) == (True, True, 42.0)
    assert first.distance_m == pytest.approx(2.1)
    assert first.confidence == 1.0
    assert seen.threads == {"wallcal-ld2420"}
    assert "LD2420 on /dev/serial0 at 115200 baud, firmware v1.5.4" in caplog.text
    assert warnings_of(caplog) == []
    assert sensor.current.closed


def test_the_four_commands_are_all_the_agent_sends() -> None:
    sensor = FakeSensor(after_config=LOUD)
    uart, _, seen = make_reader(sensor)

    uart.start(seen)
    try:
        assert wait_until(lambda: seen.evidence != [])
    finally:
        uart.stop()

    assert sensor.frames == [enable_config(), read_version(), set_mode(MODE_ENERGY), end_config()]


def test_a_missing_firmware_version_is_logged_as_unknown(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO)
    sensor = FakeSensor(after_config=LOUD, version=b"")
    uart, _, seen = make_reader(sensor)

    uart.start(seen)
    try:
        assert wait_until(lambda: seen.evidence != [])
    finally:
        uart.stop()

    assert "firmware unknown" in caplog.text


def test_with_auto_baud_it_tries_the_candidates_until_the_sensor_answers(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO)
    sensor = FakeSensor(baud=256000, after_config=LOUD)
    uart, ports, seen = make_reader(sensor, baud=None)

    uart.start(seen)
    try:
        assert wait_until(lambda: seen.evidence != [])
    finally:
        uart.stop()

    assert ports.bauds == [115200, 256000]
    assert sensor.ports[0].closed  # the wrong baud rate's port was let go
    assert "at 256000 baud" in caplog.text
    assert all(baud == 256000 for baud, _ in sensor.writes[-4:])


def test_a_fixed_baud_is_the_only_one_tried(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO)
    sensor = FakeSensor(baud=115200)  # silent at the rate it is told to use
    uart, ports, seen = make_reader(sensor, baud=9600)

    uart.start(seen)
    try:
        assert wait_until(lambda: any("did not answer at 9600 baud" in m for m in warnings_of(caplog)))
    finally:
        uart.stop()

    assert set(ports.bauds) == {9600}


def test_start_raises_when_the_port_cannot_be_opened() -> None:
    uart, ports, seen = make_reader(FakeSensor())
    ports.failures.append(OSError("No such file or directory: '/dev/serial0'"))

    with pytest.raises(PresenceError, match="No such file"):
        uart.start(seen)
    uart.stop()


def test_start_does_not_wait_for_the_sensor() -> None:
    uart, _, seen = make_reader(FakeSensor(baud=1), baud_wait=30.0, ack_timeout=30.0)

    started = time.monotonic()
    uart.start(seen)
    took = time.monotonic() - started
    stopping = time.monotonic()
    uart.stop()

    assert took < 1.0
    assert time.monotonic() - stopping < STOP_PROMPTLY


def test_a_sensor_heard_at_no_baud_rate_is_one_warning_then_unhealthy_once(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    sensor = FakeSensor(baud=1)
    uart, ports, seen = make_reader(sensor, baud=None)

    uart.start(seen)
    try:
        assert wait_until(lambda: len(ports.calls) > 2 * len(BAUD_CANDIDATES))  # a second round
    finally:
        uart.stop()

    rates = ", ".join(str(baud) for baud in BAUD_CANDIDATES)
    assert [m for m in warnings_of(caplog) if "did not answer" in m] == [
        f"The LD2420 on /dev/serial0 did not answer at {rates} baud; trying again in 0.01 s"
    ]
    assert len(seen.unhealthy()) == 1
    assert seen.unhealthy()[0].present is None and seen.unhealthy()[0].confidence == 0.0
    assert seen.healthy() == []


def test_a_sensor_that_ignores_commands_but_streams_is_read_anyway(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO)
    sensor = FakeSensor(answer_commands=False, streaming=QUIET)
    uart, _, seen = make_reader(sensor)

    uart.start(seen)
    try:
        assert wait_until(lambda: "did not answer commands" in caplog.text)
        sensor.send(LOUD)
        assert wait_until(lambda: any(e.present for e in seen.evidence))
    finally:
        uart.stop()

    assert "LD2420 on /dev/serial0 at 115200 baud did not answer commands; reading what it sends" in caplog.text
    assert CMD_WRITE_SYSTEM not in sensor.commands()
    assert warnings_of(caplog) == []


def test_refused_energy_mode_is_one_warning_and_the_sensor_is_still_read(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO)
    sensor = FakeSensor(refuse_mode=True, after_config=b"ON\r\nRange 150\r\n")
    uart, _, seen = make_reader(sensor)

    uart.start(seen)
    try:
        assert wait_until(lambda: len(seen.evidence) >= 2)
    finally:
        uart.stop()

    warnings = warnings_of(caplog)
    assert len([m for m in warnings if "did not accept energy mode" in m]) == 1
    assert CMD_END_CONFIG in sensor.commands()  # configuration mode is ended all the same
    assert seen.evidence[-1].present is True
    assert seen.evidence[-1].distance_m == pytest.approx(1.5)


def test_text_only_firmware_is_read_and_warned_about_once(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO)
    sensor = FakeSensor(answer_commands=False, streaming=b"OFF\r\n")
    uart, _, seen = make_reader(sensor, ld_zone=zone(min_m=0.5, max_m=3.0))

    uart.start(seen)
    try:
        assert wait_until(lambda: len(seen.evidence) >= 1)
        sensor.send(b"ON\r\nRange 200\r\nRange 800\r\nRange 100\r\nON\r\n")
        assert wait_until(lambda: len(seen.evidence) >= 6)
    finally:
        uart.stop()

    assert [(e.present, e.distance_m) for e in seen.evidence] == [
        (False, None),
        (True, None),  # ON, no distance yet
        (True, pytest.approx(2.0)),
        (False, None),  # Range 800: outside the zone
        (True, pytest.approx(1.0)),
        (True, pytest.approx(1.0)),
    ]
    assert all(e.confidence == 1.0 and e.healthy for e in seen.evidence)
    text_warnings = [m for m in warnings_of(caplog) if "text" in m]
    assert len(text_warnings) == 1
    assert "/dev/serial0" in text_warnings[0]


def test_energy_frames_do_not_trigger_the_text_warning(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO)
    sensor = FakeSensor(after_config=LOUD + b"ON\r\n")
    uart, _, seen = make_reader(sensor)

    uart.start(seen)
    try:
        assert wait_until(lambda: len(seen.evidence) >= 2)
    finally:
        uart.stop()

    assert warnings_of(caplog) == []


def test_text_from_before_the_switch_to_energy_mode_is_not_reported_or_warned_about(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Out of the box the sensor is in normal mode and prints ON and OFF lines, which arrive while it is being set up.
    # Once it has taken energy mode they are out of date, and they say nothing about the firmware.
    caplog.set_level(logging.INFO)
    sensor = FakeSensor(streaming=b"ON\r\nRange 900\r\n", after_config=QUIET)
    uart, _, seen = make_reader(sensor)

    uart.start(seen)
    try:
        assert wait_until(lambda: seen.evidence != [])
    finally:
        uart.stop()

    assert seen.evidence[0].present is False
    assert warnings_of(caplog) == []


def test_the_zone_decides_what_is_reported() -> None:
    far = energy_frame(1, 900, at_gate(12, 60000))
    near = energy_frame(1, 210, at_gate(3, 5000))  # 2.1 m, in gate 3
    sensor = FakeSensor(after_config=far + near)
    uart, _, seen = make_reader(sensor, ld_zone=zone(min_m=0.0, max_m=3.0))

    uart.start(seen)
    try:
        assert wait_until(lambda: len(seen.evidence) >= 2)
    finally:
        uart.stop()

    assert [e.present for e in seen.evidence[:2]] == [False, True]


def test_silence_is_one_warning_and_one_unhealthy_evidence_and_frames_bring_it_back(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.INFO)
    sensor = FakeSensor(after_config=LOUD)
    uart, _, seen = make_reader(sensor, silence=0.05)

    uart.start(seen)
    try:
        assert wait_until(lambda: len(seen.unhealthy()) == 1)
        time.sleep(0.15)  # still quiet: no second warning, no second evidence
        assert len(seen.unhealthy()) == 1
        count = len(seen.healthy())
        sensor.send(QUIET)
        assert wait_until(lambda: len(seen.healthy()) > count)
    finally:
        uart.stop()

    silence_warnings = [m for m in warnings_of(caplog) if "No frames from the LD2420" in m]
    assert len(silence_warnings) == 1
    assert "/dev/serial0" in silence_warnings[0]
    assert "Frames are coming from the LD2420 again" in caplog.text
    assert seen.evidence[-1].healthy and seen.evidence[-1].present is False


def test_a_steady_stream_never_warns_of_silence(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO)
    sensor = FakeSensor(after_config=LOUD)
    uart, _, seen = make_reader(sensor, silence=0.05)

    uart.start(seen)
    try:
        assert wait_until(lambda: len(seen.evidence) >= 1)
        deadline = time.monotonic() + 0.2
        while time.monotonic() < deadline:
            sensor.send(LOUD)
            time.sleep(0.01)
    finally:
        uart.stop()

    assert seen.unhealthy() == []
    assert warnings_of(caplog) == []


def test_replies_and_unknown_text_do_not_count_as_frames(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO)
    sensor = FakeSensor()
    uart, _, seen = make_reader(sensor, silence=0.05)

    uart.start(seen)
    try:
        sensor.send(b"booting\r\n" + ack_frame(0x1234))
        assert wait_until(lambda: len(seen.unhealthy()) == 1)
    finally:
        uart.stop()

    assert seen.healthy() == []


def test_a_port_failure_is_one_warning_and_a_reopen_with_full_setup(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO)
    sensor = FakeSensor(after_config=LOUD)
    uart, _, seen = make_reader(sensor)

    uart.start(seen)
    try:
        assert wait_until(lambda: len(seen.healthy()) >= 1)
        sensor.send(b"")
        sensor.current.queue.append(OSError("device disconnected"))
        assert wait_until(lambda: len(sensor.ports) == 2 and len(seen.healthy()) >= 2)
    finally:
        uart.stop()

    assert len(seen.unhealthy()) == 1
    assert sensor.commands() == [CMD_ENABLE_CONFIG, CMD_READ_VERSION, CMD_WRITE_SYSTEM, CMD_END_CONFIG] * 2
    assert sensor.ports[0].closed
    warnings = warnings_of(caplog)
    assert warnings == ["Lost the LD2420 on /dev/serial0: device disconnected; trying again in 0.01 s"]
    assert "Reading the LD2420 on /dev/serial0 again" in caplog.text
    # The evidence order: healthy, unhealthy (once, on the way down), healthy again.
    assert [e.healthy for e in seen.evidence][:3] == [True, False, True]


def test_the_zone_starts_afresh_when_the_port_is_reopened() -> None:
    # Between the stay and the arrive level: someone who was there stays, but nobody new arrives.
    between = energy_frame(1, 210, at_gate(5, 220))
    sensor = FakeSensor(after_config=LOUD + between)
    uart, _, seen = make_reader(sensor)

    uart.start(seen)
    try:
        assert wait_until(lambda: len(seen.evidence) >= 2)
        sensor.current.queue.append(OSError("gone"))
        sensor.after_config = between
        assert wait_until(lambda: len(seen.evidence) >= 4)
    finally:
        uart.stop()

    assert [e.present for e in seen.evidence if e.healthy] == [True, True, False]


def test_a_port_that_stays_broken_warns_once_and_then_logs_at_debug(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    sensor = FakeSensor(after_config=LOUD)
    uart, ports, seen = make_reader(sensor)

    uart.start(seen)
    try:
        assert wait_until(lambda: len(seen.healthy()) >= 1)
        ports.failures.extend(OSError("No such file") for _ in range(4))
        sensor.current.queue.append(OSError("device disconnected"))
        assert wait_until(lambda: not ports.failures and len(seen.healthy()) >= 2)
    finally:
        uart.stop()

    warnings = warnings_of(caplog)
    assert len([m for m in warnings if "Lost the LD2420" in m]) == 1
    assert len([m for m in warnings if "Could not open /dev/serial0: No such file" in m]) == 1
    assert len([r for r in caplog.records if r.levelno == logging.DEBUG and "No such file" in r.getMessage()]) == 3
    assert len(seen.unhealthy()) == 1


def test_a_write_that_fails_during_setup_is_a_failure_too(
    caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    caplog.set_level(logging.INFO)
    sensor = FakeSensor(after_config=LOUD)
    uart, _, seen = make_reader(sensor)
    original = FakePort.write
    broken = {"left": 1}

    def write(self: FakePort, data: bytes) -> int:
        if broken["left"] > 0:
            broken["left"] -= 1
            raise OSError("write failed")
        return original(self, data)

    monkeypatch.setattr(FakePort, "write", write)
    uart.start(seen)
    try:
        assert wait_until(lambda: len(seen.healthy()) >= 1)
    finally:
        uart.stop()

    assert warnings_of(caplog) == ["Lost the LD2420 on /dev/serial0: write failed; trying again in 0.01 s"]
    assert len(seen.unhealthy()) == 1


def test_a_failing_evidence_handler_does_not_stop_the_reader(caplog: pytest.LogCaptureFixture) -> None:
    sensor = FakeSensor(after_config=LOUD)
    uart, _, _ = make_reader(sensor)
    calls: list[Evidence] = []

    def handler(evidence: Evidence) -> None:
        calls.append(evidence)
        raise RuntimeError("boom")

    uart.start(handler)
    try:
        assert wait_until(lambda: len(calls) >= 1)
        sensor.send(LOUD)
        assert wait_until(lambda: len(calls) >= 2)
    finally:
        uart.stop()

    assert len(sensor.ports) == 1


def test_stop_is_prompt_even_in_the_middle_of_setup() -> None:
    sensor = FakeSensor(baud=1)
    uart, _, seen = make_reader(sensor, baud=None, baud_wait=30.0)
    uart.start(seen)
    assert wait_until(lambda: any(sensor.ports))  # the port is open, and setup is waiting for the sensor

    started = time.monotonic()
    uart.stop()

    assert time.monotonic() - started < STOP_PROMPTLY
    assert all(port.closed for port in sensor.ports)


def test_stop_is_prompt_while_waiting_to_retry() -> None:
    sensor = FakeSensor(baud=1)
    uart, _, seen = make_reader(sensor, baud=9600, retry=60.0)
    uart.start(seen)
    assert wait_until(lambda: len(seen.unhealthy()) == 1)  # setup failed; now it waits a minute

    started = time.monotonic()
    uart.stop()

    assert time.monotonic() - started < STOP_PROMPTLY
    assert all(port.closed for port in sensor.ports)


def test_stop_is_safe_before_start_and_twice() -> None:
    uart, _, seen = make_reader(FakeSensor(after_config=LOUD))

    uart.stop()
    uart.start(seen)
    uart.stop()
    uart.stop()


def test_it_can_be_started_again_after_stop() -> None:
    sensor = FakeSensor(after_config=LOUD)
    uart, _, seen = make_reader(sensor)

    uart.start(seen)
    assert wait_until(lambda: len(seen.evidence) >= 1)
    uart.stop()
    count = len(seen.evidence)
    uart.start(seen)
    try:
        assert wait_until(lambda: len(seen.evidence) > count)
    finally:
        uart.stop()

    assert len(sensor.ports) == 2


# The raw-frame hook


def test_every_energy_frame_reaches_the_frame_hook_with_its_gates_on_the_reader_thread() -> None:
    first, second = at_gate(3, 700), at_gate(9, 55)
    sensor = FakeSensor(after_config=energy_frame(1, 210, first) + energy_frame(0, 0, second) + b"ON\r\n")
    frames: list[tuple[Ld2420Energy, float, str]] = []

    def on_frame(frame: Ld2420Energy, at: float) -> None:
        frames.append((frame, at, threading.current_thread().name))

    uart, _, seen = make_reader(sensor, on_frame=on_frame, clock=lambda: 42.0)

    uart.start(seen)
    try:
        assert wait_until(lambda: len(frames) >= 2 and len(seen.evidence) >= 3)
    finally:
        uart.stop()

    assert [frame.gates for frame, _, _ in frames[:2]] == [first, second]
    assert [(frame.present, frame.distance_cm) for frame, _, _ in frames[:2]] == [(True, 210), (False, 0)]
    assert {at for _, at, _ in frames} == {42.0}
    assert {name for _, _, name in frames} == {"wallcal-ld2420"}
    assert {e.at for e in seen.evidence} == {42.0}


def test_a_failing_frame_hook_is_logged_and_does_not_stop_the_evidence(caplog: pytest.LogCaptureFixture) -> None:
    calls: list[int] = []

    def on_frame(frame: Ld2420Energy, at: float) -> None:
        calls.append(1)
        raise RuntimeError("hook broke")

    sensor = FakeSensor(after_config=LOUD + LOUD + LOUD)
    uart, _, seen = make_reader(sensor, on_frame=on_frame)

    uart.start(seen)
    try:
        assert wait_until(lambda: len(seen.evidence) >= 3)
    finally:
        uart.stop()

    assert len(calls) >= 3
    assert caplog.text.count("The LD2420 frame handler failed") >= 3
    assert "hook broke" in caplog.text
    assert all(e.present for e in seen.evidence)
