"""`hw-probe presence`: run the agent's presence inputs, filters and fusion live, and optionally record them.

The other sensor probes ask one sensor questions. This one runs the whole presence chain the way the agent does, for
a Pi that has no agent set up yet (no config file, no MQTT, no PyYAML): each input you name on the command line is
started as the agent would start it, its evidence goes into a `PresenceFusion` with the mode you choose, and a loop
ticks the fusion at its deadlines. What is printed live, and summarised at the end, is what the agent would have
decided: when each input's own filter confirmed a change, and when the fused answer changed and why.

With `--record FILE` the same JSON lines are written that `wallcal-agent --record-presence` writes (the format is in
the agent's `presence_record.py`), by the agent's own `PresenceRecorder`. The file can then be replayed off the Pi, with
another config's holds, roles and fusion mode, with `wallcal-agent replay`. That is the point of the probe: record an
evening of real life once, then try settings on a laptop.

The inputs are the three the agent can read without any other service: the OUT pin (`--gpio`), the LD2410 over its
serial port (`--ld2410`) and the LD2420 over its serial port (`--ld2420`). The camera is not offered, because it needs
the vision service and the agent's config to start; record it with the agent's own `--record-presence`.

It reuses the agent's code throughout (`GpioPresence`, `Ld2410Uart`, `Ld2420Uart` and `Ld2420Zone` with the factory
thresholds, `SwitchInput`, `PresenceFusion`, `PresenceRecorder`), found by `agent_code`. Each input reads on its own
thread (the agent's own) and calls back with evidence, which is handed to the fusion and the recorder under one lock,
just as the agent's `_on_presence_evidence` does. The main thread is the worker: it ticks the fusion when its next
deadline comes, looks for Enter between waits and, when the time is up (or Enter, or Ctrl-C), stops the inputs and
writes the summary. Ctrl-C is not an error here. It ends the recording the same way Enter does, so the file always has
its stop record and is closed properly.

The analysis is in plain functions over the recorded, timestamped changes, so it is tested with made-up ones.
"""

import argparse
import contextlib
import math
import os
import threading
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import TYPE_CHECKING, Any

from . import __version__
from .agent_code import AgentCodeMissing, ensure_agent_code, library_hint
from .context import Context
from .report import Section, Status, Table

if TYPE_CHECKING:
    from wallcal_agent.fusion import Evidence, EvidenceInput, FusionInput, PresenceFusion
    from wallcal_agent.presence_record import PresenceRecorder

# Mirrors of the agent's config defaults (a test checks them), so `--help` needs nothing from the agent.
DEFAULT_PIN = 27
DEFAULT_DEVICE = "/dev/serial0"
DEFAULT_LD2410_BAUD = 256000
# The LD2420's baud rate is found by trying the likely speeds, as the agent does when `baud` is not given.
AUTO_BAUD = "auto"
UART_BAUDS = (9600, 19200, 38400, 57600, 115200, 230400, 256000, 460800)
DEFAULT_HOLD_MS = 500
MAX_HOLD_MS = 10000
DEFAULT_MIN_M = 0.0
DEFAULT_MAX_M = 11.2
MODES = ("any", "confirm", "score")

# The longest the main loop sleeps before looking at the clock, Enter and the fusion's deadline again. A new reading
# can bring the deadline forward, and Enter has to be noticed in good time.
POLL_SECONDS = 0.1
# The shortest sleep, so that a deadline that does not clear (it should not happen) can't make the loop spin.
MIN_SLEEP_SECONDS = 0.005
# What the recording says made it.
SOURCE = f"hw-probe {__version__}"

REPLAY_NOTE = (
    "Replay it off the Pi: wallcal-agent replay {path} --config your-config.yaml --rename ld2420=radar. The "
    "recorded input ids are the ones in the table (gpio, ld2410, ld2420), so --rename maps them to your config's. "
    "Replay re-runs each input's hold, roles, weight, decay and stale time and the whole fusion block; it can't change "
    "what a sensor reported (the LD2420's zone and thresholds), so record again for those."
)
CAMERA_NOTE = (
    "The camera is not an input of this probe, because it needs the vision service. To record it with the others, "
    "run the agent with --record-presence FILE."
)


