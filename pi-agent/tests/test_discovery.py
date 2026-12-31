import json
from typing import Any

import pytest

from wallcal_agent import __version__
from wallcal_agent.discovery import BIRTH_ONLINE, DiscoveryMessage, birth_topic, discovery_messages

BUTTON_TOPIC = "homeassistant/event/wallcal_pi_hallway/button/config"
PRESENCE_TOPIC = "homeassistant/binary_sensor/wallcal_pi_hallway/presence/config"
ILLUMINANCE_TOPIC = "homeassistant/sensor/wallcal_pi_hallway/illuminance/config"
DETAIL_TOPIC = "homeassistant/sensor/wallcal_pi_hallway/presence_detail/config"
DISTANCE_TOPIC = "homeassistant/sensor/wallcal_pi_hallway/presence_distance/config"
CAMERA_TOPIC = "homeassistant/switch/wallcal_pi_hallway/camera/config"
PEOPLE_TOPIC = "homeassistant/sensor/wallcal_pi_hallway/presence_people/config"
CAMERA_LIGHT_TOPIC = "homeassistant/switch/wallcal_pi_hallway/camera_light/config"
SCALE_TOPIC = "homeassistant/number/wallcal_pi_hallway/camera_light_scale/config"
FALLBACK_TOPIC = "homeassistant/switch/wallcal_pi_hallway/fallback/config"
RADAR_TOPIC = "homeassistant/binary_sensor/wallcal_pi_hallway/presence_input_radar/config"
PIN_TOPIC = "homeassistant/binary_sensor/wallcal_pi_hallway/presence_input_pin/config"
# What the entities that do not depend on the extra presence parameters are, in order, when presence is on.
BASE_TOPICS = [
    BUTTON_TOPIC,
    PRESENCE_TOPIC,
    ILLUMINANCE_TOPIC,
    DETAIL_TOPIC,
    DISTANCE_TOPIC,
    CAMERA_TOPIC,
    PEOPLE_TOPIC,
    CAMERA_LIGHT_TOPIC,
    SCALE_TOPIC,
    FALLBACK_TOPIC,
]
DIAGNOSTIC_TOPICS = [
    "homeassistant/sensor/wallcal_pi_hallway/cpu_temperature/config",
    "homeassistant/sensor/wallcal_pi_hallway/uptime/config",
    "homeassistant/sensor/wallcal_pi_hallway/cpu_usage/config",
    "homeassistant/sensor/wallcal_pi_hallway/memory_usage/config",
    "homeassistant/sensor/wallcal_pi_hallway/disk_usage/config",
    "homeassistant/sensor/wallcal_pi_hallway/disk_read/config",
    "homeassistant/sensor/wallcal_pi_hallway/disk_write/config",
    "homeassistant/sensor/wallcal_pi_hallway/power_estimate/config",
    "homeassistant/sensor/wallcal_pi_hallway/wifi_signal/config",
    "homeassistant/sensor/wallcal_pi_hallway/connected_at/config",
    "homeassistant/sensor/wallcal_pi_hallway/reconnects/config",
    "homeassistant/sensor/wallcal_pi_hallway/wifi_ssid/config",
    "homeassistant/sensor/wallcal_pi_hallway/wifi_watchdog_actions/config",
    "homeassistant/sensor/wallcal_pi_hallway/wifi_watchdog_last_action/config",
    "homeassistant/binary_sensor/wallcal_pi_hallway/panel_power/config",
]
# How many there are: the sensors' own entities come after them.
D = len(DIAGNOSTIC_TOPICS)
# The connection's two are sent once per connect and retained, so they don't expire; the other sensors do.
NEVER_EXPIRE = {
    "homeassistant/sensor/wallcal_pi_hallway/connected_at/config",
    "homeassistant/sensor/wallcal_pi_hallway/reconnects/config",
}


