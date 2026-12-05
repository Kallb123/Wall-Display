import io
import json
import logging
import threading
from pathlib import Path
from typing import Any

import pytest

from wallcal_agent.fusion import Evidence, FusionInput, FusionSettings
from wallcal_agent.presence_record import (
    RECORD_VERSION,
    PresenceRecorder,
    RecordedEvidence,
    RecordedForget,
    RecordedState,
    RecordingError,
    evidence_from_json,
    evidence_to_json,
    fusion_input_from_json,
    fusion_input_to_json,
    fusion_settings_from_json,
    fusion_settings_to_json,
    load_recording,
    read_recording,
)

INPUTS = (
    FusionInput("radar", 0.5, "ld2420_uart", ("trigger", "hold"), 1.5, 3.0, 1.2, None),
    FusionInput("hall", 0.25, "mqtt", None, None, 5.0, None, 3600.0),
)
SETTINGS = FusionSettings(mode="confirm", hold=1.5, confirm_window_s=3.0, unconfirmable="wait", veto_after_s=60.0)


def recorder(stream: io.StringIO | None = None) -> tuple[PresenceRecorder, io.StringIO]:
    stream = stream or io.StringIO()
    return PresenceRecorder(stream, source="test 1.0", wall_clock=lambda: 1764950000.12345), stream


def records(stream: io.StringIO) -> list[dict[str, Any]]:
    return [json.loads(line) for line in stream.getvalue().splitlines()]


def lines_of(*items: dict[str, Any]) -> list[str]:
    return [json.dumps(item) for item in items]


def start_record(at: float = 100.0, wall: float = 1000.0, **changes: Any) -> dict[str, Any]:
    record: dict[str, Any] = {
        "type": "start",
        "version": 1,
        "at": at,
        "wall": wall,
        "source": "test 1.0",
        "fusion": fusion_settings_to_json(SETTINGS),
        "inputs": [fusion_input_to_json(item) for item in INPUTS],
    }
    return {**record, **changes}


def evidence_record(at: float, input_id: str = "radar", present: bool | None = True) -> dict[str, Any]:
    return evidence_to_json(input_id, Evidence(present=present, confidence=1.0, healthy=True, at=at))


# --- The pieces, to and from JSON -------------------------------------------------------------------------------------


def test_fusion_settings_round_trip() -> None:
    assert fusion_settings_from_json(fusion_settings_to_json(SETTINGS)) == SETTINGS
    assert fusion_settings_from_json(fusion_settings_to_json(FusionSettings())) == FusionSettings()


def test_fusion_settings_are_written_as_every_field_by_name() -> None:
    assert fusion_settings_to_json(FusionSettings()) == {
        "mode": "any",
        "hold": 0.0,
        "confirm_window_s": 5.0,
        "unconfirmable": "trust_trigger",
        "veto_after_s": None,
        "on_score": 1.0,
        "off_score": 0.4,
    }


@pytest.mark.parametrize("item", [*INPUTS, FusionInput("a", 0)])
def test_fusion_inputs_round_trip(item: FusionInput) -> None:
    assert fusion_input_from_json(fusion_input_to_json(item)) == item


def test_fusion_input_roles_are_a_list_or_null() -> None:
    assert fusion_input_to_json(INPUTS[0])["roles"] == ["trigger", "hold"]
    assert fusion_input_to_json(INPUTS[1])["roles"] is None


def test_fusion_settings_refuse_unknown_and_missing_keys_and_bad_values() -> None:
    good = fusion_settings_to_json(SETTINGS)

    with pytest.raises(ValueError, match="unknown key: colour"):
        fusion_settings_from_json({**good, "colour": "red"})
    with pytest.raises(ValueError, match="missing on_score"):
        fusion_settings_from_json({key: value for key, value in good.items() if key != "on_score"})
    with pytest.raises(ValueError, match="mode must be one of any, confirm, score"):
        fusion_settings_from_json({**good, "mode": "all"})
    with pytest.raises(ValueError, match="hold must be a number"):
        fusion_settings_from_json({**good, "hold": "long"})
    with pytest.raises(ValueError, match="hold must be a number"):
        fusion_settings_from_json({**good, "hold": True})
    with pytest.raises(ValueError, match="veto_after_s must be a number or null"):
        fusion_settings_from_json({**good, "veto_after_s": "soon"})


