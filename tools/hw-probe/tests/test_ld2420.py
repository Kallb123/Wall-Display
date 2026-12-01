import argparse
import queue
import threading
import time
from collections import deque
from collections.abc import Callable
from typing import Any

import pytest

from hw_probe import ld2420
from hw_probe.agent_code import AgentCodeMissing
from hw_probe.context import Context
from hw_probe.ld2420 import Event, Reader, Sample
from hw_probe.ld2420_protocol import (
    CMD_ENABLE_CONFIG,
    CMD_END_CONFIG,
    CMD_READ_ABD,
    CMD_READ_SYSTEM,
    CMD_READ_VERSION,
    CMD_WRITE_SYSTEM,
    GATES,
    MODE_ENERGY,
    MODE_NORMAL,
    Ld2420Ack,
    Ld2420Energy,
    Ld2420Parser,
    Ld2420Text,
)
from hw_probe.report import Status

from .fakes import FakeClock, ScriptedPrompter
from .test_ld2420_protocol import ack_frame, energy_data, energy_frame, u16, u32

# What the sim sensor says its thresholds are.
MOVE = tuple(800 + 100 * gate for gate in range(GATES))
STILL = tuple(500 + 50 * gate for gate in range(GATES))
REGISTERS = {0x0000: 0, 0x0001: 15, 0x0004: 5}
REGISTERS.update({0x10 + gate: MOVE[gate] for gate in range(GATES)})
REGISTERS.update({0x20 + gate: STILL[gate] for gate in range(GATES)})
QUIET = tuple(100 for _ in range(GATES))


def gate_distance(gate: int, metres: float = 0.7) -> int:
    """The distance (cm) a sensor with gates `metres` deep reports for someone in the middle of `gate`."""
    return round(metres * 100 * (gate + 0.5))


def person_at(gate: int, energy: int = 8000, metres: float = 0.7) -> bytes:
    gates = tuple(energy if index == gate else 100 for index in range(GATES))
    return energy_frame(energy_data(1, gate_distance(gate, metres), gates))


class SimPort:
    """A serial port that never blocks. `read` returns what was fed in, and `write` records the command and answers
    it as the sensor would, unless this port is at the wrong speed (`responsive=False`), when it says nothing (or only
    `noise`)."""

    def __init__(
        self,
        sim: "Sim",
        *,
        responsive: bool = True,
        deaf: bool = False,
        noise: bytes = b"",
        mode: int = MODE_NORMAL,
        version: bytes = b"v1.5.4",
        silent: set[int] | None = None,
        refuse: set[int] | None = None,
        registers: dict[int, int] | None = None,
        streams: dict[int, Callable[[float], bytes | None]] | None = None,
    ) -> None:
        self.sim = sim
        self.chunks: deque[bytes] = deque()
        self.written: list[bytes] = []
        self.closed = False
        self.broken = False
        self.responsive = responsive
        self.deaf = deaf
        self.noise = noise
        self.mode = mode
        self.version = version
        self.silent = silent or set()
        self.refuse = refuse or set()
        self.registers = REGISTERS if registers is None else registers
        self.streams = streams or {}
        self.in_config = False
        self.mode_writes: list[int] = []
        self._counter = Ld2420Parser()

    def feed(self, data: bytes) -> None:
        if not self.broken:
            self.sim.fed += len(self._counter.feed(data))
        self.chunks.append(data)

    def read(self, size: int) -> bytes:
        if self.broken:
            raise OSError("device disconnected")
        try:
            return self.chunks.popleft()
        except IndexError:
            time.sleep(0.001)
            return b""

    def write(self, data: bytes) -> int:
        self.written.append(bytes(data))
        if self.broken:
            raise OSError("device disconnected")
        if not self.responsive:
            if self.noise:
                self.feed(self.noise)
            return len(data)
        if self.deaf:
            return len(data)
        command = data[6] | data[7] << 8
        if command in self.silent:
            return len(data)
        value = data[8:-4]
        status = 1 if command in self.refuse else 0
        body = b""
        if command == CMD_ENABLE_CONFIG:
            self.in_config = True
            body = u16(2) + u16(256)
        elif command == CMD_READ_VERSION:
            body = u16(len(self.version)) + self.version
        elif command == CMD_READ_SYSTEM:
            body = u32(self.mode)
        elif command == CMD_READ_ABD:
            asked = [value[index] | value[index + 1] << 8 for index in range(0, len(value), 2)]
            body = b"".join(u32(self.registers.get(register, 0)) for register in asked)
        elif command == CMD_WRITE_SYSTEM:
            self.mode_writes.append(int.from_bytes(value[2:6], "little"))
            if status == 0:
                self.mode = self.mode_writes[-1]
        elif command == CMD_END_CONFIG:
            self.in_config = False
        self.feed(ack_frame(command, status, body))
        return len(data)

    def close(self) -> None:
        self.closed = True

    def stream_bytes(self, t: float) -> bytes | None:
        """What the sensor sends unprompted `t` seconds in: nothing while it is in configuration mode."""
        if not self.responsive or self.in_config:
            return None
        stream = self.streams.get(self.mode)
        return stream(t) if stream else None

    def commands(self) -> list[int]:
        return [frame[6] | frame[7] << 8 for frame in self.written]


