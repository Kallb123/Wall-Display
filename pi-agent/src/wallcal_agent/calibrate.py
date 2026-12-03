"""`wallcal-agent calibrate`: works out thresholds for a sensor from a few minutes of an empty room.

Only `calibrate ld2420` exists so far. The LD2420's per-gate arrive and stay thresholds depend on the room (presence
plan §3.4), so this reads the sensor's energy frames while nobody is in view, and prints the thresholds to paste into
the config. It uses the agent's own reader (`Ld2420Uart`) for everything that touches the sensor: finding the baud
rate, putting it in energy mode, reopening the port. It never writes the sensor's thresholds.

The maths is `ld2420_thresholds` (shared with `hw-probe ld2420`). `Ld2420Calibration` here is pure: it is fed frames and
gives a table and notes, with no port and no clock, so it is tested with plain numbers. The rest is the glue that runs
it against a port.

The agent and this command can't share the serial port, so the agent must be stopped first.
"""

import argparse
import logging
import math
import sys
import textwrap
import threading
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, TextIO

from .config import DEFAULT_CONFIG_PATH, ConfigError, PresenceInputConfig, load_config
from .fusion import Evidence
from .hardware import PresenceError
from .hardware.ld2420 import (
    FACTORY_ARRIVE,
    FACTORY_STAY,
    GATE_METRES,
    GATES,
    Ld2420Energy,
    Ld2420Uart,
    Ld2420Zone,
    PortFactory,
    gate_in_zone,
)
from .ld2420_thresholds import (
    ARRIVE_RATIO,
    DEFAULT_MARGIN,
    MAX_THRESHOLD,
    deaf_gates,
    peak_gates,
    percentile_gates,
    suggest_thresholds,
    thresholds_block,
)

logger = logging.getLogger(__name__)

LOG_LEVELS = ("DEBUG", "INFO", "WARNING", "ERROR")

# How long to wait for the first energy frame. The reader may have to try several baud rates before it hears the sensor.
FRAME_WAIT_SECONDS = 20.0
# Fewer frames than this say too little about the room to suggest anything from. The sensor sends several a second.
MIN_FRAMES = 20
# How often the recording says how far it has got.
PROGRESS_SECONDS = 10.0
# How long the main thread sleeps between looks at the clock while recording, and while it waits for the first frame.
TICK_SECONDS = 0.1
FRAME_POLL_SECONDS = 0.02
# How wide the notes are wrapped, to read on an SSH terminal.
NOTE_WIDTH = 100
# The exit code of a command stopped with Ctrl-C: 128 plus SIGINT.
EXIT_INTERRUPTED = 130

STOP_AGENT = "sudo systemctl stop wallcal-agent"
START_AGENT = "sudo systemctl start wallcal-agent"


# --- The analysis: frames in, a table and notes out ---


@dataclass(frozen=True)
class GateResult:
    """What the empty room showed at one gate, and the thresholds that go with it."""

    gate: int
    # Whether the gate counts for the input's zone (`min_m` to `max_m`), as `Ld2420Zone` decides it.
    in_zone: bool
    median: int
    p95: int
    peak: int
    # The thresholds the agent uses now: the config's, or the maker's factory values.
    arrive_now: int
    stay_now: int
    # The suggested thresholds.
    arrive: int
    stay: int

    @property
    def low_m(self) -> float:
        return self.gate * GATE_METRES

    @property
    def high_m(self) -> float:
        return (self.gate + 1) * GATE_METRES


