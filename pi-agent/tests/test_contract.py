"""The agent against contracts/mqtt.json, the file the app's tests check too.

The topics must match, and so must the payloads: whatever the contract calls valid, the agent's formatters
produce, and every message the agent publishes is one the contract describes.
"""

import json
import re
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from jsonschema import Draft202012Validator

from wallcal_agent import topics
from wallcal_agent.config import RESERVED_PRESENCE_INPUT_IDS, Config, SensorsConfig
from wallcal_agent.discovery import discovery_messages
from wallcal_agent.fusion import Evidence, FusionInput, FusionSettings, FusionSnapshot, PresenceFusion
from wallcal_agent.hardware import DiskSpeed, WifiWatchdogStatus
from wallcal_agent.hardware.fake import FakeScreen, FakeSystemInfo
from wallcal_agent.vision.protocol import Snapshot

from .conftest import AgentRig
from .test_agent import CameraRig, RadarRig

# Contract topics the agent does not handle yet, with the pull request that will. Listed so that a new pi/ topic in
# the contract fails these tests until someone decides what the agent does with it.
FROM_PI_LATER: dict[str, str] = {
    # H.1 has to find out whether the M80F announces on the CEC bus that it switched away from the Pi's input. Without
    # that there is nothing to publish, and the app reports the input as unknown.
    "pi/screen/input": "H.1 (does the monitor announce switching away?), then a pull request that publishes it",
}
TO_PI_LATER: dict[str, str] = {}

TEMPERATURES = [-20.04, -0.04, 0, 0.05, 48.25, 48.35, 99.99, 105, -5.5, 0.0, 12.0, 1234.56]
UPTIMES = [0, 0.9, 59.99, 60, 86400.5, 10**9]
# Readings a light sensor can give: darkness, the noise just above it, a lit room, daylight, and the awkward roundings.
LUX_READINGS = [0, 0.004, 0.005, 0.25, 0.3, 12.5, 99.999, 100, 150, 430, 1000, 1200.5, 35000, 65535.5, 120000]


def play_every_gesture(rig: AgentRig) -> None:
    """Presses the fake button so that a single, a double and a long press are published, in that order."""
    assert rig.button is not None

    def after(seconds: float) -> None:
        rig.clock.advance(seconds)
        rig.agent.run_button_work()

    rig.button.press()
    after(0.0625)
    rig.button.release()
    after(1.0)  # the single comes once the double press window has passed

    for _ in range(2):
        rig.button.press()
        after(0.0625)
        rig.button.release()
        after(0.0625)
    after(1.0)  # the double came with the second press, and nothing follows it

    rig.button.press()
    after(1.5)  # the long press comes while the button is down
    rig.button.release()
    after(1.0)


def play_presence(rig: AgentRig) -> None:
    """Moves someone into view and out again, so that ON and then OFF are published, in that order."""
    assert rig.presence is not None

    def after(seconds: float) -> None:
        rig.clock.advance(seconds)
        rig.agent.run_presence_work()

    rig.presence.set(True)
    after(1.0)
    rig.presence.set(False)
    after(1.0)


def play_radar(rig: RadarRig) -> None:
    """Moves someone in front of the radar and away again, so the inputs, the distance and the detail are published."""
    rig.radar.push(True, distance_m=2.1)
    rig.door.set(True)
    rig.wait(1.0)
    rig.radar.push(True, distance_m=0.35)
    rig.wait(1.0)
    rig.radar.push(False)
    rig.door.set(False)
    rig.wait(1.0)


def play_light(rig: AgentRig) -> None:
    """Brightens the room a good deal and then dims it, so a reading is published each time."""
    assert rig.light is not None

    for lux in (150.0, 430.0, 12.5):
        rig.light.lux = lux
        rig.clock.advance(1.0)
        rig.agent.run_light_work()


def topics_where(contract: dict[str, Any], direction: str) -> set[str]:
    return {name for name, topic in contract["topics"].items() if topic["direction"] == direction}


def accepts(contract: dict[str, Any], name: str, payload: str) -> bool:
    """Whether the contract calls `payload` valid for the topic `name`."""
    spec = contract["topics"][name]["payload"]
    if spec["encoding"] == "any":
        return True
    if spec.get("empty") == "clear" and payload.strip() == "":
        return True
    value: Any = payload
    if spec["encoding"] == "json":
        try:
            value = json.loads(payload)
        except ValueError:
            return False
    return Draft202012Validator(spec["schema"]).is_valid(value)


def name_of(topic: str, display_id: str = "hallway") -> str:
    """`wallcal/hallway/pi/uptime` to `pi/uptime`."""
    prefix = f"wallcal/{display_id}/"
    assert topic.startswith(prefix), topic
    return topic.removeprefix(prefix)


def test_the_contract_says_what_it_is(contract: dict[str, Any]) -> None:
    assert contract["version"] == 1
    assert contract["base"] == topics.BASE
    assert re.search(r"Vitest.*pytest", contract["$comment"])


def test_every_schema_is_itself_valid(contract: dict[str, Any]) -> None:
    for topic in contract["topics"].values():
        if "schema" in topic["payload"]:
            Draft202012Validator.check_schema(topic["payload"]["schema"])


def test_every_example_passes_its_schema_and_no_invalid_example_does(contract: dict[str, Any]) -> None:
    for name, topic in contract["topics"].items():
        for payload in topic["examples"]:
            assert accepts(contract, name, payload), f"{name}: example {payload!r}"
        for payload in topic["invalid_examples"]:
            assert not accepts(contract, name, payload), f"{name}: invalid example {payload!r}"


def test_the_new_diagnostics_topics_are_described(contract: dict[str, Any]) -> None:
    for name in (topics.CPU_TEMPERATURE, topics.UPTIME):
        topic = contract["topics"][name]
        assert topic["direction"] == "from_pi"
        assert topic["retained"] is False
        assert topic["payload"]["encoding"] == "text"
        assert len(topic["examples"]) >= 2
        assert len(topic["invalid_examples"]) >= 4