class Sim:
    """Plays a timeline against the fake clock. The probe's wait asks it for the next event: anything already queued
    first, then an item the reader is about to deliver, then the next thing on the timeline, otherwise time just
    passes. Frames go through the probe's real reader thread."""

    def __init__(self, clock: FakeClock) -> None:
        self.clock = clock
        self.ports: list[SimPort] = []
        # How many items were fed to ports, and how many events the probe has been given: the difference is what the
        # readers are about to put on the queue.
        self.fed = 0
        self.delivered = 0
        self.timeline: list[tuple[float, str, Any]] = []
        self.phase = "idle"

    def port(self, **options: Any) -> SimPort:
        port = SimPort(self, **options)
        self.ports.append(port)
        return port

    def stream(self, port: SimPort, period: float = 0.5, count: int = 400) -> None:
        """The port's unprompted frames, every `period` seconds from now, as long as it is sending any."""
        start = self.clock.now
        self.timeline += [(start + index * period, "stream", (port, start)) for index in range(count)]
        self.timeline.sort(key=lambda item: item[0])

    def frame(self, at: float, port: SimPort, data: bytes) -> None:
        self.timeline.append((at, "bytes", (port, data)))
        self.timeline.sort(key=lambda item: item[0])

    def unplug(self, at: float, port: SimPort) -> None:
        self.timeline.append((at, "unplug", port))
        self.timeline.sort(key=lambda item: item[0])

    def get_event(self, events: "queue.Queue[Event]", timeout: float) -> Event | None:
        while True:
            if not events.empty():
                self.delivered += 1
                return events.get_nowait()
            if self.fed > self.delivered:
                self.delivered += 1
                return events.get(timeout=5)
            if self.timeline and self.timeline[0][0] <= self.clock.now + timeout:
                at, kind, value = self.timeline[0]
                data: bytes | None = None
                if kind == "stream":
                    data = value[0].stream_bytes(at - value[1])
                    if data is None:
                        # Nothing is sent now: that moment passes without the clock moving to it.
                        self.timeline.pop(0)
                        continue
                self.timeline.pop(0)
                self.clock.now = max(self.clock.now, at)
                if kind == "stream":
                    value[0].feed(data)
                elif kind == "bytes":
                    value[0].feed(value[1])
                else:
                    value.broken = True
                    self.fed += 1
                continue
            self.clock.now += timeout
            return None


class PhasePrompter(ScriptedPrompter):
    """Moves the sim through its phases as the guided steps begin: empty, walking, still."""

    def __init__(self, sim: Sim, phases: list[str], **options: Any) -> None:
        super().__init__(**options)
        self.sim = sim
        self.phases = phases

    def pause(self, message: str) -> None:
        super().pause(message)
        self.sim.phase = self.phases[len(self.pauses) - 1]


def scenario_stream(sim: Sim, metres: float = 0.7, noisy_gate: int | None = None) -> Callable[[float], bytes]:
    """Energy frames for an empty room, then someone walking, then sitting with one short dropout."""
    counter = {"walking": 0, "still": 0}

    def stream(t: float) -> bytes:
        if sim.phase == "walking":
            counter["walking"] += 1
            return person_at(1 + counter["walking"] % 6, metres=metres)
        if sim.phase == "still":
            counter["still"] += 1
            if counter["still"] in (4, 5):
                return energy_frame(energy_data(0, 0, QUIET))
            return person_at(2, 6000, metres)
        gates = list(QUIET)
        if noisy_gate is not None:
            gates[noisy_gate] = 900 + 10 * (int(t) % 3)
        return energy_frame(energy_data(0, 0, tuple(gates)))

    return stream


def parse(*argv: str) -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    ld2420.add_arguments(parser)
    return parser.parse_args(argv)


def run_probe(ctx: Context, *argv: str, sim: Sim | None = None, ports: dict[int, SimPort] | None = None):
    opened: list[int] = []

    def open_port(device: str, baud: int, timeout: float) -> SimPort:
        opened.append(baud)
        assert ports is not None
        return ports[baud]

    section = ld2420.run(parse(*argv), ctx, open_port=open_port, get_event=sim.get_event if sim else ld2420.wait_event)
    return section, opened


def checks(section) -> dict[str, tuple[Status, str]]:
    return {check.name: (check.status, check.detail) for check in section.checks}


def table(section, title: str):
    return next(table for table in section.tables if table.title == title)


FAST = ("--baseline-seconds", "9", "--step-seconds", "6", "--seconds", "4")
PHASES = ["empty", "walking", "still"]


def setup_scenario(clock: FakeClock, **options: Any) -> tuple[Sim, SimPort]:
    """A sensor at 115200 baud that streams the scenario in energy mode."""
    sim = Sim(clock)
    port = sim.port(streams={MODE_ENERGY: scenario_stream(sim, **options)})
    sim.stream(port)
    return sim, port


# --- The analysis ---


def test_a_gate_is_labelled_with_its_distances():
    assert ld2420.gate_label(0, 0.7) == "0.00-0.70 m"
    assert ld2420.gate_label(3, 0.7) == "2.10-2.80 m"
    assert ld2420.gate_label(2, 0.5) == "1.00-1.50 m"


def test_levels_are_on_a_log_scale_up_to_a_sixteen_bit_number():
    levels = [ld2420.gate_level(energy) for energy in (0, 1, 10, 100, 1000, 10000, 65535, 100000)]
    assert levels[0] == " "
    assert levels[1] == "▁"
    assert levels[-2] == levels[-1] == "█"
    assert levels == sorted(levels, key=" ▁▂▃▄▅▆▇█".index)
    assert len(set(levels)) >= 6


def test_a_bar_has_a_character_for_each_gate():
    assert ld2420.gate_bar([0, 1, 65535]) == " ▁█"
    assert len(ld2420.gate_bar(QUIET)) == GATES


def test_gates_at_or_above_their_threshold_are_marked():
    energies = [0, 5000, 65535, 65535, 10, 900]
    thresholds = [100, 100, 100, 100, 100, 900]
    assert ld2420.gates_over(energies, thresholds) == [1, 2, 3, 5]
    level = ld2420.gate_level
    assert (
        ld2420.gate_bar(energies, thresholds)
        == f" [{level(5000)}{level(65535)}{level(65535)}]{level(10)}[{level(900)}]"
    )
    assert ld2420.gate_bar(energies, None) == "".join(level(energy) for energy in energies)


def test_a_quiet_gate_is_not_over_an_unset_threshold():
    assert ld2420.gates_over([0, 0, 3], [0, 0, 0]) == [2]
    assert ld2420.gates_over([5], None) == []
    assert ld2420.gates_over([5, 5], [1]) == [0]


def test_a_live_line_shows_state_distance_bar_and_how_many_gates_are_over():
    sample = Sample(0.0, True, 210, (0, 5000, 65535, 20))
    line = ld2420.format_live_line(sample, [100, 100, 100, 100])
    assert line == f"ON   2.10 m   [{ld2420.gate_level(5000)}█]{ld2420.gate_level(20)}  2 gates over"
    assert ld2420.format_live_line(Sample(0.0, False, 0, (1, 2)), None) == "OFF       -  ▁▁"
    assert ld2420.format_live_line(Sample(0.0, True, 45, ()), None) == "ON   0.45 m"
    assert ld2420.format_live_line(Sample(0.0, True, 45, (900,)), [10]).endswith("1 gate over")


