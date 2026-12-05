"""Combines what several presence sensors say into the one "someone is there" / "nobody" answer.

Pure, like presence.py: no threads, no I/O and no clock of its own. Every call is told the time (seconds, from a
monotonic clock), so a test can play any sequence of readings with exact times and the agent can wake its worker thread
at exactly the right moment. It imports nothing from `config`, and so no PyYAML, because the `hw-probe` sensor probes
load this package on the Pi's apt packages alone.

Each sensor is an input that hands in `Evidence`: what it thinks, how sure it is, and whether it is working at all.
Every input is debounced on its own with a `PresenceFilter` (each has its own hold), and the confirmed states are then
combined by one of three modes, whose answer goes through one more `PresenceFilter` (`FusionSettings.hold`) before it
is the fused state. With one input the combination does nothing, whatever the mode is set to, so the answer is exactly
that input's filter alone.

`any`: someone is there if any input says so. The most sensitive and the easiest to predict.

`confirm`: arriving needs agreement, staying needs only one. Each input has roles. A trigger (a radar) starts an
arrival, and a confirmer (a camera that sees a person) must agree within `confirm_window_s`, either side. Someone close
enough to a trigger (`trust_within_m`) needs no confirming. When no confirmer is able to see (unplugged, in the dark),
`unconfirmable` says whether the trigger is trusted or the answer waits. Presence stays while any input with the hold
role says someone is there, and an input with the veto role can end it early. A trigger nothing confirms is counted as
a possible ghost, per input.

`score`: each input adds its weight times its confidence while it says someone is there, and fades out over `decay_s`
after it stops. On at `on_score`, off below the lower `off_score`.

A sensor that is broken or silent must not blank the screen. An input that is not healthy, is blind (it works but
can't see), or has no reading yet, takes no part in the answer, and when no input is left that knows anything, the last
answer stands.

An input can also go quiet on purpose: one that only speaks when something changes (a Zigbee PIR over MQTT) says
nothing in a quiet room, so silence alone means nothing, but a sensor that has been gone for hours is not a sensor that
sees nobody. `FusionInput.stale_after` says how long without healthy evidence makes an input stale. A stale input is
left out exactly like an unhealthy one, and so is one the agent has to `forget` (the broker connection is lost, so
nothing can be heard). Either way its filter starts afresh, so an old yes can never come back for a moment when the
input is heard again: its first reading has to hold like a first reading.
"""

import math
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from typing import Protocol, runtime_checkable

from .hardware import PresenceInput
from .presence import PresenceFilter

FUSION_MODES = ("any", "confirm", "score")
# What an input may do in `confirm` mode: start an arrival, confirm someone else's, keep presence on, or end it early.
ROLES = ("trigger", "confirm", "hold", "veto")
# What `confirm` mode does when no input that can confirm is able to see.
UNCONFIRMABLE = ("trust_trigger", "wait")
# Keyed by input type, including the types still to come (the camera and other sensors over MQTT), so that adding one
# is a config change and not a fusion change. A camera's motion alone can only trigger: see `Evidence.motion_only`.
DEFAULT_ROLES: dict[str, tuple[str, ...]] = {
    "gpio": ("trigger", "hold"),
    "ld2410_uart": ("trigger", "hold"),
    "ld2420_uart": ("trigger", "hold"),
    "camera": ("trigger", "confirm", "hold"),
    "mqtt": ("trigger", "hold"),
}
DEFAULT_WEIGHTS: dict[str, float] = {"gpio": 0.8, "ld2410_uart": 1.0, "ld2420_uart": 1.0, "camera": 1.0, "mqtt": 0.6}
# In `score` mode a yes from motion alone counts this share of its input's weight, so a camera's motion is worth half
# a person it has seen.
MOTION_WEIGHT_FACTOR = 0.5
# In `score` mode, how long an input's yes takes to fade out after it stops saying so. Seconds.
DEFAULT_DECAY_S = 5.0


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
    # The input works but can't see (a camera in the dark). `present` is None with it: blind is "don't know", never
    # "nobody".
    blind: bool = False
    # A yes from motion alone (a camera that saw something move but no person yet). It can start an arrival, but never
    # confirm one or keep presence on.
    motion_only: bool = False
    # Switched off by the camera switch or by its off_hours. It comes with blind=True and present None, so the fusion
    # leaves the input out exactly as it does a blind one: switched off is "don't know", never "nobody". Only the
    # wording of the reasons and the detail differ.
    off: bool = False