def test_the_button_topic_is_described(contract: dict[str, Any]) -> None:
    topic = contract["topics"][topics.BUTTON]

    assert topic["direction"] == "from_pi"
    assert topic["retained"] is False
    assert topic["payload"]["encoding"] == "text"
    assert topic["examples"] == list(topics.BUTTON_GESTURES)
    assert topics.PUBLISHED[topics.BUTTON] is False


def test_the_presence_topic_is_described(contract: dict[str, Any]) -> None:
    topic = contract["topics"][topics.PRESENCE]

    assert topic["direction"] == "from_pi"
    assert topic["retained"] is True
    assert topic["payload"]["encoding"] == "text"
    assert topic["examples"] == [topics.presence_payload(True), topics.presence_payload(False)]
    assert topics.PUBLISHED[topics.PRESENCE] is True


def test_the_illuminance_topic_is_described(contract: dict[str, Any]) -> None:
    topic = contract["topics"][topics.ILLUMINANCE]

    assert topic["direction"] == "from_pi"
    assert topic["retained"] is False
    assert topic["payload"]["encoding"] == "text"
    assert topics.PUBLISHED[topics.ILLUMINANCE] is False


def test_the_presence_detail_topics_are_described(contract: dict[str, Any]) -> None:
    for name, retained in (
        (topics.PRESENCE_DETAIL, False),
        (topics.PRESENCE_DISTANCE, False),
        (topics.PRESENCE_PEOPLE, False),
        (topics.PRESENCE_INPUT, True),
    ):
        topic = contract["topics"][name]
        assert topic["direction"] == "from_pi", name
        assert topic["retained"] is retained, name
        assert len(topic["description"]) > 40, name
        assert len(topic["examples"]) >= 2, name
        assert len(topic["invalid_examples"]) >= 4, name
        assert "empty" not in topic["payload"], name
    assert contract["topics"][topics.PRESENCE_DETAIL]["payload"]["encoding"] == "json"
    for name in (topics.PRESENCE_DISTANCE, topics.PRESENCE_PEOPLE, topics.PRESENCE_INPUT):
        assert contract["topics"][name]["payload"]["encoding"] == "text"
    # The agent publishes all four.
    assert topics.PUBLISHED[topics.PRESENCE_DETAIL] is False
    assert topics.PUBLISHED[topics.PRESENCE_DISTANCE] is False
    assert topics.PUBLISHED[topics.PRESENCE_PEOPLE] is False
    assert topics.PUBLISHED[topics.PRESENCE_INPUT] is True


def test_the_presence_topic_says_it_is_the_fused_answer(contract: dict[str, Any]) -> None:
    assert "fused" in contract["topics"][topics.PRESENCE]["description"]


def test_the_input_topic_template_and_the_reserved_ids_agree_with_the_contract(contract: dict[str, Any]) -> None:
    assert topics.presence_input_topic("radar") == "pi/presence/radar"
    assert contract["topics"][topics.PRESENCE_INPUT]["payload"]["schema"]["enum"] == ["ON", "OFF", ""]
    # The ids the config refuses are the other topics under pi/presence/.
    for reserved in RESERVED_PRESENCE_INPUT_IDS:
        assert f"pi/presence/{reserved}" in contract["topics"], reserved
    others = {name.removeprefix("pi/presence/") for name in contract["topics"] if name.startswith("pi/presence/")}
    assert others - {"{input_id}"} == set(RESERVED_PRESENCE_INPUT_IDS)


def test_the_agent_publishes_topics_that_are_from_pi_with_the_same_retain_flag(contract: dict[str, Any]) -> None:
    for name, retained in topics.PUBLISHED.items():
        assert name in contract["topics"], name
        assert contract["topics"][name]["direction"] == "from_pi", name
        assert contract["topics"][name]["retained"] is retained, name


def test_every_watched_topic_is_from_the_app_and_retained(contract: dict[str, Any]) -> None:
    for name in topics.WATCHED:
        assert name in contract["topics"], name
        assert contract["topics"][name]["direction"] == "from_app", name
        assert contract["topics"][name]["retained"] is True, name


def test_every_example_availability_of_the_app_is_read_and_no_invalid_one_is(contract: dict[str, Any]) -> None:
    topic = contract["topics"][topics.APP_AVAILABILITY]

    for payload in topic["examples"]:
        assert topics.parse_availability_payload(payload) is not None, payload
    for payload in topic["invalid_examples"]:
        assert topics.parse_availability_payload(payload) is None, payload


def test_the_apps_availability_topic_is_under_the_display() -> None:
    assert topics.topic_for("hallway", topics.APP_AVAILABILITY) == "wallcal/hallway/availability"


def test_every_pi_topic_is_handled_or_listed_for_a_later_pull_request(contract: dict[str, Any]) -> None:
    from_pi = topics_where(contract, "from_pi")
    to_pi = topics_where(contract, "to_pi")

    assert from_pi == set(topics.PUBLISHED) | set(FROM_PI_LATER)
    assert not set(topics.PUBLISHED) & set(FROM_PI_LATER)
    assert to_pi == set(topics.SUBSCRIBED) | set(TO_PI_LATER)
    assert not set(topics.SUBSCRIBED) & set(TO_PI_LATER)


def test_the_agent_subscribes_to_its_topics_on_every_connect(
    rig: AgentRig, config: Config, system: FakeSystemInfo, screen: FakeScreen
) -> None:
    # The camera switch is only subscribed to when there is a camera input, so that rig has all of them.
    camera = CameraRig(config, system, screen)
    for client, names in (
        (rig.client, [topics.SCREEN_SET, topics.KIOSK_SET]),
        (camera.client, list(topics.SUBSCRIBED)),
    ):
        wanted = [(f"wallcal/hallway/{name}", 1) for name in names]

        client.broker_accepts()
        assert all(subscription in client.subscriptions for subscription in wanted)

        client.subscriptions.clear()
        client.connection_drops()
        client.broker_accepts()
        assert all(subscription in client.subscriptions for subscription in wanted)