@dataclass
class InputStats:
    """What one input did, as plain lists of (time, state) changes. Times are seconds on the monotonic clock."""

    id: str
    type: str
    readings: int = 0
    # The input's own confirmed state (after its hold), each time it changed, the first one included.
    confirmed: list[tuple[float, bool]] = field(default_factory=list)
    # Whether the input was NOT working, each time that changed; the first reading is the first entry.
    unhealthy: list[tuple[float, bool]] = field(default_factory=list)
    # The last evidence, for the distance on the live line.
    last: "Evidence | None" = None


def add_arguments(parser: argparse.ArgumentParser) -> None:
    parser.description = (
        "Run the agent's presence inputs, filters and fusion live, and optionally record them with --record, for "
        "wallcal-agent replay. Give at least one of --gpio, --ld2410 and --ld2420. The camera is not offered here "
        "(it needs the vision service): record it with the agent's --record-presence."
    )
    parser.add_argument(
        "--gpio",
        type=int,
        nargs="?",
        const=DEFAULT_PIN,
        metavar="PIN",
        help=f"read the sensor's OUT pin on this BCM GPIO as input 'gpio' (just --gpio: {DEFAULT_PIN})",
    )
    parser.add_argument(
        "--ld2410",
        nargs="?",
        const=DEFAULT_DEVICE,
        metavar="DEVICE",
        help=f"read an LD2410 on this serial port as input 'ld2410' (just --ld2410: {DEFAULT_DEVICE})",
    )
    parser.add_argument(
        "--ld2410-baud",
        type=int,
        choices=UART_BAUDS,
        default=DEFAULT_LD2410_BAUD,
        help=f"the LD2410's serial speed (default: {DEFAULT_LD2410_BAUD})",
    )
    parser.add_argument(
        "--ld2420",
        nargs="?",
        const=DEFAULT_DEVICE,
        metavar="DEVICE",
        help=f"read an LD2420 on this serial port as input 'ld2420' (just --ld2420: {DEFAULT_DEVICE})",
    )
    parser.add_argument(
        "--ld2420-baud",
        choices=[AUTO_BAUD, *(str(baud) for baud in UART_BAUDS)],
        default=AUTO_BAUD,
        help=f"the LD2420's serial speed (default: {AUTO_BAUD}, which tries the likely ones)",
    )
    parser.add_argument(
        "--min-m",
        type=float,
        default=DEFAULT_MIN_M,
        metavar="M",
        help=f"the LD2420 only counts someone at least this far away (default: {DEFAULT_MIN_M:g})",
    )
    parser.add_argument(
        "--max-m",
        type=float,
        default=DEFAULT_MAX_M,
        metavar="M",
        help=f"the LD2420 only counts someone at most this far away (default: {DEFAULT_MAX_M:g})",
    )
    parser.add_argument(
        "--hold-ms",
        type=int,
        default=DEFAULT_HOLD_MS,
        metavar="N",
        help=f"each input's presence hold, as the agent's hold_ms (default: {DEFAULT_HOLD_MS})",
    )
    parser.add_argument(
        "--mode",
        choices=MODES,
        default="any",
        help="how the inputs are combined, as the agent's presence.fusion.mode (default: any)",
    )
    parser.add_argument(
        "--minutes",
        type=float,
        metavar="N",
        help="how long to run (default: until you press Enter or Ctrl-C; with no terminal, --minutes is required)",
    )
    parser.add_argument(
        "--record",
        metavar="FILE",
        help="write the evidence and fused states to this JSON lines file, for wallcal-agent replay (appends)",
    )


# --- Analysis: plain functions over (time, state) changes. Times are seconds on the monotonic clock. ---


