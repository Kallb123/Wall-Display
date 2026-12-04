"""The MQTT presence input: reading payloads, and what it hands the fusion. No broker, no clock, no threads."""

import logging

import pytest

from wallcal_agent.fusion import Evidence
from wallcal_agent.mqtt_input import MAX_PAYLOAD_BYTES, MqttPresenceInput, read_presence, values_match

ON = (True, "ON")
OFF = (False, "OFF")


def read(payload: bytes | str, json_path: tuple[str, ...] | None = None, on=ON, off=OFF) -> bool | str:
    return read_presence(payload.encode() if isinstance(payload, str) else payload, json_path, on, off)


# values_match


@pytest.mark.parametrize(
    ("a", "b", "expected"),
    [
        (True, True, True),
        (True, False, False),
        (True, 1, False),
        (1, True, False),
        (0, False, False),
        (1, 1.0, True),
        (1, 2, False),
        ("ON", "ON", True),
        ("ON", "on", False),
        ("1", 1, False),
        ("true", True, False),
    ],
)
def test_values_match_minds_the_kind(a, b, expected) -> None:
    assert values_match(a, b) is expected


# read_presence: a plain payload


@pytest.mark.parametrize(
    ("payload", "expected"),
    [
        ("ON", True),
        ("OFF", False),
        ("true", True),
        ("false", False),
        ('"ON"', True),
        ('"OFF"', False),
        ("  ON\n", True),
        ("\tfalse \r\n", False),
    ],
)
def test_a_plain_payload_is_one_value(payload: str, expected: bool) -> None:
    assert read(payload) is expected


def test_the_default_words_are_case_sensitive() -> None:
    assert read("on") == "expected true or ON for someone, false or OFF for nobody, got 'on'"
    assert read("True").startswith("expected ")


def test_numbers_and_bools_are_not_the_same_thing() -> None:
    # A bare 1 is the number one, which `true` does not match.
    assert read("1").endswith("got 1")
    assert read("1", on=(1,), off=(0,)) is True
    assert read("1.0", on=(1,), off=(0,)) is True
    assert read("0", on=(1,), off=(0,)) is False
    # And the other way round: `true` is not the number one.
    assert read("true", on=(1,), off=(0,)) == "expected 1 for someone, 0 for nobody, got true"


def test_custom_words_replace_the_defaults() -> None:
    assert read("motion", on=("motion",), off=("clear",)) is True
    assert read("clear", on=("motion",), off=("clear",)) is False
    assert read("ON", on=("motion",), off=("clear",)).startswith("expected motion for someone, clear for nobody")


def test_a_json_object_without_a_path_is_text_and_the_problem_says_what_to_do() -> None:
    assert read('{"occupancy": true}') == (
        "expected true or ON for someone, false or OFF for nobody, got '{\"occupancy\": true}' "
        "(set json_path to read one field)"
    )


def test_null_and_a_list_without_a_path_are_text_and_fail_to_match() -> None:
    assert read("null").endswith("got 'null'")
    assert read("[true]").endswith("got '[true]'")


def test_a_problem_quotes_at_most_32_characters() -> None:
    result = read("x" * 100)
    assert isinstance(result, str)
    assert f"got '{'x' * 32}...'" in result
    assert "x" * 33 not in result


# read_presence: one JSON field


def test_json_path_reads_one_field() -> None:
    assert read('{"occupancy": true, "battery": 90}', ("occupancy",)) is True
    assert read('{"occupancy": false}', ("occupancy",)) is False
    assert read('{"state": "ON"}', ("state",)) is True


def test_json_path_follows_nested_objects() -> None:
    payload = '{"a": {"b": {"c": "OFF"}}}'
    assert read(payload, ("a", "b", "c")) is False


def test_json_path_problems() -> None:
    assert read("ON", ("occupancy",)) == "not JSON"
    assert read("[1]", ("occupancy",)) == "not a JSON object"
    assert read('"ON"', ("occupancy",)) == "not a JSON object"
    assert read('{"battery": 90}', ("occupancy",)) == "no field occupancy"
    assert read('{"a": {"b": 1}}', ("a", "c")) == "no field a.c"
    assert read('{"a": 5}', ("a", "b")) == "a is not an object"
    assert read('{"a": null}', ("a",)) == "field a is not a single value"
    assert read('{"a": [true]}', ("a",)) == "field a is not a single value"
    assert read('{"a": {"b": true}}', ("a",)) == "field a is not a single value"
    assert read('{"a": NaN}', ("a",)) == "field a is not a single value"