@dataclass(frozen=True)
class Ld2420Result:
    """The outcome of a calibration: one row per gate, and how many frames it came from."""

    frames: int
    # How many of those frames had the sensor's own presence flag on.
    flagged: int
    margin: float
    gates: tuple[GateResult, ...]

    @property
    def arrive(self) -> list[int]:
        return [row.arrive for row in self.gates]

    @property
    def stay(self) -> list[int]:
        return [row.stay for row in self.gates]

    def table(self) -> list[str]:
        """The per-gate table, one string per line."""
        head = ["Gate", "Distance", "In zone", "Median", "p95", "Peak", "Now (arrive/stay)", "Suggested (arrive/stay)"]
        rows = [
            [
                str(row.gate),
                f"{row.low_m:.2f}-{row.high_m:.2f} m",
                "yes" if row.in_zone else "no",
                str(row.median),
                str(row.p95),
                str(row.peak),
                f"{row.arrive_now}/{row.stay_now}",
                f"{row.arrive}/{row.stay}",
            ]
            for row in self.gates
        ]
        widths = [max(len(line[column]) for line in [head, *rows]) for column in range(len(head))]
        # Words on the left, numbers on the right.
        left = {1, 2}

        def line(cells: list[str]) -> str:
            padded = [
                cell.ljust(width) if column in left else cell.rjust(width)
                for column, (cell, width) in enumerate(zip(cells, widths, strict=True))
            ]
            return "  ".join(padded).rstrip()

        return [line(head), *(line(cells) for cells in rows)]

    def notes(self) -> list[str]:
        """What the person should know before they paste the thresholds, one string per note."""
        notes: list[str] = []
        if self.flagged:
            notes.append(
                f"The sensor's own presence flag was on in {self.flagged} of {self.frames} frames. Someone may have "
                "been in view, or something in the room moves (a fan, a curtain, a screen, a pet). If the room was not "
                "empty, run this again."
            )
        loud = [row for row in self.gates if row.in_zone and row.peak > row.stay_now]
        if loud:
            gates = ", ".join(f"{row.gate} (peak {row.peak}, stay now {row.stay_now})" for row in loud)
            notes.append(
                f"Gates in the zone whose empty-room peak is above the stay threshold in use now: {gates}. With the "
                "thresholds in use today, an empty room can hold presence there."
            )
        deaf = set(deaf_gates(self.arrive))
        deaf_in_zone = [row.gate for row in self.gates if row.gate in deaf and row.in_zone]
        deaf_outside = [row.gate for row in self.gates if row.gate in deaf and not row.in_zone]
        if deaf_in_zone:
            notes.append(
                f"{_gates(deaf_in_zone)} {_verb(deaf_in_zone, 'was', 'were')} as loud in the empty room as the sensor "
                f"can report, so no reading can pass {MAX_THRESHOLD} there and nobody can ever arrive. Narrow the "
                "zone with min_m and max_m to leave them out, or find what is that loud (a metal surface, a fan, a "
                "screen close to the sensor)."
            )
        if deaf_outside:
            notes.append(
                f"{_gates(deaf_outside)} {_verb(deaf_outside, 'is', 'are')} that loud too, but outside the zone, so it "
                "makes no difference."
            )
        notes.append(
            f"How the suggestions were made: stay is each gate's empty-room peak times {self.margin:g}, rounded up to "
            f"two significant figures; arrive is {ARRIVE_RATIO:g} times stay; both are capped at {MAX_THRESHOLD}."
        )
        return notes


def _gates(gates: Sequence[int]) -> str:
    """`Gate 3` or `Gates 3, 4`."""
    return ("Gate " if len(gates) == 1 else "Gates ") + ", ".join(str(gate) for gate in gates)


def _verb(gates: Sequence[int], one: str, many: str) -> str:
    return one if len(gates) == 1 else many


class Ld2420Calibration:
    """Collects the energy frames of an empty room and works out thresholds from them. Pure: no port and no clock.

    Feed it `(gate energies, the sensor's own presence flag)` with `add`. Frames without all 16 gates are ignored.
    `result()` can be called at any time. `arrive_now` and `stay_now` are the thresholds in use, for the table's
    comparison; `min_m` and `max_m` are the input's zone.
    """

    def __init__(
        self,
        *,
        min_m: float,
        max_m: float,
        arrive_now: Sequence[int],
        stay_now: Sequence[int],
        margin: float = DEFAULT_MARGIN,
    ) -> None:
        self._min_m = min_m
        self._max_m = max_m
        self._arrive_now = tuple(arrive_now)
        self._stay_now = tuple(stay_now)
        self._margin = margin
        self._frames: list[tuple[int, ...]] = []
        self._flagged = 0

    @property
    def frames(self) -> int:
        return len(self._frames)

    def add(self, gates: Sequence[int], sensor_present: bool) -> bool:
        """Takes one frame. Returns False, and ignores it, when it does not have all 16 gates."""
        if len(gates) != GATES:
            return False
        self._frames.append(tuple(gates))
        if sensor_present:
            self._flagged += 1
        return True

    def result(self) -> Ld2420Result:
        peaks = peak_gates(self._frames)
        medians = percentile_gates(self._frames, 50)
        p95s = percentile_gates(self._frames, 95)
        arrive, stay = suggest_thresholds(peaks, self._margin)
        rows = tuple(
            GateResult(
                gate=gate,
                in_zone=gate_in_zone(gate, self._min_m, self._max_m),
                median=medians[gate],
                p95=p95s[gate],
                peak=peaks[gate],
                arrive_now=self._arrive_now[gate],
                stay_now=self._stay_now[gate],
                arrive=arrive[gate],
                stay=stay[gate],
            )
            for gate in range(len(peaks))
        )
        return Ld2420Result(frames=len(self._frames), flagged=self._flagged, margin=self._margin, gates=rows)


