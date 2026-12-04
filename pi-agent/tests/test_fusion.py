"""Evidence, the switch input and the presence fusion, played with explicit times. No clock, no threads, no sleeps."""

from dataclasses import replace

import pytest

from wallcal_agent.fusion import (
    Evidence,
    FusionInput,
    FusionSettings,
    FusionSnapshot,
    InputSnapshot,
    PresenceFusion,
    SwitchInput,
    fuse_any,
)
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


@pytest.mark.parametrize(
    ("inputs", "settings", "message"),
    [
        ({"a": 0.5}, FusionSettings(mode="majority"), "mode"),
        ({"a": 0.5}, FusionSettings(unconfirmable="guess"), "unconfirmable"),
        ({}, None, "at least one input"),
        ([FusionInput("a", 0.0), FusionInput("a", 0.0)], None, "unique"),
        ([FusionInput("a", 0.0, roles=("trigger", "boss"))], None, "unknown role 'boss'"),
        ([FusionInput("a", 0.0, type="lidar")], None, "unknown type 'lidar'"),
    ],
)
def test_bad_settings_are_refused(
    inputs: dict[str, float] | list[FusionInput], settings: FusionSettings | None, message: str
) -> None:
    with pytest.raises(ValueError, match=message):
        PresenceFusion(inputs, settings)


def test_the_mode_in_use_is_any_with_one_input() -> None:
    assert PresenceFusion({"a": 0.0}, FusionSettings(mode="score")).mode == "any"
    assert PresenceFusion({"a": 0.0, "b": 0.0}, FusionSettings(mode="score")).mode == "score"
    assert PresenceFusion({"a": 0.0, "b": 0.0}).mode == "any"


def test_a_mapping_is_shorthand_for_plain_gpio_inputs() -> None:
    fusion = PresenceFusion({"a": 0.5, "b": 1.0})

    assert fusion.input_ids == ("a", "b")
    assert fusion.ghosts == {"a": 0, "b": 0}
    assert fusion.reason == ""
    assert fusion.failed is False


def test_ghosts_is_a_copy() -> None:
    fusion = PresenceFusion({"a": 0.0})

    fusion.ghosts["a"] = 5

    assert fusion.ghosts == {"a": 0}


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


# Scenario tables. Each row is (time, input id, evidence or "tick", the fused state expected afterwards). The evidence
# is stamped with the row's time, and the fusion is ticked at that time, as the agent's worker does.

YES = Evidence(present=True, confidence=1.0, healthy=True)
NO = Evidence(present=False, confidence=1.0, healthy=True)
# A camera that sees a person, one that saw something move, one in the dark, and one that is unplugged.
PERSON = replace(YES, people=1)
MOTION = replace(YES, confidence=0.5, motion_only=True)
DARK = Evidence(present=None, confidence=0.0, healthy=True, blind=True)
# A camera that has been switched off (by its switch or its off_hours): blind, and says so.
OFF = Evidence(present=None, confidence=0.0, healthy=True, blind=True, off=True)
UNPLUGGED = Evidence(present=None, confidence=0.0, healthy=False)
TICK = "tick"

Row = tuple[float, str, Evidence | str, bool | None]


def near(distance_m: float) -> Evidence:
    return replace(YES, distance_m=distance_m)


def play(fusion: PresenceFusion, rows: list[Row]) -> None:
    for at, input_id, what, expected in rows:
        if isinstance(what, Evidence):
            fusion.update(input_id, replace(what, at=at))
        fusion.tick(at)
        assert fusion.state is expected, f"at {at} ({input_id} {what}): {fusion.state}, {fusion.reason}"


def radar_and_camera(
    camera_roles: tuple[str, ...] | None = ("confirm", "hold"), camera_type: str = "camera", **settings: object
) -> PresenceFusion:
    """A radar and a camera in `confirm` mode with no holds, so the timeline is the whole story. The camera is the
    person detector of the docs' table by default: it confirms and holds, and doesn't trigger."""
    return PresenceFusion(
        [
            FusionInput("radar", 0.0, "ld2420_uart"),
            FusionInput("camera", 0.0, camera_type, roles=camera_roles),
        ],
        FusionSettings(mode="confirm", **settings),  # type: ignore[arg-type]
    )


def test_a_fan_wakes_nothing_and_is_counted_as_a_ghost() -> None:
    fusion = radar_and_camera()
    play(fusion, [(0.0, "camera", NO, False), (1.0, "radar", YES, False)])
    assert fusion.reason == "camera clear"
    # The window is the radar's last chance to be confirmed, and it is a deadline.
    assert fusion.next_deadline() == 6.0

    play(fusion, [(5.5, "camera", TICK, False)])
    assert fusion.ghosts == {"radar": 0, "camera": 0}
    play(fusion, [(6.0, "camera", TICK, False)])

    assert fusion.ghosts == {"radar": 1, "camera": 0}
    assert fusion.next_deadline() is None
    # Once for the period, however long the fan keeps on.
    play(fusion, [(30.0, "radar", TICK, False), (60.0, "radar", NO, False)])
    assert fusion.ghosts == {"radar": 1, "camera": 0}


def test_a_trigger_that_stops_inside_the_window_is_a_blip_and_no_ghost() -> None:
    fusion = radar_and_camera()

    play(fusion, [(0.0, "camera", NO, False), (1.0, "radar", YES, False), (3.0, "radar", NO, False)])

    assert fusion.next_deadline() is None
    play(fusion, [(20.0, "radar", TICK, False)])
    assert fusion.ghosts["radar"] == 0


