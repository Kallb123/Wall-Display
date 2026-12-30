"""The settings the app may change (remote_settings.py): the allowlist, laying overrides over the file, the values
and sources the app is shown, and the requests."""

import json
from typing import Any

import pytest

from wallcal_agent.config import ConfigError, parse_config
from wallcal_agent.remote_settings import (
    Problem,
    SettingsError,
    apply_overrides,
    blame,
    check_path,
    config_path,
    decide,
    effective_values,
    parse_restart,
    parse_set,
    present_in,
    request_id_of,
    result_payload,
    state_payload,
)


def file_data() -> dict[str, Any]:
    return {
        "display_id": "hallway",
        "mqtt": {"host": "broker.test"},
        "sensors": {"presence": True},
        "light": {"report_seconds": 60},
        "presence": {
            "inputs": [
                {"id": "radar", "type": "ld2420_uart", "max_m": 4},
                {"id": "camera", "type": "camera", "off_hours": {"from": "23:00", "to": "06:30"}},
            ]
        },
    }


def load(overrides: dict[str, Any]) -> Any:
    return parse_config(apply_overrides(file_data(), overrides))


# --- The allowlist ---


@pytest.mark.parametrize(
    "path",
    [
        "fallback.enabled",
        "light.report_seconds",
        "presence.fusion.mode",
        "presence.inputs.camera.light",
        "presence.inputs.camera.motion.mask",
        "presence.inputs.radar.thresholds",
        "presence.inputs.radar.hold_ms",
    ],
)
def test_tuning_settings_may_be_set(path: str) -> None:
    assert check_path(path) == path


@pytest.mark.parametrize(
    "path",
    [
        "display_id",
        "mqtt.host",
        "mqtt.password",
        "sensors.light",
        "button.pin",
        "light.chip",
        "screen.backend",
        "presence.inputs.camera.device",
        "presence.inputs.camera.person.model",
        "presence.inputs.radar.device",
        "presence.inputs.camera.type",
        "presence.inputs.camera.id",
        "presence.inputs..hold_ms",
        "presence.inputs",
        "",
    ],
)
def test_hardware_files_and_logins_may_not(path: str) -> None:
    with pytest.raises(SettingsError):
        check_path(path)


# --- Overrides over the file ---


def test_overrides_are_laid_over_the_file_without_changing_it() -> None:
    data = file_data()
    merged = apply_overrides(
        data,
        {
            "light.report_seconds": 20,
            "fallback.enabled": False,
            "presence.inputs.camera.light": {"scale": 1.5},
            "presence.inputs.camera.motion.fps": 3,
        },
    )
    assert merged["light"]["report_seconds"] == 20
    assert merged["fallback"] == {"enabled": False}
    camera = merged["presence"]["inputs"][1]
    assert camera["light"] == {"scale": 1.5}
    assert camera["motion"] == {"fps": 3}
    assert data == file_data()


def test_an_override_for_an_input_the_file_does_not_have_is_refused() -> None:
    with pytest.raises(SettingsError, match="no presence input with the id 'door'") as error:
        apply_overrides(file_data(), {"presence.inputs.door.hold_ms": 100})
    assert error.value.path == "presence.inputs.door.hold_ms"


def test_paths_are_written_as_the_config_writes_them_for_its_messages() -> None:
    assert config_path("presence.inputs.camera.light", file_data()) == "presence.inputs[1].light"
    assert config_path("fallback.enabled", file_data()) == "fallback.enabled"
    message = "presence.inputs[1].light.scale: must be a number, 0.001 to 1000"
    assert blame(message, ["fallback.enabled", "presence.inputs.camera.light"], file_data()) == (
        "presence.inputs.camera.light"
    )
    assert blame("something else", ["fallback.enabled"], file_data()) is None


def test_present_in_says_what_the_file_sets_itself() -> None:
    data = file_data()
    assert present_in(data, "light.report_seconds")
    assert not present_in(data, "light.change_lux")
    assert present_in(data, "presence.inputs.camera.off_hours")
    assert not present_in(data, "presence.inputs.camera.light")
    assert present_in(data, "presence.inputs.radar.max_m")
    assert not present_in(data, "presence.inputs.door.hold_ms")


