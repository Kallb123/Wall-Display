"""Writes down what the presence inputs said and what the fusion decided, and reads it back.

Why: a sensor's settings are only ever tuned by sitting in front of it, but the way its readings are combined (the
holds, the roles, the confirm window, the score) can be tuned from a recording of a real evening. The agent (or
`hw-probe presence` on a Pi without the agent set up) records every input's evidence and every change of the fused
answer, with the time, and `wallcal-agent replay` plays that through another config's filters and fusion on a laptop,
and says when the answer would have changed and how that differs from what happened. This module is the file format
that connects the two, so it is deliberately small and has no opinions about either end.

The format is JSON lines, one record per line, `type` first. It holds numbers and short texts only, never images:

    {"type":"start","version":1,"at":12345.678,"wall":1764950000.123,"source":"wallcal-agent 0.1.0",
     "fusion":{...},"inputs":[...]}
    {"type":"evidence","input":"radar","at":12345.9,"present":true,"confidence":1.0,"healthy":true,"distance_m":2.1}
    {"type":"forget","input":"hall_pir","at":12400.0}
    {"type":"state","at":12346.4,"present":true,"reason":"radar at 2.1 m, confirmed by camera: 1 person"}
    {"type":"stop","at":13000.0}

`at` is the agent's monotonic clock in seconds: exactly the times the fusion was given, which is what lets a replay
reproduce the fusion's answers. A monotonic clock means nothing outside the run that made it, so the `start` record also
holds `wall`, the wall-clock time (`time.time()`) at that moment, and `wall_time(at) = wall + (at - start.at)` turns any
time in the segment into a clock time. The `start` record holds the fusion settings and every input's settings as they
were, so a recording can be replayed "as it happened" without any config file, and so a report can say which settings
differ from them.

The file is opened for appending. Every time the agent starts (or `forget` and `stop` are not reached because the power
went) it adds a new `start` record, so one file holds several segments. The monotonic clock may jump between segments
(after a reboot it starts again from near zero), so each segment is read and replayed on its own.

Recording must never break the agent. A write that fails (the disk is full, the card is gone) logs one warning, and from
then on every call does nothing. A line cut short by a power failure is expected, not an error: the reader skips a last
line that is not whole JSON and counts it. A bad line anywhere else means the file is not a recording, and says which.

Like fusion.py, this imports nothing from `config`, and so no PyYAML: `hw-probe` records with it on the Pi's apt
packages alone.
"""

import json
import logging
import math
import os
import threading
import time
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, fields
from typing import Any, TextIO

from .fusion import DEFAULT_ROLES, FUSION_MODES, ROLES, UNCONFIRMABLE, Evidence, FusionInput, FusionSettings

logger = logging.getLogger(__name__)

# The version of the file format. A reader refuses a recording with a greater one, rather than guess what it means.
RECORD_VERSION = 1


class RecordingError(Exception):
    """The file can't be read as a recording. The message names the line: "line 12: ..."."""


# ---------------------------------------------------------------------------------------------------------------------
# One record's worth of data, to and from plain JSON values.
# ---------------------------------------------------------------------------------------------------------------------


def _check_keys(data: Mapping[str, Any], what: str, required: Iterable[str], optional: Iterable[str] = ()) -> None:
    """Raises ValueError for a key that is not known, or one that is missing. Unknown keys are errors, as in the config:
    a recording made by something newer must not be half understood."""
    required = tuple(required)
    allowed = {*required, *optional}
    unknown = sorted(key for key in data if key not in allowed)
    if unknown:
        raise ValueError(f"{what} has unknown {'key' if len(unknown) == 1 else 'keys'}: {', '.join(unknown)}")
    missing = [key for key in required if key not in data]
    if missing:
        raise ValueError(f"{what} is missing {', '.join(missing)}")


def _number(data: Mapping[str, Any], key: str, what: str, *, optional: bool = False) -> float | None:
    """A finite number (a bool is not one), or None where `optional` allows null."""
    value = data.get(key)
    if value is None and optional:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"{what}: {key} must be a number{' or null' if optional else ''}")
    return float(value) if isinstance(value, float) else value


def _text(data: Mapping[str, Any], key: str, what: str) -> str:
    value = data.get(key)
    if not isinstance(value, str):
        raise ValueError(f"{what}: {key} must be text")
    return value