def test_each_unconfirmed_period_is_a_ghost_of_its_own() -> None:
    fusion = radar_and_camera()

    play(
        fusion,
        [
            (0.0, "camera", NO, False),
            (1.0, "radar", YES, False),
            (7.0, "radar", NO, False),
            (10.0, "radar", YES, False),
            (16.0, "radar", TICK, False),
        ],
    )

    assert fusion.ghosts["radar"] == 2


def test_a_trigger_confirmed_in_time_is_no_ghost() -> None:
    fusion = radar_and_camera()

    play(fusion, [(0.0, "camera", NO, False), (1.0, "radar", YES, False), (5.0, "camera", PERSON, True)])
    play(fusion, [(20.0, "radar", TICK, True)])

    assert fusion.ghosts == {"radar": 0, "camera": 0}
    assert fusion.reason == "radar, confirmed by camera: 1 person"


def test_a_cat_moving_in_front_of_the_camera_does_not_confirm_the_radar() -> None:
    # The camera's default roles include trigger, so its motion starts an arrival too, but motion can't confirm.
    fusion = radar_and_camera(camera_roles=None)
    play(
        fusion,
        [
            (0.0, "camera", NO, False),
            (0.0, "radar", NO, False),
            (1.0, "camera", MOTION, False),
            (1.0, "radar", YES, False),
            (6.0, "radar", TICK, False),
        ],
    )

    assert fusion.ghosts == {"radar": 1, "camera": 1}

    # Someone who really is there is seen as a person, and the radar is still saying so.
    play(fusion, [(8.0, "camera", PERSON, True)])
    assert fusion.reason == "radar, confirmed by camera: 1 person"


def test_a_camera_that_sees_a_person_confirms_itself() -> None:
    fusion = radar_and_camera(camera_roles=None)

    play(fusion, [(0.0, "radar", NO, False), (1.0, "camera", PERSON, True)])

    assert fusion.reason == "camera: 1 person (it confirms itself)"


def test_a_still_reader_is_held_by_the_radar_after_the_camera_loses_them() -> None:
    fusion = radar_and_camera()
    play(
        fusion,
        [
            (0.0, "camera", NO, False),
            (1.0, "radar", near(2.1), False),
            (2.0, "camera", PERSON, True),
            # The reader sits still: the camera sees nobody, the radar does.
            (30.0, "camera", NO, True),
            (600.0, "radar", TICK, True),
            (601.0, "radar", NO, False),
        ],
    )

    assert fusion.reason == "radar and camera clear"
    assert fusion.next_deadline() is None


@pytest.mark.parametrize("unconfirmable", ["trust_trigger", "wait"])
def test_a_switched_off_camera_is_decided_by_unconfirmable_and_the_reason_says_so(unconfirmable: str) -> None:
    fusion = radar_and_camera(unconfirmable=unconfirmable)
    play(fusion, [(0.0, "camera", OFF, None)])

    if unconfirmable == "trust_trigger":
        play(fusion, [(1.0, "radar", YES, True)])
        assert fusion.reason == "radar, nothing can confirm (camera switched off)"
    else:
        play(fusion, [(1.0, "radar", YES, False)])
        assert fusion.reason == "radar waiting, nothing can confirm (camera switched off)"
    assert fusion.snapshot().inputs[1].off is True


@pytest.mark.parametrize("unconfirmable", ["trust_trigger", "wait"])
def test_a_dark_room_is_decided_by_unconfirmable(unconfirmable: str) -> None:
    fusion = radar_and_camera(unconfirmable=unconfirmable)
    # A camera in the dark doesn't know, so the answer isn't known either.
    play(fusion, [(0.0, "camera", DARK, None)])

    if unconfirmable == "trust_trigger":
        play(fusion, [(1.0, "radar", YES, True)])
        assert fusion.reason == "radar, nothing can confirm (camera blind)"
        # The radar going quiet ends it, as it would with `any`.
        play(fusion, [(60.0, "radar", NO, False)])
        assert fusion.reason == "radar clear"
    else:
        play(fusion, [(1.0, "radar", YES, False)])
        assert fusion.reason == "radar waiting, nothing can confirm (camera blind)"
        # The lights come on and the camera sees nobody: the radar is just unconfirmed, a ghost if it goes on.
        play(fusion, [(3.0, "camera", NO, False), (6.0, "radar", TICK, False)])
        assert fusion.ghosts["radar"] == 1
        # Someone is seen while the radar is still saying yes.
        play(fusion, [(8.0, "camera", PERSON, True)])
        assert fusion.reason == "radar, confirmed by camera: 1 person"


def test_a_camera_that_goes_dark_after_seeing_someone_no_longer_holds_them() -> None:
    fusion = radar_and_camera()
    play(fusion, [(0.0, "camera", NO, False), (1.0, "radar", YES, False), (2.0, "camera", PERSON, True)])

    play(fusion, [(10.0, "radar", NO, True), (11.0, "camera", DARK, False)])

    assert fusion.reason == "radar clear"