# --- Values ---


def test_the_values_are_what_the_agent_runs_with_for_this_pis_inputs() -> None:
    values = effective_values(load({"presence.inputs.camera.light": {"scale": 1.5}}))
    assert values["light.report_seconds"] == 60
    assert values["fallback.enabled"] is True
    assert values["presence.inputs.radar.max_m"] == 4
    assert values["presence.inputs.radar.thresholds"] is None
    assert values["presence.inputs.camera.off_hours"] == {"from": "23:00", "to": "06:30"}
    assert values["presence.inputs.camera.light"] == {"scale": 1.5, "gain_unity": None}
    assert values["presence.inputs.camera.motion.mask"] == []
    assert values["presence.inputs.camera.screen_settle_s"] == 15
    assert values["presence.inputs.camera.pause_when_ignored"] is True
    assert "presence.inputs.radar.light" not in values
    assert "presence.inputs.camera.max_m" not in values
    # Every value is one the allowlist takes.
    for path in values:
        check_path(path)


def test_the_state_says_where_each_value_comes_from() -> None:
    overrides = {"fallback.enabled": False}
    message = json.loads(state_payload(load(overrides), file_data(), overrides, 3, "1.2.3", True))
    assert message["schema"] == 1
    assert message["revision"] == 3
    assert message["agent_version"] == "1.2.3"
    assert message["editable"] is True
    assert message["available"] == {
        "sensors": {"button": False, "presence": True, "light": False},
        "inputs": [{"id": "radar", "type": "ld2420_uart"}, {"id": "camera", "type": "camera"}],
    }
    assert message["values"]["fallback.enabled"] is False
    assert message["source"]["fallback.enabled"] == "remote"
    assert message["source"]["light.report_seconds"] == "file"
    assert message["source"]["light.change_lux"] == "default"
    assert set(message["source"]) == set(message["values"])


# --- Requests ---


def test_a_set_request_is_read() -> None:
    request = parse_set(
        '{"request_id":"a1","base_revision":4,"changes":{"fallback.enabled":false},"reset":["light.report_seconds"]}'
    )
    assert request.request_id == "a1"
    assert request.base_revision == 4
    assert request.changes == {"fallback.enabled": False}
    assert request.reset == ("light.report_seconds",)


@pytest.mark.parametrize(
    ("payload", "message"),
    [
        ("not json", "not a JSON object"),
        ("[]", "not a JSON object"),
        ('{"changes":{"fallback.enabled":false}}', "request_id"),
        ('{"request_id":"a","changes":{}}', "nothing to change"),
        ('{"request_id":"a","base_revision":-1,"changes":{"fallback.enabled":false}}', "base_revision"),
        ('{"request_id":"a","base_revision":true,"changes":{"fallback.enabled":false}}', "base_revision"),
        ('{"request_id":"a","changes":[]}', "changes must be"),
        ('{"request_id":"a","reset":"fallback.enabled"}', "reset must be"),
        ('{"request_id":"a","changes":{"mqtt.host":"evil"}}', "only in the config file"),
        ('{"request_id":"a","changes":{"fallback.enabled":false},"reset":["fallback.enabled"]}', "both changed"),
        ('{"request_id":"a","colour":"red"}', "unknown keys"),
    ],
)
def test_bad_set_requests_are_refused(payload: str, message: str) -> None:
    with pytest.raises(SettingsError, match=message):
        parse_set(payload)


def test_a_refusal_still_finds_the_request_id_when_there_is_one() -> None:
    assert request_id_of('{"request_id":"a","changes":{"mqtt.host":"x"}}') == "a"
    assert request_id_of("not json") is None
    assert request_id_of('{"request_id":""}') is None


def test_a_restart_request_is_read() -> None:
    assert parse_restart('{"request_id":"r1"}') == "r1"
    with pytest.raises(SettingsError):
        parse_restart('{"request_id":"r1","what":"all"}')


