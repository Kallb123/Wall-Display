"""`wallcal-agent replay`: the engine, the comparison, the report and the command.

The main check is that a recording replays to the changes it recorded when its own settings are used. The recordings
are made here by driving a `PresenceFusion` the way the agent's worker does (readings at uneven times, a tick at every
deadline a little after it, as a thread that has to wake up would) and writing what happens with a `PresenceRecorder`.
"""

import io
import json
import re
import textwrap
from collections.abc import Sequence
from datetime import UTC
from pathlib import Path
from typing import Any

import pytest

from wallcal_agent import cli
from wallcal_agent.fusion import Evidence, FusionInput, FusionSettings, PresenceFusion
from wallcal_agent.presence_record import PresenceRecorder, RecordedForget, Segment, read_recording
from wallcal_agent.presence_replay import Change, Match, compare, main, replay_segment, time_present

# The wall clock at the start of every recording, so the times in a report are the same on every machine.
WALL = 1_700_000_000.0  # Tue 14 Nov 2023 22:13:20 UTC
LAG = 0.02  # how long after a deadline the worker gets to tick


class Rig:
    """The agent's presence side, with a recorder: a fusion that is fed readings and ticked at its deadlines."""

    def __init__(self, inputs: Sequence[FusionInput], settings: FusionSettings, start: float = 100.0) -> None:
        self.stream = io.StringIO()
        self.recorder = PresenceRecorder(self.stream, source="wallcal-agent 0.1.0", wall_clock=lambda: WALL)
        self.fusion = PresenceFusion(inputs, settings)
        self.recorder.start(inputs, settings, start)
        self.now = start

    def advance(self, until: float) -> None:
        """Ticks at every deadline up to `until`, each a moment after it was due (but never after `until`)."""
        while (deadline := self.fusion.next_deadline()) is not None and deadline <= until:
            now = max(min(deadline + LAG, until), self.now)
            changed, _ = self.fusion.tick(now)
            self.now = now
            if changed is not None:
                self.recorder.state(changed, self.fusion.reason, now)

    def hear(self, input_id: str, at: float, present: bool | None = True, **more: Any) -> None:
        self.advance(at)
        details: dict[str, Any] = {"confidence": 1.0, "healthy": True, **more}
        evidence = Evidence(present=present, at=at, **details)
        self.recorder.evidence(input_id, evidence)
        self.fusion.update(input_id, evidence)
        self.now = max(self.now, at)
        self.advance(at)

    def forget(self, input_id: str, at: float) -> None:
        self.advance(at)
        self.recorder.forget(input_id, at)
        self.fusion.forget(input_id, at)
        self.now = max(self.now, at)
        self.advance(at)

    def stop(self, at: float) -> None:
        self.advance(at)
        self.recorder.stop(at)

    def segments(self) -> tuple[Segment, ...]:
        return read_recording(self.stream.getvalue().splitlines()).segments


def recorded(segment: Segment) -> list[Change]:
    return [Change(state.at, state.present, state.reason) for state in segment.states]


def assert_replays_the_recording(segment: Segment, *, numbers_may_differ: bool = False) -> None:
    """The replay with the recorded settings gives the recorded changes: the same answers, for the same reasons, at
    times that differ only by the worker's lag (a tick for each hold in turn, so a few times `LAG`).

    A score's reason says the score at the moment of the tick, which falls as an input fades, so the number in it is
    a hundredth out when the worker was a moment late: with `numbers_may_differ` the digits are not compared."""
    result = replay_segment(segment, segment.inputs, segment.settings)
    before = recorded(segment)
    assert before, "the scenario should change the answer"

    def words(change: Change) -> tuple[bool, str]:
        return change.present, re.sub(r"\d+(\.\d+)?", "N", change.reason) if numbers_may_differ else change.reason

    assert [words(c) for c in result.changes] == [words(c) for c in before]
    for replayed, original in zip(result.changes, before, strict=True):
        assert replayed.at == pytest.approx(original.at, abs=3 * LAG)
    assert all(match.recorded and match.replayed for match in compare(before, result.changes, 0.1))


# ---------------------------------------------------------------------------------------------------------------------
# A recording made like the agent's replays to the same changes, mode by mode.
# ---------------------------------------------------------------------------------------------------------------------