def test_peaks_and_percentiles_per_gate():
    samples = [Sample(0, False, 0, (1, 50, 3)), Sample(1, False, 0, (9, 20, 3)), Sample(2, False, 0, ())]
    assert ld2420.peak_gates(samples) == [9, 50, 3]
    assert ld2420.peak_gates([]) == []
    spikes = [Sample(i, False, 0, (1 if i != 7 else 1000,)) for i in range(20)]
    assert ld2420.peak_gates(spikes) == [1000]
    assert ld2420.percentile_gates(spikes, 95) == [1]
    assert ld2420.percentile_gates(spikes, 100) == [1000]
    assert ld2420.percentile_gates([], 95) == []


def test_the_nearest_and_farthest_distance_with_someone_there():
    samples = [
        Sample(0, False, 300, ()),
        Sample(1, True, 250, ()),
        Sample(2, True, 80, ()),
        Sample(3, True, 0, ()),
        Sample(4, True, None, ()),
        Sample(5, True, 400, ()),
    ]
    assert ld2420.distance_range(samples) == (80, 400)
    assert ld2420.distance_range([Sample(0, False, 300, ())]) is None


def test_presence_gaps_after_the_first_sighting():
    def samples(*present: bool) -> list[Sample]:
        return [Sample(float(index), value, 100, ()) for index, value in enumerate(present)]

    assert ld2420.presence_gaps(samples(False, False, False), 3) == []
    assert ld2420.presence_gaps(samples(True, True, True), 3) == []
    assert ld2420.presence_gaps(samples(False, True, False, False, True, True, False), 7) == [2.0, 1.0]
    assert ld2420.presence_gaps([], 3) == []


def test_frame_rate_needs_two_frames():
    assert ld2420.frame_rate([0.0, 0.1, 0.2, 0.3]) == pytest.approx(10)
    assert ld2420.frame_rate([1.0]) is None
    assert ld2420.frame_rate([2.0, 2.0]) is None


@pytest.mark.parametrize(
    ("peaks", "margin", "arrive", "stay"),
    [
        ([0], 1.25, [2], [1]),
        ([10], 1.25, [20], [13]),
        ([80], 1.25, [150], [100]),
        ([12345], 1.25, [24000], [16000]),
        ([20000], 1.25, [38000], [25000]),
        ([65535], 1.25, [130000], [82000]),
        ([100], 1.0, [160], [101]),
        ([1000, 0, 5], 1.5, [2300, 2, 12], [1500, 1, 8]),
    ],
)
def test_suggested_thresholds(peaks, margin, arrive, stay):
    assert ld2420.suggest_thresholds(peaks, margin) == (arrive, stay)


def test_a_suggested_threshold_is_always_above_the_peak_and_arrive_above_stay():
    peaks = [*range(0, 300), 999, 1000, 4999, 5000, 12345, 65535]
    for margin in (1.0, 1.25, 2.0):
        arrive, stay = ld2420.suggest_thresholds(peaks, margin)
        assert all(level > peak for level, peak in zip(stay, peaks, strict=True))
        assert all(top > level for top, level in zip(arrive, stay, strict=True))


def test_no_peaks_give_no_thresholds():
    assert ld2420.suggest_thresholds([]) == ([], [])


def sized(gate: int, metres: float, strong: int = 5000, weak: int = 100) -> Sample:
    gates = tuple(strong if index == gate else weak for index in range(GATES))
    return Sample(0.0, True, gate_distance(gate, metres), gates)


def test_the_gate_size_is_the_median_distance_per_gate_middle():
    samples = [sized(gate, 0.7) for gate in (1, 2, 3, 4, 5, 6)]
    size = ld2420.estimate_gate_size(samples)
    assert size.frames == 6
    assert size.metres == pytest.approx(0.7, abs=0.01)
    other = ld2420.estimate_gate_size([sized(gate, 1.0) for gate in (1, 2, 3, 4, 5, 6)])
    assert other.metres == pytest.approx(1.0, abs=0.01)


def test_the_gate_size_ignores_frames_without_a_clear_strongest_gate_or_anyone_there():
    unclear = Sample(0.0, True, 150, tuple(1000 if gate in (1, 2) else 10 for gate in range(GATES)))
    absent = Sample(0.0, False, 150, tuple(5000 if gate == 2 else 10 for gate in range(GATES)))
    no_distance = Sample(0.0, True, 0, tuple(5000 if gate == 2 else 10 for gate in range(GATES)))
    silent = Sample(0.0, True, 150, (0,) * GATES)
    size = ld2420.estimate_gate_size([unclear, absent, no_distance, silent, *[sized(2, 0.7)] * 5])
    assert size.frames == 5


def test_the_gate_size_needs_enough_frames():
    assert ld2420.estimate_gate_size([sized(2, 0.7)] * 4) == ld2420.GateSize(None, 4)
    assert ld2420.estimate_gate_size([]) == ld2420.GateSize(None, 0)


def test_the_gate_size_agrees_within_a_quarter():
    assert ld2420.gate_size_agrees(0.7, 0.7)
    assert ld2420.gate_size_agrees(0.85, 0.7)
    assert not ld2420.gate_size_agrees(1.0, 0.7)
    assert not ld2420.gate_size_agrees(0.4, 0.7)


def test_frames_are_filed_by_kind_header_and_length():
    energy = Ld2420Energy(True, 210, (1,) * GATES, 35, bytes(range(35)))
    assert ld2420.layout_of(energy) == (("energy", "F4F3F2F1", "35"), bytes(range(24)).hex().upper() + "...")
    version = Ld2420Ack(CMD_READ_VERSION, 0, b"\x06\x00v1.5.4", b"\x00\x01\x00\x00\x06\x00v1.5.4")
    key, example = ld2420.layout_of(version)
    assert key == ("ack 0000", "FDFCFBFA", "12")
    assert example == "00010000060076312E352E34"
    assert ld2420.layout_of(Ld2420Text("ON", present=True, raw=b"ON")) == (("text ON", "-", "-"), "'ON'")
    assert ld2420.layout_of(Ld2420Text("Range 5", distance_cm=5, raw=b"Range 5"))[0][0] == "text Range"
    assert ld2420.layout_of(Ld2420Text("boot", raw=b"boot"))[0][0] == "text other"


