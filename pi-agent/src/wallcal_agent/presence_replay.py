"""`wallcal-agent replay`: plays a presence recording through another config's filters and fusion.

A recording (presence_record.py) holds what every input said and when the fused answer changed. The way those readings
are combined (each input's hold, roles, weight and decay, `trust_within_m`, `stale_after`, and the whole `fusion`
block) can be tuned from it without sitting in front of the sensor again: this feeds the same evidence to a fresh
`PresenceFusion` built from another config, on any machine, and says when the answer would have changed and how that
differs from what happened.

What it can't do is change what a sensor itself reported. An LD2420's zone and thresholds, a camera's motion and person
settings, and the camera's own gate (which followed the original fused state) are all already baked into the evidence.
Record again to try those.

The engine mirrors the agent's worker thread (`Agent._presence_loop` and `run_presence_work`): evidence is applied at
its recorded time, and between readings the fusion is ticked at every deadline it asks for. Replaying a segment with the
settings it was recorded with gives the changes that were recorded, to within the moment the worker woke up after a
deadline, which is what the default report checks. Everything but `main` is pure and imports no PyYAML (so, like
fusion.py, it loads on a bare Pi); `main` imports the config loader only when it is given `--config`.
"""

import argparse
import sys
import textwrap
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, fields
from datetime import datetime, tzinfo
from pathlib import Path
from typing import Any, TextIO

from .fusion import DEFAULT_ROLES, FusionInput, FusionSettings, PresenceFusion
from .presence_record import (
    RecordedEvidence,
    RecordedForget,
    Recording,
    RecordingError,
    Segment,
    load_recording,
)

# How many ticks one reading or one stretch of quiet may take before the engine decides a deadline is stuck. A real
# fusion needs a handful (each filter, the stale check, the outer hold, a ghost, a veto), so this is never reached
# unless something is wrong, and then the replay carries on rather than hang.
MAX_TICKS_PER_STEP = 1000
# Two times closer than this are "the same" in the table's offset column, so rounding doesn't show as "+0.0 s".
OFFSET_RESOLUTION_S = 0.05
DEFAULT_TOLERANCE_S = 2.0

_DAYS = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


# ---------------------------------------------------------------------------------------------------------------------
# The engine.
# ---------------------------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Change:
    """The fused answer changing: someone arrived or left, at a time on the segment's monotonic clock."""

    at: float
    present: bool
    reason: str


@dataclass(frozen=True)
class ReplayResult:
    changes: tuple[Change, ...]
    # `PresenceFusion.ghosts` at the end: triggers that nothing confirmed, per input.
    ghosts: dict[str, int]
    # Recorded inputs (by their new name) that the fusion doesn't have, so what they said was left out.
    ignored_inputs: tuple[str, ...]
    # The fusion's inputs that said nothing in the segment (renamed wrongly, or not recorded).
    unheard_inputs: tuple[str, ...]


def replay_segment(
    segment: Segment,
    inputs: Sequence[FusionInput],
    settings: FusionSettings,
    rename: Mapping[str, str] | None = None,
) -> ReplayResult:
    """Runs a segment's evidence through a new fusion built from `inputs` and `settings`.

    `rename` maps a recorded input id to the id the fusion knows it by, for a config whose inputs are called something
    else. Evidence for an id the fusion doesn't have is dropped and named in `ignored_inputs`.

    Like the agent's worker, it ticks at every deadline the fusion asks for, then applies the next reading, then ticks
    again (a reading can bring a deadline forward, or make one due now). A deadline already in the past (the fusion may
    say so) is ticked at the latest time already ticked, so time never runs backwards.
    """
    renames = rename or {}
    fusion = PresenceFusion(inputs, settings)
    known = set(fusion.input_ids)
    changes: list[Change] = []
    state = {"last_tick": segment.start_at}  # a dict, so the inner function can change it

    def drain(until: float) -> None:
        """Ticks at every deadline up to `until`, the way the worker wakes for each."""
        previous: tuple[float, float] | None = None
        for _ in range(MAX_TICKS_PER_STEP):
            deadline = fusion.next_deadline()
            if deadline is None or deadline > until:
                return
            now = max(deadline, state["last_tick"])
            if previous == (deadline, now):
                # Ticking at this time didn't clear the deadline, and ticking again would do the same.
                return
            previous = (deadline, now)
            changed, _ = fusion.tick(now)
            state["last_tick"] = now
            if changed is not None:
                changes.append(Change(now, changed, fusion.reason))

    heard: set[str] = set()
    ignored: dict[str, None] = {}
    for event in segment.events:
        input_id = renames.get(event.input_id, event.input_id)
        at = event.evidence.at if isinstance(event, RecordedEvidence) else event.at
        if input_id not in known:
            ignored[input_id] = None
            continue
        drain(at)
        if isinstance(event, RecordedEvidence):
            fusion.update(input_id, event.evidence)
            heard.add(input_id)
        else:
            fusion.forget(input_id, at)
        drain(at)
    drain(segment.end_at)

    return ReplayResult(
        changes=tuple(changes),
        ghosts=dict(fusion.ghosts),
        ignored_inputs=tuple(ignored),
        unheard_inputs=tuple(input_id for input_id in fusion.input_ids if input_id not in heard),
    )