def seconds_on(changes: Sequence[tuple[float, bool]], start: float, end: float) -> float:
    """How long the state was True between `start` and `end`. Before the first change it counts as False."""
    total = 0.0
    on_since: float | None = None
    for at, state in changes:
        if state and on_since is None:
            on_since = at
        elif not state and on_since is not None:
            total += max(0.0, min(at, end) - max(on_since, start))
            on_since = None
    if on_since is not None:
        total += max(0.0, end - max(on_since, start))
    return total


def change_count(changes: Sequence[tuple[float, bool]]) -> int:
    """How many times the state changed. The first entry is the first answer, not a change."""
    return max(len(changes) - 1, 0)


def format_duration(seconds: float) -> str:
    """A length of time in the units that read best: "42 s", "4 min 05 s", "2 h 07 min"."""
    whole = round(seconds)
    if whole < 60:
        return f"{whole} s"
    if whole < 3600:
        return f"{whole // 60} min {whole % 60:02d} s"
    return f"{whole // 3600} h {whole % 3600 // 60:02d} min"


def format_distance(distance_m: float | None) -> str:
    return "" if distance_m is None else f"{distance_m:.1f} m"


def state_word(present: bool) -> str:
    return "someone there" if present else "nobody"


def clock_text(wall: float) -> str:
    """A wall-clock time as the local time of day."""
    return datetime.fromtimestamp(wall).strftime("%H:%M:%S")


def input_line(wall: float, input_id: str, present: bool, distance_m: float | None) -> str:
    """The live line for one input's confirmed change."""
    return f"{clock_text(wall)}  {input_id:<8} {state_word(present):<13} {format_distance(distance_m)}".rstrip()


def fused_line(wall: float, present: bool, reason: str) -> str:
    """The live line for a change of the fused answer."""
    return f"{clock_text(wall)}  {'FUSED':<8} {state_word(present):<13} {reason}".rstrip()


def input_rows(stats: Sequence[InputStats], start: float, end: float) -> list[list[str]]:
    """The summary table's rows: readings, time saying someone is there, confirmed changes and time not working."""
    return [
        [
            item.id,
            item.type,
            str(item.readings),
            format_duration(seconds_on(item.confirmed, start, end)),
            str(change_count(item.confirmed)),
            format_duration(seconds_on(item.unhealthy, start, end)),
        ]
        for item in stats
    ]


def fused_summary(fused: Sequence[tuple[float, bool]], start: float, end: float) -> str:
    """One line on the fused answer: its changes, and how much of the run someone was there."""
    changes = change_count(fused)
    there = seconds_on(fused, start, end)
    total = max(end - start, 1e-9)
    return (
        f"{changes} change{'s' if changes != 1 else ''}; someone was there for {format_duration(there)} "
        f"of the {format_duration(total)} recorded ({100 * there / total:.0f}%)"
    )


def size_text(size: int) -> str:
    if size < 1024:
        return f"{size} bytes"
    if size < 1024 * 1024:
        return f"{size / 1024:.0f} KB"
    return f"{size / 1024 / 1024:.1f} MB"


# --- The real inputs. Tests replace these. ---