def test_any_mode_with_two_inputs_replays_to_what_was_recorded() -> None:
    inputs = [FusionInput("radar", 0.5, "ld2420_uart"), FusionInput("door", 1.0, "gpio")]
    rig = Rig(inputs, FusionSettings(mode="any", hold=0.3))
    rig.hear("radar", 101.0, False)
    rig.hear("door", 101.3, False)
    rig.hear("radar", 110.0, True, distance_m=2.1)
    rig.hear("radar", 110.1, True, distance_m=2.0)
    rig.hear("door", 113.7, True)
    rig.hear("radar", 120.4, False)
    rig.hear("door", 123.9, False)
    rig.hear("radar", 140.0, True, distance_m=1.0)
    rig.hear("radar", 141.5, False)
    rig.stop(160.0)

    [segment] = rig.segments()
    assert_replays_the_recording(segment)
    # The first answer is "nobody", from the first readings; then the radar's arrival, and so on.
    assert [c.present for c in recorded(segment)] == [False, True, False, True, False]


def test_confirm_mode_with_a_ghost_replays_to_what_was_recorded_and_counts_the_ghost() -> None:
    inputs = [
        FusionInput("radar", 0.2, "ld2420_uart", ("trigger", "hold")),
        FusionInput("camera", 0.2, "camera", ("confirm", "hold")),
    ]
    rig = Rig(inputs, FusionSettings(mode="confirm", confirm_window_s=3.0))
    rig.hear("camera", 101.0, False, people=0)
    rig.hear("radar", 101.2, False)
    # The radar sees something (a fan, the cat) that the camera never does: a ghost.
    rig.hear("radar", 110.0, True, distance_m=3.0)
    rig.hear("camera", 111.0, False, people=0)
    rig.hear("radar", 118.0, False)
    # A real arrival, confirmed 1.3 s after the radar.
    rig.hear("radar", 130.0, True, distance_m=2.0)
    rig.hear("camera", 131.3, True, people=1)
    rig.hear("radar", 150.0, False)
    rig.hear("camera", 152.0, False, people=0)
    rig.stop(170.0)

    [segment] = rig.segments()
    assert_replays_the_recording(segment)
    result = replay_segment(segment, segment.inputs, segment.settings)
    assert result.ghosts == rig.fusion.ghosts
    assert result.ghosts["radar"] == 1


def test_confirm_mode_trusts_a_trigger_close_enough_and_replays_it() -> None:
    inputs = [
        FusionInput("radar", 0.2, "ld2420_uart", ("trigger", "hold"), trust_within_m=1.0),
        FusionInput("camera", 0.2, "camera", ("confirm", "hold")),
    ]
    rig = Rig(inputs, FusionSettings(mode="confirm", confirm_window_s=3.0))
    rig.hear("camera", 101.0, False)
    rig.hear("radar", 105.0, True, distance_m=0.6)
    rig.hear("radar", 120.0, False)
    rig.stop(130.0)

    [segment] = rig.segments()
    assert_replays_the_recording(segment)


def test_score_mode_replays_to_what_was_recorded() -> None:
    inputs = [
        FusionInput("radar", 0.2, "ld2420_uart", weight=0.7, decay_s=4.0),
        FusionInput("camera", 0.2, "camera", weight=0.6, decay_s=2.0),
    ]
    rig = Rig(inputs, FusionSettings(mode="score", on_score=1.0, off_score=0.4))
    rig.hear("radar", 101.0, True, confidence=0.9)
    rig.hear("camera", 103.0, True, confidence=0.8, people=1)
    rig.hear("radar", 108.0, False)
    rig.hear("camera", 109.0, False, people=0)
    rig.stop(130.0)

    [segment] = rig.segments()
    assert_replays_the_recording(segment, numbers_may_differ=True)


