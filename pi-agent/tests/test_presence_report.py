"""The presence reporters, played with explicit times. No clock, no threads: every call says what time it is."""

import pytest

from wallcal_agent.fusion import Evidence, FusionInput, FusionSettings, FusionSnapshot, InputSnapshot, PresenceFusion
from wallcal_agent.presence_report import (
    DetailReporter,
    DistanceReport,
    DistanceReporter,
    Due,
    InputReporter,
    PeopleReporter,
    PresenceReporter,
    camera_people,
    detail_key,
    distance_known,
    nearest_distance,
)


def snap(
    *inputs: InputSnapshot, state: bool | None = None, failed: bool = False, mode: str = "any", reason: str = ""
) -> FusionSnapshot:
    return FusionSnapshot(mode=mode, state=state, reason=reason, failed=failed, inputs=inputs)


def radar(
    distance: float | None = None,
    *,
    id: str = "radar",
    present: bool | None = None,
    healthy: bool = True,
    blind: bool = False,
    ghosts: int = 0,
    seen: bool = True,
) -> InputSnapshot:
    return InputSnapshot(id, "ld2420_uart", present, healthy, blind, False, ghosts, distance, None, None, seen)


def pin(*, id: str = "pin", present: bool | None = None, ghosts: int = 0) -> InputSnapshot:
    return InputSnapshot(id, "gpio", present, True, False, False, ghosts, None, None, None, True)


def camera(
    people: int | None = None,
    *,
    id: str = "camera",
    present: bool | None = None,
    healthy: bool = True,
    seen: bool = True,
) -> InputSnapshot:
    return InputSnapshot(id, "camera", present, healthy, False, False, 0, None, people, 0.0, seen)


# nearest_distance and distance_known


def test_the_nearest_distance_is_the_smallest_among_ld2420_inputs() -> None:
    assert nearest_distance(snap(radar(2.0, id="a"), radar(1.25, id="b"), radar(3.0, id="c"))) == 1.25


def test_the_nearest_distance_ignores_inputs_without_one_and_other_types() -> None:
    assert nearest_distance(snap(pin(), radar(None, id="a"), radar(2.0, id="b"))) == 2.0
    assert nearest_distance(snap(pin(), radar(None))) is None
    assert nearest_distance(snap(pin())) is None


def test_distance_is_known_once_an_ld2420_has_reported() -> None:
    assert distance_known(snap(radar(None, seen=False))) is False
    assert distance_known(snap(pin())) is False
    assert distance_known(snap(radar(None, seen=True))) is True
    assert distance_known(snap(pin(), radar(None, id="a", seen=False), radar(None, id="b", seen=True))) is True


def test_a_zero_distance_is_a_distance_and_not_nobody() -> None:
    assert nearest_distance(snap(radar(0.0))) == 0.0


# DistanceReporter


def test_nothing_is_published_before_there_has_been_evidence() -> None:
    reporter = DistanceReporter(0.1)
    assert reporter.next_due(None, False, 5.0) is None
    assert reporter.due(None, False, 5.0) is False


def test_the_first_value_is_due_at_once_whatever_it_is() -> None:
    assert DistanceReporter(0.1).next_due(2.0, True, 5.0) == 5.0
    assert DistanceReporter(0.1).due(2.0, True, 5.0) is True
    # Evidence of nobody in the zone is an answer too.
    assert DistanceReporter(0.1).due(None, True, 5.0) is True


def test_a_published_value_is_not_due_again_while_it_has_not_moved_enough() -> None:
    reporter = DistanceReporter(0.1)
    reporter.mark_published(2.0, 10.0)
    for value in (2.0, 2.05, 1.95, 2.0999, 1.9001):
        assert reporter.next_due(value, True, 20.0) is None


@pytest.mark.parametrize("value", [2.1, 1.9, 2.5, 0.0])
def test_a_move_of_the_threshold_or_more_is_due_when_the_second_is_up(value: float) -> None:
    reporter = DistanceReporter(0.1)
    reporter.mark_published(2.0, 10.0)
    assert reporter.next_due(value, True, 11.0) == 11.0
    assert reporter.due(value, True, 11.0) is True