def messages(**overrides: Any) -> list[DiscoveryMessage]:
    arguments: dict[str, Any] = {
        "prefix": "homeassistant",
        "display_id": "hallway",
        "version": "1.2.3",
        "diagnostics_interval": 60,
        "button": True,
        "presence": True,
        "light": True,
        "light_report_seconds": 30,
    }
    arguments.update(overrides)
    return discovery_messages(**arguments)


def configs(**overrides: Any) -> dict[str, dict[str, Any]]:
    """The configs for a display, keyed by topic, with the payloads parsed. A removed entity (an empty payload) is
    left out: see `test_without_a_button_...`, `test_without_presence_...` and `test_without_a_light_sensor_...` for
    those."""
    return {m.topic: json.loads(m.payload) for m in messages(**overrides) if m.payload != ""}


def test_topics_and_order() -> None:
    assert list(configs()) == [*DIAGNOSTIC_TOPICS, BUTTON_TOPIC, PRESENCE_TOPIC, ILLUMINANCE_TOPIC, DETAIL_TOPIC]
    assert [m.topic for m in messages()] == [*DIAGNOSTIC_TOPICS, *BASE_TOPICS]
    # The distance and the inputs come with the parameters that ask for them, in that order.
    full = configs(presence_inputs=["radar", "pin"], presence_distance=True, camera=True, people=True)
    assert list(full) == [
        *DIAGNOSTIC_TOPICS,
        BUTTON_TOPIC,
        PRESENCE_TOPIC,
        ILLUMINANCE_TOPIC,
        DETAIL_TOPIC,
        DISTANCE_TOPIC,
        CAMERA_TOPIC,
        PEOPLE_TOPIC,
        RADAR_TOPIC,
        PIN_TOPIC,
    ]


def test_the_prefix_and_display_id_are_used() -> None:
    topics = list(configs(prefix="ha/custom", display_id="living-room"))

    assert topics[0] == "ha/custom/sensor/wallcal_pi_living-room/cpu_temperature/config"


def test_cpu_temperature_config() -> None:
    config = configs()["homeassistant/sensor/wallcal_pi_hallway/cpu_temperature/config"]

    assert config["name"] == "CPU temperature"
    assert config["unique_id"] == "wallcal_pi_hallway_cpu_temperature"
    assert config["state_topic"] == "wallcal/hallway/pi/cpu_temperature"
    assert config["device_class"] == "temperature"
    assert config["unit_of_measurement"] == "°C"
    assert config["state_class"] == "measurement"
    assert config["suggested_display_precision"] == 1


def test_uptime_config() -> None:
    config = configs()["homeassistant/sensor/wallcal_pi_hallway/uptime/config"]

    assert config["name"] == "Uptime"
    assert config["unique_id"] == "wallcal_pi_hallway_uptime"
    assert config["state_topic"] == "wallcal/hallway/pi/uptime"
    assert config["device_class"] == "duration"
    assert config["unit_of_measurement"] == "s"
    assert config["icon"] == "mdi:timer-outline"


@pytest.mark.parametrize(
    ("object_id", "name"),
    [("cpu_usage", "CPU usage"), ("memory_usage", "Memory usage"), ("disk_usage", "Disk usage")],
)
def test_usage_configs(object_id: str, name: str) -> None:
    config = configs()[f"homeassistant/sensor/wallcal_pi_hallway/{object_id}/config"]

    assert config["name"] == name
    assert config["unique_id"] == f"wallcal_pi_hallway_{object_id}"
    assert config["state_topic"] == f"wallcal/hallway/pi/{object_id}"
    assert config["unit_of_measurement"] == "%"
    assert config["state_class"] == "measurement"
    assert config["entity_category"] == "diagnostic"
    assert "expire_after" in config


