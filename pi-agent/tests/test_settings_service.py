"""The agent's end of the settings the app can change (settings_service.py), through a real Agent and a fake broker."""

import copy
import json
import logging
from typing import Any

import pytest

from wallcal_agent.agent import Agent
from wallcal_agent.config import ConfigError, parse_config
from wallcal_agent.hardware import Hardware
from wallcal_agent.hardware.fake import FakeScreen, FakeSystemInfo
from wallcal_agent.remote_settings import apply_overrides
from wallcal_agent.settings_service import FileSettingsSource, load_with_settings
from wallcal_agent.state import load_settings, save_settings

from .conftest import FakeClock, FakeMqttClient

SET = "wallcal/hallway/pi/settings/set"
STATE = "wallcal/hallway/pi/settings/state"
RESULT = "wallcal/hallway/pi/settings/result"
RESTART = "wallcal/hallway/pi/agent/restart"

FILE: dict[str, Any] = {
    "display_id": "hallway",
    "mqtt": {"host": "broker.test"},
    "light": {"report_seconds": 60},
    "presence": {"inputs": [{"id": "camera", "type": "camera"}]},
}


class DictSource:
    """The config file as a dict a test can change."""

    def __init__(self, data: dict[str, Any]) -> None:
        self.data = copy.deepcopy(data)

    def file_data(self) -> Any:
        return copy.deepcopy(self.data)

    def load(self, overrides: Any) -> Any:
        return parse_config(apply_overrides(self.file_data(), overrides))


class Rig:
    def __init__(self, state_file: str, system: FakeSystemInfo, screen: FakeScreen, editable: bool = True) -> None:
        self.client = FakeMqttClient()
        self.source = DictSource(FILE)
        self.reloads = 0
        config = load_with_settings(self.source, state_file)
        self.agent = Agent(
            config,
            Hardware(system=system, screen=screen),
            client_factory=self._factory,
            clock=FakeClock(),
            screen_worker=False,
            button_worker=False,
            presence_worker=False,
            light_worker=False,
            fallback_worker=False,
            state_path=state_file,
            settings_source=self.source if editable else None,
            on_reload=self._reload if editable else None,
        )
        self.agent.start()
        self.client.broker_accepts()

    def _factory(self, client_id: str) -> FakeMqttClient:
        return self.client

    def _reload(self) -> None:
        self.reloads += 1

    def send(self, payload: Any, topic: str = SET, retain: bool = False) -> None:
        self.client.message_arrives(topic, payload if isinstance(payload, str) else json.dumps(payload), retain)

    def results(self) -> list[dict[str, Any]]:
        return [json.loads(p.payload or "") for p in self.client.publishes if p.topic == RESULT]

    def state(self) -> dict[str, Any]:
        published = [p for p in self.client.publishes if p.topic == STATE]
        assert published and published[-1].retain
        return json.loads(published[-1].payload or "")


@pytest.fixture
def rig(state_file: str, system: FakeSystemInfo, screen: FakeScreen) -> Rig:
    return Rig(state_file, system, screen)


def test_the_state_is_published_retained_on_connect(rig: Rig) -> None:
    state = rig.state()
    assert state["revision"] == 0
    assert state["editable"] is True
    assert state["values"]["light.report_seconds"] == 60
    assert state["source"]["light.report_seconds"] == "file"
    assert state["values"]["presence.inputs.camera.light"] is False
    assert state["source"]["presence.inputs.camera.light"] == "default"


def test_a_change_is_saved_answered_and_restarts_the_agent(rig: Rig, state_file: str) -> None:
    rig.send({"request_id": "a1", "base_revision": 0, "changes": {"presence.inputs.camera.light": {"scale": 1.3}}})

    assert rig.results() == [{"request_id": "a1", "ok": True, "revision": 1, "applied": "reloading", "errors": []}]
    assert load_settings(state_file) == ({"presence.inputs.camera.light": {"scale": 1.3}}, 1)
    assert rig.reloads == 1


def test_after_the_restart_the_agent_runs_with_the_change_and_says_it_came_from_the_app(
    rig: Rig, state_file: str, system: FakeSystemInfo, screen: FakeScreen
) -> None:
    rig.send({"request_id": "a1", "changes": {"presence.inputs.camera.light": {"scale": 1.3}}})

    again = Rig(state_file, system, screen)

    assert again.agent._config.presence.inputs[0].camera_light is not None
    state = again.state()
    assert state["revision"] == 1
    assert state["values"]["presence.inputs.camera.light"] == {"scale": 1.3, "gain_unity": None}
    assert state["source"]["presence.inputs.camera.light"] == "remote"