def test_baud_candidates_and_parsing():
    assert ld2420.baud_candidates("auto") == (115200, 256000, 57600, 230400, 460800, 9600)
    assert ld2420.baud_candidates(38400) == (38400,)
    assert ld2420.parse_baud("auto") == "auto"
    assert ld2420.parse_baud("AUTO") == "auto"
    assert ld2420.parse_baud("256000") == 256000
    for bad in ("fast", "0", "-5"):
        with pytest.raises(argparse.ArgumentTypeError):
            ld2420.parse_baud(bad)


def test_the_options_have_the_documented_defaults():
    args = parse()
    assert (args.device, args.baud, args.step_seconds, args.baseline_seconds) == ("/dev/serial0", "auto", 20, 30)
    assert (args.seconds, args.gate_metres, args.margin) == (120, 0.7, 1.25)
    assert parse("--baud", "256000").baud == 256000


# --- The reader ---


def test_the_reader_puts_parsed_items_on_the_queue_with_the_time_they_arrived(clock):
    port = SimPort(Sim(clock))
    events: queue.Queue[Event] = queue.Queue()
    reader = Reader(port, events.put, lambda: 42.0)
    port.feed(energy_frame() + ack_frame(CMD_ENABLE_CONFIG) + b"ON\r\n")
    reader.start()
    try:
        items = [events.get(timeout=5) for _ in range(3)]
    finally:
        reader.stop()
    assert [(event.kind, event.at) for event in items] == [("frame", 42.0)] * 3
    assert [type(event.value) for event in items] == [Ld2420Energy, Ld2420Ack, Ld2420Text]


def test_the_reader_says_so_when_the_port_fails_and_stops(clock):
    port = SimPort(Sim(clock))
    port.broken = True
    events: queue.Queue[Event] = queue.Queue()
    reader = Reader(port, events.put, lambda: 7.0)
    reader.start()
    event = events.get(timeout=5)
    reader.stop()
    assert (event.kind, event.at, event.value) == ("lost", 7.0, "device disconnected")


def test_the_reader_stops_when_asked(clock):
    reader = Reader(SimPort(Sim(clock)), queue.Queue().put, lambda: 0.0)
    reader.start()
    reader.stop()
    assert threading.active_count() >= 1
    assert not reader._thread.is_alive()


def test_wait_event_gives_none_on_a_timeout():
    events: queue.Queue[Event] = queue.Queue()
    assert ld2420.wait_event(events, 0) is None
    events.put(Event("frame", 1.0, "x"))
    assert ld2420.wait_event(events, 0).value == "x"


# --- Before the port is opened ---


def never_opened(device: str, baud: int, timeout: float):
    raise AssertionError("the port must not be opened")


def test_wiring_on_five_volts_fails_and_the_port_is_not_opened(ctx):
    ctx.prompter = ScriptedPrompter(yes_no=[False])
    section = ld2420.run(parse(), ctx, open_port=never_opened)
    status, detail = checks(section)["Wiring"]
    assert status is Status.FAIL
    assert "5 V" in detail
    assert "pin 1 or 17" in detail
    assert "3.3 V" in section.notes[-1]
    assert any(note.startswith("Wiring: the LD2420's 3V3 to the Pi's 3.3 V") for note in section.notes)
    assert section.failed
    assert "3V3" in ctx.prompter.questions[0]
    assert list(checks(section)) == ["Wiring"]


def test_a_confirmed_wiring_is_a_pass(ctx, clock):
    sim, port = setup_scenario(clock)
    ctx.prompter = PhasePrompter(sim, PHASES, yes_no=[True])
    section, _ = run_probe(ctx, *FAST, sim=sim, ports={115200: port})
    assert checks(section)["Wiring"] == (Status.PASS, "3V3 is on the Pi's 3.3 V")


def test_nobody_to_ask_skips_the_wiring_check_with_a_note_and_carries_on(ctx, clock):
    sim, port = setup_scenario(clock)
    ctx.prompter = ScriptedPrompter(interactive=False)
    section, opened = run_probe(ctx, "--seconds", "2", sim=sim, ports={115200: port})
    status, detail = checks(section)["Wiring"]
    assert status is Status.SKIP
    assert "not confirmed" in detail
    assert any("takes 3.3 V, not 5 V" in note for note in section.notes)
    assert any(note.startswith("Wiring: ") for note in section.notes)
    assert opened == [115200]


def test_a_missing_agent_is_a_failed_check(ctx, monkeypatch):
    def missing() -> None:
        raise AgentCodeMissing("not here")

    monkeypatch.setattr(ld2420, "ensure_agent_code", missing)
    ctx.prompter = ScriptedPrompter(yes_no=[True])
    section = ld2420.run(parse(), ctx, open_port=never_opened)
    assert checks(section)["Pi agent code"] == (Status.FAIL, "not here")


def test_options_that_make_no_sense_are_refused(ctx):
    for argv in (("--margin", "0.5"), ("--gate-metres", "0")):
        section = ld2420.run(parse(*argv), ctx, open_port=never_opened)
        assert checks(section)["Options"][0] is Status.FAIL


def test_a_port_that_cannot_be_opened_fails_with_hints(ctx):
    def broken(device: str, baud: int, timeout: float):
        raise OSError(f"could not open port {device}")

    ctx.prompter = ScriptedPrompter(yes_no=[True])
    section = ld2420.run(parse(), ctx, open_port=broken)
    status, detail = checks(section)["UART port"]
    assert status is Status.FAIL
    assert "/dev/serial0" in detail
    assert "GPIO15" in section.notes[-1]
    assert "dialout" in section.notes[-1]
    assert "3.3 V" in section.notes[-1]


def test_a_missing_serial_library_gets_its_apt_line(ctx):
    def broken(device: str, baud: int, timeout: float):
        raise ModuleNotFoundError("No module named 'serial'")

    ctx.prompter = ScriptedPrompter(yes_no=[True])
    section = ld2420.run(parse(), ctx, open_port=broken)
    assert section.notes[-1].startswith("sudo apt install python3-serial. ")


# --- Finding the baud rate ---