def test_a_forget_and_a_stale_mqtt_input_replay_to_what_was_recorded() -> None:
    inputs = [
        FusionInput("radar", 0.2, "ld2420_uart"),
        FusionInput("hall", 0.2, "mqtt", stale_after=30.0),
    ]
    rig = Rig(inputs, FusionSettings(mode="any"))
    rig.hear("radar", 101.0, False)
    # The PIR says yes once, and then nothing: it goes stale 30 s later and no longer counts.
    rig.hear("hall", 110.0, True)
    rig.hear("radar", 150.0, True)
    rig.hear("radar", 160.0, False)
    # The broker is lost.
    rig.hear("hall", 200.0, True)
    rig.forget("hall", 205.0)
    rig.hear("radar", 220.0, True)
    rig.hear("radar", 230.0, False)
    rig.stop(300.0)

    [segment] = rig.segments()
    assert_replays_the_recording(segment)
    assert len(recorded(segment)) >= 4
    assert any(isinstance(event, RecordedForget) for event in segment.events)


def test_every_segment_of_a_file_replays_on_its_own_even_when_the_clock_goes_back() -> None:
    first = Rig([FusionInput("door", 0.5, "gpio")], FusionSettings(), start=5000.0)
    first.hear("door", 5010.0, True)
    first.hear("door", 5020.0, False)
    first.stop(5030.0)
    # After a reboot the monotonic clock starts over.
    second = Rig([FusionInput("door", 0.5, "gpio")], FusionSettings(), start=3.0)
    second.hear("door", 10.0, True)
    second.hear("door", 20.0, False)
    second.stop(30.0)

    recording = read_recording((first.stream.getvalue() + second.stream.getvalue()).splitlines())

    assert len(recording.segments) == 2
    for segment in recording.segments:
        assert_replays_the_recording(segment)


# ---------------------------------------------------------------------------------------------------------------------
# What the engine does with a config that is not the recording's.
# ---------------------------------------------------------------------------------------------------------------------


def two_input_segment() -> Segment:
    rig = Rig([FusionInput("radar", 0.5, "ld2420_uart"), FusionInput("door", 0.5, "gpio")], FusionSettings())
    rig.hear("radar", 110.0, True)
    rig.hear("radar", 112.0, False)
    rig.hear("door", 120.0, True)
    rig.hear("door", 125.0, False)
    rig.stop(140.0)
    return rig.segments()[0]


def test_a_longer_hold_changes_when_the_answer_changes() -> None:
    segment = two_input_segment()
    longer = [FusionInput("radar", 3.0, "ld2420_uart"), FusionInput("door", 0.5, "gpio")]

    result = replay_segment(segment, longer, segment.settings)

    # The radar's yes lasted 2 s, so a 3 s hold never lets it through (its first answer is the "no" after it); the
    # door's is as before.
    assert [(change.present, round(change.at, 1)) for change in result.changes] == [
        (False, 115.0),
        (True, 120.5),
        (False, 125.5),
    ]


def test_renamed_inputs_are_heard_under_their_new_names() -> None:
    segment = two_input_segment()
    inputs = [FusionInput("sensor", 0.5, "ld2420_uart"), FusionInput("pir", 0.5, "gpio")]

    result = replay_segment(segment, inputs, segment.settings, {"radar": "sensor", "door": "pir"})

    assert len(result.changes) == 4
    assert result.ignored_inputs == ()
    assert result.unheard_inputs == ()


def test_recorded_inputs_the_fusion_lacks_are_ignored_and_the_ones_it_never_heard_are_named() -> None:
    segment = two_input_segment()
    inputs = [FusionInput("radar", 0.5, "ld2420_uart"), FusionInput("window", 0.5, "gpio")]

    result = replay_segment(segment, inputs, segment.settings)

    assert result.ignored_inputs == ("door",)
    assert result.unheard_inputs == ("window",)
    assert [change.present for change in result.changes] == [True, False]


def test_a_segment_with_nothing_in_it_replays_to_nothing() -> None:
    rig = Rig([FusionInput("door", 0.5, "gpio")], FusionSettings())
    rig.stop(110.0)
    [segment] = rig.segments()

    result = replay_segment(segment, segment.inputs, segment.settings)

    assert result.changes == ()
    assert result.unheard_inputs == ("door",)


# ---------------------------------------------------------------------------------------------------------------------
# compare and time_present
# ---------------------------------------------------------------------------------------------------------------------


def on(at: float) -> Change:
    return Change(at, True, "yes")


def off(at: float) -> Change:
    return Change(at, False, "no")


def test_compare_pairs_changes_of_the_same_kind_within_the_tolerance() -> None:
    matches = compare([on(10.0), off(20.0)], [on(10.5), off(23.5)], tolerance=2.0)

    assert matches[0].recorded == on(10.0)
    assert matches[0].replayed == on(10.5)
    assert [(m.recorded, m.replayed) for m in matches[1:]] == [(off(20.0), None), (None, off(23.5))]


