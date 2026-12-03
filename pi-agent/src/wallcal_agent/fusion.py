"""Combines what several presence sensors say into the one "someone is there" / "nobody" answer.

Pure, like presence.py: no threads, no I/O and no clock of its own. Every call is told the time (seconds, from a
monotonic clock), so a test can play any sequence of readings with exact times and the agent can wake its worker thread
at exactly the right moment. It imports nothing from `config`, and so no PyYAML, because the `hw-probe` sensor probes
load this package on the Pi's apt packages alone.

Each sensor is an input that hands in `Evidence`: what it thinks, how sure it is, and whether it is working at all.
Every input is debounced on its own with a `PresenceFilter` (each has its own hold), and the confirmed states are then
combined. With one input the combination does nothing, so the answer is exactly that input's filter alone.

A sensor that is broken or silent must not blank the screen. An input that is not healthy, or has no reading yet, takes
no part in the answer, and when no input is left that knows anything, the last answer stands.
"""

from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from typing import Protocol, runtime_checkable

from .hardware import PresenceInput
from .presence import PresenceFilter

FUSION_MODES = ("any",)


@dataclass(frozen=True)
class Evidence:
    """What one input knows at one moment."""

    # None: this input doesn't know (no reading yet, blind, warming up).
    present: bool | None
    # 0 to 1. A plain pin is always 1.
    confidence: float
    # False: the port is lost, no frames arrive, the camera is unplugged or switched off.
    healthy: bool
    distance_m: float | None = None
    people: int | None = None
    # The share of the watched area that moved, 0 to 1.
    motion: float | None = None
    # Monotonic seconds.
    at: float = 0.0


@runtime_checkable
class EvidenceInput(Protocol):
    """A source of evidence. It does no debouncing: the fusion does that.

    Runtime-checkable so the agent can tell an input that already speaks evidence (it has `start` and `stop`) from a
    bare yes/no `PresenceInput` (it has `start` and `close`), which it wraps in a `SwitchInput`.
    """

    def start(self, on_evidence: Callable[[Evidence], None]) -> None:
        """Starts watching. `on_evidence` may be called from any thread, so it must be quick. Raises
        hardware.PresenceError if the input can't be opened."""
        ...

    def stop(self) -> None:
        """Lets go of the input. Safe to call twice, or before `start`."""
        ...


class SwitchInput:
    """A sensor that only says yes or no (the LD2410's OUT pin, or the target flag in its UART frames), as an input.

    It wraps a `PresenceInput`, so the parser and the thread inside that stay as they are.
    """

    def __init__(self, sensor: PresenceInput, clock: Callable[[], float]) -> None:
        self._sensor = sensor
        self._clock = clock

    def start(self, on_evidence: Callable[[Evidence], None]) -> None:
        # A plain yes or no is as sure as it gets, and a sensor that is reporting is working.
        self._sensor.start(
            lambda present: on_evidence(Evidence(present=present, confidence=1.0, healthy=True, at=self._clock()))
        )

    def stop(self) -> None:
        self._sensor.close()


def fuse_any(states: Iterable[tuple[bool | None, bool]]) -> bool | None:
    """Someone is there if any input says so. Takes (confirmed state, healthy) for each input.

    An input that is not healthy is left out. Nobody is there only when no healthy input says someone is and at least
    one healthy input knows. When no healthy input knows, the answer is None and the caller keeps its last one.
    """
    knows = False
    for state, healthy in states:
        if not healthy or state is None:
            continue
        if state:
            return True
        knows = True
    return False if knows else None


class PresenceFusion:
    """Debounces each input with its own `PresenceFilter` and combines their confirmed states into one answer.

    Not safe to share between threads: the caller holds a lock.
    """

    def __init__(self, holds: Mapping[str, float], mode: str = "any") -> None:
        """`holds` is each input's id and its hold in seconds, in config order."""
        if mode not in FUSION_MODES:
            raise ValueError(f"unknown fusion mode {mode!r}")
        if not holds:
            raise ValueError("a fusion needs at least one input")
        self._filters = {input_id: PresenceFilter(hold) for input_id, hold in holds.items()}
        self._healthy = dict.fromkeys(holds, True)
        # When an input's health last changed and the fused answer has not been looked at since. A change of health can
        # change the answer without any filter having a deadline, so the worker has to be woken for it.
        self._due: float | None = None
        self._state: bool | None = None

    @property
    def state(self) -> bool | None:
        """The last answer `tick` handed out, or None before there has been one."""
        return self._state

    @property
    def input_ids(self) -> tuple[str, ...]:
        return tuple(self._filters)

    def update(self, input_id: str, evidence: Evidence) -> None:
        """Takes evidence from one input. An id that is not one of ours is ignored."""
        filt = self._filters.get(input_id)
        if filt is None:
            return
        if evidence.healthy != self._healthy[input_id]:
            self._healthy[input_id] = evidence.healthy
            self._due = evidence.at
        # Evidence from an input that is not working is not to be believed, so it never reaches the filter.
        if evidence.healthy and evidence.present is not None:
            filt.update(evidence.present, evidence.at)

    def tick(self, now: float) -> tuple[bool | None, tuple[tuple[str, bool], ...]]:
        """Returns the new answer if it has changed since the last call (else None), and the inputs that changed.

        The second part is each input whose own confirmed state changed, with the new state, in config order. It is
        for the log, and it can be non-empty while the answer stays put.
        """
        changes = []
        for input_id, filt in self._filters.items():
            changed = filt.tick(now)
            if changed is not None:
                changes.append((input_id, changed))
        self._due = None
        fused = fuse_any((filt.state, self._healthy[input_id]) for input_id, filt in self._filters.items())
        if fused is None or fused == self._state:
            return None, tuple(changes)
        self._state = fused
        return fused, tuple(changes)

    def next_deadline(self) -> float | None:
        """The time `tick` next has something to do, or None when nothing is waiting. May be in the past."""
        deadlines = [d for d in (filt.next_deadline() for filt in self._filters.values()) if d is not None]
        if self._due is not None:
            deadlines.append(self._due)
        return min(deadlines) if deadlines else None
