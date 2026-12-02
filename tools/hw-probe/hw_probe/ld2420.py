"""`hw-probe ld2420`: read the LD2420 radar over its serial port, to check its protocol and tune the agent's zones.

The LD2420 says "someone is there" on its OT1 pin, like the LD2410. Over its serial port, in energy mode, it also sends
the distance to whoever it sees and the energy in each of its 16 distance gates, several times a second. That is what
the agent will use (presence plan §3), and this probe is where the layout of those frames is checked on the real
sensor, before the agent's parser is finished. It:

- asks you to confirm the wiring first (the LD2420 takes 3.3 V; 5 V can destroy it),
- finds the baud rate by sending "enable configuration" at each likely speed until the sensor answers,
- reads the firmware version, the output mode it was in and its own thresholds, then switches it to energy mode,
- records every kind of frame it sees (header, data length, a first example), for `docs/hardware-findings.md`,
- walks you through an empty room (a baseline of each gate's energy), walking about and sitting still,
- shows the distance and a bar for each gate live, and
- suggests per-gate arrive and stay thresholds for the agent from the empty-room baseline.

The probe never writes the sensor's thresholds. The one setting it changes is the output mode, and it puts that back
in a `finally`, even on Ctrl-C. While the sensor is in configuration mode it stops sending frames, so the setup is
quick and the guided steps run after it has left that mode.

It reuses the agent's serial code (`_default_port`) and `ld2420_protocol.py`, the pure parser that the agent will lift.
Frames arrive on a reader thread, stamped with the clock at once and put on a queue; the main loop waits on that queue
and looks for Enter between waits. The analysis is in plain functions over the recorded readings, so it is tested with
made-up ones.
"""

import argparse
import contextlib
import math
import queue
import statistics
import threading
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any

from .agent_code import AgentCodeMissing, ensure_agent_code, library_hint
from .context import Context
from .ld2420_protocol import (
    CMD_ENABLE_CONFIG,
    CMD_END_CONFIG,
    CMD_READ_ABD,
    CMD_READ_SYSTEM,
    CMD_READ_VERSION,
    CMD_WRITE_SYSTEM,
    DEFAULT_GATE_METRES,
    GATES,
    MAX_REGISTERS_PER_COMMAND,
    MODE_ENERGY,
    MODE_NORMAL,
    REG_MAX_GATE,
    REG_MIN_GATE,
    REG_TIMEOUT,
    Ld2420Ack,
    Ld2420Energy,
    Ld2420Item,
    Ld2420Parser,
    Ld2420Text,
    Ld2420Unknown,
    enable_config,
    end_config,
    mode_name,
    move_register,
    parse_mode,
    parse_protocol,
    parse_registers,
    parse_version,
    read_mode,
    read_registers,
    read_version,
    set_mode,
    still_register,
)
from .report import Section, Status, Table

DEFAULT_DEVICE = "/dev/serial0"
# The speeds tried when `--baud` is auto, most likely first: the current firmware's, then the LD2410's, then others.
BAUD_CANDIDATES = (115200, 256000, 57600, 230400, 460800, 9600)
DEFAULT_MARGIN = 1.25

# How long to wait for the reply to a command (it is sent twice at most), and for it while putting the sensor back.
ACK_SECONDS = 1.0
RESTORE_ACK_SECONDS = 0.5
# At each baud rate: how many times the command is sent, and how long to wait for something after each.
BAUD_TRIES = 2
BAUD_WAIT_SECONDS = 0.6
# How long to wait for the first energy frame after switching to energy mode.
ENERGY_SECONDS = 3.0
# The reader's read timeout: short, so stopping it does not take long.
READ_TIMEOUT = 0.2
READ_SIZE = 256
# How long the loops wait for an event before looking for Enter and the clock again.
POLL_SECONDS = 0.25
# The first seconds of the empty-room step are for the person to get out of view: they are not part of the baseline.
BASELINE_LEAD_SECONDS = 5.0

# The suggested thresholds: "stay" is the empty-room peak times the margin, and "arrive" is this much above "stay".
ARRIVE_RATIO = 1.5
# For the gate-size check: a gate is "clearly the strongest" at this many times the next one, and at least this many
# such frames are needed, and the estimate agrees with the assumed size within this share of it.
CLEAR_RATIO = 1.5
MIN_SIZE_FRAMES = 5
SIZE_TOLERANCE = 0.25
# The energies are drawn on a log scale up to this (a u16), as one of these characters each.
MAX_ENERGY = 65535
BAR_LEVELS = " ▁▂▃▄▅▆▇█"
# How many hex digits of a frame's data go in the "Frames seen" table.
EXAMPLE_HEX_DIGITS = 48


@dataclass(frozen=True)
class Event:
    """Something that happened, stamped with the monotonic clock when it did. `kind` is `frame` (value: a parsed item)
    or `lost` (the serial port failed; value: why)."""

    kind: str
    at: float
    value: Any


@dataclass(frozen=True)
class Sample:
    """One reading of the sensor, from an energy frame or from a text line: who and where, and the gates (if any)."""

    at: float
    present: bool
    distance_cm: int | None
    gates: tuple[int, ...]