def test_compare_does_not_pair_an_on_with_an_off() -> None:
    assert compare([on(10.0)], [off(10.0)], 5.0) == [Match(on(10.0), None), Match(None, off(10.0))]


def test_compare_leaves_the_extras_of_either_side_unpaired_in_time_order() -> None:
    matches = compare([on(10.0), off(30.0)], [on(1.0), on(10.2), off(30.2), on(50.0)], 1.0)

    assert [(m.recorded and m.recorded.at, m.replayed and m.replayed.at) for m in matches] == [
        (None, 1.0),
        (10.0, 10.2),
        (30.0, 30.2),
        (None, 50.0),
    ]


def test_compare_with_a_zero_tolerance_needs_the_same_instant() -> None:
    assert compare([on(10.0)], [on(10.0)], 0.0)[0].replayed == on(10.0)
    assert compare([on(10.0)], [on(10.1)], 0.0)[0].replayed is None


def test_compare_of_nothing_is_nothing() -> None:
    assert compare([], [], 2.0) == []


def test_time_present_adds_up_the_spans_with_someone_there() -> None:
    assert time_present([on(10.0), off(20.0), on(30.0), off(35.0)], 0.0, 100.0) == 15.0


def test_time_present_counts_nobody_before_the_first_change_and_somebody_after_a_last_on() -> None:
    assert time_present([off(5.0), on(90.0)], 0.0, 100.0) == 10.0


def test_time_present_clips_to_the_segment() -> None:
    assert time_present([on(-10.0), off(50.0)], 0.0, 40.0) == 40.0
    assert time_present([], 0.0, 40.0) == 0.0


# ---------------------------------------------------------------------------------------------------------------------
# The command.
# ---------------------------------------------------------------------------------------------------------------------


def flat(text: str) -> str:
    """The text with its line breaks and runs of spaces turned into single spaces, for a sentence the report wraps."""
    return " ".join(text.split())


def run(*argv: str) -> tuple[int, str, str]:
    out, err = io.StringIO(), io.StringIO()
    code = main(list(argv), out=out, err=err, tz=UTC)
    return code, out.getvalue(), err.getvalue()


@pytest.fixture
def recording_file(tmp_path: Path) -> Path:
    """Two segments: radar and camera in confirm mode, then a single door."""
    first = Rig(
        [
            FusionInput("radar", 0.2, "ld2420_uart", ("trigger", "hold")),
            FusionInput("camera", 0.2, "camera", ("confirm", "hold")),
        ],
        FusionSettings(mode="confirm", confirm_window_s=3.0),
    )
    first.hear("camera", 101.0, False)
    first.hear("radar", 110.0, True, distance_m=3.0)
    first.hear("radar", 118.0, False)
    first.hear("radar", 130.0, True, distance_m=2.0)
    first.hear("camera", 131.3, True, people=1)
    first.hear("radar", 150.0, False)
    first.hear("camera", 152.0, False, people=0)
    first.stop(170.0)
    second = Rig([FusionInput("door", 0.5, "gpio")], FusionSettings(), start=7.0)
    second.hear("door", 10.0, True)
    second.hear("door", 20.0, False)
    # No stop: the power went, and the last line was cut short.
    second.hear("door", 30.0, False)
    path = tmp_path / "presence.jsonl"
    path.write_text(first.stream.getvalue() + second.stream.getvalue() + '{"type":"evid')
    return path


def write_config(tmp_path: Path, presence: str, name: str = "other.yaml") -> Path:
    path = tmp_path / name
    path.write_text(
        "display_id: hallway\nmqtt:\n  host: broker.test\nsensors:\n  presence: true\n" + textwrap.dedent(presence)
    )
    return path


