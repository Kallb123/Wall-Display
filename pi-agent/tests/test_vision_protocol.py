"""The vision protocol: lines of JSON between the agent and wallcal-vision. Pure, so it needs no numpy or OpenCV."""

import json
import re
from dataclasses import replace
from typing import Any

import pytest

from wallcal_agent.vision.protocol import (
    MAX_ERROR_LENGTH,
    MAX_LINE_BYTES,
    PROTOCOL_VERSION,
    CameraMotion,
    CameraSettings,
    LineReader,
    ProtocolError,
    VisionReport,
    check_polygon,
    check_settings,
    decode_report,
    decode_settings,
    encode_report,
    encode_settings,
)

SQUARE = ((0.7, 0.0), (1.0, 0.0), (1.0, 0.45), (0.7, 0.45))


def full_settings() -> CameraSettings:
    return CameraSettings(
        device="/dev/v4l/by-id/usb-Cam-video-index0",
        dark_luma=30.0,
        dark_lux=5.0,
        motion=CameraMotion(
            fps=8.0, idle_fps=1.0, learn_rate=0.1, min_area=0.01, min_frames=3, light_jump=0.3, mask=(SQUARE, SQUARE)
        ),
    )


def settings_message(**changes: Any) -> dict[str, Any]:
    message = json.loads(encode_settings(full_settings()))
    message.update(changes)
    return message


def line(message: dict[str, Any]) -> bytes:
    return json.dumps(message).encode("utf-8")


# --- Settings ---


def test_settings_round_trip():
    for settings in (CameraSettings(), full_settings()):
        data = encode_settings(settings)
        assert data.endswith(b"\n")
        assert decode_settings(data.strip()) == settings


def test_settings_are_one_line_with_the_version():
    data = encode_settings(full_settings())
    assert data.count(b"\n") == 1
    message = json.loads(data)
    assert message["type"] == "settings"
    assert message["version"] == PROTOCOL_VERSION


@pytest.mark.parametrize(
    ("settings", "message"),
    [
        (CameraSettings(device="video0"), "device must be a path under /dev/"),
        (CameraSettings(device="/dev/" + "x" * 300), "device must be a path under /dev/"),
        (CameraSettings(device="/dev/video0\n"), "device must be a path under /dev/"),
        (CameraSettings(dark_luma=256.0), "dark_luma must be 0 to 255"),
        (CameraSettings(dark_luma=float("nan")), "dark_luma must be 0 to 255"),
        (CameraSettings(dark_lux=-1.0), "dark_lux must be 0 to 100000"),
        (CameraSettings(motion=CameraMotion(fps=0.0)), "motion.fps must be 0.2 to 30"),
        (CameraSettings(motion=CameraMotion(fps=31.0)), "motion.fps must be 0.2 to 30"),
        (CameraSettings(motion=CameraMotion(idle_fps=0.1)), "motion.idle_fps must be 0.2 to 30"),
        (CameraSettings(motion=CameraMotion(fps=2.0, idle_fps=3.0)), "idle_fps must not be more than motion.fps"),
        (CameraSettings(motion=CameraMotion(learn_rate=0.0)), "motion.learn_rate must be 0.001 to 1"),
        (CameraSettings(motion=CameraMotion(min_area=1.5)), "motion.min_area must be 0 to 1"),
        (CameraSettings(motion=CameraMotion(min_frames=0)), "motion.min_frames must be 1 to 100"),
        (CameraSettings(motion=CameraMotion(light_jump=0.0)), "motion.light_jump must be 0.01 to 10"),
        (CameraSettings(motion=CameraMotion(mask=(SQUARE,) * 17)), "at most 16 polygons"),
        (CameraSettings(motion=CameraMotion(mask=(SQUARE[:2],))), "motion.mask[0] must have 3 to 64 points"),
        (CameraSettings(motion=CameraMotion(mask=(SQUARE, ((0, 0), (1, 0), (1.5, 1))))), "motion.mask[1][2] x must be"),
    ],
)
def test_check_settings_names_what_is_wrong(settings: CameraSettings, message: str):
    with pytest.raises(ProtocolError, match=re.escape(message)):
        check_settings(settings)
    with pytest.raises(ProtocolError, match=re.escape(message)):
        encode_settings(settings)