def _flag(data: Mapping[str, Any], key: str, what: str, *, nullable: bool = False) -> bool | None:
    value = data.get(key)
    if isinstance(value, bool) or (nullable and value is None):
        return value
    raise ValueError(f"{what}: {key} must be true or false{' or null' if nullable else ''}")


def _one_of(value: str, choices: Iterable[str], key: str, what: str) -> str:
    choices = tuple(choices)
    if value not in choices:
        raise ValueError(f"{what}: {key} must be one of {', '.join(choices)}")
    return value


def fusion_settings_to_json(settings: FusionSettings) -> dict[str, Any]:
    """Every field of the fusion settings, by name."""
    return {field.name: getattr(settings, field.name) for field in fields(FusionSettings)}


def fusion_settings_from_json(data: Mapping[str, Any]) -> FusionSettings:
    """The fusion settings written by `fusion_settings_to_json`. Raises ValueError for a key that is missing or not
    known, or a value of the wrong kind."""
    what = "fusion"
    _check_keys(data, what, [field.name for field in fields(FusionSettings)])
    veto_after_s = _number(data, "veto_after_s", what, optional=True)
    return FusionSettings(
        mode=_one_of(_text(data, "mode", what), FUSION_MODES, "mode", what),
        hold=_number(data, "hold", what),  # type: ignore[arg-type]
        confirm_window_s=_number(data, "confirm_window_s", what),  # type: ignore[arg-type]
        unconfirmable=_one_of(_text(data, "unconfirmable", what), UNCONFIRMABLE, "unconfirmable", what),
        veto_after_s=veto_after_s,
        on_score=_number(data, "on_score", what),  # type: ignore[arg-type]
        off_score=_number(data, "off_score", what),  # type: ignore[arg-type]
    )


def fusion_input_to_json(spec: FusionInput) -> dict[str, Any]:
    """Every field of one input's settings, by name. The roles are a list, or null for the type's usual roles."""
    data = {field.name: getattr(spec, field.name) for field in fields(FusionInput)}
    data["roles"] = None if spec.roles is None else list(spec.roles)
    return data


def fusion_input_from_json(data: Mapping[str, Any]) -> FusionInput:
    """One input's settings written by `fusion_input_to_json`. Raises ValueError for a key that is missing or not
    known, or a value of the wrong kind."""
    what = "input"
    _check_keys(data, what, [field.name for field in fields(FusionInput)])
    roles = data["roles"]
    if roles is not None:
        if not isinstance(roles, list):
            raise ValueError(f"{what}: roles must be a list or null")
        for role in roles:
            if not isinstance(role, str):
                raise ValueError(f"{what}: roles must be text")
            _one_of(role, ROLES, "a role", what)
    return FusionInput(
        id=_text(data, "id", what),
        hold=_number(data, "hold", what),  # type: ignore[arg-type]
        type=_one_of(_text(data, "type", what), DEFAULT_ROLES, "type", what),
        roles=None if roles is None else tuple(roles),
        weight=_number(data, "weight", what, optional=True),
        decay_s=_number(data, "decay_s", what),  # type: ignore[arg-type]
        trust_within_m=_number(data, "trust_within_m", what, optional=True),
        stale_after=_number(data, "stale_after", what, optional=True),
    )


def evidence_to_json(input_id: str, evidence: Evidence) -> dict[str, Any]:
    """The whole "evidence" record for one input's evidence.

    `present`, `confidence` and `healthy` are always there. The detail an input may not have (`distance_m`, `people`,
    `motion`) is left out when it is None, and the flags (`blind`, `motion_only`, `off`) only when they are true,
    because a radar reports ten times a second and nearly all of that is the same few fields.
    """
    record: dict[str, Any] = {
        "type": "evidence",
        "input": input_id,
        "at": round(evidence.at, 3),
        "present": evidence.present,
        "confidence": round(evidence.confidence, 3),
        "healthy": evidence.healthy,
    }
    if evidence.distance_m is not None:
        record["distance_m"] = round(evidence.distance_m, 3)
    if evidence.people is not None:
        record["people"] = evidence.people
    if evidence.motion is not None:
        record["motion"] = round(evidence.motion, 4)
    if evidence.blind:
        record["blind"] = True
    if evidence.motion_only:
        record["motion_only"] = True
    if evidence.off:
        record["off"] = True
    return record