def test_a_camera_unplugged_mid_evening_leaves_the_radar_in_charge() -> None:
    fusion = radar_and_camera()
    play(fusion, [(0.0, "camera", NO, False), (1.0, "radar", YES, False), (2.0, "camera", PERSON, True)])

    fusion.update("camera", replace(UNPLUGGED, at=60.0))
    # A change of health is looked at at once.
    assert fusion.next_deadline() == 60.0
    play(fusion, [(60.0, "camera", TICK, True), (100.0, "radar", TICK, True)])
    assert fusion.failed is False

    play(fusion, [(120.0, "radar", NO, False)])
    # With nothing to confirm it, the radar is trusted again.
    play(fusion, [(200.0, "radar", YES, True)])

    assert fusion.reason == "radar, nothing can confirm (camera failed)"


def test_when_every_input_fails_the_last_answer_stands() -> None:
    fusion = radar_and_camera()
    play(fusion, [(0.0, "camera", NO, False), (1.0, "radar", YES, False), (2.0, "camera", PERSON, True)])

    play(fusion, [(10.0, "camera", UNPLUGGED, True), (10.0, "radar", UNPLUGGED, True)])

    assert fusion.failed is True
    assert fusion.reason == "radar, confirmed by camera: 1 person"
    play(fusion, [(500.0, "radar", TICK, True)])

    # The radar comes back, saying nobody, and it is the only input that knows.
    play(fusion, [(600.0, "radar", NO, False)])
    assert fusion.failed is False
    assert fusion.reason == "radar clear"


@pytest.mark.parametrize(
    ("distance_m", "expected"),
    [(0.8, True), (1.19, True), (1.2, False), (3.0, False), (None, False)],
)
def test_a_trigger_close_enough_needs_no_confirming(distance_m: float | None, expected: bool) -> None:
    fusion = PresenceFusion(
        [
            FusionInput("radar", 0.0, "ld2420_uart", trust_within_m=1.2),
            FusionInput("camera", 0.0, "camera", roles=("confirm",)),
        ],
        FusionSettings(mode="confirm"),
    )
    play(
        fusion, [(0.0, "camera", NO, False), (1.0, "radar", YES if distance_m is None else near(distance_m), expected)]
    )

    if expected:
        assert fusion.reason == f"radar at {distance_m:.1f} m, close enough to trust"


@pytest.mark.parametrize(
    ("gap", "expected"),
    [(0.0, True), (4.5, True), (5.0, True), (5.5, False)],
)
@pytest.mark.parametrize("trigger_first", [True, False])
def test_a_trigger_and_a_confirmer_must_be_within_the_window_either_side(
    trigger_first: bool, gap: float, expected: bool
) -> None:
    fusion = radar_and_camera()
    first, second = ("radar", "camera") if trigger_first else ("camera", "radar")
    saying = {"radar": YES, "camera": PERSON}
    # The first has stopped by the time the second starts, `gap` seconds later, unless the gap is nothing.
    rows: list[Row] = [(0.0, "camera", NO, False), (0.0, "radar", NO, False), (1.0, first, saying[first], False)]
    if gap:
        rows.append((2.0, first, NO, False))
        rows.append((2.0 + gap, second, saying[second], expected))
    else:
        rows.append((1.0, second, saying[second], expected))
    play(fusion, rows)

    # A radar that has stopped in the meantime can't turn the screen on, but the window is about when each started
    # saying yes and when it stopped: with the camera first and over, the radar's new yes is the one still going.
    if expected:
        assert "confirmed by camera" in fusion.reason


def test_a_veto_ends_presence_when_the_camera_has_seen_nobody_for_long_enough() -> None:
    fusion = radar_and_camera(camera_roles=("confirm", "hold", "veto"), veto_after_s=60.0)
    play(fusion, [(0.0, "camera", NO, False), (1.0, "radar", near(3.0), False), (2.0, "camera", PERSON, True)])
    # The camera sees nobody from 10 s on, and the radar still sees something (the next room, say).
    play(fusion, [(10.0, "camera", NO, True)])
    assert fusion.next_deadline() == 70.0

    play(fusion, [(69.0, "radar", TICK, True), (70.0, "radar", TICK, False)])

    assert fusion.reason == "camera saw nobody for 60 s"
    # The radar was the input that was still saying yes.
    assert fusion.ghosts == {"radar": 1, "camera": 0}
    assert fusion.next_deadline() is None


def test_a_veto_counts_from_when_presence_came_on_if_that_is_later() -> None:
    fusion = PresenceFusion(
        [
            FusionInput("radar", 0.0, "ld2420_uart", trust_within_m=1.0),
            FusionInput("camera", 0.0, "camera", roles=("confirm", "hold", "veto")),
        ],
        FusionSettings(mode="confirm", veto_after_s=60.0),
    )
    # The camera has seen nobody since 0, and someone steps up to the wall at 100: trusted, so no veto yet.
    play(fusion, [(0.0, "camera", NO, False), (100.0, "radar", near(0.5), True)])
    assert fusion.next_deadline() is None

    # They step back. The camera's nobody is old, but presence only came on at 100, so the veto is due at 160.
    play(fusion, [(110.0, "radar", near(3.0), True)])
    assert fusion.next_deadline() == 160.0
    play(fusion, [(159.0, "radar", TICK, True), (160.0, "radar", TICK, False)])
    assert fusion.reason == "camera saw nobody for 60 s"