def test_auto_baud_tries_the_rates_in_order_and_picks_the_second(ctx, clock):
    sim = Sim(clock)
    wrong = sim.port(responsive=False, noise=b"hello garbage\r\n\x80\x81\n")
    right = sim.port(streams={MODE_ENERGY: lambda t: person_at(3)})
    sim.stream(right)
    ctx.prompter = ScriptedPrompter(interactive=False)
    start = clock.now
    section, opened = run_probe(ctx, "--seconds", "2", sim=sim, ports={115200: wrong, 256000: right})

    assert opened == [115200, 256000]
    assert section.fact_value("Baud") == "256000"
    assert checks(section)["UART port"] == (Status.PASS, "/dev/serial0 at 256000 baud")
    # The wrong rate was sent the command twice, then let go.
    assert wrong.commands() == [CMD_ENABLE_CONFIG] * 2
    assert wrong.closed
    assert right.closed
    # Nothing the wrong rate said (an unknown text line is not evidence) reached the results.
    assert all(key[0] != "text other" for key in section_layouts(section))
    assert clock.now >= start + 2 * ld2420.BAUD_WAIT_SECONDS


def section_layouts(section) -> list[tuple[str, str, str]]:
    return [(row[0], row[1], row[2]) for row in table(section, "Frames seen").rows]


def test_a_fixed_baud_is_the_only_one_tried(ctx, clock):
    sim, port = setup_scenario(clock)
    ctx.prompter = ScriptedPrompter(interactive=False)
    section, opened = run_probe(ctx, "--baud", "9600", "--seconds", "1", sim=sim, ports={9600: port})
    assert opened == [9600]
    assert section.fact_value("Baud") == "9600"


def test_no_rate_answering_fails_listing_them_and_leaves_the_sensor_alone(ctx, clock):
    sim = Sim(clock)
    silent = {baud: sim.port(responsive=False) for baud in ld2420.BAUD_CANDIDATES}
    ctx.prompter = ScriptedPrompter(interactive=False)
    section, opened = run_probe(ctx, sim=sim, ports=silent)
    status, detail = checks(section)["Baud rate"]
    assert status is Status.FAIL
    assert detail == "the sensor did not answer at 115200, 256000, 57600, 230400, 460800, 9600 baud"
    assert opened == list(ld2420.BAUD_CANDIDATES)
    assert all(port.closed for port in silent.values())
    assert all(port.commands() == [CMD_ENABLE_CONFIG] * 2 for port in silent.values())
    assert any("GPIO15" in note for note in section.notes)
    assert not section.tables


def test_a_fixed_baud_that_does_not_answer_says_so(ctx, clock):
    sim = Sim(clock)
    port = sim.port(responsive=False)
    ctx.prompter = ScriptedPrompter(interactive=False)
    section, _ = run_probe(ctx, "--baud", "9600", sim=sim, ports={9600: port})
    assert checks(section)["Baud rate"] == (Status.FAIL, "the sensor did not answer at 9600 baud")


def test_a_sensor_already_streaming_is_found_by_its_frames_even_if_it_ignores_commands(ctx, clock):
    sim = Sim(clock)
    port = sim.port(deaf=True, mode=MODE_ENERGY, streams={MODE_ENERGY: lambda t: person_at(2)})
    sim.stream(port)
    ctx.prompter = ScriptedPrompter(interactive=False)
    section, opened = run_probe(ctx, "--seconds", "2", sim=sim, ports={115200: port})

    assert opened == [115200]
    found = checks(section)
    assert found["UART port"][0] is Status.PASS
    assert found["Configuration mode"][0] is Status.FAIL
    assert found["Energy frames"][0] is Status.PASS
    assert port.mode_writes == []
    # The sensor was never put in configuration mode as far as the probe knows, so nothing is sent on the way out
    # beyond the enable-configuration commands.
    assert set(port.commands()) == {CMD_ENABLE_CONFIG}


def test_a_sensor_that_only_sends_text_is_found_too(ctx, clock):
    sim = Sim(clock)
    port = sim.port(deaf=True, streams={MODE_NORMAL: lambda t: b"ON\r\nRange 120\r\n"})
    sim.stream(port)
    ctx.prompter = ScriptedPrompter(interactive=False)
    section, _ = run_probe(ctx, "--seconds", "2", sim=sim, ports={115200: port})
    assert checks(section)["UART port"][0] is Status.PASS
    assert checks(section)["Text lines"][0] is Status.INFO


# --- A whole run ---


