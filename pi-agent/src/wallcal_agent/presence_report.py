"""When the agent publishes the presence detail: `pi/presence/<id>`, `pi/presence/distance`, `pi/presence/people` and
`pi/presence/detail`.

Pure, like fusion.py: no I/O, no clock of its own, no threads and no config. Every call is told the time (seconds, from
the same monotonic clock the fusion is given), so a test can play any sequence with exact times and the agent's worker
can sleep until exactly the next moment something is due. Nothing here imports fusion at run time. The values come from
`PresenceFusion.snapshot()`, read under the agent's lock.

The rules (docs/presence-sensing-plan.md section 5.4)

* `pi/presence/<id>` (one per input, only with several inputs): published at once when that input's state (ON, OFF, or
  unknown) differs from what was last published, and for every input after a connect. Not throttled: an input's state
  changes only after its hold, so it cannot flood.
* `pi/presence/distance` (only with an LD2420 input): the smallest distance among the LD2420 inputs that are healthy
  and have one, or "nobody" (None). Published when it goes between nobody and a distance, or moves by at least
  `distance_report_m` from the last distance published, at most once a second (a change inside the second waits for
  the second to be up and is published with the value then). Nothing is published until an LD2420 has reported at
  least once, so a start-up is not announced as "nobody".
* `pi/presence/people` (only with a camera input that has person detection on): how many people the camera counted,
  from the camera input's latest healthy evidence. Published when it is a number (not None) that differs from the
  last one published, at most once a second, and again after every connect. It is never published empty: nothing is
  published until the camera has counted once, and while it has no current count (it can't see, it is switched off, or
  its latest run is too old) the last number stands, as the distance's "no news" does. The detail has the same count
  under the camera's entry.
* `pi/presence/detail`: published when anything except the distance and the people count changes (the fused state,
  `failed`, the mode, and every input's present, healthy, blind and ghosts: see `detail_key`), at most once a second,
  and at least every 30 seconds so that a subscriber is never more than that out of date.
* After a connect (`reset`), what is current is due again, still within the one-a-second limit, which is counted from
  the last publish whether or not it was on this connection.
* Nothing is published while disconnected. That is the agent's rule: it does not call `mark_*` for a publish it did
  not make.

The API, all on `PresenceReporter`

    reporter = PresenceReporter(distance_report_m=0.1, report_inputs=True, report_distance=True, report_people=True)

`report_inputs` is True when there is more than one input, `report_distance` when any input is `ld2420_uart`, and
`report_people` (False by default) when there is a camera input with person detection on.

    reporter.reset()                       # on every connect (and so before the first publish)
    due = reporter.due(snapshot, now)      # what to publish right now: a `Due`
    reporter.next_due(snapshot, now)       # the time the next publish is due (never before `now`), or None

`Due` has `inputs`, a tuple of (input id, state) with the state True, False or None, to publish with
`topics.presence_input_topic` and `topics.presence_input_payload`; `distance`, a `DistanceReport` (with `.metres`, None
for nobody) to publish with `topics.presence_distance_payload`, or None when no distance is due; `people`, the count to
publish with `topics.presence_people_payload`, or None when none is due; and `detail`, True when the detail is due, to
publish with `topics.presence_detail_payload(snapshot)`. After each message has really been published, the agent says
so:

    reporter.mark_input(input_id, state)
    reporter.mark_distance(metres, now)    # `metres`: what `due.distance.metres` was
    reporter.mark_people(people, now)      # `people`: what `due.people` was
    reporter.mark_detail(snapshot, now)

A message that was due but not published (the connection dropped) is simply asked for again by the next `due`.
`next_due` is the earliest time of them, never before `now` (it is `now` when something is due already). There
is always one, because the detail has a keep-alive. The worker's wait is the earliest of that and the fusion's own
deadline. While disconnected nothing can be published, so the agent leaves `next_due` out of its wait (it would be
`now` for ever); a connect calls `reset` and wakes the worker. A change of the distance alone does not move the
fusion's deadline, so on every piece of evidence the agent also compares `next_due` with the time the worker is
sleeping until, and wakes it if it is earlier.

`nearest_distance`, `distance_known` and `camera_people` turn a snapshot into what the distance and people reporters
work with; `due` and `next_due` call them, and they are public so a test or the agent can too.
"""

from collections.abc import Hashable
from dataclasses import dataclass
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from .fusion import FusionSnapshot

# The input types that have a distance to report. Keyed by type, like fusion.DEFAULT_ROLES.
DISTANCE_TYPES = ("ld2420_uart",)
# The input types that have a people count to report.
PEOPLE_TYPES = ("camera",)
# The most often anything is published, seconds.
MIN_INTERVAL = 1.0
# The longest the detail goes without being published, so a subscriber can tell a steady room from a dead agent.
DETAIL_KEEPALIVE = 30.0
# Float slack for "moved by at least the threshold": 0.3 - 0.2 is 0.09999999999999998, and must count as 0.1.
_EPSILON = 1e-9


