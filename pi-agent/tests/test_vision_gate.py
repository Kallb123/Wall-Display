"""When the person detector runs: every row of the gate's table, the rate cap and the reset, driven with plain numbers
for the time so nothing sleeps."""

import pytest

from wallcal_agent.vision.gate import WINDOW_S, DetectorGate

ACTIVE = 2.0
STILL = 15.0


def gate(max_per_minute: int = 30) -> DetectorGate:
    return DetectorGate(ACTIVE, STILL, max_per_minute)


def runs(g: DetectorGate, times: list[float], *, moving: bool, present: bool | None, people: int = 0) -> list[float]:
    """The times at which the gate said yes, telling it what each run found."""
    yes = []
    for t in times:
        if g.take(t, moving=moving, present=present):
            yes.append(t)
            g.saw(people)
    return yes


def frames(start: float, end: float, step: float = 0.2) -> list[float]:
    count = round((end - start) / step)
    return [round(start + i * step, 6) for i in range(count + 1)]


def test_motion_starting_runs_at_once():
    g = gate()
    assert g.take(100.0, moving=True, present=None)


def test_motion_continuing_with_nobody_seen_runs_every_active_interval():
    g = gate()
    assert runs(g, frames(0, 10), moving=True, present=None) == [0.0, 2.0, 4.0, 6.0, 8.0, 10.0]


def test_motion_continuing_after_a_person_was_seen_runs_every_still_interval():
    g = gate()
    assert runs(g, frames(0, 31), moving=True, present=True, people=1) == [0.0, 15.0, 30.0]


def test_a_person_seen_later_in_the_episode_slows_it_down_from_then():
    g = gate()
    g.take(0.0, moving=True, present=None)
    g.saw(0)
    g.take(2.0, moving=True, present=None)
    g.saw(1)
    assert runs(g, frames(2.2, 20), moving=True, present=True, people=1) == [17.0]


def test_a_new_episode_forgets_who_was_seen_in_the_last_one():
    g = gate()
    assert runs(g, frames(0, 1), moving=True, present=True, people=1) == [0.0]
    assert runs(g, frames(1.2, 3), moving=False, present=None) == []  # motion stopped, presence unknown
    # Motion starts again: at once, and with nobody seen yet it looks every 2 seconds, not every 15.
    assert runs(g, frames(5, 9), moving=True, present=True) == [5.0, 7.0, 9.0]


def test_presence_on_and_nothing_moving_runs_every_still_interval():
    g = gate()
    assert runs(g, frames(0, 31, 0.5), moving=False, present=True) == [0.0, 15.0, 30.0]


def test_presence_on_and_nothing_moving_runs_at_once_if_it_has_not_run_since_it_could_see():
    g = gate()
    assert g.take(1234.5, moving=False, present=True)


@pytest.mark.parametrize("present", [False, None])
def test_presence_off_or_unknown_and_nothing_moving_never_runs(present: bool | None):
    g = gate()
    assert runs(g, frames(0, 120, 1.0), moving=False, present=present) == []


def test_after_motion_stops_with_presence_on_it_carries_on_at_the_still_interval_from_the_last_run():
    g = gate()
    assert runs(g, frames(0, 1), moving=True, present=True) == [0.0]
    assert runs(g, frames(1.2, 20, 0.2), moving=False, present=True) == [15.0]


def test_presence_turning_off_stops_the_looks():
    g = gate()
    assert runs(g, frames(0, 16, 1.0), moving=False, present=True) == [0.0, 15.0]
    assert runs(g, frames(17, 60, 1.0), moving=False, present=False) == []


def test_a_look_owed_for_a_motion_start_is_not_dropped_when_the_cap_holds_it_back():
    g = gate(max_per_minute=1)
    assert g.take(0.0, moving=True, present=None)
    g.saw(0)
    # Motion stops and starts again within the minute: the cap says no, but the first frame after it frees runs.
    assert not g.take(10.0, moving=False, present=None)
    assert not g.take(11.0, moving=True, present=None)
    assert not g.take(30.0, moving=True, present=None)
    assert g.take(60.0, moving=True, present=None)


def test_a_look_owed_is_dropped_when_the_motion_ends_first():
    g = gate(max_per_minute=1)
    g.take(0.0, moving=True, present=None)
    g.take(5.0, moving=False, present=None)
    assert not g.take(6.0, moving=True, present=None)  # owed, held back by the cap
    assert not g.take(7.0, moving=False, present=None)  # the motion ended: no longer owed
    assert not g.take(8.0, moving=False, present=True)  # presence on, but the still interval has not passed


def test_the_cap_is_a_rolling_window():
    g = gate(max_per_minute=3)
    # Motion is constant and the interval is 2 s: asked often, it still gives three in any 60 seconds.
    yes = runs(g, frames(0, 125, 0.5), moving=True, present=None)
    assert yes[:3] == [0.0, 2.0, 4.0]
    assert yes[3] == 60.0  # the oldest run leaves the window at 60
    for t in yes:
        assert len([u for u in yes if t - WINDOW_S < u <= t]) <= 3


def test_a_no_from_the_cap_is_not_counted_as_a_run():
    g = gate(max_per_minute=1)
    assert g.take(0.0, moving=True, present=None)
    for t in (2.0, 4.0, 6.0):
        assert not g.take(t, moving=True, present=None)
    assert g.take(60.0, moving=True, present=None)


def test_reset_forgets_the_episode_and_the_last_run_but_not_the_cap():
    g = gate(max_per_minute=2)
    assert g.take(0.0, moving=False, present=True)
    g.saw(1)
    assert not g.take(5.0, moving=False, present=True)
    g.reset()
    assert g.take(6.0, moving=False, present=True)  # at once: it has not run since the camera could see
    g.reset()
    assert not g.take(7.0, moving=False, present=True)  # but the cap still counts what ran before
    assert g.take(61.0, moving=False, present=True)


def test_reset_forgets_a_person_seen_so_motion_starts_afresh():
    g = gate()
    g.take(0.0, moving=True, present=True)
    g.saw(1)
    g.reset()
    assert runs(g, frames(0.2, 4.2), moving=True, present=True) == [0.2, 2.2, 4.2]