# --- Choosing the input ---


class UsageError(Exception):
    """The command line or the config doesn't say which sensor to calibrate. The message is for the person."""


def select_input(inputs: Sequence[PresenceInputConfig], input_id: str | None, config_path: str) -> PresenceInputConfig:
    """The `ld2420_uart` input to calibrate: the one named, or the only one there is."""
    ld2420 = [item for item in inputs if item.type == "ld2420_uart"]
    ids = ", ".join(item.id for item in ld2420)
    if input_id is not None:
        for item in inputs:
            if item.id == input_id:
                if item.type != "ld2420_uart":
                    raise UsageError(f"input {input_id} is of type {item.type}, not ld2420_uart")
                return item
        known = f"the ld2420_uart inputs are: {ids}" if ld2420 else "there is no ld2420_uart input at all"
        raise UsageError(f"no input {input_id} in presence.inputs of {config_path}; {known}")
    if not ld2420:
        raise UsageError(
            f"no ld2420_uart input in presence.inputs of {config_path}: add one first (see the LD2420 section of the "
            "README)"
        )
    if len(ld2420) > 1:
        raise UsageError(f"there is more than one ld2420_uart input ({ids}): name one with --input")
    return ld2420[0]


# --- Running it against a port ---


class _Recorder:
    """What the reader thread hands over: frames (kept only while recording) and whether the sensor is heard at all."""

    def __init__(self, calibration: Ld2420Calibration) -> None:
        self._calibration = calibration
        self._lock = threading.Lock()
        self._recording = False
        self.first_frame = threading.Event()
        # Frames that were too short to hold gate energies, and evidence that came from something other than a full
        # frame: the sensor is heard, but it doesn't send what calibrating needs.
        self.short_frames = 0
        self.heard = 0
        self.dropped = False

    def on_frame(self, frame: Ld2420Energy, at: float) -> None:
        if len(frame.gates) != GATES:
            self.short_frames += 1
            return
        self.first_frame.set()
        with self._lock:
            if self._recording:
                self._calibration.add(frame.gates, frame.present)

    def on_evidence(self, evidence: Evidence) -> None:
        if evidence.healthy:
            self.heard += 1
        elif self._recording:
            self.dropped = True

    def recording(self, on: bool) -> None:
        with self._lock:
            self._recording = on

    def frames(self) -> int:
        with self._lock:
            return self._calibration.frames


def _positive(text: str) -> float:
    value = _number(text)
    if value <= 0:
        raise argparse.ArgumentTypeError("must be more than 0")
    return value


def _not_negative(text: str) -> float:
    value = _number(text)
    if value < 0:
        raise argparse.ArgumentTypeError("must be 0 or more")
    return value


def _margin(text: str) -> float:
    value = _number(text)
    if value < 1:
        raise argparse.ArgumentTypeError("must be 1 or more")
    return value