@dataclass(frozen=True)
class Match:
    """One row of the comparison: a recorded change and a replayed one that agree, or one that has no partner."""

    recorded: Change | None
    replayed: Change | None


def compare(recorded: Sequence[Change], replayed: Sequence[Change], tolerance: float) -> list[Match]:
    """Pairs each recorded change with a replayed one of the same kind (both on or both off) at most `tolerance`
    seconds away, going through both in time order and taking the earliest pair each time. What has no partner is
    returned on its own. The result is in time order."""
    matches: list[Match] = []
    i = j = 0
    while i < len(recorded) and j < len(replayed):
        before, after = recorded[i], replayed[j]
        if before.present == after.present and abs(before.at - after.at) <= tolerance:
            matches.append(Match(before, after))
            i += 1
            j += 1
        elif before.at <= after.at:
            matches.append(Match(before, None))
            i += 1
        else:
            matches.append(Match(None, after))
            j += 1
    matches.extend(Match(change, None) for change in recorded[i:])
    matches.extend(Match(None, change) for change in replayed[j:])
    return matches


def time_present(changes: Sequence[Change], start: float, end: float) -> float:
    """Seconds between `start` and `end` with someone there. Before the first change counts as nobody, because nothing
    had said otherwise, and a change outside the span only moves where it begins."""
    total = 0.0
    since: float | None = None
    for change in changes:
        at = min(max(change.at, start), end)
        if change.present:
            if since is None:
                since = at
        elif since is not None:
            total += at - since
            since = None
    if since is not None:
        total += end - since
    return total


# ---------------------------------------------------------------------------------------------------------------------
# The report.
# ---------------------------------------------------------------------------------------------------------------------


def _number(value: float) -> str:
    return f"{value:g}"


def _duration(seconds: float) -> str:
    """ "5 h 37 min", "12 min 5 s" or "45 s": whole units, rounded to the second."""
    total = round(seconds)
    hours, rest = divmod(total, 3600)
    minutes, secs = divmod(rest, 60)
    if hours:
        return f"{hours} h {minutes} min"
    if minutes:
        return f"{minutes} min {secs} s" if secs else f"{minutes} min"
    return f"{secs} s"


def _local(wall: float, tz: tzinfo | None) -> datetime:
    return datetime.fromtimestamp(wall, tz)


def _clock(moment: datetime) -> str:
    return f"{moment.hour:02d}:{moment.minute:02d}:{moment.second:02d}"


def _date(moment: datetime) -> str:
    return f"{_DAYS[moment.weekday()]} {moment.day} {_MONTHS[moment.month - 1]} {moment.year}"


def _offset(replayed: Change, recorded: Change) -> str:
    delta = replayed.at - recorded.at
    return "" if abs(delta) < OFFSET_RESOLUTION_S else f" ({delta:+.1f} s)"


def _value(name: str, value: Any) -> str:
    """One setting's value, for "mode confirm -> any" and "hold 0.5 s -> 1 s"."""
    if value is None:
        return "none"
    if isinstance(value, (tuple, list)):
        return "+".join(value) or "none"
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        unit = " m" if name.endswith("_m") else " s" if name in _SECONDS else ""
        return f"{_number(value)}{unit}"
    return str(value)