@dataclass
class Layout:
    """A kind of frame seen: how many, and the first one's data."""

    count: int
    example: str


@dataclass(frozen=True)
class GateSize:
    """The metres per gate the sensor's own readings imply, from `frames` frames. None if there were too few."""

    metres: float | None
    frames: int


def parse_baud(text: str) -> int | str:
    """`auto`, or a baud rate. For argparse."""
    if text.lower() == "auto":
        return "auto"
    try:
        value = int(text)
    except ValueError:
        raise argparse.ArgumentTypeError(f"{text!r} is not auto or a baud rate") from None
    if value <= 0:
        raise argparse.ArgumentTypeError("a baud rate must be more than 0")
    return value


def add_arguments(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--device", default=DEFAULT_DEVICE, metavar="PATH", help=f"serial port (default: {DEFAULT_DEVICE})"
    )
    parser.add_argument(
        "--baud",
        type=parse_baud,
        default="auto",
        metavar="auto|N",
        help="serial speed; auto tries " + ", ".join(str(baud) for baud in BAUD_CANDIDATES) + " (default: auto)",
    )
    parser.add_argument(
        "--step-seconds",
        type=float,
        default=20,
        metavar="N",
        help="how long the walking and sitting steps last (default: 20)",
    )
    parser.add_argument(
        "--baseline-seconds",
        type=float,
        default=30,
        metavar="N",
        help="how long the empty-room step lasts (default: 30)",
    )
    parser.add_argument(
        "--seconds", type=float, default=120, metavar="N", help="how long the free watch lasts (default: 120)"
    )
    parser.add_argument(
        "--gate-metres",
        type=float,
        default=DEFAULT_GATE_METRES,
        metavar="M",
        help=f"how deep one gate is, to label the tables (default: {DEFAULT_GATE_METRES})",
    )
    parser.add_argument(
        "--margin",
        type=float,
        default=DEFAULT_MARGIN,
        metavar="X",
        help=f"how far above the empty-room peak the suggested stay threshold is (default: {DEFAULT_MARGIN})",
    )


# --- Analysis: plain functions over the recorded readings. Times are seconds on the monotonic clock. ---


def baud_candidates(baud: int | str) -> tuple[int, ...]:
    """The speeds to try, in order: the one asked for, or the likely ones."""
    return BAUD_CANDIDATES if baud == "auto" else (int(baud),)


def gate_label(gate: int, metres: float) -> str:
    """The distance a gate covers, such as "0.70-1.40 m"."""
    return f"{gate * metres:.2f}-{(gate + 1) * metres:.2f} m"


def gate_level(energy: int) -> str:
    """One character for an energy: blank for none, then eight heights on a log scale up to the largest a u16 holds."""
    if energy <= 0:
        return BAR_LEVELS[0]
    steps = len(BAR_LEVELS) - 2
    scaled = int(math.log(min(energy, MAX_ENERGY)) / math.log(MAX_ENERGY) * (steps + 1))
    return BAR_LEVELS[1 + min(steps, scaled)]


def gates_over(energies: Sequence[int], thresholds: Sequence[int] | None) -> list[int]:
    """The gates whose energy is at or above the sensor's threshold for them (and not nothing)."""
    if not thresholds:
        return []
    return [
        gate
        for gate, energy in enumerate(energies)
        if gate < len(thresholds) and energy > 0 and energy >= thresholds[gate]
    ]


def gate_bar(energies: Sequence[int], thresholds: Sequence[int] | None = None) -> str:
    """A character for each gate (see `gate_level`), with a run of gates at or above their threshold in brackets,
    such as `▁▂[▅█▇]▃▁`."""
    over = set(gates_over(energies, thresholds))
    parts = []
    for gate, energy in enumerate(energies):
        if gate in over and gate - 1 not in over:
            parts.append("[")
        parts.append(gate_level(energy))
        if gate in over and gate + 1 not in over:
            parts.append("]")
    return "".join(parts)


def format_live_line(sample: Sample, thresholds: Sequence[int] | None) -> str:
    """One compact line for the live watch: the state, the distance and a bar for the gates."""
    state = "ON" if sample.present else "OFF"
    distance = f"{sample.distance_cm / 100:.2f} m" if sample.distance_cm else "-"
    line = f"{state:<3}  {distance:>6}"
    if sample.gates:
        line += "  " + gate_bar(sample.gates, thresholds)
        over = gates_over(sample.gates, thresholds)
        if over:
            line += f"  {len(over)} gate{'s' if len(over) != 1 else ''} over"
    return line


def peak_gates(samples: Sequence[Sample]) -> list[int]:
    """The highest energy each gate reached in these samples, gate 0 first. Samples without gates are ignored."""
    peaks: list[int] = []
    for sample in samples:
        for gate, energy in enumerate(sample.gates):
            if gate >= len(peaks):
                peaks.append(energy)
            elif energy > peaks[gate]:
                peaks[gate] = energy
    return peaks