def _number(text: str) -> float:
    try:
        value = float(text)
    except ValueError:
        raise argparse.ArgumentTypeError(f"not a number: {text}") from None
    if not math.isfinite(value):
        raise argparse.ArgumentTypeError(f"not a number: {text}")
    return value


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="wallcal-agent calibrate",
        description="Works out per-gate thresholds for a sensor from a few minutes of an empty room, and prints what "
        "to paste into the config. The agent uses the same serial port, so stop it first: " + STOP_AGENT,
    )
    sensors = parser.add_subparsers(dest="sensor", required=True)
    ld2420 = sensors.add_parser(
        "ld2420",
        help="the LD2420 radar on a serial port (an ld2420_uart input)",
        description="Reads the LD2420's energy frames while the room is empty and suggests the arrive and stay "
        "thresholds for each of its 16 distance gates. Leave the room when it asks you to, and stay out of it until it "
        "is done. It changes nothing in the sensor or the config.",
    )
    ld2420.add_argument(
        "--config",
        default=str(DEFAULT_CONFIG_PATH),
        metavar="PATH",
        help="the config file (default: %(default)s)",
    )
    ld2420.add_argument(
        "--input",
        metavar="ID",
        help="the id of the ld2420_uart input under presence.inputs (not needed when there is only one)",
    )
    ld2420.add_argument(
        "--seconds",
        type=_positive,
        default=60.0,
        metavar="N",
        help="how long to record the empty room (default: %(default)g)",
    )
    ld2420.add_argument(
        "--wait",
        type=_not_negative,
        default=10.0,
        metavar="N",
        help="seconds to leave the room before recording starts (default: %(default)g)",
    )
    ld2420.add_argument(
        "--margin",
        type=_margin,
        default=DEFAULT_MARGIN,
        metavar="X",
        help="how far above each gate's empty-room peak the stay threshold is put, as a factor of at least 1 "
        "(default: %(default)g)",
    )
    ld2420.add_argument(
        "--log-level",
        default="INFO",
        type=str.upper,
        choices=LOG_LEVELS,
        metavar="LEVEL",
        help=f"one of {', '.join(LOG_LEVELS)} (default: INFO)",
    )
    return parser


def main(
    argv: Sequence[str] | None = None,
    *,
    port_factory: PortFactory | None = None,
    clock: Callable[[], float] = time.monotonic,
    sleep: Callable[[float], None] = time.sleep,
    frame_timeout: float = FRAME_WAIT_SECONDS,
    progress_every: float = PROGRESS_SECONDS,
    reader_options: Mapping[str, float] | None = None,
    out: TextIO | None = None,
    err: TextIO | None = None,
) -> int:
    """Runs `calibrate`. Returns 0 when thresholds were suggested, 1 when the sensor could not be read well enough, 2
    when the command line or the config can't be used and 130 after Ctrl-C.

    The rest is for tests: a fake port, a clock and sleep, how long to wait for the first frame and between progress
    lines, extra settings for the reader (its retry and ack times), and where the output goes."""
    args = _parser().parse_args(argv)
    out = out if out is not None else sys.stdout
    err = err if err is not None else sys.stderr
    logging.basicConfig(level=args.log_level, format="%(levelname)s %(name)s: %(message)s")

    try:
        config = load_config(args.config)
    except ConfigError as error:
        print(f"wallcal-agent calibrate: config {args.config}: {error}", file=err)
        return 2
    try:
        selected = select_input(config.presence.inputs, args.input, args.config)
    except UsageError as error:
        print(f"wallcal-agent calibrate: {error}", file=err)
        return 2

    ld = selected.ld2420
    arrive_now = ld.arrive if ld.arrive is not None else FACTORY_ARRIVE
    stay_now = ld.stay if ld.stay is not None else FACTORY_STAY
    calibration = Ld2420Calibration(
        min_m=ld.min_m, max_m=ld.max_m, arrive_now=arrive_now, stay_now=stay_now, margin=args.margin
    )
    recorder = _Recorder(calibration)
    options: dict[str, Any] = dict(reader_options or {})
    if port_factory is not None:
        options["port_factory"] = port_factory
    reader = Ld2420Uart(
        ld.device,
        ld.baud,
        Ld2420Zone(ld.min_m, ld.max_m, arrive_now, stay_now),
        on_frame=recorder.on_frame,
        **options,
    )

    print(f"The agent uses the same serial port, so it must be stopped first: {STOP_AGENT}", file=out)
    try:
        try:
            reader.start(recorder.on_evidence)
        except PresenceError as error:
            print(
                f"wallcal-agent calibrate: could not open {ld.device}: {error}\n"
                f"Is the agent still running? Stop it first: {STOP_AGENT}\n"
                "Otherwise check that this user is in the dialout group, and that the serial port is on and the login "
                "console off (sudo raspi-config, Interface Options, Serial Port).",
                file=err,
            )
            return 1
        print(f"Listening to the LD2420 on {ld.device} ...", file=out)
        if not _wait_for_frame(recorder, clock, sleep, frame_timeout):
            print(_no_frames_message(ld.device, frame_timeout, recorder), file=err)
            return 1

        print(
            f"Leave the room now and keep out of it: recording starts in {args.wait:g} s and lasts {args.seconds:g} s.",
            file=out,
        )
        if args.wait > 0:
            sleep(args.wait)
        print(f"Recording the empty room for {args.seconds:g} s ...", file=out)
        recorder.recording(True)
        _record(recorder, args.seconds, clock, sleep, progress_every, out)
        recorder.recording(False)

        frames = recorder.frames()
        if frames < MIN_FRAMES:
            print(
                f"wallcal-agent calibrate: only {frames} frames in {args.seconds:g} s; at least {MIN_FRAMES} are "
                "needed to say anything about the room. Check the wiring and run it again, perhaps with a longer "
                "--seconds.",
                file=err,
            )
            return 1
        _report(calibration.result(), selected, args, recorder.dropped, out)
        return 0
    except KeyboardInterrupt:
        print("\nInterrupted: nothing was suggested and nothing was changed.", file=err)
        return EXIT_INTERRUPTED
    finally:
        reader.stop()