def test_a_change_to_what_the_agent_runs_already_is_saved_without_a_restart(rig: Rig, state_file: str) -> None:
    rig.send({"request_id": "a1", "changes": {"light.report_seconds": 60}})

    assert rig.results()[-1]["applied"] == "unchanged"
    assert rig.reloads == 0
    assert load_settings(state_file) == ({"light.report_seconds": 60}, 1)
    assert rig.state()["source"]["light.report_seconds"] == "remote"
    assert rig.state()["revision"] == 1


def test_a_bad_value_is_refused_with_its_path_and_nothing_is_saved(rig: Rig, state_file: str) -> None:
    rig.send({"request_id": "a1", "changes": {"presence.inputs.camera.light": {"scale": 0}}})

    (result,) = rig.results()
    assert result["ok"] is False
    assert result["applied"] is None
    assert result["revision"] == 0
    assert result["errors"][0]["path"] == "presence.inputs.camera.light"
    assert "must be a number" in result["errors"][0]["message"]
    assert load_settings(state_file) == ({}, 0)
    assert rig.reloads == 0


def test_a_path_outside_the_allowlist_is_refused(rig: Rig, state_file: str) -> None:
    rig.send({"request_id": "a1", "changes": {"mqtt.host": "evil.example"}})

    (result,) = rig.results()
    assert result["ok"] is False
    assert result["errors"] == [
        {"path": "mqtt.host", "message": "can't be set from the app: it is only in the config file"}
    ]
    assert load_settings(state_file) == ({}, 0)


def test_a_stale_revision_is_refused(rig: Rig) -> None:
    rig.send({"request_id": "a1", "changes": {"light.report_seconds": 60}})
    rig.send({"request_id": "a2", "base_revision": 0, "changes": {"fallback.enabled": False}})

    assert rig.results()[-1]["ok"] is False
    assert "changed since revision 0" in rig.results()[-1]["errors"][0]["message"]


def test_a_retained_request_is_ignored(rig: Rig, caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.WARNING):
        rig.send({"request_id": "a1", "changes": {"fallback.enabled": False}}, retain=True)

    assert rig.results() == []
    assert rig.reloads == 0
    assert "retained" in caplog.text


def test_nothing_is_taken_while_the_agent_is_restarting(rig: Rig) -> None:
    rig.send({"request_id": "a1", "changes": {"fallback.enabled": False}})
    rig.send({"request_id": "a2", "changes": {"fallback.timeout_minutes": 9}})

    assert rig.results()[-1]["ok"] is False
    assert "restarting" in rig.results()[-1]["errors"][0]["message"]
    assert rig.reloads == 1


def test_a_restart_request_restarts(rig: Rig) -> None:
    rig.send('{"request_id":"r1"}', topic=RESTART)

    assert rig.results() == [{"request_id": "r1", "ok": True, "revision": 0, "applied": "reloading", "errors": []}]
    assert rig.reloads == 1


def test_an_agent_without_its_config_file_refuses_every_request(
    state_file: str, system: FakeSystemInfo, screen: FakeScreen
) -> None:
    rig = Rig(state_file, system, screen, editable=False)
    assert rig.state()["editable"] is False

    rig.send({"request_id": "a1", "changes": {"fallback.enabled": False}})
    rig.send('{"request_id":"r1"}', topic=RESTART)

    assert [result["ok"] for result in rig.results()] == [False, False]
    assert "can't be changed from the app" in rig.results()[0]["errors"][0]["message"]
    assert rig.reloads == 0


def test_saved_settings_that_no_longer_fit_the_file_are_a_warning_and_the_file_is_used(
    state_file: str, system: FakeSystemInfo, screen: FakeScreen, caplog: pytest.LogCaptureFixture
) -> None:
    save_settings(state_file, {"presence.inputs.door.hold_ms": 100}, 3)

    with caplog.at_level(logging.WARNING):
        rig = Rig(state_file, system, screen)

    assert "don't fit the config any more" in caplog.text
    state = rig.state()
    assert state["revision"] == 3
    assert "remote" not in state["source"].values()


def test_the_file_source_reads_the_file_again_each_time(tmp_path: Any) -> None:
    path = tmp_path / "agent.yaml"
    path.write_text("display_id: hallway\nmqtt: {host: broker.test}\n", encoding="utf-8")
    source = FileSettingsSource(path, {})

    assert source.load({"fallback.enabled": False}).fallback.enabled is False
    path.write_text("display_id: kitchen\nmqtt: {host: broker.test}\n", encoding="utf-8")
    assert source.load({}).display_id == "kitchen"
    path.write_text("display_id: [\n", encoding="utf-8")
    with pytest.raises(ConfigError):
        source.file_data()