def test_a_move_is_measured_from_the_last_published_value_so_a_drift_adds_up() -> None:
    reporter = DistanceReporter(0.1)
    reporter.mark_published(2.0, 10.0)
    assert reporter.due(2.06, True, 12.0) is False
    assert reporter.due(2.12, True, 12.0) is True


def test_float_error_does_not_hide_a_move_of_exactly_the_threshold() -> None:
    reporter = DistanceReporter(0.1)
    reporter.mark_published(0.2, 10.0)
    assert 0.3 - 0.2 < 0.1  # the float error this is about
    assert reporter.due(0.3, True, 12.0) is True


def test_a_change_inside_the_second_waits_for_the_second_to_be_up() -> None:
    reporter = DistanceReporter(0.1)
    reporter.mark_published(2.0, 10.0)
    assert reporter.next_due(3.0, True, 10.25) == 11.0
    assert reporter.due(3.0, True, 10.25) is False
    assert reporter.due(3.0, True, 10.999) is False
    assert reporter.due(3.0, True, 11.0) is True


def test_the_value_published_is_the_one_current_when_the_second_is_up() -> None:
    reporter = DistanceReporter(0.1)
    reporter.mark_published(2.0, 10.0)
    # At 10.25 it moved to 3.0, but by 11.0 it is back: nothing to publish.
    assert reporter.next_due(3.0, True, 10.25) == 11.0
    assert reporter.next_due(2.02, True, 11.0) is None


def test_going_between_nobody_and_a_distance_is_a_change_however_small() -> None:
    reporter = DistanceReporter(5.0)
    reporter.mark_published(0.1, 10.0)
    assert reporter.due(None, True, 11.0) is True
    reporter.mark_published(None, 11.0)
    assert reporter.due(None, True, 20.0) is False
    assert reporter.due(0.1, True, 20.0) is True


def test_one_publish_a_second_at_the_most_even_for_a_move_the_other_way() -> None:
    reporter = DistanceReporter(0.1)
    reporter.mark_published(2.0, 10.0)
    reporter.mark_published(None, 10.5)
    assert reporter.next_due(2.0, True, 10.6) == 11.5


def test_a_reset_makes_the_current_value_due_again_within_the_rate_limit() -> None:
    reporter = DistanceReporter(0.1)
    reporter.mark_published(2.0, 10.0)
    assert reporter.due(2.0, True, 50.0) is False
    reporter.reset()
    assert reporter.next_due(2.0, True, 50.0) == 50.0
    # Reconnecting half a second after a publish still waits out the second.
    reporter.mark_published(2.0, 50.0)
    reporter.reset()
    assert reporter.next_due(2.0, True, 50.5) == 51.0


def test_a_reset_with_no_evidence_yet_publishes_nothing() -> None:
    reporter = DistanceReporter(0.1)
    reporter.reset()
    assert reporter.next_due(None, False, 1.0) is None


def test_a_reset_makes_nobody_due_too() -> None:
    reporter = DistanceReporter(0.1)
    reporter.mark_published(None, 10.0)
    reporter.reset()
    assert reporter.due(None, True, 30.0) is True


@pytest.mark.parametrize("bad", [0, -0.1, float("nan")])
def test_a_threshold_must_be_more_than_zero(bad: float) -> None:
    with pytest.raises(ValueError, match="more than 0"):
        DistanceReporter(bad)


# DetailReporter


def test_the_first_detail_is_due_at_once() -> None:
    reporter = DetailReporter()
    assert reporter.next_due("a", 7.0) == 7.0
    assert reporter.due("a", 7.0) is True


def test_a_detail_that_has_not_changed_is_due_again_after_thirty_seconds() -> None:
    reporter = DetailReporter()
    reporter.mark_published("a", 10.0)
    assert reporter.next_due("a", 10.0) == 40.0
    assert reporter.next_due("a", 25.0) == 40.0
    assert reporter.due("a", 39.999) is False
    assert reporter.due("a", 40.0) is True