@dataclass(frozen=True)
class FusionInput:
    """One input as the fusion sees it: its own hold, and what it may do."""

    id: str
    # The input's own `PresenceFilter` hold. Seconds.
    hold: float
    # One of the keys of DEFAULT_ROLES.
    type: str = "gpio"
    # None: DEFAULT_ROLES[type].
    roles: tuple[str, ...] | None = None
    # For `score` mode. None: DEFAULT_WEIGHTS[type].
    weight: float | None = None
    # For `score` mode. Seconds.
    decay_s: float = DEFAULT_DECAY_S
    # For `confirm` mode: a trigger whose evidence puts someone nearer than this needs no confirming. Metres.
    trust_within_m: float | None = None
    # How long without healthy evidence makes the input stale and leaves it out, counted from the last evidence. None:
    # never (an input that only speaks on change must not fail in a quiet room). An input that has not been heard yet is
    # never stale. Seconds.
    stale_after: float | None = None


@dataclass(frozen=True)
class FusionSettings:
    """How the inputs are combined. Only some settings mean anything in each mode; the rest are left alone."""

    mode: str = "any"
    # One more `PresenceFilter` on the combined answer. Seconds.
    hold: float = 0.0
    # `confirm`: how far apart, either way, a trigger and a confirmation may be. Seconds.
    confirm_window_s: float = 5.0
    # `confirm`: one of UNCONFIRMABLE.
    unconfirmable: str = "trust_trigger"
    # `confirm`: how long a veto input must have seen nobody to end presence. None: no veto. Seconds.
    veto_after_s: float | None = None
    # `score`: on at or above `on_score`, off below `off_score`.
    on_score: float = 1.0
    off_score: float = 0.4


@dataclass(frozen=True)
class InputSnapshot:
    """One input as `PresenceFusion.snapshot` reports it, for `pi/presence/detail` and `pi/presence/<id>`."""

    id: str
    # One of the keys of DEFAULT_ROLES.
    type: str
    # The input's own confirmed state (after its hold). None when it has no reading, or is failed or blind: exactly
    # what `pi/presence/<id>` carries.
    present: bool | None
    healthy: bool
    blind: bool
    # Switched off (the camera switch, or its off_hours). It is blind too.
    off: bool
    # Triggers that nothing confirmed, plus times it was vetoed.
    ghosts: int
    # What the latest evidence says, only while the input is healthy (a failed input's last reading is stale). None
    # for an input that has none to give (a plain pin) or has not reported yet.
    distance_m: float | None
    people: int | None
    motion: float | None
    # Whether the input has handed in any evidence at all yet, which `distance_m` being None does not say.
    has_evidence: bool


@dataclass(frozen=True)
class FusionSnapshot:
    """Everything `PresenceFusion` can tell about itself at one moment, as plain values."""

    # `PresenceFusion.mode`: one input is always "any".
    mode: str
    # The fused answer, or None before there has been one.
    state: bool | None
    # Why, or "" before there has been an answer.
    reason: str
    # Every input has failed, and the last answer stands.
    failed: bool
    # In config order.
    inputs: tuple[InputSnapshot, ...]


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


class _Period:
    """When something started and, once it has stopped, when it ended."""

    def __init__(self) -> None:
        self.start: float | None = None
        self.end: float | None = None

    @property
    def going(self) -> bool:
        return self.start is not None and self.end is None

    def set(self, on: bool, when: float) -> None:
        """Starts the period, or ends it, if `on` says it has changed."""
        if on and not self.going:
            self.start = when
            self.end = None
        elif not on and self.going:
            self.end = when

    def counts(self, since: float) -> bool:
        """Whether it is still going, or ended after `since` (so something that ended before it can't come back)."""
        return self.start is not None and (self.end is None or self.end > since)