def test_the_agent_subscribes_to_each_watched_topic_on_connect_when_the_fallback_is_in_use(
    fallback_rig: AgentRig,
) -> None:
    fallback_rig.client.broker_accepts()

    for name in topics.WATCHED:
        assert (f"wallcal/hallway/{name}", 1) in fallback_rig.client.subscriptions


def test_every_valid_screen_request_in_the_contract_is_applied(contract: dict[str, Any], rig: AgentRig) -> None:
    topic = contract["topics"][topics.SCREEN_SET]
    assert topic["retained"] is True
    rig.client.broker_accepts()
    rig.agent.run_screen_work()

    for payload in topic["examples"]:
        rig.screen.set_calls.clear()
        rig.screen.input_calls = 0
        if payload == topics.SCREEN_WALL:
            # The panel has to be meant to be on, or showing the wall is skipped.
            rig.client.message_arrives(f"wallcal/hallway/{topics.SCREEN_SET}", "on")
            rig.agent.run_screen_work()
            rig.screen.set_calls.clear()
        rig.client.message_arrives(f"wallcal/hallway/{topics.SCREEN_SET}", payload)
        rig.agent.run_screen_work()

        if payload == topics.SCREEN_WALL:
            assert rig.screen.set_calls == [], payload
            assert rig.screen.input_calls == 1, payload
            assert topics.is_screen_wall_payload(payload)
            assert topics.parse_screen_payload(payload) is None
        else:
            assert rig.screen.set_calls == [payload == "on"], payload
            assert topics.parse_screen_payload(payload) is (payload == "on")
            assert not topics.is_screen_wall_payload(payload)


def test_every_invalid_screen_request_in_the_contract_is_ignored(contract: dict[str, Any], rig: AgentRig) -> None:
    rig.client.broker_accepts()
    rig.agent.run_screen_work()
    rig.client.clear()

    for payload in contract["topics"][topics.SCREEN_SET]["invalid_examples"]:
        rig.client.message_arrives(f"wallcal/hallway/{topics.SCREEN_SET}", payload)
        rig.agent.run_screen_work()

        assert topics.parse_screen_payload(payload) is None, payload
        assert not topics.is_screen_wall_payload(payload), payload

    assert rig.screen.set_calls == []
    assert rig.screen.input_calls == 0
    assert rig.client.publishes == []


def test_screen_state_payloads_pass_the_schema_and_are_retained(contract: dict[str, Any], rig: AgentRig) -> None:
    rig.client.broker_accepts()
    rig.client.clear()

    for on in (False, True):
        rig.client.message_arrives(f"wallcal/hallway/{topics.SCREEN_SET}", topics.screen_payload(on))
        rig.agent.run_screen_work()

    published = [p for p in rig.client.publishes if name_of(p.topic) == topics.SCREEN_STATE]
    assert [p.payload for p in published] == ["off", "on"]
    for p in published:
        assert p.payload is not None
        assert accepts(contract, topics.SCREEN_STATE, p.payload)
        assert p.retain is contract["topics"][topics.SCREEN_STATE]["retained"]
        assert p.qos == 1
    for example in contract["topics"][topics.SCREEN_STATE]["examples"]:
        assert example in (topics.screen_payload(True), topics.screen_payload(False))


def test_every_valid_button_payload_in_the_contract_is_one_the_agent_can_make_and_no_invalid_one_is(
    contract: dict[str, Any],
) -> None:
    topic = contract["topics"][topics.BUTTON]

    for payload in topic["examples"]:
        assert topics.button_payload(payload) == payload
    for payload in topic["invalid_examples"]:
        with pytest.raises(ValueError, match="not a button gesture"):
            topics.button_payload(payload)


def test_each_gesture_the_agent_publishes_passes_the_schema_and_is_not_retained(
    contract: dict[str, Any], button_rig: AgentRig
) -> None:
    rig = button_rig
    rig.client.broker_accepts()
    rig.client.clear()

    play_every_gesture(rig)

    published = [p for p in rig.client.publishes if name_of(p.topic) == topics.BUTTON]
    assert [p.payload for p in published] == contract["topics"][topics.BUTTON]["examples"]
    for p in published:
        assert p.payload is not None
        assert accepts(contract, topics.BUTTON, p.payload)
        assert p.retain is contract["topics"][topics.BUTTON]["retained"]
        assert p.qos == 1


def test_every_valid_presence_payload_in_the_contract_is_one_the_agent_can_make(contract: dict[str, Any]) -> None:
    topic = contract["topics"][topics.PRESENCE]

    assert {topics.presence_payload(present) for present in (True, False)} == set(topic["examples"])
    for payload in topic["invalid_examples"]:
        assert payload not in (topics.presence_payload(True), topics.presence_payload(False))
        assert not accepts(contract, topics.PRESENCE, payload)


def test_each_presence_the_agent_publishes_passes_the_schema_and_is_retained(
    contract: dict[str, Any], presence_rig: AgentRig
) -> None:
    rig = presence_rig
    rig.client.broker_accepts()
    rig.client.clear()

    play_presence(rig)

    published = [p for p in rig.client.publishes if name_of(p.topic) == topics.PRESENCE]
    assert [p.payload for p in published] == contract["topics"][topics.PRESENCE]["examples"]
    for p in published:
        assert p.payload is not None
        assert accepts(contract, topics.PRESENCE, p.payload)
        assert p.retain is contract["topics"][topics.PRESENCE]["retained"]
        assert p.qos == 1


def test_every_valid_illuminance_payload_in_the_contract_is_one_the_agent_can_make(contract: dict[str, Any]) -> None:
    topic = contract["topics"][topics.ILLUMINANCE]

    for payload in topic["examples"]:
        assert topics.illuminance_payload(float(payload)) == payload
    for payload in topic["invalid_examples"]:
        assert not accepts(contract, topics.ILLUMINANCE, payload)