@pytest.mark.parametrize(("object_id", "name"), [("disk_read", "Disk read speed"), ("disk_write", "Disk write speed")])
def test_disk_speed_configs(object_id: str, name: str) -> None:
    config = configs()[f"homeassistant/sensor/wallcal_pi_hallway/{object_id}/config"]

    assert config["name"] == name
    assert config["state_topic"] == f"wallcal/hallway/pi/{object_id}"
    assert config["device_class"] == "data_rate"
    assert config["unit_of_measurement"] == "kB/s"
    assert config["state_class"] == "measurement"
    assert config["entity_category"] == "diagnostic"
    assert "expire_after" in config


def test_estimated_power_config() -> None:
    config = configs()["homeassistant/sensor/wallcal_pi_hallway/power_estimate/config"]

    assert config["name"] == "Estimated power"
    assert config["state_topic"] == "wallcal/hallway/pi/power_estimate"
    assert config["device_class"] == "power"
    assert config["unit_of_measurement"] == "W"
    assert config["state_class"] == "measurement"
    assert config["entity_category"] == "diagnostic"
    assert "expire_after" in config


def test_wifi_signal_config() -> None:
    config = configs()["homeassistant/sensor/wallcal_pi_hallway/wifi_signal/config"]

    assert config["name"] == "Wi-Fi signal"
    assert config["unique_id"] == "wallcal_pi_hallway_wifi_signal"
    assert config["state_topic"] == "wallcal/hallway/pi/wifi_signal"
    assert config["device_class"] == "signal_strength"
    assert config["unit_of_measurement"] == "dBm"
    assert config["state_class"] == "measurement"
    assert config["entity_category"] == "diagnostic"
    # A measurement, so it goes unavailable when the readings stop, like the CPU temperature.
    assert "expire_after" in config


def test_connection_configs() -> None:
    connected = configs()["homeassistant/sensor/wallcal_pi_hallway/connected_at/config"]
    reconnects = configs()["homeassistant/sensor/wallcal_pi_hallway/reconnects/config"]

    assert connected["name"] == "Last connected"
    assert connected["state_topic"] == "wallcal/hallway/pi/connected_at"
    assert connected["device_class"] == "timestamp"
    assert reconnects["name"] == "Reconnects"
    assert reconnects["state_topic"] == "wallcal/hallway/pi/reconnects"
    assert reconnects["state_class"] == "total_increasing"
    # Retained, and only sent on a connect, so they must not expire between connects.
    for config in (connected, reconnects):
        assert "expire_after" not in config
        assert config["entity_category"] == "diagnostic"


def test_wifi_network_config() -> None:
    config = configs()["homeassistant/sensor/wallcal_pi_hallway/wifi_ssid/config"]

    assert config["name"] == "Wi-Fi network"
    assert config["state_topic"] == "wallcal/hallway/pi/wifi_ssid"
    assert config["entity_category"] == "diagnostic"
    assert "expire_after" in config
    assert "state_class" not in config


def test_wifi_watchdog_configs() -> None:
    actions = configs()["homeassistant/sensor/wallcal_pi_hallway/wifi_watchdog_actions/config"]
    last = configs()["homeassistant/sensor/wallcal_pi_hallway/wifi_watchdog_last_action/config"]

    assert actions["name"] == "Wi-Fi watchdog actions"
    assert actions["state_topic"] == "wallcal/hallway/pi/wifi_watchdog_actions"
    assert actions["state_class"] == "total_increasing"
    assert last["name"] == "Wi-Fi watchdog last action"
    assert last["state_topic"] == "wallcal/hallway/pi/wifi_watchdog_last_action"
    assert last["device_class"] == "enum"
    assert last["options"] == ["none", "reconnect", "restart_networkmanager", "reload_driver", "reboot"]
    # Sent with the diagnostics, so they go unavailable when the readings stop, like the Wi-Fi signal.
    for config in (actions, last):
        assert "expire_after" in config
        assert config["entity_category"] == "diagnostic"