def _gap(a: _Period, b: _Period) -> float:
    """Seconds between two periods, 0 when they overlap. Both must have started."""
    assert a.start is not None and b.start is not None
    a_end = math.inf if a.end is None else a.end
    b_end = math.inf if b.end is None else b.end
    return max(0.0, max(a.start, b.start) - min(a_end, b_end))


class _Input:
    """Everything the fusion keeps about one input."""

    def __init__(self, spec: FusionInput) -> None:
        if spec.type not in DEFAULT_ROLES:
            raise ValueError(f"input {spec.id!r} has an unknown type {spec.type!r}")
        roles = DEFAULT_ROLES[spec.type] if spec.roles is None else tuple(spec.roles)
        for role in roles:
            if role not in ROLES:
                raise ValueError(f"input {spec.id!r} has an unknown role {role!r}")
        self.id = spec.id
        self.type = spec.type
        self.roles = roles
        self.weight = DEFAULT_WEIGHTS[spec.type] if spec.weight is None else spec.weight
        self.decay_s = spec.decay_s
        self.trust_within_m = spec.trust_within_m
        self.hold = spec.hold
        self.stale_after = spec.stale_after
        self.filter = PresenceFilter(spec.hold)
        self.healthy = True
        # When the latest healthy evidence was handed in, which `stale_after` counts from. None: not heard yet.
        self.heard_at: float | None = None
        # Left out because it went quiet for `stale_after` (and not because it said it was broken, or was forgotten).
        self.stale = False
        self.blind = False
        # Switched off on purpose. Like blind, it is left out of the answer.
        self.off = False
        # The latest evidence, and the latest healthy yes in it (it keeps the distance, people and motion_only of the
        # last time the input saw someone, which is what the reasons and the score go by once it has stopped).
        self.evidence: Evidence | None = None
        self.last_yes: Evidence | None = None
        # The confirmed state last looked at, so a change of it can be dated from the filter.
        self.seen: bool | None = None
        # While it says yes, while it says yes as a confirmer (a motion-only yes can't confirm), and while it says no.
        self.yes = _Period()
        self.confirming = _Period()
        self.no = _Period()
        # When a trigger's yes that nothing has confirmed yet becomes a possible ghost. None: not waiting.
        self.ghost_due: float | None = None

    @property
    def live(self) -> bool:
        """Takes part in the answer. A blind input is left out like a broken one: its last yes is stale, and a dark
        room must not hold the screen on after someone has gone."""
        return self.healthy and not self.blind

    @property
    def knows(self) -> bool:
        return self.live and self.filter.state is not None

    @property
    def says_yes(self) -> bool:
        return self.live and self.filter.state is True

    @property
    def motion_only(self) -> bool:
        return self.last_yes is not None and self.last_yes.motion_only

    @property
    def is_trigger(self) -> bool:
        return "trigger" in self.roles and self.says_yes

    @property
    def is_holding(self) -> bool:
        return "hold" in self.roles and self.says_yes and not self.motion_only

    @property
    def can_confirm(self) -> bool:
        """Able to see: if it said nobody, that would mean something."""
        return (
            "confirm" in self.roles and self.knows and self.evidence is not None and self.evidence.present is not None
        )

    @property
    def is_trusted(self) -> bool:
        """A trigger so close that it needs no confirming."""
        yes = self.last_yes
        return (
            self.is_trigger
            and self.trust_within_m is not None
            and yes is not None
            and yes.distance_m is not None
            and yes.distance_m < self.trust_within_m
        )

    @property
    def amount(self) -> float:
        """What this input adds to the score while it says someone is there."""
        yes = self.last_yes
        if not self.knows or yes is None:
            return 0.0
        return self.weight * (MOTION_WEIGHT_FACTOR if yes.motion_only else 1.0) * yes.confidence

    def describe(self) -> str:
        """Its id, with how far away and how many people it saw if it said."""
        text = self.id
        yes = self.last_yes
        if yes is not None and yes.distance_m is not None:
            text += f" at {yes.distance_m:.1f} m"
        if yes is not None and yes.people is not None:
            text += f": {yes.people} person" if yes.people == 1 else f": {yes.people} people"
        return text

    def state_word(self) -> str:
        """Why it can't see."""
        if not self.healthy:
            return "failed"
        if self.off:
            return "switched off"
        return "blind" if self.blind else "has no reading"


