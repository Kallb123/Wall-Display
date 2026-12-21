"""The vision protocol: lines of JSON between the agent and wallcal-vision. Pure, so it needs no numpy or OpenCV."""

import json
import re
from dataclasses import replace
from typing import Any

import pytest

from wallcal_agent.vision.protocol import (
    DEFAULT_MODEL_PATH,
    MAX_ERROR_LENGTH,
    MAX_LINE_BYTES,
    MAX_PEOPLE,
    MAX_SERVICE_LINE_BYTES,
    PROTOCOL_VERSION,
    CameraMotion,
    CameraPerson,
    CameraSettings,
    Enabled,
    FusedPresence,
    LineReader,
    ProtocolError,
    Snapshot,
    SnapshotRequest,
    VisionReport,
    check_person,
    check_polygon,
    check_settings,
    decode_enabled,
    decode_from_agent,
    decode_from_service,
    decode_presence,
    decode_report,
    decode_settings,
    default_model_path,
    encode_enabled,
    encode_presence,
    encode_report,
    encode_settings,
    encode_snapshot,
    encode_snapshot_request,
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
        person=CameraPerson(
            enabled=False,
            model="/home/pi/models/yolox_nano.onnx",
            model_format="yolox",
            size=256,
            runtime="opencv",
            min_confidence=0.6,
            active_interval_s=1.5,
            still_interval_s=20.0,
            max_per_minute=12,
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
    with pytest.raises(ProtocolError, match=f"protocol version 1, expected {PROTOCOL_VERSION}"):
        decode_settings(line(settings_message(version=1)))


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


# --- The enabled message ---


def test_the_protocol_version_is_four():
    assert PROTOCOL_VERSION == 4


@pytest.mark.parametrize("enabled", [True, False])
def test_enabled_round_trip(enabled: bool):
    data = encode_enabled(enabled)
    assert data == json.dumps({"type": "enabled", "enabled": enabled}, separators=(",", ":")).encode() + b"\n"
    assert decode_enabled(data.strip()) == Enabled(enabled)


def test_decode_enabled_is_strict():
    with pytest.raises(ProtocolError, match="not an enabled message"):
        decode_enabled(line({"type": "settings"}))
    with pytest.raises(ProtocolError, match="enabled has unknown keys: extra"):
        decode_enabled(line({"type": "enabled", "enabled": True, "extra": 1}))
    for bad in (1, 0, "true", None):
        with pytest.raises(ProtocolError, match="enabled must be true or false"):
            decode_enabled(line({"type": "enabled", "enabled": bad}))
    with pytest.raises(ProtocolError, match="enabled must be true or false"):
        decode_enabled(line({"type": "enabled"}))
    with pytest.raises(ProtocolError, match="not a line of JSON"):
        decode_enabled(b"{nope")


def test_decode_from_agent_tells_the_three_messages_apart():
    settings = full_settings()
    assert decode_from_agent(encode_settings(settings).strip()) == settings
    assert decode_from_agent(encode_enabled(False).strip()) == Enabled(False)
    assert decode_from_agent(encode_enabled(True).strip()) == Enabled(True)
    for present in (True, False, None):
        assert decode_from_agent(encode_presence(present).strip()) == FusedPresence(present)


def test_decode_from_agent_refuses_anything_else():
    with pytest.raises(ProtocolError, match="not a message from the agent"):
        decode_from_agent(line({"type": "report", "healthy": True}))
    with pytest.raises(ProtocolError, match="not a message from the agent"):
        decode_from_agent(line({"no": "type"}))
    with pytest.raises(ProtocolError, match="not a JSON object"):
        decode_from_agent(b"[1]")
    with pytest.raises(ProtocolError, match="not a line of JSON"):
        decode_from_agent(b"nope")
    # Each message is still checked as strictly as by its own decoder.
    with pytest.raises(ProtocolError, match="settings has unknown keys: extra"):
        decode_from_agent(line(settings_message(extra=1)))
    with pytest.raises(ProtocolError, match="enabled has unknown keys: extra"):
        decode_from_agent(line({"type": "enabled", "enabled": True, "extra": 1}))
    with pytest.raises(ProtocolError, match="presence has unknown keys: extra"):
        decode_from_agent(line({"type": "presence", "present": True, "extra": 1}))


# --- The person settings ---


def test_the_default_model_path_follows_the_models_folder():
    assert default_model_path({}) == DEFAULT_MODEL_PATH
    assert default_model_path({"WALLCAL_MODELS_DIR": "/models"}) == "/models/person.onnx"
    assert default_model_path({"WALLCAL_MODELS_DIR": "/models/"}) == "/models/person.onnx"
    assert default_model_path({"WALLCAL_MODELS_DIR": ""}) == DEFAULT_MODEL_PATH
    assert default_model_path({"WALLCAL_MODELS_DIR": "  "}) == DEFAULT_MODEL_PATH
    assert default_model_path({"WALLCAL_MODELS_DIR": "models"}) == DEFAULT_MODEL_PATH


def test_the_default_model_path_reads_the_environment_when_not_given_one(monkeypatch):
    assert default_model_path() == DEFAULT_MODEL_PATH
    monkeypatch.setenv("WALLCAL_MODELS_DIR", "/models")
    assert default_model_path() == "/models/person.onnx"
    assert CameraPerson().model == "/models/person.onnx"


def test_the_person_defaults_are_the_plans():
    person = CameraPerson()
    assert person.enabled is True
    assert person.model == DEFAULT_MODEL_PATH == "/var/lib/wallcal-agent/models/person.onnx"
    assert (person.model_format, person.size, person.runtime) == ("yolov8", 320, "onnxruntime")
    assert person.min_confidence == 0.45
    assert (person.active_interval_s, person.still_interval_s, person.max_per_minute) == (2.0, 15.0, 30)
    assert CameraSettings().person == person


def test_the_person_settings_are_encoded_in_full():
    message = json.loads(encode_settings(full_settings()))
    assert message["person"] == {
        "enabled": False,
        "model": "/home/pi/models/yolox_nano.onnx",
        "model_format": "yolox",
        "size": 256,
        "runtime": "opencv",
        "min_confidence": 0.6,
        "active_interval_s": 1.5,
        "still_interval_s": 20.0,
        "max_per_minute": 12,
    }


@pytest.mark.parametrize(
    ("changes", "message"),
    [
        ({"model": "models/person.onnx"}, "person.model must be the absolute path of a model file"),
        ({"model": "/var/lib/models/"}, "person.model must be the absolute path of a model file"),
        ({"model": "/" + "x" * 300}, "person.model must be the absolute path of a model file"),
        ({"model": "/a\nb.onnx"}, "person.model must be the absolute path of a model file"),
        ({"model_format": "yolov5"}, "person.model_format must be one of yolov8, yolox"),
        ({"size": 96}, "person.size must be a multiple of 32 from 128 to 640"),
        ({"size": 672}, "person.size must be a multiple of 32 from 128 to 640"),
        ({"size": 300}, "person.size must be a multiple of 32 from 128 to 640"),
        ({"runtime": "ncnn"}, "person.runtime must be one of onnxruntime, opencv"),
        ({"min_confidence": 0.01}, "person.min_confidence must be 0.05 to 0.99"),
        ({"min_confidence": 1.0}, "person.min_confidence must be 0.05 to 0.99"),
        ({"active_interval_s": 0.1}, "person.active_interval_s must be 0.5 to 60"),
        ({"still_interval_s": 0.5}, "person.still_interval_s must be 1 to 600"),
        ({"still_interval_s": 1.0}, "person.active_interval_s must not be more than person.still_interval_s"),
        ({"max_per_minute": 0}, "person.max_per_minute must be 1 to 600"),
        ({"max_per_minute": 601}, "person.max_per_minute must be 1 to 600"),
    ],
)
def test_check_person_names_what_is_wrong(changes: dict[str, Any], message: str):
    bad = replace(CameraPerson(), **changes)
    with pytest.raises(ProtocolError, match=re.escape(message)):
        check_person(bad)
    with pytest.raises(ProtocolError, match=re.escape(message)):
        check_settings(CameraSettings(person=bad))


def test_check_person_accepts_the_edges():
    for changes in (
        {"size": 128},
        {"size": 640},
        {"min_confidence": 0.05},
        {"min_confidence": 0.99},
        {"active_interval_s": 15.0},
        {"max_per_minute": 1},
        {"max_per_minute": 600},
    ):
        check_person(replace(CameraPerson(), **changes))


def test_decode_settings_is_strict_about_the_person_settings():
    good = settings_message()
    del good["person"]
    with pytest.raises(ProtocolError, match="person must be an object"):
        decode_settings(line(good))
    with pytest.raises(ProtocolError, match="person has unknown keys: extra"):
        decode_settings(line(settings_message(person={**settings_message()["person"], "extra": 1})))
    person = settings_message()["person"]
    for key, bad, message in (
        ("enabled", "yes", "enabled must be true or false"),
        ("model", 5, "person.model must be text"),
        ("model_format", None, "person.model_format must be text"),
        ("runtime", ["onnxruntime"], "person.runtime must be text"),
        ("size", 320.0, "size must be a whole number"),
        ("size", True, "size must be a whole number"),
        ("min_confidence", "high", "min_confidence must be a number"),
        ("max_per_minute", 1.5, "max_per_minute must be a whole number"),
        ("size", 100, "person.size must be a multiple of 32"),
    ):
        with pytest.raises(ProtocolError, match=re.escape(message)):
            decode_settings(line(settings_message(person={**person, key: bad})))
    missing = dict(person)
    del missing["still_interval_s"]
    with pytest.raises(ProtocolError, match="still_interval_s must be a number"):
        decode_settings(line(settings_message(person=missing)))


# --- The presence message ---


@pytest.mark.parametrize("present", [True, False, None])
def test_presence_round_trip(present: bool | None):
    data = encode_presence(present)
    assert data == json.dumps({"type": "presence", "present": present}, separators=(",", ":")).encode() + b"\n"
    assert decode_presence(data.strip()) == FusedPresence(present)


def test_decode_presence_is_strict():
    with pytest.raises(ProtocolError, match="not a presence message"):
        decode_presence(line({"type": "enabled", "enabled": True}))
    with pytest.raises(ProtocolError, match="presence has unknown keys: extra"):
        decode_presence(line({"type": "presence", "present": True, "extra": 1}))
    for bad in (1, 0, "true", "ON"):
        with pytest.raises(ProtocolError, match="present must be true, false or null"):
            decode_presence(line({"type": "presence", "present": bad}))
    with pytest.raises(ProtocolError, match="present must be true, false or null"):
        decode_presence(line({"type": "presence"}))


# --- Reports ---


def test_report_round_trip():
    for report in (
        VisionReport(healthy=True),
        VisionReport(healthy=True, blind=False, motion=0.0812, moving=True, luma=87.2),
        VisionReport(healthy=True, blind=True, luma=3.5),
        VisionReport(healthy=False, error="no camera"),
        VisionReport(healthy=True, moving=True, luma=90.0, people=2, person_conf=0.812, largest_box=0.341),
        VisionReport(healthy=True, luma=90.0, people=0, person_conf=0.2),
        VisionReport(healthy=True, luma=90.0, person_error="no model at /var/lib/wallcal-agent/models/person.onnx"),
        VisionReport(healthy=True, luma=90.0, scene_luma=92.4, exposure=333.0, gain=64.0),
        VisionReport(healthy=True, blind=True, luma=3.0, scene_luma=4.5, exposure=1250.0, gain=None),
    ):
        data = encode_report(report)
        assert data.endswith(b"\n")
        assert decode_report(data.strip()) == report


def test_report_enabled_is_encoded_and_decoded():
    assert json.loads(encode_report(VisionReport(healthy=True)))["enabled"] is True
    off = VisionReport(healthy=True, enabled=False)
    assert json.loads(encode_report(off))["enabled"] is False
    assert decode_report(encode_report(off).strip()) == off
    assert decode_report(encode_report(VisionReport(healthy=True, enabled=True)).strip()).enabled is True


def test_a_report_without_enabled_means_enabled():
    message = json.loads(encode_report(VisionReport(healthy=True, moving=True)))
    del message["enabled"]
    assert decode_report(line(message)) == VisionReport(healthy=True, moving=True, enabled=True)


def test_decode_report_refuses_a_non_boolean_enabled():
    message = json.loads(encode_report(VisionReport(healthy=True)))
    for bad in (1, "false", None):
        with pytest.raises(ProtocolError, match="enabled must be true or false"):
            decode_report(line({**message, "enabled": bad}))


@pytest.mark.parametrize(
    "changes",
    [
        {"healthy": False, "error": "no camera"},
        {"blind": True},
        {"moving": True},
        {"motion": 0.2},
        {"luma": 50.0},
        {"error": "something"},
        {"people": 0, "person_conf": 0.1},
        {"person_error": "no model"},
        {"scene_luma": 90.0},
        {"exposure": 333.0},
        {"gain": 64.0},
    ],
)
def test_a_switched_off_report_is_healthy_and_carries_nothing_else(changes: dict[str, Any]):
    report = VisionReport(healthy=True, enabled=False)
    encode_report(report)
    bad = replace(report, **changes)
    with pytest.raises(ProtocolError, match="switched off is healthy"):
        encode_report(bad)
    message = json.loads(encode_report(report))
    with pytest.raises(ProtocolError, match="switched off is healthy"):
        decode_report(line({**message, **changes}))


def test_report_numbers_are_rounded_and_carry_nothing_else():
    message = json.loads(encode_report(VisionReport(healthy=True, motion=0.123456, luma=87.26)))
    assert message == {
        "type": "report",
        "healthy": True,
        "enabled": True,
        "blind": False,
        "motion": 0.1235,
        "moving": False,
        "luma": 87.3,
        "error": None,
        "people": None,
        "person_conf": None,
        "largest_box": None,
        "person_error": None,
        "scene_luma": None,
        "exposure": None,
        "gain": None,
    }
    message = json.loads(
        encode_report(VisionReport(healthy=True, luma=80.0, scene_luma=92.456, exposure=333.333, gain=64.006))
    )
    assert (message["scene_luma"], message["exposure"], message["gain"]) == (92.46, 333.33, 64.01)
    message = json.loads(
        encode_report(VisionReport(healthy=True, luma=80.0, people=1, person_conf=0.81234, largest_box=0.33333))
    )
    assert (message["people"], message["person_conf"], message["largest_box"]) == (1, 0.812, 0.333)


def test_person_errors_are_cut_to_length_on_both_ends():
    long = "y" * 500
    encoded = encode_report(VisionReport(healthy=True, person_error=long))
    error = json.loads(encoded)["person_error"]
    assert len(error) == MAX_ERROR_LENGTH
    assert error.endswith("...")
    message = json.loads(encoded)
    message["person_error"] = long
    assert decode_report(line(message)).person_error == error


@pytest.mark.parametrize(
    ("report", "message"),
    [
        (VisionReport(healthy=True, person_conf=0.5), "person_conf and largest_box come only with people"),
        (VisionReport(healthy=True, largest_box=0.5), "person_conf and largest_box come only with people"),
        (VisionReport(healthy=True, people=-1, person_conf=0.5), f"people must be 0 to {MAX_PEOPLE}"),
        (VisionReport(healthy=True, people=MAX_PEOPLE + 1, person_conf=0.5, largest_box=0.5), "people must be 0"),
        (VisionReport(healthy=True, people=1), "person_conf comes with people"),
        (VisionReport(healthy=True, people=1, person_conf=1.5, largest_box=0.5), "person_conf must be 0 to 1"),
        (VisionReport(healthy=True, people=0, person_conf=0.5, largest_box=0.5), "largest_box is null when people"),
        (VisionReport(healthy=True, people=2, person_conf=0.5), "largest_box comes with people above 0"),
        (VisionReport(healthy=True, people=1, person_conf=0.5, largest_box=2.0), "largest_box must be 0 to 1"),
        (
            VisionReport(healthy=True, people=0, person_conf=0.1, person_error="broken"),
            "people is null while there is a person_error",
        ),
    ],
)
def test_person_fields_must_agree(report: VisionReport, message: str):
    with pytest.raises(ProtocolError, match=re.escape(message)):
        encode_report(report)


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
    with pytest.raises(ProtocolError, match="scene_luma must be 0 to 255"):
        encode_report(VisionReport(healthy=True, scene_luma=-1.0))
    with pytest.raises(ProtocolError, match="exposure must be"):
        encode_report(VisionReport(healthy=True, exposure=float("inf")))
    with pytest.raises(ProtocolError, match="gain must be"):
        encode_report(VisionReport(healthy=True, gain=-2.0))


def test_decode_report_refuses_a_light_field_that_is_not_a_number():
    good = json.loads(encode_report(VisionReport(healthy=True)))
    for key in ("scene_luma", "exposure", "gain"):
        with pytest.raises(ProtocolError, match=f"{key} must be a number"):
            decode_report(line({**good, key: "90"}))


def test_decode_report_ignores_keys_it_does_not_know():
    message = json.loads(encode_report(VisionReport(healthy=True, moving=True)))
    message["faces"] = 2
    message["colour"] = "red"
    assert decode_report(line(message)) == VisionReport(healthy=True, moving=True)


def test_a_report_without_the_person_or_light_fields_has_them_null():
    message = json.loads(encode_report(VisionReport(healthy=True, moving=True)))
    for key in ("people", "person_conf", "largest_box", "person_error", "scene_luma", "exposure", "gain"):
        del message[key]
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
    with pytest.raises(ProtocolError, match="person_error must be text or null"):
        decode_report(line({**good, "person_error": 5}))
    with pytest.raises(ProtocolError, match="people must be a whole number"):
        decode_report(line({**good, "people": 1.5, "person_conf": 0.5, "largest_box": 0.2}))
    with pytest.raises(ProtocolError, match="person_conf must be a number"):
        decode_report(line({**good, "people": 1, "person_conf": "high", "largest_box": 0.2}))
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


# --- Snapshots (issue 219) ---


def test_a_snapshot_request_goes_both_ways() -> None:
    line = encode_snapshot_request("a1b2")
    assert decode_from_agent(line) == SnapshotRequest("a1b2")
    with pytest.raises(ProtocolError):
        encode_snapshot_request("")
    with pytest.raises(ProtocolError):
        encode_snapshot_request("x" * 65)
    for bad in (b'{"type":"snapshot_request"}\n', b'{"type":"snapshot_request","id":"a","more":1}\n'):
        with pytest.raises(ProtocolError):
            decode_from_agent(bad)


def test_a_snapshot_goes_both_ways_with_its_picture_or_its_reason() -> None:
    picture = Snapshot("a1", "/9j/AAAA", 480, 270, None)
    refused = Snapshot("a1", None, None, None, "the camera is switched off")
    assert decode_from_service(encode_snapshot(picture)) == picture
    assert decode_from_service(encode_snapshot(refused)) == refused


def test_a_snapshot_with_neither_a_picture_nor_a_reason_is_refused() -> None:
    with pytest.raises(ProtocolError):
        decode_from_service(b'{"type":"snapshot","id":"a","jpeg":null,"width":null,"height":null,"error":null}\n')
    with pytest.raises(ProtocolError):
        decode_from_service(b'{"type":"snapshot","id":"a","jpeg":"x","width":0,"height":9,"error":null}\n')


def test_a_snapshot_may_be_bigger_than_an_agent_line_but_not_without_limit() -> None:
    big = Snapshot("a1", "A" * (MAX_LINE_BYTES + 1000), 480, 270, None)
    assert len(encode_snapshot(big)) > MAX_LINE_BYTES
    with pytest.raises(ProtocolError):
        encode_snapshot(Snapshot("a1", "A" * MAX_SERVICE_LINE_BYTES, 480, 270, None))