def test_fusion_inputs_refuse_unknown_and_missing_keys_and_bad_values() -> None:
    good = fusion_input_to_json(INPUTS[0])

    with pytest.raises(ValueError, match="unknown key: colour"):
        fusion_input_from_json({**good, "colour": "red"})
    with pytest.raises(ValueError, match="missing stale_after"):
        fusion_input_from_json({key: value for key, value in good.items() if key != "stale_after"})
    with pytest.raises(ValueError, match="type must be one of"):
        fusion_input_from_json({**good, "type": "sonar"})
    with pytest.raises(ValueError, match="a role must be one of"):
        fusion_input_from_json({**good, "roles": ["boss"]})
    with pytest.raises(ValueError, match="roles must be a list or null"):
        fusion_input_from_json({**good, "roles": "trigger"})
    with pytest.raises(ValueError, match="id must be text"):
        fusion_input_from_json({**good, "id": 3})


@pytest.mark.parametrize(
    "evidence",
    [
        Evidence(present=True, confidence=1.0, healthy=True, at=12.5),
        Evidence(present=False, confidence=0.5, healthy=True, distance_m=2.1, people=2, motion=0.0125, at=1.0),
        Evidence(present=None, confidence=0.0, healthy=False, at=3.25),
        Evidence(present=None, confidence=1.0, healthy=True, blind=True, off=True, at=4.0),
        Evidence(present=True, confidence=0.75, healthy=True, motion=0.5, motion_only=True, at=5.0),
    ],
)
def test_every_kind_of_evidence_round_trips(evidence: Evidence) -> None:
    record = evidence_to_json("radar", evidence)

    assert record["type"] == "evidence" and record["input"] == "radar"
    assert evidence_from_json(record) == evidence


def test_optional_evidence_fields_are_left_out_when_they_have_nothing_to_say() -> None:
    record = evidence_to_json("pin", Evidence(present=True, confidence=1.0, healthy=True, at=2.0))

    assert record == {
        "type": "evidence",
        "input": "pin",
        "at": 2.0,
        "present": True,
        "confidence": 1.0,
        "healthy": True,
    }
    assert next(iter(record)) == "type"


def test_flags_are_written_only_when_true_and_detail_when_not_none() -> None:
    record = evidence_to_json(
        "cam", Evidence(present=None, confidence=1.0, healthy=True, distance_m=0.0, people=0, motion=0.0, off=True)
    )

    assert record["distance_m"] == 0.0 and record["people"] == 0 and record["motion"] == 0.0
    assert record["off"] is True
    assert "blind" not in record and "motion_only" not in record


def test_numbers_are_rounded_to_keep_the_file_small() -> None:
    record = evidence_to_json(
        "radar",
        Evidence(
            present=True, confidence=0.123456, healthy=True, distance_m=2.123456, motion=0.123456, at=12345.678912
        ),
    )

    assert (record["at"], record["confidence"], record["distance_m"], record["motion"]) == (
        12345.679,
        0.123,
        2.123,
        0.1235,
    )


def test_evidence_refuses_unknown_and_missing_keys_and_bad_values() -> None:
    good = evidence_record(1.0)

    with pytest.raises(ValueError, match="unknown key: colour"):
        evidence_from_json({**good, "colour": "red"})
    with pytest.raises(ValueError, match="missing healthy"):
        evidence_from_json({key: value for key, value in good.items() if key != "healthy"})
    with pytest.raises(ValueError, match="missing present"):
        evidence_from_json({key: value for key, value in good.items() if key != "present"})
    with pytest.raises(ValueError, match="present must be true or false or null"):
        evidence_from_json({**good, "present": "yes"})
    with pytest.raises(ValueError, match="people must be a whole number"):
        evidence_from_json({**good, "people": 1.5})
    with pytest.raises(ValueError, match="blind must be true or false"):
        evidence_from_json({**good, "blind": "yes"})
    with pytest.raises(ValueError, match="at must be a number"):
        evidence_from_json({**good, "at": None})