def percentile_gates(samples: Sequence[Sample], percent: float) -> list[int]:
    """The `percent`th percentile of each gate's energy (nearest rank), gate 0 first."""
    width = max((len(sample.gates) for sample in samples), default=0)
    result = []
    for gate in range(width):
        values = sorted(sample.gates[gate] for sample in samples if len(sample.gates) > gate)
        rank = max(math.ceil(percent / 100 * len(values)) - 1, 0)
        result.append(values[min(rank, len(values) - 1)])
    return result


def distance_range(samples: Sequence[Sample]) -> tuple[int, int] | None:
    """The nearest and farthest distance (cm) seen with someone there, or None if there was none."""
    distances = [sample.distance_cm for sample in samples if sample.present and sample.distance_cm]
    return (min(distances), max(distances)) if distances else None


def presence_gaps(samples: Sequence[Sample], end: float) -> list[float]:
    """The lengths of the gaps after the first sighting, where the sensor lost someone who was still there. A gap that
    lasts to `end` counts to `end`."""
    first = next((index for index, sample in enumerate(samples) if sample.present), None)
    if first is None:
        return []
    gaps = []
    gap_start: float | None = None
    for sample in samples[first:]:
        if not sample.present:
            if gap_start is None:
                gap_start = sample.at
        elif gap_start is not None:
            gaps.append(sample.at - gap_start)
            gap_start = None
    if gap_start is not None:
        gaps.append(end - gap_start)
    return gaps


def frame_rate(times: Sequence[float]) -> float | None:
    """Frames a second, from the times of consecutive frames, or None when there are too few to say."""
    if len(times) < 2 or times[-1] <= times[0]:
        return None
    return (len(times) - 1) / (times[-1] - times[0])