def test_panel_power_config() -> None:
    config = configs()["homeassistant/binary_sensor/wallcal_pi_hallway/panel_power/config"]

    assert config["name"] == "Panel power"
    assert config["unique_id"] == "wallcal_pi_hallway_panel_power"
    assert config["state_topic"] == "wallcal/hallway/pi/screen/state"
    assert config["device_class"] == "power"
    assert config["payload_on"] == "on"
    assert config["payload_off"] == "off"
    # Retained state that may not change for days, so it must not expire.
    assert "expire_after" not in config


def test_button_config() -> None:
    config = configs()[BUTTON_TOPIC]

    assert config["name"] == "Button"
    assert config["unique_id"] == "wallcal_pi_hallway_button"
    assert config["state_topic"] == "wallcal/hallway/pi/button"
    assert config["event_types"] == ["single", "double", "long"]
    assert config["device_class"] == "button"
    assert config["icon"] == "mdi:gesture-tap-button"
    # Home Assistant wants JSON with an event_type, and the contract's payload is the bare word.
    assert config["value_template"] == "{{ {'event_type': value} | tojson }}"
    # An event is not a reading that goes stale, and the button is something to put on a dashboard.
    assert "expire_after" not in config
    assert "entity_category" not in config


def test_the_button_event_types_are_the_contracts_gestures(contract: dict[str, Any]) -> None:
    assert configs()[BUTTON_TOPIC]["event_types"] == contract["topics"]["pi/button"]["payload"]["schema"]["enum"]


def test_presence_config() -> None:
    config = configs()[PRESENCE_TOPIC]

    assert config["name"] == "Presence"
    assert config["unique_id"] == "wallcal_pi_hallway_presence"
    assert config["state_topic"] == "wallcal/hallway/pi/presence"
    assert config["device_class"] == "occupancy"
    assert config["payload_on"] == "ON"
    assert config["payload_off"] == "OFF"
    # Retained state that stays the same for days in an empty room, so it must not expire. It is something to put on
    # a dashboard or use in an automation, so it is not diagnostic.
    assert "expire_after" not in config
    assert "entity_category" not in config


def test_the_presence_payloads_are_the_contracts(contract: dict[str, Any]) -> None:
    config = configs()[PRESENCE_TOPIC]

    assert [config["payload_on"], config["payload_off"]] == contract["topics"]["pi/presence"]["payload"]["schema"][
        "enum"
    ]


def test_illuminance_config() -> None:
    config = configs()[ILLUMINANCE_TOPIC]

    assert config["name"] == "Illuminance"
    assert config["unique_id"] == "wallcal_pi_hallway_illuminance"
    assert config["state_topic"] == "wallcal/hallway/pi/illuminance"
    assert config["device_class"] == "illuminance"
    assert config["unit_of_measurement"] == "lx"
    assert config["state_class"] == "measurement"
    # Something to put on a dashboard or use in an automation, so it is not diagnostic.
    assert "entity_category" not in config


@pytest.mark.parametrize(("report_seconds", "expiry"), [(5, 15), (30, 90), (3600, 10800)])
def test_illuminance_expires_after_three_report_intervals_not_three_diagnostics_intervals(
    report_seconds: int, expiry: int
) -> None:
    config = configs(diagnostics_interval=60, light_report_seconds=report_seconds)[ILLUMINANCE_TOPIC]

    assert config["expire_after"] == expiry


def test_without_a_button_the_entity_is_removed_with_an_empty_retained_message() -> None:
    sent = messages(button=False)

    assert [m.topic for m in sent] == [*DIAGNOSTIC_TOPICS, *BASE_TOPICS]
    assert sent[D].payload == ""
    # Everything else is exactly what it is with a button.
    assert sent[:D] == messages()[:D]
    assert sent[D + 1 :] == messages()[D + 1 :]