def test_a_trusted_trigger_beats_a_veto_that_was_already_counting() -> None:
    fusion = PresenceFusion(
        [
            FusionInput("radar", 0.0, "ld2420_uart", trust_within_m=1.0),
            FusionInput("camera", 0.0, "camera", roles=("confirm", "hold", "veto")),
        ],
        FusionSettings(mode="confirm", veto_after_s=60.0),
    )
    play(fusion, [(0.0, "camera", NO, False), (1.0, "radar", near(3.0), False), (2.0, "camera", PERSON, True)])
    play(fusion, [(10.0, "camera", NO, True)])
    assert fusion.next_deadline() == 70.0

    # Someone steps up to the wall. They are real, so the veto does not fire.
    play(fusion, [(30.0, "radar", near(0.5), True)])
    assert fusion.next_deadline() is None
    play(fusion, [(80.0, "radar", TICK, True)])


def test_nothing_is_vetoed_unless_veto_after_is_set() -> None:
    fusion = radar_and_camera(camera_roles=("confirm", "hold", "veto"))
    play(fusion, [(0.0, "camera", NO, False), (1.0, "radar", YES, False), (2.0, "camera", PERSON, True)])

    play(fusion, [(10.0, "camera", NO, True), (100000.0, "radar", TICK, True)])

    assert fusion.next_deadline() is None


def test_what_was_over_before_a_veto_cannot_bring_presence_back() -> None:
    fusion = radar_and_camera(camera_roles=("confirm", "hold", "veto"), veto_after_s=60.0)
    play(fusion, [(0.0, "camera", NO, False), (1.0, "radar", near(3.0), False), (2.0, "camera", PERSON, True)])
    play(fusion, [(10.0, "camera", NO, True), (70.0, "radar", TICK, False)])

    # The radar is still saying yes, and the camera's confirming is old news. Nothing happens, however long.
    play(fusion, [(200.0, "radar", TICK, False), (400.0, "camera", TICK, False)])
    assert fusion.next_deadline() is None

    # A new sighting, with the radar still there, does it.
    play(fusion, [(500.0, "camera", PERSON, True)])
    assert fusion.reason == "radar at 3.0 m, confirmed by camera: 1 person"


def test_a_normal_leave_cannot_be_undone_by_old_evidence() -> None:
    fusion = radar_and_camera()
    play(fusion, [(0.0, "camera", NO, False), (1.0, "radar", YES, False), (2.0, "camera", PERSON, True)])
    play(fusion, [(10.0, "camera", NO, True), (11.0, "radar", NO, False)])

    # The radar says yes again. The camera's last sighting was over before presence went off, so it doesn't count.
    play(fusion, [(12.0, "radar", YES, False)])
    # A new one does.
    play(fusion, [(15.0, "camera", PERSON, True)])


def test_the_fused_answer_can_be_held_longer() -> None:
    fusion = PresenceFusion({"a": 0.0}, FusionSettings(hold=2.0))

    fusion.update("a", says(True, 0.0))
    assert fusion.tick(0.0) == (None, (("a", True),))
    assert fusion.next_deadline() == 2.0
    assert fusion.tick(2.0) == (True, ())
    assert fusion.next_deadline() is None

    # A flicker shorter than the hold is dropped.
    fusion.update("a", says(False, 3.0))
    fusion.tick(3.0)
    fusion.update("a", says(True, 4.0))
    assert fusion.tick(4.0) == (None, (("a", True),))
    assert fusion.tick(10.0) == (None, ())
    assert fusion.state is True
    fusion.update("a", says(False, 11.0))
    assert fusion.tick(11.0) == (None, (("a", False),))
    assert fusion.next_deadline() == 13.0
    assert fusion.tick(13.0)[0] is False
    assert fusion.reason == "a clear"


def test_the_hold_applies_to_every_mode() -> None:
    fusion = radar_and_camera(hold=2.0)
    play(fusion, [(0.0, "camera", NO, None), (1.0, "radar", near(3.0), None), (2.0, "camera", PERSON, False)])

    # The first answer, off, had held for 2 s by then. The mode says on at 2.0, and that has to hold too.
    assert fusion.next_deadline() == 4.0
    play(fusion, [(3.9, "radar", TICK, False), (4.0, "radar", TICK, True)])
    assert fusion.reason == "radar at 3.0 m, confirmed by camera: 1 person"


# any mode, with what is new about it


def test_in_any_mode_the_reasons_name_who_said_yes_and_who_is_clear() -> None:
    fusion = PresenceFusion([FusionInput("radar", 0.0, "ld2420_uart"), FusionInput("door", 0.0)])
    fusion.update("radar", replace(NO, at=0.0))
    fusion.update("door", replace(NO, at=0.0))
    fusion.tick(0.0)
    assert fusion.reason == "radar and door clear"

    play(fusion, [(1.0, "radar", near(2.14), True)])
    assert fusion.reason == "radar at 2.1 m"
    play(fusion, [(2.0, "door", YES, True), (3.0, "radar", NO, True)])
    play(fusion, [(4.0, "door", NO, False)])
    assert fusion.reason == "radar and door clear"


def test_a_reason_names_everyone_who_said_yes() -> None:
    fusion = PresenceFusion([FusionInput(name, 0.0) for name in ("a", "b", "c")])

    for name in "abc":
        fusion.update(name, replace(near(1.0) if name == "a" else replace(YES, people=2), at=0.0))
    fusion.tick(0.0)

    assert fusion.reason == "a at 1.0 m, b: 2 people and c: 2 people"


def test_in_any_mode_a_blind_input_is_left_out_like_a_broken_one() -> None:
    fusion = PresenceFusion([FusionInput("a", 0.0), FusionInput("camera", 0.0, "camera")])
    play(fusion, [(0.0, "a", NO, False), (1.0, "camera", PERSON, True)])

    # Its person no longer holds the answer on once it can't see.
    play(fusion, [(2.0, "camera", DARK, False)])
    assert fusion.reason == "a clear"