def test_the_result_payload() -> None:
    assert json.loads(result_payload("a", False, 2, None, [Problem("fallback.enabled", "x" * 400)])) == {
        "request_id": "a",
        "ok": False,
        "revision": 2,
        "applied": None,
        "errors": [{"path": "fallback.enabled", "message": "x" * 300}],
    }


# --- Deciding ---


def test_a_good_change_gives_the_new_overrides_and_config() -> None:
    request = parse_set('{"request_id":"a","base_revision":2,"changes":{"presence.inputs.camera.light":true}}')
    outcome = decide(request, 2, {"fallback.enabled": False}, file_data(), load)
    assert outcome.problems == ()
    assert outcome.overrides == {"fallback.enabled": False, "presence.inputs.camera.light": True}
    assert outcome.config is not None
    assert outcome.config.presence.inputs[1].camera_light is not None


def test_a_reset_drops_the_override() -> None:
    request = parse_set('{"request_id":"a","reset":["fallback.enabled"]}')
    outcome = decide(request, 2, {"fallback.enabled": False}, file_data(), load)
    assert outcome.overrides == {}


def test_a_stale_revision_is_refused() -> None:
    request = parse_set('{"request_id":"a","base_revision":1,"changes":{"fallback.enabled":false}}')
    outcome = decide(request, 2, {}, file_data(), load)
    assert outcome.overrides is None
    assert "changed since revision 1" in outcome.problems[0].message


def test_a_value_the_config_refuses_is_refused_with_its_path() -> None:
    request = parse_set('{"request_id":"a","changes":{"presence.inputs.camera.light":{"scale":0}}}')
    outcome = decide(request, 0, {}, file_data(), load)
    assert outcome.overrides is None
    (problem,) = outcome.problems
    assert problem.path == "presence.inputs.camera.light"
    assert problem.message.startswith("presence.inputs[1].light.scale:")


def test_a_setting_for_another_type_of_input_is_refused_by_the_config() -> None:
    request = parse_set('{"request_id":"a","changes":{"presence.inputs.camera.max_m":3}}')
    outcome = decide(request, 0, {}, file_data(), load)
    assert outcome.problems
    assert outcome.problems[0].path == "presence.inputs.camera.max_m"


def test_cross_checks_apply_as_they_do_to_the_file() -> None:
    data = file_data()
    data["sensors"]["light"] = True

    def load_with_light(overrides: dict[str, Any]) -> Any:
        return parse_config(apply_overrides(data, overrides))

    request = parse_set('{"request_id":"a","changes":{"presence.inputs.camera.light":true}}')
    outcome = decide(request, 0, {}, data, load_with_light)
    assert "the light sensor is on" in outcome.problems[0].message
    with pytest.raises(ConfigError):
        load_with_light({"presence.inputs.camera.light": True})


def test_a_mask_drawn_in_the_app_is_taken_and_an_empty_one_clears_it() -> None:
    # What the app's mask editor sends: fractions to four places, edges included.
    drawn = [[[0.5, 0], [1, 0], [1, 0.5]], [[0, 0.1234], [0.25, 0.1234], [0.25, 1], [0, 1]]]
    request = parse_set(json.dumps({"request_id": "a", "changes": {"presence.inputs.camera.motion.mask": drawn}}))
    outcome = decide(request, 0, {}, file_data(), load)
    assert outcome.problems == ()
    assert outcome.config is not None
    assert effective_values(outcome.config)["presence.inputs.camera.motion.mask"] == drawn

    cleared = parse_set('{"request_id":"b","changes":{"presence.inputs.camera.motion.mask":[]}}')
    assert decide(cleared, 0, {}, file_data(), load).problems == ()


def test_a_mask_area_of_two_points_is_refused_with_its_path() -> None:
    request = parse_set('{"request_id":"a","changes":{"presence.inputs.camera.motion.mask":[[[0,0],[1,1]]]}}')
    outcome = decide(request, 0, {}, file_data(), load)
    assert outcome.overrides is None
    assert outcome.problems[0].path == "presence.inputs.camera.motion.mask"