def test_without_presence_the_entity_is_removed_with_an_empty_retained_message() -> None:
    sent = messages(presence=False)

    assert [m.topic for m in sent] == [*DIAGNOSTIC_TOPICS, *BASE_TOPICS]
    assert sent[D + 1].payload == ""
    assert sent[: D + 1] == messages()[: D + 1]
    assert sent[D + 2 : D + 3] == messages()[D + 2 : D + 3]
    # The detail, the distance, the camera's switch and its people go with presence, and so does every input's entity.
    assert [m.payload for m in sent[D + 3 :]] == ["", "", "", "", "", "", ""]
    with_inputs = messages(
        presence=False, presence_inputs=["radar", "pin"], presence_distance=True, camera=True, people=True
    )
    assert [m.topic for m in with_inputs[D + 10 :]] == []
    assert [m.payload for m in with_inputs[D + 3 :]] == ["", "", "", "", "", "", ""]


def test_without_a_light_sensor_the_entity_is_removed_with_an_empty_retained_message() -> None:
    sent = messages(light=False)

    assert [m.topic for m in sent] == [*DIAGNOSTIC_TOPICS, *BASE_TOPICS]
    assert sent[D + 2].payload == ""
    assert sent[: D + 2] == messages()[: D + 2]
    assert sent[D + 3 :] == messages()[D + 3 :]


def test_without_any_sensor_all_three_are_removed_and_the_diagnostics_stay() -> None:
    sent = messages(button=False, presence=False, light=False)

    assert [m.payload for m in sent[D:]] == [""] * 10
    assert sent[:D] == messages()[:D]


def test_the_entities_are_removed_from_the_right_place_for_the_prefix_and_display() -> None:
    sent = messages(prefix="ha/custom", display_id="den", button=False, presence=False, light=False)

    assert sent[-10:] == [
        DiscoveryMessage("ha/custom/event/wallcal_pi_den/button/config", ""),
        DiscoveryMessage("ha/custom/binary_sensor/wallcal_pi_den/presence/config", ""),
        DiscoveryMessage("ha/custom/sensor/wallcal_pi_den/illuminance/config", ""),
        DiscoveryMessage("ha/custom/sensor/wallcal_pi_den/presence_detail/config", ""),
        DiscoveryMessage("ha/custom/sensor/wallcal_pi_den/presence_distance/config", ""),
        DiscoveryMessage("ha/custom/switch/wallcal_pi_den/camera/config", ""),
        DiscoveryMessage("ha/custom/sensor/wallcal_pi_den/presence_people/config", ""),
        DiscoveryMessage("ha/custom/switch/wallcal_pi_den/camera_light/config", ""),
        DiscoveryMessage("ha/custom/number/wallcal_pi_den/camera_light_scale/config", ""),
        DiscoveryMessage("ha/custom/switch/wallcal_pi_den/fallback/config", ""),
    ]


@pytest.mark.parametrize(
    "topic",
    [*DIAGNOSTIC_TOPICS, BUTTON_TOPIC, PRESENCE_TOPIC, ILLUMINANCE_TOPIC, DETAIL_TOPIC, DISTANCE_TOPIC, RADAR_TOPIC],
)
def test_what_every_config_shares(topic: str) -> None:
    config = configs(presence_inputs=["radar", "pin"], presence_distance=True)[topic]

    assert config["availability_topic"] == "wallcal/hallway/pi/availability"
    assert config["payload_available"] == "online"
    assert config["payload_not_available"] == "offline"
    assert config["qos"] == 1
    assert config["device"] == {
        "identifiers": ["wallcal_pi_hallway"],
        "name": "Wall Calendar Pi",
        "manufacturer": "Wall Display",
        "model": "Pi agent",
        "sw_version": "1.2.3",
    }
    assert config["origin"] == {
        "name": "Wall Calendar Pi agent",
        "sw_version": "1.2.3",
        "url": "https://github.com/kallb123/wall-display",
    }