def test_in_any_mode_a_motion_only_yes_counts() -> None:
    fusion = PresenceFusion([FusionInput("a", 0.0), FusionInput("camera", 0.0, "camera")])

    play(fusion, [(0.0, "a", NO, False), (1.0, "camera", MOTION, True)])
    assert fusion.reason == "camera"


# score mode


def scorer(on: float = 1.0, off: float = 0.4, **kwargs: float) -> PresenceFusion:
    return PresenceFusion(
        [
            FusionInput("radar", 0.0, "ld2420_uart"),
            FusionInput("door", 0.0, "gpio", decay_s=kwargs.get("door_decay", 5.0)),
            FusionInput("camera", 0.0, "camera"),
        ],
        FusionSettings(mode="score", on_score=on, off_score=off),
    )


def test_score_adds_what_each_input_says_and_turns_on_at_on_score() -> None:
    fusion = scorer()

    # The door's 0.8 alone is not enough.
    play(fusion, [(0.0, "door", YES, False)])
    assert fusion.reason == "score 0.8, under 1"
    # A camera's motion is worth half its weight, times its confidence: 1.0 x 0.5 x 0.5.
    play(fusion, [(1.0, "camera", MOTION, True)])

    assert fusion.reason == "score 1.05: door 0.8, camera 0.25"


def test_score_a_single_strong_input_is_enough_and_nobody_knowing_is_none() -> None:
    fusion = scorer()
    assert fusion.tick(0.0) == (None, ())

    play(fusion, [(1.0, "radar", YES, True)])

    assert fusion.reason == "score 1: radar 1"


def test_score_off_is_lower_than_on_so_it_does_not_flap() -> None:
    fusion = scorer()
    play(fusion, [(0.0, "radar", YES, True), (1.0, "door", NO, True)])

    # The radar stops at 10 s. Its yes fades from 1.0 over 5 s, and presence holds until it is below 0.4, at 13 s.
    play(fusion, [(10.0, "radar", NO, True), (11.0, "door", TICK, True), (12.9, "door", TICK, True)])
    deadline = fusion.next_deadline()
    assert deadline == pytest.approx(13.0, abs=1e-9)
    assert deadline is not None

    # The deadline is a time a tick acts on, even on float error.
    play(fusion, [(deadline, "door", TICK, False)])
    assert fusion.reason.startswith("score 0.4, under 0.4")
    assert fusion.next_deadline() is None


def test_score_crossing_is_solved_across_fades_that_end_at_different_times() -> None:
    fusion = scorer(door_decay=2.0)
    play(fusion, [(0.0, "radar", YES, True), (0.0, "door", YES, True), (0.0, "camera", NO, True)])
    play(fusion, [(10.0, "radar", NO, True), (12.0, "door", NO, True)])

    # Radar fades 1 -> 0 over 10..15 and the door 0.8 -> 0 over 12..14. Between 12 and 14 the sum is 8.6 - 0.6 t.
    assert fusion.next_deadline() == pytest.approx(8.2 / 0.6, abs=1e-9)
    deadline = fusion.next_deadline()
    assert deadline is not None
    play(fusion, [(deadline - 0.01, "door", TICK, True), (deadline, "door", TICK, False)])


def test_score_crossing_after_a_fade_has_ended() -> None:
    fusion = PresenceFusion(
        [FusionInput("radar", 0.0, "ld2420_uart"), FusionInput("door", 0.0, decay_s=2.0)],
        FusionSettings(mode="score", off_score=0.1),
    )
    play(
        fusion,
        [(0.0, "radar", YES, True), (0.0, "door", YES, True), (10.0, "radar", NO, True), (12.0, "door", NO, True)],
    )

    # At 14 the door is gone and the radar is at 0.2, falling 0.2 a second: 0.1 at 14.5.
    assert fusion.next_deadline() == pytest.approx(14.5, abs=1e-9)


def test_score_has_no_deadline_while_every_input_that_counts_still_says_yes() -> None:
    fusion = scorer()
    play(fusion, [(0.0, "radar", YES, True)])

    assert fusion.next_deadline() is None


def test_score_with_no_decay_drops_at_once() -> None:
    fusion = PresenceFusion(
        [FusionInput("radar", 0.0, "ld2420_uart", decay_s=0.0), FusionInput("door", 0.0)],
        FusionSettings(mode="score"),
    )
    play(fusion, [(0.0, "door", NO, False), (1.0, "radar", YES, True), (2.0, "radar", NO, False)])

    assert fusion.reason == "score 0, under 0.4"


def test_score_a_new_yes_while_fading_starts_from_full() -> None:
    fusion = scorer()
    play(fusion, [(0.0, "radar", YES, True), (1.0, "radar", NO, True), (2.0, "radar", YES, True)])

    assert fusion.next_deadline() is None


def test_score_leaves_out_a_failed_input_and_keeps_the_answer_when_all_have_failed() -> None:
    fusion = scorer()
    play(fusion, [(0.0, "radar", YES, True), (1.0, "door", NO, True)])

    play(fusion, [(2.0, "radar", UNPLUGGED, False)])
    assert fusion.reason == "score 0, under 0.4"

    play(fusion, [(3.0, "door", UNPLUGGED, False), (3.0, "camera", UNPLUGGED, False)])
    assert fusion.failed is True


# snapshot


