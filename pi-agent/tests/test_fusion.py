"""Evidence, the switch input and the presence fusion, played with explicit times. No clock, no threads, no sleeps."""

import pytest

from wallcal_agent.fusion import Evidence, PresenceFusion, SwitchInput, fuse_any
from wallcal_agent.hardware import PresenceError
from wallcal_agent.hardware.fake import FakePresence
from wallcal_agent.presence import PresenceFilter


def says(present: bool | None, at: float, healthy: bool = True) -> Evidence:
    return Evidence(present=present, confidence=1.0, healthy=healthy, at=at)


# fuse_any


@pytest.mark.parametrize(
    ("states", "expected"),
    [
        ([], None),
        ([(None, True)], None),
        ([(True, True)], True),
        ([(False, True)], False),
        ([(True, True), (False, True)], True),
        ([(False, True), (False, True)], False),
        # An input with no reading yet doesn't outvote one that knows.
        ([(False, True), (None, True)], False),
        ([(True, True), (None, True)], True),
        # An unhealthy input is left out, whatever it last said.
        ([(True, False), (False, True)], False),
        ([(True, False), (None, True)], None),
        ([(True, False), (False, False)], None),
    ],
)
def test_fuse_any_truth_table(states: list[tuple[bool | None, bool]], expected: bool | None) -> None:
    assert fuse_any(states) is expected


# One input is a pass-through


def test_one_input_behaves_exactly_like_its_filter() -> None:
    fusion = PresenceFusion({"presence": 0.5})
    bare = PresenceFilter(0.5)
    steps = [
        ("on", 0.0),
        ("tick", 0.25),
        ("tick", 0.5),
        ("off", 0.75),
        ("on", 0.875),  # a flicker
        ("tick", 1.5),
        ("off", 2.0),
        ("tick", 2.25),
        ("on", 3.0),
        ("tick", 3.5),
        ("off", 5.0),
        ("on", 5.25),
        ("tick", 6.0),
    ]
    for what, at in steps:
        if what == "tick":
            assert fusion.tick(at)[0] == bare.tick(at)
        else:
            fusion.update("presence", says(what == "on", at))
            bare.update(what == "on", at)
        assert fusion.next_deadline() == bare.next_deadline()


def test_a_first_reading_has_to_hold_before_it_is_an_answer() -> None:
    fusion = PresenceFusion({"a": 0.5})

    fusion.update("a", says(True, 1.0))

    assert fusion.tick(1.25) == (None, ())
    assert fusion.next_deadline() == 1.5
    assert fusion.tick(1.5) == (True, (("a", True),))
    assert fusion.state is True
    assert fusion.tick(2.0) == (None, ())
    assert fusion.next_deadline() is None


# Several inputs


def test_two_inputs_each_keep_their_own_hold() -> None:
    fusion = PresenceFusion({"slow": 2.0, "quick": 0.5})
    fusion.update("slow", says(True, 0.0))
    fusion.update("quick", says(True, 0.0))

    assert fusion.next_deadline() == 0.5
    assert fusion.tick(0.5) == (True, (("quick", True),))
    # The slow one confirming later changes nothing for the answer, but is reported.
    assert fusion.tick(2.0) == (None, (("slow", True),))

    fusion.update("quick", says(False, 3.0))
    # The slow one still says someone is there, so nobody is only the quick one's opinion.
    assert fusion.tick(3.5) == (None, (("quick", False),))
    fusion.update("slow", says(False, 4.0))
    assert fusion.tick(5.0) == (None, ())
    assert fusion.tick(6.0) == (False, (("slow", False),))


def test_nobody_from_one_input_wins_while_the_other_has_no_reading_yet() -> None:
    fusion = PresenceFusion({"a": 0.5, "b": 0.5})

    fusion.update("a", says(False, 0.0))

    assert fusion.tick(0.5) == (False, (("a", False),))
    assert fusion.state is False


def test_either_input_saying_someone_is_there_is_enough() -> None:
    fusion = PresenceFusion({"a": 0.5, "b": 0.5})
    fusion.update("a", says(False, 0.0))
    fusion.update("b", says(False, 0.0))
    assert fusion.tick(0.5)[0] is False

    fusion.update("b", says(True, 1.0))

    assert fusion.tick(1.5) == (True, (("b", True),))


def test_changes_are_reported_in_config_order() -> None:
    fusion = PresenceFusion({"b": 0.5, "a": 0.5})
    fusion.update("a", says(True, 0.0))
    fusion.update("b", says(False, 0.0))

    assert fusion.input_ids == ("b", "a")
    assert fusion.tick(0.5) == (True, (("b", False), ("a", True)))