def _wait_for_frame(
    recorder: _Recorder, clock: Callable[[], float], sleep: Callable[[float], None], timeout: float
) -> bool:
    """Waits for the first full energy frame. False if none came in `timeout` seconds."""
    deadline = clock() + timeout
    while not recorder.first_frame.is_set():
        if clock() >= deadline:
            return False
        sleep(FRAME_POLL_SECONDS)
    return True


def _no_frames_message(device: str, timeout: float, recorder: _Recorder) -> str:
    # Short frames give evidence too, so they are looked for first: only evidence without any frame means text lines.
    if recorder.short_frames:
        return (
            f"wallcal-agent calibrate: the frames from {device} don't carry the 16 gate energies, so it can't be "
            "calibrated. Its firmware may use another layout."
        )
    if recorder.heard:
        return (
            f"wallcal-agent calibrate: the LD2420 on {device} sends text, not energy frames, so it can't be "
            "calibrated. Its firmware refused energy mode."
        )
    return (
        f"wallcal-agent calibrate: no energy frames arrived from {device} in {timeout:g} s. Check the wiring (TX to RX "
        "and RX to TX), the power, and the baud rate."
    )


def _record(
    recorder: _Recorder,
    seconds: float,
    clock: Callable[[], float],
    sleep: Callable[[float], None],
    progress_every: float,
    out: TextIO,
) -> None:
    """Waits out the recording, saying how far it has got every `progress_every` seconds."""
    end = clock() + seconds
    next_progress = clock() + progress_every
    while True:
        left = end - clock()
        if left <= 0:
            return
        sleep(min(TICK_SECONDS, left))
        now = clock()
        if now >= next_progress and end - now > 0:
            print(f"  {recorder.frames()} frames so far, {end - now:.0f} s left", file=out)
            next_progress = now + progress_every


def _report(
    result: Ld2420Result, selected: PresenceInputConfig, args: argparse.Namespace, dropped: bool, out: TextIO
) -> None:
    print(
        f"\nInput {selected.id} on {selected.ld2420.device}: {result.frames} frames of the empty room in "
        f"{args.seconds:g} s.\n",
        file=out,
    )
    for line in result.table():
        print(line, file=out)
    print(file=out)
    if dropped:
        print(
            "Note: the sensor went quiet or the port was lost during the recording, so some frames are missing.\n",
            file=out,
        )
    for note in result.notes():
        print(textwrap.fill(f"Note: {note}", width=NOTE_WIDTH, subsequent_indent="      ") + "\n", file=out)
    print(
        f"Paste this under the `{selected.id}` input in {args.config}, in place of any `thresholds:` there:", file=out
    )
    print(thresholds_block(result.arrive, result.stay), file=out)
    print(f"\nThen start the agent again: {START_AGENT}", file=out)