def _round_up_2sf(value: float) -> int:
    """The next whole number up, then up to two significant figures: 15432 becomes 16000, 87 stays 87."""
    whole = max(math.ceil(value - 1e-9), 1)
    if whole < 100:
        return whole
    step = 10 ** (len(str(whole)) - 2)
    return -(-whole // step) * step


def suggest_thresholds(baseline_peaks: Sequence[int], margin: float = DEFAULT_MARGIN) -> tuple[list[int], list[int]]:
    """Per-gate (arrive, stay) thresholds from each gate's highest energy in an empty room.

    - stay is the empty-room peak times `margin`, rounded up to two significant figures, and at least one above the
      peak, so an empty room never holds a gate on (a gate that read 0 gets 1).
    - arrive is 1.5 times stay, rounded up the same way, and always above stay. The gap is the hysteresis that keeps
      someone sitting still from flickering out: they arrive on a strong reading and stay on a weaker one.

    The sensor's own thresholds are not used: the agent applies these instead of them (plan §3.4), and they are
    chosen from this room's noise, not from the factory settings.
    """
    stay = [max(_round_up_2sf(peak * margin), peak + 1) for peak in baseline_peaks]
    arrive = [max(_round_up_2sf(level * ARRIVE_RATIO), level + 1) for level in stay]
    return arrive, stay


def estimate_gate_size(samples: Sequence[Sample]) -> GateSize:
    """The metres per gate the sensor's readings imply: for each frame with someone, a distance and a clearly
    strongest gate, the distance divided by the middle of that gate (gate + 0.5). The median over those frames."""
    sizes = []
    for sample in samples:
        if not sample.present or not sample.distance_cm or len(sample.gates) < 2:
            continue
        best = max(range(len(sample.gates)), key=lambda gate: sample.gates[gate])
        top = sample.gates[best]
        second = max(energy for gate, energy in enumerate(sample.gates) if gate != best)
        if top <= 0 or top < CLEAR_RATIO * second:
            continue
        sizes.append(sample.distance_cm / 100 / (best + 0.5))
    if len(sizes) < MIN_SIZE_FRAMES:
        return GateSize(None, len(sizes))
    return GateSize(statistics.median(sizes), len(sizes))


def gate_size_agrees(estimate: float, assumed: float) -> bool:
    return abs(estimate - assumed) <= SIZE_TOLERANCE * assumed


def _hex(raw: bytes) -> str:
    text = raw.hex().upper()
    return text if len(text) <= EXAMPLE_HEX_DIGITS else text[:EXAMPLE_HEX_DIGITS] + "..."


def layout_of(item: Ld2420Item) -> tuple[tuple[str, str, str], str]:
    """How a frame is filed in the "Frames seen" table: (kind, header, data length), and its example. A reply is
    filed by the command it answers, a text line by what it is."""
    if isinstance(item, Ld2420Ack):
        return (f"ack {item.command:04X}", "FDFCFBFA", str(len(item.raw))), _hex(item.raw)
    if isinstance(item, Ld2420Energy):
        return ("energy", "F4F3F2F1", str(item.data_length)), _hex(item.raw)
    if isinstance(item, Ld2420Unknown):
        return ("unknown frame", item.header.hex().upper(), str(len(item.raw))), _hex(item.raw)
    if item.present is not None:
        label = "ON" if item.present else "OFF"
    elif item.distance_cm is not None:
        label = "Range"
    else:
        label = "other"
    return (f"text {label}", "-", "-"), repr(item.text)


# --- Hardware ---


def open_port(device: str, baud: int, timeout: float) -> Any:
    """The serial port, opened the way the agent opens it. Tests replace this. It needs `read`, `write`, `close`."""
    from wallcal_agent.hardware import ld2410

    return ld2410._default_port(device, baud, timeout)


def wait_event(events: "queue.Queue[Event]", timeout: float) -> Event | None:
    """The next event, waiting up to `timeout` seconds for one. Tests replace this so that nothing really waits."""
    try:
        return events.get(timeout=max(timeout, 0))
    except queue.Empty:
        return None


class Reader:
    """Reads the serial port on a thread and puts every parsed item on the queue, stamped as it arrives."""

    def __init__(self, port: Any, push: Callable[[Event], None], clock: Callable[[], float]) -> None:
        self._port = port
        self._push = push
        self._clock = clock
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, name="hw-probe-ld2420", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread.is_alive():
            self._thread.join(timeout=READ_TIMEOUT + 2.0)

    def _run(self) -> None:
        parser = Ld2420Parser()
        while not self._stop.is_set():
            try:
                data = self._port.read(READ_SIZE)
            except Exception as error:
                self._push(Event("lost", self._clock(), " ".join(str(error).split()) or type(error).__name__))
                return
            stamp = self._clock()
            for item in parser.feed(data):
                self._push(Event("frame", stamp, item))


UART_HINT = (
    "Check that the sensor's OT2 (TX) goes to GPIO15 (pin 10) and its RX to GPIO14 (pin 8), that its 3V3 pin is on the "
    "Pi's 3.3 V, that the serial port is on but the login console is off (sudo raspi-config, Interface Options, "
    "Serial Port), and that your user is in the dialout group. If the Pi agent is running, stop it first: it uses "
    "the same port."
)
WIRING_TABLE = (
    "Wiring: the LD2420's 3V3 to the Pi's 3.3 V (pin 1 or 17, not 5 V), GND to GND, OT2 (its TX) to GPIO15 (pin 10) "
    "and RX to GPIO14 (pin 8). OT1 is not used."
)
VOLTAGE_NOTE = "The LD2420 takes 3.3 V, not 5 V like the LD2410: check its datasheet and the pin you used."
THRESHOLD_NOTE = (
    "This probe never writes the sensor's own thresholds. The only setting it changes is the output mode (to energy "
    "mode while it runs, and back to what it was when it ends)."
)


def _error_text(error: BaseException) -> str:
    return " ".join(str(error).split()) or type(error).__name__


class Ld2420Probe:
    def __init__(
        self,
        args: argparse.Namespace,
        ctx: Context,
        *,
        open_port: Callable[[str, int, float], Any],
        get_event: Callable[["queue.Queue[Event]", float], Event | None],
    ) -> None:
        self.args = args
        self.ctx = ctx
        self.section = Section("LD2420 probe")
        self._open_port = open_port
        self._get_event = get_event
        self.events: queue.Queue[Event] = queue.Queue()
        self._port: Any = None
        self._reader: Reader | None = None
        # What was seen.
        self.samples: list[Sample] = []
        self.last_sample: Sample | None = None
        self.acks: list[Ld2420Ack] = []
        self.layouts: dict[tuple[str, str, str], Layout] = {}
        self.port_error: str | None = None
        self.energy_count = 0
        self.energy_length = 0
        self.text_known = 0
        self._text_present = False
        self._text_distance: int | None = None
        # Items from the baud rate being tried, which only count if it turns out to be the right one.
        self._trial: list[tuple[float, Ld2420Item]] | None = None
        # The sensor's side.
        self.baud: int | None = None
        self.mode_start: int | None = None
        self.registers: dict[int, int] = {}
        self.in_config = False
        self.mode_changed = False
        self.windows: dict[str, tuple[float, float]] = {}

    # --- Collecting events ---

    def _ingest(self, at: float, item: Ld2420Item) -> None:
        key, example = layout_of(item)
        layout = self.layouts.get(key)
        if layout is None:
            self.layouts[key] = Layout(1, example)
        else:
            layout.count += 1
        sample: Sample
        if isinstance(item, Ld2420Ack):
            self.acks.append(item)
            return
        if isinstance(item, Ld2420Energy):
            self.energy_count += 1
            self.energy_length = item.data_length
            sample = Sample(at, item.present, item.distance_cm, item.gates)
        elif isinstance(item, Ld2420Text) and item.known:
            if item.present is not None:
                self._text_present = item.present
            if item.distance_cm is not None:
                self._text_distance = item.distance_cm
            self.text_known += 1
            sample = Sample(at, self._text_present, self._text_distance, ())
        else:
            return
        self.samples.append(sample)
        self.last_sample = sample

    def _record(self, event: Event) -> None:
        if event.kind == "lost":
            self.port_error = str(event.value)
        elif event.kind == "frame":
            if self._trial is not None:
                self._trial.append((event.at, event.value))
            else:
                self._ingest(event.at, event.value)

    def _wait_until(self, done: Callable[[], bool], seconds: float) -> bool:
        """Takes events for up to `seconds`, until `done()`. Returns whether it was done."""
        deadline = self.ctx.monotonic() + seconds
        while True:
            if done():
                return True
            remaining = deadline - self.ctx.monotonic()
            if remaining <= 0 or (self.port_error is not None and self._port is not None):
                return False
            event = self._get_event(self.events, min(remaining, POLL_SECONDS))
            if event is not None:
                self._record(event)

    # --- The port, and the baud rate ---

    def _start_reader(self, port: Any) -> None:
        # A new queue for each port, so that nothing a port said at another speed is read as this one's.
        self.events = queue.Queue()
        self._port = port
        self._reader = Reader(port, self.events.put, self.ctx.monotonic)
        self._reader.start()

    def _close_port(self) -> None:
        reader, port = self._reader, self._port
        self._reader = self._port = None
        try:
            if reader is not None:
                reader.stop()
        finally:
            if port is not None:
                with contextlib.suppress(Exception):
                    port.close()

    def _fail_port(self, text: str) -> None:
        self.section.add("UART port", Status.FAIL, text)
        hint = library_hint(text)
        self.section.notes.append((f"{hint}. " if hint else "") + UART_HINT)

    def _evidence(self) -> bool:
        """Whether this baud rate's trial heard the sensor: a reply, an energy frame or a line it understands."""
        return any(
            isinstance(item, (Ld2420Ack, Ld2420Energy)) or (isinstance(item, Ld2420Text) and item.known)
            for _, item in self._trial or []
        )

    def _try_baud(self) -> bool:
        for _ in range(BAUD_TRIES):
            try:
                self._port.write(enable_config())
            except Exception as error:
                self.port_error = _error_text(error)
                return False
            if self._wait_until(self._evidence, BAUD_WAIT_SECONDS):
                return True
        return False

    def detect_baud(self) -> bool:
        """Opens the port at each candidate speed until the sensor answers. Leaves the right one open."""
        candidates = baud_candidates(self.args.baud)
        for baud in candidates:
            try:
                port = self._open_port(self.args.device, baud, READ_TIMEOUT)
            except Exception as error:
                self._fail_port(_error_text(error))
                return False
            self.ctx.say(f"Trying {baud} baud.")
            self.port_error = None
            self._trial = []
            self._start_reader(port)
            heard = self._try_baud()
            trial, self._trial = self._trial, None
            if heard:
                for at, item in trial:
                    self._ingest(at, item)
                self.baud = baud
                self.section.add("UART port", Status.PASS, f"{self.args.device} at {baud} baud")
                self.section.fact("Baud", str(baud))
                return True
            self._close_port()
            if self.port_error:
                self._fail_port(self.port_error)
                return False
        tried = ", ".join(str(baud) for baud in candidates)
        self.section.add("Baud rate", Status.FAIL, f"the sensor did not answer at {tried} baud")
        self.section.notes.append(UART_HINT)
        return False

    # --- Talking to the sensor ---

    def _command(
        self, frame: bytes, command: int, *, retries: int = 1, seconds: float = ACK_SECONDS
    ) -> Ld2420Ack | None:
        """Sends a command and waits for its reply, again if there is none. None if it never comes."""
        for _ in range(retries + 1):
            self.acks = [ack for ack in self.acks if ack.command != command]
            try:
                self._port.write(frame)
            except Exception as error:
                self.port_error = _error_text(error)
                return None
            if self._wait_until(lambda: any(ack.command == command for ack in self.acks), seconds):
                return next(ack for ack in self.acks if ack.command == command)
        return None

    def _enter_config(self, *, retries: int = 1, seconds: float = ACK_SECONDS) -> bool:
        ack = self._command(enable_config(), CMD_ENABLE_CONFIG, retries=retries, seconds=seconds)
        self.in_config = ack is not None and ack.ok
        if ack is not None:
            protocol = parse_protocol(ack)
            if protocol is not None and self.section.fact_value("Protocol") is None:
                self.section.fact("Protocol", f"version {protocol[0]}, buffer {protocol[1]} bytes")
        return self.in_config

    def _leave_config(self, *, retries: int = 1, seconds: float = ACK_SECONDS) -> bool:
        ack = self._command(end_config(), CMD_END_CONFIG, retries=retries, seconds=seconds)
        self.in_config = False
        return ack is not None and ack.ok

    def read_sensor(self) -> None:
        """Reads the firmware version, the mode the sensor was in and its own settings. Failures are checks, and the
        probe carries on."""
        section = self.section
        if not self._enter_config():
            section.add(
                "Configuration mode",
                Status.FAIL,
                "no reply to the enable-configuration command; carrying on without the sensor's settings",
            )
            return
        ack = self._command(read_version(), CMD_READ_VERSION)
        version = parse_version(ack) if ack else None
        if version:
            section.fact("Sensor firmware", version)
        else:
            section.add("Firmware", Status.FAIL, "no usable reply to the read-version command")
        ack = self._command(read_mode(), CMD_READ_SYSTEM)
        self.mode_start = parse_mode(ack) if ack else None
        if self.mode_start is None:
            section.add("Mode", Status.FAIL, "could not read the sensor's output mode; it will be put back to normal")
        else:
            section.fact("Mode at start", mode_name(self.mode_start))
        self._read_registers()

    def _read_registers(self) -> None:
        section = self.section
        wanted = [REG_MIN_GATE, REG_MAX_GATE, REG_TIMEOUT]
        wanted += [move_register(gate) for gate in range(GATES)] + [still_register(gate) for gate in range(GATES)]
        for start in range(0, len(wanted), MAX_REGISTERS_PER_COMMAND):
            group = wanted[start : start + MAX_REGISTERS_PER_COMMAND]
            ack = self._command(read_registers(group), CMD_READ_ABD)
            if ack is not None:
                self.registers.update(parse_registers(ack, group))
        found = sum(register in self.registers for register in wanted)
        if found < len(wanted):
            detail = f"read {found} of {len(wanted)} registers"
            if not found:
                detail = "could not read them, so no thresholds to compare with"
            section.add("Sensor settings", Status.FAIL, detail)
        else:
            section.add("Sensor settings", Status.PASS, f"gate range, timeout and {2 * GATES} thresholds read")
        registers = self.registers
        if REG_MIN_GATE in registers and REG_MAX_GATE in registers:
            metres = self.args.gate_metres
            low, high = registers[REG_MIN_GATE], registers[REG_MAX_GATE]
            section.fact("Sensor range", f"gate {low} to {high} ({low * metres:.2f} to {(high + 1) * metres:.2f} m)")
        if REG_TIMEOUT in registers:
            section.fact("Sensor timeout", f"{registers[REG_TIMEOUT]} s")
        if self.move_thresholds:
            section.fact("Move thresholds", " ".join(str(value) for value in self.move_thresholds))
        if self.still_thresholds:
            section.fact("Still thresholds", " ".join(str(value) for value in self.still_thresholds))

    def _thresholds(self, register: Callable[[int], int]) -> tuple[int, ...] | None:
        values = [self.registers.get(register(gate)) for gate in range(GATES)]
        return None if any(value is None for value in values) else tuple(value for value in values if value is not None)

    @property
    def move_thresholds(self) -> tuple[int, ...] | None:
        return self._thresholds(move_register)

    @property
    def still_thresholds(self) -> tuple[int, ...] | None:
        return self._thresholds(still_register)

    def enter_energy_mode(self) -> None:
        """Switches the sensor to energy mode (when it is in configuration mode) and waits for energy frames."""
        section = self.section
        if self.in_config:
            self.mode_changed = True
            ack = self._command(set_mode(MODE_ENERGY), CMD_WRITE_SYSTEM)
            if ack is None or not ack.ok:
                section.add("Energy mode", Status.FAIL, "the sensor did not accept the switch to energy mode")
            self._leave_config()
        self.energy_count = 0
        if self._wait_until(lambda: self.energy_count > 0, ENERGY_SECONDS):
            section.add("Energy frames", Status.PASS, f"arriving, with {self.energy_length} bytes of data each")
            if not self._has_gates():
                section.notes.append(
                    f"The energy frames carry {self.energy_length} bytes of data, too few for 16 gate energies "
                    "(35 expected), so there are no gate tables. The layout is in the Frames seen table."
                )
            return
        section.add(
            "Energy frames",
            Status.FAIL,
            f"none arrived in {ENERGY_SECONDS:g} s after switching to energy mode",
        )
        if self.text_known:
            section.add(
                "Text lines",
                Status.INFO,
                "ON, OFF and Range lines are arriving: presence and distance, no gate energies",
            )
            section.notes.append("No energy frames, so there are no gate energies, baseline or suggested thresholds.")
        else:
            section.notes.append("Neither energy frames nor text lines arrived, so there is nothing to measure.")

    def _has_gates(self) -> bool:
        return any(sample.gates for sample in self.samples)

    def setup(self) -> bool:
        if not self.detect_baud():
            return False
        self.read_sensor()
        self.enter_energy_mode()
        return True

    # --- Leaving the sensor as it was ---

    def _restore(self) -> None:
        """Best effort, and quick: enter configuration mode again, put the mode back, and leave it, so the sensor is as
        it was."""
        if not (self.mode_changed or self.in_config):
            return
        self.port_error = None
        if not self.in_config:
            self._enter_config(seconds=RESTORE_ACK_SECONDS)
        if self.mode_changed:
            mode = MODE_NORMAL if self.mode_start is None else self.mode_start
            ack = self._command(set_mode(mode), CMD_WRITE_SYSTEM, seconds=RESTORE_ACK_SECONDS)
            if ack is not None and ack.ok:
                self.section.notes.append(f"The sensor was put back in {mode_name(mode)} mode.")
            else:
                self.section.add(
                    "Restore mode",
                    Status.FAIL,
                    f"no confirmation that the sensor went back to {mode_name(mode)} mode: power-cycle it, or set "
                    "its mode in the maker's app",
                )
            if self.mode_start is None:
                self.section.notes.append(
                    "The sensor's mode at the start could not be read, so it was put back to normal (0x64), the "
                    "factory setting."
                )
        self._leave_config(seconds=RESTORE_ACK_SECONDS)

    def close(self) -> None:
        try:
            if self._port is not None:
                self._restore()
        except Exception as error:
            self.section.notes.append(f"Putting the sensor back failed: {_error_text(error)}")
        finally:
            self._close_port()

    # --- The guided steps ---

    def _between(self, start: float, end: float) -> list[Sample]:
        return [sample for sample in self.samples if start <= sample.at < end]

    def _step(self, name: str, instruction: str, seconds: float) -> tuple[float, float]:
        """Asks for Enter, then watches for `seconds` and returns the window."""
        self.ctx.prompter.pause(instruction)
        start = self.ctx.monotonic()
        self.ctx.say(f"Go: {seconds:g} s")
        self._wait_until(lambda: False, seconds)
        self.windows[name] = (start, start + seconds)
        return start, start + seconds

    def guided(self) -> None:
        names = ("Empty room", "Walking", "Still")
        if not self.ctx.prompter.interactive:
            for name in names:
                self.section.add(name, Status.SKIP, "needs someone at the sensor")
            return
        if not self.samples:
            for name in names:
                self.section.add(name, Status.SKIP, "the sensor sent nothing to measure")
            return
        args = self.args
        start, end = self._step(
            "empty", "Leave the sensor's view (or the room), and stay out of it.", args.baseline_seconds
        )
        lead = min(BASELINE_LEAD_SECONDS, args.baseline_seconds / 3)
        self.windows["baseline"] = (start + lead, end)
        samples = self._between(start + lead, end)
        seen = sum(sample.present for sample in samples)
        if not samples:
            self.section.add("Empty room", Status.FAIL, "no frames arrived")
        elif seen:
            self.section.add(
                "Empty room",
                Status.FAIL,
                f"saw someone in {seen} of {len(samples)} frames: something in the room sets the sensor off "
                "(or someone was in view)",
            )
        else:
            self.section.add("Empty room", Status.PASS, f"{len(samples)} frames, nobody seen")

        start, end = self._step("walking", "Walk slowly towards the sensor, and away again.", args.step_seconds)
        samples = self._between(start, end)
        nearest_farthest = distance_range(samples)
        if nearest_farthest is None:
            self.section.add("Walking", Status.FAIL, f"nothing seen in {len(samples)} frames")
        else:
            near, far = nearest_farthest
            count = sum(sample.present for sample in samples)
            self.section.add(
                "Walking",
                Status.PASS,
                f"seen in {count} of {len(samples)} frames, from {near / 100:.2f} m to {far / 100:.2f} m",
            )

        start, end = self._step("still", "Sit or stand still where you usually would.", args.step_seconds)
        samples = self._between(start, end)
        if not any(sample.present for sample in samples):
            self.section.add("Still", Status.FAIL, f"never seen in {len(samples)} frames")
        else:
            gaps = presence_gaps(samples, end)
            if not gaps:
                self.section.add("Still", Status.PASS, "no dropouts")
            else:
                self.section.add(
                    "Still",
                    Status.FAIL,
                    f"{len(gaps)} dropout{'s' if len(gaps) != 1 else ''}, longest {max(gaps):.1f} s",
                )

    # --- The free watch ---

    def watch(self) -> None:
        seconds = self.args.seconds
        interactive = self.ctx.prompter.interactive
        self.ctx.say(f"Watching for {seconds:g} s." + (" Press Enter to stop." if interactive else ""))
        start = self.ctx.monotonic()
        deadline = start + seconds
        next_line = start + 1
        while True:
            now = self.ctx.monotonic()
            if now >= deadline or (self.port_error is not None and self._port is not None):
                break
            if self.last_sample is not None and now >= next_line:
                next_line = now + 1
                self.ctx.say(f"{now - start:7.1f} s  {format_live_line(self.last_sample, self.move_thresholds)}")
            event = self._get_event(self.events, min(deadline - now, POLL_SECONDS))
            if event is not None:
                self._record(event)
            if interactive and self.ctx.prompter.poll_enter(0):
                break

    # --- The result ---

    def summarise(self) -> None:
        section = self.section
        if self.port_error:
            section.add("UART frames", Status.FAIL, f"the port failed: {self.port_error}")
        rate = frame_rate([sample.at for sample in self.samples if sample.gates])
        if rate is not None:
            section.add("Frame rate", Status.INFO, f"{rate:.1f} energy frames a second")
        self._layout_table()
        if self._has_gates():
            self._gate_table()
        section.notes.append(THRESHOLD_NOTE)

    def _layout_table(self) -> None:
        if not self.layouts:
            return
        rows = [
            [kind, header, length, str(layout.count), layout.example]
            for (kind, header, length), layout in sorted(self.layouts.items())
        ]
        self.section.tables.append(
            Table("Frames seen", ["Kind", "Header", "Data length", "Count", "First example"], rows)
        )

    def _gate_table(self) -> None:
        section = self.section
        metres = self.args.gate_metres
        move, still = self.move_thresholds, self.still_thresholds
        baseline = self._between(*self.windows["baseline"]) if "baseline" in self.windows else []
        walking = self._between(*self.windows["walking"]) if "walking" in self.windows else []
        sitting = self._between(*self.windows["still"]) if "still" in self.windows else []
        empty_peaks = peak_gates([sample for sample in baseline if sample.gates])
        empty_p95 = percentile_gates([sample for sample in baseline if sample.gates], 95)
        walking_peaks = peak_gates(walking)
        still_peaks = peak_gates(sitting)
        arrive, stay = suggest_thresholds(empty_peaks, self.args.margin) if empty_peaks else ([], [])
        count = max(len(sample.gates) for sample in self.samples)

        def show(values: Sequence[int] | None, gate: int) -> str:
            return str(values[gate]) if values is not None and gate < len(values) else "-"

        rows = [
            [
                str(gate),
                gate_label(gate, metres),
                show(move, gate),
                show(still, gate),
                show(empty_peaks, gate),
                show(empty_p95, gate),
                show(walking_peaks, gate),
                show(still_peaks, gate),
                f"{arrive[gate]} / {stay[gate]}" if gate < len(arrive) else "-",
            ]
            for gate in range(count)
        ]
        section.tables.append(
            Table(
                "Gate energies",
                [
                    "Gate",
                    "Distance",
                    "Sensor move",
                    "Sensor still",
                    "Empty peak",
                    "Empty p95",
                    "Walking peak",
                    "Still peak",
                    "Suggested arrive / stay",
                ],
                rows,
            )
        )
        self._size_notes()
        if not empty_peaks:
            section.notes.append("No empty-room baseline was taken, so there are no suggested thresholds.")
            return
        self._threshold_notes(empty_peaks, move, arrive, stay)

    def _size_notes(self) -> None:
        size = estimate_gate_size(self.samples)
        assumed = self.args.gate_metres
        if size.metres is None:
            self.section.notes.append(
                f"Gate size: too few frames with someone there and one clearly strongest gate ({size.frames}, "
                f"{MIN_SIZE_FRAMES} needed) to check the {assumed:g} m per gate the tables assume."
            )
        elif gate_size_agrees(size.metres, assumed):
            self.section.notes.append(
                f"Gate size: the strongest gate against the reported distance gives {size.metres:.2f} m per gate "
                f"(from {size.frames} frames), which agrees with the {assumed:g} m the tables assume."
            )
        else:
            self.section.notes.append(
                f"Gate size: the strongest gate against the reported distance gives {size.metres:.2f} m per gate "
                f"(from {size.frames} frames), which does not agree with the {assumed:g} m the tables assume. Run "
                f"again with --gate-metres {size.metres:.2f}, and give the agent's zones that figure."
            )

    def _threshold_notes(
        self, empty_peaks: list[int], move: tuple[int, ...] | None, arrive: list[int], stay: list[int]
    ) -> None:
        notes = self.section.notes
        metres = self.args.gate_metres
        if move is None:
            notes.append("The sensor's own thresholds could not be read, so no gate is compared with them.")
        else:
            noisy = [
                f"gate {gate} ({gate_label(gate, metres)}): peak {peak} against {move[gate]}"
                for gate, peak in enumerate(empty_peaks)
                if gate < len(move) and peak >= move[gate]
            ]
            if noisy:
                notes.append(
                    "These gates reached the sensor's own move threshold in the empty room, so something there (a fan, "
                    "a curtain, a reflection) can make it see someone: " + "; ".join(noisy) + "."
                )
            else:
                notes.append("No gate reached the sensor's own move threshold in the empty room.")
        notes.append(
            f"Suggested thresholds: stay is each gate's empty-room peak times {self.args.margin:g}, rounded up to two "
            "significant figures, and arrive is 1.5 times stay. For the agent's config (implementation plan P.2 and "
            "P.3; the agent does not read it yet), under the radar input: "
            f"thresholds: {{arrive: {arrive}, stay: {stay}}}"
        )


def run(
    args: argparse.Namespace,
    ctx: Context,
    *,
    open_port: Callable[[str, int, float], Any] = open_port,
    get_event: Callable[["queue.Queue[Event]", float], Event | None] = wait_event,
) -> Section:
    probe = Ld2420Probe(args, ctx, open_port=open_port, get_event=get_event)
    section = probe.section
    if args.margin < 1 or args.gate_metres <= 0:
        section.add("Options", Status.FAIL, "--margin must be at least 1 and --gate-metres more than 0")
        return section
    section.notes.append(WIRING_TABLE)
    answer = ctx.prompter.yes_no("Is the LD2420's 3V3 pin wired to the Pi's 3.3 V (pin 1 or 17), not 5 V? [y/n]")
    if answer is False:
        section.add(
            "Wiring",
            Status.FAIL,
            "the LD2420 is on 5 V, which can destroy it: power it off and move 3V3 to the Pi's 3.3 V (pin 1 or 17)",
        )
        section.notes.append(VOLTAGE_NOTE)
        return section
    if answer is None:
        section.add("Wiring", Status.SKIP, "not confirmed: needs someone at the Pi")
        section.notes.append(VOLTAGE_NOTE)
    else:
        section.add("Wiring", Status.PASS, "3V3 is on the Pi's 3.3 V")
    try:
        ensure_agent_code()
    except AgentCodeMissing as error:
        section.add("Pi agent code", Status.FAIL, str(error))
        return section

    try:
        if not probe.setup():
            return section
        probe.guided()
        probe.watch()
        probe.summarise()
    finally:
        probe.close()
    return section