def _join(names: Iterable[str]) -> str:
    """ "a", "a and b", "a, b and c"."""
    items = list(names)
    return items[0] if len(items) == 1 else ", ".join(items[:-1]) + " and " + items[-1] if items else ""


def _number(value: float) -> str:
    """At most two decimals, without trailing zeros: 1.4, 60, 0.35."""
    return f"{value:.2f}".rstrip("0").rstrip(".")


class PresenceFusion:
    """Debounces each input with its own `PresenceFilter` and combines their confirmed states into one answer.

    Not safe to share between threads: the caller holds a lock.
    """

    def __init__(
        self, inputs: Mapping[str, float] | Iterable[FusionInput], settings: FusionSettings | None = None
    ) -> None:
        """`inputs` is each input in config order. A mapping of id to hold in seconds is shorthand for plain "gpio"
        inputs with their default roles and weight."""
        settings = settings or FusionSettings()
        if settings.mode not in FUSION_MODES:
            raise ValueError(f"unknown fusion mode {settings.mode!r}")
        if settings.unconfirmable not in UNCONFIRMABLE:
            raise ValueError(f"unknown fusion unconfirmable {settings.unconfirmable!r}")
        specs = (
            [FusionInput(id=input_id, hold=hold) for input_id, hold in inputs.items()]
            if isinstance(inputs, Mapping)
            else list(inputs)
        )
        if not specs:
            raise ValueError("a fusion needs at least one input")
        ids = [spec.id for spec in specs]
        if len(set(ids)) != len(ids):
            raise ValueError("fusion input ids must be unique")
        self._settings = settings
        self._inputs = [_Input(spec) for spec in specs]
        self._by_id = {item.id: item for item in self._inputs}
        # The outer hold. The mode's answer is `_raw`, and the fused state is what that has held for.
        self._outer = PresenceFilter(settings.hold)
        self._raw: bool | None = None
        self._raw_reason = ""
        # When `_raw` last went on, and last went off from on. Evidence that ended before the last off can't bring it
        # back (the veto and a normal leave must not be undone by what was already over).
        self._on_at = 0.0
        self._off_at = -math.inf
        self._state: bool | None = None
        self._reason = ""
        self._ghosts = dict.fromkeys(ids, 0)
        # The latest time seen, for the score's deadline, which is a time to come from here.
        self._last = 0.0
        # When an input's health last changed and the fused answer has not been looked at since. A change of health can
        # change the answer without any filter having a deadline, so the worker has to be woken for it.
        self._due: float | None = None

    @property
    def state(self) -> bool | None:
        """The last answer `tick` handed out, or None before there has been one."""
        return self._state

    @property
    def input_ids(self) -> tuple[str, ...]:
        return tuple(self._by_id)

    @property
    def mode(self) -> str:
        """The mode in use. One input is always a pass-through, which is `any`."""
        return self._settings.mode if len(self._inputs) > 1 else "any"

    @property
    def reason(self) -> str:
        """Why `state` is what it is, or "" before there has been an answer."""
        return self._reason

    @property
    def ghosts(self) -> dict[str, int]:
        """Per input: triggers that nothing confirmed, plus times it was vetoed. A copy."""
        return dict(self._ghosts)

    @property
    def stale(self) -> tuple[str, ...]:
        """The inputs that are stale at the moment, in config order. The agent logs when this changes."""
        return tuple(item.id for item in self._inputs if item.stale)

    @property
    def failed(self) -> bool:
        """Every input is unhealthy. The last answer stands."""
        return not any(item.healthy for item in self._inputs)

    def snapshot(self) -> FusionSnapshot:
        """The answer and every input's state as plain values. Pure: it changes nothing."""
        inputs = []
        for item in self._inputs:
            evidence = item.evidence if item.healthy else None
            inputs.append(
                InputSnapshot(
                    id=item.id,
                    type=item.type,
                    present=item.filter.state if item.live else None,
                    healthy=item.healthy,
                    blind=item.blind,
                    off=item.off,
                    ghosts=self._ghosts[item.id],
                    distance_m=None if evidence is None else evidence.distance_m,
                    people=None if evidence is None else evidence.people,
                    motion=None if evidence is None else evidence.motion,
                    has_evidence=item.evidence is not None,
                )
            )
        return FusionSnapshot(
            mode=self.mode, state=self._state, reason=self._reason, failed=self.failed, inputs=tuple(inputs)
        )

    def update(self, input_id: str, evidence: Evidence) -> None:
        """Takes evidence from one input. An id that is not one of ours is ignored."""
        item = self._by_id.get(input_id)
        if item is None:
            return
        self._last = max(self._last, evidence.at)
        if (evidence.healthy, evidence.blind, evidence.off) != (item.healthy, item.blind, item.off):
            item.healthy = evidence.healthy
            item.blind = evidence.blind
            item.off = evidence.off
            self._due = evidence.at
        item.evidence = evidence
        if evidence.healthy:
            item.heard_at = evidence.at
            item.stale = False
        # Evidence from an input that is not working is not to be believed, so it never reaches the filter.
        if evidence.healthy and evidence.present is not None:
            if evidence.present:
                item.last_yes = evidence
            item.filter.update(evidence.present, evidence.at)
        self._observe(item, evidence.at)

    def forget(self, input_id: str, at: float) -> None:
        """Takes an input out of the answer because it can't be heard (the broker is lost), as if it had failed.
        It comes back with its next healthy evidence, and that has to hold like a first reading. An unknown id is
        ignored."""
        item = self._by_id.get(input_id)
        if item is not None:
            self._last = max(self._last, at)
            self._forget(item, at)

    def _forget(self, item: _Input, at: float) -> None:
        """Fails an input and starts its filter afresh, so what it said before can never come back. Its periods are
        ended through `_observe`, which also drops a ghost that was waiting on it."""
        item.healthy = False
        item.stale = False
        item.heard_at = None
        item.filter = PresenceFilter(item.hold)
        item.last_yes = None
        # The health changed, so the answer may have, and no filter has a deadline to wake the worker for it.
        self._due = at
        self._observe(item, at)

    def tick(self, now: float) -> tuple[bool | None, tuple[tuple[str, bool], ...]]:
        """Returns the new answer if it has changed since the last call (else None), and the inputs that changed.

        The second part is each input whose own confirmed state changed, with the new state, in config order. It is
        for the log, and it can be non-empty while the answer stays put.
        """
        self._last = max(self._last, now)
        for item in self._inputs:
            stale_at = self._stale_at(item)
            if stale_at is not None and now >= stale_at:
                self._forget(item, now)
                item.stale = True
        changes = []
        for item in self._inputs:
            changed = item.filter.tick(now)
            if changed is not None:
                changes.append((item.id, changed))
            self._observe(item, now)
        self._due = None
        raw, reason = self._compute(now)
        if raw is not None:
            if raw != self._raw:
                if raw:
                    self._on_at = now
                elif self._raw:
                    self._off_at = now
                self._raw = raw
                # Kept from the moment it changed, so a hold on the answer doesn't show a later reason.
                self._raw_reason = reason
            self._outer.update(raw, now)
        if self._raw:
            for item in self._inputs:
                item.ghost_due = None
        self._count_ghosts(now)
        fused = self._outer.tick(now)
        if fused is None:
            return None, tuple(changes)
        self._state = fused
        self._reason = self._raw_reason
        return fused, tuple(changes)

    def next_deadline(self) -> float | None:
        """The time `tick` next has something to do, or None when nothing is waiting. May be in the past."""
        deadlines = [item.filter.next_deadline() for item in self._inputs]
        deadlines += [self._due, self._outer.next_deadline()]
        deadlines += [self._stale_at(item) for item in self._inputs]
        if self.mode == "confirm":
            deadlines += [item.ghost_due for item in self._inputs]
            if self._raw:
                deadlines += [self._veto_at(item) for item in self._inputs]
        elif self.mode == "score" and self._raw:
            deadlines.append(self._score_crossing())
        due = [d for d in deadlines if d is not None]
        return min(due) if due else None

    @staticmethod
    def _stale_at(item: _Input) -> float | None:
        """When a working input goes stale if nothing more is heard from it, else None."""
        if not item.healthy or item.stale_after is None or item.heard_at is None:
            return None
        return item.heard_at + item.stale_after

    # What each input has said, over time

    def _observe(self, item: _Input, at: float) -> None:
        """Notes the start or end of what an input says, after its filter or its health has moved."""
        state = item.filter.state
        flipped = state != item.seen
        item.seen = state
        # When it changed: the filter knows when it really did. A change of health or of motion_only is "now".
        changed_at = item.filter.changed_at
        when = changed_at if flipped and changed_at is not None else at
        began = item.says_yes and not item.yes.going
        item.yes.set(item.says_yes, when)
        item.confirming.set(item.says_yes and "confirm" in item.roles and not item.motion_only, when)
        item.no.set(item.live and state is False, when)
        if began and "trigger" in item.roles and self.mode == "confirm" and not self._raw:
            # A yes that starts while presence is off has the window to be confirmed, or it is a possible ghost.
            item.ghost_due = when + self._settings.confirm_window_s
        elif not item.yes.going and item.ghost_due is not None and when < item.ghost_due:
            # It stopped before the window was over: a blip, and no ghost to count.
            item.ghost_due = None

    def _count_ghosts(self, now: float) -> None:
        """Counts each trigger that has said yes for a whole confirm window without anything turning presence on."""
        for item in self._inputs:
            if item.ghost_due is not None and now >= item.ghost_due:
                self._ghosts[item.id] += 1
                item.ghost_due = None

    # The modes. Each returns the raw answer (None: nobody knows, the last answer stands) and why.

    def _compute(self, now: float) -> tuple[bool | None, str]:
        if not any(item.knows for item in self._inputs):
            return None, ""
        if self.mode == "any":
            return self._any()
        if self.mode == "confirm":
            return self._confirm(now)
        return self._score(now)

    def _any(self) -> tuple[bool | None, str]:
        yes = [item for item in self._inputs if item.says_yes]
        if yes:
            return True, _join(item.describe() for item in yes)
        return False, _join(item.id for item in self._inputs if item.knows) + " clear"

    def _confirm(self, now: float) -> tuple[bool | None, str]:
        return self._staying(now) if self._raw else self._arriving()

    def _arriving(self) -> tuple[bool | None, str]:
        for item in self._inputs:
            if item.is_trusted:
                return True, f"{item.describe()}, close enough to trust"
        window = self._settings.confirm_window_s
        # A trigger and a confirmer (it may be the same input, a camera that sees a person) close enough in time, with
        # at least one of them still saying yes. Over and done with before the last off doesn't count.
        for trigger in self._inputs:
            if "trigger" not in trigger.roles or not trigger.yes.counts(self._off_at):
                continue
            for confirmer in self._inputs:
                if not confirmer.confirming.counts(self._off_at):
                    continue
                if (trigger.yes.going or confirmer.confirming.going) and _gap(
                    trigger.yes, confirmer.confirming
                ) <= window:
                    same = " (it confirms itself)" if trigger is confirmer else f", confirmed by {confirmer.describe()}"
                    return True, trigger.describe() + same
        triggers = [item for item in self._inputs if item.is_trigger]
        if not any(item.can_confirm for item in self._inputs):
            confirmers = [item for item in self._inputs if "confirm" in item.roles]
            why = _join(f"{item.id} {item.state_word()}" for item in confirmers) or "no input has the confirm role"
            if triggers and self._settings.unconfirmable == "trust_trigger":
                return True, f"{_join(item.describe() for item in triggers)}, nothing can confirm ({why})"
            if triggers:
                return False, f"{_join(item.describe() for item in triggers)} waiting, nothing can confirm ({why})"
        yes = [item for item in self._inputs if item.says_yes]
        if yes:
            return False, f"{_join(item.describe() for item in yes)} not confirmed"
        return False, _join(item.id for item in self._inputs if item.knows) + " clear"

    def _staying(self, now: float) -> tuple[bool | None, str]:
        for item in self._inputs:
            veto_at = self._veto_at(item)
            if veto_at is not None and now >= veto_at:
                # What was still saying yes against the camera is a ghost too.
                for other in self._inputs:
                    if other.is_holding:
                        self._ghosts[other.id] += 1
                return False, f"{item.id} saw nobody for {_number(self._settings.veto_after_s or 0.0)} s"
        holds = [item for item in self._inputs if "hold" in item.roles and item.knows]
        if not holds:
            return None, ""
        holding = [item for item in holds if item.is_holding]
        if holding:
            return True, _join(item.describe() for item in holding)
        return False, _join(item.id for item in holds) + " clear"

    def _veto_at(self, item: _Input) -> float | None:
        """When a veto input will have seen nobody for long enough to end presence, if it keeps on, else None."""
        after = self._settings.veto_after_s
        evidence = item.evidence
        if after is None or "veto" not in item.roles or not item.no.going or item.no.start is None:
            return None
        if evidence is None or evidence.present is None:
            return None
        # Someone right at the wall is real, whatever the camera makes of it.
        if any(other.is_trusted for other in self._inputs):
            return None
        return max(item.no.start, self._on_at) + after

    def _score(self, now: float) -> tuple[bool | None, str]:
        on, off = self._settings.on_score, self._settings.off_score
        total = self._total(now)
        parts = ", ".join(
            f"{item.id} {_number(part)}" for item in self._inputs if (part := self._contribution(item, now)) > 0
        )
        if self._raw:
            if total < off:
                return False, f"score {_number(total)}, under {_number(off)}"
            return True, f"score {_number(total)}: {parts}"
        if total >= on:
            return True, f"score {_number(total)}: {parts}"
        return False, f"score {_number(total)}, under {_number(on)}"

    def _contribution(self, item: _Input, now: float) -> float:
        """What one input adds: its full amount while it says yes, then fading out linearly over its decay."""
        if item.filter.state is True:
            return item.amount
        if item.yes.end is None or item.decay_s <= 0:
            return 0.0
        return item.amount * min(1.0, max(0.0, 1.0 - (now - item.yes.end) / item.decay_s))

    def _total(self, now: float) -> float:
        return sum(self._contribution(item, now) for item in self._inputs)

    def _score_crossing(self) -> float | None:
        """The time the fading score first falls below `off_score`, if nothing else changes, else None.

        The score is a sum of lines that bend at the moment each fade runs out, so it is solved segment by segment:
        within a segment the slope is constant, which gives the crossing exactly. Nothing is polled.
        """
        off = self._settings.off_score
        now = self._last
        if self._total(now) < off:
            return now
        fades = [
            (item.amount, item.yes.end + item.decay_s, item.decay_s)
            for item in self._inputs
            if item.filter.state is not True and item.yes.end is not None and item.decay_s > 0 and item.amount > 0
        ]
        at = now
        for segment_end in (*sorted(end for _, end, _ in fades if end > now), math.inf):
            slope = -sum(amount / decay for amount, end, decay in fades if end > at)
            if slope < 0:
                crossing = at + (self._total(at) - off) / -slope
                if crossing <= segment_end:
                    # Float error can leave the score a hair above `off` at the exact time. The deadline must be a time
                    # `tick` acts on, or the worker would wake and find nothing to do.
                    for _ in range(8):
                        if self._total(crossing) < off:
                            break
                        crossing = math.nextafter(crossing, math.inf)
                    return crossing
            at = segment_end
        return None