def test_check_polygon_accepts_a_triangle_and_a_full_frame():
    check_polygon(((0.0, 0.0), (1.0, 0.0), (0.0, 1.0)), "p")
    check_polygon(((0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)), "p")
    with pytest.raises(ProtocolError, match="p must have 3 to 64 points"):
        check_polygon(((0.0, 0.0),) * 65, "p")


def test_decode_settings_refuses_what_is_not_settings():
    with pytest.raises(ProtocolError, match="not a line of JSON"):
        decode_settings(b"{nope")
    with pytest.raises(ProtocolError, match="not a line of JSON"):
        decode_settings(b"\xff\xfe")
    with pytest.raises(ProtocolError, match="not a JSON object"):
        decode_settings(b"[1, 2]")
    with pytest.raises(ProtocolError, match="not a settings message"):
        decode_settings(line({"type": "report"}))
    with pytest.raises(ProtocolError, match="protocol version 2, expected 1"):
        decode_settings(line(settings_message(version=2)))


def test_decode_settings_is_strict_about_unknown_keys():
    with pytest.raises(ProtocolError, match="settings has unknown keys: extra"):
        decode_settings(line(settings_message(extra=1)))
    message = settings_message()
    message["motion"]["zoom"] = 2
    with pytest.raises(ProtocolError, match="motion has unknown keys: zoom"):
        decode_settings(line(message))


def test_decode_settings_checks_types_and_values():
    with pytest.raises(ProtocolError, match="device must be text"):
        decode_settings(line(settings_message(device=3)))
    with pytest.raises(ProtocolError, match="dark_luma must be a number"):
        decode_settings(line(settings_message(dark_luma="25")))
    with pytest.raises(ProtocolError, match="dark_luma must be a number"):
        decode_settings(line(settings_message(dark_luma=True)))
    with pytest.raises(ProtocolError, match="motion must be an object"):
        decode_settings(line(settings_message(motion=[])))
    with pytest.raises(ProtocolError, match="dark_luma must be 0 to 255"):
        decode_settings(line(settings_message(dark_luma=300)))
    message = settings_message()
    message["motion"]["min_frames"] = 2.5
    with pytest.raises(ProtocolError, match="min_frames must be a whole number"):
        decode_settings(line(message))
    message = settings_message()
    message["motion"]["mask"] = "everything"
    with pytest.raises(ProtocolError, match=r"motion\.mask must be a list of polygons"):
        decode_settings(line(message))
    message = settings_message()
    message["motion"]["mask"] = [[[0, 0], [1, 0], [1]]]
    with pytest.raises(ProtocolError, match=r"motion.mask\[0\]\[2\] must be an \[x, y\] pair"):
        decode_settings(line(message))
    message = settings_message()
    message["motion"]["mask"] = [[[0, 0], [1, 0], ["a", 1]]]
    with pytest.raises(ProtocolError, match=r"[xy] must be a number"):
        decode_settings(line(message))


def test_decode_settings_refuses_too_many_polygons_before_reading_them():
    message = settings_message()
    message["motion"]["mask"] = [[]] * 17
    with pytest.raises(ProtocolError, match="at most 16 polygons"):
        decode_settings(line(message))


def test_overlong_lines_are_refused():
    with pytest.raises(ProtocolError, match="line is longer than"):
        decode_settings(b" " * (MAX_LINE_BYTES + 1))
    with pytest.raises(ProtocolError, match="line is longer than"):
        decode_report(b" " * (MAX_LINE_BYTES + 1))


# --- Reports ---


def test_report_round_trip():
    for report in (
        VisionReport(healthy=True),
        VisionReport(healthy=True, blind=False, motion=0.0812, moving=True, luma=87.2),
        VisionReport(healthy=True, blind=True, luma=3.5),
        VisionReport(healthy=False, error="no camera"),
    ):
        data = encode_report(report)
        assert data.endswith(b"\n")
        assert decode_report(data.strip()) == report