@pytest.mark.parametrize(("interval", "expiry"), [(5, 15), (60, 180), (300, 900)])
def test_diagnostic_sensor_values_expire_after_three_intervals(interval: int, expiry: int) -> None:
    for topic, config in configs(diagnostics_interval=interval).items():
        if topic in DIAGNOSTIC_TOPICS and "/sensor/" in topic and topic not in NEVER_EXPIRE:
            assert config["expire_after"] == expiry


def test_unique_ids_differ_between_entities_and_displays() -> None:
    ids = [c["unique_id"] for c in configs().values()] + [
        c["unique_id"] for c in configs(display_id="kitchen").values()
    ]

    assert len(set(ids)) == len(ids)


def test_all_entities_share_one_device_per_display() -> None:
    devices = {json.dumps(c["device"]) for c in configs().values()}

    assert len(devices) == 1


@pytest.mark.parametrize("topic", DIAGNOSTIC_TOPICS)
def test_the_diagnostics_are_diagnostic(topic: str) -> None:
    assert configs()[topic]["entity_category"] == "diagnostic"


def test_the_degree_sign_is_sent_as_it_is() -> None:
    message = discovery_messages(
        "homeassistant", "hallway", __version__, 60, button=True, presence=True, light=True, light_report_seconds=30
    )[0]

    assert "°C" in message.payload


def test_birth_topic() -> None:
    assert birth_topic("homeassistant") == "homeassistant/status"
    assert birth_topic("ha/custom") == "ha/custom/status"
    assert BIRTH_ONLINE == "online"


# The presence detail, distance and per-input entities


def test_presence_detail_config() -> None:
    config = configs()[DETAIL_TOPIC]

    assert config["name"] == "Presence detail"
    assert config["unique_id"] == "wallcal_pi_hallway_presence_detail"
    assert config["state_topic"] == "wallcal/hallway/pi/presence/detail"
    assert config["json_attributes_topic"] == "wallcal/hallway/pi/presence/detail"
    assert config["value_template"] == "{{ value_json.reason[:255] }}"
    assert config["icon"] == "mdi:account-search"
    assert config["entity_category"] == "diagnostic"
    # Published at least every 30 s, and three of those missed is unavailable.
    assert config["expire_after"] == 90


def test_the_detail_expiry_does_not_depend_on_the_diagnostics_interval() -> None:
    assert configs(diagnostics_interval=300)[DETAIL_TOPIC]["expire_after"] == 90


def test_presence_distance_config() -> None:
    config = configs(presence_distance=True)[DISTANCE_TOPIC]

    assert config["name"] == "Presence distance"
    assert config["unique_id"] == "wallcal_pi_hallway_presence_distance"
    assert config["state_topic"] == "wallcal/hallway/pi/presence/distance"
    assert config["device_class"] == "distance"
    assert config["unit_of_measurement"] == "m"
    assert config["state_class"] == "measurement"
    assert config["suggested_display_precision"] == 2
    # An empty payload is nobody in a zone, which is unknown and not a number.
    assert config["value_template"] == "{{ value if value else 'None' }}"
    assert "entity_category" not in config
    # Published when it moves, and can stay put for as long as someone sits still, so it does not expire.
    assert "expire_after" not in config


def test_without_a_distance_the_entity_is_removed_with_an_empty_retained_message() -> None:
    sent = {m.topic: m.payload for m in messages(presence_distance=False)}
    assert sent[DISTANCE_TOPIC] == ""
    assert sent[DETAIL_TOPIC] != ""


def test_presence_input_config() -> None:
    configs_ = configs(presence_inputs=["radar", "pin"])
    config = configs_[RADAR_TOPIC]

    assert config["name"] == "Presence radar"
    assert config["unique_id"] == "wallcal_pi_hallway_presence_input_radar"
    assert config["state_topic"] == "wallcal/hallway/pi/presence/radar"
    assert config["device_class"] == "occupancy"
    assert config["payload_on"] == "ON"
    assert config["payload_off"] == "OFF"
    assert config["value_template"] == "{{ value if value else 'None' }}"
    assert config["entity_category"] == "diagnostic"
    assert "expire_after" not in config
    assert configs_[PIN_TOPIC]["state_topic"] == "wallcal/hallway/pi/presence/pin"