def build_inputs(args: argparse.Namespace, clock: Callable[[], float]) -> "list[tuple[FusionInput, EvidenceInput]]":
    """The inputs named on the command line, built as the agent builds them (nothing is started). Bare yes/no inputs
    are wrapped in `SwitchInput`, which stamps their evidence with `clock`."""
    from wallcal_agent.fusion import FusionInput, SwitchInput

    hold = args.hold_ms / 1000
    items: list[tuple[FusionInput, EvidenceInput]] = []
    if args.gpio is not None:
        from wallcal_agent.hardware.gpio import GpioPresence

        items.append((FusionInput("gpio", hold, type="gpio"), SwitchInput(GpioPresence(args.gpio), clock)))
    if args.ld2410 is not None:
        from wallcal_agent.hardware.ld2410 import Ld2410Uart

        sensor = Ld2410Uart(args.ld2410, args.ld2410_baud, clock=clock)
        items.append((FusionInput("ld2410", hold, type="ld2410_uart"), SwitchInput(sensor, clock)))
    if args.ld2420 is not None:
        from wallcal_agent.hardware.ld2420 import FACTORY_ARRIVE, FACTORY_STAY, Ld2420Uart, Ld2420Zone

        zone = Ld2420Zone(args.min_m, args.max_m, FACTORY_ARRIVE, FACTORY_STAY)
        baud = None if args.ld2420_baud == AUTO_BAUD else int(args.ld2420_baud)
        items.append(
            (FusionInput("ld2420", hold, type="ld2420_uart"), Ld2420Uart(args.ld2420, baud, zone, clock=clock))
        )
    return items


def open_recorder(path: str) -> "PresenceRecorder":
    """The recording file, opened for appending. Raises OSError. Tests replace this."""
    from wallcal_agent.presence_record import PresenceRecorder

    return PresenceRecorder.open(path, source=SOURCE)


def make_fusion(inputs: "Sequence[FusionInput]", mode: str) -> "tuple[PresenceFusion, Any]":
    """The fusion, and the settings it was made with (which the recording keeps)."""
    from wallcal_agent.fusion import FusionSettings, PresenceFusion

    settings = FusionSettings(mode=mode)
    return PresenceFusion(inputs, settings), settings


# --- The run ---

PIN_HINT = (
    "Check that your user is in the gpio group and that the pin is the BCM number, not the header position. For a "
    "serial port, check that it is switched on and the login console off (sudo raspi-config, Interface Options, "
    "Serial Port) and that your user is in the dialout group. If the Pi agent is running, stop it first: it uses "
    "the same pins and ports."
)