def test_an_unknown_id_is_ignored() -> None:
    fusion = PresenceFusion({"a": 0.5})

    fusion.update("nope", says(True, 0.0))

    assert fusion.next_deadline() is None
    assert fusion.tick(10.0) == (None, ())


def test_an_unknown_reading_does_not_feed_the_filter() -> None:
    fusion = PresenceFusion({"a": 0.5})

    fusion.update("a", says(None, 0.0))

    assert fusion.next_deadline() is None
    assert fusion.tick(1.0) == (None, ())


# Health


def test_an_input_going_unhealthy_drops_out_of_the_answer() -> None:
    fusion = PresenceFusion({"a": 0.5, "b": 0.5})
    fusion.update("a", says(True, 0.0))
    fusion.update("b", says(False, 0.0))
    assert fusion.tick(0.5)[0] is True

    fusion.update("a", says(None, 2.0, healthy=False))

    assert fusion.tick(2.0) == (False, ())


def test_when_every_input_is_unhealthy_the_last_answer_stands() -> None:
    fusion = PresenceFusion({"a": 0.5, "b": 0.5})
    fusion.update("a", says(True, 0.0))
    fusion.update("b", says(True, 0.0))
    assert fusion.tick(0.5)[0] is True

    fusion.update("a", says(None, 1.0, healthy=False))
    fusion.update("b", says(None, 1.0, healthy=False))

    assert fusion.tick(1.0) == (None, ())
    assert fusion.state is True


def test_a_recovered_input_counts_again_with_what_it_last_confirmed() -> None:
    fusion = PresenceFusion({"a": 0.5})
    fusion.update("a", says(True, 0.0))
    assert fusion.tick(0.5)[0] is True
    fusion.update("a", says(None, 1.0, healthy=False))
    assert fusion.tick(1.0) == (None, ())

    fusion.update("a", says(False, 2.0))

    assert fusion.tick(2.5) == (False, (("a", False),))


def test_unhealthy_evidence_never_feeds_the_filter() -> None:
    fusion = PresenceFusion({"a": 0.5})

    fusion.update("a", says(True, 0.0, healthy=False))

    assert fusion.tick(5.0) == (None, ())


def test_a_change_of_health_makes_the_next_deadline_due_at_that_time() -> None:
    fusion = PresenceFusion({"a": 0.5, "b": 0.5})
    fusion.update("a", says(True, 0.0))
    fusion.update("b", says(False, 0.0))
    fusion.tick(0.5)
    assert fusion.next_deadline() is None

    fusion.update("a", says(None, 4.0, healthy=False))

    assert fusion.next_deadline() == 4.0
    fusion.tick(4.0)
    assert fusion.next_deadline() is None
    # The same health again is not a change.
    fusion.update("a", says(None, 5.0, healthy=False))
    assert fusion.next_deadline() is None


# Making one


def test_a_bad_mode_or_no_inputs_is_refused() -> None:
    with pytest.raises(ValueError, match="mode"):
        PresenceFusion({"a": 0.5}, mode="majority")
    with pytest.raises(ValueError, match="input"):
        PresenceFusion({})


# SwitchInput


def test_a_switch_input_stamps_each_reading_with_the_clock() -> None:
    sensor = FakePresence()
    now = [10.0]
    seen: list[Evidence] = []
    switch = SwitchInput(sensor, clock=lambda: now[0])

    switch.start(seen.append)
    sensor.set(True)
    now[0] = 11.5
    sensor.set(False)

    assert seen == [
        Evidence(present=True, confidence=1.0, healthy=True, at=10.0),
        Evidence(present=False, confidence=1.0, healthy=True, at=11.5),
    ]
    assert sensor.started is True


def test_a_switch_input_passes_a_failure_to_open_through() -> None:
    sensor = FakePresence()
    sensor.start_error = "no such port"

    with pytest.raises(PresenceError, match="no such port"):
        SwitchInput(sensor, clock=lambda: 0.0).start(lambda evidence: None)


def test_stopping_a_switch_input_closes_the_sensor_and_is_safe_twice() -> None:
    sensor = FakePresence()
    switch = SwitchInput(sensor, clock=lambda: 0.0)

    switch.stop()
    switch.start(lambda evidence: None)
    switch.stop()
    switch.stop()

    assert sensor.closed is True