def test_input_entities_are_only_emitted_for_the_ids_given() -> None:
    assert RADAR_TOPIC not in configs()
    assert RADAR_TOPIC not in configs(presence_inputs=["pin"])
    assert [m.topic for m in messages(presence_inputs=["pin"])][-1] == PIN_TOPIC
    assert [m.topic for m in messages(presence_inputs=["radar"])].count(PIN_TOPIC) == 0


def test_the_old_call_without_the_new_parameters_still_works() -> None:
    sent = discovery_messages(
        "homeassistant", "hallway", "1.2.3", 60, button=True, presence=True, light=True, light_report_seconds=30
    )
    assert sent == messages()


def test_a_second_display_has_its_own_entities() -> None:
    other = configs(display_id="den", presence_inputs=["radar"], presence_distance=True)
    assert other["homeassistant/binary_sensor/wallcal_pi_den/presence_input_radar/config"]["state_topic"] == (
        "wallcal/den/pi/presence/radar"
    )


def test_camera_config() -> None:
    config = configs(camera=True)[CAMERA_TOPIC]

    assert config["name"] == "Camera"
    assert config["unique_id"] == "wallcal_pi_hallway_camera"
    assert config["command_topic"] == "wallcal/hallway/pi/camera/set"
    assert config["state_topic"] == "wallcal/hallway/pi/camera/state"
    assert config["payload_on"] == "ON"
    assert config["payload_off"] == "OFF"
    assert config["icon"] == "mdi:cctv"
    assert config["availability_topic"] == "wallcal/hallway/pi/availability"
    # Retained state that can stay put for months, so it does not expire; it is a control, so it is not diagnostic.
    assert "expire_after" not in config
    assert "entity_category" not in config
    assert config["qos"] == 1


def test_the_camera_switch_is_a_switch_entity_after_the_distance_and_before_the_inputs() -> None:
    sent = messages(presence_inputs=["radar", "pin"], presence_distance=True, camera=True)
    topics_in_order = [m.topic for m in sent]

    assert topics_in_order.index(DISTANCE_TOPIC) + 1 == topics_in_order.index(CAMERA_TOPIC)
    assert topics_in_order.index(CAMERA_TOPIC) < topics_in_order.index(RADAR_TOPIC)


def test_without_a_camera_the_switch_is_removed_with_an_empty_retained_message() -> None:
    assert DiscoveryMessage(CAMERA_TOPIC, "") in messages()
    assert CAMERA_TOPIC not in configs()
    assert CAMERA_TOPIC in configs(camera=True)


def test_without_presence_the_camera_switch_is_removed_even_with_a_camera() -> None:
    assert DiscoveryMessage(CAMERA_TOPIC, "") in messages(presence=False, camera=True)


def test_people_in_view_config() -> None:
    config = configs(people=True)[PEOPLE_TOPIC]

    assert config["name"] == "People in view"
    assert config["unique_id"] == "wallcal_pi_hallway_presence_people"
    assert config["state_topic"] == "wallcal/hallway/pi/presence/people"
    assert config["state_class"] == "measurement"
    assert config["icon"] == "mdi:account-group"
    assert config["availability_topic"] == "wallcal/hallway/pi/availability"
    assert config["qos"] == 1
    # A whole number with no unit, and never empty, so no template and no device class.
    assert "unit_of_measurement" not in config
    assert "device_class" not in config
    assert "value_template" not in config
    # Published when it changes and can stay put while someone sits still, so it does not expire; it is not diagnostic.
    assert "expire_after" not in config
    assert "entity_category" not in config