def test_a_whole_guided_run(ctx, clock, out):
    sim, port = setup_scenario(clock, noisy_gate=3)
    ctx.prompter = PhasePrompter(sim, PHASES, yes_no=[True])
    section, opened = run_probe(ctx, *FAST, sim=sim, ports={115200: port})

    assert opened == [115200]
    found = checks(section)
    assert found["Wiring"][0] is Status.PASS
    assert found["UART port"] == (Status.PASS, "/dev/serial0 at 115200 baud")
    assert found["Sensor settings"][0] is Status.PASS
    assert found["Energy frames"] == (Status.PASS, "arriving, with 35 bytes of data each")
    assert section.fact_value("Baud") == "115200"
    assert section.fact_value("Sensor firmware") == "v1.5.4"
    assert section.fact_value("Mode at start") == "normal (0x64)"
    assert section.fact_value("Protocol") == "version 2, buffer 256 bytes"
    assert section.fact_value("Sensor range") == "gate 0 to 15 (0.00 to 11.20 m)"
    assert section.fact_value("Sensor timeout") == "5 s"
    assert section.fact_value("Move thresholds") == " ".join(str(value) for value in MOVE)
    assert section.fact_value("Still thresholds") == " ".join(str(value) for value in STILL)

    # The guided steps.
    assert found["Empty room"][0] is Status.PASS
    assert found["Empty room"][1].endswith("nobody seen")
    status, detail = found["Walking"]
    assert status is Status.PASS
    assert detail.endswith("from 1.05 m to 4.55 m")
    status, detail = found["Still"]
    assert status is Status.FAIL
    assert detail == "1 dropout, longest 1.0 s"
    assert ctx.prompter.pauses == [
        "Leave the sensor's view (or the room), and stay out of it.",
        "Walk slowly towards the sensor, and away again.",
        "Sit or stand still where you usually would.",
    ]

    # Every command sent was a read, bar the mode: never the threshold writes.
    commands = port.commands()
    assert commands == [
        CMD_ENABLE_CONFIG,  # the baud rate check
        CMD_ENABLE_CONFIG,
        CMD_READ_VERSION,
        CMD_READ_SYSTEM,
        CMD_READ_ABD,
        CMD_READ_ABD,
        CMD_READ_ABD,
        CMD_WRITE_SYSTEM,
        CMD_END_CONFIG,
        # And on the way out.
        CMD_ENABLE_CONFIG,
        CMD_WRITE_SYSTEM,
        CMD_END_CONFIG,
    ]
    assert 0x0007 not in commands
    assert port.mode_writes == [MODE_ENERGY, MODE_NORMAL]
    assert port.mode == MODE_NORMAL
    assert not port.in_config
    assert port.closed

    # The frame layouts.
    layouts = {(row[0], row[2]): row for row in table(section, "Frames seen").rows}
    assert layouts[("energy", "35")][1] == "F4F3F2F1"
    assert int(layouts[("energy", "35")][3]) > 30
    assert layouts[("ack 0000", "12")][4] == "00010000060076312E352E34"
    assert layouts[("ack 0013", "8")][3] == "1"
    assert ("ack 00FF", "8") in layouts
    assert layouts[("ack 0012", "4")][1] == "FDFCFBFA"
    assert "unknown frame" not in {key[0] for key in layouts}

    # The gate table: the sensor's thresholds, the empty room, the walker and the sitter.
    gates = table(section, "Gate energies")
    assert gates.headers[:4] == ["Gate", "Distance", "Sensor move", "Sensor still"]
    assert len(gates.rows) == GATES
    assert gates.rows[3][:4] == ["3", "2.10-2.80 m", "1100", "650"]
    # Gate 3 was noisy in the empty room (900 to 920), and the quiet ones sat at 100.
    assert gates.rows[3][4] == "920"
    assert gates.rows[0][4] == "100"
    assert gates.rows[0][5] == "100"
    assert gates.rows[1][6] == "8000"
    assert gates.rows[2][7] == "6000"
    assert gates.rows[3][8] == "1800 / 1200"
    assert gates.rows[0][8] == "200 / 130"

    # The notes: wiring, gate size, noise and the suggested YAML.
    notes = " ".join(section.notes)
    assert "agrees with the 0.7 m the tables assume" in notes
    assert "These gates reached" not in notes
    assert "No gate reached the sensor's own move threshold in the empty room." in notes
    assert "thresholds: {arrive: [200, 200, 200, 1800, 200," in notes
    assert "stay: [130, 130, 130, 1200, 130" in notes
    assert "P.2 and P.3" in notes
    assert "never writes the sensor's own thresholds" in notes
    assert "The sensor was put back in normal (0x64) mode." in notes
    assert checks(section)["Frame rate"][0] is Status.INFO

    # The free watch printed a line with the bar.
    output = out.getvalue()
    assert "ON  " in output or "OFF " in output
    assert "Trying 115200 baud." in output


def test_a_noisy_gate_is_listed_with_the_sensors_threshold(ctx, clock):
    sim = Sim(clock)
    registers = dict(REGISTERS)
    registers[0x10 + 3] = 850
    port = sim.port(registers=registers, streams={MODE_ENERGY: scenario_stream(sim, noisy_gate=3)})
    sim.stream(port)
    ctx.prompter = PhasePrompter(sim, PHASES, yes_no=[True])
    section, _ = run_probe(ctx, *FAST, sim=sim, ports={115200: port})
    notes = " ".join(section.notes)
    assert "gate 3 (2.10-2.80 m): peak 920 against 850" in notes
    assert "gate 4" not in notes.split("These gates reached")[1].split("Suggested")[0]


def test_a_gate_size_that_does_not_fit_is_reported_with_the_figure_to_use(ctx, clock):
    sim, port = setup_scenario(clock, metres=1.0)
    ctx.prompter = PhasePrompter(sim, PHASES, yes_no=[True])
    section, _ = run_probe(ctx, *FAST, sim=sim, ports={115200: port})
    notes = " ".join(section.notes)
    assert "gives 1.00 m per gate" in notes
    assert "does not agree with the 0.7 m" in notes
    assert "--gate-metres 1.00" in notes


def test_gate_ranges_follow_gate_metres(ctx, clock):
    sim, port = setup_scenario(clock, metres=1.0)
    ctx.prompter = PhasePrompter(sim, PHASES, yes_no=[True])
    section, _ = run_probe(ctx, *FAST, "--gate-metres", "1.0", sim=sim, ports={115200: port})
    assert table(section, "Gate energies").rows[3][1] == "3.00-4.00 m"
    assert section.fact_value("Sensor range") == "gate 0 to 15 (0.00 to 16.00 m)"
    assert "agrees with the 1 m" in " ".join(section.notes)


def test_an_empty_room_that_sees_someone_fails_and_still_gives_a_baseline(ctx, clock):
    sim = Sim(clock)
    port = sim.port(streams={MODE_ENERGY: lambda t: person_at(2, 3000)})
    sim.stream(port)
    ctx.prompter = PhasePrompter(sim, PHASES, yes_no=[True])
    section, _ = run_probe(ctx, *FAST, sim=sim, ports={115200: port})
    status, detail = checks(section)["Empty room"]
    assert status is Status.FAIL
    assert "saw someone in" in detail
    assert table(section, "Gate energies").rows[2][4] == "3000"
    assert checks(section)["Still"] == (Status.PASS, "no dropouts")


def test_walking_that_is_never_seen_fails(ctx, clock):
    sim = Sim(clock)
    port = sim.port(streams={MODE_ENERGY: lambda t: energy_frame(energy_data(0, 0, QUIET))})
    sim.stream(port)
    ctx.prompter = PhasePrompter(sim, PHASES, yes_no=[True])
    section, _ = run_probe(ctx, *FAST, sim=sim, ports={115200: port})
    found = checks(section)
    assert found["Walking"][0] is Status.FAIL
    assert found["Walking"][1].startswith("nothing seen in ")
    assert found["Still"][0] is Status.FAIL
    assert found["Still"][1].startswith("never seen in ")
    assert found["Empty room"][0] is Status.PASS