def test_a_null_confidence_is_read_as_zero() -> None:
    assert evidence_from_json({**evidence_record(1.0), "confidence": None}).confidence == 0.0


# --- The writer ------------------------------------------------------------------------------------------


def test_every_record_type_is_one_compact_line_with_the_type_first() -> None:
    rec, stream = recorder()

    rec.start(INPUTS, SETTINGS, 100.0)
    rec.evidence("radar", Evidence(present=True, confidence=1.0, healthy=True, distance_m=2.1, at=100.5))
    rec.forget("hall", 101.0)
    rec.state(True, "radar at 2.1 m", 101.5)
    rec.stop(102.0)

    text = stream.getvalue()
    assert text.endswith("\n") and ": " not in text and ", " not in text
    parsed = records(stream)
    assert [item["type"] for item in parsed] == ["start", "evidence", "forget", "state", "stop"]
    assert all(next(iter(item)) == "type" for item in parsed)
    assert parsed[0]["version"] == RECORD_VERSION == 1
    assert parsed[0]["at"] == 100.0 and parsed[0]["wall"] == 1764950000.123
    assert parsed[0]["source"] == "test 1.0"
    assert parsed[0]["fusion"] == fusion_settings_to_json(SETTINGS)
    assert parsed[0]["inputs"] == [fusion_input_to_json(item) for item in INPUTS]
    assert parsed[3] == {"type": "state", "at": 101.5, "present": True, "reason": "radar at 2.1 m"}


def test_a_nan_or_infinite_number_is_written_as_null() -> None:
    rec, stream = recorder()

    rec.evidence(
        "radar",
        Evidence(
            present=True, confidence=float("nan"), healthy=True, distance_m=float("inf"), motion=float("nan"), at=1.0
        ),
    )

    assert not rec.failed
    record = records(stream)[0]
    assert record["confidence"] is None and record["distance_m"] is None and record["motion"] is None
    assert evidence_from_json(record).confidence == 0.0


def test_stop_flushes_and_does_not_close() -> None:
    class Flushed(io.StringIO):
        flushes = 0

        def flush(self) -> None:
            self.flushes += 1

    stream = Flushed()
    rec, _ = recorder(stream)

    rec.stop(1.0)

    assert stream.flushes == 1 and not stream.closed


def test_close_closes_only_a_stream_it_owns_and_is_safe_twice() -> None:
    borrowed = io.StringIO()
    rec, _ = recorder(borrowed)
    rec.close()
    rec.close()
    assert not borrowed.closed

    owned = io.StringIO()
    rec = PresenceRecorder(owned, source="test", owns_stream=True)
    rec.close()
    rec.close()
    assert owned.closed and not rec.failed


def test_nothing_is_written_after_close_and_nothing_fails() -> None:
    rec = PresenceRecorder(io.StringIO(), source="test", owns_stream=True)
    rec.close()

    rec.state(True, "late", 1.0)

    assert not rec.failed


def test_a_write_failure_warns_once_and_stops_without_raising(caplog: pytest.LogCaptureFixture) -> None:
    class Full(io.StringIO):
        def write(self, text: str) -> int:
            raise OSError(28, "No space left on device")

    rec, _ = recorder(Full())

    with caplog.at_level(logging.WARNING, logger="wallcal_agent.presence_record"):
        rec.start(INPUTS, SETTINGS, 1.0)
        rec.evidence("radar", Evidence(present=True, confidence=1.0, healthy=True, at=2.0))
        rec.forget("hall", 3.0)
        rec.state(True, "x", 4.0)
        rec.stop(5.0)
        rec.close()

    assert rec.failed
    warnings = [item for item in caplog.records if item.levelno == logging.WARNING]
    assert len(warnings) == 1
    assert (
        warnings[0].getMessage().startswith("Presence recording stopped: ")
        and "No space left" in warnings[0].getMessage()
    )