# --- Home Assistant's settings entities (settings_entities.py) ---

LIGHT_SET = "wallcal/hallway/pi/settings/camera_light/set"
SCALE_SET = "wallcal/hallway/pi/settings/camera_light_scale/set"
FALLBACK_SET = "wallcal/hallway/pi/settings/fallback/set"


def discovery(rig: Rig, kind: str, name: str) -> dict[str, Any] | None:
    topic = f"homeassistant/{kind}/wallcal_pi_hallway/{name}/config"
    published = [p for p in rig.client.publishes if p.topic == topic]
    assert published
    return json.loads(published[-1].payload) if published[-1].payload else None


def test_the_entities_are_announced_when_the_settings_can_be_changed(
    rig: Rig, state_file: str, system: FakeSystemInfo, screen: FakeScreen
) -> None:
    assert discovery(rig, "switch", "camera_light") is not None
    assert discovery(rig, "number", "camera_light_scale") is not None
    assert discovery(rig, "switch", "fallback") is not None

    fixed = Rig(state_file, system, screen, editable=False)
    assert discovery(fixed, "switch", "camera_light") is None
    assert discovery(fixed, "switch", "fallback") is None


def test_the_light_switch_turns_the_light_on_like_a_change_from_the_app(rig: Rig, state_file: str) -> None:
    rig.send("ON", topic=LIGHT_SET)

    (result,) = rig.results()
    assert result["request_id"].startswith("ha-")
    assert (result["ok"], result["applied"]) == (True, "reloading")
    assert load_settings(state_file) == ({"presence.inputs.camera.light": True}, 1)
    assert rig.reloads == 1


def test_a_scale_turns_the_light_on_with_it_and_keeps_its_gain_unity(
    state_file: str, system: FakeSystemInfo, screen: FakeScreen
) -> None:
    save_settings(state_file, {"presence.inputs.camera.light": {"scale": 1.0, "gain_unity": 32}}, 3)
    rig = Rig(state_file, system, screen)

    rig.send("1.35", topic=SCALE_SET)

    assert rig.results()[-1]["ok"] is True
    assert load_settings(state_file) == ({"presence.inputs.camera.light": {"scale": 1.35, "gain_unity": 32}}, 4)


def test_the_fallback_switch_changes_fallback_enabled(rig: Rig, state_file: str) -> None:
    rig.send("OFF", topic=FALLBACK_SET)

    assert rig.results()[-1]["ok"] is True
    assert load_settings(state_file) == ({"fallback.enabled": False}, 1)


def test_a_switch_already_in_place_changes_nothing_but_says_its_state_again(rig: Rig, state_file: str) -> None:
    states = len([p for p in rig.client.publishes if p.topic == STATE])

    rig.send("OFF", topic=LIGHT_SET)  # the light is off already

    assert rig.results() == []
    assert rig.reloads == 0
    assert load_settings(state_file) == ({}, 0)
    assert len([p for p in rig.client.publishes if p.topic == STATE]) == states + 1


@pytest.mark.parametrize(
    ("topic", "payload"), [(LIGHT_SET, "on"), (SCALE_SET, "abc"), (SCALE_SET, "0"), (FALLBACK_SET, "1")]
)
def test_a_bad_command_is_refused_and_nothing_is_saved(rig: Rig, state_file: str, topic: str, payload: str) -> None:
    rig.send(payload, topic=topic)

    assert rig.results()[-1]["ok"] is False
    assert load_settings(state_file) == ({}, 0)
    assert rig.reloads == 0


def test_a_retained_or_empty_command_is_ignored(rig: Rig) -> None:
    rig.send("ON", topic=LIGHT_SET, retain=True)
    rig.send("", topic=FALLBACK_SET)

    assert rig.results() == []
    assert rig.reloads == 0


def test_an_agent_without_its_config_file_refuses_a_command_and_says_its_state_again(
    state_file: str, system: FakeSystemInfo, screen: FakeScreen
) -> None:
    rig = Rig(state_file, system, screen, editable=False)
    states = len([p for p in rig.client.publishes if p.topic == STATE])

    rig.send("OFF", topic=FALLBACK_SET)

    assert rig.results()[-1]["ok"] is False
    assert len([p for p in rig.client.publishes if p.topic == STATE]) == states + 1