def test_without_a_person_the_steps_are_skipped_and_the_watch_still_fills_the_tables(ctx, clock, out):
    sim, port = setup_scenario(clock)
    ctx.prompter = ScriptedPrompter(interactive=False)
    section, _ = run_probe(ctx, "--seconds", "5", sim=sim, ports={115200: port})
    found = checks(section)
    for name in ("Empty room", "Walking", "Still"):
        assert found[name] == (Status.SKIP, "needs someone at the sensor")
    assert ctx.prompter.pauses == []
    assert found["Energy frames"][0] is Status.PASS
    gates = table(section, "Gate energies")
    assert gates.rows[0][4:] == ["-"] * 5
    assert any("No empty-room baseline was taken" in note for note in section.notes)
    assert not any("thresholds: {" in note for note in section.notes)
    assert "OFF       -  " in out.getvalue()
    assert port.mode == MODE_NORMAL


def test_the_live_line_marks_gates_over_the_sensors_threshold(ctx, clock, out):
    sim = Sim(clock)
    hot = tuple(5000 if gate == 4 else 100 for gate in range(GATES))
    port = sim.port(streams={MODE_ENERGY: lambda t: energy_frame(energy_data(1, 300, hot))})
    sim.stream(port)
    ctx.prompter = ScriptedPrompter(interactive=False)
    run_probe(ctx, "--seconds", "3", sim=sim, ports={115200: port})
    line = next(line for line in out.getvalue().splitlines() if "gate over" in line)
    assert "ON   3.00 m" in line
    assert "[" in line
    assert line.endswith("1 gate over")


def test_the_free_watch_ends_when_enter_is_pressed(ctx, clock):
    sim, port = setup_scenario(clock)
    ctx.prompter = ScriptedPrompter(yes_no=[True], enter_polls=[False, False, True])
    # Interactive with no one to follow the steps: the pauses return at once, and the steps run on the fake clock.
    section, _ = run_probe(
        ctx, "--baseline-seconds", "3", "--step-seconds", "3", "--seconds", "100", sim=sim, ports={115200: port}
    )
    assert ctx.prompter.poll_timeouts == [0, 0, 0]
    assert checks(section)["Energy frames"][0] is Status.PASS


# --- What the sensor sends in other situations ---


def test_energy_mode_that_will_not_switch_on_falls_back_to_text_lines(ctx, clock):
    sim = Sim(clock)
    port = sim.port(
        refuse={CMD_WRITE_SYSTEM},
        streams={MODE_NORMAL: lambda t: b"ON\r\nRange 150\r\n" if int(t) % 2 == 0 else b"OFF\r\n"},
    )
    sim.stream(port)
    ctx.prompter = ScriptedPrompter(interactive=False)
    section, _ = run_probe(ctx, "--seconds", "3", sim=sim, ports={115200: port})

    found = checks(section)
    assert found["Energy mode"][0] is Status.FAIL
    assert found["Energy frames"][0] is Status.FAIL
    assert "none arrived in 3 s" in found["Energy frames"][1]
    assert found["Text lines"][0] is Status.INFO
    assert not any(table.title == "Gate energies" for table in section.tables)
    assert any("no gate energies" in note for note in section.notes)
    kinds = {row[0] for row in table(section, "Frames seen").rows}
    assert {"text ON", "text OFF", "text Range"} <= kinds
    # The attempt to switch was still undone: the sensor was in configuration mode and is let out of it.
    assert port.mode == MODE_NORMAL
    assert port.commands()[-3:] == [CMD_ENABLE_CONFIG, CMD_WRITE_SYSTEM, CMD_END_CONFIG]
    assert not port.in_config


def test_a_sensor_that_sends_nothing_at_all_is_reported_and_still_restored(ctx, clock):
    sim = Sim(clock)
    port = sim.port()
    ctx.prompter = ScriptedPrompter(interactive=False)
    start = clock.now
    section, _ = run_probe(ctx, "--seconds", "1", sim=sim, ports={115200: port})
    assert checks(section)["Energy frames"][0] is Status.FAIL
    assert any("nothing to measure" in note for note in section.notes)
    assert port.mode == MODE_NORMAL
    assert port.closed
    assert clock.now - start < 15


def test_a_mode_that_cannot_be_read_is_put_back_to_normal_with_a_note(ctx, clock):
    sim = Sim(clock)
    port = sim.port(
        mode=MODE_ENERGY,
        silent={CMD_READ_SYSTEM},
        streams={MODE_ENERGY: lambda t: person_at(2), MODE_NORMAL: lambda t: None},
    )
    sim.stream(port)
    ctx.prompter = ScriptedPrompter(interactive=False)
    section, _ = run_probe(ctx, "--seconds", "2", sim=sim, ports={115200: port})
    assert checks(section)["Mode"][0] is Status.FAIL
    assert section.fact_value("Mode at start") is None
    assert port.mode_writes == [MODE_ENERGY, MODE_NORMAL]
    assert any("could not be read, so it was put back to normal (0x64)" in note for note in section.notes)


def test_a_sensor_that_started_in_energy_mode_is_put_back_in_it(ctx, clock):
    sim = Sim(clock)
    port = sim.port(mode=MODE_ENERGY, streams={MODE_ENERGY: lambda t: person_at(2)})
    sim.stream(port)
    ctx.prompter = ScriptedPrompter(interactive=False)
    section, _ = run_probe(ctx, "--seconds", "2", sim=sim, ports={115200: port})
    assert section.fact_value("Mode at start") == "energy (0x04)"
    assert port.mode_writes == [MODE_ENERGY, MODE_ENERGY]
    assert port.mode == MODE_ENERGY


def test_a_version_that_cannot_be_read_is_a_failed_check_and_the_probe_carries_on(ctx, clock):
    sim = Sim(clock)
    port = sim.port(silent={CMD_READ_VERSION}, streams={MODE_ENERGY: lambda t: person_at(2)})
    sim.stream(port)
    ctx.prompter = ScriptedPrompter(interactive=False)
    section, _ = run_probe(ctx, "--seconds", "2", sim=sim, ports={115200: port})
    found = checks(section)
    assert found["Firmware"][0] is Status.FAIL
    assert section.fact_value("Sensor firmware") is None
    assert found["Sensor settings"][0] is Status.PASS
    assert found["Energy frames"][0] is Status.PASS
    # Asked twice, and the rest went on.
    assert port.commands().count(CMD_READ_VERSION) == 2