def nearest_distance(snapshot: "FusionSnapshot") -> float | None:
    """The smallest distance, in metres, among the LD2420 inputs that are healthy and have one. None: nobody.

    `InputSnapshot.distance_m` is already None for an input that is not healthy.
    """
    distances = [
        item.distance_m for item in snapshot.inputs if item.type in DISTANCE_TYPES and item.distance_m is not None
    ]
    return min(distances) if distances else None


def distance_known(snapshot: "FusionSnapshot") -> bool:
    """Whether any LD2420 input has reported at all yet, so that "nobody" is an answer and not just no news."""
    return any(item.type in DISTANCE_TYPES and item.has_evidence for item in snapshot.inputs)


def camera_people(snapshot: "FusionSnapshot") -> int | None:
    """How many people the camera counted, from its latest healthy evidence (`InputSnapshot.people` is already None for
    an input that is not healthy). None: it has no current count, or there is no camera. There is one camera input at
    most, so the first one with a count is the answer."""
    for item in snapshot.inputs:
        if item.type in PEOPLE_TYPES and item.people is not None:
            return item.people
    return None


def detail_key(snapshot: "FusionSnapshot") -> Hashable:
    """Everything whose change makes the detail due: all of it except the distances, people, motion and the reason.

    The reason is left out because it names distances ("radar at 2.1 m"), which move all the time. The detail the
    agent publishes anyway has the latest reason.
    """
    return (
        snapshot.state,
        snapshot.failed,
        snapshot.mode,
        tuple((item.id, item.present, item.healthy, item.blind, item.ghosts) for item in snapshot.inputs),
    )


@dataclass(frozen=True)
class DistanceReport:
    """A distance to publish: `metres`, or None for nobody (an empty payload)."""

    metres: float | None


@dataclass(frozen=True)
class Due:
    """What is to be published right now."""

    # (input id, state) for each input whose state is not what was last published, in config order.
    inputs: tuple[tuple[str, bool | None], ...] = ()
    distance: DistanceReport | None = None
    # How many people the camera counted (0 is a count), or None when no count is due.
    people: int | None = None
    detail: bool = False

    def __bool__(self) -> bool:
        return bool(self.inputs) or self.distance is not None or self.people is not None or self.detail


class DistanceReporter:
    """Throttles `pi/presence/distance`. See the module docstring for the rules."""

    def __init__(self, threshold_m: float, min_interval: float = MIN_INTERVAL) -> None:
        if not threshold_m > 0:
            raise ValueError("the distance threshold must be more than 0")
        self._threshold = threshold_m
        self._interval = min_interval
        # What was last published (None: nobody), and whether there is such a thing (not since a reset).
        self._sent: float | None = None
        self._sent_valid = False
        self._sent_at: float | None = None

    def reset(self) -> None:
        """Makes the current value due again (a connect). The last publish time stands, for the rate limit."""
        self._sent_valid = False

    def wanted(self, value: float | None, known: bool) -> bool:
        """Whether `value` is worth publishing, ignoring the rate limit."""
        if not known:
            return False
        if not self._sent_valid:
            return True
        if (value is None) != (self._sent is None):
            return True
        if value is None or self._sent is None:
            return False
        return abs(value - self._sent) >= self._threshold - _EPSILON

    def next_due(self, value: float | None, known: bool, now: float) -> float | None:
        """When to publish `value`: `now` if it can go at once, later if the rate limit says wait, else None."""
        if not self.wanted(value, known):
            return None
        if self._sent_at is None:
            return now
        return max(now, self._sent_at + self._interval)

    def due(self, value: float | None, known: bool, now: float) -> bool:
        at = self.next_due(value, known, now)
        return at is not None and at <= now

    def mark_published(self, value: float | None, now: float) -> None:
        self._sent = value
        self._sent_valid = True
        self._sent_at = now


class PeopleReporter:
    """Throttles `pi/presence/people`. See the module docstring for the rules."""

    def __init__(self, min_interval: float = MIN_INTERVAL) -> None:
        self._interval = min_interval
        # What was last published, and whether there is such a thing (not since a reset).
        self._sent: int | None = None
        self._sent_valid = False
        self._sent_at: float | None = None

    def reset(self) -> None:
        """Makes the current count due again (a connect). The last publish time stands, for the rate limit."""
        self._sent_valid = False

    def wanted(self, value: int | None) -> bool:
        """Whether `value` is worth publishing, ignoring the rate limit. A count that is not known never is."""
        if value is None:
            return False
        return not self._sent_valid or value != self._sent

    def next_due(self, value: int | None, now: float) -> float | None:
        """When to publish `value`: `now` if it can go at once, later if the rate limit says wait, else None."""
        if not self.wanted(value):
            return None
        if self._sent_at is None:
            return now
        return max(now, self._sent_at + self._interval)

    def due(self, value: int | None, now: float) -> bool:
        at = self.next_due(value, now)
        return at is not None and at <= now

    def mark_published(self, value: int, now: float) -> None:
        self._sent = value
        self._sent_valid = True
        self._sent_at = now