def test_a_changed_detail_is_due_at_once_when_the_last_was_over_a_second_ago() -> None:
    reporter = DetailReporter()
    reporter.mark_published("a", 10.0)
    assert reporter.next_due("b", 12.0) == 12.0
    assert reporter.due("b", 12.0) is True


def test_a_changed_detail_inside_the_second_waits_for_it() -> None:
    reporter = DetailReporter()
    reporter.mark_published("a", 10.0)
    assert reporter.next_due("b", 10.25) == 11.0
    assert reporter.due("b", 10.25) is False
    assert reporter.due("b", 11.0) is True


def test_a_change_and_a_change_back_inside_the_second_publishes_nothing() -> None:
    reporter = DetailReporter()
    reporter.mark_published("a", 10.0)
    assert reporter.next_due("b", 10.25) == 11.0
    assert reporter.next_due("a", 10.5) == 40.0


def test_publishing_restarts_the_keepalive() -> None:
    reporter = DetailReporter()
    reporter.mark_published("a", 10.0)
    reporter.mark_published("a", 40.0)
    assert reporter.next_due("a", 41.0) == 70.0


def test_a_reset_makes_the_same_detail_due_again_but_not_inside_the_second() -> None:
    reporter = DetailReporter()
    reporter.mark_published("a", 10.0)
    reporter.reset()
    assert reporter.next_due("a", 10.5) == 11.0
    assert reporter.next_due("a", 20.0) == 20.0
    reporter.mark_published("a", 20.0)
    assert reporter.next_due("a", 20.1) == 50.0


def test_after_a_long_disconnect_the_keepalive_is_overdue_so_it_is_due_now() -> None:
    reporter = DetailReporter()
    reporter.mark_published("a", 10.0)
    assert reporter.next_due("a", 500.0) == 500.0


# InputReporter


def test_every_input_is_pending_until_published() -> None:
    reporter = InputReporter()
    states = (("a", None), ("b", True))
    assert reporter.pending(states) == states
    reporter.mark_published("a", None)
    assert reporter.pending(states) == (("b", True),)
    reporter.mark_published("b", True)
    assert reporter.pending(states) == ()


def test_an_input_is_pending_again_when_it_changes_including_to_and_from_unknown() -> None:
    reporter = InputReporter()
    for key, state in (("a", True), ("b", False)):
        reporter.mark_published(key, state)
    assert reporter.pending((("a", None), ("b", False))) == (("a", None),)
    reporter.mark_published("a", None)
    assert reporter.pending((("a", True), ("b", True))) == (("a", True), ("b", True))
    assert reporter.pending((("a", None), ("b", False))) == ()


def test_a_reset_makes_every_input_pending_again() -> None:
    reporter = InputReporter()
    reporter.mark_published("a", True)
    reporter.reset()
    assert reporter.pending((("a", True),)) == (("a", True),)


def test_an_input_that_stays_unknown_is_published_once_so_the_empty_state_is_retained() -> None:
    reporter = InputReporter()
    assert reporter.pending((("a", None),)) == (("a", None),)
    reporter.mark_published("a", None)
    assert reporter.pending((("a", None),)) == ()


# detail_key


def test_the_detail_key_changes_with_everything_but_the_distance_and_the_reason() -> None:
    base = snap(radar(1.0, present=True), pin(present=False), state=True, reason="radar at 1.0 m")
    assert detail_key(base) == detail_key(
        snap(radar(2.5, present=True), pin(present=False), state=True, reason="radar at 2.5 m")
    )
    for other in (
        snap(radar(1.0, present=True), pin(present=False), state=False),
        snap(radar(1.0, present=True), pin(present=False), state=True, failed=True),
        snap(radar(1.0, present=True), pin(present=False), state=True, mode="score"),
        snap(radar(1.0, present=False), pin(present=False), state=True),
        snap(radar(1.0, present=None), pin(present=False), state=True),
        snap(radar(1.0, present=True, healthy=False), pin(present=False), state=True),
        snap(radar(1.0, present=True, blind=True), pin(present=False), state=True),
        snap(radar(1.0, present=True, ghosts=1), pin(present=False), state=True),
        snap(radar(1.0, present=True), pin(present=False, ghosts=2), state=True),
        snap(radar(1.0, present=True), state=True),
    ):
        assert detail_key(other) != detail_key(base)