def evidence_from_json(data: Mapping[str, Any]) -> Evidence:
    """The `Evidence` in an "evidence" record (its `input` is read by the caller). Raises ValueError for a key that
    is missing or not known, or a value of the wrong kind.

    A null `confidence` is read as 0: that is what a confidence that was not a number (and so was written as null)
    comes to, and it must not make the whole recording unreadable.
    """
    what = "evidence"
    _check_keys(
        data,
        what,
        ["type", "input", "at", "present", "confidence", "healthy"],
        ["distance_m", "people", "motion", "blind", "motion_only", "off"],
    )
    if data["type"] != "evidence":
        raise ValueError(f"{what}: type must be evidence")
    _text(data, "input", what)
    people = data.get("people")
    if people is not None and (isinstance(people, bool) or not isinstance(people, int)):
        raise ValueError(f"{what}: people must be a whole number")
    confidence = _number(data, "confidence", what, optional=True)
    return Evidence(
        present=_flag(data, "present", what, nullable=True),
        confidence=0.0 if confidence is None else confidence,
        healthy=bool(_flag(data, "healthy", what)),
        distance_m=_number(data, "distance_m", what, optional=True),
        people=people,
        motion=_number(data, "motion", what, optional=True),
        at=_number(data, "at", what),  # type: ignore[arg-type]
        blind=bool(_flag(data, "blind", what)) if "blind" in data else False,
        motion_only=bool(_flag(data, "motion_only", what)) if "motion_only" in data else False,
        off=bool(_flag(data, "off", what)) if "off" in data else False,
    )