class DetailReporter:
    """Throttles `pi/presence/detail`. It is given `detail_key(snapshot)`, anything hashable that changes when the
    detail should be published."""

    def __init__(self, min_interval: float = MIN_INTERVAL, keepalive: float = DETAIL_KEEPALIVE) -> None:
        self._interval = min_interval
        self._keepalive = keepalive
        self._sent_key: Hashable = None
        self._sent_valid = False
        self._sent_at: float | None = None

    def reset(self) -> None:
        """Makes the current detail due again (a connect). The last publish time stands, for the rate limit."""
        self._sent_valid = False

    def next_due(self, key: Hashable, now: float) -> float:
        """When to publish: `now` if it can go at once, otherwise the time the rate limit or the keep-alive says.

        There is always a next time, because the keep-alive is never off.
        """
        if self._sent_at is None:
            return now
        if not self._sent_valid or key != self._sent_key:
            return max(now, self._sent_at + self._interval)
        return max(now, self._sent_at + self._keepalive)

    def due(self, key: Hashable, now: float) -> bool:
        return self.next_due(key, now) <= now

    def mark_published(self, key: Hashable, now: float) -> None:
        self._sent_key = key
        self._sent_valid = True
        self._sent_at = now


class InputReporter:
    """Tells which inputs' states are not what was last published. No rate limit."""

    def __init__(self) -> None:
        self._sent: dict[str, bool | None] = {}

    def reset(self) -> None:
        """Makes every input due again (a connect)."""
        self._sent.clear()

    def pending(self, states: "tuple[tuple[str, bool | None], ...]") -> tuple[tuple[str, bool | None], ...]:
        """The (id, state) pairs among `states` that differ from what was last published, or were never published."""
        return tuple((key, state) for key, state in states if key not in self._sent or self._sent[key] != state)

    def mark_published(self, input_id: str, state: bool | None) -> None:
        self._sent[input_id] = state


class PresenceReporter:
    """The throttles together, for the agent. See the module docstring."""

    def __init__(
        self, distance_report_m: float, report_inputs: bool, report_distance: bool, report_people: bool = False
    ) -> None:
        self._report_inputs = report_inputs
        self._report_distance = report_distance
        self._report_people = report_people
        self._inputs = InputReporter()
        self._distance = DistanceReporter(distance_report_m)
        self._people = PeopleReporter()
        self._detail = DetailReporter()

    def reset(self) -> None:
        """Call on every connect: everything current is due again, within the rate limits."""
        self._inputs.reset()
        self._distance.reset()
        self._people.reset()
        self._detail.reset()

    def _pending_inputs(self, snapshot: "FusionSnapshot") -> tuple[tuple[str, bool | None], ...]:
        if not self._report_inputs:
            return ()
        return self._inputs.pending(tuple((item.id, item.present) for item in snapshot.inputs))

    def due(self, snapshot: "FusionSnapshot", now: float) -> Due:
        """What to publish right now. Empty (falsy) when nothing is."""
        distance = None
        if self._report_distance:
            value = nearest_distance(snapshot)
            if self._distance.due(value, distance_known(snapshot), now):
                distance = DistanceReport(value)
        people = None
        if self._report_people:
            count = camera_people(snapshot)
            if self._people.due(count, now):
                people = count
        return Due(
            inputs=self._pending_inputs(snapshot),
            distance=distance,
            people=people,
            detail=self._detail.due(detail_key(snapshot), now),
        )

    def next_due(self, snapshot: "FusionSnapshot", now: float) -> float:
        """The earliest time anything is due: `now` if something is due already.

        Always a time, because the detail has a keep-alive.
        """
        times = [self._detail.next_due(detail_key(snapshot), now)]
        if self._pending_inputs(snapshot):
            times.append(now)
        if self._report_distance:
            at = self._distance.next_due(nearest_distance(snapshot), distance_known(snapshot), now)
            if at is not None:
                times.append(at)
        if self._report_people:
            at = self._people.next_due(camera_people(snapshot), now)
            if at is not None:
                times.append(at)
        return min(times)

    def mark_input(self, input_id: str, state: bool | None) -> None:
        self._inputs.mark_published(input_id, state)

    def mark_distance(self, metres: float | None, now: float) -> None:
        self._distance.mark_published(metres, now)

    def mark_people(self, people: int, now: float) -> None:
        self._people.mark_published(people, now)

    def mark_detail(self, snapshot: "FusionSnapshot", now: float) -> None:
        self._detail.mark_published(detail_key(snapshot), now)


__all__ = [
    "DETAIL_KEEPALIVE",
    "DISTANCE_TYPES",
    "MIN_INTERVAL",
    "PEOPLE_TYPES",
    "DetailReporter",
    "DistanceReport",
    "DistanceReporter",
    "Due",
    "InputReporter",
    "PeopleReporter",
    "PresenceReporter",
    "camera_people",
    "detail_key",
    "distance_known",
    "nearest_distance",
]