def test_without_a_config_each_segment_is_replayed_with_its_own_settings(recording_file: Path) -> None:
    code, out, err = run(str(recording_file))

    assert (code, err) == (0, "")
    assert (
        "presence.jsonl, segment 1 of 2: Tue 14 Nov 2023 22:13:20 to 22:14:30 (1 min 10 s), from wallcal-agent 0.1.0"
        in out
    )
    assert "presence.jsonl, segment 2 of 2: Tue 14 Nov 2023 22:13:20 to 22:13:43 (23 s)" in out
    assert "Inputs: radar (ld2420_uart, 4 readings), camera (camera, 3 readings)" in out
    assert out.count("Replayed with the settings it was recorded with.") == 2
    # Both of the first segment's changes are the same, and so are the second's.
    assert "Changes: 2 recorded, 2 replayed, 2 the same within 2 s." in out
    assert "Changes: 2 recorded, 2 replayed, 2 the same within 2 s." in out.split("segment 2 of 2")[1]
    assert "Possible ghosts (replayed): radar 1, camera 0." in out
    assert "Skipped 1 line at the end of presence.jsonl that was cut short" in out
    assert "this segment didn't end with a stop record" in out


def test_the_table_lists_each_change_with_what_was_recorded_and_replayed(recording_file: Path) -> None:
    code, out, _ = run(str(recording_file), "--segment", "1")

    assert code == 0
    lines = out.splitlines()
    header = next(line for line in lines if line.lstrip().startswith("Time"))
    assert header.split() == ["Time", "Recorded", "Replayed", "Reason", "(replayed,", "else", "recorded)"]
    rows = [line for line in lines if line.startswith("  22:")]
    assert [row.split()[1] for row in rows] == ["off", "on", "off"]
    assert rows[1].split()[:3] == ["22:13:51", "on", "on"]
    assert "radar at 2.0 m, confirmed by camera: 1 person" in rows[1]
    assert "Someone there: 21 s recorded, 21 s replayed." in out


def test_a_config_with_other_settings_says_what_differs_and_how_the_changes_differ(
    recording_file: Path, tmp_path: Path
) -> None:
    config = write_config(
        tmp_path,
        """\
        presence:
          inputs:
            - id: radar
              type: ld2420_uart
              hold_ms: 1000
              roles: [trigger, hold]
            - id: camera
              type: camera
              roles: [confirm, hold]
          fusion:
            mode: any
        """,
    )

    code, out, err = run(str(recording_file), "--config", str(config), "--segment", "1")

    assert (code, err) == (0, "")
    assert "Replayed with other.yaml. Settings that differ: fusion mode confirm -> any" in out
    assert "radar hold 0.2 s -> 1 s" in flat(out)
    assert "fusion confirm_window_s 3 s -> 5 s" in flat(out)
    # In any mode the radar at 110 s, which nothing confirmed, is an arrival too (and a departure when it ends).
    assert "Changes: 3 recorded, 5 replayed, 3 the same within 2 s." in out
    assert "  22:13:31  -         on            radar at 3.0 m" in out
    assert "Possible ghosts" not in out


def test_rename_connects_a_recorded_input_to_the_configs(recording_file: Path, tmp_path: Path) -> None:
    config = write_config(
        tmp_path,
        """\
        presence:
          inputs:
            - id: sensor
              type: gpio
        """,
    )

    code, out, err = run(str(recording_file), "--config", str(config), "--segment", "2", "--rename", "door=sensor")

    assert (code, err) == (0, "")
    assert "never said anything" not in out
    assert "left out" not in out
    assert "Changes: 2 recorded, 2 replayed, 2 the same within 2 s." in out


def test_inputs_on_only_one_side_are_named_in_the_notes(recording_file: Path, tmp_path: Path) -> None:
    config = write_config(
        tmp_path,
        """\
        presence:
          inputs:
            - id: window
              type: gpio
        """,
    )

    code, out, _ = run(str(recording_file), "--config", str(config), "--segment", "2")

    assert code == 0
    assert "the recording has input door, which other.yaml doesn't have (left out)." in flat(out)
    assert "other.yaml's input window never said anything." in flat(out)
    assert "Changes: 2 recorded, 0 replayed, 0 the same within 2 s." in out


def test_the_tolerance_decides_what_counts_as_the_same(recording_file: Path, tmp_path: Path) -> None:
    config = write_config(
        tmp_path,
        """\
        presence:
          inputs:
            - id: door
              type: gpio
              hold_ms: 800
        """,
    )
    base = [str(recording_file), "--config", str(config), "--segment", "2"]

    _, tight, _ = run(*base, "--tolerance", "0.1")
    _, loose, _ = run(*base, "--tolerance", "0.5")

    # The door's 0.5 s hold became 0.8 s, so each change comes 0.3 s later than it did.
    assert "0 the same within 0.1 s" in tight
    assert "2 the same within 0.5 s" in loose
    assert "(+0.3 s)" in loose