# PresenceReporter


def test_the_first_due_has_everything_that_applies_and_nothing_else() -> None:
    reporter = PresenceReporter(0.1, report_inputs=True, report_distance=True)
    reporter.reset()
    shot = snap(radar(2.0, present=True), pin(present=None), state=True)
    assert reporter.due(shot, 5.0) == Due(
        inputs=(("radar", True), ("pin", None)), distance=DistanceReport(2.0), detail=True
    )
    assert reporter.next_due(shot, 5.0) == 5.0


def test_one_input_and_no_distance_publishes_only_the_detail() -> None:
    reporter = PresenceReporter(0.1, report_inputs=False, report_distance=False)
    shot = snap(pin(present=True), state=True)
    assert reporter.due(shot, 5.0) == Due(inputs=(), distance=None, detail=True)
    reporter.mark_detail(shot, 5.0)
    assert not reporter.due(shot, 6.0)
    # A distance that would be due is not asked about when there is no LD2420 reporting.
    assert reporter.next_due(shot, 6.0) == 35.0


def test_nothing_is_due_after_everything_is_marked_and_the_next_time_is_the_keepalive() -> None:
    reporter = PresenceReporter(0.1, report_inputs=True, report_distance=True)
    shot = snap(radar(2.0, present=True), pin(present=False), state=True)
    due = reporter.due(shot, 5.0)
    for key, state in due.inputs:
        reporter.mark_input(key, state)
    reporter.mark_distance(2.0, 5.0)
    reporter.mark_detail(shot, 5.0)
    assert not reporter.due(shot, 5.0)
    assert reporter.next_due(shot, 5.0) == 35.0


def test_a_distance_move_alone_is_due_after_the_second_and_does_not_make_the_detail_due() -> None:
    reporter = PresenceReporter(0.1, report_inputs=False, report_distance=True)
    first = snap(radar(2.0, present=True), state=True)
    reporter.mark_distance(2.0, 5.0)
    reporter.mark_detail(first, 5.0)
    moved = snap(radar(2.5, present=True), state=True)
    assert reporter.next_due(moved, 5.5) == 6.0
    assert reporter.due(moved, 5.5) == Due()
    assert reporter.due(moved, 6.0) == Due(distance=DistanceReport(2.5))


def test_a_state_change_makes_the_detail_and_its_input_due_but_not_the_distance() -> None:
    reporter = PresenceReporter(0.1, report_inputs=True, report_distance=True)
    before = snap(radar(2.0, present=True), pin(present=False), state=True)
    reporter.mark_input("radar", True)
    reporter.mark_input("pin", False)
    reporter.mark_distance(2.0, 5.0)
    reporter.mark_detail(before, 5.0)
    after = snap(radar(2.0, present=True), pin(present=True), state=True)
    assert reporter.due(after, 7.0) == Due(inputs=(("pin", True),), detail=True)


def test_the_distance_going_to_nobody_is_published_as_nobody() -> None:
    reporter = PresenceReporter(0.1, report_inputs=False, report_distance=True)
    reporter.mark_distance(2.0, 5.0)
    gone = snap(radar(None, present=False))
    assert reporter.due(gone, 8.0).distance == DistanceReport(None)


def test_no_distance_is_published_before_an_ld2420_has_reported() -> None:
    reporter = PresenceReporter(0.1, report_inputs=False, report_distance=True)
    assert reporter.due(snap(radar(None, seen=False)), 1.0).distance is None