def test_each_reading_the_agent_publishes_passes_the_schema_and_is_not_retained(
    contract: dict[str, Any], light_rig: AgentRig
) -> None:
    rig = light_rig
    rig.client.broker_accepts()
    rig.client.clear()

    play_light(rig)

    published = [p for p in rig.client.publishes if name_of(p.topic) == topics.ILLUMINANCE]
    assert [p.payload for p in published] == ["150", "430", "12.5"]
    for p in published:
        assert p.payload is not None
        assert accepts(contract, topics.ILLUMINANCE, p.payload)
        assert p.retain is contract["topics"][topics.ILLUMINANCE]["retained"]
        assert p.qos == 1


def test_the_pi_topics_are_the_ones_under_pi(contract: dict[str, Any]) -> None:
    assert topics_where(contract, "from_pi") | topics_where(contract, "to_pi") == {
        name for name in contract["topics"] if name.startswith("pi/")
    }


@pytest.mark.parametrize("celsius", TEMPERATURES)
def test_temperature_payloads_pass_the_schema(contract: dict[str, Any], celsius: float) -> None:
    payload = topics.cpu_temperature_payload(celsius)

    assert accepts(contract, topics.CPU_TEMPERATURE, payload), payload


@pytest.mark.parametrize("lux", LUX_READINGS)
def test_illuminance_payloads_pass_the_schema(contract: dict[str, Any], lux: float) -> None:
    payload = topics.illuminance_payload(lux)

    assert accepts(contract, topics.ILLUMINANCE, payload), payload


@pytest.mark.parametrize("seconds", UPTIMES)
def test_uptime_payloads_pass_the_schema(contract: dict[str, Any], seconds: float) -> None:
    payload = topics.uptime_payload(seconds)

    assert accepts(contract, topics.UPTIME, payload), payload


@pytest.mark.parametrize("name", [topics.CPU_USAGE, topics.MEMORY_USAGE, topics.DISK_USAGE])
@pytest.mark.parametrize("percent", [-0.4, 0, 0.5, 9.5, 12.5, 99.4, 99.5, 100, 100.2])
def test_usage_payloads_pass_the_schema(contract: dict[str, Any], name: str, percent: float) -> None:
    payload = topics.percentage_payload(percent)

    assert accepts(contract, name, payload), payload


def test_online_and_offline_pass_the_availability_schema(contract: dict[str, Any]) -> None:
    assert accepts(contract, topics.AVAILABILITY, topics.ONLINE)
    assert accepts(contract, topics.AVAILABILITY, topics.OFFLINE)


def test_discovery_topics_are_contract_topics_for_this_display(contract: dict[str, Any]) -> None:
    for message in discovery_messages(
        "homeassistant",
        "hallway",
        "0.0.0",
        60,
        button=True,
        presence=True,
        light=True,
        light_report_seconds=30,
        presence_inputs=["radar", "pin"],
        presence_distance=True,
        camera=True,
        people=True,
        settings_editable=True,
        settings_camera="camera",
    ):
        config = json.loads(message.payload)
        for key in ("state_topic", "availability_topic"):
            name = contract_name_of(config[key])
            assert name in contract["topics"], f"{key} {config[key]}"
            assert contract["topics"][name]["direction"] == "from_pi"
        if "command_topic" in config:
            name = contract_name_of(config["command_topic"])
            assert contract["topics"][name]["direction"] == "to_pi", name
        assert config["payload_available"] == topics.ONLINE
        assert config["payload_not_available"] == topics.OFFLINE
        assert accepts(contract, name_of(config["availability_topic"]), config["payload_available"])
        assert accepts(contract, name_of(config["availability_topic"]), config["payload_not_available"])


def contract_name_of(topic: str, display_id: str = "hallway") -> str:
    """Like `name_of`, and `pi/presence/radar` is the contract's `pi/presence/{input_id}`."""
    name = name_of(topic, display_id)
    if name.startswith("pi/presence/") and name not in (
        topics.PRESENCE_DETAIL,
        topics.PRESENCE_DISTANCE,
        topics.PRESENCE_PEOPLE,
    ):
        return topics.PRESENCE_INPUT
    return name


def presence_detail_configs() -> dict[str, dict[str, Any]]:
    """The presence detail, distance, people and per-input entities, keyed by their object id."""
    found = {}
    for message in discovery_messages(
        "homeassistant",
        "hallway",
        "0.0.0",
        60,
        button=False,
        presence=True,
        light=False,
        light_report_seconds=30,
        presence_inputs=["radar", "pin"],
        presence_distance=True,
        people=True,
    ):
        object_id = message.topic.split("/")[-2]
        if object_id.startswith("presence_"):
            found[object_id] = json.loads(message.payload)
    return found


def test_the_presence_detail_entity_is_on_the_contracts_topic_and_reads_the_contracts_fields(
    contract: dict[str, Any],
) -> None:
    config = presence_detail_configs()["presence_detail"]
    schema = contract["topics"][topics.PRESENCE_DETAIL]["payload"]["schema"]

    assert name_of(config["state_topic"]) == topics.PRESENCE_DETAIL
    assert name_of(config["json_attributes_topic"]) == topics.PRESENCE_DETAIL
    assert contract["topics"][topics.PRESENCE_DETAIL]["direction"] == "from_pi"
    # The state template reads a field the schema has, and its longest value is cut to Home Assistant's limit.
    assert "reason" in schema["properties"]
    assert config["value_template"] == "{{ value_json.reason[:255] }}"
    for example in contract["topics"][topics.PRESENCE_DETAIL]["examples"]:
        assert json.loads(example)["reason"]


def test_the_presence_distance_entity_is_on_the_contracts_topic_and_turns_empty_into_unknown(
    contract: dict[str, Any],
) -> None:
    config = presence_detail_configs()["presence_distance"]

    assert name_of(config["state_topic"]) == topics.PRESENCE_DISTANCE
    assert config["unit_of_measurement"] == "m"
    assert "''" not in config["value_template"]
    assert "'None'" in config["value_template"]
    for example in contract["topics"][topics.PRESENCE_DISTANCE]["examples"]:
        assert accepts(contract, topics.PRESENCE_DISTANCE, example)