# The settings in seconds (the ones that don't say so in their name).
_SECONDS = frozenset({"hold", "stale_after", "confirm_window_s", "veto_after_s", "decay_s"})


def _differences(
    segment: Segment, inputs: Sequence[FusionInput], settings: FusionSettings, rename: Mapping[str, str]
) -> list[str]:
    """What differs between the segment's recorded settings and the ones replayed, as phrases. Recorded inputs are
    matched to the replayed ones by their new name; an input only one side has is left to the notes."""
    differing: list[str] = []
    for field in fields(FusionSettings):
        old, new = getattr(segment.settings, field.name), getattr(settings, field.name)
        if old != new:
            differing.append(f"fusion {field.name} {_value(field.name, old)} -> {_value(field.name, new)}")
    recorded = {rename.get(item.id, item.id): item for item in segment.inputs}
    for spec in inputs:
        before = recorded.get(spec.id)
        if before is None:
            continue
        for field in fields(FusionInput):
            if field.name == "id":
                continue
            old, new = getattr(before, field.name), getattr(spec, field.name)
            # A role list of None means the type's own, and is the same as writing those out.
            if field.name == "roles":
                old, new = _roles(before), _roles(spec)
            if old != new:
                differing.append(f"{spec.id} {field.name} {_value(field.name, old)} -> {_value(field.name, new)}")
    return differing


def _roles(spec: FusionInput) -> tuple[str, ...]:
    return tuple(spec.roles) if spec.roles is not None else DEFAULT_ROLES[spec.type]


def _wrapped(prefix: str, text: str) -> str:
    return textwrap.fill(prefix + text, width=118, subsequent_indent=" " * 2, break_long_words=False)


def _inputs_line(segment: Segment) -> str:
    counts: dict[str, int] = {}
    for event in segment.events:
        if isinstance(event, RecordedEvidence):
            counts[event.input_id] = counts.get(event.input_id, 0) + 1
    parts = []
    seen = set()
    for spec in segment.inputs:
        seen.add(spec.id)
        parts.append(f"{spec.id} ({spec.type}, {_readings(counts.get(spec.id, 0))})")
    parts.extend(f"{input_id} ({_readings(count)})" for input_id, count in counts.items() if input_id not in seen)
    return ", ".join(parts) if parts else "none"


def _readings(count: int) -> str:
    return f"{count} reading{'' if count == 1 else 's'}"


def segment_report(
    segment: Segment,
    result: ReplayResult,
    *,
    name: str,
    number: int,
    total: int,
    inputs: Sequence[FusionInput],
    settings: FusionSettings,
    config_name: str | None,
    rename: Mapping[str, str],
    tolerance: float,
    tz: tzinfo | None = None,
) -> str:
    """The text for one replayed segment: what it was, what differs, a table of changes and the totals."""
    start = _local(segment.wall_time(segment.start_at), tz)
    end = _local(segment.wall_time(segment.end_at), tz)
    span = f"{_clock(start)} to {_clock(end)}"
    midnight = start.date() != end.date()
    if midnight:
        span = f"{_clock(start)} to {_date(end)} {_clock(end)}"
    lines = [
        f"{name}, segment {number} of {total}: {_date(start)} {span} "
        f"({_duration(segment.end_at - segment.start_at)}), from {segment.source}",
        _wrapped("Inputs: ", _inputs_line(segment)),
    ]
    differing = _differences(segment, inputs, settings, rename)
    if config_name is None:
        lines.append("Replayed with the settings it was recorded with.")
    elif differing:
        lines.append(_wrapped(f"Replayed with {config_name}. Settings that differ: ", "; ".join(differing)))
    else:
        lines.append(f"Replayed with {config_name}. Its settings are the ones the recording was made with.")

    notes = []
    if result.ignored_inputs:
        where = config_name or "the settings"
        notes.append(
            f"the recording has {_plural('input', result.ignored_inputs)} {', '.join(result.ignored_inputs)}, "
            f"which {where} doesn't have (left out)."
        )
    if result.unheard_inputs:
        where = config_name or "the settings"
        unheard = ", ".join(result.unheard_inputs)
        notes.append(f"{where}'s {_plural('input', result.unheard_inputs)} {unheard} never said anything.")
    if not segment.stopped:
        notes.append("this segment didn't end with a stop record (the agent was killed or the power went).")
    if notes:
        lines.append(_wrapped("Notes: ", " ".join(notes)))

    recorded = [Change(state.at, state.present, state.reason) for state in segment.states]
    matches = compare(recorded, result.changes, tolerance)
    lines.append("")
    lines.extend(_table(segment, matches, midnight, tz))
    lines.append("")
    same = sum(1 for match in matches if match.recorded is not None and match.replayed is not None)
    lines.append(
        f"Changes: {len(recorded)} recorded, {len(result.changes)} replayed, "
        f"{same} the same within {_number(tolerance)} s."
    )
    lines.append(
        f"Someone there: {_duration(time_present(recorded, segment.start_at, segment.end_at))} recorded, "
        f"{_duration(time_present(result.changes, segment.start_at, segment.end_at))} replayed."
    )
    if settings.mode == "confirm" or any(result.ghosts.values()):
        counts = ", ".join(f"{input_id} {count}" for input_id, count in result.ghosts.items())
        lines.append(f"Possible ghosts (replayed): {counts}.")
    return "\n".join(lines)