def test_a_snapshot_before_any_evidence_knows_nothing() -> None:
    fusion = PresenceFusion([FusionInput(id="radar", hold=0.0, type="ld2420_uart"), FusionInput(id="pin", hold=0.0)])
    assert fusion.snapshot() == FusionSnapshot(
        mode="any",
        state=None,
        reason="",
        failed=False,
        inputs=(
            InputSnapshot("radar", "ld2420_uart", None, True, False, False, 0, None, None, None, False),
            InputSnapshot("pin", "gpio", None, True, False, False, 0, None, None, None, False),
        ),
    )


def test_a_snapshot_of_one_input_says_any_and_what_the_input_confirmed() -> None:
    fusion = PresenceFusion({"presence": 0.0})
    fusion.update("presence", says(True, 1.0))
    fusion.tick(1.0)
    snap = fusion.snapshot()
    assert (snap.mode, snap.state, snap.reason, snap.failed) == ("any", True, "presence", False)
    assert snap.inputs == (InputSnapshot("presence", "gpio", True, True, False, False, 0, None, None, None, True),)


def test_a_snapshot_keeps_inputs_in_config_order_with_their_types() -> None:
    fusion = PresenceFusion(
        [FusionInput(id="b", hold=0.0, type="ld2410_uart"), FusionInput(id="a", hold=0.0)],
        FusionSettings(mode="score"),
    )
    snap = fusion.snapshot()
    assert snap.mode == "score"
    assert [(item.id, item.type) for item in snap.inputs] == [("b", "ld2410_uart"), ("a", "gpio")]


def test_a_snapshot_carries_distance_people_and_motion_from_the_latest_evidence() -> None:
    fusion = PresenceFusion([FusionInput(id="radar", hold=0.0, type="ld2420_uart")])
    fusion.update(
        "radar", Evidence(present=True, confidence=1.0, healthy=True, distance_m=2.1, people=1, motion=0.25, at=1.0)
    )
    fusion.tick(1.0)
    item = fusion.snapshot().inputs[0]
    assert (item.present, item.distance_m, item.people, item.motion) == (True, 2.1, 1, 0.25)
    # The latest evidence is what counts, not the last time it saw someone.
    fusion.update("radar", Evidence(present=False, confidence=1.0, healthy=True, at=2.0))
    fusion.tick(2.0)
    item = fusion.snapshot().inputs[0]
    assert (item.present, item.distance_m, item.people, item.motion, item.has_evidence) == (
        False,
        None,
        None,
        None,
        True,
    )


def test_a_failed_input_has_no_state_and_no_distance_and_the_last_answer_stands() -> None:
    fusion = PresenceFusion([FusionInput(id="radar", hold=0.0, type="ld2420_uart")])
    fusion.update("radar", Evidence(present=True, confidence=1.0, healthy=True, distance_m=1.5, at=1.0))
    fusion.tick(1.0)
    fusion.update("radar", Evidence(present=None, confidence=0.0, healthy=False, distance_m=1.5, at=2.0))
    fusion.tick(2.0)
    snap = fusion.snapshot()
    assert snap.failed is True
    assert snap.state is True
    assert snap.inputs[0] == InputSnapshot("radar", "ld2420_uart", None, False, False, False, 0, None, None, None, True)


def test_a_blind_input_has_no_state_but_is_healthy() -> None:
    fusion = PresenceFusion({"pin": 0.0, "cam": 0.0})
    fusion.update("pin", says(False, 1.0))
    fusion.update("cam", Evidence(present=None, confidence=0.0, healthy=True, blind=True, at=1.0))
    fusion.tick(1.0)
    snap = fusion.snapshot()
    assert snap.failed is False
    assert snap.inputs[0].present is False
    assert (snap.inputs[1].present, snap.inputs[1].healthy, snap.inputs[1].blind) == (None, True, True)


def test_a_switched_off_input_is_blind_and_off_in_the_snapshot() -> None:
    fusion = PresenceFusion({"pin": 0.0, "cam": 0.0})
    fusion.update("pin", says(False, 1.0))
    fusion.update("cam", replace(OFF, at=1.0))
    fusion.tick(1.0)
    snap = fusion.snapshot()
    assert snap.failed is False
    assert (snap.inputs[0].off, snap.inputs[0].blind) == (False, False)
    assert (snap.inputs[1].present, snap.inputs[1].healthy, snap.inputs[1].blind, snap.inputs[1].off) == (
        None,
        True,
        True,
        True,
    )
    # Switching on again is a change like any other.
    fusion.update("cam", says(False, 2.0))
    assert fusion.snapshot().inputs[1].off is False


def test_switching_a_blind_camera_off_is_a_change_of_state_that_wakes_the_worker() -> None:
    fusion = PresenceFusion({"cam": 0.0})
    fusion.update("cam", replace(DARK, at=1.0))
    fusion.tick(1.0)
    assert fusion.next_deadline() is None

    fusion.update("cam", replace(OFF, at=2.0))

    assert fusion.next_deadline() == 2.0


def test_in_any_mode_a_switched_off_input_is_left_out_like_a_blind_one() -> None:
    fusion = PresenceFusion({"radar": 0.0, "cam": 0.0})
    play(fusion, [(0.0, "radar", NO, False), (1.0, "cam", replace(OFF, at=1.0), False)])
    # Off is "don't know", never "nobody": with only the camera left the last answer stands.
    play(fusion, [(2.0, "radar", replace(YES, healthy=False), False)])
    assert fusion.reason == "radar clear"