def test_settings_that_cannot_be_read_are_a_failed_check_without_thresholds(ctx, clock):
    sim = Sim(clock)
    port = sim.port(silent={CMD_READ_ABD}, streams={MODE_ENERGY: lambda t: person_at(2)})
    sim.stream(port)
    ctx.prompter = ScriptedPrompter(interactive=False)
    section, _ = run_probe(ctx, "--seconds", "2", sim=sim, ports={115200: port})
    assert checks(section)["Sensor settings"] == (Status.FAIL, "could not read them, so no thresholds to compare with")
    assert section.fact_value("Move thresholds") is None
    gates = table(section, "Gate energies")
    assert gates.rows[0][2:4] == ["-", "-"]


def test_settings_that_come_back_short_are_counted(ctx, clock):
    sim = Sim(clock)
    port = sim.port(streams={MODE_ENERGY: lambda t: person_at(2)})
    original = port.write

    def short(data: bytes) -> int:
        result = original(data)
        if (data[6] | data[7] << 8) == CMD_READ_ABD and data[8:10] == u16(0x1D):
            # Drop the last reply and send a shortened one.
            port.chunks.pop()
            sim.fed -= 1
            port.feed(ack_frame(CMD_READ_ABD, 0, u32(1) * 5))
        return result

    port.write = short  # type: ignore[method-assign]
    sim.stream(port)
    ctx.prompter = ScriptedPrompter(interactive=False)
    section, _ = run_probe(ctx, "--seconds", "2", sim=sim, ports={115200: port})
    assert checks(section)["Sensor settings"] == (Status.FAIL, "read 24 of 35 registers")
    assert section.fact_value("Sensor timeout") == "5 s"
    assert section.fact_value("Move thresholds").endswith(" 1 1 1")
    assert section.fact_value("Still thresholds") is None


def test_energy_frames_that_are_too_short_for_the_gates_say_so_and_skip_the_gate_table(ctx, clock):
    sim = Sim(clock)
    short = energy_frame(b"\x01" + u16(150) + b"\x00\x00")
    port = sim.port(streams={MODE_ENERGY: lambda t: short})
    sim.stream(port)
    ctx.prompter = ScriptedPrompter(interactive=False)
    section, _ = run_probe(ctx, "--seconds", "2", sim=sim, ports={115200: port})
    assert checks(section)["Energy frames"] == (Status.PASS, "arriving, with 5 bytes of data each")
    assert any("5 bytes of data, too few for 16 gate energies" in note for note in section.notes)
    assert not any(table.title == "Gate energies" for table in section.tables)
    assert ("energy", "F4F3F2F1", "5") in section_layouts(section)


# --- Leaving the sensor as it was ---


def test_ctrl_c_still_puts_the_sensor_back(ctx, clock):
    sim, port = setup_scenario(clock)
    ctx.prompter = ScriptedPrompter(yes_no=[True], enter_polls=[False, KeyboardInterrupt])
    with pytest.raises(KeyboardInterrupt):
        run_probe(
            ctx, "--baseline-seconds", "3", "--step-seconds", "3", "--seconds", "60", sim=sim, ports={115200: port}
        )
    assert port.commands()[-3:] == [CMD_ENABLE_CONFIG, CMD_WRITE_SYSTEM, CMD_END_CONFIG]
    assert port.mode_writes == [MODE_ENERGY, MODE_NORMAL]
    assert port.mode == MODE_NORMAL
    assert not port.in_config
    assert port.closed


def test_ctrl_c_during_a_guided_step_puts_the_sensor_back(ctx, clock):
    sim, port = setup_scenario(clock)

    class Interrupting(ScriptedPrompter):
        def pause(self, message: str) -> None:
            super().pause(message)
            if len(self.pauses) == 2:
                raise KeyboardInterrupt

    ctx.prompter = Interrupting(yes_no=[True])
    with pytest.raises(KeyboardInterrupt):
        run_probe(ctx, *FAST, sim=sim, ports={115200: port})
    assert port.mode == MODE_NORMAL
    assert not port.in_config
    assert port.closed


def test_a_sensor_that_does_not_answer_on_the_way_out_is_a_failed_check_and_the_port_is_still_closed(ctx, clock):
    sim = Sim(clock)
    port = sim.port(streams={MODE_ENERGY: lambda t: person_at(2)})
    sim.stream(port)
    original = port.write

    def flaky(data: bytes) -> int:
        # After the mode went to energy, the sensor answers nothing (it is busy streaming).
        if port.mode_writes:
            port.written.append(bytes(data))
            return len(data)
        return original(data)

    port.write = flaky  # type: ignore[method-assign]
    ctx.prompter = ScriptedPrompter(interactive=False)
    start = clock.now
    section, _ = run_probe(ctx, "--seconds", "2", sim=sim, ports={115200: port})
    assert checks(section)["Restore mode"][0] is Status.FAIL
    assert "power-cycle" in checks(section)["Restore mode"][1]
    assert port.closed
    # Quick: three commands, each asked twice, half a second apiece, plus the watch.
    assert clock.now - start < 15


def test_a_port_that_fails_mid_watch_is_reported_and_still_released(ctx, clock):
    sim, port = setup_scenario(clock)
    ctx.prompter = ScriptedPrompter(interactive=False)
    sim.unplug(clock.now + 5, port)
    section, _ = run_probe(ctx, "--seconds", "60", sim=sim, ports={115200: port})
    failures = [check for check in section.checks if check.status is Status.FAIL]
    assert any("device disconnected" in check.detail for check in failures)
    assert port.closed
    assert clock.now < 1000 + 30


def test_every_wait_is_bounded(ctx, clock):
    sim = Sim(clock)
    port = sim.port(silent={CMD_ENABLE_CONFIG, CMD_READ_VERSION, CMD_READ_SYSTEM, CMD_READ_ABD})
    # The first (baud) command is also ignored: the sensor never answers anything.
    ctx.prompter = ScriptedPrompter(interactive=False)
    start = clock.now
    section, _ = run_probe(ctx, "--baud", "115200", "--seconds", "1", sim=sim, ports={115200: port})
    assert checks(section)["Baud rate"][0] is Status.FAIL
    assert clock.now - start <= 2 * ld2420.BAUD_WAIT_SECONDS + 1