def test_the_people_entity_is_on_the_contracts_topic_and_is_a_whole_number(contract: dict[str, Any]) -> None:
    config = presence_detail_configs()["presence_people"]

    assert name_of(config["state_topic"]) == topics.PRESENCE_PEOPLE
    assert contract["topics"][topics.PRESENCE_PEOPLE]["retained"] is False
    assert "unit_of_measurement" not in config and "value_template" not in config
    for example in contract["topics"][topics.PRESENCE_PEOPLE]["examples"]:
        assert accepts(contract, topics.PRESENCE_PEOPLE, example)


def test_the_input_entities_are_on_the_contracts_input_topic_with_the_contracts_payloads(
    contract: dict[str, Any],
) -> None:
    found = presence_detail_configs()

    for input_id in ("radar", "pin"):
        config = found[f"presence_input_{input_id}"]
        assert config["state_topic"] == f"wallcal/hallway/pi/presence/{input_id}"
        assert contract_name_of(config["state_topic"]) == topics.PRESENCE_INPUT
        assert accepts(contract, topics.PRESENCE_INPUT, config["payload_on"])
        assert accepts(contract, topics.PRESENCE_INPUT, config["payload_off"])
        assert [config["payload_on"], config["payload_off"]] == contract["topics"][topics.PRESENCE_INPUT]["examples"][
            :2
        ]


def test_the_presence_entity_with_the_contracts_payloads(contract: dict[str, Any]) -> None:
    messages = discovery_messages(
        "homeassistant", "hallway", "0.0.0", 60, button=False, presence=True, light=False, light_report_seconds=30
    )
    config = json.loads(next(m.payload for m in messages if "/presence/" in m.topic))

    assert name_of(config["state_topic"]) == topics.PRESENCE
    assert [config["payload_on"], config["payload_off"]] == contract["topics"][topics.PRESENCE]["examples"]
    assert accepts(contract, topics.PRESENCE, config["payload_on"])
    assert accepts(contract, topics.PRESENCE, config["payload_off"])


def test_the_illuminance_entity_is_on_the_contracts_topic(contract: dict[str, Any]) -> None:
    messages = discovery_messages(
        "homeassistant", "hallway", "0.0.0", 60, button=False, presence=False, light=True, light_report_seconds=30
    )
    config = json.loads(next(m.payload for m in messages if "/illuminance/" in m.topic))

    assert name_of(config["state_topic"]) == topics.ILLUMINANCE
    assert contract["topics"][topics.ILLUMINANCE]["direction"] == "from_pi"


def test_the_button_entity_offers_the_contracts_gestures_on_the_contracts_topic(contract: dict[str, Any]) -> None:
    messages = discovery_messages(
        "homeassistant", "hallway", "0.0.0", 60, button=True, presence=False, light=False, light_report_seconds=30
    )
    config = json.loads(next(m.payload for m in messages if "/event/" in m.topic))

    assert name_of(config["state_topic"]) == topics.BUTTON
    assert config["event_types"] == contract["topics"][topics.BUTTON]["payload"]["schema"]["enum"]
    for example in contract["topics"][topics.BUTTON]["examples"]:
        assert example in config["event_types"]


def test_a_run_of_the_agent_only_publishes_what_the_contract_describes(
    contract: dict[str, Any], config: Config, make_agent: Callable[[Config], AgentRig]
) -> None:
    rig = make_agent(replace(config, sensors=SensorsConfig(button=True, presence=True, light=True)))
    rig.system.signal = -56.0
    rig.system.watchdog = WifiWatchdogStatus(actions=2, last_action="restart_networkmanager", ssid="Home")
    rig.system.cpu, rig.system.memory, rig.system.disk = 12.4, 46.2, 30.5
    rig.system.speed = DiskSpeed(0.0, 1_250_000.0)
    rig.system.power = 4.23
    rig.agent.start()
    rig.client.broker_accepts()
    rig.agent.run_screen_work()
    play_every_gesture(rig)
    play_presence(rig)
    play_light(rig)
    for celsius in TEMPERATURES:
        rig.system.temperature = celsius
        rig.system.uptime = celsius + 100
        rig.agent.publish_diagnostics()
    rig.client.connection_drops()
    rig.client.broker_accepts()
    rig.client.message_arrives("homeassistant/status", "online")
    # Settings requests: this agent can't change its settings, so each is answered with a refusal.
    for name in (topics.SETTINGS_SET, topics.AGENT_RESTART):
        for payload in [*contract["topics"][name]["examples"], "not json"]:
            rig.client.message_arrives(f"wallcal/hallway/{name}", payload)
    rig.agent.stop()

    # Several inputs, one of them an LD2420: the inputs' own states and the distance (the detail is in both runs).
    radar = RadarRig(config, rig.system, rig.screen)
    play_radar(radar)
    radar.agent.stop()

    # A camera input: its switch's state, the requests that change it and the people it counts.
    camera = CameraRig(config, rig.system, rig.screen)
    for count in (2, 0):
        camera.camera.push_people(count)
        camera.wait(1.0)
    for payload in contract["topics"][topics.CAMERA_SET]["examples"]:
        camera.client.message_arrives(f"wallcal/hallway/{topics.CAMERA_SET}", payload)
    # A snapshot for each example request, then one refused, and one for an input that isn't a camera.
    for payload in contract["topics"][topics.CAMERA_SNAPSHOT_GET]["examples"]:
        camera.client.message_arrives(f"wallcal/hallway/{topics.CAMERA_SNAPSHOT_GET}", payload)
    camera.camera.snapshot_answer = Snapshot("", None, None, None, "the camera is switched off")
    camera.client.message_arrives(f"wallcal/hallway/{topics.CAMERA_SNAPSHOT_GET}", '{"request_id":"c3"}')
    camera.client.message_arrives(f"wallcal/hallway/{topics.CAMERA_SNAPSHOT_GET}", '{"request_id":"c4","input":"door"}')
    camera.agent.stop()

    under_wallcal = [
        p
        for p in rig.client.publishes + radar.client.publishes + camera.client.publishes
        if p.topic.startswith("wallcal/")
    ]
    assert {contract_name_of(p.topic) for p in under_wallcal} == set(topics.PUBLISHED)
    for published in under_wallcal:
        name = contract_name_of(published.topic)
        assert published.payload is not None
        assert accepts(contract, name, published.payload), f"{name}: {published.payload!r}"
        assert published.retain is contract["topics"][name]["retained"], name
        assert published.qos == 1

    # Everything else is Home Assistant's discovery, retained, under its own prefix.
    discovery = [p for p in rig.client.publishes if not p.topic.startswith("wallcal/")]
    assert discovery
    assert all(p.topic.startswith("homeassistant/") and "/wallcal_pi_hallway/" in p.topic for p in discovery)
    assert all(p.retain for p in discovery)


