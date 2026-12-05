"""When the person detector runs: the gate between the cheap motion detector and the expensive model (see
docs/presence-sensing-plan.md section 4.4).

Pure and standard library only, and told the time on every call, so the tests drive it with plain numbers and never
sleep. The service asks it once for every frame the motion detector has processed (never while the camera is closed,
switched off or blind, when it is `reset` instead), and runs the detector when it says yes:

| Situation                                                     | When the detector runs                       |
|---------------------------------------------------------------|----------------------------------------------|
| Motion starts (`moving` goes false to true)                   | At once, on this frame.                      |
| Motion continues, no person seen since it started             | Every `active_interval_s` since the last run.|
| Motion continues, a person already seen since it started      | Every `still_interval_s`.                    |
| The fused presence is on and nothing moves                    | Every `still_interval_s`, and at once if the |
|                                                               | detector hasn't run since the camera could   |
|                                                               | see.                                         |
| The fused presence is off or unknown and nothing moves        | Never.                                       |
| Always                                                        | At most `max_per_minute` runs in any 60 s.   |

A run that the cap holds back is owed, not dropped: a motion start that can't run at once runs on the first frame the
cap allows. The cap's history survives a `reset` (a camera that is switched off and on again does not get a fresh
allowance), but nothing else does.
"""

from collections import deque

# The window the cap counts runs in.
WINDOW_S = 60.0


class DetectorGate:
    """Says, frame by frame, whether the person detector should run. Not thread safe."""

    def __init__(self, active_interval_s: float, still_interval_s: float, max_per_minute: int) -> None:
        self._active = active_interval_s
        self._still = still_interval_s
        self._max_per_minute = max_per_minute
        self._runs: deque[float] = deque()
        self.reset()

    def reset(self) -> None:
        """Forgets the episode and when the detector last ran, as after the camera was closed or went blind. The next
        frame with the presence on runs at once."""
        self._was_moving = False
        self._owed = False
        self._seen = False
        self._last_run: float | None = None

    def take(self, now: float, *, moving: bool, present: bool | None) -> bool:
        """True when the detector should run on this frame, at time `now`. A yes is counted against the cap, so
        the caller must run the detector when it gets one. `present` is the fused presence, None when unknown."""
        started = moving and not self._was_moving
        self._was_moving = moving
        if started:
            # A new episode of motion: nobody has been seen in it yet, and the first look is owed at once.
            self._seen = False
            self._owed = True
        if moving:
            interval = self._still if self._seen else self._active
        else:
            # Motion is over, so a look it owed is no longer wanted: only a present person is worth looking for.
            self._owed = False
            if not present:
                return False
            interval = self._still
        waited = self._last_run is None or now - self._last_run >= interval
        if not (self._owed or waited):
            return False
        while self._runs and now - self._runs[0] >= WINDOW_S:
            self._runs.popleft()
        if len(self._runs) >= self._max_per_minute:
            return False
        self._runs.append(now)
        self._last_run = now
        self._owed = False
        return True

    def saw(self, people: int) -> None:
        """Tells the gate what the run it just allowed found. Someone seen ends the quick looks of this episode."""
        if people >= 1:
            self._seen = True