def test_a_snapshot_has_the_ghost_counts_and_does_not_change_anything() -> None:
    fusion = PresenceFusion(
        [FusionInput(id="radar", hold=0.0), FusionInput(id="cam", hold=0.0, type="camera")],
        FusionSettings(mode="confirm", confirm_window_s=5.0),
    )
    fusion.update("cam", says(False, 0.0))
    fusion.update("radar", says(True, 1.0))
    fusion.tick(1.0)
    before = fusion.next_deadline()
    first = fusion.snapshot()
    assert first == fusion.snapshot()
    assert fusion.next_deadline() == before
    fusion.tick(6.0)
    assert fusion.snapshot().inputs[0].ghosts == 1
    assert first.inputs[0].ghosts == 0
    assert fusion.snapshot().mode == "confirm"
    assert fusion.snapshot().state is False
    assert fusion.snapshot().reason == fusion.reason


def test_snapshots_are_frozen() -> None:
    snap = PresenceFusion({"presence": 0.0}).snapshot()
    with pytest.raises(AttributeError):
        snap.state = True  # type: ignore[misc]
    with pytest.raises(AttributeError):
        snap.inputs[0].present = True  # type: ignore[misc]


# Staleness: an input that has gone quiet for too long, and one that is forgotten


def stale_pair(**settings: object) -> PresenceFusion:
    """A radar that never goes stale and a PIR that does after 60 s, with no holds so the timeline is the story."""
    return PresenceFusion(
        [FusionInput("radar", 0.0, "ld2420_uart"), FusionInput("pir", 0.0, "mqtt", stale_after=60.0)],
        FusionSettings(**settings),  # type: ignore[arg-type]
    )


def test_a_stale_input_is_left_out_and_the_others_decide() -> None:
    fusion = stale_pair()
    fusion.update("radar", says(False, 0.0))
    fusion.update("pir", says(True, 0.0))
    assert fusion.tick(0.0)[0] is True

    # The radar keeps reporting, the PIR has said nothing for 60 s: its old yes no longer holds the screen on.
    fusion.update("radar", says(False, 59.0))
    assert fusion.tick(59.0) == (None, ())
    assert fusion.stale == ()
    assert fusion.tick(60.0)[0] is False

    assert fusion.stale == ("pir",)
    pir = fusion.snapshot().inputs[1]
    assert (pir.healthy, pir.present) == (False, None)
    assert fusion.snapshot().inputs[0].healthy is True
    assert fusion.failed is False


def test_a_stale_input_recovers_on_its_next_healthy_evidence_and_has_to_hold_again() -> None:
    fusion = PresenceFusion(
        [FusionInput("radar", 0.0, "ld2420_uart"), FusionInput("pir", 2.0, "mqtt", stale_after=60.0)]
    )
    fusion.update("radar", says(False, 0.0))
    fusion.update("pir", says(True, 0.0))
    fusion.tick(2.0)
    assert fusion.state is True
    fusion.tick(60.0)
    assert fusion.state is False and fusion.stale == ("pir",)

    fusion.update("pir", says(True, 100.0))
    assert fusion.stale == ()
    assert fusion.snapshot().inputs[1].healthy is True
    # A first reading again: it is not an answer until it has held for 2 s.
    assert fusion.tick(101.0) == (None, ())
    assert fusion.snapshot().inputs[1].present is None
    assert fusion.tick(102.0) == (True, (("pir", True),))


def test_a_stale_yes_cannot_come_back_for_a_moment_when_the_input_is_heard_again() -> None:
    fusion = PresenceFusion([FusionInput("pir", 2.0, "mqtt", stale_after=60.0), FusionInput("other", 0.0)])
    fusion.update("other", says(False, 0.0))
    fusion.update("pir", says(True, 0.0))
    fusion.tick(2.0)
    assert fusion.state is True
    fusion.tick(60.0)
    assert fusion.state is False

    # The PIR comes back saying nobody. Its filter has no memory of the yes, so the answer never turns on.
    fusion.update("pir", says(False, 100.0))
    assert fusion.snapshot().inputs[0].present is None
    assert fusion.tick(100.0)[0] is None
    assert fusion.state is False
    fusion.tick(102.0)
    assert fusion.snapshot().inputs[0].present is False
    assert fusion.state is False


def test_an_input_that_has_not_been_heard_never_goes_stale() -> None:
    fusion = stale_pair()
    fusion.update("radar", says(True, 0.0))
    fusion.tick(0.0)

    assert fusion.tick(10_000.0) == (None, ())
    assert fusion.stale == ()
    assert fusion.snapshot().inputs[1].healthy is True


def test_an_input_without_stale_after_never_goes_stale() -> None:
    fusion = PresenceFusion({"a": 0.0, "b": 0.0})
    fusion.update("a", says(True, 0.0))
    fusion.update("b", says(False, 0.0))
    fusion.tick(0.0)

    fusion.tick(1_000_000.0)

    assert fusion.state is True
    assert fusion.stale == ()
    assert fusion.next_deadline() is None


def test_every_report_that_is_healthy_restarts_the_stale_count() -> None:
    fusion = stale_pair()
    fusion.update("pir", says(True, 0.0))
    fusion.update("pir", says(True, 50.0))
    fusion.tick(50.0)

    fusion.tick(100.0)
    assert fusion.stale == ()
    fusion.tick(110.0)
    assert fusion.stale == ("pir",)