def _finite(value: Any) -> Any:
    """The value with every NaN or infinite number in it replaced by None, so that it is written as null. JSON has no
    way to say NaN, and a sensor that sent one must not stop the recording."""
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, dict):
        return {key: _finite(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_finite(item) for item in value]
    return value


# ---------------------------------------------------------------------------------------------------------------------
# The writer.
# ---------------------------------------------------------------------------------------------------------------------


class PresenceRecorder:
    """Writes the records of one run to a stream, one JSON line each.

    Thread-safe: evidence arrives from the sensors' threads, the fused states from the agent's worker thread. A write
    that fails stops the recording with one warning and never raises, so recording can't take the agent down with it.
    """

    def __init__(
        self,
        stream: TextIO,
        *,
        source: str,
        wall_clock: Callable[[], float] = time.time,
        owns_stream: bool = False,
    ) -> None:
        """`source` says what made the recording ("wallcal-agent 0.1.0"). `wall_clock` is only for the start record.
        `owns_stream`: `close` closes the stream too (it was opened for this recorder)."""
        self._stream = stream
        self._source = source
        self._wall_clock = wall_clock
        self._owns_stream = owns_stream
        self._lock = threading.Lock()
        self._failed = False
        self._closed = False

    @classmethod
    def open(cls, path: str | os.PathLike[str], *, source: str) -> "PresenceRecorder":
        """Opens `path` for appending (an existing recording gains another segment) and records to it. Each line is
        written out as it is made, so a power cut loses at most the last one. Raises OSError if it can't be opened."""
        stream = open(path, "a", encoding="utf-8", newline="\n", buffering=1)  # noqa: SIM115 (closed by `close`)
        return cls(stream, source=source, owns_stream=True)

    @property
    def failed(self) -> bool:
        """A write failed, and recording has stopped."""
        return self._failed

    def start(self, inputs: Sequence[FusionInput], settings: FusionSettings, at: float) -> None:
        """Begins a segment: the inputs and fusion settings the evidence that follows is for, and what time it is."""
        self._write(
            lambda: {
                "type": "start",
                "version": RECORD_VERSION,
                "at": round(at, 3),
                "wall": round(self._wall_clock(), 3),
                "source": self._source,
                "fusion": fusion_settings_to_json(settings),
                "inputs": [fusion_input_to_json(item) for item in inputs],
            },
            flush=True,
        )

    def evidence(self, input_id: str, evidence: Evidence) -> None:
        """One input's evidence, as the fusion was given it."""
        self._write(lambda: evidence_to_json(input_id, evidence))

    def forget(self, input_id: str, at: float) -> None:
        """The fusion was told to forget an input (its connection was lost), at this time."""
        self._write(lambda: {"type": "forget", "input": input_id, "at": round(at, 3)})

    def state(self, present: bool, reason: str, at: float) -> None:
        """The fused answer changed."""
        self._write(lambda: {"type": "state", "at": round(at, 3), "present": present, "reason": reason})

    def stop(self, at: float) -> None:
        """Ends the segment cleanly, and flushes. It doesn't close the stream: see `close`."""
        self._write(lambda: {"type": "stop", "at": round(at, 3)}, flush=True)

    def close(self) -> None:
        """Closes the stream if this recorder opened it. Safe to call twice. Later calls do nothing."""
        with self._lock:
            if self._closed:
                return
            self._closed = True
            if not self._owns_stream:
                return
            try:
                self._stream.close()
            except (OSError, ValueError) as error:
                self._fail(error)

    def _write(self, make: Callable[[], dict[str, Any]], *, flush: bool = False) -> None:
        with self._lock:
            if self._failed or self._closed:
                return
            try:
                line = json.dumps(_finite(make()), separators=(",", ":"), allow_nan=False)
                self._stream.write(line + "\n")
                if flush:
                    self._stream.flush()
            except (OSError, ValueError) as error:
                self._fail(error)

    def _fail(self, error: Exception) -> None:
        """Stops recording, with one warning (the caller holds the lock)."""
        if not self._failed:
            self._failed = True
            logger.warning("Presence recording stopped: %s", error)


# ---------------------------------------------------------------------------------------------------------------------
# The reader.
# ---------------------------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class RecordedEvidence:
    """One "evidence" record."""

    input_id: str
    evidence: Evidence


@dataclass(frozen=True)
class RecordedForget:
    """One "forget" record: the fusion was told the input is gone."""

    input_id: str
    at: float


@dataclass(frozen=True)
class RecordedState:
    """One "state" record: the fused answer changed to this, for this reason, as it happened."""

    at: float
    present: bool
    reason: str


@dataclass(frozen=True)
class Segment:
    """One run of the agent (or of the probe): from a `start` record to its `stop`, or to where the file ends."""

    # What made it, as given to `PresenceRecorder`: "wallcal-agent 0.1.0".
    source: str
    # `time.time()` when it started, which is `start_at` on the monotonic clock.
    wall: float
    start_at: float
    # The stop record's time, else the last record's (or `start_at` when there is none).
    end_at: float
    # It ended with a stop record. False: the agent died, or the power went.
    stopped: bool
    inputs: tuple[FusionInput, ...]
    settings: FusionSettings
    # The evidence and the forgettings, in the order they were written: the order the fusion saw them.
    events: tuple[RecordedEvidence | RecordedForget, ...]
    # The fused answer's changes, as they happened.
    states: tuple[RecordedState, ...]

    def wall_time(self, at: float) -> float:
        """The wall-clock time (seconds since the epoch) of a time on this segment's monotonic clock."""
        return self.wall + (at - self.start_at)


@dataclass(frozen=True)
class Recording:
    segments: tuple[Segment, ...]
    # Lines skipped: a last line cut short by a power failure is skipped and counted, not an error.
    skipped: int


class _SegmentBuilder:
    """A segment while it is being read."""

    def __init__(self, source: str, wall: float, at: float, inputs: tuple[FusionInput, ...], settings: FusionSettings):
        self.source = source
        self.wall = wall
        self.start_at = at
        self.last_at = at
        self.stopped_at: float | None = None
        self.inputs = inputs
        self.settings = settings
        self.events: list[RecordedEvidence | RecordedForget] = []
        self.states: list[RecordedState] = []

    def build(self) -> Segment:
        stopped = self.stopped_at is not None
        return Segment(
            source=self.source,
            wall=self.wall,
            start_at=self.start_at,
            end_at=self.stopped_at if self.stopped_at is not None else self.last_at,
            stopped=stopped,
            inputs=self.inputs,
            settings=self.settings,
            events=tuple(self.events),
            states=tuple(self.states),
        )


def _read_start(data: dict[str, Any]) -> _SegmentBuilder:
    _check_keys(data, "start", ["type", "version", "at", "wall", "source", "fusion", "inputs"])
    version = data["version"]
    if isinstance(version, bool) or not isinstance(version, int):
        raise ValueError("start: version must be a whole number")
    if version > RECORD_VERSION:
        raise ValueError(
            f"this recording is format version {version}, made by a newer version of the software "
            f"(this one reads up to version {RECORD_VERSION})"
        )
    if not isinstance(data["fusion"], dict):
        raise ValueError("start: fusion must be an object")
    if not isinstance(data["inputs"], list) or not all(isinstance(item, dict) for item in data["inputs"]):
        raise ValueError("start: inputs must be a list of objects")
    at = _number(data, "at", "start")
    return _SegmentBuilder(
        source=_text(data, "source", "start"),
        wall=_number(data, "wall", "start"),  # type: ignore[arg-type]
        at=at,  # type: ignore[arg-type]
        inputs=tuple(fusion_input_from_json(item) for item in data["inputs"]),
        settings=fusion_settings_from_json(data["fusion"]),
    )


def read_recording(lines: Iterable[str]) -> Recording:
    """Reads a recording from its lines. Raises RecordingError, naming the line, for anything that is not one.

    Blank lines are ignored. Only the last line may be broken (cut short when the power went): it is skipped and
    counted. Evidence for an input that is not in the segment's `inputs` is kept, because a replay may rename inputs.
    """
    numbered = [(number, line.strip()) for number, line in enumerate(lines, start=1)]
    numbered = [(number, line) for number, line in numbered if line]
    segments: list[Segment] = []
    current: _SegmentBuilder | None = None
    ended = False  # the last segment has had its stop record, and no start has followed
    skipped = 0
    for index, (number, line) in enumerate(numbered):
        try:
            try:
                data = json.loads(line)
            except ValueError as error:
                if index == len(numbered) - 1:
                    skipped += 1
                    break
                raise ValueError(f"not JSON ({error})") from error
            if not isinstance(data, dict):
                raise ValueError("not a JSON object")
            kind = data.get("type")
            if kind == "start":
                new = _read_start(data)
                if current is not None:
                    segments.append(current.build())
                current, ended = new, False
                continue
            if kind not in ("evidence", "forget", "state", "stop"):
                raise ValueError(f"unknown record type {kind!r}" if "type" in data else "record has no type")
            if current is None:
                raise ValueError(f"a {kind} record comes before any start record")
            if ended:
                raise ValueError(f"a {kind} record comes after a stop record and before the next start")
            _read_record(kind, data, current)
            if kind == "stop":
                ended = True
        except ValueError as error:
            raise RecordingError(f"line {number}: {error}") from error
    if current is not None:
        segments.append(current.build())
    return Recording(tuple(segments), skipped)


def _read_record(kind: str, data: dict[str, Any], segment: _SegmentBuilder) -> None:
    """Adds one evidence, forget, state or stop record to the segment it belongs to."""
    if kind == "evidence":
        evidence = evidence_from_json(data)
        segment.events.append(RecordedEvidence(data["input"], evidence))
        at = evidence.at
    elif kind == "forget":
        _check_keys(data, "forget", ["type", "input", "at"])
        at = _number(data, "at", "forget")  # type: ignore[assignment]
        segment.events.append(RecordedForget(_text(data, "input", "forget"), at))
    elif kind == "state":
        _check_keys(data, "state", ["type", "at", "present", "reason"])
        at = _number(data, "at", "state")  # type: ignore[assignment]
        present = _flag(data, "present", "state")
        segment.states.append(RecordedState(at, bool(present), _text(data, "reason", "state")))
    else:
        _check_keys(data, "stop", ["type", "at"])
        at = _number(data, "at", "stop")  # type: ignore[assignment]
        segment.stopped_at = at
    segment.last_at = at


def load_recording(path: str | os.PathLike[str]) -> Recording:
    """Reads the recording in a file. Raises OSError if it can't be read, RecordingError if it isn't one."""
    with open(path, encoding="utf-8") as stream:
        try:
            return read_recording(stream)
        except UnicodeDecodeError as error:
            raise RecordingError(f"not a text file ({error})") from error