def test_a_reset_makes_everything_current_due_again_and_keeps_the_one_second_limit() -> None:
    reporter = PresenceReporter(0.1, report_inputs=True, report_distance=True)
    shot = snap(radar(2.0, present=True), pin(present=False), state=True)
    for key, state in (("radar", True), ("pin", False)):
        reporter.mark_input(key, state)
    reporter.mark_distance(2.0, 10.0)
    reporter.mark_detail(shot, 10.0)
    assert not reporter.due(shot, 10.2)
    reporter.reset()
    # Inputs have no limit. The distance and detail wait for the second.
    assert reporter.due(shot, 10.2) == Due(inputs=(("radar", True), ("pin", False)))
    assert reporter.next_due(shot, 10.2) == 10.2
    assert reporter.due(shot, 11.0) == Due(
        inputs=(("radar", True), ("pin", False)), distance=DistanceReport(2.0), detail=True
    )


def test_something_due_but_not_published_stays_due() -> None:
    reporter = PresenceReporter(0.1, report_inputs=True, report_distance=True)
    shot = snap(radar(2.0, present=True), pin(present=False), state=True)
    first = reporter.due(shot, 5.0)
    assert reporter.due(shot, 6.0) == first


def test_a_published_input_is_not_due_again() -> None:
    reporter = PresenceReporter(0.1, report_inputs=True, report_distance=False)
    shot = snap(pin(id="a", present=True), pin(id="b", present=None), state=True)
    reporter.mark_input("a", True)
    assert reporter.due(shot, 5.0).inputs == (("b", None),)


def test_next_due_is_the_earliest_of_the_three() -> None:
    reporter = PresenceReporter(0.1, report_inputs=True, report_distance=True)
    shot = snap(radar(2.0, present=True), pin(present=False), state=True)
    reporter.mark_input("radar", True)
    reporter.mark_input("pin", False)
    reporter.mark_distance(2.0, 10.0)
    reporter.mark_detail(shot, 10.0)
    assert reporter.next_due(shot, 10.1) == 40.0
    assert reporter.next_due(snap(radar(3.0, present=True), pin(present=False), state=True), 10.1) == 11.0
    assert reporter.next_due(snap(radar(2.0, present=True), pin(present=True), state=True), 10.1) == 10.1


def test_a_run_with_real_fusion_snapshots() -> None:
    fusion = PresenceFusion(
        [FusionInput(id="radar", hold=0.0, type="ld2420_uart"), FusionInput(id="pin", hold=0.0)],
        FusionSettings(),
    )
    reporter = PresenceReporter(0.1, report_inputs=True, report_distance=True)
    reporter.reset()
    shot = fusion.snapshot()
    due = reporter.due(shot, 0.0)
    assert due.inputs == (("radar", None), ("pin", None))
    assert due.distance is None  # no evidence yet
    assert due.detail is True
    fusion.update("radar", Evidence(present=True, confidence=1.0, healthy=True, distance_m=1.0, at=1.0))
    fusion.tick(1.0)
    shot = fusion.snapshot()
    reporter.mark_detail(snap(), 0.0)
    assert reporter.due(shot, 1.0) == Due(
        inputs=(("radar", True), ("pin", None)), distance=DistanceReport(1.0), detail=True
    )


# camera_people


def test_the_cameras_people_are_what_its_snapshot_says() -> None:
    assert camera_people(snap(pin(), camera(2))) == 2
    assert camera_people(snap(camera(0))) == 0


def test_a_camera_with_no_count_or_no_camera_has_no_people() -> None:
    assert camera_people(snap(camera(None))) is None
    assert camera_people(snap(pin(), radar(2.0))) is None
    assert camera_people(snap()) is None


# PeopleReporter


def test_no_count_is_never_due() -> None:
    reporter = PeopleReporter()
    assert reporter.next_due(None, 5.0) is None
    assert reporter.due(None, 5.0) is False
    reporter.mark_published(2, 5.0)
    assert reporter.due(None, 50.0) is False


def test_the_first_count_is_due_at_once_and_zero_is_a_count() -> None:
    assert PeopleReporter().next_due(2, 5.0) == 5.0
    assert PeopleReporter().due(0, 5.0) is True


def test_a_count_is_due_when_it_differs_from_the_one_published_and_not_otherwise() -> None:
    reporter = PeopleReporter()
    reporter.mark_published(1, 10.0)
    assert reporter.next_due(1, 20.0) is None
    assert reporter.due(2, 20.0) is True
    assert reporter.due(0, 20.0) is True