def test_people_in_view_is_a_sensor_after_the_camera_switch_and_before_the_inputs() -> None:
    sent = messages(presence_inputs=["radar", "pin"], presence_distance=True, camera=True, people=True)
    topics_in_order = [m.topic for m in sent]

    assert topics_in_order.index(CAMERA_TOPIC) + 1 == topics_in_order.index(PEOPLE_TOPIC)
    assert topics_in_order.index(PEOPLE_TOPIC) + 4 == topics_in_order.index(RADAR_TOPIC)


def test_without_person_detection_the_people_sensor_is_removed_with_an_empty_retained_message() -> None:
    assert DiscoveryMessage(PEOPLE_TOPIC, "") in messages()
    assert PEOPLE_TOPIC not in configs()
    # A camera on its own does not count people: that is the person detector's setting.
    assert PEOPLE_TOPIC not in configs(camera=True)
    assert PEOPLE_TOPIC in configs(camera=True, people=True)


def test_without_presence_the_people_sensor_is_removed_even_with_person_detection() -> None:
    assert DiscoveryMessage(PEOPLE_TOPIC, "") in messages(presence=False, camera=True, people=True)


# --- The settings entities (issue 219) ---


def test_the_settings_entities_are_only_there_when_the_settings_can_be_changed() -> None:
    assert {CAMERA_LIGHT_TOPIC, SCALE_TOPIC, FALLBACK_TOPIC}.isdisjoint(configs(camera=True))
    editable = configs(settings_editable=True)
    assert FALLBACK_TOPIC in editable
    assert {CAMERA_LIGHT_TOPIC, SCALE_TOPIC}.isdisjoint(editable)  # no camera input
    assert {CAMERA_LIGHT_TOPIC, SCALE_TOPIC, FALLBACK_TOPIC} <= set(
        configs(settings_editable=True, settings_camera="cam")
    )


def test_the_settings_entities_are_controls_that_read_the_settings_state() -> None:
    full = configs(settings_editable=True, settings_camera="cam")
    light, scale, fallback = full[CAMERA_LIGHT_TOPIC], full[SCALE_TOPIC], full[FALLBACK_TOPIC]
    for config in (light, scale, fallback):
        assert config["state_topic"] == "wallcal/hallway/pi/settings/state"
        assert config["entity_category"] == "config"
        assert "expire_after" not in config
    assert light["command_topic"] == "wallcal/hallway/pi/settings/camera_light/set"
    assert scale["command_topic"] == "wallcal/hallway/pi/settings/camera_light_scale/set"
    assert fallback["command_topic"] == "wallcal/hallway/pi/settings/fallback/set"
    assert (scale["min"], scale["max"], scale["step"], scale["mode"]) == (0.001, 1000.0, 0.01, "box")
    assert "presence.inputs.cam.light" in light["value_template"]
    assert "fallback.enabled" in fallback["value_template"]


def render(template: str, values: dict[str, Any]) -> str:
    """Renders a value template the way Home Assistant does (Jinja, with `value_json`)."""
    jinja2 = pytest.importorskip("jinja2")
    environment = jinja2.Environment()
    return environment.from_string(template).render(value_json={"values": values}).strip()


def test_the_templates_read_the_state_as_home_assistant_would() -> None:
    full = configs(settings_editable=True, settings_camera="cam")
    light, scale, fallback = (full[t]["value_template"] for t in (CAMERA_LIGHT_TOPIC, SCALE_TOPIC, FALLBACK_TOPIC))
    on = {"presence.inputs.cam.light": {"scale": 1.35, "gain_unity": None}, "fallback.enabled": True}
    off = {"presence.inputs.cam.light": False, "fallback.enabled": False}
    assert (render(light, on), render(scale, on), render(fallback, on)) == ("ON", "1.35", "ON")
    assert (render(light, off), render(scale, off), render(fallback, off)) == ("OFF", "None", "OFF")