def test_the_last_will_is_the_contracts_offline(contract: dict[str, Any], rig: AgentRig) -> None:
    will = rig.client.will

    assert will is not None
    assert name_of(will.topic) == topics.AVAILABILITY
    assert will.payload == topics.OFFLINE
    assert accepts(contract, topics.AVAILABILITY, will.payload)
    assert will.retain is contract["topics"][topics.AVAILABILITY]["retained"]
    assert will.qos == 1


# The presence detail payloads, made by the agent's own formatters from real fusion snapshots


def _evidence(
    present: bool | None, at: float, *, healthy: bool = True, blind: bool = False, distance: float | None = None
) -> Evidence:
    return Evidence(present=present, confidence=1.0, healthy=healthy, blind=blind, distance_m=distance, at=at)


def _snapshots() -> dict[str, FusionSnapshot]:
    """Fusion snapshots in the situations the detail has to describe, each made by playing evidence into a fusion."""
    found = {}

    one = PresenceFusion({"presence": 0.0})
    found["no answer yet"] = one.snapshot()
    one.update("presence", _evidence(True, 1.0))
    one.tick(1.0)
    found["one input"] = one.snapshot()

    two = PresenceFusion(
        [FusionInput(id="radar", hold=0.0, type="ld2420_uart"), FusionInput(id="pin", hold=0.0)],
        FusionSettings(mode="score"),
    )
    two.update("radar", _evidence(True, 1.0, distance=2.1))
    two.update("pin", _evidence(False, 1.0))
    two.tick(1.0)
    found["ld2420 with a distance"] = two.snapshot()
    two.update("radar", _evidence(False, 2.0))
    two.tick(2.0)
    found["ld2420 seeing nobody"] = two.snapshot()
    two.update("radar", _evidence(None, 3.0, blind=True))
    two.tick(3.0)
    found["an input blind"] = two.snapshot()

    confirm = PresenceFusion(
        [FusionInput(id="radar", hold=0.0, type="ld2420_uart"), FusionInput(id="camera", hold=0.0, type="camera")],
        FusionSettings(mode="confirm", confirm_window_s=5.0),
    )
    confirm.update("camera", _evidence(False, 0.0))
    confirm.update("radar", _evidence(True, 1.0, distance=0.35))
    confirm.tick(1.0)
    confirm.tick(7.0)
    found["confirm with a ghost"] = confirm.snapshot()

    failed = PresenceFusion([FusionInput(id="radar", hold=0.0, type="ld2420_uart")])
    failed.update("radar", _evidence(True, 1.0, distance=1.5))
    failed.tick(1.0)
    failed.update("radar", _evidence(None, 2.0, healthy=False, distance=1.5))
    failed.tick(2.0)
    found["failed"] = failed.snapshot()

    unusual = PresenceFusion({"stue-é": 0.0})
    unusual.update("stue-é", _evidence(True, 1.0))
    unusual.tick(1.0)
    found["an id that is not ascii"] = unusual.snapshot()
    return found


@pytest.mark.parametrize("situation", list(_snapshots()))
def test_the_detail_the_agent_makes_passes_the_schema(contract: dict[str, Any], situation: str) -> None:
    payload = topics.presence_detail_payload(_snapshots()[situation])

    # The id that is not ASCII is the one the contract's pattern refuses: the config would never allow it.
    assert accepts(contract, topics.PRESENCE_DETAIL, payload) is (situation != "an id that is not ascii")


def test_the_detail_says_what_the_snapshots_say() -> None:
    snapshots = _snapshots()
    parsed = {name: json.loads(topics.presence_detail_payload(snap)) for name, snap in snapshots.items()}

    assert parsed["no answer yet"]["state"] is None
    assert parsed["no answer yet"]["reason"] == "no reading yet"
    assert parsed["ld2420 with a distance"]["inputs"]["radar"]["distance_m"] == 2.1
    assert parsed["ld2420 with a distance"]["mode"] == "score"
    assert parsed["ld2420 seeing nobody"]["inputs"]["radar"]["distance_m"] is None
    assert parsed["an input blind"]["inputs"]["radar"]["present"] is None
    assert parsed["an input blind"]["inputs"]["radar"]["blind"] is True
    assert parsed["confirm with a ghost"]["inputs"]["radar"]["ghosts"] == 1
    assert parsed["failed"]["failed"] is True
    assert parsed["failed"]["inputs"]["radar"]["healthy"] is False
    assert all(reason["reason"] for reason in parsed.values())


def test_every_valid_detail_example_in_the_contract_has_the_keys_the_agent_writes(contract: dict[str, Any]) -> None:
    topic = contract["topics"][topics.PRESENCE_DETAIL]
    made = json.loads(topics.presence_detail_payload(_snapshots()["ld2420 with a distance"]))

    for example in topic["examples"]:
        parsed = json.loads(example)
        assert list(parsed) == list(made)
        # Compact, in the agent's key order, so the example is what the agent could publish for it.
        assert json.dumps(parsed, separators=(",", ":"), ensure_ascii=False) == example
    for payload in topic["invalid_examples"]:
        assert not accepts(contract, topics.PRESENCE_DETAIL, payload)