def _plural(word: str, items: Sequence[str]) -> str:
    return word if len(items) == 1 else word + "s"


def _table(segment: Segment, matches: Sequence[Match], with_date: bool, tz: tzinfo | None) -> list[str]:
    """The changes, one row each: the time, what was recorded, what was replayed (and how far off), and the reason."""
    rows = []
    for match in matches:
        first = match.replayed or match.recorded
        assert first is not None
        moment = _local(segment.wall_time(first.at), tz)
        when = f"{moment.day} {_MONTHS[moment.month - 1]} {_clock(moment)}" if with_date else _clock(moment)
        recorded = "-" if match.recorded is None else _word(match.recorded)
        replayed = "-" if match.replayed is None else _word(match.replayed)
        if match.recorded is not None and match.replayed is not None:
            replayed += _offset(match.replayed, match.recorded)
        rows.append((when, recorded, replayed, first.reason))
    if not rows:
        return ["No changes, recorded or replayed."]
    headers = ("Time", "Recorded", "Replayed", "Reason (replayed, else recorded)")
    widths = [max(len(headers[column]), *(len(row[column]) for row in rows)) for column in range(3)]
    lines = []
    for row in (headers, *rows):
        cells = [row[column].ljust(widths[column]) for column in range(3)]
        lines.append(("  " + "  ".join(cells) + "  " + row[3]).rstrip())
    return lines


def _word(change: Change) -> str:
    return "on" if change.present else "off"


# ---------------------------------------------------------------------------------------------------------------------
# The command.
# ---------------------------------------------------------------------------------------------------------------------


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="wallcal-agent replay",
        description="Plays a presence recording (made with `wallcal-agent --record-presence FILE` or "
        "`hw-probe presence --record FILE`) through the filters and fusion of a config, and prints when the fused "
        "answer would have changed and how that differs from what happened. It can't change what a sensor itself "
        "reported (the LD2420's zone and thresholds, the camera's detection settings): record again for those.",
    )
    parser.add_argument("file", metavar="FILE", help="the recording (JSON lines)")
    parser.add_argument(
        "--config",
        metavar="PATH",
        help="replay with this config's presence inputs and fusion (each input's hold, roles, weight, decay, "
        "trust_within_m and stale_after, and the fusion block). Left out, each segment is replayed with the settings "
        "it was recorded with, which checks that the replay matches what the Pi did",
    )
    parser.add_argument(
        "--rename",
        action="append",
        default=[],
        metavar="OLD=NEW",
        help="the recording's input OLD is the config's input NEW (repeat for several). Needs --config",
    )
    parser.add_argument(
        "--tolerance",
        type=float,
        default=DEFAULT_TOLERANCE_S,
        metavar="SECONDS",
        help="how far apart a recorded and a replayed change may be and still count as the same (default: %(default)s)",
    )
    parser.add_argument(
        "--segment",
        type=int,
        metavar="N",
        help="replay only the Nth run in the file, counting from 1 (default: every run)",
    )
    return parser