def test_a_change_inside_the_second_waits_for_the_second_to_be_up_and_is_published_with_the_count_then() -> None:
    reporter = PeopleReporter()
    reporter.mark_published(1, 10.0)
    assert reporter.next_due(2, 10.25) == 11.0
    assert reporter.due(2, 10.999) is False
    assert reporter.due(2, 11.0) is True
    # By 11.0 it is back to one: nothing to publish.
    assert reporter.next_due(1, 11.0) is None


def test_a_reset_makes_the_current_count_due_again_within_the_rate_limit() -> None:
    reporter = PeopleReporter()
    reporter.mark_published(1, 10.0)
    reporter.reset()
    assert reporter.next_due(1, 10.2) == 11.0
    assert reporter.due(1, 12.0) is True


# PresenceReporter, with a camera that counts people


def test_people_are_reported_only_when_asked_for() -> None:
    shot = snap(camera(2))
    assert PresenceReporter(0.1, report_inputs=False, report_distance=False).due(shot, 5.0).people is None
    assert (
        PresenceReporter(0.1, report_inputs=False, report_distance=False, report_people=True).due(shot, 5.0).people == 2
    )


def test_nothing_about_people_is_due_until_the_camera_has_counted() -> None:
    reporter = PresenceReporter(0.1, report_inputs=False, report_distance=False, report_people=True)
    reporter.mark_detail(snap(camera(None)), 0.0)
    assert reporter.due(snap(camera(None)), 0.5).people is None
    assert not reporter.due(snap(camera(None)), 0.5)
    assert reporter.due(snap(camera(0)), 0.5).people == 0
    assert reporter.due(snap(camera(0)), 0.5)


def test_a_count_that_goes_unknown_publishes_nothing_and_leaves_the_last_one_standing() -> None:
    reporter = PresenceReporter(0.1, report_inputs=False, report_distance=False, report_people=True)
    reporter.mark_people(2, 10.0)
    assert reporter.due(snap(camera(None)), 20.0).people is None
    # And it is not published again when it comes back to the same number.
    assert reporter.due(snap(camera(2)), 21.0).people is None
    assert reporter.due(snap(camera(1)), 21.0).people == 1


def test_a_published_count_is_not_due_again_and_a_changed_one_is_limited_to_one_a_second() -> None:
    reporter = PresenceReporter(0.1, report_inputs=False, report_distance=False, report_people=True)
    reporter.mark_people(1, 10.0)
    assert reporter.due(snap(camera(1)), 10.5).people is None
    assert reporter.due(snap(camera(2)), 10.5).people is None
    assert reporter.due(snap(camera(2)), 11.0).people == 2


def test_a_connect_makes_the_count_due_again() -> None:
    reporter = PresenceReporter(0.1, report_inputs=False, report_distance=False, report_people=True)
    shot = snap(camera(1))
    reporter.mark_people(1, 10.0)
    reporter.mark_detail(shot, 10.0)
    assert reporter.due(shot, 10.2).people is None
    reporter.reset()
    assert reporter.due(shot, 10.2).people is None
    assert reporter.due(shot, 11.0).people == 1
    assert reporter.due(shot, 11.0).detail is True


def test_a_due_with_only_a_count_is_due() -> None:
    assert Due(people=0)
    assert not Due()


def test_next_due_includes_the_people_count() -> None:
    reporter = PresenceReporter(0.1, report_inputs=False, report_distance=False, report_people=True)
    shot = snap(camera(1))
    reporter.mark_people(1, 10.0)
    reporter.mark_detail(shot, 10.0)
    assert reporter.next_due(shot, 10.1) == 40.0
    assert reporter.next_due(snap(camera(2)), 10.1) == 11.0
    assert reporter.next_due(snap(camera(2)), 12.0) == 12.0


def test_a_change_of_the_people_alone_does_not_make_the_detail_due() -> None:
    assert detail_key(snap(camera(1, present=True))) == detail_key(snap(camera(3, present=True)))