def test_report_numbers_are_rounded_and_carry_nothing_else():
    message = json.loads(encode_report(VisionReport(healthy=True, motion=0.123456, luma=87.26)))
    assert message == {
        "type": "report",
        "healthy": True,
        "blind": False,
        "motion": 0.1235,
        "moving": False,
        "luma": 87.3,
        "error": None,
    }


def test_report_errors_are_cut_to_length_on_both_ends():
    long = "x" * 500
    encoded = encode_report(VisionReport(healthy=False, error=long))
    error = json.loads(encoded)["error"]
    assert len(error) == MAX_ERROR_LENGTH
    assert error.endswith("...")
    message = json.loads(encoded)
    message["error"] = long
    assert decode_report(line(message)).error == error


def test_encoding_refuses_values_out_of_range():
    with pytest.raises(ProtocolError, match="motion must be 0 to 1"):
        encode_report(VisionReport(healthy=True, motion=1.5))
    with pytest.raises(ProtocolError, match="luma must be 0 to 255"):
        encode_report(VisionReport(healthy=True, luma=300.0))
    with pytest.raises(ProtocolError, match="motion must be 0 to 1"):
        encode_report(VisionReport(healthy=True, motion=float("nan")))


def test_decode_report_ignores_keys_it_does_not_know():
    message = json.loads(encode_report(VisionReport(healthy=True, moving=True)))
    message["people"] = 2
    message["person_conf"] = 0.8
    assert decode_report(line(message)) == VisionReport(healthy=True, moving=True)


def test_decode_report_refuses_bad_ones():
    good = json.loads(encode_report(VisionReport(healthy=True)))
    with pytest.raises(ProtocolError, match="not a report"):
        decode_report(line({**good, "type": "settings"}))
    with pytest.raises(ProtocolError, match="healthy must be true or false"):
        decode_report(line({**good, "healthy": 1}))
    with pytest.raises(ProtocolError, match="motion must be a number"):
        decode_report(line({**good, "motion": "lots"}))
    with pytest.raises(ProtocolError, match="motion must be 0 to 1"):
        decode_report(line({**good, "motion": 2}))
    with pytest.raises(ProtocolError, match="luma must be a number"):
        decode_report(line({**good, "luma": "bright"}))
    with pytest.raises(ProtocolError, match="luma must be 0 to 255"):
        decode_report(line({**good, "luma": -1}))
    with pytest.raises(ProtocolError, match="error must be text or null"):
        decode_report(line({**good, "error": 5}))
    missing = dict(good)
    del missing["moving"]
    with pytest.raises(ProtocolError, match="moving must be true or false"):
        decode_report(line(missing))


# --- LineReader ---


def test_line_reader_joins_partial_lines():
    reader = LineReader()
    assert reader.feed(b'{"a"') == []
    assert reader.feed(b":1}\n{") == [b'{"a":1}']
    assert reader.feed(b'"b":2}\r\n') == [b'{"b":2}']


def test_line_reader_returns_several_lines_and_drops_empty_ones():
    assert LineReader().feed(b"one\n\n  \ntwo\nthree") == [b"one", b"two"]


def test_line_reader_limits_a_line_with_or_without_a_newline():
    reader = LineReader(max_line=10)
    assert reader.feed(b"0123456789") == []
    with pytest.raises(ProtocolError, match="line is longer than 10 bytes"):
        reader.feed(b"x")
    with pytest.raises(ProtocolError, match="line is longer than 10 bytes"):
        LineReader(max_line=10).feed(b"01234567890123\n")


def test_line_reader_keeps_a_line_at_the_limit():
    assert LineReader(max_line=10).feed(b"0123456789\n") == [b"0123456789"]


def test_settings_survive_the_line_reader_at_full_size():
    settings = replace(full_settings(), motion=replace(full_settings().motion, mask=((SQUARE * 16),) * 16))
    data = encode_settings(settings)
    assert len(data) < MAX_LINE_BYTES
    (received,) = LineReader().feed(data)
    assert decode_settings(received) == settings