@pytest.mark.parametrize(
    "metres",
    [
        0,
        0.004,
        0.005,
        0.006,
        0.01,
        0.094,
        0.095,
        0.1,
        0.35,
        0.995,
        1.005,
        2.1,
        2.104,
        2.105,
        9.999,
        10,
        11.2,
        11.999,
        100,
    ],
)
def test_distance_payloads_pass_the_schema(contract: dict[str, Any], metres: float) -> None:
    payload = topics.presence_distance_payload(metres)

    assert accepts(contract, topics.PRESENCE_DISTANCE, payload), payload
    assert re.fullmatch(r"\d+\.\d\d", payload)
    assert abs(float(payload) - metres) <= 0.005 + 1e-9


def test_every_distance_over_a_sweep_passes_the_schema(contract: dict[str, Any]) -> None:
    for hundredths in range(0, 1200):
        for offset in (0.0, 0.0004, 0.005, 0.0049):
            metres = hundredths / 100 + offset
            assert accepts(contract, topics.PRESENCE_DISTANCE, topics.presence_distance_payload(metres)), metres


def test_nobody_in_a_zone_is_the_empty_distance_and_the_contract_allows_it(contract: dict[str, Any]) -> None:
    assert topics.presence_distance_payload(None) == ""
    assert accepts(contract, topics.PRESENCE_DISTANCE, "")


def test_every_valid_distance_example_in_the_contract_is_one_the_agent_can_make(contract: dict[str, Any]) -> None:
    topic = contract["topics"][topics.PRESENCE_DISTANCE]

    for payload in topic["examples"]:
        assert topics.presence_distance_payload(float(payload) if payload else None) == payload
    for payload in topic["invalid_examples"]:
        assert not accepts(contract, topics.PRESENCE_DISTANCE, payload)


def test_input_payloads_pass_the_schema_and_are_the_contracts_examples(contract: dict[str, Any]) -> None:
    topic = contract["topics"][topics.PRESENCE_INPUT]
    made = [topics.presence_input_payload(state) for state in (True, False, None)]

    assert made == topic["examples"]
    for payload in made:
        assert accepts(contract, topics.PRESENCE_INPUT, payload)
    for payload in topic["invalid_examples"]:
        assert not accepts(contract, topics.PRESENCE_INPUT, payload)


def test_the_people_examples_are_whole_numbers_and_the_invalid_ones_are_not(contract: dict[str, Any]) -> None:
    topic = contract["topics"][topics.PRESENCE_PEOPLE]

    for payload in topic["examples"]:
        assert accepts(contract, topics.PRESENCE_PEOPLE, payload)
        assert str(int(payload)) == payload
        assert topics.presence_people_payload(int(payload)) == payload
    for payload in topic["invalid_examples"]:
        assert not accepts(contract, topics.PRESENCE_PEOPLE, payload)


def test_the_camera_switch_topics_are_described_the_way_the_agent_uses_them(contract: dict[str, Any]) -> None:
    switch = contract["topics"][topics.CAMERA_SET]
    state = contract["topics"][topics.CAMERA_STATE]

    assert switch["direction"] == "to_pi"
    assert switch["retained"] is False
    assert state["direction"] == "from_pi"
    assert state["retained"] is topics.PUBLISHED[topics.CAMERA_STATE] is True
    assert topics.CAMERA_SET in topics.SUBSCRIBED
    assert {topics.camera_payload(on) for on in (True, False)} == set(switch["examples"]) == set(state["examples"])
    for payload in switch["examples"]:
        assert topics.parse_camera_payload(payload) is (payload == "ON")
    for topic in (topics.CAMERA_SET, topics.CAMERA_STATE):
        for payload in contract["topics"][topic]["invalid_examples"]:
            assert topics.parse_camera_payload(payload) is None, payload
            assert not accepts(contract, topic, payload)


def test_the_kiosk_switch_topic_is_described_the_way_the_agent_uses_it(contract: dict[str, Any]) -> None:
    switch = contract["topics"][topics.KIOSK_SET]

    assert switch["direction"] == "to_pi"
    assert switch["retained"] is False
    assert topics.KIOSK_SET in topics.SUBSCRIBED
    assert set(switch["examples"]) == set(topics.KIOSK_MODES) == set(switch["payload"]["schema"]["enum"])
    for payload in switch["examples"]:
        assert topics.parse_kiosk_payload(payload) == payload
    for payload in switch["invalid_examples"]:
        assert topics.parse_kiosk_payload(payload) is None, payload
        assert not accepts(contract, topics.KIOSK_SET, payload)


def test_every_valid_kiosk_request_in_the_contract_is_handed_on_and_every_invalid_one_ignored(
    contract: dict[str, Any], rig: AgentRig, kiosk_request: Path
) -> None:
    kiosk_request.parent.mkdir()
    rig.client.broker_accepts()
    topic = f"wallcal/hallway/{topics.KIOSK_SET}"

    for payload in contract["topics"][topics.KIOSK_SET]["examples"]:
        rig.client.message_arrives(topic, payload)
        assert kiosk_request.read_text() == payload + "\n"
    kiosk_request.unlink()
    for payload in contract["topics"][topics.KIOSK_SET]["invalid_examples"]:
        rig.client.message_arrives(topic, payload)

    assert not kiosk_request.exists()


def test_every_valid_camera_request_in_the_contract_is_applied_and_every_invalid_one_ignored(
    contract: dict[str, Any], config: Config, system: FakeSystemInfo, screen: FakeScreen
) -> None:
    camera_rig = CameraRig(config, system, screen)
    topic = f"wallcal/hallway/{topics.CAMERA_SET}"

    for payload in contract["topics"][topics.CAMERA_SET]["examples"]:
        camera_rig.client.message_arrives(topic, payload)
        assert camera_rig.camera.switch_calls[-1] is (payload == "ON")
    camera_rig.client.clear()
    calls = list(camera_rig.camera.switch_calls)
    for payload in contract["topics"][topics.CAMERA_SET]["invalid_examples"]:
        camera_rig.client.message_arrives(topic, payload)

    assert camera_rig.camera.switch_calls == calls
    assert camera_rig.client.publishes == []