def test_the_stale_deadline_wakes_the_worker() -> None:
    fusion = stale_pair()
    assert fusion.next_deadline() is None
    fusion.update("pir", says(True, 10.0))
    fusion.tick(10.0)

    assert fusion.next_deadline() == 70.0

    fusion.update("pir", says(True, 30.0))
    fusion.tick(30.0)
    assert fusion.next_deadline() == 90.0

    fusion.tick(90.0)
    # Once it is stale there is nothing more to wait for.
    assert fusion.next_deadline() is None


def test_a_stale_input_makes_the_answer_due_at_once_so_the_worker_acts_on_it() -> None:
    fusion = stale_pair()
    fusion.update("radar", says(False, 0.0))
    fusion.update("pir", says(True, 0.0))
    fusion.tick(0.0)
    fusion.tick(60.0)
    # The tick that found it stale has handled the change. A forget in between ticks is due at its own time.
    assert fusion.next_deadline() is None
    fusion.forget("radar", 61.0)
    assert fusion.next_deadline() == 61.0


def test_forgetting_an_input_fails_it_and_it_is_not_stale() -> None:
    fusion = stale_pair()
    fusion.update("radar", says(False, 0.0))
    fusion.update("pir", says(True, 0.0))
    fusion.tick(0.0)
    assert fusion.state is True

    fusion.forget("pir", 5.0)

    assert fusion.next_deadline() == 5.0
    assert fusion.stale == ()
    pir = fusion.snapshot().inputs[1]
    assert (pir.healthy, pir.present) == (False, None)
    assert fusion.tick(5.0)[0] is False
    assert fusion.next_deadline() is None


def test_forgetting_an_unknown_id_is_ignored() -> None:
    fusion = stale_pair()
    fusion.update("pir", says(True, 0.0))
    fusion.tick(0.0)
    before = fusion.snapshot()

    fusion.forget("nope", 1.0)

    assert fusion.snapshot() == before
    assert fusion.next_deadline() == 60.0


def test_a_forgotten_input_is_heard_again_like_a_new_one() -> None:
    fusion = PresenceFusion([FusionInput("pir", 1.0, "mqtt"), FusionInput("radar", 0.0, "ld2420_uart")])
    fusion.update("radar", says(False, 0.0))
    fusion.update("pir", says(True, 0.0))
    fusion.tick(1.0)
    assert fusion.state is True
    fusion.forget("pir", 2.0)
    assert fusion.tick(2.0)[0] is False

    fusion.update("pir", says(False, 10.0))

    assert fusion.tick(10.0)[0] is None
    assert fusion.tick(11.0) == (None, (("pir", False),))
    assert fusion.state is False


def test_when_every_input_is_stale_it_has_failed_and_the_last_answer_stands() -> None:
    fusion = PresenceFusion(
        [FusionInput("a", 0.0, "mqtt", stale_after=60.0), FusionInput("b", 0.0, "mqtt", stale_after=120.0)]
    )
    fusion.update("a", says(True, 0.0))
    fusion.update("b", says(True, 0.0))
    assert fusion.tick(0.0)[0] is True

    assert fusion.tick(60.0) == (None, ())
    assert fusion.failed is False and fusion.state is True
    assert fusion.tick(120.0) == (None, ())

    assert fusion.failed is True
    assert fusion.stale == ("a", "b")
    assert fusion.state is True


def test_a_stale_input_ends_its_periods_so_a_ghost_waiting_on_it_is_dropped() -> None:
    fusion = PresenceFusion(
        [
            FusionInput("pir", 0.0, "mqtt", stale_after=3.0),
            FusionInput("cam", 0.0, "camera", roles=("confirm", "hold")),
        ],
        FusionSettings(mode="confirm", confirm_window_s=5.0),
    )
    fusion.update("cam", says(False, 0.0))
    fusion.update("pir", says(True, 1.0))
    fusion.tick(1.0)
    assert fusion.next_deadline() == 4.0

    fusion.tick(4.0)
    # It went stale inside the confirm window: not a trigger that nothing confirmed.
    fusion.tick(10.0)

    assert fusion.ghosts == {"pir": 0, "cam": 0}


def test_a_stale_input_is_left_out_in_confirm_mode() -> None:
    fusion = PresenceFusion(
        [
            FusionInput("radar", 0.0, "ld2420_uart"),
            FusionInput("pir", 0.0, "mqtt", roles=("trigger", "hold"), stale_after=30.0),
        ],
        FusionSettings(mode="confirm"),
    )
    fusion.update("radar", says(False, 0.0))
    fusion.update("pir", says(True, 0.0))
    fusion.tick(0.0)

    fusion.tick(30.0)

    assert fusion.stale == ("pir",)
    assert fusion.snapshot().inputs[1].present is None
    assert fusion.state is False


def test_a_stale_input_adds_nothing_to_the_score() -> None:
    fusion = PresenceFusion(
        [
            FusionInput("radar", 0.0, "ld2420_uart", decay_s=0.0),
            FusionInput("pir", 0.0, "mqtt", weight=0.6, decay_s=60.0, stale_after=30.0),
        ],
        FusionSettings(mode="score", on_score=0.5, off_score=0.4),
    )
    fusion.update("radar", says(False, 0.0))
    fusion.update("pir", says(True, 0.0))
    fusion.tick(0.0)
    assert fusion.state is True

    # Its yes would fade over 60 s, but it was left out at 30 s, so its score goes at once.
    fusion.tick(30.0)

    assert fusion.state is False
    assert fusion.reason.startswith("score 0")