class PresenceProbe:
    def __init__(
        self,
        args: argparse.Namespace,
        ctx: Context,
        section: Section,
        *,
        wall_clock: Callable[[], float],
    ) -> None:
        self.args = args
        self.ctx = ctx
        self.section = section
        self._wall_clock = wall_clock
        self._lock = threading.Lock()
        self.fusion: PresenceFusion | None = None
        self.recorder: PresenceRecorder | None = None
        self.stats: dict[str, InputStats] = {}
        self.fused: list[tuple[float, bool]] = []
        # The records handed to the recorder, for the summary (start, every evidence and state, and stop).
        self.records = 0
        # When the run began, on both clocks, to turn a monotonic time into a wall-clock one.
        self.started = 0.0
        self._wall_started = 0.0
        self.ended = 0.0
        self.how_it_ended = "time"

    def wall(self, at: float) -> float:
        return self._wall_started + (at - self.started)

    def say(self, line: str) -> None:
        self.ctx.say(line)

    # --- Evidence, from each input's own thread ---

    def on_evidence(self, input_id: str, evidence: "Evidence") -> None:
        """Hands one input's evidence to the fusion and the recorder, as the agent's `_on_presence_evidence` does."""
        with self._lock:
            fusion = self.fusion
            if fusion is None:
                return
            fusion.update(input_id, evidence)
            item = self.stats[input_id]
            item.readings += 1
            item.last = evidence
            unhealthy = not evidence.healthy
            if not item.unhealthy or item.unhealthy[-1][1] != unhealthy:
                item.unhealthy.append((evidence.at, unhealthy))
            if self.recorder is not None:
                self.recorder.evidence(input_id, evidence)
                self.records += 1

    # --- The worker: tick the fusion when it is due ---

    def tick(self, now: float) -> None:
        """Ticks the fusion at `now`, notes what changed, and prints it."""
        lines: list[str] = []
        with self._lock:
            fusion = self.fusion
            assert fusion is not None
            changed, input_changes = fusion.tick(now)
            for input_id, state in input_changes:
                item = self.stats[input_id]
                item.confirmed.append((now, state))
                distance = item.last.distance_m if item.last is not None else None
                lines.append(input_line(self.wall(now), input_id, state, distance if state else None))
            if changed is not None:
                self.fused.append((now, changed))
                lines.append(fused_line(self.wall(now), changed, fusion.reason))
                if self.recorder is not None:
                    self.recorder.state(changed, fusion.reason, now)
                    self.records += 1
        for line in lines:
            self.say(line)

    def watch(self, seconds: float | None) -> None:
        """Runs the loop until the time is up, Enter is pressed or Ctrl-C. Never raises KeyboardInterrupt."""
        clock = self.ctx.monotonic
        deadline = math.inf if seconds is None else clock() + seconds
        interactive = self.ctx.prompter.interactive
        try:
            while True:
                now = clock()
                if now >= deadline:
                    self.how_it_ended = "time"
                    return
                with self._lock:
                    assert self.fusion is not None
                    due = self.fusion.next_deadline()
                if due is not None and due <= now:
                    self.tick(now)
                if interactive and self.ctx.prompter.poll_enter(0):
                    self.how_it_ended = "Enter"
                    return
                wait = min(POLL_SECONDS, deadline - now)
                if due is not None:
                    wait = min(wait, due - now)
                self.ctx.sleep(max(wait, MIN_SLEEP_SECONDS))
        except KeyboardInterrupt:
            self.how_it_ended = "Ctrl-C"

    # --- The result ---

    def summarise(self, inputs: "Sequence[FusionInput]", mode: str, record_path: str | None) -> None:
        section = self.section
        start, end = self.started, self.ended
        section.fact("Inputs", ", ".join(f"{spec.id} ({spec.type})" for spec in inputs))
        section.fact("Fusion mode", mode)
        section.fact("Hold", f"{self.args.hold_ms} ms on each input")
        section.fact("Duration", f"{format_duration(end - start)} (ended by {self.how_it_ended})")
        if record_path is not None:
            section.fact("Record file", record_path)
        for item in self.stats.values():
            if item.readings == 0:
                section.add(
                    f"Input {item.id}",
                    Status.FAIL,
                    "gave no readings at all: check its wiring, port and speed (and that the agent is stopped)",
                )
        section.tables.append(
            Table(
                "Inputs",
                ["Input", "Type", "Readings", "Someone there", "Confirmed changes", "Not working"],
                input_rows(list(self.stats.values()), start, end),
            )
        )
        section.add("Fused answer", Status.INFO, fused_summary(self.fused, start, end))
        for item in self.stats.values():
            lost = seconds_on(item.unhealthy, start, end)
            if lost > 0:
                section.add(
                    f"Input {item.id} not working",
                    Status.INFO,
                    f"{format_duration(lost)}: the fusion leaves a failed input out, so it never reads as nobody there",
                )
        if record_path is not None:
            self._summarise_recording(record_path)
        section.notes.append(CAMERA_NOTE)

    def _summarise_recording(self, path: str) -> None:
        section = self.section
        recorder = self.recorder
        if recorder is not None and recorder.failed:
            section.add("Recording", Status.FAIL, f"writing {path} stopped part-way (see the warning above)")
            return
        size = ""
        with contextlib.suppress(OSError):
            size = f", {size_text(os.path.getsize(path))} in the file"
        section.add("Recording", Status.PASS, f"{self.records} records written to {path}{size}")
        section.notes.append(REPLAY_NOTE.format(path=path))