def test_json_path_value_that_matches_neither_list() -> None:
    assert read('{"occupancy": "maybe"}', ("occupancy",)) == (
        "expected true or ON for someone, false or OFF for nobody, got 'maybe'"
    )
    assert read('{"occupancy": 2}', ("occupancy",)).endswith("got 2")


# read_presence: bad bytes


def test_a_payload_that_is_not_utf8_is_a_problem() -> None:
    assert read(b"\xff\xfeON") == "not UTF-8"


def test_a_payload_over_the_limit_is_a_problem_and_one_at_the_limit_is_read() -> None:
    assert read(b"ON" + b" " * (MAX_PAYLOAD_BYTES - 2)) is True
    assert read(b"ON" + b" " * (MAX_PAYLOAD_BYTES - 1)) == f"longer than {MAX_PAYLOAD_BYTES} bytes"


def test_deeply_nested_json_does_not_crash() -> None:
    nested = b"[" * 10000 + b"]" * 10000
    assert isinstance(read(nested, ("a",)), str)
    assert isinstance(read(nested), str)


# The input


class Harness:
    def __init__(self, json_path: tuple[str, ...] | None = None) -> None:
        self.now = 0.0
        self.got: list[Evidence] = []
        self.input = MqttPresenceInput("hall_pir", "zigbee2mqtt/hall_motion", json_path, ON, OFF, lambda: self.now)
        self.input.start(self.got.append)


def test_the_input_knows_its_topic() -> None:
    assert Harness().input.topic == "zigbee2mqtt/hall_motion"


def test_a_good_message_becomes_healthy_evidence_stamped_with_the_clock() -> None:
    h = Harness()
    h.now = 12.5
    h.input.handle(b"ON")
    h.now = 20.0
    h.input.handle(b"OFF")

    assert h.got == [
        Evidence(present=True, confidence=1.0, healthy=True, at=12.5),
        Evidence(present=False, confidence=1.0, healthy=True, at=20.0),
    ]


def test_a_json_field_is_read_with_the_path() -> None:
    h = Harness(("occupancy",))
    h.input.handle(b'{"occupancy": true, "battery": 80}')
    assert [e.present for e in h.got] == [True]


def test_an_empty_message_is_ignored_quietly(caplog: pytest.LogCaptureFixture) -> None:
    h = Harness()
    with caplog.at_level(logging.DEBUG):
        h.input.handle(b"")
        h.input.handle(b"  \n")

    assert h.got == []
    assert [r.levelno for r in caplog.records] == [logging.DEBUG, logging.DEBUG]


def test_problems_are_warned_once_then_debug_then_warned_again_after_a_good_message(
    caplog: pytest.LogCaptureFixture,
) -> None:
    h = Harness()
    with caplog.at_level(logging.DEBUG):
        h.input.handle(b"maybe")
        h.input.handle(b"perhaps")
        h.input.handle(b"\xff")
        h.input.handle(b"ON")
        h.input.handle(b"maybe")

    assert [e.present for e in h.got] == [True]
    assert [r.levelno for r in caplog.records] == [logging.WARNING, logging.DEBUG, logging.DEBUG, logging.WARNING]
    text = caplog.records[0].getMessage()
    assert "hall_pir" in text and "zigbee2mqtt/hall_motion" in text and "got 'maybe'" in text


def test_a_problem_gives_no_evidence_so_it_is_not_a_sign_of_life() -> None:
    h = Harness(("occupancy",))
    h.input.handle(b'{"battery": 80}')
    h.input.handle(b"not json")
    assert h.got == []


def test_nothing_is_handed_on_after_stop_or_before_start() -> None:
    h = Harness()
    idle = MqttPresenceInput("x", "t", None, ON, OFF, lambda: 0.0)
    idle.handle(b"ON")
    idle.stop()
    idle.stop()

    h.input.stop()
    h.input.stop()
    h.input.handle(b"ON")

    assert h.got == []


def test_it_can_be_started_again_after_a_stop() -> None:
    h = Harness()
    h.input.stop()
    again: list[Evidence] = []
    h.input.start(again.append)
    h.input.handle(b"OFF")
    assert [e.present for e in again] == [False]