def _parse_renames(items: Sequence[str]) -> dict[str, str]:
    """Reads the `OLD=NEW` pairs. Raises ValueError for one that isn't, or names an id twice."""
    renames: dict[str, str] = {}
    for item in items:
        old, separator, new = item.partition("=")
        old, new = old.strip(), new.strip()
        if not separator or not old or not new:
            raise ValueError(f"--rename {item!r} must be OLD=NEW")
        if old in renames:
            raise ValueError(f"--rename {old} is given twice")
        renames[old] = new
    if len(set(renames.values())) != len(renames):
        raise ValueError("--rename: two inputs can't be renamed to the same name")
    return renames


def _recorded_ids(recording: Recording) -> set[str]:
    ids: set[str] = set()
    for segment in recording.segments:
        ids.update(item.id for item in segment.inputs)
        ids.update(event.input_id for event in segment.events if isinstance(event, (RecordedEvidence, RecordedForget)))
    return ids


def main(
    argv: Sequence[str] | None = None,
    *,
    out: TextIO | None = None,
    err: TextIO | None = None,
    tz: tzinfo | None = None,
) -> int:
    """Runs `replay`. Returns 0 after a replay, and 2 when the command line, the recording or the config can't be used.

    `tz` is the time zone the times are shown in (default: this computer's), for tests."""
    out = out if out is not None else sys.stdout
    err = err if err is not None else sys.stderr
    args = _parser().parse_args(argv)

    def fail(message: str) -> int:
        print(f"wallcal-agent replay: {message}", file=err)
        return 2

    if not args.tolerance >= 0:
        return fail("--tolerance must be 0 or more")
    try:
        renames = _parse_renames(args.rename)
    except ValueError as error:
        return fail(str(error))
    if renames and args.config is None:
        return fail("--rename needs --config: without one the recorded input names are used as they are")

    try:
        recording = load_recording(args.file)
    except OSError as error:
        return fail(f"can't read {args.file}: {error.strerror or error}")
    except RecordingError as error:
        return fail(f"{args.file}: {error}")
    if not recording.segments:
        return fail(f"{args.file} has no recording in it")
    total = len(recording.segments)
    if args.segment is not None and not 1 <= args.segment <= total:
        return fail(
            f"--segment {args.segment}: {args.file} has {total} segment{'' if total == 1 else 's'} (1 to {total})"
        )
    missing = sorted(set(renames) - _recorded_ids(recording))
    if missing:
        return fail(f"--rename: {args.file} has no input called {', '.join(missing)}")

    config_inputs: list[FusionInput] | None = None
    config_settings: FusionSettings | None = None
    if args.config is not None:
        # Imported here: the engine and the report load without PyYAML, and only this needs it.
        from .config import ConfigError, load_config

        try:
            config = load_config(args.config)
        except ConfigError as error:
            return fail(f"config {args.config}: {error}")
        config_inputs = [item.fusion_input() for item in config.presence.effective_inputs()]
        config_settings = config.presence.fusion.fusion_settings()

    name = Path(args.file).name
    config_name = None if args.config is None else Path(args.config).name
    if recording.skipped:
        print(
            f"Skipped {recording.skipped} line at the end of {name} that was cut short (the power probably went).",
            file=out,
        )
    chosen = range(1, total + 1) if args.segment is None else [args.segment]
    for position, number in enumerate(chosen):
        segment = recording.segments[number - 1]
        inputs = list(segment.inputs) if config_inputs is None else config_inputs
        settings = segment.settings if config_settings is None else config_settings
        try:
            result = replay_segment(segment, inputs, settings, renames)
        except ValueError as error:
            return fail(f"segment {number}: {error}")
        if position or recording.skipped:
            print(file=out)
        print(
            segment_report(
                segment,
                result,
                name=name,
                number=number,
                total=total,
                inputs=inputs,
                settings=settings,
                config_name=config_name,
                rename=renames,
                tolerance=args.tolerance,
                tz=tz,
            ),
            file=out,
        )
    return 0