def test_a_closed_stream_is_a_write_failure_too() -> None:
    stream = io.StringIO()
    rec, _ = recorder(stream)
    stream.close()

    rec.state(True, "x", 1.0)
    rec.state(False, "y", 2.0)

    assert rec.failed


def test_a_flush_failure_stops_recording_too() -> None:
    class BadFlush(io.StringIO):
        def flush(self) -> None:
            raise OSError("gone")

    rec, _ = recorder(BadFlush())

    rec.stop(1.0)

    assert rec.failed


def test_concurrent_calls_write_whole_lines() -> None:
    rec, stream = recorder()
    rec.start(INPUTS, SETTINGS, 0.0)

    def work(name: str) -> None:
        for number in range(200):
            rec.evidence(name, Evidence(present=bool(number % 2), confidence=1.0, healthy=True, at=float(number)))

    threads = [threading.Thread(target=work, args=(f"in{number}",)) for number in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    rec.stop(1000.0)

    recording = read_recording(stream.getvalue().splitlines())
    assert recording.skipped == 0
    assert len(recording.segments[0].events) == 1600
    assert recording.segments[0].stopped


def test_open_appends_so_a_second_run_adds_a_segment(tmp_path: Path) -> None:
    path = tmp_path / "presence.jsonl"
    for at in (10.0, 5.0):  # the clock may go back between runs
        rec = PresenceRecorder.open(path, source="test 1.0")
        rec.start(INPUTS, SETTINGS, at)
        rec.evidence("radar", Evidence(present=True, confidence=1.0, healthy=True, at=at + 1))
        rec.stop(at + 2)
        rec.close()

    recording = load_recording(path)

    assert [segment.start_at for segment in recording.segments] == [10.0, 5.0]
    assert [segment.stopped for segment in recording.segments] == [True, True]
    assert len(path.read_text(encoding="utf-8").splitlines()) == 6


def test_open_raises_oserror_for_a_path_that_cannot_be_opened(tmp_path: Path) -> None:
    with pytest.raises(OSError):
        PresenceRecorder.open(tmp_path / "missing" / "presence.jsonl", source="test")


# --- The reader ------------------------------------------------------------------------------------------


def test_a_recording_reads_back_as_it_was_written() -> None:
    rec, stream = recorder()
    seen = Evidence(present=True, confidence=1.0, healthy=True, distance_m=2.1, people=1, at=100.5)
    rec.start(INPUTS, SETTINGS, 100.0)
    rec.evidence("radar", seen)
    rec.state(True, "radar at 2.1 m: 1 person", 101.0)
    rec.forget("hall", 102.0)
    rec.stop(103.0)

    recording = read_recording(stream.getvalue().splitlines())

    assert recording.skipped == 0 and len(recording.segments) == 1
    segment = recording.segments[0]
    assert segment.source == "test 1.0"
    assert segment.wall == 1764950000.123 and segment.start_at == 100.0 and segment.end_at == 103.0
    assert segment.stopped
    assert segment.inputs == INPUTS and segment.settings == SETTINGS
    assert segment.events == (RecordedEvidence("radar", seen), RecordedForget("hall", 102.0))
    assert segment.states == (RecordedState(101.0, True, "radar at 2.1 m: 1 person"),)


def test_wall_time_counts_from_the_start_record() -> None:
    segment = read_recording(lines_of(start_record(at=100.0, wall=1000.0))).segments[0]

    assert segment.wall_time(100.0) == 1000.0
    assert segment.wall_time(160.5) == 1060.5


def test_append_mode_gives_several_segments_each_with_its_own_settings() -> None:
    other = fusion_settings_to_json(FusionSettings())
    lines = lines_of(
        start_record(at=100.0),
        evidence_record(101.0),
        {"type": "stop", "at": 110.0},
        start_record(at=5.0, wall=2000.0, fusion=other, inputs=[]),
        evidence_record(6.0),
    )

    recording = read_recording(lines)

    first, second = recording.segments
    assert (first.start_at, first.end_at, first.stopped, len(first.events)) == (100.0, 110.0, True, 1)
    assert (second.start_at, second.wall, second.settings, second.inputs) == (5.0, 2000.0, FusionSettings(), ())
    assert len(second.events) == 1


def test_a_segment_without_a_stop_ends_at_its_last_record() -> None:
    lines = lines_of(start_record(at=100.0), evidence_record(101.0), {"type": "forget", "input": "hall", "at": 104.0})

    segment = read_recording(lines).segments[0]

    assert not segment.stopped and segment.end_at == 104.0


def test_a_segment_with_no_records_ends_where_it_started() -> None:
    segment = read_recording(lines_of(start_record(at=100.0))).segments[0]

    assert not segment.stopped and segment.end_at == 100.0 and segment.events == () and segment.states == ()


def test_a_start_after_a_segment_that_never_stopped_begins_the_next_segment() -> None:
    recording = read_recording(lines_of(start_record(at=1.0), evidence_record(2.0), start_record(at=1.0)))

    assert [segment.stopped for segment in recording.segments] == [False, False]
    assert recording.segments[0].end_at == 2.0


def test_an_empty_file_is_an_empty_recording() -> None:
    assert read_recording([]) == read_recording(["", "  \n"])
    assert read_recording([]).segments == () and read_recording([]).skipped == 0


def test_blank_lines_are_ignored_and_do_not_move_the_line_numbers() -> None:
    lines = [json.dumps(start_record()), "", "   ", "{not json", json.dumps(evidence_record(101.0))]

    with pytest.raises(RecordingError, match=r"^line 4: "):
        read_recording(lines)


def test_a_truncated_last_line_is_skipped_and_counted() -> None:
    lines = [json.dumps(start_record()), json.dumps(evidence_record(101.0)), '{"type":"evidence","input":"rad', ""]

    recording = read_recording(lines)

    assert recording.skipped == 1
    assert len(recording.segments[0].events) == 1


def test_a_bad_line_in_the_middle_is_an_error_naming_its_line() -> None:
    lines = [json.dumps(start_record()), '{"type":"evid', json.dumps(evidence_record(101.0))]

    with pytest.raises(RecordingError, match=r"^line 2: not JSON"):
        read_recording(lines)


def test_a_last_line_that_is_json_but_wrong_is_an_error_not_a_truncation() -> None:
    with pytest.raises(RecordingError, match=r"^line 2: "):
        read_recording([json.dumps(start_record()), '{"type":"evidence"}'])
    with pytest.raises(RecordingError, match=r"^line 1: not a JSON object"):
        read_recording(["[1, 2]"])


def test_a_record_before_the_first_start_is_an_error() -> None:
    with pytest.raises(RecordingError, match=r"^line 1: a evidence record comes before any start record"):
        read_recording(lines_of(evidence_record(1.0), start_record()))


def test_an_unknown_record_type_is_an_error() -> None:
    with pytest.raises(RecordingError, match=r"^line 2: unknown record type 'photo'"):
        read_recording(lines_of(start_record(), {"type": "photo", "at": 1.0}))
    with pytest.raises(RecordingError, match=r"^line 2: record has no type"):
        read_recording(lines_of(start_record(), {"at": 1.0}))


def test_a_newer_version_is_an_error_that_says_so() -> None:
    with pytest.raises(RecordingError, match=r"^line 1: .*version 2, made by a newer version"):
        read_recording(lines_of(start_record(version=2)))


def test_records_after_a_stop_and_before_the_next_start_are_an_error() -> None:
    lines = lines_of(start_record(), {"type": "stop", "at": 101.0}, evidence_record(102.0))

    with pytest.raises(RecordingError, match=r"^line 3: a evidence record comes after a stop record"):
        read_recording(lines)
    with pytest.raises(RecordingError, match=r"^line 3: a stop record comes after a stop record"):
        read_recording(lines_of(start_record(), {"type": "stop", "at": 101.0}, {"type": "stop", "at": 102.0}))


def test_a_start_after_a_stop_is_fine() -> None:
    recording = read_recording(lines_of(start_record(), {"type": "stop", "at": 101.0}, start_record(at=5.0)))

    assert len(recording.segments) == 2


@pytest.mark.parametrize(
    ("record", "message"),
    [
        ({"type": "forget", "input": "hall"}, "forget is missing at"),
        ({"type": "forget", "input": "hall", "at": 1.0, "extra": 1}, "forget has unknown key: extra"),
        ({"type": "state", "at": 1.0, "present": True}, "state is missing reason"),
        ({"type": "state", "at": 1.0, "present": None, "reason": "x"}, "state: present must be true or false"),
        ({"type": "stop"}, "stop is missing at"),
        ({"type": "stop", "at": "now"}, "stop: at must be a number"),
        ({"type": "evidence", "input": "radar", "at": 1.0, "present": True, "confidence": 1.0}, "missing healthy"),
    ],
)
def test_a_bad_record_is_an_error_naming_its_line(record: dict[str, Any], message: str) -> None:
    with pytest.raises(RecordingError, match=rf"^line 2: .*{message}"):
        read_recording(lines_of(start_record(), record))


@pytest.mark.parametrize(
    ("changes", "message"),
    [
        ({"colour": "red"}, "start has unknown key: colour"),
        ({"source": 3}, "source must be text"),
        ({"version": "1"}, "version must be a whole number"),
        ({"wall": None}, "wall must be a number"),
        ({"fusion": {"mode": "any"}}, "fusion is missing"),
        ({"fusion": []}, "fusion must be an object"),
        ({"inputs": {}}, "inputs must be a list of objects"),
        ({"inputs": [{"id": "radar"}]}, "input is missing"),
        ({"inputs": [{**fusion_input_to_json(INPUTS[0]), "colour": 1}]}, "input has unknown key: colour"),
    ],
)
def test_a_bad_start_record_is_an_error(changes: dict[str, Any], message: str) -> None:
    with pytest.raises(RecordingError, match=rf"^line 1: .*{message}"):
        read_recording(lines_of(start_record(**changes)))


def test_a_start_record_with_a_key_missing_is_an_error() -> None:
    record = start_record()
    del record["wall"]

    with pytest.raises(RecordingError, match=r"^line 1: start is missing wall"):
        read_recording(lines_of(record))


def test_evidence_for_an_input_the_segment_does_not_have_is_kept() -> None:
    segment = read_recording(lines_of(start_record(), evidence_record(101.0, "ld2420"))).segments[0]

    assert [event.input_id for event in segment.events if isinstance(event, RecordedEvidence)] == ["ld2420"]


def test_load_recording_reads_a_file_and_passes_oserror_through(tmp_path: Path) -> None:
    path = tmp_path / "presence.jsonl"
    path.write_text("\n".join(lines_of(start_record(), evidence_record(101.0))) + "\n", encoding="utf-8")

    assert len(load_recording(path).segments[0].events) == 1
    with pytest.raises(FileNotFoundError):
        load_recording(tmp_path / "nothing.jsonl")


def test_load_recording_refuses_a_file_that_is_not_text(tmp_path: Path) -> None:
    path = tmp_path / "presence.jsonl"
    path.write_bytes(b"\xff\xfe\x00\x80")

    with pytest.raises(RecordingError, match="not a text file"):
        load_recording(path)