def test_a_recording_that_crosses_midnight_shows_the_dates(tmp_path: Path) -> None:
    rig = Rig([FusionInput("door", 0.0, "gpio")], FusionSettings(), start=0.0)
    rig.hear("door", 1000.0, True)
    rig.hear("door", 2000.0, False)
    rig.stop(10_000.0)
    path = tmp_path / "night.jsonl"
    path.write_text(rig.stream.getvalue())

    code, out, _ = run(str(path))

    assert code == 0
    assert "22:13:20 to Wed 15 Nov 2023 01:00:00 (2 h 46 min)" in out
    assert "  14 Nov 22:30:00" in out


@pytest.mark.parametrize(
    ("argv", "message"),
    [
        (["--rename", "a"], "--rename 'a' must be OLD=NEW"),
        (["--rename", "=b"], "must be OLD=NEW"),
        (["--config", "{config}", "--rename", "door=x", "--rename", "door=y"], "--rename door is given twice"),
        (["--config", "{config}", "--rename", "door=x", "--rename", "radar=x"], "to the same name"),
        (["--rename", "door=x"], "--rename needs --config"),
        (["--config", "{config}", "--rename", "nothing=x"], "has no input called nothing"),
        (["--tolerance", "-1"], "--tolerance must be 0 or more"),
        (["--segment", "0"], "--segment 0: {file} has 2 segments (1 to 2)"),
        (["--segment", "3"], "--segment 3"),
        (["--config", "/nonexistent/config.yaml"], "config /nonexistent/config.yaml:"),
    ],
)
def test_bad_options_are_a_message_and_exit_2(
    recording_file: Path, tmp_path: Path, argv: list[str], message: str
) -> None:
    config = write_config(tmp_path, "presence:\n  inputs:\n    - id: door\n      type: gpio\n", "ok.yaml")
    argv = [item.replace("{config}", str(config)).replace("{file}", str(recording_file)) for item in argv]

    code, out, err = run(str(recording_file), *argv)

    assert code == 2
    assert out == ""
    assert err.startswith("wallcal-agent replay: ")
    assert message.replace("{file}", str(recording_file)) in err


def test_a_config_with_a_mistake_in_it_is_exit_2(recording_file: Path, tmp_path: Path) -> None:
    config = write_config(tmp_path, "presence:\n  inputs:\n    - id: door\n      type: gpio\n      colour: red\n")

    code, out, err = run(str(recording_file), "--config", str(config))

    assert (code, out) == (2, "")
    assert "colour" in err


def test_a_missing_file_is_exit_2(tmp_path: Path) -> None:
    code, _, err = run(str(tmp_path / "nothing.jsonl"))

    assert code == 2
    assert "can't read" in err
    assert "nothing.jsonl" in err


def test_a_file_that_is_not_a_recording_is_exit_2(tmp_path: Path) -> None:
    path = tmp_path / "log.jsonl"
    path.write_text('{"type":"evidence","input":"x","at":1}\n{"type":"stop","at":2}\n')

    code, _, err = run(str(path))

    assert code == 2
    assert f"{path}: line 1:" in err


def test_a_file_with_no_recording_in_it_is_exit_2(tmp_path: Path) -> None:
    path = tmp_path / "empty.jsonl"
    path.write_text("\n")

    code, _, err = run(str(path))

    assert code == 2
    assert "has no recording in it" in err


def test_a_file_whose_only_line_was_cut_short_has_no_recording_in_it(tmp_path: Path) -> None:
    path = tmp_path / "cut.jsonl"
    path.write_text(json.dumps({"type": "start"})[:10])

    code, _, err = run(str(path))

    assert code == 2
    assert "has no recording in it" in err


def test_the_agent_command_dispatches_replay_to_it(recording_file: Path, capsys: pytest.CaptureFixture[str]) -> None:
    code = cli.main(["replay", str(recording_file), "--segment", "2"])

    assert code == 0
    assert "segment 2 of 2" in capsys.readouterr().out