def run(
    args: argparse.Namespace,
    ctx: Context,
    *,
    build_inputs: "Callable[[argparse.Namespace, Callable[[], float]], list[tuple[FusionInput, EvidenceInput]]]" = (
        build_inputs
    ),
    open_recorder: "Callable[[str], PresenceRecorder]" = open_recorder,
    wall_clock: Callable[[], float] = time.time,
) -> Section:
    section = Section("Presence recording")
    problem = check_options(args, ctx)
    if problem is not None:
        section.add("Options", Status.FAIL, problem)
        return section
    try:
        ensure_agent_code()
    except AgentCodeMissing as error:
        section.add("Pi agent code", Status.FAIL, str(error))
        return section

    probe = PresenceProbe(args, ctx, section, wall_clock=wall_clock)
    try:
        items = build_inputs(args, ctx.monotonic)
    except Exception as error:
        section.add("Inputs", Status.FAIL, _explain(error))
        return section
    specs = [spec for spec, _ in items]
    try:
        fusion, settings = make_fusion(specs, args.mode)
    except ValueError as error:
        section.add("Fusion", Status.FAIL, str(error))
        return section
    if args.record is not None:
        try:
            probe.recorder = open_recorder(args.record)
        except OSError as error:
            section.add("Record file", Status.FAIL, f"can't write {args.record}: {error.strerror or error}")
            return section

    probe.stats = {spec.id: InputStats(spec.id, spec.type) for spec in specs}
    started: list[EvidenceInput] = []
    try:
        probe.started = ctx.monotonic()
        probe._wall_started = wall_clock()
        probe.ended = probe.started
        if probe.recorder is not None:
            probe.recorder.start(specs, settings, probe.started)
            probe.records += 1
        probe.fusion = fusion
        for spec, source in items:
            try:
                source.start(lambda evidence, input_id=spec.id: probe.on_evidence(input_id, evidence))
            except Exception as error:
                section.add(f"Input {spec.id}", Status.FAIL, _explain(error))
                return section
            started.append(source)
        seconds = None if args.minutes is None else args.minutes * 60
        ctx.say(
            "Running "
            + ", ".join(spec.id for spec in specs)
            + (f" for {args.minutes:g} min" if seconds is not None else "")
            + (". Press Enter to stop (Ctrl-C works too)." if ctx.prompter.interactive else ". Ctrl-C stops it.")
        )
        if args.record is not None:
            ctx.say(f"Recording to {args.record}.")
        probe.watch(seconds)
    except KeyboardInterrupt:
        # Ctrl-C before the loop (while an input was starting): still end the recording cleanly.
        probe.how_it_ended = "Ctrl-C"
    finally:
        for source in started:
            with contextlib.suppress(Exception):
                source.stop()
        probe.ended = max(ctx.monotonic(), probe.started)
        if probe.recorder is not None:
            probe.recorder.stop(probe.ended)
            probe.records += 1
            probe.recorder.close()
    probe.summarise(specs, args.mode, args.record)
    return section


def check_options(args: argparse.Namespace, ctx: Context) -> str | None:
    """What is wrong with the options, or None. Nothing is opened yet."""
    if args.gpio is None and args.ld2410 is None and args.ld2420 is None:
        return "no input to read: give at least one of --gpio, --ld2410 and --ld2420"
    if args.ld2410 is not None and args.ld2410 == args.ld2420:
        return f"--ld2410 and --ld2420 are both {args.ld2410}: one serial port can't hold two sensors"
    if not 0 <= args.hold_ms <= MAX_HOLD_MS:
        return f"--hold-ms must be from 0 to {MAX_HOLD_MS}"
    if args.min_m < 0 or args.max_m <= args.min_m:
        return "--min-m must be 0 or more, and --max-m more than --min-m"
    if args.minutes is not None and not (0 < args.minutes < 24 * 60 * 31):
        return "--minutes must be more than 0"
    if args.minutes is None and not ctx.prompter.interactive:
        return (
            "there is no terminal to press Enter on, so say how long to run with --minutes N "
            "(or run it from a terminal, where Enter or Ctrl-C ends it)"
        )
    return None


def _explain(error: Exception) -> str:
    text = " ".join(str(error).split()) or type(error).__name__
    hint = library_hint(text)
    return f"{text}. Install it with: {hint}" if hint else f"{text}. {PIN_HINT}"