def test_each_camera_state_the_agent_publishes_passes_the_schema_and_is_retained(
    contract: dict[str, Any], config: Config, system: FakeSystemInfo, screen: FakeScreen
) -> None:
    camera_rig = CameraRig(config, system, screen)
    camera_rig.client.message_arrives(f"wallcal/hallway/{topics.CAMERA_SET}", "OFF")
    camera_rig.client.message_arrives(f"wallcal/hallway/{topics.CAMERA_SET}", "ON")

    published = [p for p in camera_rig.client.publishes if p.topic == f"wallcal/hallway/{topics.CAMERA_STATE}"]

    assert [p.payload for p in published] == ["ON", "OFF", "ON"]
    for p in published:
        assert p.payload is not None
        assert accepts(contract, topics.CAMERA_STATE, p.payload)
        assert p.retain is contract["topics"][topics.CAMERA_STATE]["retained"]
        assert p.qos == 1


def test_the_camera_switch_entity_is_on_the_contracts_topics_with_the_contracts_payloads(
    contract: dict[str, Any],
) -> None:
    config = {m.topic: json.loads(m.payload) for m in camera_messages() if m.payload}[
        "homeassistant/switch/wallcal_pi_hallway/camera/config"
    ]

    assert name_of(config["command_topic"]) == topics.CAMERA_SET
    assert name_of(config["state_topic"]) == topics.CAMERA_STATE
    assert config["payload_on"] in contract["topics"][topics.CAMERA_SET]["examples"]
    assert config["payload_off"] in contract["topics"][topics.CAMERA_SET]["examples"]
    assert config["payload_on"] != config["payload_off"]
    assert accepts(contract, topics.CAMERA_STATE, config["payload_on"])
    assert accepts(contract, topics.CAMERA_STATE, config["payload_off"])


def camera_messages() -> list[Any]:
    return discovery_messages(
        "homeassistant",
        "hallway",
        "1.0",
        60,
        button=False,
        presence=True,
        light=False,
        light_report_seconds=30,
        camera=True,
    )


def test_a_camera_input_in_the_detail_has_off_and_the_schema_takes_it(contract: dict[str, Any]) -> None:
    fusion = PresenceFusion(
        [FusionInput(id="camera", hold=0.0, type="camera"), FusionInput(id="pin", hold=0.0)],
        FusionSettings(mode="any"),
    )
    fusion.update("camera", Evidence(present=None, confidence=0.0, healthy=True, at=1.0, blind=True, off=True))
    fusion.update("pin", Evidence(present=False, confidence=1.0, healthy=True, at=1.0))
    payload = topics.presence_detail_payload(fusion.snapshot())

    assert accepts(contract, topics.PRESENCE_DETAIL, payload)
    inputs = json.loads(payload)["inputs"]
    assert inputs["camera"]["off"] is True
    assert "off" not in inputs["pin"]


def test_the_screen_backend_and_route_topics_are_described(contract: dict[str, Any]) -> None:
    backend = contract["topics"][topics.SCREEN_BACKEND]
    route = contract["topics"][topics.SCREEN_ROUTE]

    assert (backend["direction"], backend["retained"]) == ("from_pi", True)
    assert (route["direction"], route["retained"]) == ("to_pi", True)
    assert backend["payload"]["schema"]["enum"] == list(topics.SCREEN_BACKENDS)
    for payload in backend["examples"]:
        assert topics.screen_backend_payload(payload) == payload
    for payload in route["examples"]:
        assert topics.parse_route_payload(payload) == payload
    for payload in route["invalid_examples"]:
        assert topics.parse_route_payload(payload) is None, payload


@pytest.mark.parametrize("count", [0, 1, 12, 10**6])
def test_wifi_watchdog_actions_payloads_match_the_contract(contract: dict[str, Any], count: int) -> None:
    validator = Draft202012Validator(contract["topics"]["pi/wifi_watchdog_actions"]["payload"]["schema"])
    assert validator.is_valid(topics.wifi_watchdog_actions_payload(count))


def test_wifi_watchdog_steps_are_the_contracts(contract: dict[str, Any]) -> None:
    schema = contract["topics"]["pi/wifi_watchdog_last_action"]["payload"]["schema"]
    assert schema["enum"] == list(topics.WIFI_WATCHDOG_STEPS)


@pytest.mark.parametrize("ssid", ["Home", "Home-5G", "x" * 32])
def test_wifi_ssid_payloads_match_the_contract(contract: dict[str, Any], ssid: str) -> None:
    validator = Draft202012Validator(contract["topics"]["pi/wifi_ssid"]["payload"]["schema"])
    assert validator.is_valid(topics.wifi_ssid_payload(ssid))


def test_every_example_timetable_is_read_and_no_invalid_one_is(contract: dict[str, Any]) -> None:
    topic = contract["topics"][topics.SCREEN_SCHEDULE]

    assert topic["direction"] == "to_pi"
    assert topic["retained"] is True
    for payload in topic["examples"]:
        assert topics.parse_screen_schedule_payload(payload) is not None, payload
    for payload in topic["invalid_examples"]:
        assert topics.parse_screen_schedule_payload(payload) is None, payload


def test_every_example_of_an_ignored_camera_is_read_and_no_invalid_one_is(contract: dict[str, Any]) -> None:
    topic = contract["topics"][topics.CAMERA_IGNORED]

    assert topic["direction"] == "to_pi"
    assert topic["retained"] is True
    for payload in topic["examples"]:
        assert topics.parse_camera_ignored_payload(payload) is not None, payload
    for payload in topic["invalid_examples"]:
        assert topics.parse_camera_ignored_payload(payload) is None, payload
