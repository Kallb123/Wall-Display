import io
import json
import logging
import os
import threading
import time
from collections.abc import Callable
from dataclasses import replace
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest
from paho.mqtt.client import MQTTMessage
from paho.mqtt.enums import CallbackAPIVersion

from wallcal_agent import __version__, topics
from wallcal_agent import agent as agent_module
from wallcal_agent.agent import Agent, default_client_factory
from wallcal_agent.camera_light import CameraLight
from wallcal_agent.config import (
    ButtonConfig,
    Config,
    FallbackConfig,
    FusionConfig,
    Ld2420Config,
    LightConfig,
    MqttInputConfig,
    PresenceConfig,
    PresenceInputConfig,
    ScreenConfig,
    SensorsConfig,
    UartConfig,
)
from wallcal_agent.discovery import discovery_messages
from wallcal_agent.fallback import FallbackPolicy
from wallcal_agent.fusion import Evidence
from wallcal_agent.hardware import DiskSpeed, Hardware, PresenceError, WifiWatchdogStatus
from wallcal_agent.hardware.fake import FakeButton, FakeLight, FakePresence, FakeScreen, FakeSystemInfo
from wallcal_agent.presence_record import PresenceRecorder, RecordedEvidence, RecordedForget, read_recording
from wallcal_agent.state import load_screen_schedule, save_screen_schedule
from wallcal_agent.vision.protocol import CameraPerson, CameraSettings, Snapshot

from .conftest import PASSWORD, AgentRig, FakeClock, FakeMessageInfo, FakeMqttClient, Published

AVAILABILITY = "wallcal/hallway/pi/availability"
CPU = "wallcal/hallway/pi/cpu_temperature"
UPTIME = "wallcal/hallway/pi/uptime"
WIFI = "wallcal/hallway/pi/wifi_signal"
CONNECTED_AT = "wallcal/hallway/pi/connected_at"
RECONNECTS = "wallcal/hallway/pi/reconnects"
WATCHDOG_ACTIONS = "wallcal/hallway/pi/wifi_watchdog_actions"
WATCHDOG_LAST_ACTION = "wallcal/hallway/pi/wifi_watchdog_last_action"
SSID = "wallcal/hallway/pi/wifi_ssid"
SCREEN_SET = "wallcal/hallway/pi/screen/set"
SCREEN_ROUTE = "wallcal/hallway/pi/screen/route"
KIOSK_SET = "wallcal/hallway/pi/kiosk/set"
SETTINGS_SET = "wallcal/hallway/pi/settings/set"
SETTINGS_STATE = "wallcal/hallway/pi/settings/state"
SETTINGS_RESULT = "wallcal/hallway/pi/settings/result"
AGENT_RESTART = "wallcal/hallway/pi/agent/restart"
CAMERA_LIGHT_SET = "wallcal/hallway/pi/settings/camera_light/set"
CAMERA_LIGHT_SCALE_SET = "wallcal/hallway/pi/settings/camera_light_scale/set"
FALLBACK_SET = "wallcal/hallway/pi/settings/fallback/set"
SCREEN_SCHEDULE = "wallcal/hallway/pi/screen/schedule"
SCREEN_BACKEND = "wallcal/hallway/pi/screen/backend"
SCREEN_STATE = "wallcal/hallway/pi/screen/state"
BUTTON = "wallcal/hallway/pi/button"
BUTTON_DISCOVERY = "homeassistant/event/wallcal_pi_hallway/button/config"
PRESENCE = "wallcal/hallway/pi/presence"
PRESENCE_DISCOVERY = "homeassistant/binary_sensor/wallcal_pi_hallway/presence/config"
ILLUMINANCE = "wallcal/hallway/pi/illuminance"
ILLUMINANCE_DISCOVERY = "homeassistant/sensor/wallcal_pi_hallway/illuminance/config"


def by_topic(client: FakeMqttClient) -> dict[str, Published]:
    return {p.topic: p for p in client.publishes}


def test_start_sets_up_the_client_and_connects_in_the_background(rig: AgentRig) -> None:
    client = rig.client

    assert client.client_id == "wallcal-pi-hallway"
    assert client.will == Published(AVAILABILITY, "offline", 1, True)
    assert client.credentials == ("wallcal", PASSWORD)
    assert client.tls is False
    assert client.reconnect_delays == (1, 60)
    assert client.connect_args == ("broker.test", 1883, 30)
    assert client.loop_running is True
    # The broker only accepts a will as part of the connect, so it has to come first.
    assert client.calls.index("will_set") < client.calls.index("connect_async")
    # Nothing is published until the broker has accepted the connection.
    assert client.publishes == []


def test_start_without_login_or_tls_options(make_agent: Callable[[Config], AgentRig], config: Config) -> None:
    plain = make_agent(replace(config, mqtt=replace(config.mqtt, username=None, password=None)))
    plain.agent.start()

    assert plain.client.credentials is None


def test_start_with_tls(make_agent: Callable[[Config], AgentRig], config: Config) -> None:
    secure = make_agent(replace(config, mqtt=replace(config.mqtt, tls=True, port=8883)))
    secure.agent.start()

    assert secure.client.tls is True
    assert secure.client.connect_args == ("broker.test", 8883, 30)


def test_connecting_says_online_and_publishes_discovery_and_diagnostics(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    published = by_topic(rig.client)

    assert published[AVAILABILITY] == Published(AVAILABILITY, "online", 1, True)
    expected = discovery_messages(
        "homeassistant", "hallway", __version__, 60, button=False, presence=False, light=False, light_report_seconds=30
    )
    for message in expected:
        assert published[message.topic] == Published(message.topic, message.payload, 1, True)
    assert published[CPU] == Published(CPU, "48.3", 1, False)
    assert published[UPTIME] == Published(UPTIME, "3600", 1, False)
    assert rig.client.subscriptions == [
        ("homeassistant/status", 1),
        (APP_AVAILABILITY, 1),
        (SCREEN_SCHEDULE, 1),
        (SCREEN_SET, 1),
        (SCREEN_ROUTE, 1),
        (KIOSK_SET, 1),
        (SETTINGS_SET, 1),
        (AGENT_RESTART, 1),
        (CAMERA_LIGHT_SET, 1),
        (CAMERA_LIGHT_SCALE_SET, 1),
        (FALLBACK_SET, 1),
    ]


def test_availability_is_published_before_the_rest(rig: AgentRig) -> None:
    rig.client.broker_accepts()

    assert rig.client.publishes[0].topic == AVAILABILITY


def test_discovery_off_publishes_no_configs_and_does_not_subscribe(
    make_agent: Callable[[Config], AgentRig], config: Config
) -> None:
    quiet = make_agent(replace(config, mqtt=replace(config.mqtt, discovery=False)))
    quiet.agent.start()
    quiet.client.broker_accepts()

    assert sorted(p.topic for p in quiet.client.publishes) == sorted(
        [AVAILABILITY, CONNECTED_AT, RECONNECTS, CPU, UPTIME, SCREEN_BACKEND, SETTINGS_STATE]
    )
    assert quiet.client.subscriptions == [
        (APP_AVAILABILITY, 1),
        (SCREEN_SCHEDULE, 1),
        (SCREEN_SET, 1),
        (SCREEN_ROUTE, 1),
        (KIOSK_SET, 1),
        (SETTINGS_SET, 1),
        (AGENT_RESTART, 1),
        (CAMERA_LIGHT_SET, 1),
        (CAMERA_LIGHT_SCALE_SET, 1),
        (FALLBACK_SET, 1),
    ]


def test_a_custom_discovery_prefix_is_used(make_agent: Callable[[Config], AgentRig], config: Config) -> None:
    custom = make_agent(replace(config, mqtt=replace(config.mqtt, discovery_prefix="ha/custom")))
    custom.agent.start()
    custom.client.broker_accepts()

    assert "ha/custom/sensor/wallcal_pi_hallway/uptime/config" in by_topic(custom.client)
    assert custom.client.subscriptions == [
        ("ha/custom/status", 1),
        (APP_AVAILABILITY, 1),
        (SCREEN_SCHEDULE, 1),
        (SCREEN_SET, 1),
        (SCREEN_ROUTE, 1),
        (KIOSK_SET, 1),
        (SETTINGS_SET, 1),
        (AGENT_RESTART, 1),
        (CAMERA_LIGHT_SET, 1),
        (CAMERA_LIGHT_SCALE_SET, 1),
        (FALLBACK_SET, 1),
    ]


def test_the_discovery_config_uses_the_diagnostics_interval(
    make_agent: Callable[[Config], AgentRig], config: Config
) -> None:
    slow = make_agent(replace(config, diagnostics_interval_seconds=300))
    slow.agent.start()
    slow.client.broker_accepts()

    payload = by_topic(slow.client)["homeassistant/sensor/wallcal_pi_hallway/uptime/config"].payload
    assert payload is not None
    assert json.loads(payload)["expire_after"] == 900


def test_home_assistant_birth_republishes_discovery(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    rig.client.clear()

    rig.client.message_arrives("homeassistant/status", "online")

    expected = discovery_messages(
        "homeassistant", "hallway", __version__, 60, button=False, presence=False, light=False, light_report_seconds=30
    )
    assert rig.client.publishes == [Published(m.topic, m.payload, 1, True) for m in expected]


@pytest.mark.parametrize(
    ("topic", "payload"),
    [
        ("homeassistant/status", "offline"),
        ("homeassistant/status", "Online"),
        ("homeassistant/status", ""),
        ("homeassistant/other", "online"),
        ("wallcal/hallway/pi/uptime", "on"),
        ("wallcal/other/pi/screen/set", "off"),
    ],
)
def test_other_messages_are_ignored(rig: AgentRig, topic: str, payload: str) -> None:
    rig.client.broker_accepts()
    rig.client.clear()

    rig.client.message_arrives(topic, payload)

    assert rig.client.publishes == []


def test_a_message_that_is_not_text_does_not_break_the_agent(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    rig.client.clear()
    bad = MQTTMessage(topic=b"homeassistant/status")
    bad.payload = b"\xff\xfe"

    rig.client.on_message(rig.client, None, bad)

    assert rig.client.publishes == []


def test_reconnecting_publishes_everything_again(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    first = list(rig.client.publishes)
    rig.client.connection_drops()
    rig.client.clear()

    rig.client.broker_accepts()

    # The same again, but for the reconnect count, which has gone up.
    again = list(rig.client.publishes)
    assert [p.topic for p in again] == [p.topic for p in first]
    assert [p for p in again if p.topic != RECONNECTS] == [p for p in first if p.topic != RECONNECTS]
    assert by_topic(rig.client)[RECONNECTS].payload == "1"


def test_each_connect_says_when_and_counts_the_reconnects(
    make_agent: Callable[[Config], AgentRig], config: Config
) -> None:
    times = iter(
        [
            datetime(2026, 12, 12, 19, 40, 5, 678000, tzinfo=UTC),
            # A zone other than UTC is published in UTC.
            datetime(2026, 12, 12, 21, 0, 0, tzinfo=timezone(timedelta(hours=1))),
        ]
    )
    rig = make_agent(config)
    rig.agent._wall_clock = lambda: next(times)
    rig.agent.start()

    rig.client.broker_accepts()
    published = by_topic(rig.client)
    assert published[CONNECTED_AT] == Published(CONNECTED_AT, "2026-12-12T19:40:05+00:00", 1, True)
    assert published[RECONNECTS] == Published(RECONNECTS, "0", 1, True)

    rig.client.connection_drops()
    rig.client.broker_accepts()
    published = by_topic(rig.client)
    assert published[CONNECTED_AT].payload == "2026-12-12T20:00:00+00:00"
    assert published[RECONNECTS].payload == "1"


def test_a_refused_connection_is_not_counted(rig: AgentRig) -> None:
    rig.client.broker_refuses()
    assert RECONNECTS not in by_topic(rig.client)

    rig.client.broker_accepts()
    assert by_topic(rig.client)[RECONNECTS].payload == "0"


def test_the_wifi_signal_is_published_with_the_diagnostics(rig: AgentRig) -> None:
    rig.system.signal = -56.4
    rig.client.broker_accepts()
    assert by_topic(rig.client)[WIFI] == Published(WIFI, "-56", 1, False)

    rig.client.clear()
    rig.system.signal = -71.5
    rig.agent.publish_diagnostics()
    assert by_topic(rig.client)[WIFI].payload == "-72"


def test_the_usage_is_published_with_the_diagnostics(rig: AgentRig) -> None:
    rig.system.memory = 46.2
    rig.system.disk = 30.5
    rig.client.broker_accepts()
    published = by_topic(rig.client)
    assert "wallcal/hallway/pi/cpu_usage" not in published
    for name, payload in (("memory", "46"), ("disk", "31")):
        topic = f"wallcal/hallway/pi/{name}_usage"
        assert published[topic] == Published(topic, payload, 1, False)

    rig.client.clear()
    rig.system.cpu = 12.4
    rig.agent.publish_diagnostics()
    assert by_topic(rig.client)["wallcal/hallway/pi/cpu_usage"].payload == "12"


def test_the_disk_speeds_are_published_with_the_diagnostics(rig: AgentRig) -> None:
    read, write = "wallcal/hallway/pi/disk_read", "wallcal/hallway/pi/disk_write"
    rig.client.broker_accepts()
    assert read not in by_topic(rig.client)

    rig.system.speed = DiskSpeed(0.0, 1_250_000.0)
    rig.agent.publish_diagnostics()
    assert by_topic(rig.client)[read] == Published(read, "0", 1, False)
    assert by_topic(rig.client)[write] == Published(write, "1250", 1, False)


def test_the_estimated_power_is_published_with_the_diagnostics(rig: AgentRig) -> None:
    topic = "wallcal/hallway/pi/power_estimate"
    rig.client.broker_accepts()
    assert topic not in by_topic(rig.client)

    rig.system.power = 4.23
    rig.agent.publish_diagnostics()
    assert by_topic(rig.client)[topic] == Published(topic, "4.2", 1, False)


def test_the_wifi_watchdogs_work_is_published_with_the_diagnostics(rig: AgentRig) -> None:
    rig.system.watchdog = WifiWatchdogStatus(actions=0, last_action="none")
    rig.client.broker_accepts()
    assert by_topic(rig.client)[WATCHDOG_ACTIONS] == Published(WATCHDOG_ACTIONS, "0", 1, False)
    assert by_topic(rig.client)[WATCHDOG_LAST_ACTION] == Published(WATCHDOG_LAST_ACTION, "none", 1, False)

    rig.client.clear()
    rig.system.watchdog = WifiWatchdogStatus(actions=3, last_action="reload_driver")
    rig.agent.publish_diagnostics()
    assert by_topic(rig.client)[WATCHDOG_ACTIONS].payload == "3"
    assert by_topic(rig.client)[WATCHDOG_LAST_ACTION].payload == "reload_driver"


def test_the_wifi_network_name_comes_from_the_watchdog(rig: AgentRig) -> None:
    rig.system.watchdog = WifiWatchdogStatus(0, "none", "Home 2.4")
    rig.client.broker_accepts()
    assert by_topic(rig.client)[SSID] == Published(SSID, "Home 2.4", 1, False)


@pytest.mark.parametrize("ssid", ["", "x" * 40])
def test_no_or_a_bad_wifi_network_name_is_not_published(rig: AgentRig, ssid: str) -> None:
    rig.system.watchdog = WifiWatchdogStatus(0, "none", ssid)
    rig.client.broker_accepts()
    assert SSID not in by_topic(rig.client)
    assert WATCHDOG_ACTIONS in by_topic(rig.client)


def test_a_pi_without_the_wifi_watchdog_publishes_nothing_for_it(rig: AgentRig) -> None:
    rig.system.watchdog = None
    rig.client.broker_accepts()

    assert WATCHDOG_ACTIONS not in by_topic(rig.client)
    assert WATCHDOG_LAST_ACTION not in by_topic(rig.client)
    assert SSID not in by_topic(rig.client)
    assert UPTIME in by_topic(rig.client)


def test_a_pi_without_wifi_publishes_no_signal(rig: AgentRig) -> None:
    rig.system.signal = None
    rig.client.broker_accepts()

    assert WIFI not in by_topic(rig.client)
    assert UPTIME in by_topic(rig.client)


def test_diagnostics_skip_the_temperature_when_it_cannot_be_read(rig: AgentRig) -> None:
    rig.system.temperature = None
    rig.client.broker_accepts()
    published = by_topic(rig.client)

    assert CPU not in published
    assert published[UPTIME].payload == "3600"


def test_diagnostics_follow_the_hardware(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    rig.client.clear()
    rig.system.temperature = -3.04
    rig.system.uptime = 7200.9

    rig.agent.publish_diagnostics()

    assert rig.client.publishes == [Published(CPU, "-3.0", 1, False), Published(UPTIME, "7200", 1, False)]


def test_unreadable_uptime_is_logged_and_nothing_is_published(
    rig: AgentRig, config: Config, caplog: pytest.LogCaptureFixture
) -> None:
    class Broken(FakeSystemInfo):
        def uptime_seconds(self) -> float:
            raise OSError("no /proc")

    agent = Agent(config, Hardware(system=Broken(), screen=rig.screen), client_factory=lambda _: rig.client)
    agent.start()
    rig.client.clear()

    with caplog.at_level(logging.WARNING, logger="wallcal_agent.agent"):
        agent.publish_diagnostics()

    assert rig.client.publishes == []
    assert "Could not read" in caplog.text


def test_diagnostics_before_start_do_nothing(make_agent: Callable[[Config], AgentRig], config: Config) -> None:
    idle = make_agent(config)

    idle.agent.publish_diagnostics()
    idle.agent.publish_discovery()

    assert idle.client.publishes == []


class ScriptedStop(threading.Event):
    """A stop event whose waits return at once, recording how long the agent asked to wait."""

    def __init__(self, ticks: int, on_wait: Callable[[], None] | None = None) -> None:
        super().__init__()
        self.waits: list[float] = []
        self._ticks = ticks
        self._on_wait = on_wait

    def wait(self, timeout: float | None = None) -> bool:
        self.waits.append(timeout or 0.0)
        if self._on_wait is not None:
            self._on_wait()
        if len(self.waits) > self._ticks:
            self.set()
        return self.is_set()


def test_run_publishes_diagnostics_each_interval_while_connected(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    rig.client.clear()

    stop = ScriptedStop(ticks=3)
    rig.agent.run(stop)

    assert [p.topic for p in rig.client.publishes] == [CPU, UPTIME] * 3
    assert 0 < stop.waits[0] <= 60


def test_run_publishes_nothing_while_disconnected(rig: AgentRig) -> None:
    stop = ScriptedStop(ticks=2)

    rig.agent.run(stop)

    assert rig.client.publishes == []


def test_run_keeps_a_steady_rhythm_with_the_clock(make_agent: Callable[[Config], AgentRig], config: Config) -> None:
    now = [1000.0]
    rig = make_agent(config)
    agent = Agent(
        config,
        Hardware(system=rig.system, screen=rig.screen),
        client_factory=lambda _: rig.client,
        clock=lambda: now[0],
        screen_worker=False,
    )

    def pass_time() -> None:
        now[0] += 62.0  # a publish that ran 2 seconds late

    stop = ScriptedStop(ticks=2, on_wait=pass_time)
    agent.run(stop)

    # The first wait is the whole interval. That tick ran 2 s late (the clock is at 1062), but the next is still
    # due at 1120, so the agent waits 58 s, not another 60.
    assert stop.waits[:2] == [60.0, 58.0]


def test_stop_publishes_offline_waits_for_it_and_disconnects(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    rig.client.clear()
    rig.client.calls.clear()

    rig.agent.stop()

    assert rig.client.publishes == [Published(AVAILABILITY, "offline", 1, True)]
    assert rig.client.infos[-1].waited_with == 2.0
    assert rig.client.calls == [f"publish {AVAILABILITY}", "disconnect", "loop_stop"]
    assert rig.client.loop_running is False


def test_stop_while_disconnected_just_shuts_down(rig: AgentRig) -> None:
    rig.agent.stop()

    assert rig.client.publishes == []
    assert rig.client.disconnected is True
    assert rig.client.loop_running is False


def test_stop_twice_is_harmless(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    rig.agent.stop()
    count = len(rig.client.publishes)

    rig.agent.stop()

    assert len(rig.client.publishes) == count


def test_stop_before_start_is_harmless(make_agent: Callable[[Config], AgentRig], config: Config) -> None:
    make_agent(config).agent.stop()


def test_stop_survives_a_publish_that_cannot_be_confirmed(rig: AgentRig) -> None:
    rig.client.broker_accepts()

    def failing_publish(*args: object, **kwargs: object) -> None:
        raise RuntimeError("Message publish failed: The client is not currently connected.")

    rig.client.publish = failing_publish  # type: ignore[method-assign]
    rig.agent.stop()

    assert rig.client.disconnected is True


def test_a_refused_connection_warns_once_then_goes_quiet(rig: AgentRig, caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.DEBUG, logger="wallcal_agent.agent"):
        rig.client.broker_refuses()
        rig.client.broker_refuses()
        rig.client.broker_unreachable()

    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 1
    assert "Not authorized" in warnings[0].getMessage()
    assert len([r for r in caplog.records if r.levelno == logging.DEBUG]) == 2
    assert rig.client.publishes == []


def test_the_warning_comes_back_after_a_successful_connection(rig: AgentRig, caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        rig.client.broker_unreachable()
        rig.client.broker_accepts()
        rig.client.connection_drops()
        rig.client.broker_unreachable()  # same outage as the drop, so quiet
        rig.client.broker_accepts()
        rig.client.connection_drops()

    assert len([r for r in caplog.records if r.levelno == logging.WARNING]) == 1
    assert len([r for r in caplog.records if "Lost the MQTT connection" in r.getMessage()]) == 2


def test_a_dropped_connection_is_logged_once(rig: AgentRig, caplog: pytest.LogCaptureFixture) -> None:
    rig.client.broker_accepts()

    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        rig.client.connection_drops()
        rig.client.connection_drops()

    assert len([r for r in caplog.records if "Lost the MQTT connection" in r.getMessage()]) == 1


def test_the_password_never_reaches_the_log_or_a_publish(
    rig: AgentRig, config: Config, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.DEBUG):
        rig.client.broker_refuses()
        rig.client.broker_unreachable()
        rig.client.broker_accepts()
        rig.client.connection_drops()
        rig.client.message_arrives("homeassistant/status", "online")
        rig.agent.stop()

    assert PASSWORD not in caplog.text
    assert PASSWORD not in repr(config)
    assert all(PASSWORD not in (p.payload or "") for p in rig.client.publishes)
    assert "broker.test" in caplog.text


def test_starting_logs_the_broker_and_client_id_but_not_the_password(
    make_agent: Callable[[Config], AgentRig], config: Config, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.DEBUG):
        make_agent(config).agent.start()

    assert "broker.test:1883" in caplog.text
    assert "wallcal-pi-hallway" in caplog.text
    assert PASSWORD not in caplog.text


def test_default_client_factory_makes_a_paho_2_client() -> None:
    client = default_client_factory("wallcal-pi-test")

    assert client._callback_api_version == CallbackAPIVersion.VERSION2  # type: ignore[attr-defined]
    assert client._client_id == b"wallcal-pi-test"  # type: ignore[attr-defined]


def topic_name(topic: str) -> str:
    """The contract's name for a topic: `pi/presence/radar` is its `pi/presence/{input_id}`."""
    name = topic.removeprefix("wallcal/hallway/")
    if name.startswith(topics.PRESENCE + "/") and name not in (
        topics.PRESENCE_DETAIL,
        topics.PRESENCE_DISTANCE,
        topics.PRESENCE_PEOPLE,
    ):
        return topics.PRESENCE_INPUT
    return name


def test_topics_published_are_the_ones_declared(config: Config, make_agent: Callable[[Config], AgentRig]) -> None:
    rig = make_agent(replace(config, sensors=SensorsConfig(button=True, presence=True, light=True)))
    rig.system.signal = -56.0  # a Pi on Wi-Fi, so the signal is published too
    rig.system.watchdog = WifiWatchdogStatus(1, "reconnect", "Home")  # and with the Wi-Fi watchdog
    rig.system.cpu, rig.system.memory, rig.system.disk = 12.4, 46.2, 30.5
    rig.system.speed = DiskSpeed(0.0, 1_250_000.0)
    rig.system.power = 4.23  # and with the power meter
    rig.agent.start()
    rig.client.broker_accepts()
    rig.agent.run_screen_work()
    tap(rig)
    after(rig, 1.0)
    assert rig.presence is not None
    rig.presence.set(True)
    rig.clock.advance(1.0)
    rig.agent.run_presence_work()
    rig.agent.run_light_work()

    # The inputs' own states are only published with several inputs, and the distance only with an LD2420.
    radar = RadarRig(config, rig.system, rig.screen)
    radar.radar.push(True, distance_m=1.5)
    radar.wait(1.0)

    # The camera switch's state is only published when there is a camera, and the people count when it has counted.
    camera = CameraRig(config, rig.system, rig.screen)
    camera.camera.push_people(2)
    camera.wait(1.0)

    # A snapshot is only published in answer to a request.
    camera.client.message_arrives(CAMERA_SNAPSHOT_GET, '{"request_id":"s1"}')

    # A settings result is only published in answer to a request (this agent can't change its settings, so it refuses).
    rig.client.message_arrives(AGENT_RESTART, '{"request_id":"r1"}')

    names = {
        topic_name(p.topic)
        for p in rig.client.publishes + radar.client.publishes + camera.client.publishes
        if p.topic.startswith("wallcal/")
    }
    assert names == set(topics.PUBLISHED)


# The panel. The rig has no worker thread, so `run_screen_work()` is the worker's turn and the test decides when.


def ask(rig: AgentRig, payload: str) -> None:
    rig.client.message_arrives(SCREEN_SET, payload)


def state_publishes(client: FakeMqttClient) -> list[Published]:
    return [p for p in client.publishes if p.topic == SCREEN_STATE]


def test_every_connect_subscribes_to_screen_requests_at_qos_1(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    assert (SCREEN_SET, 1) in rig.client.subscriptions

    rig.client.subscriptions.clear()
    rig.client.connection_drops()
    rig.client.broker_accepts()
    assert (SCREEN_SET, 1) in rig.client.subscriptions


def test_a_request_is_only_noted_on_pahos_thread_and_applied_by_the_worker(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    rig.client.clear()

    ask(rig, "off")

    # Nothing has touched the panel, or even read it: that is the worker's job, not the message handler's.
    assert rig.screen.set_calls == []
    assert rig.screen.read_count == 0
    assert rig.client.publishes == []

    rig.agent.run_screen_work()

    assert rig.screen.set_calls == [False]
    assert state_publishes(rig.client) == [Published(SCREEN_STATE, "off", 1, True)]


def test_a_retained_request_that_arrives_right_after_connecting_is_applied(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    ask(rig, "off")
    rig.client.clear()

    rig.agent.run_screen_work()

    assert rig.screen.set_calls == [False]
    # The connect's own announcement is folded into applying the request, so the state is published once.
    assert state_publishes(rig.client) == [Published(SCREEN_STATE, "off", 1, True)]


def test_nothing_touches_the_panel_until_a_request_arrives(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    rig.agent.run_screen_work()
    rig.agent.poll_screen()

    assert rig.screen.set_calls == []


def test_connecting_publishes_the_current_panel_state_when_it_can_be_read(rig: AgentRig) -> None:
    rig.screen.power = False
    rig.client.broker_accepts()

    assert state_publishes(rig.client) == []  # not on the connect callback's thread

    rig.agent.run_screen_work()

    assert state_publishes(rig.client) == [Published(SCREEN_STATE, "off", 1, True)]


def test_connecting_publishes_nothing_when_the_state_is_unknown(rig: AgentRig) -> None:
    rig.screen.power = None
    rig.client.broker_accepts()

    rig.agent.run_screen_work()

    assert state_publishes(rig.client) == []
    assert rig.screen.set_calls == []


def test_reconnecting_publishes_the_state_again_even_if_it_has_not_changed(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    rig.agent.run_screen_work()
    rig.client.connection_drops()
    rig.client.clear()

    rig.client.broker_accepts()
    rig.agent.run_screen_work()

    assert state_publishes(rig.client) == [Published(SCREEN_STATE, "on", 1, True)]


def test_work_is_done_once(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    ask(rig, "off")
    rig.agent.run_screen_work()
    rig.client.clear()

    rig.agent.run_screen_work()

    assert rig.screen.set_calls == [False]
    assert rig.client.publishes == []


def test_an_empty_request_is_a_cleared_retained_message_and_is_ignored_quietly(
    rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    rig.client.broker_accepts()
    rig.agent.run_screen_work()
    rig.client.clear()

    with caplog.at_level(logging.DEBUG, logger="wallcal_agent.agent"):
        ask(rig, "")
        rig.agent.run_screen_work()

    assert rig.screen.set_calls == []
    assert rig.client.publishes == []
    assert caplog.records == []


@pytest.mark.parametrize("payload", ["ON", "Off", "true", "1", "toggle", " on", "on\n", "{}", "   "])
def test_a_bad_request_gets_one_warning_naming_the_topic_and_is_ignored(
    rig: AgentRig, caplog: pytest.LogCaptureFixture, payload: str
) -> None:
    rig.client.broker_accepts()
    rig.agent.run_screen_work()
    rig.client.clear()

    with caplog.at_level(logging.DEBUG, logger="wallcal_agent.agent"):
        ask(rig, payload)
        rig.agent.run_screen_work()

    assert [r.levelno for r in caplog.records] == [logging.WARNING]
    assert SCREEN_SET in caplog.text
    assert repr(payload) in caplog.text
    assert rig.screen.set_calls == []
    assert rig.client.publishes == []


def test_a_bad_request_does_not_cancel_one_that_is_waiting(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    rig.agent.run_screen_work()

    ask(rig, "off")
    ask(rig, "nonsense")
    rig.agent.run_screen_work()

    assert rig.screen.set_calls == [False]


def test_a_long_bad_payload_is_cut_short_in_the_log(rig: AgentRig, caplog: pytest.LogCaptureFixture) -> None:
    rig.client.broker_accepts()

    with caplog.at_level(logging.WARNING, logger="wallcal_agent.agent"):
        ask(rig, "x" * 5000)

    assert len(caplog.text) < 400
    assert "..." in caplog.text


def test_a_screen_request_that_is_not_text_is_a_bad_request_not_a_crash(
    rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    rig.client.broker_accepts()
    bad = MQTTMessage(topic=SCREEN_SET.encode())
    bad.payload = b"\xff\xfe"

    with caplog.at_level(logging.WARNING, logger="wallcal_agent.agent"):
        rig.client.on_message(rig.client, None, bad)
    rig.agent.run_screen_work()

    assert "Ignoring" in caplog.text
    assert rig.screen.set_calls == []


def test_requests_that_pile_up_apply_only_the_newest(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    rig.agent.run_screen_work()
    rig.client.clear()

    for payload in ("off", "on", "off"):
        ask(rig, payload)
    rig.agent.run_screen_work()

    assert rig.screen.set_calls == [False]
    assert [p.payload for p in state_publishes(rig.client)] == ["off"]


def test_requests_that_arrive_while_one_is_applied_collapse_to_the_newest_which_runs_after_it(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    rig.agent.run_screen_work()
    rig.client.clear()

    def more_arrive(on: bool) -> None:
        rig.screen.on_set = None
        for payload in ("off", "on", "off"):
            ask(rig, payload)

    rig.screen.on_set = more_arrive
    ask(rig, "on")
    rig.agent.run_screen_work()

    # The first request ran, then only the newest of the three that arrived during it. Never the middle one.
    assert rig.screen.set_calls == [True, False]
    assert [p.payload for p in state_publishes(rig.client)] == ["on", "off"]


def test_a_request_to_the_state_it_is_already_in_is_still_applied(rig: AgentRig) -> None:
    # A panel the agent thinks is on may have been switched off by hand, so the request is always carried out.
    rig.client.broker_accepts()
    ask(rig, "on")

    rig.agent.run_screen_work()

    assert rig.screen.set_calls == [True]


def test_the_state_published_is_what_the_panel_reports_not_what_was_asked(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    rig.agent.run_screen_work()
    rig.client.clear()
    rig.screen.applies_requests = False  # a panel that ignores the command

    ask(rig, "off")
    rig.agent.run_screen_work()

    assert [p.payload for p in state_publishes(rig.client)] == ["on"]


@pytest.mark.parametrize("on", [True, False])
def test_when_the_panel_cannot_be_read_the_requested_state_is_published(rig: AgentRig, on: bool) -> None:
    rig.screen.power = None
    rig.screen.applies_requests = False
    rig.client.broker_accepts()
    rig.agent.run_screen_work()
    rig.client.clear()

    ask(rig, "on" if on else "off")
    rig.agent.run_screen_work()

    assert state_publishes(rig.client) == [Published(SCREEN_STATE, "on" if on else "off", 1, True)]


def test_when_reading_fails_but_the_command_worked_the_requested_state_is_published(
    rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    rig.client.broker_accepts()
    rig.agent.run_screen_work()
    rig.client.clear()
    rig.screen.read_error = "cec-client did not finish within 10 seconds"

    with caplog.at_level(logging.WARNING, logger="wallcal_agent.agent"):
        ask(rig, "off")
        rig.agent.run_screen_work()

    assert [p.payload for p in state_publishes(rig.client)] == ["off"]
    assert [r.levelno for r in caplog.records] == [logging.WARNING]
    assert "Could not read the panel's power state: cec-client did not finish" in caplog.text


def test_a_failed_command_is_a_warning_without_a_traceback_and_the_real_state_is_published(
    rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    rig.client.broker_accepts()
    rig.agent.run_screen_work()
    rig.client.clear()
    rig.screen.set_error = "cec-client exited with status 1: no adapter found"

    with caplog.at_level(logging.DEBUG, logger="wallcal_agent.agent"):
        ask(rig, "off")
        rig.agent.run_screen_work()

    assert [r.levelno for r in caplog.records if r.levelno >= logging.WARNING] == [logging.WARNING]
    warning = next(r for r in caplog.records if r.levelno == logging.WARNING)
    assert warning.exc_info is None
    assert warning.getMessage() == "Could not turn the panel off: cec-client exited with status 1: no adapter found"
    # The panel didn't change, and reading says so; that is what Home Assistant is told.
    assert [p.payload for p in state_publishes(rig.client)] == ["on"]


def test_nothing_is_published_when_both_the_command_and_the_read_fail(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    rig.agent.run_screen_work()
    rig.client.clear()
    rig.screen.set_error = "boom"
    rig.screen.read_error = "boom"

    ask(rig, "off")
    rig.agent.run_screen_work()

    assert state_publishes(rig.client) == []


def test_a_failed_command_with_an_unknown_state_publishes_nothing(rig: AgentRig) -> None:
    rig.screen.power = None
    rig.client.broker_accepts()
    rig.agent.run_screen_work()
    rig.client.clear()
    rig.screen.set_error = "boom"

    ask(rig, "off")
    rig.agent.run_screen_work()

    assert state_publishes(rig.client) == []


def test_the_worker_carries_on_after_a_failure(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    rig.screen.set_error = "boom"
    ask(rig, "off")
    rig.agent.run_screen_work()
    rig.screen.set_error = None
    rig.client.clear()

    ask(rig, "off")
    rig.agent.run_screen_work()

    assert [p.payload for p in state_publishes(rig.client)] == ["off"]


def test_the_same_failure_over_and_over_warns_once_then_logs_at_debug(
    rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    rig.client.broker_accepts()
    rig.agent.run_screen_work()
    rig.screen.set_error = "wlopm is not installed"

    with caplog.at_level(logging.DEBUG, logger="wallcal_agent.agent"):
        for _ in range(3):
            ask(rig, "off")
            rig.agent.run_screen_work()

    failures = [r for r in caplog.records if "Could not turn the panel off" in r.getMessage()]
    assert [r.levelno for r in failures] == [logging.WARNING, logging.DEBUG, logging.DEBUG]


def test_a_different_failure_or_one_after_a_success_warns_again(
    rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    rig.client.broker_accepts()
    rig.agent.run_screen_work()

    with caplog.at_level(logging.DEBUG, logger="wallcal_agent.agent"):
        rig.screen.set_error = "first problem"
        ask(rig, "off")
        rig.agent.run_screen_work()
        rig.screen.set_error = "second problem"
        ask(rig, "off")
        rig.agent.run_screen_work()
        rig.screen.set_error = None
        ask(rig, "off")
        rig.agent.run_screen_work()
        rig.screen.set_error = "second problem"
        ask(rig, "off")
        rig.agent.run_screen_work()

    failures = [r for r in caplog.records if "Could not turn the panel off" in r.getMessage()]
    assert [r.levelno for r in failures] == [logging.WARNING] * 3


def test_a_poll_publishes_only_when_the_state_differs_from_what_was_last_published(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    rig.agent.run_screen_work()  # publishes "on"
    rig.client.clear()

    rig.agent.poll_screen()
    assert rig.client.publishes == []

    rig.screen.power = False  # someone used the monitor's remote
    rig.agent.poll_screen()
    assert state_publishes(rig.client) == [Published(SCREEN_STATE, "off", 1, True)]

    rig.client.clear()
    rig.agent.poll_screen()
    assert rig.client.publishes == []

    rig.screen.power = True
    rig.agent.poll_screen()
    assert [p.payload for p in state_publishes(rig.client)] == ["on"]
    assert rig.screen.set_calls == []


def test_a_poll_compares_with_what_a_request_published(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    ask(rig, "off")
    rig.agent.run_screen_work()
    rig.client.clear()

    rig.agent.poll_screen()

    assert rig.client.publishes == []


def test_a_poll_publishes_the_first_time_after_each_connect(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    rig.agent.run_screen_work()
    rig.client.connection_drops()
    rig.client.broker_accepts()
    rig.client.clear()

    rig.agent.poll_screen()

    assert [p.payload for p in state_publishes(rig.client)] == ["on"]


def test_a_poll_does_nothing_while_disconnected(rig: AgentRig) -> None:
    rig.agent.poll_screen()
    rig.client.broker_accepts()
    rig.client.connection_drops()
    rig.screen.read_count = 0

    rig.agent.poll_screen()

    assert rig.screen.read_count == 0
    assert rig.client.publishes[-1].topic != SCREEN_STATE


def test_a_poll_that_cannot_read_publishes_nothing_and_warns_once(
    rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    rig.client.broker_accepts()
    rig.agent.run_screen_work()
    rig.client.clear()
    rig.screen.read_error = "cec-client is not installed"

    with caplog.at_level(logging.DEBUG, logger="wallcal_agent.agent"):
        for _ in range(3):
            rig.agent.poll_screen()

    assert rig.client.publishes == []
    assert [r.levelno for r in caplog.records] == [logging.WARNING, logging.DEBUG, logging.DEBUG]


def test_a_poll_that_reads_unknown_publishes_nothing(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    rig.agent.run_screen_work()
    rig.client.clear()
    rig.screen.power = None

    rig.agent.poll_screen()

    assert rig.client.publishes == []


def test_the_state_is_not_published_while_disconnected(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    ask(rig, "off")
    rig.client.connection_drops()
    rig.client.clear()

    rig.agent.run_screen_work()

    assert rig.screen.set_calls == [False]
    assert rig.client.publishes == []


def test_the_state_comes_after_availability_on_connect(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    rig.agent.run_screen_work()

    topics_in_order = [p.topic for p in rig.client.publishes]
    assert topics_in_order.index(AVAILABILITY) < topics_in_order.index(SCREEN_STATE)


def test_stopping_drops_work_that_has_not_started_and_leaves_the_panel_as_it_is(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    ask(rig, "off")

    rig.agent.stop()
    rig.client.clear()
    rig.agent.run_screen_work()

    assert rig.screen.set_calls == []
    assert rig.screen.power is True
    assert rig.client.publishes == []


def test_a_clean_stop_does_not_switch_the_panel(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    rig.agent.run_screen_work()

    rig.agent.stop()

    assert rig.screen.set_calls == []
    assert rig.screen.power is True


def test_the_offline_message_is_still_the_last_thing_published_on_stop(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    ask(rig, "off")

    rig.agent.stop()

    assert rig.client.publishes[-1] == Published(AVAILABILITY, "offline", 1, True)


# With the real worker thread. The logic is covered above without threads; these check the threading itself.


class Threaded:
    """An agent with its own screen worker, and a client that plays the broker from the test's thread."""

    def __init__(self, config: Config, screen: FakeScreen) -> None:
        self.client = FakeMqttClient()
        self.screen = screen
        self.agent = Agent(
            config,
            Hardware(system=FakeSystemInfo(), screen=screen),
            client_factory=lambda _: self.client,
        )
        self.agent.start()

    def states(self) -> list[str]:
        return [p.payload or "" for p in state_publishes(self.client)]


def wait_until(condition: Callable[[], bool], timeout: float = 5.0) -> bool:
    """Waits for something another thread is doing, without a fixed sleep: it returns as soon as it holds."""
    deadline = time.monotonic() + timeout
    pause = threading.Event()
    while not condition():
        if time.monotonic() > deadline:
            return False
        pause.wait(0.002)
    return True


def test_the_worker_thread_applies_requests_and_publishes_the_state(config: Config) -> None:
    screen = FakeScreen(power=True)
    threads: list[str] = []
    screen.on_set = lambda on: threads.append(threading.current_thread().name)
    rig = Threaded(config, screen)
    try:
        rig.client.broker_accepts()
        assert wait_until(lambda: rig.states() == ["on"])

        rig.client.message_arrives(SCREEN_SET, "off")
        assert wait_until(lambda: rig.states() == ["on", "off"])
    finally:
        rig.agent.stop()

    assert screen.set_calls == [False]
    # Never on the thread that called the message handler (paho's, here the test's).
    assert threads == ["wallcal-screen"]
    assert threading.current_thread().name not in threads


def test_a_slow_command_does_not_hold_up_the_message_handler_and_a_burst_collapses(config: Config) -> None:
    screen = FakeScreen(power=True)
    started = threading.Event()
    gate = threading.Event()

    def slow(on: bool) -> None:
        started.set()
        gate.wait(5)

    screen.on_set = slow
    rig = Threaded(config, screen)
    try:
        rig.client.broker_accepts()
        assert wait_until(lambda: rig.states() == ["on"])

        rig.client.message_arrives(SCREEN_SET, "off")
        assert started.wait(5)
        # The first command is stuck, yet more messages are taken at once.
        screen.on_set = None
        for payload in ("on", "off", "on"):
            rig.client.message_arrives(SCREEN_SET, payload)
        gate.set()

        assert wait_until(lambda: rig.states() == ["on", "off", "on"])
    finally:
        gate.set()
        rig.agent.stop()

    assert screen.set_calls == [False, True]


def test_the_worker_polls_on_its_own(config: Config) -> None:
    polled = threading.Event()

    class Watching(FakeScreen):
        def read_power(self) -> bool | None:
            result = super().read_power()
            if self.read_count > 1:
                polled.set()
            return result

    ticks = iter(range(0, 10**9, 10))  # every look at the clock is 10 s later, so a poll is always due
    screen = Watching(power=True)
    client = FakeMqttClient()
    agent = Agent(
        replace(config, screen=ScreenConfig(poll_seconds=5)),
        Hardware(system=FakeSystemInfo(), screen=screen),
        client_factory=lambda _: client,
        clock=lambda: float(next(ticks)),
    )
    agent.start()
    try:
        client.broker_accepts()
        assert polled.wait(5)
    finally:
        agent.stop()


def test_without_polling_the_worker_waits_for_requests(config: Config) -> None:
    screen = FakeScreen(power=True)
    rig = Threaded(replace(config, screen=ScreenConfig(poll_seconds=0)), screen)
    try:
        rig.client.broker_accepts()
        assert wait_until(lambda: rig.states() == ["on"])
        reads = screen.read_count

        rig.client.message_arrives(SCREEN_SET, "off")
        assert wait_until(lambda: rig.states() == ["on", "off"])
    finally:
        rig.agent.stop()

    assert reads == 1
    assert screen.read_count == 2


def test_stop_ends_the_worker_thread(config: Config) -> None:
    rig = Threaded(config, FakeScreen(power=True))
    rig.client.broker_accepts()
    assert wait_until(lambda: rig.states() == ["on"])
    thread = rig.agent._screen_thread
    assert thread is not None and thread.is_alive()

    rig.agent.stop()

    assert not thread.is_alive()


def test_stop_does_not_wait_longer_than_one_command_may_take(config: Config, caplog: pytest.LogCaptureFixture) -> None:
    screen = FakeScreen(power=True)
    started = threading.Event()
    gate = threading.Event()

    def stuck(on: bool) -> None:
        started.set()
        gate.wait(10)

    screen.on_set = stuck
    rig = Threaded(replace(config, screen=ScreenConfig(command_timeout_seconds=1)), screen)
    try:
        rig.client.broker_accepts()
        rig.client.message_arrives(SCREEN_SET, "off")
        assert started.wait(5)

        before = time.monotonic()
        with caplog.at_level(logging.WARNING, logger="wallcal_agent.agent"):
            rig.agent.stop()
        elapsed = time.monotonic() - before
    finally:
        gate.set()

    assert elapsed < 4
    assert rig.client.disconnected is True
    assert "still running" in caplog.text
    # The command that was stuck finishes later without publishing anything: the agent is already stopped.
    thread = rig.agent._screen_thread
    assert thread is not None
    thread.join(5)
    assert not thread.is_alive()
    assert rig.client.publishes[-1] == Published(AVAILABILITY, "offline", 1, True)


# The button. Like the panel, the rig has no worker thread: a test presses the fake button, moves the clock and calls
# `run_button_work()` when the worker would have woken. The timings are the config's defaults: 30 ms to bounce,
# 400 ms for a double, 1 s for a long press.


def button_publishes(client: FakeMqttClient) -> list[Published]:
    return [p for p in client.publishes if p.topic == BUTTON]


def fake_button(rig: AgentRig) -> FakeButton:
    assert rig.button is not None
    return rig.button


def connected(rig: AgentRig) -> AgentRig:
    rig.client.broker_accepts()
    rig.client.clear()
    return rig


def after(rig: AgentRig, seconds: float) -> list[str]:
    """Lets time pass, lets the worker have its turn, and returns every gesture published so far."""
    rig.clock.advance(seconds)
    rig.agent.run_button_work()
    return [p.payload or "" for p in button_publishes(rig.client)]


def tap(rig: AgentRig, held: float = 0.0625) -> None:
    fake_button(rig).press()
    rig.clock.advance(held)
    fake_button(rig).release()


def test_start_opens_the_button(button_rig: AgentRig) -> None:
    assert fake_button(button_rig).started is True
    assert fake_button(button_rig).closed is False


def test_start_logs_the_pin_the_button_is_on(
    button_config: Config, make_agent: Callable[[Config], AgentRig], caplog: pytest.LogCaptureFixture
) -> None:
    rig = make_agent(replace(button_config, button=ButtonConfig(pin=22)))

    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        rig.agent.start()

    assert "Watching the button on GPIO22" in caplog.text


def test_without_a_button_nothing_is_started_and_the_button_work_does_nothing(rig: AgentRig) -> None:
    assert rig.button is None
    rig.client.broker_accepts()
    rig.client.clear()

    rig.agent.run_button_work()
    rig.agent.run_button_work(now=1e9)

    assert rig.client.publishes == []
    assert rig.agent._button_thread is None


def test_a_single_press_is_published_once_the_double_press_window_has_passed(button_rig: AgentRig) -> None:
    connected(button_rig)
    tap(button_rig)

    assert after(button_rig, 0.0625) == []
    assert after(button_rig, 0.25) == []
    assert after(button_rig, 0.25) == ["single"]
    assert after(button_rig, 5.0) == ["single"]


def test_a_gesture_is_published_at_qos_1_and_not_retained(button_rig: AgentRig) -> None:
    connected(button_rig)
    tap(button_rig)
    after(button_rig, 1.0)

    assert button_publishes(button_rig.client) == [Published(BUTTON, "single", 1, False)]


def test_a_double_press_is_published_as_soon_as_the_second_press_is_confirmed(button_rig: AgentRig) -> None:
    connected(button_rig)
    tap(button_rig)
    button_rig.clock.advance(0.125)
    fake_button(button_rig).press()

    assert after(button_rig, 0.0) == []  # not confirmed yet: it might be a bounce
    assert after(button_rig, 0.0625) == ["double"]

    fake_button(button_rig).release()
    assert after(button_rig, 5.0) == ["double"]


def test_a_long_press_is_published_while_the_button_is_still_held(button_rig: AgentRig) -> None:
    connected(button_rig)
    fake_button(button_rig).press()

    assert after(button_rig, 0.5) == []
    assert after(button_rig, 0.5) == ["long"]

    fake_button(button_rig).release()
    assert after(button_rig, 5.0) == ["long"]


def test_the_edge_callback_only_notes_the_edge_and_publishes_nothing(button_rig: AgentRig) -> None:
    connected(button_rig)

    tap(button_rig)
    button_rig.clock.advance(10.0)

    # Time has passed and nobody ran the worker: all that happened is that the edges were noted.
    assert button_publishes(button_rig.client) == []
    assert button_rig.client.publishes == []


def test_the_times_come_from_the_config_in_milliseconds(
    button_config: Config, make_agent: Callable[[Config], AgentRig]
) -> None:
    rig = make_agent(replace(button_config, button=ButtonConfig(bounce_ms=0, double_press_ms=2000, long_press_ms=300)))
    rig.agent.start()
    connected(rig)

    fake_button(rig).press()
    assert after(rig, 0.25) == []
    assert after(rig, 0.0625) == ["long"]
    fake_button(rig).release()
    tap(rig)
    # A 2 s double press window: nothing yet after 1.5 s.
    assert after(rig, 1.5) == ["long"]
    assert after(rig, 0.5) == ["long", "single"]


def test_a_blip_shorter_than_the_bounce_time_is_not_a_press(button_rig: AgentRig) -> None:
    connected(button_rig)

    fake_button(button_rig).press()
    button_rig.clock.advance(0.0078125)
    fake_button(button_rig).release()

    assert after(button_rig, 10.0) == []


def test_a_press_while_the_broker_is_away_is_dropped_and_not_sent_later(
    button_rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    button_rig.client.broker_accepts()
    button_rig.client.connection_drops()
    button_rig.client.clear()
    tap(button_rig)

    with caplog.at_level(logging.DEBUG, logger="wallcal_agent.agent"):
        assert after(button_rig, 1.0) == []
    button_rig.client.broker_accepts()
    button_rig.agent.run_button_work()

    assert button_publishes(button_rig.client) == []
    assert "Dropped the single press" in caplog.text


def test_a_press_before_the_first_connection_is_dropped_too(button_rig: AgentRig) -> None:
    tap(button_rig)
    after(button_rig, 1.0)
    button_rig.client.broker_accepts()
    button_rig.agent.run_button_work()

    assert button_publishes(button_rig.client) == []


def test_the_button_works_again_after_a_reconnect(button_rig: AgentRig) -> None:
    connected(button_rig)
    button_rig.client.connection_drops()
    tap(button_rig)
    after(button_rig, 1.0)
    button_rig.client.broker_accepts()
    button_rig.client.clear()

    tap(button_rig)

    assert after(button_rig, 1.0) == ["single"]


def test_every_gesture_is_logged_at_info(button_rig: AgentRig, caplog: pytest.LogCaptureFixture) -> None:
    connected(button_rig)

    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        tap(button_rig)
        after(button_rig, 0.125)
        fake_button(button_rig).press()
        after(button_rig, 1.0)
        fake_button(button_rig).release()
        after(button_rig, 1.0)

    messages = [r.getMessage() for r in caplog.records if r.levelno == logging.INFO]
    # The tap and the press 0.125 s later make a double; the second one is held, so it adds nothing.
    assert messages == ["Button: double press"]


def test_a_dropped_press_is_still_logged_at_info(button_rig: AgentRig, caplog: pytest.LogCaptureFixture) -> None:
    tap(button_rig)

    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        after(button_rig, 1.0)

    assert "Button: single press" in caplog.text


def test_a_publish_that_fails_is_logged_quietly_and_the_button_carries_on(
    button_rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    connected(button_rig)
    failures = iter([RuntimeError("not connected")])

    def publish(topic: str, payload: str | None = None, qos: int = 0, retain: bool = False) -> None:
        error = next(failures, None)
        if error is not None:
            raise error

    original = button_rig.client.publish
    button_rig.client.publish = publish  # type: ignore[method-assign]
    tap(button_rig)
    with caplog.at_level(logging.DEBUG, logger="wallcal_agent.agent"):
        after(button_rig, 1.0)
    button_rig.client.publish = original  # type: ignore[method-assign]
    tap(button_rig)

    assert "Could not publish the single press" in caplog.text
    assert after(button_rig, 1.0) == ["single"]


def test_a_button_that_cannot_be_opened_is_one_warning_and_the_agent_carries_on(
    button_config: Config, make_agent: Callable[[Config], AgentRig], caplog: pytest.LogCaptureFixture
) -> None:
    rig = make_agent(button_config)
    fake_button(rig).start_error = "pin GPIO17 is already in use"

    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        rig.agent.start()
        rig.client.broker_accepts()
        rig.agent.run_button_work()
        rig.agent.stop()

    warnings = [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]
    assert warnings == ["Could not open the button on GPIO17: pin GPIO17 is already in use; carrying on without it"]
    assert "Watching the button" not in caplog.text
    # Everything else works: it connected, said it was online and said it was offline again.
    assert rig.client.publishes[0].topic == AVAILABILITY
    assert rig.client.publishes[-1] == Published(AVAILABILITY, "offline", 1, True)
    assert rig.client.disconnected is True


def test_a_button_that_could_not_be_opened_is_not_closed_and_gets_no_thread(
    button_config: Config, caplog: pytest.LogCaptureFixture
) -> None:
    button = FakeButton()
    button.start_error = "no access"
    client = FakeMqttClient()
    agent = Agent(
        button_config,
        Hardware(system=FakeSystemInfo(), screen=FakeScreen(power=True), button=button),
        client_factory=lambda _: client,
        screen_worker=False,
    )

    agent.start()
    try:
        assert agent._button_thread is None
    finally:
        agent.stop()

    assert button.closed is False


def test_stop_closes_the_button_before_it_disconnects(button_config: Config, system: FakeSystemInfo) -> None:
    client = FakeMqttClient()

    class Recording(FakeButton):
        def close(self) -> None:
            client.calls.append("button closed")
            super().close()

    button = Recording()
    agent = Agent(
        button_config,
        Hardware(system=system, screen=FakeScreen(power=True), button=button),
        client_factory=lambda _: client,
        screen_worker=False,
    )
    agent.start()
    client.broker_accepts()
    client.calls.clear()

    agent.stop()

    assert client.calls.index("button closed") < client.calls.index(f"publish {AVAILABILITY}")
    assert client.calls.index("button closed") < client.calls.index("disconnect")
    assert button.closed is True


def test_presses_after_stop_are_ignored(button_rig: AgentRig) -> None:
    connected(button_rig)
    button = fake_button(button_rig)
    button_rig.agent.stop()
    button_rig.client.clear()

    # A late callback from the GPIO library's thread, as if the input had not quite been closed yet.
    button_rig.agent._on_button_change(True)
    button_rig.clock.advance(5.0)
    button_rig.agent.run_button_work()

    assert button.closed is True
    assert button_publishes(button_rig.client) == []


def test_stopping_drops_a_gesture_that_has_not_been_published(button_rig: AgentRig) -> None:
    connected(button_rig)
    tap(button_rig)
    button_rig.clock.advance(5.0)

    button_rig.agent.stop()
    button_rig.agent.run_button_work()

    assert button_publishes(button_rig.client) == []


def test_discovery_has_the_button_entity_when_the_button_is_on(button_rig: AgentRig) -> None:
    button_rig.client.broker_accepts()

    published = by_topic(button_rig.client)[BUTTON_DISCOVERY]

    assert published.retain is True
    assert published.payload is not None
    config = json.loads(published.payload)
    assert config["state_topic"] == BUTTON
    assert config["event_types"] == ["single", "double", "long"]


def test_discovery_removes_the_button_entity_when_the_button_is_off(rig: AgentRig) -> None:
    rig.client.broker_accepts()

    assert by_topic(rig.client)[BUTTON_DISCOVERY] == Published(BUTTON_DISCOVERY, "", 1, True)


def test_discovery_after_home_assistant_restarts_follows_the_button_setting(button_rig: AgentRig) -> None:
    button_rig.client.broker_accepts()
    button_rig.client.clear()

    button_rig.client.message_arrives("homeassistant/status", "online")

    expected = discovery_messages(
        "homeassistant", "hallway", __version__, 60, button=True, presence=False, light=False, light_report_seconds=30
    )
    assert button_rig.client.publishes == [Published(m.topic, m.payload, 1, True) for m in expected]


# With the real worker thread. The logic is covered above without threads; these check the threading itself. They use
# the real clock, so the times are the shortest the config allows (no bounce, 100 ms and 300 ms) to keep them quick.

QUICK = ButtonConfig(bounce_ms=0, double_press_ms=100, long_press_ms=300)


class ThreadedButton:
    """An agent with its own button worker, and a client that notes which thread published each gesture."""

    def __init__(self, config: Config, button: ButtonConfig = QUICK) -> None:
        self.threads: list[str] = []
        outer = self

        class Client(FakeMqttClient):
            def publish(
                self, topic: str, payload: str | None = None, qos: int = 0, retain: bool = False
            ) -> FakeMessageInfo:
                if topic == BUTTON:
                    outer.threads.append(threading.current_thread().name)
                return super().publish(topic, payload, qos, retain)

        self.client = Client()
        self.button = FakeButton()
        self.agent = Agent(
            replace(config, sensors=SensorsConfig(button=True), button=button),
            Hardware(system=FakeSystemInfo(), screen=FakeScreen(power=True), button=self.button),
            client_factory=lambda _: self.client,
            screen_worker=False,
        )
        self.agent.start()

    def gestures(self) -> list[str]:
        return [p.payload or "" for p in list(button_publishes(self.client))]


def test_the_worker_thread_publishes_a_single_after_the_window(config: Config) -> None:
    rig = ThreadedButton(config)
    try:
        rig.client.broker_accepts()
        rig.button.press()
        rig.button.release()

        assert wait_until(lambda: rig.gestures() == ["single"])
    finally:
        rig.agent.stop()

    # Never on the thread that pressed the button (the GPIO library's, here the test's).
    assert rig.threads == ["wallcal-button"]


def test_the_worker_thread_publishes_a_double_straight_away(config: Config) -> None:
    rig = ThreadedButton(config, ButtonConfig(bounce_ms=0, double_press_ms=2000, long_press_ms=10000))
    try:
        rig.client.broker_accepts()
        for _ in range(2):
            rig.button.press()
            rig.button.release()

        # Far sooner than the 2 s window: a double does not wait for it.
        assert wait_until(lambda: rig.gestures() == ["double"], timeout=1.5)
    finally:
        rig.agent.stop()


def test_the_worker_thread_publishes_a_long_press_while_the_button_is_held(config: Config) -> None:
    rig = ThreadedButton(config)
    try:
        rig.client.broker_accepts()
        rig.button.press()

        assert wait_until(lambda: rig.gestures() == ["long"])
        rig.button.release()
    finally:
        rig.agent.stop()

    assert rig.gestures() == ["long"]


def test_the_worker_thread_waits_for_the_bounce_time_then_publishes(config: Config) -> None:
    rig = ThreadedButton(config, ButtonConfig(bounce_ms=200, double_press_ms=100, long_press_ms=300))
    try:
        rig.client.broker_accepts()
        rig.button.press()
        rig.button.release()  # a blip within the bounce time: nothing ever happens
        rig.button.press()
        rig.button.release()
        rig.button.press()

        assert wait_until(lambda: rig.gestures() == ["long"], timeout=2)
    finally:
        rig.agent.stop()


def test_the_worker_thread_is_a_daemon_and_stop_ends_it(config: Config) -> None:
    rig = ThreadedButton(config)
    thread = rig.agent._button_thread
    assert thread is not None and thread.is_alive() and thread.daemon
    assert thread.name == "wallcal-button"

    rig.agent.stop()

    assert not thread.is_alive()
    assert rig.button.closed is True


def test_stop_does_not_wait_for_a_long_deadline(config: Config) -> None:
    rig = ThreadedButton(config, ButtonConfig(bounce_ms=0, double_press_ms=2000, long_press_ms=10000))
    rig.client.broker_accepts()
    rig.button.press()
    time.sleep(0.05)
    thread = rig.agent._button_thread
    assert thread is not None

    before = time.monotonic()
    rig.agent.stop()

    assert time.monotonic() - before < 1.5
    assert not thread.is_alive()


# Presence. As with the button, the rig has no worker thread: a test sets the fake sensor, moves the clock and calls
# `run_presence_work()` when the worker would have woken. The hold time is the config's default, 500 ms.


def presence_publishes(client: FakeMqttClient) -> list[Published]:
    return [p for p in client.publishes if p.topic == PRESENCE]


def fake_presence(rig: AgentRig) -> FakePresence:
    assert rig.presence is not None
    return rig.presence


def presence_after(rig: AgentRig, seconds: float) -> list[str]:
    """Lets time pass, lets the worker have its turn, and returns every presence payload published so far."""
    rig.clock.advance(seconds)
    rig.agent.run_presence_work()
    return [p.payload or "" for p in presence_publishes(rig.client)]


def test_start_opens_the_presence_sensor(presence_rig: AgentRig) -> None:
    assert fake_presence(presence_rig).started is True
    assert fake_presence(presence_rig).closed is False


def test_start_logs_where_the_sensor_is(
    presence_config: Config, make_agent: Callable[[Config], AgentRig], caplog: pytest.LogCaptureFixture
) -> None:
    on_gpio = make_agent(replace(presence_config, presence=PresenceConfig(pin=22)))
    on_uart = make_agent(
        replace(presence_config, presence=PresenceConfig(source="uart", uart=UartConfig(device="/dev/ttyAMA0")))
    )

    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        on_gpio.agent.start()
        on_uart.agent.start()

    messages = [r.getMessage() for r in caplog.records if r.name == "wallcal_agent.agent"]
    assert "Watching presence on GPIO22" in messages
    assert "Watching presence on /dev/ttyAMA0 (UART)" in messages


def test_without_a_presence_sensor_nothing_is_started_and_the_presence_work_does_nothing(rig: AgentRig) -> None:
    assert rig.presence is None
    rig.client.broker_accepts()
    rig.client.clear()

    rig.agent.run_presence_work()
    rig.agent.run_presence_work(now=1e9)

    assert rig.client.publishes == []
    assert rig.agent._presence_thread is None


def test_someone_arriving_is_published_once_it_has_held_and_is_retained_at_qos_1(presence_rig: AgentRig) -> None:
    connected(presence_rig)
    fake_presence(presence_rig).set(True)

    assert presence_after(presence_rig, 0.25) == []
    assert presence_after(presence_rig, 0.25) == ["ON"]
    assert presence_after(presence_rig, 5.0) == ["ON"]
    assert presence_publishes(presence_rig.client) == [Published(PRESENCE, "ON", 1, True)]


def test_the_hold_is_counted_from_when_the_reading_first_changed_not_from_each_repeat(presence_rig: AgentRig) -> None:
    connected(presence_rig)

    # A serial sensor repeats the reading many times a second. The repeats do not start the hold again.
    for _ in range(4):
        fake_presence(presence_rig).set(True)
        presence_rig.clock.advance(0.125)

    assert presence_after(presence_rig, 0.0) == ["ON"]


def test_someone_leaving_is_published_as_off(presence_rig: AgentRig) -> None:
    connected(presence_rig)
    fake_presence(presence_rig).set(True)
    presence_after(presence_rig, 1.0)

    fake_presence(presence_rig).set(False)

    assert presence_after(presence_rig, 0.25) == ["ON"]
    assert presence_after(presence_rig, 0.25) == ["ON", "OFF"]


def test_the_first_reading_counts_even_when_nobody_is_there(presence_rig: AgentRig) -> None:
    connected(presence_rig)

    fake_presence(presence_rig).set(False)

    assert presence_after(presence_rig, 1.0) == ["OFF"]


def test_a_flicker_shorter_than_the_hold_is_not_published(presence_rig: AgentRig) -> None:
    connected(presence_rig)
    fake_presence(presence_rig).set(True)
    presence_after(presence_rig, 1.0)

    fake_presence(presence_rig).set(False)
    presence_rig.clock.advance(0.25)
    fake_presence(presence_rig).set(True)

    assert presence_after(presence_rig, 10.0) == ["ON"]


def test_the_reading_callback_only_notes_the_reading_and_publishes_nothing(presence_rig: AgentRig) -> None:
    connected(presence_rig)

    fake_presence(presence_rig).set(True)
    presence_rig.clock.advance(10.0)

    # Time has passed and nobody ran the worker: all that happened is that the reading was noted.
    assert presence_rig.client.publishes == []


def test_the_worker_is_only_woken_when_a_reading_changes_what_it_waits_for(presence_rig: AgentRig) -> None:
    wakes = []
    presence_rig.agent._presence_cond.notify_all = lambda: wakes.append(1)  # type: ignore[method-assign]

    for _ in range(10):
        fake_presence(presence_rig).set(True)
        presence_rig.clock.advance(0.0625)

    # Once, for the first reading that started the hold. The nine repeats change nothing it is waiting for.
    assert wakes == [1]


def test_the_hold_comes_from_the_config_in_milliseconds(
    presence_config: Config, make_agent: Callable[[Config], AgentRig]
) -> None:
    quick = make_agent(replace(presence_config, presence=PresenceConfig(hold_ms=0)))
    slow = make_agent(replace(presence_config, presence=PresenceConfig(hold_ms=3000)))
    for rig in (quick, slow):
        rig.agent.start()
        connected(rig)
        fake_presence(rig).set(True)

    assert presence_after(quick, 0.0) == ["ON"]
    assert presence_after(slow, 2.5) == []
    assert presence_after(slow, 0.5) == ["ON"]


def test_a_change_while_the_broker_is_away_is_remembered_and_published_when_it_is_back(
    presence_rig: AgentRig,
) -> None:
    presence_rig.client.broker_accepts()
    presence_rig.client.connection_drops()
    presence_rig.client.clear()
    fake_presence(presence_rig).set(True)

    assert presence_after(presence_rig, 1.0) == []

    presence_rig.client.broker_accepts()

    assert presence_publishes(presence_rig.client) == [Published(PRESENCE, "ON", 1, True)]


def test_only_the_latest_state_is_published_when_the_broker_comes_back(presence_rig: AgentRig) -> None:
    presence_rig.client.broker_accepts()
    presence_rig.client.connection_drops()
    presence_rig.client.clear()
    fake_presence(presence_rig).set(True)
    presence_after(presence_rig, 1.0)
    fake_presence(presence_rig).set(False)
    presence_after(presence_rig, 1.0)

    presence_rig.client.broker_accepts()

    assert [p.payload for p in presence_publishes(presence_rig.client)] == ["OFF"]


def test_every_connect_publishes_the_current_state_again(presence_rig: AgentRig) -> None:
    connected(presence_rig)
    fake_presence(presence_rig).set(True)
    presence_after(presence_rig, 1.0)
    presence_rig.client.clear()

    presence_rig.client.connection_drops()
    presence_rig.client.broker_accepts()

    assert presence_publishes(presence_rig.client) == [Published(PRESENCE, "ON", 1, True)]


def test_connecting_before_any_reading_has_held_publishes_nothing(presence_rig: AgentRig) -> None:
    presence_rig.client.broker_accepts()
    fake_presence(presence_rig).set(True)
    presence_after(presence_rig, 0.25)
    presence_rig.client.connection_drops()
    presence_rig.client.broker_accepts()

    assert presence_publishes(presence_rig.client) == []


def test_presence_comes_after_availability_on_connect(presence_rig: AgentRig) -> None:
    fake_presence(presence_rig).set(True)
    presence_after(presence_rig, 1.0)

    presence_rig.client.broker_accepts()

    topics_in_order = [p.topic for p in presence_rig.client.publishes]
    assert topics_in_order[0] == AVAILABILITY
    assert topics_in_order.index(PRESENCE) > topics_in_order.index(UPTIME)


def test_every_change_is_logged_at_info_even_while_the_broker_is_away(
    presence_rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        fake_presence(presence_rig).set(True)
        presence_after(presence_rig, 1.0)
        fake_presence(presence_rig).set(False)
        presence_after(presence_rig, 1.0)

    messages = [r.getMessage() for r in caplog.records if r.getMessage().startswith("Presence")]
    assert messages == ["Presence: someone is there", "Presence: nobody"]


def test_a_publish_that_fails_is_logged_quietly_and_the_next_connect_publishes_the_state(
    presence_rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    connected(presence_rig)
    original = presence_rig.client.publish

    def refuse(topic: str, payload: str | None = None, qos: int = 0, retain: bool = False) -> None:
        raise RuntimeError("not connected")

    presence_rig.client.publish = refuse  # type: ignore[method-assign]
    fake_presence(presence_rig).set(True)
    with caplog.at_level(logging.DEBUG, logger="wallcal_agent.agent"):
        presence_after(presence_rig, 1.0)
    presence_rig.client.publish = original  # type: ignore[method-assign]
    presence_rig.client.connection_drops()
    presence_rig.client.broker_accepts()

    assert "Could not publish presence" in caplog.text
    assert [p.payload for p in presence_publishes(presence_rig.client)] == ["ON"]


def test_a_sensor_that_cannot_be_opened_is_one_warning_and_the_agent_carries_on(
    presence_config: Config, make_agent: Callable[[Config], AgentRig], caplog: pytest.LogCaptureFixture
) -> None:
    rig = make_agent(presence_config)
    fake_presence(rig).start_error = "pin GPIO27 is already in use"

    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        rig.agent.start()
        rig.client.broker_accepts()
        rig.agent.run_presence_work()
        rig.agent.stop()

    warnings = [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]
    assert warnings == [
        "Could not open the presence sensor on GPIO27: pin GPIO27 is already in use; carrying on without it"
    ]
    assert "Watching presence" not in caplog.text
    assert rig.client.publishes[0].topic == AVAILABILITY
    assert rig.client.publishes[-1] == Published(AVAILABILITY, "offline", 1, True)
    assert presence_publishes(rig.client) == []
    # The Home Assistant entity still follows the config.
    assert by_topic(rig.client)[PRESENCE_DISCOVERY].payload != ""


def test_a_uart_that_cannot_be_opened_names_the_device(
    presence_config: Config, make_agent: Callable[[Config], AgentRig], caplog: pytest.LogCaptureFixture
) -> None:
    rig = make_agent(replace(presence_config, presence=PresenceConfig(source="uart")))
    fake_presence(rig).start_error = "could not open port /dev/serial0: permission denied"

    with caplog.at_level(logging.WARNING, logger="wallcal_agent.agent"):
        rig.agent.start()

    assert (
        "Could not open the presence sensor on /dev/serial0 (UART): could not open port /dev/serial0: "
        "permission denied; carrying on without it"
    ) in caplog.text


def test_a_sensor_that_could_not_be_opened_is_not_closed_and_gets_no_thread(
    presence_config: Config, system: FakeSystemInfo
) -> None:
    sensor = FakePresence()
    sensor.start_error = "no access"
    agent = Agent(
        presence_config,
        Hardware(system=system, screen=FakeScreen(power=True), presence=sensor),
        client_factory=lambda _: FakeMqttClient(),
        screen_worker=False,
    )

    agent.start()
    try:
        assert agent._presence_thread is None
    finally:
        agent.stop()

    assert sensor.closed is False


def test_stop_closes_the_sensor_before_it_disconnects(presence_config: Config, system: FakeSystemInfo) -> None:
    client = FakeMqttClient()

    class Recording(FakePresence):
        def close(self) -> None:
            client.calls.append("presence closed")
            super().close()

    sensor = Recording()
    agent = Agent(
        presence_config,
        Hardware(system=system, screen=FakeScreen(power=True), presence=sensor),
        client_factory=lambda _: client,
        screen_worker=False,
    )
    agent.start()
    client.broker_accepts()
    client.calls.clear()

    agent.stop()

    assert client.calls.index("presence closed") < client.calls.index(f"publish {AVAILABILITY}")
    assert client.calls.index("presence closed") < client.calls.index("disconnect")
    assert sensor.closed is True


def test_a_clean_stop_leaves_the_retained_presence_alone(presence_rig: AgentRig) -> None:
    connected(presence_rig)
    fake_presence(presence_rig).set(True)
    presence_after(presence_rig, 1.0)
    presence_rig.client.clear()

    presence_rig.agent.stop()

    # Only the availability goes: clearing or flipping the state would tell the app something that is not known.
    assert [p.topic for p in presence_rig.client.publishes] == [AVAILABILITY]


def test_readings_after_stop_are_ignored(presence_rig: AgentRig) -> None:
    connected(presence_rig)
    sensor = fake_presence(presence_rig)
    presence_rig.agent.stop()
    presence_rig.client.clear()

    # A late callback from the sensor's thread, as if it had not quite been closed yet.
    presence_rig.agent._on_presence_reading(True)
    presence_rig.clock.advance(5.0)
    presence_rig.agent.run_presence_work()

    assert sensor.closed is True
    assert presence_publishes(presence_rig.client) == []


def test_stopping_drops_a_change_that_has_not_been_published(presence_rig: AgentRig) -> None:
    connected(presence_rig)
    fake_presence(presence_rig).set(True)
    presence_rig.clock.advance(5.0)

    presence_rig.agent.stop()
    presence_rig.agent.run_presence_work()

    assert presence_publishes(presence_rig.client) == []


def test_discovery_has_the_presence_entity_when_the_sensor_is_on(presence_rig: AgentRig) -> None:
    presence_rig.client.broker_accepts()

    published = by_topic(presence_rig.client)[PRESENCE_DISCOVERY]

    assert published.retain is True
    assert published.payload is not None
    config = json.loads(published.payload)
    assert config["state_topic"] == PRESENCE
    assert config["device_class"] == "occupancy"


def test_discovery_removes_the_presence_entity_when_the_sensor_is_off(rig: AgentRig) -> None:
    rig.client.broker_accepts()

    assert by_topic(rig.client)[PRESENCE_DISCOVERY] == Published(PRESENCE_DISCOVERY, "", 1, True)


def test_discovery_after_home_assistant_restarts_follows_the_presence_setting(presence_rig: AgentRig) -> None:
    presence_rig.client.broker_accepts()
    presence_rig.client.clear()

    presence_rig.client.message_arrives("homeassistant/status", "online")

    expected = discovery_messages(
        "homeassistant", "hallway", __version__, 60, button=False, presence=True, light=False, light_report_seconds=30
    )
    assert presence_rig.client.publishes == [Published(m.topic, m.payload, 1, True) for m in expected]


# With the real worker thread. The logic is covered above without threads; these check the threading itself. They use
# the real clock, so the holds are short.


class ThreadedPresence:
    """An agent with its own presence worker, and a client that notes which thread published each state."""

    def __init__(self, config: Config, hold_ms: int = 50) -> None:
        self.threads: list[str] = []
        outer = self

        class Client(FakeMqttClient):
            def publish(
                self, topic: str, payload: str | None = None, qos: int = 0, retain: bool = False
            ) -> FakeMessageInfo:
                if topic == PRESENCE:
                    outer.threads.append(threading.current_thread().name)
                return super().publish(topic, payload, qos, retain)

        self.client = Client()
        self.sensor = FakePresence()
        self.agent = Agent(
            replace(config, sensors=SensorsConfig(presence=True), presence=PresenceConfig(hold_ms=hold_ms)),
            Hardware(system=FakeSystemInfo(), screen=FakeScreen(power=True), presence=self.sensor),
            client_factory=lambda _: self.client,
            screen_worker=False,
        )
        self.agent.start()

    def states(self) -> list[str]:
        return [p.payload or "" for p in list(presence_publishes(self.client))]


def test_the_worker_thread_publishes_a_state_after_the_hold(config: Config) -> None:
    rig = ThreadedPresence(config)
    try:
        rig.client.broker_accepts()
        rig.sensor.set(True)

        assert wait_until(lambda: rig.states() == ["ON"])
        rig.sensor.set(False)
        assert wait_until(lambda: rig.states() == ["ON", "OFF"])
    finally:
        rig.agent.stop()

    # Never on the thread that set the reading (the sensor's own, here the test's).
    assert rig.threads == ["wallcal-presence", "wallcal-presence"]


def test_the_worker_thread_drops_a_flicker(config: Config) -> None:
    rig = ThreadedPresence(config, hold_ms=300)
    try:
        rig.client.broker_accepts()
        rig.sensor.set(True)
        assert wait_until(lambda: rig.states() == ["ON"], timeout=3)
        rig.sensor.set(False)
        rig.sensor.set(True)
        time.sleep(0.5)
    finally:
        rig.agent.stop()

    assert rig.states() == ["ON"]


def test_the_presence_worker_thread_is_a_daemon_and_stop_ends_it(config: Config) -> None:
    rig = ThreadedPresence(config)
    thread = rig.agent._presence_thread
    assert thread is not None and thread.is_alive() and thread.daemon
    assert thread.name == "wallcal-presence"

    rig.agent.stop()

    assert not thread.is_alive()
    assert rig.sensor.closed is True


def test_stop_does_not_wait_for_a_long_presence_hold(config: Config) -> None:
    rig = ThreadedPresence(config, hold_ms=10000)
    rig.client.broker_accepts()
    rig.sensor.set(True)
    time.sleep(0.05)
    thread = rig.agent._presence_thread
    assert thread is not None

    before = time.monotonic()
    rig.agent.stop()

    assert time.monotonic() - before < 1.5
    assert not thread.is_alive()


# The light sensor. As with the others, the rig has no worker thread: a test sets the fake sensor's reading, moves the
# clock and calls `run_light_work()` when the worker would have woken. The settings are the config's defaults: a change
# of 10% and half a lux, and at least every 30 s.


def light_publishes(client: FakeMqttClient) -> list[Published]:
    return [p for p in client.publishes if p.topic == ILLUMINANCE]


def fake_light(rig: AgentRig) -> FakeLight:
    assert rig.light is not None
    return rig.light


def light_after(rig: AgentRig, seconds: float, lux: float | None = None) -> list[str]:
    """Lets time pass, sets the room's light if told to, lets the worker take a sample, and returns every reading
    published so far."""
    rig.clock.advance(seconds)
    if lux is not None:
        fake_light(rig).lux = lux
    rig.agent.run_light_work()
    return [p.payload or "" for p in light_publishes(rig.client)]


def test_start_logs_which_chip_is_read_where(
    light_config: Config, make_agent: Callable[[Config], AgentRig], caplog: pytest.LogCaptureFixture
) -> None:
    veml = make_agent(light_config)
    bh = make_agent(replace(light_config, light=LightConfig(chip="bh1750", bus=0, address=0x5C)))

    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        veml.agent.start()
        bh.agent.start()

    messages = [r.getMessage() for r in caplog.records if r.name == "wallcal_agent.agent"]
    assert "Reading the light sensor (VEML7700 at 0x10 on /dev/i2c-1)" in messages
    assert "Reading the light sensor (BH1750 at 0x5c on /dev/i2c-0)" in messages


def test_start_does_not_read_the_sensor_because_the_first_read_is_what_opens_it(light_rig: AgentRig) -> None:
    assert fake_light(light_rig).read_count == 0
    assert fake_light(light_rig).closed is False


def test_without_a_light_sensor_nothing_is_started_and_the_light_work_does_nothing(rig: AgentRig) -> None:
    assert rig.light is None
    rig.client.broker_accepts()
    rig.client.clear()

    rig.agent.run_light_work()
    rig.agent.run_light_work(now=1e9)

    assert rig.client.publishes == []
    assert rig.agent._light_thread is None
    assert rig.agent._light_reporter is None


def test_the_first_reading_is_published_at_qos_1_and_not_retained(light_rig: AgentRig) -> None:
    connected(light_rig)
    fake_light(light_rig).lux = 430.0

    assert light_after(light_rig, 0.0) == ["430"]
    assert light_publishes(light_rig.client) == [Published(ILLUMINANCE, "430", 1, False)]


def test_the_payload_is_the_contracts_text_form_of_the_lux(light_rig: AgentRig) -> None:
    connected(light_rig)

    assert light_after(light_rig, 0.0, lux=12.504) == ["12.5"]
    assert light_after(light_rig, 1.0, lux=0.0) == ["12.5", "0"]


def test_a_small_change_is_not_published(light_rig: AgentRig) -> None:
    connected(light_rig)
    light_after(light_rig, 0.0, lux=100.0)

    assert light_after(light_rig, 1.0, lux=105.0) == ["100"]
    assert light_after(light_rig, 1.0, lux=95.5) == ["100"]
    # Every sample was still taken.
    assert fake_light(light_rig).read_count == 3


def test_a_meaningful_change_is_published(light_rig: AgentRig) -> None:
    connected(light_rig)
    light_after(light_rig, 0.0, lux=100.0)

    assert light_after(light_rig, 1.0, lux=110.0) == ["100", "110"]
    assert light_after(light_rig, 1.0, lux=60.0) == ["100", "110", "60"]


def test_a_change_in_the_dark_must_be_at_least_the_lux_floor(light_rig: AgentRig) -> None:
    connected(light_rig)
    light_after(light_rig, 0.0, lux=1.0)

    assert light_after(light_rig, 1.0, lux=1.25) == ["1"]
    assert light_after(light_rig, 1.0, lux=1.5) == ["1", "1.5"]


def test_a_steady_reading_is_published_again_every_report_interval(light_rig: AgentRig) -> None:
    connected(light_rig)
    light_after(light_rig, 0.0, lux=100.0)

    assert light_after(light_rig, 29.0) == ["100"]
    assert light_after(light_rig, 1.0) == ["100", "100"]
    assert light_after(light_rig, 29.0) == ["100", "100"]
    assert light_after(light_rig, 1.0) == ["100", "100", "100"]


def test_the_thresholds_and_the_interval_come_from_the_config(
    light_config: Config, make_agent: Callable[[Config], AgentRig]
) -> None:
    rig = make_agent(
        replace(light_config, light=LightConfig(change_percent=50, change_lux=20.0, report_seconds=5)),
    )
    rig.agent.start()
    connected(rig)
    light_after(rig, 0.0, lux=100.0)

    assert light_after(rig, 1.0, lux=140.0) == ["100"]
    assert light_after(rig, 1.0, lux=150.0) == ["100", "150"]
    assert light_after(rig, 4.0) == ["100", "150"]
    assert light_after(rig, 1.0) == ["100", "150", "150"]


def test_the_time_can_be_given_to_the_work_and_not_only_read_from_the_clock(light_rig: AgentRig) -> None:
    connected(light_rig)
    fake_light(light_rig).lux = 100.0
    light_rig.agent.run_light_work(now=500.0)
    light_rig.agent.run_light_work(now=529.0)

    assert len(light_publishes(light_rig.client)) == 1

    light_rig.agent.run_light_work(now=530.0)

    assert len(light_publishes(light_rig.client)) == 2


def test_nothing_is_published_while_the_broker_is_away(light_rig: AgentRig) -> None:
    light_rig.client.broker_accepts()
    light_after(light_rig, 0.0, lux=100.0)
    light_rig.client.connection_drops()
    light_rig.client.clear()

    assert light_after(light_rig, 1.0, lux=500.0) == []
    assert light_after(light_rig, 60.0, lux=500.0) == []
    # It is still read, so a fault is still noticed.
    assert fake_light(light_rig).read_count == 3


def test_nothing_is_published_before_the_first_connection(light_rig: AgentRig) -> None:
    assert light_after(light_rig, 0.0, lux=100.0) == []
    assert light_after(light_rig, 60.0) == []


def test_the_first_sample_after_connecting_is_published_even_if_it_was_read_before(light_rig: AgentRig) -> None:
    light_after(light_rig, 0.0, lux=100.0)
    light_rig.client.broker_accepts()
    light_rig.client.clear()

    assert light_after(light_rig, 1.0) == ["100"]


def test_a_reading_taken_while_the_broker_was_away_is_not_remembered_as_published(light_rig: AgentRig) -> None:
    light_rig.client.broker_accepts()
    light_after(light_rig, 0.0, lux=100.0)
    light_rig.client.connection_drops()
    light_after(light_rig, 1.0, lux=500.0)
    light_rig.client.broker_accepts()
    light_rig.client.clear()

    # Had the 500 been counted as published, this reading would look like no change from it.
    assert light_after(light_rig, 1.0, lux=500.0) == ["500"]


def test_every_connect_publishes_the_next_reading_again_even_if_nothing_has_changed(light_rig: AgentRig) -> None:
    connected(light_rig)
    light_after(light_rig, 0.0, lux=100.0)
    light_rig.client.connection_drops()
    light_rig.client.broker_accepts()
    light_rig.client.clear()

    assert light_after(light_rig, 1.0) == ["100"]
    assert light_after(light_rig, 1.0) == ["100"]


def test_connecting_publishes_no_reading_by_itself(light_rig: AgentRig) -> None:
    light_after(light_rig, 0.0, lux=100.0)

    light_rig.client.broker_accepts()

    assert light_publishes(light_rig.client) == []


def test_a_reading_is_never_saved_for_later(light_rig: AgentRig) -> None:
    connected(light_rig)
    light_rig.client.connection_drops()
    light_after(light_rig, 0.0, lux=100.0)
    light_rig.client.broker_accepts()

    # Unlike presence, nothing is published on connect: the next sample is what the new connection hears.
    assert light_publishes(light_rig.client) == []


def test_a_failed_reading_is_one_warning_without_a_traceback_and_publishes_nothing(
    light_rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    connected(light_rig)
    fake_light(light_rig).error = "[Errno 121] Remote I/O error"

    with caplog.at_level(logging.DEBUG, logger="wallcal_agent.agent"):
        light_after(light_rig, 0.0)

    records = [r for r in caplog.records if r.levelno >= logging.WARNING]
    assert [r.getMessage() for r in records] == [
        "Could not read the light sensor: [Errno 121] Remote I/O error; will keep trying"
    ]
    assert records[0].exc_info is None
    assert light_publishes(light_rig.client) == []


def test_the_same_light_failure_over_and_over_warns_once_then_logs_at_debug(
    light_rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    connected(light_rig)
    fake_light(light_rig).error = "no answer"

    with caplog.at_level(logging.DEBUG, logger="wallcal_agent.agent"):
        for _ in range(4):
            light_after(light_rig, 1.0)

    text = "Could not read the light sensor: no answer; will keep trying"
    assert [r.levelname for r in caplog.records if r.getMessage() == text] == ["WARNING", "DEBUG", "DEBUG", "DEBUG"]


def test_a_different_failure_warns_again(light_rig: AgentRig, caplog: pytest.LogCaptureFixture) -> None:
    connected(light_rig)

    with caplog.at_level(logging.WARNING, logger="wallcal_agent.agent"):
        fake_light(light_rig).error = "no answer"
        light_after(light_rig, 1.0)
        fake_light(light_rig).error = "/dev/i2c-1 is not there; is I2C switched on in raspi-config?"
        light_after(light_rig, 1.0)

    assert [r.getMessage() for r in caplog.records] == [
        "Could not read the light sensor: no answer; will keep trying",
        "Could not read the light sensor: /dev/i2c-1 is not there; is I2C switched on in raspi-config?; "
        "will keep trying",
    ]


def test_the_first_good_reading_after_a_failure_says_so_once(
    light_rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    connected(light_rig)
    fake_light(light_rig).error = "no answer"
    light_after(light_rig, 1.0)
    fake_light(light_rig).error = None
    caplog.clear()

    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        assert light_after(light_rig, 1.0, lux=100.0) == ["100"]
        light_after(light_rig, 1.0, lux=100.0)
        light_after(light_rig, 1.0, lux=300.0)

    assert [r.getMessage() for r in caplog.records] == ["The light sensor is reading again"]
    assert [r.levelname for r in caplog.records] == ["INFO"]


def test_a_failure_after_a_recovery_warns_again(light_rig: AgentRig, caplog: pytest.LogCaptureFixture) -> None:
    connected(light_rig)
    fake_light(light_rig).error = "no answer"

    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        light_after(light_rig, 1.0)
        fake_light(light_rig).error = None
        light_after(light_rig, 1.0, lux=100.0)
        fake_light(light_rig).error = "no answer"
        light_after(light_rig, 1.0)

    assert [r.levelname for r in caplog.records] == ["WARNING", "INFO", "WARNING"]


def test_a_failure_is_logged_while_the_broker_is_away_too(
    light_rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    fake_light(light_rig).error = "no answer"

    with caplog.at_level(logging.WARNING, logger="wallcal_agent.agent"):
        light_after(light_rig, 1.0)

    assert "Could not read the light sensor: no answer" in caplog.text


def test_a_failure_does_not_forget_what_was_published(light_rig: AgentRig) -> None:
    connected(light_rig)
    light_after(light_rig, 0.0, lux=100.0)
    fake_light(light_rig).error = "no answer"
    light_after(light_rig, 5.0)
    fake_light(light_rig).error = None

    # Not published again: nothing has changed, and it is not yet the report interval since the last one.
    assert light_after(light_rig, 5.0, lux=100.0) == ["100"]


def test_a_publish_that_fails_is_logged_quietly_and_the_sensor_carries_on(
    light_rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    connected(light_rig)
    original = light_rig.client.publish

    def refuse(topic: str, payload: str | None = None, qos: int = 0, retain: bool = False) -> None:
        raise RuntimeError("not connected")

    light_rig.client.publish = refuse  # type: ignore[method-assign]
    with caplog.at_level(logging.DEBUG, logger="wallcal_agent.agent"):
        light_after(light_rig, 0.0, lux=100.0)
    light_rig.client.publish = original  # type: ignore[method-assign]

    assert "Could not publish the light reading" in caplog.text
    assert [r for r in caplog.records if r.levelno >= logging.WARNING] == []
    assert light_after(light_rig, 1.0, lux=300.0) == ["300"]


def test_a_sensor_that_gives_a_nonsense_reading_does_not_stop_the_work(
    light_rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    connected(light_rig)

    with caplog.at_level(logging.DEBUG, logger="wallcal_agent.agent"):
        assert light_after(light_rig, 0.0, lux=-5.0) == []
    assert "cannot format an illuminance" in caplog.text
    assert light_after(light_rig, 1.0, lux=100.0) == ["100"]


def test_stop_closes_the_light_sensor_before_it_disconnects(light_config: Config, system: FakeSystemInfo) -> None:
    client = FakeMqttClient()

    class Recording(FakeLight):
        def close(self) -> None:
            client.calls.append("light closed")
            super().close()

    sensor = Recording(lux=100.0)
    agent = Agent(
        light_config,
        Hardware(system=system, screen=FakeScreen(power=True), light=sensor),
        client_factory=lambda _: client,
        screen_worker=False,
        light_worker=False,
    )
    agent.start()
    client.broker_accepts()
    client.calls.clear()

    agent.stop()

    assert client.calls.index("light closed") < client.calls.index(f"publish {AVAILABILITY}")
    assert client.calls.index("light closed") < client.calls.index("disconnect")
    assert sensor.closed is True


def test_stop_closes_a_sensor_that_was_never_read(light_rig: AgentRig) -> None:
    light_rig.agent.stop()

    assert fake_light(light_rig).closed is True
    assert fake_light(light_rig).read_count == 0


def test_stopping_twice_closes_the_sensor_once_over_harmlessly(light_rig: AgentRig) -> None:
    light_rig.agent.stop()
    light_rig.agent.stop()

    assert fake_light(light_rig).closed is True


def test_without_a_light_sensor_stop_has_nothing_to_close(rig: AgentRig) -> None:
    rig.agent.stop()

    assert rig.light is None


def test_a_sample_after_stop_reads_nothing_and_publishes_nothing(light_rig: AgentRig) -> None:
    connected(light_rig)
    light_rig.agent.stop()
    light_rig.client.clear()

    assert light_after(light_rig, 1.0, lux=100.0) == []
    assert fake_light(light_rig).read_count == 0


def test_a_sample_that_was_being_read_when_stop_came_is_not_published(light_rig: AgentRig) -> None:
    connected(light_rig)
    sensor = fake_light(light_rig)
    read = sensor.read_lux

    def read_while_stopping() -> float:
        lux = read()
        light_rig.agent.stop()
        return lux

    sensor.read_lux = read_while_stopping  # type: ignore[method-assign]
    sensor.lux = 100.0
    light_rig.client.clear()
    light_rig.agent.run_light_work()

    assert light_publishes(light_rig.client) == []


def test_discovery_has_the_illuminance_entity_when_the_sensor_is_on(light_rig: AgentRig) -> None:
    light_rig.client.broker_accepts()

    published = by_topic(light_rig.client)[ILLUMINANCE_DISCOVERY]

    assert published.retain is True
    assert published.payload is not None
    config = json.loads(published.payload)
    assert config["state_topic"] == ILLUMINANCE
    assert config["device_class"] == "illuminance"
    assert config["unit_of_measurement"] == "lx"
    # Three report intervals of 30 s, and not three diagnostics intervals of 60 s.
    assert config["expire_after"] == 90


def test_the_entitys_expiry_follows_the_configured_report_interval(
    light_config: Config, make_agent: Callable[[Config], AgentRig]
) -> None:
    rig = make_agent(replace(light_config, light=LightConfig(report_seconds=120)))
    rig.agent.start()
    rig.client.broker_accepts()

    payload = by_topic(rig.client)[ILLUMINANCE_DISCOVERY].payload

    assert payload is not None
    assert json.loads(payload)["expire_after"] == 360


def test_discovery_removes_the_illuminance_entity_when_the_sensor_is_off(rig: AgentRig) -> None:
    rig.client.broker_accepts()

    assert by_topic(rig.client)[ILLUMINANCE_DISCOVERY] == Published(ILLUMINANCE_DISCOVERY, "", 1, True)


def test_the_entity_is_still_announced_when_the_sensor_cannot_be_read(light_rig: AgentRig) -> None:
    fake_light(light_rig).error = "no answer"
    light_rig.client.broker_accepts()
    light_after(light_rig, 1.0)

    assert by_topic(light_rig.client)[ILLUMINANCE_DISCOVERY].payload != ""


def test_discovery_after_home_assistant_restarts_follows_the_light_setting(light_rig: AgentRig) -> None:
    light_rig.client.broker_accepts()
    light_rig.client.clear()

    light_rig.client.message_arrives("homeassistant/status", "online")

    expected = discovery_messages(
        "homeassistant", "hallway", __version__, 60, button=False, presence=False, light=True, light_report_seconds=30
    )
    assert light_rig.client.publishes == [Published(m.topic, m.payload, 1, True) for m in expected]


# With the real worker thread. The logic is covered above without threads; these check the threading itself. They use
# the real clock, so the sample time is the shortest the config allows.


class ThreadedLight:
    """An agent with its own light worker, and a client that notes which thread published each reading."""

    def __init__(self, config: Config, sample_ms: int = 200, sensor: FakeLight | None = None) -> None:
        self.threads: list[str] = []
        outer = self

        class Client(FakeMqttClient):
            def publish(
                self, topic: str, payload: str | None = None, qos: int = 0, retain: bool = False
            ) -> FakeMessageInfo:
                if topic == ILLUMINANCE:
                    outer.threads.append(threading.current_thread().name)
                return super().publish(topic, payload, qos, retain)

        self.client = Client()
        self.sensor = sensor or FakeLight(lux=100.0)
        self.agent = Agent(
            replace(config, sensors=SensorsConfig(light=True), light=LightConfig(sample_ms=sample_ms)),
            Hardware(system=FakeSystemInfo(), screen=FakeScreen(power=True), light=self.sensor),
            client_factory=lambda _: self.client,
            screen_worker=False,
        )
        self.agent.start()

    def readings(self) -> list[str]:
        return [p.payload or "" for p in list(light_publishes(self.client))]


def test_the_worker_thread_reads_at_once_and_then_every_sample_and_publishes_changes(config: Config) -> None:
    rig = ThreadedLight(config)
    try:
        assert wait_until(lambda: rig.sensor.read_count >= 1)
        rig.client.broker_accepts()

        assert wait_until(lambda: rig.readings() == ["100"])
        rig.sensor.lux = 300.0
        assert wait_until(lambda: rig.readings() == ["100", "300"])
    finally:
        rig.agent.stop()

    # Never on the thread that connected (the test's, here).
    assert rig.threads == ["wallcal-light", "wallcal-light"]


def test_the_worker_thread_waits_the_sample_time_between_readings(config: Config) -> None:
    times: list[float] = []

    class Timed(FakeLight):
        def read_lux(self) -> float:
            times.append(time.monotonic())
            return super().read_lux()

    rig = ThreadedLight(config, sample_ms=200, sensor=Timed(lux=100.0))
    try:
        assert wait_until(lambda: len(times) >= 4)
    finally:
        rig.agent.stop()

    # Counted from the due time, so one late sample is followed by an early one, but four take three intervals.
    assert times[3] - times[0] >= 0.55, times


def test_the_worker_thread_carries_on_after_a_failure_and_after_the_sensor_comes_back(config: Config) -> None:
    sensor = FakeLight(lux=100.0)
    sensor.error = "no answer"
    rig = ThreadedLight(config, sensor=sensor)
    try:
        rig.client.broker_accepts()
        assert wait_until(lambda: sensor.read_count >= 2)
        assert rig.readings() == []
        sensor.error = None

        assert wait_until(lambda: rig.readings() == ["100"])
    finally:
        rig.agent.stop()


def test_the_light_worker_thread_is_a_daemon_and_stop_ends_it(config: Config) -> None:
    rig = ThreadedLight(config)
    thread = rig.agent._light_thread
    assert thread is not None and thread.is_alive() and thread.daemon
    assert thread.name == "wallcal-light"

    rig.agent.stop()

    assert not thread.is_alive()
    assert rig.sensor.closed is True


def test_stop_does_not_wait_for_a_long_sample_time(config: Config) -> None:
    rig = ThreadedLight(config, sample_ms=60000)
    assert wait_until(lambda: rig.sensor.read_count == 1)
    thread = rig.agent._light_thread
    assert thread is not None

    before = time.monotonic()
    rig.agent.stop()

    assert time.monotonic() - before < 1.5
    assert not thread.is_alive()
    assert rig.sensor.read_count == 1


def test_stop_does_not_wait_longer_than_a_reading_may_take(
    config: Config, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setattr(agent_module, "LIGHT_STOP_TIMEOUT", 0.1)
    release = threading.Event()

    class Stuck(FakeLight):
        def read_lux(self) -> float:
            release.wait(10)
            return super().read_lux()

    rig = ThreadedLight(config, sensor=Stuck(lux=100.0))
    thread = rig.agent._light_thread
    assert thread is not None
    try:
        with caplog.at_level(logging.WARNING, logger="wallcal_agent.agent"):
            before = time.monotonic()
            rig.agent.stop()

        assert time.monotonic() - before < 1.5
        assert thread.is_alive()
        assert "A light sensor reading is still running; stopping without waiting for it" in caplog.text
    finally:
        release.set()
        thread.join(timeout=5)
    # A reading that finishes after the stop publishes nothing.
    assert rig.readings() == []


# The offline fallback. As with the others, the rig has no worker thread: a test moves the clock and calls
# `run_presence_work()`, `run_fallback_work()` and `run_screen_work()` when the workers would have woken. The settings
# are the defaults: in charge after 5 minutes without the app, screen off after 10 minutes with nobody there.

APP_AVAILABILITY = "wallcal/hallway/availability"
MINUTE = 60.0
FALLBACK_LOGGER = "wallcal_agent.agent"


def app_says(rig: AgentRig, payload: str, retain: bool = True) -> None:
    rig.client.message_arrives(APP_AVAILABILITY, payload, retain=retain)


def presence_becomes(rig: AgentRig, present: bool) -> None:
    """The sensor reports, the hold passes and the agent confirms it."""
    assert rig.presence is not None
    rig.presence.set(present)
    rig.clock.advance(1)
    rig.agent.run_presence_work()


def fallback_after(rig: AgentRig, seconds: float) -> None:
    """Moves the clock on and lets the fallback work, as its thread would have."""
    rig.clock.advance(seconds)
    rig.agent.run_fallback_work()


def panel_requests(rig: AgentRig) -> list[bool]:
    """What the screen worker is made to apply now."""
    rig.screen.set_calls.clear()
    rig.agent.run_screen_work()
    return list(rig.screen.set_calls)


def in_charge(rig: AgentRig) -> bool:
    return rig.agent._fallback_in_charge()


def test_the_app_availability_is_subscribed_to_on_every_connect_when_the_fallback_is_in_use(
    fallback_rig: AgentRig,
) -> None:
    fallback_rig.client.broker_accepts()
    assert (APP_AVAILABILITY, 1) in fallback_rig.client.subscriptions

    fallback_rig.client.subscriptions.clear()
    fallback_rig.client.connection_drops()
    fallback_rig.client.broker_accepts()
    assert (APP_AVAILABILITY, 1) in fallback_rig.client.subscriptions


def test_the_app_availability_is_not_subscribed_to_when_the_fallback_is_off(
    presence_config: Config, make_agent: Callable[[Config], AgentRig]
) -> None:
    rig = make_agent(replace(presence_config, fallback=FallbackConfig(enabled=False)))
    rig.agent.start()
    rig.client.broker_accepts()

    assert APP_AVAILABILITY not in [topic for topic, _ in rig.client.subscriptions]


def test_the_app_availability_is_subscribed_to_without_a_presence_sensor(rig: AgentRig) -> None:
    rig.client.broker_accepts()

    assert APP_AVAILABILITY in [topic for topic, _ in rig.client.subscriptions]


def test_the_app_availability_is_subscribed_to_when_the_sensor_could_not_be_opened(
    presence_config: Config, make_agent: Callable[[Config], AgentRig]
) -> None:
    rig = make_agent(presence_config)
    assert rig.presence is not None
    rig.presence.start_error = "no access"
    rig.agent.start()
    rig.client.broker_accepts()

    assert APP_AVAILABILITY in [topic for topic, _ in rig.client.subscriptions]
    assert rig.agent._fallback is not None


def test_start_says_the_fallback_is_on_and_with_what_times(
    presence_config: Config, make_agent: Callable[[Config], AgentRig], caplog: pytest.LogCaptureFixture
) -> None:
    rig = make_agent(replace(presence_config, fallback=FallbackConfig(timeout_minutes=3, off_after_minutes=7)))
    with caplog.at_level(logging.INFO, logger=FALLBACK_LOGGER):
        rig.agent.start()

    assert (
        "Offline fallback: on (takes over after 3 min without the app; screen off after 7 min with nobody there, "
        "and at the screen-off times)" in caplog.text
    )


def test_start_says_the_fallback_is_on_for_the_timetable_alone_without_a_presence_sensor(
    config: Config, make_agent: Callable[[Config], AgentRig], caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.INFO, logger=FALLBACK_LOGGER):
        make_agent(config).agent.start()

    assert (
        "Offline fallback: on (takes over after 5 min without the app; follows the screen-off times only, "
        "as there is no presence sensor)" in caplog.text
    )


def test_start_says_the_fallback_is_off(
    presence_config: Config, make_agent: Callable[[Config], AgentRig], caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.INFO, logger=FALLBACK_LOGGER):
        make_agent(replace(presence_config, fallback=FallbackConfig(enabled=False))).agent.start()

    assert "Offline fallback: off" in caplog.text
    assert "Offline fallback: on" not in caplog.text


def test_it_takes_over_after_the_timeout_with_the_app_offline(
    fallback_rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    fallback_rig.client.broker_accepts()
    app_says(fallback_rig, "offline")

    with caplog.at_level(logging.INFO, logger=FALLBACK_LOGGER):
        fallback_after(fallback_rig, 5 * MINUTE - 1)
        assert "looking after the screen" not in caplog.text
        assert in_charge(fallback_rig) is False
        fallback_after(fallback_rig, 1)

    assert in_charge(fallback_rig) is True
    assert [r.levelno for r in caplog.records if "looking after" in r.message] == [logging.WARNING]
    assert "The app has been away for 5 minutes; the agent is looking after the screen until it is back" in caplog.text


def test_it_takes_over_when_the_broker_cannot_be_reached(fallback_rig: AgentRig) -> None:
    fallback_rig.client.broker_unreachable()
    fallback_after(fallback_rig, 5 * MINUTE)

    assert in_charge(fallback_rig) is True


def test_it_takes_over_when_nothing_is_heard_from_the_app(fallback_rig: AgentRig) -> None:
    fallback_rig.client.broker_accepts()
    fallback_after(fallback_rig, 5 * MINUTE)

    assert in_charge(fallback_rig) is True


def test_it_counts_from_the_start_of_the_agent_when_the_broker_was_never_there(fallback_rig: AgentRig) -> None:
    fallback_after(fallback_rig, 4 * MINUTE)
    assert in_charge(fallback_rig) is False
    fallback_after(fallback_rig, MINUTE)

    assert in_charge(fallback_rig) is True


def test_an_app_that_is_online_never_lets_it_take_over(
    fallback_rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    fallback_rig.client.broker_accepts()
    app_says(fallback_rig, "online")

    with caplog.at_level(logging.INFO, logger=FALLBACK_LOGGER):
        fallback_after(fallback_rig, 60 * MINUTE)

    assert in_charge(fallback_rig) is False
    assert "looking after" not in caplog.text


def test_an_app_that_comes_back_before_the_timeout_starts_the_wait_afresh(fallback_rig: AgentRig) -> None:
    fallback_rig.client.broker_accepts()
    fallback_after(fallback_rig, 4 * MINUTE)
    app_says(fallback_rig, "online")
    fallback_after(fallback_rig, MINUTE)
    app_says(fallback_rig, "offline")

    fallback_after(fallback_rig, 4 * MINUTE)
    assert in_charge(fallback_rig) is False
    fallback_after(fallback_rig, MINUTE)
    assert in_charge(fallback_rig) is True


def test_the_apps_availability_arriving_after_the_connect_is_what_counts(fallback_rig: AgentRig) -> None:
    # Before the connect there is nothing heard, so the app is down; the retained "online" that follows the connect
    # is the first thing heard on it.
    fallback_after(fallback_rig, 4 * MINUTE)
    fallback_rig.client.broker_accepts()
    app_says(fallback_rig, "online")

    fallback_after(fallback_rig, 10 * MINUTE)

    assert in_charge(fallback_rig) is False


def test_a_connect_forgets_what_was_heard_on_the_last_one(fallback_rig: AgentRig) -> None:
    fallback_rig.client.broker_accepts()
    app_says(fallback_rig, "online")
    fallback_rig.client.connection_drops()
    fallback_rig.client.broker_accepts()

    fallback_after(fallback_rig, 5 * MINUTE)

    assert in_charge(fallback_rig) is True


def test_losing_the_connection_makes_the_app_down(fallback_rig: AgentRig) -> None:
    fallback_rig.client.broker_accepts()
    app_says(fallback_rig, "online")
    fallback_after(fallback_rig, 10 * MINUTE)
    fallback_rig.client.connection_drops()

    fallback_after(fallback_rig, 4 * MINUTE)
    assert in_charge(fallback_rig) is False
    fallback_after(fallback_rig, MINUTE)
    assert in_charge(fallback_rig) is True


def test_a_cleared_availability_counts_as_down_without_a_warning(
    fallback_rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    fallback_rig.client.broker_accepts()
    app_says(fallback_rig, "online")
    with caplog.at_level(logging.WARNING, logger=FALLBACK_LOGGER):
        app_says(fallback_rig, "")
    assert caplog.text == ""
    fallback_after(fallback_rig, 5 * MINUTE)

    assert in_charge(fallback_rig) is True


def test_a_bad_availability_counts_as_down_and_is_logged_shortened(
    fallback_rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    fallback_rig.client.broker_accepts()
    app_says(fallback_rig, "online")
    with caplog.at_level(logging.WARNING, logger=FALLBACK_LOGGER):
        app_says(fallback_rig, "maybe" * 100)
    fallback_after(fallback_rig, 5 * MINUTE)

    assert in_charge(fallback_rig) is True
    assert f"{APP_AVAILABILITY}: expected" in caplog.text
    assert "maybe" * 7 not in caplog.text


def test_the_availability_of_the_pi_itself_is_not_the_apps(fallback_rig: AgentRig) -> None:
    fallback_rig.client.broker_accepts()
    fallback_rig.client.message_arrives(AVAILABILITY, "online", retain=True)

    fallback_after(fallback_rig, 5 * MINUTE)

    assert in_charge(fallback_rig) is True


def test_someone_arriving_while_in_charge_turns_the_panel_on(
    fallback_rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    fallback_rig.client.broker_accepts()
    presence_becomes(fallback_rig, False)
    fallback_rig.agent.run_screen_work()
    fallback_after(fallback_rig, 5 * MINUTE)
    fallback_rig.screen.power = False

    with caplog.at_level(logging.INFO, logger=FALLBACK_LOGGER):
        presence_becomes(fallback_rig, True)
        fallback_rig.agent.run_fallback_work()

    assert panel_requests(fallback_rig) == [True]
    assert "Offline fallback: someone is there, turning the panel on" in caplog.text


def test_someone_arriving_before_it_takes_over_does_nothing(fallback_rig: AgentRig) -> None:
    fallback_rig.client.broker_accepts()
    presence_becomes(fallback_rig, False)
    presence_becomes(fallback_rig, True)
    fallback_after(fallback_rig, 5 * MINUTE)

    assert in_charge(fallback_rig) is True
    assert panel_requests(fallback_rig) == []


def test_presence_that_changed_before_it_took_over_is_remembered(fallback_rig: AgentRig) -> None:
    # Nobody since before the take-over: the wait for an empty room counts from the take-over, not from the change.
    fallback_rig.client.broker_accepts()
    presence_becomes(fallback_rig, False)
    fallback_after(fallback_rig, 5 * MINUTE)
    assert panel_requests(fallback_rig) == []

    fallback_after(fallback_rig, 10 * MINUTE - 2)
    assert panel_requests(fallback_rig) == []
    fallback_after(fallback_rig, 2)

    assert panel_requests(fallback_rig) == [False]


def test_nobody_for_the_wait_turns_the_panel_off_once(fallback_rig: AgentRig, caplog: pytest.LogCaptureFixture) -> None:
    fallback_rig.client.broker_accepts()
    fallback_after(fallback_rig, 5 * MINUTE)
    presence_becomes(fallback_rig, False)

    with caplog.at_level(logging.INFO, logger=FALLBACK_LOGGER):
        fallback_after(fallback_rig, 10 * MINUTE - 2)
        assert panel_requests(fallback_rig) == []
        fallback_after(fallback_rig, 1)
        fallback_after(fallback_rig, 10 * MINUTE)

    assert panel_requests(fallback_rig) == [False]
    assert caplog.text.count("Offline fallback: nobody for 10 minutes, turning the panel off") == 1
    fallback_after(fallback_rig, 60 * MINUTE)
    assert panel_requests(fallback_rig) == []


def test_the_panel_is_switched_by_the_screen_worker_and_not_by_the_fallback(fallback_rig: AgentRig) -> None:
    fallback_rig.client.broker_accepts()
    fallback_rig.agent.run_screen_work()
    fallback_rig.screen.set_calls.clear()
    presence_becomes(fallback_rig, False)
    fallback_after(fallback_rig, 15 * MINUTE)

    assert fallback_rig.screen.set_calls == []
    fallback_rig.agent.run_screen_work()
    assert fallback_rig.screen.set_calls == [False]
    # And the state is published as for any other request.
    assert by_topic(fallback_rig.client)[SCREEN_STATE].payload == topics.screen_payload(False)


def test_presence_changes_while_the_app_is_up_are_remembered_for_the_take_over(fallback_rig: AgentRig) -> None:
    fallback_rig.client.broker_accepts()
    app_says(fallback_rig, "online")
    presence_becomes(fallback_rig, False)
    fallback_after(fallback_rig, 20 * MINUTE)
    assert panel_requests(fallback_rig) == []
    app_says(fallback_rig, "offline")

    fallback_after(fallback_rig, 5 * MINUTE)
    assert in_charge(fallback_rig) is True
    fallback_after(fallback_rig, 10 * MINUTE)

    assert panel_requests(fallback_rig) == [False]


def test_someone_arriving_cancels_the_wait_and_leaving_starts_a_new_one(fallback_rig: AgentRig) -> None:
    fallback_rig.client.broker_accepts()
    fallback_after(fallback_rig, 5 * MINUTE)
    presence_becomes(fallback_rig, False)
    fallback_after(fallback_rig, 9 * MINUTE)
    presence_becomes(fallback_rig, True)
    fallback_after(fallback_rig, 30 * MINUTE)
    assert panel_requests(fallback_rig) == [True]
    presence_becomes(fallback_rig, False)

    fallback_after(fallback_rig, 9 * MINUTE)
    assert panel_requests(fallback_rig) == []
    fallback_after(fallback_rig, 2 * MINUTE)

    assert panel_requests(fallback_rig) == [False]


def test_a_disconnect_while_in_charge_keeps_it_in_charge_and_the_timer_going(fallback_rig: AgentRig) -> None:
    fallback_rig.client.broker_accepts()
    presence_becomes(fallback_rig, False)
    fallback_after(fallback_rig, 5 * MINUTE)
    fallback_after(fallback_rig, 5 * MINUTE)
    fallback_rig.client.connection_drops()
    assert in_charge(fallback_rig) is True

    fallback_after(fallback_rig, 5 * MINUTE)

    assert panel_requests(fallback_rig) == [False]
    # The reconnect that follows still hears nothing from the app, so it is still in charge.
    fallback_rig.client.broker_accepts()
    assert in_charge(fallback_rig) is True


def test_the_app_coming_back_hands_back_and_drops_what_was_pending(
    fallback_rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    fallback_rig.client.broker_accepts()
    presence_becomes(fallback_rig, False)
    fallback_after(fallback_rig, 5 * MINUTE)
    # The wait runs out, but the worker has not run yet when the app says it is back.
    fallback_rig.clock.advance(10 * MINUTE)
    with caplog.at_level(logging.INFO, logger=FALLBACK_LOGGER):
        app_says(fallback_rig, "online")
        fallback_rig.agent.run_fallback_work()

    assert in_charge(fallback_rig) is False
    assert "The app is back; handing the screen back to it" in caplog.text
    assert [r.levelno for r in caplog.records if "The app is back" in r.message] == [logging.INFO]
    assert panel_requests(fallback_rig) == []
    # Nothing more happens, however long the room stays empty or whoever comes.
    fallback_after(fallback_rig, 60 * MINUTE)
    presence_becomes(fallback_rig, True)
    fallback_after(fallback_rig, 1)
    assert panel_requests(fallback_rig) == []


def test_it_does_not_say_it_is_back_when_it_never_said_it_took_over(
    fallback_rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    fallback_rig.client.broker_accepts()
    fallback_rig.clock.advance(6 * MINUTE)
    with caplog.at_level(logging.INFO, logger=FALLBACK_LOGGER):
        app_says(fallback_rig, "online")
        fallback_rig.agent.run_fallback_work()

    assert "looking after" not in caplog.text
    assert "is back" not in caplog.text


def test_it_can_take_over_again_after_handing_back(fallback_rig: AgentRig) -> None:
    fallback_rig.client.broker_accepts()
    fallback_after(fallback_rig, 5 * MINUTE)
    app_says(fallback_rig, "online")
    fallback_rig.agent.run_fallback_work()
    app_says(fallback_rig, "offline")

    fallback_after(fallback_rig, 5 * MINUTE)

    assert in_charge(fallback_rig) is True


def test_a_retained_screen_request_is_ignored_while_in_charge(
    fallback_rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    fallback_rig.client.broker_accepts()
    fallback_after(fallback_rig, 5 * MINUTE)

    with caplog.at_level(logging.INFO, logger=FALLBACK_LOGGER):
        fallback_rig.client.message_arrives(SCREEN_SET, "on", retain=True)

    assert panel_requests(fallback_rig) == []
    assert "Ignoring the retained pi/screen/set while the app is away" in caplog.text


def test_a_retained_screen_request_that_arrives_after_the_timeout_is_ignored_even_before_a_tick(
    fallback_rig: AgentRig,
) -> None:
    # The take-over fell due, but the worker has not run: the request is still the app's old word.
    fallback_rig.client.broker_accepts()
    fallback_rig.clock.advance(5 * MINUTE)

    fallback_rig.client.message_arrives(SCREEN_SET, "off", retain=True)

    assert panel_requests(fallback_rig) == []


def test_a_retained_screen_request_is_applied_when_not_in_charge(fallback_rig: AgentRig) -> None:
    fallback_rig.client.broker_accepts()
    app_says(fallback_rig, "online")
    fallback_after(fallback_rig, 60 * MINUTE)

    fallback_rig.client.message_arrives(SCREEN_SET, "off", retain=True)

    assert panel_requests(fallback_rig) == [False]


def test_a_retained_screen_request_is_applied_before_the_timeout(fallback_rig: AgentRig) -> None:
    fallback_rig.client.broker_accepts()
    fallback_after(fallback_rig, 4 * MINUTE)

    fallback_rig.client.message_arrives(SCREEN_SET, "off", retain=True)

    assert panel_requests(fallback_rig) == [False]


def test_a_retained_screen_request_is_applied_when_the_fallback_is_not_in_use(
    config: Config, make_agent: Callable[[Config], AgentRig]
) -> None:
    rig = make_agent(replace(config, fallback=FallbackConfig(enabled=False)))
    rig.agent.start()
    rig.client.broker_accepts()
    rig.clock.advance(60 * MINUTE)

    rig.client.message_arrives(SCREEN_SET, "off", retain=True)

    assert panel_requests(rig) == [False]


def test_a_retained_screen_request_is_applied_again_once_the_app_is_back(fallback_rig: AgentRig) -> None:
    fallback_rig.client.broker_accepts()
    fallback_after(fallback_rig, 5 * MINUTE)
    app_says(fallback_rig, "online")

    fallback_rig.client.message_arrives(SCREEN_SET, "off", retain=True)

    assert panel_requests(fallback_rig) == [False]


def test_the_hand_back_applies_the_request_that_was_ignored(fallback_rig: AgentRig) -> None:
    # The Pi lost the broker, not the app: the app never reconnects, so it does not publish its request again.
    fallback_rig.client.broker_accepts()
    app_says(fallback_rig, "online")
    fallback_rig.client.message_arrives(SCREEN_SET, "on", retain=True)
    assert panel_requests(fallback_rig) == [True]
    fallback_rig.client.connection_drops()
    presence_becomes(fallback_rig, False)
    fallback_after(fallback_rig, 5 * MINUTE)
    fallback_after(fallback_rig, 10 * MINUTE)
    assert panel_requests(fallback_rig) == [False]

    # The broker is back: its retained request is ignored while the agent is still in charge...
    fallback_rig.client.broker_accepts()
    fallback_rig.client.message_arrives(SCREEN_SET, "on", retain=True)
    assert panel_requests(fallback_rig) == []
    # ...and applied once the app's availability hands back.
    app_says(fallback_rig, "online")
    fallback_rig.agent.run_fallback_work()
    assert panel_requests(fallback_rig) == [True]


def test_the_app_availability_is_subscribed_to_before_the_screen_request(fallback_rig: AgentRig) -> None:
    # So the broker's retained availability arrives first, and the agent knows whether the app is there by the time
    # the retained request is judged.
    fallback_rig.client.broker_accepts()
    names = [topic for topic, _ in fallback_rig.client.subscriptions]

    assert names.index(APP_AVAILABILITY) < names.index(SCREEN_SET)


def test_a_connect_while_the_agent_is_starting_still_subscribes_to_the_app_availability(
    fallback_config: Config, system: FakeSystemInfo, screen: FakeScreen
) -> None:
    # paho connects on its own thread, which may beat the rest of start().
    class EagerClient(FakeMqttClient):
        def loop_start(self) -> None:
            super().loop_start()
            self.broker_accepts()

    client = EagerClient()
    agent = Agent(
        fallback_config,
        Hardware(system=system, screen=screen, presence=FakePresence()),
        client_factory=lambda client_id: client,
        screen_worker=False,
        button_worker=False,
        presence_worker=False,
        light_worker=False,
        fallback_worker=False,
    )
    agent.start()

    assert (APP_AVAILABILITY, 1) in client.subscriptions


def test_a_live_screen_request_is_applied_while_in_charge(fallback_rig: AgentRig) -> None:
    fallback_rig.client.broker_accepts()
    fallback_after(fallback_rig, 5 * MINUTE)

    fallback_rig.client.message_arrives(SCREEN_SET, "off")

    assert panel_requests(fallback_rig) == [False]


def test_a_live_request_to_turn_the_panel_on_restarts_the_wait_for_an_empty_room(fallback_rig: AgentRig) -> None:
    fallback_rig.client.broker_accepts()
    fallback_after(fallback_rig, 5 * MINUTE)
    presence_becomes(fallback_rig, False)
    fallback_after(fallback_rig, 9 * MINUTE)
    fallback_rig.client.message_arrives(SCREEN_SET, "on")
    assert panel_requests(fallback_rig) == [True]

    fallback_after(fallback_rig, 9 * MINUTE)
    assert panel_requests(fallback_rig) == []
    fallback_after(fallback_rig, 2 * MINUTE)

    assert panel_requests(fallback_rig) == [False]


def test_a_live_request_to_turn_the_panel_off_does_not_restart_the_wait(fallback_rig: AgentRig) -> None:
    fallback_rig.client.broker_accepts()
    fallback_after(fallback_rig, 5 * MINUTE)
    presence_becomes(fallback_rig, False)
    fallback_after(fallback_rig, 9 * MINUTE)
    fallback_rig.client.message_arrives(SCREEN_SET, "off")
    assert panel_requests(fallback_rig) == [False]

    fallback_after(fallback_rig, 2 * MINUTE)

    assert panel_requests(fallback_rig) == [False]


def test_a_request_applied_before_it_took_over_does_not_move_the_wait(
    fallback_rig: AgentRig,
) -> None:
    # Not in charge yet, so the policy is not told: the wait counts from the take-over, at minute 5.
    fallback_rig.client.broker_accepts()
    presence_becomes(fallback_rig, False)
    fallback_after(fallback_rig, 4 * MINUTE)
    fallback_rig.client.message_arrives(SCREEN_SET, "on", retain=True)
    fallback_after(fallback_rig, MINUTE)

    fallback_after(fallback_rig, 10 * MINUTE)

    assert panel_requests(fallback_rig) == [False]


def test_a_screen_request_of_the_wrong_kind_is_still_a_warning_while_in_charge(
    fallback_rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    fallback_rig.client.broker_accepts()
    fallback_after(fallback_rig, 5 * MINUTE)

    with caplog.at_level(logging.WARNING, logger=FALLBACK_LOGGER):
        fallback_rig.client.message_arrives(SCREEN_SET, "toggle")

    assert "expected" in caplog.text


def test_the_fallback_work_does_nothing_without_the_fallback(
    config: Config, make_agent: Callable[[Config], AgentRig]
) -> None:
    rig = make_agent(replace(config, fallback=FallbackConfig(enabled=False)))
    rig.agent.start()
    rig.client.broker_accepts()
    rig.clock.advance(60 * MINUTE)
    rig.agent.run_fallback_work()

    assert panel_requests(rig) == []
    assert in_charge(rig) is False


def test_the_fallback_work_does_nothing_after_stop(fallback_rig: AgentRig) -> None:
    fallback_rig.client.broker_accepts()
    fallback_rig.agent.stop()
    fallback_rig.clock.advance(60 * MINUTE)
    fallback_rig.agent.run_fallback_work()

    assert in_charge(fallback_rig) is False
    assert panel_requests(fallback_rig) == []


def test_the_clock_can_be_given_to_the_work_and_not_only_read(
    fallback_rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    fallback_rig.client.broker_accepts()
    start = fallback_rig.clock.now

    with caplog.at_level(logging.WARNING, logger=FALLBACK_LOGGER):
        fallback_rig.agent.run_fallback_work(now=start + 5 * MINUTE)

    assert "looking after" in caplog.text


# With the real worker thread. The logic is covered above without threads; these check the threading itself. They use
# the real clock, so the times are short.


class ThreadedFallback:
    """An agent with its own fallback worker, and a screen that notes which thread switched it."""

    def __init__(self, config: Config, timeout_minutes: int = 1, clock: Callable[[], float] = time.monotonic) -> None:
        self.threads: list[str] = []
        outer = self

        class Screen(FakeScreen):
            def set_power(self, on: bool) -> None:
                outer.threads.append(threading.current_thread().name)
                super().set_power(on)

        self.client = FakeMqttClient()
        self.screen = Screen(power=True)
        self.sensor = FakePresence()
        self.agent = Agent(
            replace(
                config,
                sensors=SensorsConfig(presence=True),
                presence=PresenceConfig(hold_ms=10),
                fallback=FallbackConfig(timeout_minutes=timeout_minutes, off_after_minutes=1),
            ),
            Hardware(system=FakeSystemInfo(), screen=self.screen, presence=self.sensor),
            client_factory=lambda _: self.client,
            clock=clock,
            presence_worker=True,
        )
        self.agent.start()


def test_the_fallback_worker_thread_is_a_daemon_and_stop_ends_it(config: Config) -> None:
    rig = ThreadedFallback(config)
    thread = rig.agent._fallback_thread
    assert thread is not None and thread.is_alive() and thread.daemon
    assert thread.name == "wallcal-fallback"
    rig.client.broker_accepts()

    rig.agent.stop()

    assert not thread.is_alive()


def test_stop_does_not_wait_for_a_long_timeout(config: Config) -> None:
    rig = ThreadedFallback(config, timeout_minutes=1440)
    rig.client.broker_accepts()
    time.sleep(0.05)
    thread = rig.agent._fallback_thread
    assert thread is not None

    before = time.monotonic()
    rig.agent.stop()

    assert time.monotonic() - before < 1.5
    assert not thread.is_alive()


def test_the_worker_thread_takes_over_and_the_screen_worker_switches_the_panel(
    config: Config, caplog: pytest.LogCaptureFixture
) -> None:
    rig = ThreadedFallback(config)
    # The settings are whole minutes, so the policy is swapped for one with times that suit a test, and the worker is
    # woken to read its new deadline.
    with rig.agent._fallback_cond:
        rig.agent._fallback = FallbackPolicy(timeout=0.05, off_after=0.05, now=time.monotonic())
        rig.agent._fallback_cond.notify_all()
    try:
        with caplog.at_level(logging.INFO, logger=FALLBACK_LOGGER):
            rig.client.broker_accepts()
            rig.sensor.set(False)
            assert wait_until(lambda: rig.screen.set_calls == [False])
    finally:
        rig.agent.stop()

    # Never on the fallback's own thread.
    assert rig.threads == ["wallcal-screen"]
    assert "looking after the screen" in caplog.text
    assert "nobody for 1 minutes, turning the panel off" in caplog.text


# Several presence sensors (`presence.inputs`). The rig is built by hand because `make_agent` only knows the one sensor
# of the old form. Both fake sensors report nothing until a test sets them, and each has its own hold.

TWO_INPUTS = (
    PresenceInputConfig(id="a", type="gpio", hold_ms=500, pin=22),
    PresenceInputConfig(id="b", type="ld2410_uart", hold_ms=2000, uart=UartConfig(device="/dev/ttyAMA0")),
)


class MultiRig:
    def __init__(self, config: Config, system: FakeSystemInfo, screen: FakeScreen) -> None:
        self.client = FakeMqttClient()
        self.screen = screen
        self.clock = FakeClock()
        self.a = FakePresence()
        self.b = FakePresence()
        presence = PresenceConfig(inputs=TWO_INPUTS)
        self.config = replace(config, sensors=SensorsConfig(presence=True), presence=presence)
        self.agent = Agent(
            self.config,
            Hardware(system=system, screen=screen, presence_inputs={"a": self.a, "b": self.b}),
            client_factory=self._factory,
            clock=self.clock,
            screen_worker=False,
            button_worker=False,
            presence_worker=False,
            light_worker=False,
            fallback_worker=False,
        )

    def _factory(self, client_id: str) -> FakeMqttClient:
        self.client.client_id = client_id
        return self.client

    def wait(self, seconds: float) -> list[str]:
        """Lets time pass, lets the worker have its turn, and returns every presence payload published so far."""
        self.clock.advance(seconds)
        self.agent.run_presence_work()
        return [p.payload or "" for p in presence_publishes(self.client)]


@pytest.fixture
def multi(config: Config, system: FakeSystemInfo, screen: FakeScreen) -> MultiRig:
    built = MultiRig(config, system, screen)
    built.agent.start()
    built.client.broker_accepts()
    return built


def test_with_several_inputs_either_one_saying_someone_is_there_publishes_on(multi: MultiRig) -> None:
    multi.a.set(False)
    multi.b.set(False)
    assert multi.wait(2.0) == ["OFF"]

    multi.b.set(True)
    # b's own hold is 2 s, and a still says nobody.
    assert multi.wait(1.9) == ["OFF"]
    assert multi.wait(0.1) == ["OFF", "ON"]


def test_with_several_inputs_off_waits_until_every_input_says_nobody(multi: MultiRig) -> None:
    multi.a.set(True)
    multi.b.set(True)
    assert multi.wait(2.0) == ["ON"]

    multi.a.set(False)
    assert multi.wait(1.0) == ["ON"]
    multi.b.set(False)
    assert multi.wait(1.9) == ["ON"]
    assert multi.wait(0.1) == ["ON", "OFF"]


def test_each_input_has_its_own_hold(multi: MultiRig) -> None:
    multi.a.set(True)
    assert multi.wait(0.4) == []
    assert multi.wait(0.1) == ["ON"]


def test_an_input_that_does_not_know_yet_does_not_hold_back_the_other(multi: MultiRig) -> None:
    multi.a.set(False)
    assert multi.wait(0.5) == ["OFF"]


def test_start_logs_each_input_by_id_and_says_how_they_are_combined(
    config: Config, system: FakeSystemInfo, screen: FakeScreen, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        MultiRig(config, system, screen).agent.start()

    messages = [r.getMessage() for r in caplog.records]
    assert "Watching presence input a on GPIO22" in messages
    assert "Watching presence input b on /dev/ttyAMA0 (UART)" in messages
    assert messages.count("Presence: any of 2 inputs") == 1


def test_each_input_change_is_logged_at_debug_when_there_are_several(
    multi: MultiRig, caplog: pytest.LogCaptureFixture
) -> None:
    multi.a.set(True)
    with caplog.at_level(logging.DEBUG, logger="wallcal_agent.agent"):
        multi.wait(1.0)

    assert "Presence input a: someone is there" in caplog.text


def test_an_input_that_cannot_be_opened_is_skipped_and_the_other_carries_on(
    config: Config, system: FakeSystemInfo, screen: FakeScreen, caplog: pytest.LogCaptureFixture
) -> None:
    rig = MultiRig(config, system, screen)
    rig.a.start_error = "the pin is busy"
    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        rig.agent.start()
    rig.client.broker_accepts()

    messages = [r.getMessage() for r in caplog.records]
    assert "Could not open presence input a on GPIO22: the pin is busy; carrying on without it" in messages
    assert "Watching presence input b on /dev/ttyAMA0 (UART)" in messages
    assert not any(m.startswith("Presence: any of") for m in messages)
    rig.b.set(True)
    assert rig.wait(2.0) == ["ON"]


def test_when_no_input_opens_there_is_no_presence_and_the_fallback_follows_the_timetable_alone(
    config: Config, system: FakeSystemInfo, screen: FakeScreen, caplog: pytest.LogCaptureFixture
) -> None:
    rig = MultiRig(config, system, screen)
    rig.a.start_error = "no access"
    rig.b.start_error = "no access"
    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        rig.agent.start()

    assert rig.agent._presence_thread is None
    assert rig.agent._presence_fusion is None
    assert rig.agent._fallback is not None
    assert "follows the screen-off times only, as there is no presence sensor" in caplog.text
    rig.agent.run_presence_work()
    rig.agent.stop()


def test_stop_closes_every_input_that_opened_and_only_those(
    config: Config, system: FakeSystemInfo, screen: FakeScreen
) -> None:
    rig = MultiRig(config, system, screen)
    rig.b.start_error = "no access"
    rig.agent.start()

    rig.agent.stop()

    assert rig.a.closed is True
    assert rig.b.closed is False


def test_stop_closes_both_inputs(multi: MultiRig) -> None:
    multi.agent.stop()

    assert multi.a.closed is True
    assert multi.b.closed is True


def test_the_offline_fallback_follows_the_combined_state(multi: MultiRig) -> None:
    multi.a.set(True)
    multi.b.set(True)
    multi.wait(2.0)
    multi.clock.advance(5 * MINUTE)
    multi.agent.run_fallback_work()
    assert multi.agent._fallback_in_charge() is True

    # One input going quiet changes nothing for the fallback: someone is still there.
    multi.a.set(False)
    multi.wait(1.0)
    multi.clock.advance(15 * MINUTE)
    multi.agent.run_fallback_work()
    multi.agent.run_screen_work()
    assert multi.agent._fallback_in_charge() is True
    assert multi.screen.set_calls == []

    multi.b.set(False)
    multi.wait(2.0)
    multi.clock.advance(10 * MINUTE)
    multi.agent.run_fallback_work()
    multi.agent.run_screen_work()
    assert multi.screen.set_calls == [False]


# An input that already hands in evidence (the LD2420). The agent uses it as it is, where a bare yes or no is wrapped.


class FakeEvidenceInput:
    """Has `start` and `stop`, so the agent treats it as an `EvidenceInput`. `push` stands in for the reader thread."""

    def __init__(self, clock: FakeClock) -> None:
        self._clock = clock
        self._on_evidence: Callable[[Evidence], None] | None = None
        self.started = False
        self.stopped = False
        self.start_error: str | None = None

    def start(self, on_evidence: Callable[[Evidence], None]) -> None:
        if self.start_error is not None:
            raise PresenceError(self.start_error)
        self.started = True
        self._on_evidence = on_evidence

    def stop(self) -> None:
        self.stopped = True

    def push(
        self, present: bool | None, *, healthy: bool = True, distance_m: float | None = None, confidence: float = 1.0
    ) -> None:
        assert self._on_evidence is not None
        self._on_evidence(
            Evidence(
                present=present,
                confidence=confidence,
                healthy=healthy,
                distance_m=distance_m,
                at=self._clock.now,
            )
        )


class RadarRig:
    """A gpio input (`door`) beside an `ld2420_uart` one (`radar`), both with a 500 ms hold. Without the door, the
    radar is the only input."""

    def __init__(
        self,
        config: Config,
        system: FakeSystemInfo,
        screen: FakeScreen,
        with_door: bool = True,
        distance_report_m: float = 0.1,
    ) -> None:
        self.client = FakeMqttClient()
        self.clock = FakeClock()
        self.door = FakePresence()
        self.radar = FakeEvidenceInput(self.clock)
        inputs = (
            PresenceInputConfig(id="radar", type="ld2420_uart", ld2420=Ld2420Config()),
            PresenceInputConfig(id="door", type="gpio", pin=22),
        )
        sources: dict[str, FakePresence | FakeEvidenceInput] = {"radar": self.radar, "door": self.door}
        if not with_door:
            inputs = inputs[:1]
            sources = {"radar": self.radar}
        self.config = replace(
            config,
            sensors=SensorsConfig(presence=True),
            presence=PresenceConfig(inputs=inputs, distance_report_m=distance_report_m),
        )
        self.agent = Agent(
            self.config,
            Hardware(system=system, screen=screen, presence_inputs=sources),
            client_factory=self._factory,
            clock=self.clock,
            screen_worker=False,
            button_worker=False,
            presence_worker=False,
            light_worker=False,
            fallback_worker=False,
        )
        self.agent.start()
        self.client.broker_accepts()

    def _factory(self, client_id: str) -> FakeMqttClient:
        self.client.client_id = client_id
        return self.client

    def wait(self, seconds: float) -> list[str]:
        self.clock.advance(seconds)
        self.agent.run_presence_work()
        return [p.payload or "" for p in presence_publishes(self.client)]


@pytest.fixture
def radar_rig(config: Config, system: FakeSystemInfo, screen: FakeScreen) -> RadarRig:
    return RadarRig(config, system, screen)


def test_an_evidence_input_is_used_as_it_is_and_not_wrapped(radar_rig: RadarRig) -> None:
    assert radar_rig.radar.started is True
    inputs = dict((item.id, source) for item, source in radar_rig.agent._presence_inputs)
    assert inputs["radar"] is radar_rig.radar
    # A bare yes or no, on the other hand, is wrapped.
    assert inputs["door"] is not radar_rig.door


def test_evidence_with_a_distance_flows_through_to_the_presence_state(radar_rig: RadarRig) -> None:
    radar_rig.radar.push(True, distance_m=1.4, confidence=0.8)

    assert radar_rig.wait(0.25) == []
    assert radar_rig.wait(0.25) == ["ON"]
    fusion = radar_rig.agent._presence_fusion
    assert fusion is not None
    assert fusion.state is True


def test_an_evidence_input_that_says_nobody_publishes_off_after_its_hold(radar_rig: RadarRig) -> None:
    radar_rig.radar.push(False, distance_m=None)

    assert radar_rig.wait(0.5) == ["OFF"]


def test_an_unhealthy_ld2420_is_left_out_so_the_other_input_decides(radar_rig: RadarRig) -> None:
    radar_rig.radar.push(False)
    radar_rig.door.set(True)
    assert radar_rig.wait(0.5) == ["ON"]

    # The radar had said nobody. Once it is unhealthy it takes no part, and the door alone says someone is there.
    radar_rig.radar.push(None, healthy=False)
    assert radar_rig.wait(5.0) == ["ON"]

    radar_rig.door.set(False)
    assert radar_rig.wait(0.5) == ["ON", "OFF"]


def test_a_dead_ld2420_never_means_nobody(radar_rig: RadarRig) -> None:
    radar_rig.radar.push(True)
    assert radar_rig.wait(0.5) == ["ON"]

    radar_rig.radar.push(None, healthy=False)

    # Nothing left that knows anything (the door has not reported), so the last answer stands.
    assert radar_rig.wait(60.0) == ["ON"]


def test_a_healthy_ld2420_counts_again_when_frames_return(radar_rig: RadarRig) -> None:
    radar_rig.radar.push(True)
    radar_rig.wait(0.5)
    radar_rig.radar.push(None, healthy=False)
    radar_rig.door.set(False)
    assert radar_rig.wait(0.5) == ["ON", "OFF"]

    radar_rig.radar.push(True, distance_m=0.9)

    assert radar_rig.wait(0.5) == ["ON", "OFF", "ON"]


def test_an_ld2420_that_cannot_be_opened_is_skipped_and_logged_with_its_serial_port(
    config: Config, system: FakeSystemInfo, screen: FakeScreen, caplog: pytest.LogCaptureFixture
) -> None:
    clock = FakeClock()
    radar = FakeEvidenceInput(clock)
    radar.start_error = "no such port"
    inputs = (PresenceInputConfig(id="radar", type="ld2420_uart", ld2420=Ld2420Config(device="/dev/ttyUSB0")),)
    agent = Agent(
        replace(config, sensors=SensorsConfig(presence=True), presence=PresenceConfig(inputs=inputs)),
        Hardware(system=system, screen=screen, presence_inputs={"radar": radar}),
        client_factory=lambda client_id: FakeMqttClient(),
        clock=clock,
        screen_worker=False,
        button_worker=False,
        presence_worker=False,
        light_worker=False,
        fallback_worker=False,
    )
    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        agent.start()

    assert (
        "Could not open presence input radar on /dev/ttyUSB0 (UART): no such port; carrying on without it"
        in caplog.text
    )
    assert agent._presence_fusion is None


def test_start_logs_an_ld2420_input_by_id_and_serial_port(
    config: Config, system: FakeSystemInfo, screen: FakeScreen, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        RadarRig(config, system, screen)

    messages = [r.getMessage() for r in caplog.records]
    assert "Watching presence input radar on /dev/serial0 (UART)" in messages
    assert "Watching presence input door on GPIO22" in messages
    assert "Presence: any of 2 inputs" in messages


def test_stop_stops_an_evidence_input_and_closes_a_bare_one(radar_rig: RadarRig) -> None:
    radar_rig.agent.stop()

    assert radar_rig.radar.stopped is True
    assert radar_rig.door.closed is True


# Fusion modes. A radar (an evidence input) beside a door sensor (a bare yes or no), combined as the config says.


class FusionRig:
    """`radar` (ld2420_uart) and `door` (gpio), 500 ms hold each, with the roles and fusion settings a test gives."""

    def __init__(
        self,
        config: Config,
        system: FakeSystemInfo,
        screen: FakeScreen,
        fusion: FusionConfig,
        radar_roles: tuple[str, ...] | None = None,
        door_roles: tuple[str, ...] | None = None,
        trust_within_m: float | None = None,
        door_reports_health: bool = False,
    ) -> None:
        self.client = FakeMqttClient()
        self.clock = FakeClock()
        self.screen = screen
        self.door: FakePresence | FakeEvidenceInput = (
            FakeEvidenceInput(self.clock) if door_reports_health else FakePresence()
        )
        self.radar = FakeEvidenceInput(self.clock)
        inputs = (
            PresenceInputConfig(
                id="radar", type="ld2420_uart", roles=radar_roles, trust_within_m=trust_within_m, weight=0.7
            ),
            PresenceInputConfig(id="door", type="gpio", pin=22, roles=door_roles),
        )
        self.config = replace(
            config, sensors=SensorsConfig(presence=True), presence=PresenceConfig(inputs=inputs, fusion=fusion)
        )
        self.agent = Agent(
            self.config,
            Hardware(system=system, screen=screen, presence_inputs={"radar": self.radar, "door": self.door}),
            client_factory=self._factory,
            clock=self.clock,
            screen_worker=False,
            button_worker=False,
            presence_worker=False,
            light_worker=False,
            fallback_worker=False,
        )

    def _factory(self, client_id: str) -> FakeMqttClient:
        self.client.client_id = client_id
        return self.client

    def wait(self, seconds: float) -> list[str]:
        self.clock.advance(seconds)
        self.agent.run_presence_work()
        return [p.payload or "" for p in presence_publishes(self.client)]


CONFIRM = FusionConfig(mode="confirm", confirm_window_s=5.0)


@pytest.fixture
def confirm_rig(config: Config, system: FakeSystemInfo, screen: FakeScreen) -> FusionRig:
    built = FusionRig(config, system, screen, CONFIRM, door_roles=("confirm", "hold"))
    built.agent.start()
    built.client.broker_accepts()
    return built


@pytest.mark.parametrize(
    ("mode", "line"),
    [
        ("any", "Presence: any of 2 inputs"),
        ("confirm", "Presence: confirm with 2 inputs"),
        ("score", "Presence: score of 2 inputs"),
    ],
)
def test_start_says_how_the_inputs_are_combined_in_each_mode(
    config: Config,
    system: FakeSystemInfo,
    screen: FakeScreen,
    caplog: pytest.LogCaptureFixture,
    mode: str,
    line: str,
) -> None:
    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        FusionRig(config, system, screen, FusionConfig(mode=mode)).agent.start()

    messages = [r.getMessage() for r in caplog.records]
    assert messages.count(line) == 1
    assert len([m for m in messages if m.startswith("Presence: ") and "inputs" in m]) == 1


def test_one_input_says_nothing_about_how_inputs_are_combined(
    config: Config, system: FakeSystemInfo, screen: FakeScreen, caplog: pytest.LogCaptureFixture
) -> None:
    inputs = (PresenceInputConfig(id="radar", type="ld2420_uart"),)
    clock = FakeClock()
    agent = Agent(
        replace(
            config,
            sensors=SensorsConfig(presence=True),
            presence=PresenceConfig(inputs=inputs, fusion=FusionConfig(mode="confirm")),
        ),
        Hardware(system=system, screen=screen, presence_inputs={"radar": FakeEvidenceInput(clock)}),
        client_factory=lambda client_id: FakeMqttClient(),
        clock=clock,
        screen_worker=False,
        button_worker=False,
        presence_worker=False,
        light_worker=False,
        fallback_worker=False,
    )
    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        agent.start()

    assert "Presence: confirm with" not in caplog.text
    assert "inputs" not in caplog.text


def test_the_fusion_is_built_with_the_roles_trust_and_settings_from_the_config(
    config: Config, system: FakeSystemInfo, screen: FakeScreen
) -> None:
    fusion_config = FusionConfig(
        mode="confirm", hold_ms=250, confirm_window_s=3.0, unconfirmable="wait", veto_after_s=60.0
    )
    rig = FusionRig(config, system, screen, fusion_config, door_roles=("confirm", "hold"), trust_within_m=1.0)
    rig.agent.start()
    fusion = rig.agent._presence_fusion
    assert fusion is not None
    assert fusion.mode == "confirm"
    settings = fusion._settings
    assert (settings.hold, settings.confirm_window_s, settings.unconfirmable, settings.veto_after_s) == (
        0.25,
        3.0,
        "wait",
        60.0,
    )
    radar, door = (fusion._by_id[name] for name in ("radar", "door"))
    assert radar.roles == ("trigger", "hold")
    assert door.roles == ("confirm", "hold")
    assert radar.trust_within_m == 1.0
    assert radar.weight == 0.7
    assert door.trust_within_m is None


def test_the_change_log_gives_the_reason_with_several_inputs(
    confirm_rig: FusionRig, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        confirm_rig.radar.push(True, distance_m=3.0)
        confirm_rig.door.set(True)
        confirm_rig.wait(1.0)
        confirm_rig.radar.push(False)
        confirm_rig.door.set(False)
        confirm_rig.wait(1.0)

    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("Presence: ")]
    reasons = [line for line in lines if line.startswith(("Presence: someone is there (", "Presence: nobody ("))]
    assert len(reasons) == 2
    assert reasons[0].startswith("Presence: someone is there (") and reasons[0].endswith(")")
    assert reasons[1].startswith("Presence: nobody (") and reasons[1].endswith(")")


def test_the_change_log_has_no_reason_with_one_input(presence_rig: AgentRig, caplog: pytest.LogCaptureFixture) -> None:
    presence_rig.client.broker_accepts()
    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        presence_becomes(presence_rig, True)
        presence_becomes(presence_rig, False)

    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("Presence: ")]
    assert lines == ["Presence: someone is there", "Presence: nobody"]


def test_a_trigger_nothing_confirmed_is_logged_as_a_possible_ghost(
    confirm_rig: FusionRig, caplog: pytest.LogCaptureFixture
) -> None:
    confirm_rig.door.set(False)
    with caplog.at_level(logging.DEBUG, logger="wallcal_agent.agent"):
        confirm_rig.radar.push(True, distance_m=3.0)
        confirm_rig.wait(1.0)
        assert "possible ghost" not in caplog.text
        confirm_rig.wait(6.0)
        confirm_rig.wait(1.0)

    ghost = "Presence input radar: possible ghost (nothing confirmed it), 1 so far"
    assert [r.getMessage() for r in caplog.records].count(ghost) == 1
    assert confirm_rig.wait(0.0) == ["OFF"]


def test_every_input_failing_is_one_warning_and_recovery_is_one_info_line(
    config: Config, system: FakeSystemInfo, screen: FakeScreen, caplog: pytest.LogCaptureFixture
) -> None:
    rig = FusionRig(config, system, screen, FusionConfig(), door_reports_health=True)
    rig.agent.start()
    rig.client.broker_accepts()
    assert isinstance(rig.door, FakeEvidenceInput)
    failed = "Presence: every input has failed; keeping the last state"
    back = "Presence: inputs are working again"
    rig.radar.push(True, distance_m=0.5)
    assert rig.wait(1.0) == ["ON"]

    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        rig.radar.push(None, healthy=False)
        rig.wait(1.0)
        assert failed not in caplog.text
        rig.door.push(None, healthy=False)
        rig.wait(1.0)
        rig.wait(5.0)
        assert caplog.text.count(failed) == 1
        rig.door.push(False)
        rig.wait(1.0)
        rig.wait(1.0)

    messages = [r.getMessage() for r in caplog.records]
    assert messages.count(failed) == 1
    assert [r.levelno for r in caplog.records if r.getMessage() == failed] == [logging.WARNING]
    assert messages.count(back) == 1
    assert messages.index(failed) < messages.index(back)
    # Nothing was published while every input had failed: the last state stood.
    assert [p.payload for p in presence_publishes(rig.client)][:1] == ["ON"]


def test_the_offline_fallback_is_fed_the_fused_answer(
    config: Config, system: FakeSystemInfo, screen: FakeScreen
) -> None:
    rig = FusionRig(config, system, screen, CONFIRM, door_roles=("confirm", "hold"))
    rig.agent.start()
    rig.client.broker_accepts()
    rig.client.message_arrives(APP_AVAILABILITY, "offline", retain=True)
    rig.clock.advance(5 * MINUTE)
    rig.agent.run_fallback_work()
    assert rig.agent._fallback_in_charge() is True

    def panel() -> list[bool]:
        screen.set_calls.clear()
        rig.agent.run_screen_work()
        return list(screen.set_calls)

    rig.door.set(False)
    rig.clock.advance(1)
    rig.agent.run_presence_work()
    panel()
    # The radar alone says someone is there, and nothing confirms it: the panel stays as it is.
    rig.radar.push(True, distance_m=3.0)
    rig.clock.advance(1)
    rig.agent.run_presence_work()
    rig.agent.run_fallback_work()
    assert panel() == []
    assert [p.payload for p in presence_publishes(rig.client)] == ["OFF"]

    # The door agrees within the window: the fused answer is on and the fallback turns the panel on.
    rig.door.set(True)
    rig.clock.advance(1)
    rig.agent.run_presence_work()
    rig.agent.run_fallback_work()
    assert [p.payload for p in presence_publishes(rig.client)] == ["OFF", "ON"]
    assert panel() == [True]


# What the agent says about presence beyond `pi/presence`: each input's state, the distance and the detail. The rules
# are presence_report.py's (tested there with exact times); these check that the agent publishes what it is told is due,
# only when connected, and marks only what it published. `RadarRig` starts connected, with an `ld2420_uart` input
# (`radar`) and a gpio one (`door`).

RADAR = "wallcal/hallway/pi/presence/radar"
DOOR = "wallcal/hallway/pi/presence/door"
DISTANCE = "wallcal/hallway/pi/presence/distance"
DETAIL = "wallcal/hallway/pi/presence/detail"


def sent(client: FakeMqttClient, topic: str) -> list[Published]:
    return [p for p in client.publishes if p.topic == topic]


def payloads(client: FakeMqttClient, topic: str) -> list[str]:
    return [p.payload or "" for p in sent(client, topic)]


def details(client: FakeMqttClient) -> list[dict]:
    return [json.loads(p.payload or "") for p in sent(client, DETAIL)]


def test_every_input_publishes_its_state_when_connecting_as_unknown_until_it_has_one(radar_rig: RadarRig) -> None:
    assert sent(radar_rig.client, RADAR) == [Published(RADAR, "", 1, True)]
    assert sent(radar_rig.client, DOOR) == [Published(DOOR, "", 1, True)]


def test_an_input_publishes_when_its_own_state_changes_retained_at_qos_1(radar_rig: RadarRig) -> None:
    radar_rig.radar.push(True, distance_m=1.0)
    radar_rig.wait(0.5)

    assert sent(radar_rig.client, RADAR)[-1] == Published(RADAR, "ON", 1, True)
    assert payloads(radar_rig.client, DOOR) == [""]

    radar_rig.door.set(False)
    radar_rig.wait(0.5)

    assert sent(radar_rig.client, DOOR)[-1] == Published(DOOR, "OFF", 1, True)
    assert payloads(radar_rig.client, RADAR) == ["", "ON"]


def test_an_input_is_not_published_again_while_its_state_stays(radar_rig: RadarRig) -> None:
    radar_rig.radar.push(True, distance_m=1.0)
    radar_rig.wait(0.5)
    radar_rig.radar.push(True, distance_m=2.0)
    radar_rig.wait(5.0)

    assert payloads(radar_rig.client, RADAR) == ["", "ON"]


def test_a_failed_input_is_published_as_unknown_not_off(radar_rig: RadarRig) -> None:
    radar_rig.radar.push(True)
    radar_rig.wait(0.5)

    radar_rig.radar.push(None, healthy=False)
    radar_rig.wait(0.5)

    assert payloads(radar_rig.client, RADAR) == ["", "ON", ""]


def test_every_connect_publishes_every_input_again(radar_rig: RadarRig) -> None:
    radar_rig.radar.push(True)
    radar_rig.door.set(False)
    radar_rig.wait(0.5)
    radar_rig.client.clear()

    radar_rig.client.connection_drops()
    radar_rig.client.broker_accepts()

    assert sent(radar_rig.client, RADAR) == [Published(RADAR, "ON", 1, True)]
    assert sent(radar_rig.client, DOOR) == [Published(DOOR, "OFF", 1, True)]


def test_the_inputs_are_published_just_before_the_fused_state_on_connect(radar_rig: RadarRig) -> None:
    radar_rig.radar.push(True)
    radar_rig.wait(0.5)
    radar_rig.client.calls.clear()

    radar_rig.client.connection_drops()
    radar_rig.client.broker_accepts()

    calls = radar_rig.client.calls
    assert calls.index(f"publish {RADAR}") < calls.index(f"publish {PRESENCE}")
    assert calls.index(f"publish {DOOR}") < calls.index(f"publish {PRESENCE}")
    assert calls[-1] == f"publish {PRESENCE}"


def test_with_one_input_nothing_is_published_per_input(presence_rig: AgentRig, system: FakeSystemInfo) -> None:
    presence_rig.client.broker_accepts()
    fake_presence(presence_rig).set(True)
    presence_after(presence_rig, 1.0)
    one_radar = RadarRig(presence_rig.agent._config, system, presence_rig.screen, with_door=False)
    one_radar.radar.push(True, distance_m=1.0)
    one_radar.wait(1.0)

    for client in (presence_rig.client, one_radar.client):
        names = {p.topic for p in client.publishes if p.topic.startswith("wallcal/hallway/pi/presence/")}
        assert names <= {DETAIL, DISTANCE}
        assert not names & {RADAR, DOOR}


def test_a_distance_is_published_when_the_radar_first_reports_not_retained_at_qos_1(radar_rig: RadarRig) -> None:
    assert sent(radar_rig.client, DISTANCE) == []

    radar_rig.radar.push(True, distance_m=2.1)
    radar_rig.wait(0.0)

    assert sent(radar_rig.client, DISTANCE) == [Published(DISTANCE, "2.10", 1, False)]


def test_a_distance_is_published_when_it_moves_by_the_threshold_and_not_for_less(radar_rig: RadarRig) -> None:
    radar_rig.radar.push(True, distance_m=2.0)
    radar_rig.wait(0.0)

    radar_rig.radar.push(True, distance_m=2.09)
    radar_rig.wait(1.0)
    assert payloads(radar_rig.client, DISTANCE) == ["2.00"]

    radar_rig.radar.push(True, distance_m=1.9)
    radar_rig.wait(1.0)
    assert payloads(radar_rig.client, DISTANCE) == ["2.00", "1.90"]


def test_the_threshold_is_the_configured_distance_report(
    config: Config, system: FakeSystemInfo, screen: FakeScreen
) -> None:
    rig = RadarRig(config, system, screen, distance_report_m=0.5)
    rig.radar.push(True, distance_m=2.0)
    rig.wait(0.0)
    rig.radar.push(True, distance_m=1.7)
    rig.wait(1.0)
    rig.radar.push(True, distance_m=1.5)
    rig.wait(1.0)

    assert payloads(rig.client, DISTANCE) == ["2.00", "1.50"]


def test_the_distance_is_published_at_most_once_a_second_with_the_value_at_that_time(radar_rig: RadarRig) -> None:
    radar_rig.radar.push(True, distance_m=3.0)
    radar_rig.wait(0.0)

    radar_rig.radar.push(True, distance_m=2.0)
    radar_rig.wait(0.4)
    radar_rig.radar.push(True, distance_m=1.0)
    radar_rig.wait(0.4)
    assert payloads(radar_rig.client, DISTANCE) == ["3.00"]

    radar_rig.wait(0.2)
    assert payloads(radar_rig.client, DISTANCE) == ["3.00", "1.00"]


def test_the_distance_is_empty_when_nobody_is_in_a_zone(radar_rig: RadarRig) -> None:
    radar_rig.radar.push(True, distance_m=2.0)
    radar_rig.wait(1.0)

    radar_rig.radar.push(False, distance_m=None)
    radar_rig.wait(1.0)

    assert sent(radar_rig.client, DISTANCE)[-1] == Published(DISTANCE, "", 1, False)
    assert payloads(radar_rig.client, DISTANCE) == ["2.00", ""]


def test_the_distance_is_empty_when_the_radar_fails(radar_rig: RadarRig) -> None:
    radar_rig.radar.push(True, distance_m=2.0)
    radar_rig.wait(1.0)

    radar_rig.radar.push(None, healthy=False, distance_m=2.0)
    radar_rig.wait(1.0)

    assert payloads(radar_rig.client, DISTANCE) == ["2.00", ""]


def test_the_distance_is_published_again_on_connect_once_there_has_been_evidence(radar_rig: RadarRig) -> None:
    radar_rig.radar.push(True, distance_m=2.0)
    radar_rig.wait(1.0)
    radar_rig.client.clear()

    radar_rig.client.connection_drops()
    # Past the second since the last distance, so it can go at once.
    radar_rig.clock.advance(1.0)
    radar_rig.client.broker_accepts()

    assert payloads(radar_rig.client, DISTANCE) == ["2.00"]


def test_no_distance_is_published_without_an_ld2420_input(multi: MultiRig) -> None:
    multi.a.set(True)
    multi.wait(2.0)

    assert sent(multi.client, DISTANCE) == []
    # The inputs' states and the detail are published all the same.
    assert payloads(multi.client, "wallcal/hallway/pi/presence/a") == ["", "ON"]
    assert sent(multi.client, DETAIL)


def test_the_detail_is_published_on_connect_not_retained_at_qos_1(radar_rig: RadarRig) -> None:
    [first] = sent(radar_rig.client, DETAIL)

    assert (first.qos, first.retain) == (1, False)
    detail = json.loads(first.payload or "")
    assert detail["state"] is None
    assert detail["reason"] == "no reading yet"
    assert list(detail["inputs"]) == ["radar", "door"]


def test_the_detail_is_published_when_something_changes_but_at_most_once_a_second(radar_rig: RadarRig) -> None:
    radar_rig.radar.push(True, distance_m=1.0)
    radar_rig.wait(0.5)
    # The radar and the fused state turned on at once, half a second after the connect's detail.
    assert len(details(radar_rig.client)) == 1

    radar_rig.wait(0.5)
    assert [d["state"] for d in details(radar_rig.client)] == [None, "ON"]
    assert details(radar_rig.client)[-1]["inputs"]["radar"] == {
        "present": True,
        "healthy": True,
        "blind": False,
        "ghosts": 0,
        "distance_m": 1.0,
    }


def test_a_moving_distance_alone_does_not_publish_the_detail(radar_rig: RadarRig) -> None:
    radar_rig.radar.push(True, distance_m=1.0)
    radar_rig.wait(1.0)
    before = len(details(radar_rig.client))

    for metres in (1.5, 2.0, 2.5, 3.0):
        radar_rig.radar.push(True, distance_m=metres)
        radar_rig.wait(1.0)

    assert len(details(radar_rig.client)) == before
    assert payloads(radar_rig.client, DISTANCE) == ["1.00", "1.50", "2.00", "2.50", "3.00"]


def test_the_detail_is_published_at_least_every_30_seconds(radar_rig: RadarRig) -> None:
    radar_rig.radar.push(True, distance_m=1.0)
    radar_rig.wait(1.0)
    before = len(details(radar_rig.client))

    radar_rig.wait(29.0)
    assert len(details(radar_rig.client)) == before
    radar_rig.wait(1.0)
    assert len(details(radar_rig.client)) == before + 1
    radar_rig.wait(30.0)
    assert len(details(radar_rig.client)) == before + 2


def test_every_connect_publishes_the_detail_again(radar_rig: RadarRig) -> None:
    radar_rig.wait(1.0)
    radar_rig.client.clear()

    radar_rig.client.connection_drops()
    radar_rig.client.broker_accepts()

    assert len(details(radar_rig.client)) == 1


def test_a_reconnect_within_a_second_publishes_the_detail_when_the_second_is_up(radar_rig: RadarRig) -> None:
    radar_rig.client.clear()

    radar_rig.client.connection_drops()
    radar_rig.client.broker_accepts()
    assert details(radar_rig.client) == []

    radar_rig.wait(1.0)
    assert len(details(radar_rig.client)) == 1


def test_the_detail_is_published_for_a_single_plain_input_too(presence_rig: AgentRig) -> None:
    presence_rig.client.broker_accepts()
    fake_presence(presence_rig).set(True)
    presence_after(presence_rig, 1.0)

    assert details(presence_rig.client)[-1]["state"] == "ON"
    assert list(details(presence_rig.client)[-1]["inputs"]) == ["presence"]


def test_nothing_about_presence_is_published_while_disconnected(radar_rig: RadarRig) -> None:
    radar_rig.wait(1.0)
    radar_rig.client.connection_drops()
    radar_rig.client.clear()

    radar_rig.radar.push(True, distance_m=1.0)
    radar_rig.door.set(True)
    radar_rig.wait(1.0)
    radar_rig.radar.push(True, distance_m=2.0)
    radar_rig.wait(60.0)

    assert radar_rig.client.publishes == []


def test_the_latest_values_are_published_when_the_connection_is_back(radar_rig: RadarRig) -> None:
    radar_rig.wait(1.0)
    radar_rig.client.connection_drops()
    radar_rig.client.clear()
    radar_rig.radar.push(True, distance_m=1.0)
    radar_rig.door.set(True)
    radar_rig.wait(1.0)
    radar_rig.radar.push(True, distance_m=2.0)
    radar_rig.wait(5.0)

    radar_rig.client.broker_accepts()
    radar_rig.wait(0.0)

    assert payloads(radar_rig.client, RADAR) == ["ON"]
    assert payloads(radar_rig.client, DOOR) == ["ON"]
    assert payloads(radar_rig.client, DISTANCE) == ["2.00"]
    assert [d["state"] for d in details(radar_rig.client)] == ["ON"]
    assert payloads(radar_rig.client, PRESENCE) == ["ON"]


def test_a_publish_that_fails_is_not_marked_as_published_and_is_tried_again(radar_rig: RadarRig) -> None:
    radar_rig.radar.push(True, distance_m=2.0)
    radar_rig.wait(1.0)
    real_publish = radar_rig.client.publish

    def refuse(*args: object, **kwargs: object) -> None:
        raise RuntimeError("queue full")

    radar_rig.client.publish = refuse  # type: ignore[method-assign,assignment]
    radar_rig.radar.push(True, distance_m=1.0)
    radar_rig.wait(1.0)
    radar_rig.client.publish = real_publish  # type: ignore[method-assign]
    assert payloads(radar_rig.client, DISTANCE) == ["2.00"]

    radar_rig.wait(1.0)

    assert payloads(radar_rig.client, DISTANCE) == ["2.00", "1.00"]


def test_the_worker_waits_for_the_reporters_deadline_while_connected(radar_rig: RadarRig) -> None:
    agent = radar_rig.agent
    fusion = agent._presence_fusion
    reporter = agent._presence_reporter
    assert fusion is not None and reporter is not None
    radar_rig.radar.push(True, distance_m=2.0)
    radar_rig.wait(0.0)
    published_at = radar_rig.clock.now

    # A new distance has to wait out the second since the last one, and nothing else is due for 30 s.
    radar_rig.radar.push(True, distance_m=1.0)
    assert agent._report_deadline(fusion, reporter) == published_at + 1.0
    radar_rig.wait(1.0)
    assert agent._report_deadline(fusion, reporter) == published_at + 1.0 + 30.0


def test_a_reading_wakes_the_worker_only_when_something_is_due_before_it_wakes_itself(radar_rig: RadarRig) -> None:
    agent = radar_rig.agent
    wakes = []
    agent._presence_cond.notify_all = lambda: wakes.append(1)  # type: ignore[method-assign]
    radar_rig.radar.push(True, distance_m=2.0)
    radar_rig.wait(0.0)
    wakes.clear()

    # The worker is asleep until the detail's keep-alive.
    agent._presence_sleep_until = radar_rig.clock.now + 30.0
    radar_rig.radar.push(True, distance_m=2.01)
    assert wakes == []
    # A distance that is worth publishing is due in a second, which is before that.
    radar_rig.radar.push(True, distance_m=1.0)
    assert wakes == [1]

    # Asleep until then already: the next reading changes nothing.
    wakes.clear()
    agent._presence_sleep_until = radar_rig.clock.now + 1.0
    for metres in (0.5, 0.2, 0.9):
        radar_rig.radar.push(True, distance_m=metres)
    assert wakes == []


def test_a_reading_does_not_wake_the_worker_for_the_reporters_while_disconnected(radar_rig: RadarRig) -> None:
    agent = radar_rig.agent
    wakes = []
    # The first reading starts the radar's hold, which moves the fusion's deadline and so wakes the worker.
    radar_rig.radar.push(True, distance_m=2.0)
    radar_rig.client.connection_drops()
    agent._presence_cond.notify_all = lambda: wakes.append(1)  # type: ignore[method-assign]
    agent._presence_sleep_until = radar_rig.clock.now + 30.0

    # Nothing can be published, so a distance worth publishing is no reason to wake it.
    radar_rig.radar.push(True, distance_m=1.0)
    radar_rig.radar.push(True, distance_m=3.0)

    assert wakes == []


def test_a_connect_resets_the_reporter_and_wakes_the_worker(radar_rig: RadarRig) -> None:
    wakes = []
    radar_rig.agent._presence_cond.notify_all = lambda: wakes.append(1)  # type: ignore[method-assign]

    radar_rig.client.connection_drops()
    radar_rig.client.broker_accepts()

    assert wakes


class RealClock:
    """Stands in for a `FakeClock` where the agent runs on the real one: `now` is the time now."""

    @property
    def now(self) -> float:
        return time.monotonic()


class ThreadedReports:
    """An agent with its own presence worker and an LD2420-style input, on the real clock."""

    def __init__(self, config: Config) -> None:
        self.client = FakeMqttClient()
        self.radar = FakeEvidenceInput(RealClock())  # type: ignore[arg-type]
        inputs = (PresenceInputConfig(id="radar", type="ld2420_uart"),)
        self.agent = Agent(
            replace(config, sensors=SensorsConfig(presence=True), presence=PresenceConfig(inputs=inputs)),
            Hardware(system=FakeSystemInfo(), screen=FakeScreen(power=True), presence_inputs={"radar": self.radar}),
            client_factory=lambda _: self.client,
            screen_worker=False,
        )
        self.agent.start()


def test_the_worker_thread_publishes_a_distance_that_arrives_after_it_went_to_sleep(config: Config) -> None:
    rig = ThreadedReports(config)
    try:
        rig.client.broker_accepts()
        assert wait_until(lambda: len(sent(rig.client, DETAIL)) == 1)

        rig.radar.push(True, distance_m=2.0)
        assert wait_until(lambda: payloads(rig.client, DISTANCE) == ["2.00"])
    finally:
        rig.agent.stop()


def discovery_objects(client: FakeMqttClient) -> set[str]:
    """The object ids of every discovery config published that is not empty."""
    return {p.topic.split("/")[-2] for p in client.publishes if p.topic.startswith("homeassistant/") and p.payload}


def test_discovery_has_the_input_entities_and_the_distance_with_several_inputs_and_an_ld2420(
    radar_rig: RadarRig,
) -> None:
    objects = discovery_objects(radar_rig.client)

    assert {"presence_detail", "presence_distance", "presence_input_radar", "presence_input_door"} <= objects
    expected = discovery_messages(
        "homeassistant",
        "hallway",
        __version__,
        radar_rig.config.diagnostics_interval_seconds,
        button=False,
        presence=True,
        light=False,
        light_report_seconds=radar_rig.config.light.report_seconds,
        presence_inputs=["radar", "door"],
        presence_distance=True,
    )
    assert [p for p in radar_rig.client.publishes if p.topic.startswith("homeassistant/")] == [
        Published(m.topic, m.payload, 1, True) for m in expected
    ]


def test_discovery_has_no_input_entities_with_one_input(
    config: Config, system: FakeSystemInfo, screen: FakeScreen, presence_rig: AgentRig
) -> None:
    one_radar = RadarRig(config, system, screen, with_door=False)
    presence_rig.client.broker_accepts()

    radar_objects = discovery_objects(one_radar.client)
    pin_objects = discovery_objects(presence_rig.client)

    assert "presence_distance" in radar_objects
    assert not {o for o in radar_objects | pin_objects if o.startswith("presence_input_")}
    # One plain input has no distance to report: its entity is the empty config that removes it.
    assert "presence_distance" not in pin_objects
    assert "presence_detail" in pin_objects


def test_discovery_has_no_distance_without_an_ld2420(multi: MultiRig) -> None:
    objects = discovery_objects(multi.client)

    assert {"presence_input_a", "presence_input_b"} <= objects
    assert "presence_distance" not in objects


def test_discovery_has_none_of_it_when_presence_is_off(rig: AgentRig) -> None:
    rig.client.broker_accepts()

    assert not {o for o in discovery_objects(rig.client) if o.startswith("presence")}


# An mqtt input: another sensor's topic, read through the agent's own broker connection. It has no hardware, so the
# rig gives the agent none for it. `hall` is the mqtt input; `door` (a FakePresence) is beside it when asked.

HALL_TOPIC = "zigbee2mqtt/hall_motion"
HALL = "wallcal/hallway/pi/presence/hall_pir"


class MqttRig:
    def __init__(
        self,
        config: Config,
        system: FakeSystemInfo,
        screen: FakeScreen,
        mqtt: MqttInputConfig | None = None,
        with_door: bool = False,
        sensors: SensorsConfig | None = None,
    ) -> None:
        self.client = FakeMqttClient()
        self.clock = FakeClock()
        self.door = FakePresence()
        hall = PresenceInputConfig(
            id="hall_pir", type="mqtt", hold_ms=500, mqtt=mqtt or MqttInputConfig(topic=HALL_TOPIC)
        )
        inputs = (hall, PresenceInputConfig(id="door", type="gpio", hold_ms=500, pin=22)) if with_door else (hall,)
        self.config = replace(
            config,
            sensors=sensors or SensorsConfig(presence=True),
            presence=PresenceConfig(inputs=inputs),
        )
        self.agent = Agent(
            self.config,
            Hardware(system=system, screen=screen, presence_inputs={"door": self.door} if with_door else {}),
            client_factory=self._factory,
            clock=self.clock,
            screen_worker=False,
            button_worker=False,
            presence_worker=False,
            light_worker=False,
            fallback_worker=False,
        )

    def _factory(self, client_id: str) -> FakeMqttClient:
        self.client.client_id = client_id
        return self.client

    def start(self) -> "MqttRig":
        self.agent.start()
        self.client.broker_accepts()
        return self

    def say(self, payload: str, topic: str = HALL_TOPIC) -> None:
        self.client.message_arrives(topic, payload)

    def wait(self, seconds: float) -> list[str]:
        self.clock.advance(seconds)
        self.agent.run_presence_work()
        return payloads(self.client, PRESENCE)


@pytest.fixture
def mqtt_rig(config: Config, system: FakeSystemInfo, screen: FakeScreen) -> MqttRig:
    return MqttRig(config, system, screen).start()


@pytest.fixture
def mqtt_door_rig(config: Config, system: FakeSystemInfo, screen: FakeScreen) -> MqttRig:
    return MqttRig(config, system, screen, with_door=True).start()


def test_an_mqtt_input_subscribes_to_its_topic_at_qos_1_on_every_connect(mqtt_rig: MqttRig) -> None:
    assert (HALL_TOPIC, 1) in mqtt_rig.client.subscriptions
    mqtt_rig.client.subscriptions.clear()

    mqtt_rig.client.connection_drops()
    mqtt_rig.client.broker_accepts()

    assert mqtt_rig.client.subscriptions.count((HALL_TOPIC, 1)) == 1


def test_two_mqtt_inputs_on_one_topic_subscribe_once(
    config: Config, system: FakeSystemInfo, screen: FakeScreen
) -> None:
    first = PresenceInputConfig(id="a", type="mqtt", mqtt=MqttInputConfig(topic=HALL_TOPIC, json_path=("occupancy",)))
    second = PresenceInputConfig(id="b", type="mqtt", mqtt=MqttInputConfig(topic=HALL_TOPIC, json_path=("tamper",)))
    rig = MqttRig(config, system, screen)
    rig.config = replace(rig.config, presence=PresenceConfig(inputs=(first, second)))
    rig.agent = Agent(
        rig.config,
        Hardware(system=system, screen=screen),
        client_factory=rig._factory,
        clock=rig.clock,
        screen_worker=False,
        button_worker=False,
        presence_worker=False,
        light_worker=False,
        fallback_worker=False,
    )
    rig.start()

    assert rig.client.subscriptions.count((HALL_TOPIC, 1)) == 1
    rig.say('{"occupancy": true, "tamper": false}')
    rig.wait(0.5)
    assert payloads(rig.client, PRESENCE)[-1] == "ON"


def test_start_logs_the_mqtt_input_by_id_and_topic(
    config: Config, system: FakeSystemInfo, screen: FakeScreen, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        MqttRig(config, system, screen).agent.start()

    assert "Watching presence input hall_pir on zigbee2mqtt/hall_motion (MQTT)" in [
        r.getMessage() for r in caplog.records
    ]


def test_a_message_on_its_topic_drives_the_presence_state(mqtt_rig: MqttRig) -> None:
    mqtt_rig.say("ON")
    assert mqtt_rig.wait(0.4) == []
    assert mqtt_rig.wait(0.1) == ["ON"]

    mqtt_rig.say("OFF")
    assert mqtt_rig.wait(0.5) == ["ON", "OFF"]


def test_a_retained_message_is_used_like_any_other(mqtt_rig: MqttRig) -> None:
    mqtt_rig.client.message_arrives(HALL_TOPIC, "ON", retain=True)

    assert mqtt_rig.wait(0.5) == ["ON"]


def test_a_message_on_another_topic_is_not_given_to_the_input(mqtt_rig: MqttRig) -> None:
    mqtt_rig.say("ON", topic="zigbee2mqtt/kitchen_motion")

    assert mqtt_rig.wait(1.0) == []


def test_an_mqtt_input_beside_another_input_in_any_mode(mqtt_door_rig: MqttRig) -> None:
    mqtt_door_rig.door.set(False)
    mqtt_door_rig.say("ON")
    assert mqtt_door_rig.wait(0.5) == ["ON"]

    mqtt_door_rig.say("OFF")
    assert mqtt_door_rig.wait(0.5) == ["ON", "OFF"]

    mqtt_door_rig.door.set(True)
    assert mqtt_door_rig.wait(0.5) == ["ON", "OFF", "ON"]


def test_a_json_field_is_read_with_json_path(config: Config, system: FakeSystemInfo, screen: FakeScreen) -> None:
    mqtt = MqttInputConfig(topic=HALL_TOPIC, json_path=("occupancy",))
    rig = MqttRig(config, system, screen, mqtt=mqtt).start()

    rig.say('{"battery": 90, "occupancy": true}')
    assert rig.wait(0.5) == ["ON"]
    rig.say('{"battery": 89, "occupancy": false}')
    assert rig.wait(0.5) == ["ON", "OFF"]


def test_a_payload_that_cannot_be_read_is_ignored_and_warned_about_once(
    mqtt_rig: MqttRig, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.DEBUG, logger="wallcal_agent.mqtt_input"):
        mqtt_rig.say("maybe")
        mqtt_rig.say("perhaps")
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]

    assert mqtt_rig.wait(5.0) == []
    assert len(warnings) == 1
    assert "hall_pir" in warnings[0].getMessage() and HALL_TOPIC in warnings[0].getMessage()
    fusion = mqtt_rig.agent._presence_fusion
    assert fusion is not None
    assert fusion.snapshot().inputs[0].has_evidence is False


def test_an_empty_payload_is_ignored(mqtt_rig: MqttRig) -> None:
    mqtt_rig.say("")

    assert mqtt_rig.wait(5.0) == []


def staleness_rig(config: Config, system: FakeSystemInfo, screen: FakeScreen, with_door: bool = False) -> MqttRig:
    mqtt = MqttInputConfig(topic=HALL_TOPIC, stale_after_s=600)
    return MqttRig(config, system, screen, mqtt=mqtt, with_door=with_door).start()


def test_an_input_that_goes_quiet_fails_and_is_logged_once(
    config: Config, system: FakeSystemInfo, screen: FakeScreen, caplog: pytest.LogCaptureFixture
) -> None:
    rig = staleness_rig(config, system, screen)
    rig.say("ON")
    assert rig.wait(0.5) == ["ON"]

    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        rig.wait(599.0)
        assert rig.agent._presence_fusion is not None and not rig.agent._presence_fusion.failed
        rig.wait(1.0)
        rig.wait(60.0)

    fusion = rig.agent._presence_fusion
    assert fusion is not None
    assert fusion.failed and fusion.stale == ("hall_pir",)
    warning = (
        "Presence input hall_pir: nothing heard on zigbee2mqtt/hall_motion for 600 s; "
        "leaving it out until it reports again"
    )
    assert [r.getMessage() for r in caplog.records].count(warning) == 1
    assert any(r.levelno == logging.WARNING and r.getMessage() == warning for r in caplog.records)
    # The last answer stands: with nothing else to go by, the screen is not switched off.
    assert payloads(rig.client, PRESENCE) == ["ON"]


def test_a_stale_input_is_left_out_and_the_other_input_decides(
    config: Config, system: FakeSystemInfo, screen: FakeScreen
) -> None:
    rig = staleness_rig(config, system, screen, with_door=True)
    rig.door.set(False)
    rig.say("ON")
    assert rig.wait(0.5) == ["ON"]

    # The hall sensor says ON and then goes quiet; the door says nobody. When the hall input is left out, nobody wins.
    assert rig.wait(600.0) == ["ON", "OFF"]


def test_hearing_from_a_stale_input_again_is_logged_and_its_first_reading_has_to_hold(
    config: Config, system: FakeSystemInfo, screen: FakeScreen, caplog: pytest.LogCaptureFixture
) -> None:
    rig = staleness_rig(config, system, screen)
    rig.say("ON")
    rig.wait(0.5)
    rig.wait(600.0)

    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        rig.say("OFF")
        rig.wait(0.1)
        rig.wait(0.5)

    assert [r.getMessage() for r in caplog.records].count("Presence input hall_pir: heard from again") == 1
    fusion = rig.agent._presence_fusion
    assert fusion is not None
    assert fusion.stale == () and not fusion.failed
    assert payloads(rig.client, PRESENCE) == ["ON", "OFF"]


def test_a_second_silence_is_warned_about_again(
    config: Config, system: FakeSystemInfo, screen: FakeScreen, caplog: pytest.LogCaptureFixture
) -> None:
    rig = staleness_rig(config, system, screen)
    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        rig.say("ON")
        rig.wait(600.0)
        rig.say("ON")
        rig.wait(0.1)
        rig.wait(600.0)

    messages = [r.getMessage() for r in caplog.records]
    assert sum("nothing heard on" in m for m in messages) == 2
    assert messages.count("Presence input hall_pir: heard from again") == 1


def test_an_input_with_no_stale_after_never_goes_stale(mqtt_rig: MqttRig) -> None:
    mqtt_rig.say("ON")
    mqtt_rig.wait(0.5)
    mqtt_rig.wait(86400.0)

    fusion = mqtt_rig.agent._presence_fusion
    assert fusion is not None
    assert not fusion.failed and fusion.stale == ()


def test_losing_the_broker_fails_the_mqtt_input_at_once_and_a_message_brings_it_back(
    config: Config, system: FakeSystemInfo, screen: FakeScreen, caplog: pytest.LogCaptureFixture
) -> None:
    rig = staleness_rig(config, system, screen)
    rig.say("ON")
    rig.wait(0.5)

    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        rig.client.connection_drops()
        rig.wait(0.1)
    fusion = rig.agent._presence_fusion
    assert fusion is not None
    assert fusion.failed
    assert "Presence: every input has failed; keeping the last state" in [r.getMessage() for r in caplog.records]
    # A lost broker is not a silent sensor, and being back is not hearing from it.
    assert fusion.stale == ()

    rig.client.broker_accepts()
    # The connect publishes the remembered state again.
    rig.client.clear()
    rig.wait(30.0)
    assert fusion.failed
    assert payloads(rig.client, PRESENCE) == []
    rig.say("OFF")
    assert rig.wait(0.1) == []
    assert not fusion.failed
    assert rig.wait(0.5) == ["OFF"]


def test_losing_the_broker_while_stale_is_not_logged_as_heard_again(
    config: Config, system: FakeSystemInfo, screen: FakeScreen, caplog: pytest.LogCaptureFixture
) -> None:
    rig = staleness_rig(config, system, screen)
    rig.say("ON")
    rig.wait(600.0)

    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        rig.client.connection_drops()
        rig.wait(1.0)

    assert "Presence input hall_pir: heard from again" not in [r.getMessage() for r in caplog.records]


def test_losing_the_broker_forgets_the_mqtt_input_while_another_input_decides(mqtt_door_rig: MqttRig) -> None:
    mqtt_door_rig.door.set(False)
    mqtt_door_rig.say("ON")
    assert mqtt_door_rig.wait(0.5) == ["ON"]

    mqtt_door_rig.client.connection_drops()
    mqtt_door_rig.client.broker_accepts()
    mqtt_door_rig.client.clear()

    # The stuck ON is gone at once; the door, still working, says nobody.
    assert mqtt_door_rig.wait(0.5) == ["OFF"]


def test_the_mqtt_input_has_its_own_topic_with_several_inputs(mqtt_door_rig: MqttRig) -> None:
    mqtt_door_rig.door.set(False)
    mqtt_door_rig.say("ON")
    mqtt_door_rig.wait(0.5)

    assert payloads(mqtt_door_rig.client, HALL)[-1] == "ON"
    assert sent(mqtt_door_rig.client, HALL)[-1] == Published(HALL, "ON", 1, True)

    mqtt_door_rig.client.connection_drops()
    mqtt_door_rig.client.broker_accepts()
    mqtt_door_rig.wait(1.0)
    # Failed, so unknown again.
    assert payloads(mqtt_door_rig.client, HALL)[-1] == ""
    detail = details(mqtt_door_rig.client)[-1]
    assert detail["inputs"]["hall_pir"]["healthy"] is False
    assert detail["inputs"]["door"]["healthy"] is True


def test_nothing_is_heard_from_the_input_after_stop(mqtt_rig: MqttRig) -> None:
    mqtt_rig.agent.stop()
    mqtt_rig.client.clear()

    mqtt_rig.say("ON")
    mqtt_rig.client.connection_drops()
    mqtt_rig.wait(5.0)

    assert presence_publishes(mqtt_rig.client) == []
    fusion = mqtt_rig.agent._presence_fusion
    assert fusion is not None
    assert fusion.snapshot().inputs[0].has_evidence is False


def test_stale_after_s_reaches_the_fusion(config: Config, system: FakeSystemInfo, screen: FakeScreen) -> None:
    rig = staleness_rig(config, system, screen)
    fusion = rig.agent._presence_fusion
    assert fusion is not None
    heard = rig.clock.now
    rig.say("ON")
    rig.wait(0.5)

    assert fusion.next_deadline() == heard + 600


def test_no_new_subscription_without_an_mqtt_input(
    presence_rig: AgentRig, multi: MultiRig, radar_rig: RadarRig, rig: AgentRig
) -> None:
    presence_rig.client.broker_accepts()
    rig.client.broker_accepts()
    expected = {
        (topics.topic_for("hallway", name), 1)
        for name in (
            topics.SCREEN_SET,
            topics.SCREEN_ROUTE,
            topics.KIOSK_SET,
            topics.SCREEN_SCHEDULE,
            topics.SETTINGS_SET,
            topics.AGENT_RESTART,
            topics.SETTINGS_CAMERA_LIGHT_SET,
            topics.SETTINGS_CAMERA_LIGHT_SCALE_SET,
            topics.SETTINGS_FALLBACK_SET,
            *topics.WATCHED,
        )
    }
    expected.add(("homeassistant/status", 1))

    for client in (presence_rig.client, rig.client, multi.client, radar_rig.client):
        assert set(client.subscriptions) <= expected


def test_an_mqtt_input_is_off_with_sensors_presence_off(
    config: Config, system: FakeSystemInfo, screen: FakeScreen
) -> None:
    rig = MqttRig(config, system, screen, sensors=SensorsConfig(presence=False)).start()

    assert (HALL_TOPIC, 1) not in rig.client.subscriptions
    rig.say("ON")
    assert rig.wait(5.0) == []
    assert rig.agent._presence_fusion is None


# The camera. Its input is the agent's end of a socket, so these use a fake one that takes the light and hands in
# evidence with a motion value: what is checked is what the agent does with it.


class FakeCameraInput(FakeEvidenceInput):
    def __init__(self, clock: FakeClock) -> None:
        super().__init__(clock)
        self.lux: list[tuple[float, float]] = []
        # Every `set_switch` call, in order, and whether the input had been started at the time of each.
        self.switch_calls: list[bool] = []
        self.switch_before_start: list[bool] = []
        # Every `note_presence` call, in order, and whether the input had been started at the time of each.
        self.presence_calls: list[bool | None] = []
        self.presence_before_start: list[bool] = []
        # How many times `note_screen` was called.
        self.screen_notes = 0
        # Every `set_ignored` call, in order.
        self.ignored: list[topics.CameraIgnored] = []
        # The room's light: whether this camera estimates it, and where the agent asked for the estimates to go.
        self.estimates_light = False
        self.lux_listener: Callable[[float, float], None] | None = None
        self.lux_listener_before_start: bool | None = None

    def set_lux_listener(self, listener: Callable[[float, float], None] | None) -> None:
        self.lux_listener = listener
        self.lux_listener_before_start = self._on_evidence is None

    def note_presence(self, present: bool | None) -> None:
        self.presence_calls.append(present)
        self.presence_before_start.append(self._on_evidence is None)

    def note_screen(self) -> None:
        self.screen_notes += 1

    def set_ignored(self, ignored: topics.CameraIgnored) -> None:
        self.ignored.append(ignored)

    def set_switch(self, on: bool) -> None:
        self.switch_calls.append(on)
        self.switch_before_start.append(self._on_evidence is None)

    def request_snapshot(self, done: Callable[[Snapshot], None]) -> None:
        """Answers at once with `snapshot_answer` (a small picture unless a test sets another)."""
        done(self.snapshot_answer)

    snapshot_answer = Snapshot("x", "/9j/AAAA", 480, 270, None)

    def note_lux(self, lux: float, at: float) -> None:
        self.lux.append((lux, at))

    def push_motion(self, motion: float | None, *, present: bool | None = True) -> None:
        assert self._on_evidence is not None
        self._on_evidence(
            Evidence(
                present=present,
                confidence=0.4,
                healthy=True,
                motion=motion,
                at=self._clock.now,
                motion_only=present is True,
            )
        )

    def push_people(self, people: int | None, *, present: bool | None = True, healthy: bool = True) -> None:
        """Evidence from a camera whose person detector counted `people` (None: it has no current count)."""
        assert self._on_evidence is not None
        self._on_evidence(
            Evidence(
                present=present,
                confidence=0.8,
                healthy=healthy,
                people=people if healthy else None,
                motion=0.0,
                at=self._clock.now,
            )
        )


class CameraRig:
    """A camera input (`camera`) and a gpio one (`door`), and a light sensor, connected. `person` is the camera's
    person detector setting (the default one counts people)."""

    def __init__(
        self,
        config: Config,
        system: FakeSystemInfo,
        screen: FakeScreen,
        with_light: bool = True,
        state_path: str | None = None,
        connect: bool = True,
        person: CameraPerson | None = None,
        camera_light: CameraLight | None = None,
    ) -> None:
        self.client = FakeMqttClient()
        self.clock = FakeClock()
        self.door = FakePresence()
        self.camera = FakeCameraInput(self.clock)
        self.camera.estimates_light = camera_light is not None
        self.light = FakeLight(lux=100.0) if with_light else None
        self.config = replace(
            config,
            sensors=SensorsConfig(presence=True, light=with_light),
            presence=PresenceConfig(
                inputs=(
                    PresenceInputConfig(
                        id="camera",
                        type="camera",
                        camera=CameraSettings() if person is None else CameraSettings(person=person),
                        camera_light=camera_light,
                    ),
                    PresenceInputConfig(id="door", type="gpio", pin=22),
                )
            ),
        )
        self.agent = Agent(
            self.config,
            Hardware(
                system=system,
                screen=screen,
                presence_inputs={"camera": self.camera, "door": self.door},
                light=self.light,
            ),
            client_factory=self._factory,
            clock=self.clock,
            screen_worker=False,
            button_worker=False,
            presence_worker=False,
            light_worker=False,
            fallback_worker=False,
            state_path=state_path,
        )
        self.agent.start()
        if connect:
            self.client.broker_accepts()

    def _factory(self, client_id: str) -> FakeMqttClient:
        self.client.client_id = client_id
        return self.client

    def wait(self, seconds: float) -> list[str]:
        self.clock.advance(seconds)
        self.agent.run_presence_work()
        return [p.payload or "" for p in presence_publishes(self.client)]


@pytest.fixture
def camera_rig(config: Config, system: FakeSystemInfo, screen: FakeScreen, state_file: str) -> CameraRig:
    return CameraRig(config, system, screen, state_path=state_file)


def test_a_camera_input_is_used_as_it_is_and_takes_the_light(camera_rig: CameraRig) -> None:
    inputs = dict((item.id, source) for item, source in camera_rig.agent._presence_inputs)
    assert inputs["camera"] is camera_rig.camera

    camera_rig.clock.advance(5.0)
    camera_rig.light.lux = 42.5  # type: ignore[union-attr]
    camera_rig.agent.run_light_work()

    assert camera_rig.camera.lux == [(42.5, camera_rig.clock.now)]


def test_the_light_reaches_the_camera_while_the_broker_is_away(camera_rig: CameraRig) -> None:
    camera_rig.client.connection_drops()
    camera_rig.light.lux = 1.0  # type: ignore[union-attr]

    camera_rig.agent.run_light_work(now=7.0)

    assert camera_rig.camera.lux == [(1.0, 7.0)]


def test_a_failed_light_reading_tells_the_camera_nothing(camera_rig: CameraRig) -> None:
    camera_rig.light.error = "bus gone"  # type: ignore[union-attr]

    camera_rig.agent.run_light_work()

    assert camera_rig.camera.lux == []


def test_an_input_that_cannot_take_the_light_does_not_stop_the_light_worker(
    camera_rig: CameraRig, caplog: pytest.LogCaptureFixture
) -> None:
    def explode(lux: float, at: float) -> None:
        raise RuntimeError("boom")

    camera_rig.camera.note_lux = explode  # type: ignore[method-assign]

    with caplog.at_level(logging.ERROR, logger="wallcal_agent.agent"):
        camera_rig.agent.run_light_work()

    assert len(light_publishes(camera_rig.client)) == 1
    assert "failed to take the light reading" in caplog.text


@pytest.fixture
def camera_light_rig(config: Config, system: FakeSystemInfo, screen: FakeScreen, state_file: str) -> CameraRig:
    """A camera that estimates the room's light, on a Pi with no light sensor."""
    return CameraRig(config, system, screen, with_light=False, state_path=state_file, camera_light=CameraLight())


def test_a_camera_that_estimates_the_light_is_given_somewhere_to_send_it_before_it_starts(
    camera_light_rig: CameraRig,
) -> None:
    assert camera_light_rig.camera.lux_listener is not None
    assert camera_light_rig.camera.lux_listener_before_start is True


def test_a_camera_that_does_not_estimate_the_light_is_given_nowhere_to_send_it(camera_rig: CameraRig) -> None:
    assert camera_rig.camera.lux_listener is None


def test_the_cameras_estimate_is_published_as_the_rooms_light(camera_light_rig: CameraRig) -> None:
    listener = camera_light_rig.camera.lux_listener
    assert listener is not None

    listener(250.0, 1.0)
    listener(255.0, 2.0)  # not a meaningful change
    listener(120.0, 3.0)
    listener(121.0, 40.0)  # the heartbeat: 30 s since the last one published

    assert payloads(camera_light_rig.client, ILLUMINANCE) == ["250", "120", "121"]
    assert all(not p.retain for p in light_publishes(camera_light_rig.client))


def test_the_cameras_estimate_is_not_published_or_counted_while_the_broker_is_away(camera_light_rig: CameraRig) -> None:
    listener = camera_light_rig.camera.lux_listener
    assert listener is not None
    camera_light_rig.client.connection_drops()

    listener(250.0, 1.0)
    assert payloads(camera_light_rig.client, ILLUMINANCE) == []

    camera_light_rig.client.broker_accepts()
    listener(250.0, 2.0)
    assert payloads(camera_light_rig.client, ILLUMINANCE) == ["250"]


def test_the_cameras_estimate_never_goes_back_to_the_camera_as_the_light(camera_light_rig: CameraRig) -> None:
    listener = camera_light_rig.camera.lux_listener
    assert listener is not None

    listener(0.5, 1.0)

    assert camera_light_rig.camera.lux == []


def test_discovery_has_the_illuminance_entity_when_the_camera_estimates_the_light(camera_light_rig: CameraRig) -> None:
    payload = by_topic(camera_light_rig.client)[ILLUMINANCE_DISCOVERY].payload

    assert payload
    assert json.loads(payload)["state_topic"] == ILLUMINANCE


def test_an_input_without_note_lux_is_not_given_the_light(radar_rig: RadarRig) -> None:
    assert radar_rig.agent._lux_listeners == []


def test_the_detail_has_the_cameras_motion(camera_rig: CameraRig) -> None:
    camera_rig.camera.push_motion(0.12345)
    camera_rig.wait(1.0)

    detail = details(camera_rig.client)[-1]

    assert detail["inputs"]["camera"]["motion"] == 0.123
    assert "motion" not in detail["inputs"]["door"]


# The camera's person detector. The agent tells the camera input the fused presence, and publishes the people it counts.

PEOPLE = "wallcal/hallway/pi/presence/people"
PEOPLE_DISCOVERY = "homeassistant/sensor/wallcal_pi_hallway/presence_people/config"


def test_the_camera_is_told_the_fused_presence_before_it_starts_and_whenever_it_changes(camera_rig: CameraRig) -> None:
    # What there is at the start: nothing yet. It is told before the input starts, as the switch is.
    assert camera_rig.camera.presence_calls == [None]
    assert camera_rig.camera.presence_before_start == [True]

    camera_rig.door.set(True)
    camera_rig.wait(1.0)
    assert camera_rig.camera.presence_calls == [None, True]
    assert camera_rig.camera.presence_before_start[-1] is False

    # Nothing new while it stays that way.
    camera_rig.wait(5.0)
    assert camera_rig.camera.presence_calls == [None, True]

    camera_rig.door.set(False)
    camera_rig.wait(1.0)
    assert camera_rig.camera.presence_calls == [None, True, False]


def test_the_camera_is_told_a_presence_that_was_there_before_a_restart_of_the_input_only_by_the_agent(
    camera_rig: CameraRig,
) -> None:
    # The agent tells the input only what it has itself: a reconnect to the broker is not a change of presence.
    camera_rig.door.set(True)
    camera_rig.wait(1.0)
    camera_rig.client.connection_drops()
    camera_rig.client.broker_accepts()

    assert camera_rig.camera.presence_calls == [None, True]


def test_an_input_that_cannot_take_the_presence_does_not_stop_the_presence_worker(
    camera_rig: CameraRig, caplog: pytest.LogCaptureFixture
) -> None:
    def explode(present: bool | None) -> None:
        raise RuntimeError("boom")

    camera_rig.camera.note_presence = explode  # type: ignore[method-assign]

    with caplog.at_level(logging.ERROR, logger="wallcal_agent.agent"):
        camera_rig.door.set(True)
        camera_rig.wait(1.0)

    assert [p.payload for p in presence_publishes(camera_rig.client)][-1] == "ON"
    assert "failed to take the presence" in caplog.text


def test_an_input_without_note_presence_is_not_told_the_presence(radar_rig: RadarRig) -> None:
    assert radar_rig.agent._presence_listeners == []


def test_the_camera_input_is_the_one_told_the_presence(camera_rig: CameraRig) -> None:
    assert camera_rig.agent._presence_listeners == [camera_rig.camera]


def test_the_camera_is_told_when_the_panel_is_switched_at_once_and_when_it_is_done(camera_rig: CameraRig) -> None:
    agent, camera = camera_rig.agent, camera_rig.camera

    agent._request_panel(False)
    assert camera.screen_notes == 1
    agent.run_screen_work()
    assert camera.screen_notes == 2


def test_the_camera_is_not_told_of_a_panel_request_that_changes_nothing(camera_rig: CameraRig) -> None:
    agent, camera = camera_rig.agent, camera_rig.camera
    agent._request_panel(True)
    agent.run_screen_work()
    before = camera.screen_notes

    agent._request_panel(True)
    agent.run_screen_work()

    assert camera.screen_notes == before


def test_a_camera_that_cannot_take_the_screens_switch_does_not_stop_the_panel(
    camera_rig: CameraRig, caplog: pytest.LogCaptureFixture
) -> None:
    def explode() -> None:
        raise RuntimeError("boom")

    camera_rig.camera.note_screen = explode  # type: ignore[method-assign]

    with caplog.at_level(logging.ERROR, logger="wallcal_agent.agent"):
        camera_rig.agent._request_panel(False)
        camera_rig.agent.run_screen_work()

    assert camera_rig.agent._screen_applied is False
    assert "failed to take the screen's switch" in caplog.text


def test_people_are_published_when_the_camera_counts_not_retained_at_qos_1(camera_rig: CameraRig) -> None:
    assert sent(camera_rig.client, PEOPLE) == []

    camera_rig.camera.push_people(2)
    camera_rig.wait(0.0)

    assert sent(camera_rig.client, PEOPLE) == [Published(PEOPLE, "2", 1, False)]


def test_a_count_of_zero_is_published(camera_rig: CameraRig) -> None:
    camera_rig.camera.push_people(0, present=False)
    camera_rig.wait(0.0)

    assert payloads(camera_rig.client, PEOPLE) == ["0"]


def test_people_are_published_when_they_change_and_not_when_they_do_not(camera_rig: CameraRig) -> None:
    camera_rig.camera.push_people(1)
    camera_rig.wait(0.0)
    camera_rig.camera.push_people(1)
    camera_rig.wait(1.0)
    assert payloads(camera_rig.client, PEOPLE) == ["1"]

    camera_rig.camera.push_people(3)
    camera_rig.wait(1.0)
    camera_rig.camera.push_people(0, present=False)
    camera_rig.wait(1.0)
    assert payloads(camera_rig.client, PEOPLE) == ["1", "3", "0"]


def test_people_are_published_at_most_once_a_second_with_the_count_at_that_time(camera_rig: CameraRig) -> None:
    camera_rig.camera.push_people(1)
    camera_rig.wait(0.0)

    camera_rig.camera.push_people(2)
    camera_rig.wait(0.4)
    camera_rig.camera.push_people(3)
    camera_rig.wait(0.4)
    assert payloads(camera_rig.client, PEOPLE) == ["1"]

    camera_rig.wait(0.2)
    assert payloads(camera_rig.client, PEOPLE) == ["1", "3"]


def test_nothing_is_published_while_the_camera_has_no_count_and_never_an_empty_payload(camera_rig: CameraRig) -> None:
    camera_rig.camera.push_people(None)
    camera_rig.wait(1.0)
    assert sent(camera_rig.client, PEOPLE) == []

    camera_rig.camera.push_people(2)
    camera_rig.wait(1.0)
    # It loses its count (the camera can't see, or the count is too old) and then fails: the last count stands.
    camera_rig.camera.push_people(None)
    camera_rig.wait(1.0)
    camera_rig.camera.push_people(None, present=None, healthy=False)
    camera_rig.wait(1.0)

    assert payloads(camera_rig.client, PEOPLE) == ["2"]


def test_the_count_is_published_again_after_every_connect(camera_rig: CameraRig) -> None:
    camera_rig.camera.push_people(2)
    camera_rig.wait(1.0)
    camera_rig.client.clear()

    camera_rig.client.connection_drops()
    camera_rig.clock.advance(1.0)
    camera_rig.client.broker_accepts()

    assert sent(camera_rig.client, PEOPLE) == [Published(PEOPLE, "2", 1, False)]


def test_no_people_are_published_while_the_broker_is_away_and_the_count_then_is_the_one_published(
    camera_rig: CameraRig,
) -> None:
    camera_rig.client.connection_drops()
    camera_rig.camera.push_people(4)
    camera_rig.wait(1.0)
    assert sent(camera_rig.client, PEOPLE) == []

    camera_rig.client.broker_accepts()

    assert payloads(camera_rig.client, PEOPLE) == ["4"]


def test_a_change_of_the_people_alone_does_not_publish_the_detail_but_the_next_detail_has_it(
    camera_rig: CameraRig,
) -> None:
    camera_rig.camera.push_people(1)
    camera_rig.wait(1.0)
    before = len(details(camera_rig.client))

    camera_rig.camera.push_people(2)
    camera_rig.wait(1.0)
    assert len(details(camera_rig.client)) == before

    camera_rig.wait(30.0)
    assert details(camera_rig.client)[-1]["inputs"]["camera"]["people"] == 2


def test_no_people_are_published_when_person_detection_is_off(
    config: Config, system: FakeSystemInfo, screen: FakeScreen
) -> None:
    rig = CameraRig(config, system, screen, person=CameraPerson(enabled=False))
    rig.camera.push_people(2)
    rig.wait(2.0)

    assert sent(rig.client, PEOPLE) == []
    # Discovery removes the sensor instead of adding it.
    assert by_topic(rig.client)[PEOPLE_DISCOVERY].payload == ""


def test_the_people_sensor_is_discovered_when_the_camera_counts_people(camera_rig: CameraRig) -> None:
    published = by_topic(camera_rig.client)[PEOPLE_DISCOVERY]

    config = json.loads(published.payload or "")
    assert published.retain is True
    assert config["state_topic"] == PEOPLE
    assert config["name"] == "People in view"


def test_no_people_sensor_is_discovered_without_a_camera(rig: AgentRig, radar_rig: RadarRig) -> None:
    rig.client.broker_accepts()
    for client in (rig.client, radar_rig.client):
        assert by_topic(client)[PEOPLE_DISCOVERY].payload == ""
        assert sent(client, PEOPLE) == []


def test_the_detail_has_the_cameras_people(camera_rig: CameraRig) -> None:
    camera_rig.camera.push_people(3)
    camera_rig.wait(1.0)

    detail = details(camera_rig.client)[-1]

    assert detail["inputs"]["camera"]["people"] == 3
    assert "people" not in detail["inputs"]["door"]


# The camera switch. `pi/camera/set` is saved, handed to the camera input and answered with the retained state.

CAMERA_SET = "wallcal/hallway/pi/camera/set"
CAMERA_SNAPSHOT_GET = "wallcal/hallway/pi/camera/snapshot/get"
CAMERA_SNAPSHOT = "wallcal/hallway/pi/camera/snapshot"
CAMERA_STATE = "wallcal/hallway/pi/camera/state"
CAMERA_DISCOVERY = "homeassistant/switch/wallcal_pi_hallway/camera/config"


def camera_states(client: FakeMqttClient) -> list[Published]:
    return [p for p in client.publishes if p.topic == CAMERA_STATE]


def say_camera(rig: CameraRig, payload: str, retain: bool = False) -> None:
    rig.client.message_arrives(CAMERA_SET, payload, retain=retain)


def saved(path: str) -> dict:
    with open(path, encoding="utf-8") as handle:
        return json.load(handle)


def test_the_agent_subscribes_to_the_camera_switch_on_every_connect(camera_rig: CameraRig) -> None:
    assert (CAMERA_SET, 1) in camera_rig.client.subscriptions

    camera_rig.client.subscriptions.clear()
    camera_rig.client.connection_drops()
    camera_rig.client.broker_accepts()

    assert (CAMERA_SET, 1) in camera_rig.client.subscriptions


def test_the_camera_state_is_published_retained_on_every_connect(camera_rig: CameraRig) -> None:
    assert camera_states(camera_rig.client) == [Published(CAMERA_STATE, "ON", 1, True)]

    camera_rig.client.clear()
    camera_rig.client.connection_drops()
    camera_rig.client.broker_accepts()

    assert camera_states(camera_rig.client) == [Published(CAMERA_STATE, "ON", 1, True)]


def test_the_camera_discovery_config_is_published_when_there_is_a_camera(camera_rig: CameraRig) -> None:
    published = by_topic(camera_rig.client)[CAMERA_DISCOVERY]

    config = json.loads(published.payload or "")
    assert published.retain is True
    assert config["command_topic"] == CAMERA_SET
    assert config["state_topic"] == CAMERA_STATE


def test_switching_the_camera_off_is_saved_applied_and_published(camera_rig: CameraRig, state_file: str) -> None:
    camera_rig.client.clear()

    say_camera(camera_rig, "OFF")

    assert saved(state_file) == {"camera": "OFF"}
    assert camera_rig.camera.switch_calls[-1] is False
    assert camera_states(camera_rig.client) == [Published(CAMERA_STATE, "OFF", 1, True)]


def test_switching_the_camera_back_on_is_saved_applied_and_published(camera_rig: CameraRig, state_file: str) -> None:
    say_camera(camera_rig, "OFF")
    camera_rig.client.clear()

    say_camera(camera_rig, "ON")

    assert saved(state_file) == {"camera": "ON"}
    assert camera_rig.camera.switch_calls[-1] is True
    assert camera_states(camera_rig.client) == [Published(CAMERA_STATE, "ON", 1, True)]


def test_a_request_that_changes_nothing_is_not_saved_or_applied_again_but_is_answered(
    camera_rig: CameraRig, state_file: str
) -> None:
    calls = list(camera_rig.camera.switch_calls)
    camera_rig.client.clear()

    say_camera(camera_rig, "ON")

    assert camera_rig.camera.switch_calls == calls
    assert not os.path.exists(state_file)
    assert camera_states(camera_rig.client) == [Published(CAMERA_STATE, "ON", 1, True)]


def test_the_switch_is_logged_when_it_changes(camera_rig: CameraRig, caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        say_camera(camera_rig, "OFF")

    assert "Camera switched off from MQTT" in caplog.text


def test_a_retained_camera_request_is_ignored_and_logged(
    camera_rig: CameraRig, state_file: str, caplog: pytest.LogCaptureFixture
) -> None:
    calls = list(camera_rig.camera.switch_calls)
    camera_rig.client.clear()

    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        say_camera(camera_rig, "OFF", retain=True)

    assert camera_rig.camera.switch_calls == calls
    assert not os.path.exists(state_file)
    assert camera_states(camera_rig.client) == []
    assert [r.levelno for r in caplog.records if "retained pi/camera/set" in r.getMessage()] == [logging.INFO]


def test_an_empty_camera_request_is_ignored_silently(camera_rig: CameraRig, caplog: pytest.LogCaptureFixture) -> None:
    camera_rig.client.clear()

    with caplog.at_level(logging.INFO, logger="wallcal_agent.agent"):
        say_camera(camera_rig, "")
        say_camera(camera_rig, "", retain=True)

    assert camera_states(camera_rig.client) == []
    assert "camera" not in caplog.text.lower()


@pytest.mark.parametrize("payload", ["on", "off", "true", "1", " ON", "ON ", "{}"])
def test_an_invalid_camera_request_is_a_warning_each_time_and_changes_nothing(
    camera_rig: CameraRig, state_file: str, caplog: pytest.LogCaptureFixture, payload: str
) -> None:
    calls = list(camera_rig.camera.switch_calls)
    camera_rig.client.clear()

    with caplog.at_level(logging.WARNING, logger="wallcal_agent.agent"):
        say_camera(camera_rig, payload)
        say_camera(camera_rig, payload)

    assert len([r for r in caplog.records if r.levelno == logging.WARNING]) == 2
    assert 'expected "ON" or "OFF"' in caplog.text
    assert camera_rig.camera.switch_calls == calls
    assert not os.path.exists(state_file)
    assert camera_states(camera_rig.client) == []


def test_a_long_invalid_camera_request_is_cut_in_the_log(
    camera_rig: CameraRig, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.WARNING, logger="wallcal_agent.agent"):
        say_camera(camera_rig, "x" * 500)

    assert "x" * 500 not in caplog.text


def test_the_choice_is_saved_and_a_new_agent_starts_with_it(
    config: Config, system: FakeSystemInfo, screen: FakeScreen, state_file: str
) -> None:
    first = CameraRig(config, system, screen, state_path=state_file)
    say_camera(first, "OFF")
    first.agent.stop()

    second = CameraRig(config, system, screen, state_path=state_file)

    # The input is given the saved choice before it starts, and the state says so from the first connect.
    assert second.camera.switch_calls == [False]
    assert second.camera.switch_before_start == [True]
    assert camera_states(second.client) == [Published(CAMERA_STATE, "OFF", 1, True)]


def test_with_nothing_saved_the_camera_starts_on_and_the_input_is_told_before_it_starts(
    config: Config, system: FakeSystemInfo, screen: FakeScreen, state_file: str
) -> None:
    rig = CameraRig(config, system, screen, state_path=state_file)

    assert rig.camera.switch_calls == [True]
    assert rig.camera.switch_before_start == [True]


def test_a_bad_saved_file_starts_the_camera_on_with_a_warning(
    config: Config, system: FakeSystemInfo, screen: FakeScreen, state_file: str, caplog: pytest.LogCaptureFixture
) -> None:
    with open(state_file, "w", encoding="utf-8") as handle:
        handle.write("{not json")

    with caplog.at_level(logging.WARNING):
        rig = CameraRig(config, system, screen, state_path=state_file)

    assert rig.camera.switch_calls == [True]
    assert len([r for r in caplog.records if r.levelno == logging.WARNING]) == 1


def test_a_failed_save_is_a_warning_but_the_switch_still_applies(
    config: Config, system: FakeSystemInfo, screen: FakeScreen, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    rig = CameraRig(config, system, screen, state_path=str(tmp_path / "missing" / "state.json"))
    rig.client.clear()

    with caplog.at_level(logging.WARNING, logger="wallcal_agent.agent"):
        say_camera(rig, "OFF")

    assert "Could not save the camera switch" in caplog.text
    assert rig.camera.switch_calls[-1] is False
    assert camera_states(rig.client) == [Published(CAMERA_STATE, "OFF", 1, True)]


def test_a_camera_input_that_fails_to_take_the_switch_does_not_stop_the_state(
    camera_rig: CameraRig, caplog: pytest.LogCaptureFixture
) -> None:
    def explode(on: bool) -> None:
        raise RuntimeError("boom")

    camera_rig.camera.set_switch = explode  # type: ignore[method-assign]
    camera_rig.client.clear()

    with caplog.at_level(logging.ERROR, logger="wallcal_agent.agent"):
        say_camera(camera_rig, "OFF")

    assert "failed to take the switch" in caplog.text
    assert camera_states(camera_rig.client) == [Published(CAMERA_STATE, "OFF", 1, True)]


def test_the_camera_state_is_not_published_while_the_broker_is_away(camera_rig: CameraRig, state_file: str) -> None:
    camera_rig.client.connection_drops()
    camera_rig.client.clear()

    say_camera(camera_rig, "OFF")

    assert saved(state_file) == {"camera": "OFF"}
    assert camera_states(camera_rig.client) == []

    camera_rig.client.broker_accepts()
    assert camera_states(camera_rig.client) == [Published(CAMERA_STATE, "OFF", 1, True)]


def test_only_the_camera_input_is_given_the_switch(camera_rig: CameraRig) -> None:
    assert camera_rig.agent._switch_listeners == [camera_rig.camera]


def test_without_a_camera_there_is_no_switch(rig: AgentRig, presence_rig: AgentRig, radar_rig: RadarRig) -> None:
    for built in (rig, presence_rig):
        built.client.broker_accepts()
    radar_rig.client.broker_accepts()

    for client in (rig.client, presence_rig.client, radar_rig.client):
        assert (CAMERA_SET, 1) not in client.subscriptions
        assert [p for p in client.publishes if "camera" in p.topic and p.topic.startswith("wallcal/")] == []
        assert by_topic(client)[CAMERA_DISCOVERY].payload == ""


def test_a_camera_request_is_ignored_without_a_camera(
    presence_rig: AgentRig, state_file: str, caplog: pytest.LogCaptureFixture
) -> None:
    presence_rig.client.broker_accepts()
    presence_rig.client.clear()

    with caplog.at_level(logging.INFO):
        presence_rig.client.message_arrives(CAMERA_SET, "OFF")

    assert presence_rig.client.publishes == []
    assert not os.path.exists(state_file)


def test_the_cameras_detail_says_when_it_is_off(camera_rig: CameraRig) -> None:
    camera_rig.camera._on_evidence(  # type: ignore[misc]
        Evidence(present=None, confidence=0.0, healthy=True, at=camera_rig.clock.now, blind=True, off=True)
    )
    camera_rig.wait(1.0)

    detail = details(camera_rig.client)[-1]

    assert detail["inputs"]["camera"]["off"] is True
    assert detail["inputs"]["camera"]["present"] is None
    assert detail["inputs"]["door"].get("off") is None


# Recording what presence did (`--record-presence`). The agent is given a recorder that writes to a string, and the test
# plays a scenario with the fake sensor and the fake clock as for any other presence test.


class RecordingRig:
    def __init__(
        self,
        config: Config,
        system: FakeSystemInfo,
        screen: FakeScreen,
        stream: io.TextIOBase | None = None,
        sensors: SensorsConfig | None = None,
    ) -> None:
        self.stream = stream or io.StringIO()
        self.recorder = PresenceRecorder(self.stream, source="test 1.0", wall_clock=lambda: 1_700_000_000.0)
        self.client = FakeMqttClient()
        self.clock = FakeClock()
        self.presence = FakePresence()
        config = replace(config, sensors=sensors or SensorsConfig(presence=True))
        self.agent = Agent(
            config,
            Hardware(system=system, screen=screen, presence=self.presence if config.sensors.presence else None),
            client_factory=self._factory,
            clock=self.clock,
            screen_worker=False,
            button_worker=False,
            presence_worker=False,
            light_worker=False,
            fallback_worker=False,
            presence_recorder=self.recorder,
        )

    def _factory(self, client_id: str) -> FakeMqttClient:
        self.client.client_id = client_id
        return self.client

    def wait(self, seconds: float) -> None:
        self.clock.advance(seconds)
        self.agent.run_presence_work()

    def lines(self) -> list[dict[str, Any]]:
        assert isinstance(self.stream, io.StringIO)
        return [json.loads(line) for line in self.stream.getvalue().splitlines()]


@pytest.fixture
def recording_rig(config: Config, system: FakeSystemInfo, screen: FakeScreen) -> RecordingRig:
    return RecordingRig(config, system, screen)


def test_a_recording_starts_with_the_inputs_and_settings_before_any_reading(recording_rig: RecordingRig) -> None:
    recording_rig.presence.set(True)  # said before the agent starts: the sensor would report the level it finds
    recording_rig.agent.start()

    first = recording_rig.lines()[0]
    assert first["type"] == "start"
    assert first["at"] == recording_rig.clock.now
    assert first["source"] == "test 1.0"
    assert [item["id"] for item in first["inputs"]] == ["presence"]
    assert first["fusion"]["mode"] == "any"
    assert [line["type"] for line in recording_rig.lines()].count("start") == 1


def test_readings_changes_and_the_stop_are_recorded_in_order(recording_rig: RecordingRig) -> None:
    recording_rig.agent.start()
    recording_rig.presence.set(True)
    recording_rig.wait(1.0)
    recording_rig.presence.set(False)
    recording_rig.wait(1.0)
    recording_rig.agent.stop()

    lines = recording_rig.lines()
    assert [line["type"] for line in lines][:1] == ["start"]
    assert [line["type"] for line in lines][-1:] == ["stop"]
    assert [(line["present"], line["at"]) for line in lines if line["type"] == "state"] == [
        (True, 1001.0),
        (False, 1002.0),
    ]
    assert {line["input"] for line in lines if line["type"] == "evidence"} == {"presence"}
    times = [line["at"] for line in lines]
    assert times == sorted(times)
    assert lines[-1]["at"] == recording_rig.clock.now


def test_a_recording_of_an_agent_reads_back_and_matches_what_the_agent_published(
    recording_rig: RecordingRig,
) -> None:
    recording_rig.agent.start()
    recording_rig.client.broker_accepts()
    for present, seconds in ((True, 1.0), (False, 1.0), (True, 0.1), (False, 0.1), (True, 2.0)):
        recording_rig.presence.set(present)
        recording_rig.wait(seconds)
    recording_rig.agent.stop()

    recording = read_recording(recording_rig.stream.getvalue().splitlines())

    assert recording.skipped == 0
    (segment,) = recording.segments
    assert segment.stopped is True
    assert segment.source == "test 1.0"
    assert segment.wall == 1_700_000_000.0
    assert segment.settings == recording_rig.agent._config.presence.fusion.fusion_settings()
    assert list(segment.inputs) == [
        item.fusion_input() for item in recording_rig.agent._config.presence.effective_inputs()
    ]
    # The flicker of 0.1 s is shorter than the hold, so it is neither published nor recorded as a change.
    published = ["ON" if state.present else "OFF" for state in segment.states]
    assert published == [p.payload for p in presence_publishes(recording_rig.client)]
    assert published == ["ON", "OFF", "ON"]
    assert all(isinstance(event, RecordedEvidence) for event in segment.events)


def test_forgetting_an_mqtt_input_is_recorded(config: Config, system: FakeSystemInfo, screen: FakeScreen) -> None:
    rig = MqttRig(config, system, screen)
    stream = io.StringIO()
    rig.agent = Agent(
        rig.config,
        Hardware(system=system, screen=screen),
        client_factory=rig._factory,
        clock=rig.clock,
        screen_worker=False,
        button_worker=False,
        presence_worker=False,
        light_worker=False,
        fallback_worker=False,
        presence_recorder=PresenceRecorder(stream, source="test 1.0"),
    )
    rig.start()
    rig.say("ON")
    rig.wait(0.5)
    rig.client.connection_drops()
    rig.agent.stop()

    (segment,) = read_recording(stream.getvalue().splitlines()).segments
    assert [type(event) for event in segment.events] == [RecordedEvidence, RecordedForget]
    assert segment.events[1] == RecordedForget("hall_pir", rig.clock.now)


def test_nothing_to_record_is_a_warning_and_no_file_content(
    config: Config, system: FakeSystemInfo, screen: FakeScreen, caplog: pytest.LogCaptureFixture
) -> None:
    rig = RecordingRig(config, system, screen, sensors=SensorsConfig(presence=False))

    with caplog.at_level(logging.WARNING, logger="wallcal_agent.agent"):
        rig.agent.start()
        rig.agent.stop()

    assert "Not recording presence: there is no presence input to record" in caplog.text
    assert rig.lines() == []


def test_a_recorder_that_cannot_write_never_breaks_the_agent(
    config: Config, system: FakeSystemInfo, screen: FakeScreen, caplog: pytest.LogCaptureFixture
) -> None:
    class FullDisk(io.StringIO):
        def write(self, text: str) -> int:
            raise OSError(28, "No space left on device")

    rig = RecordingRig(config, system, screen, stream=FullDisk())

    with caplog.at_level(logging.WARNING):
        rig.agent.start()
        rig.client.broker_accepts()
        rig.presence.set(True)
        rig.wait(1.0)
        rig.agent.stop()

    assert [p.payload for p in presence_publishes(rig.client)] == ["ON"]
    assert rig.recorder.failed is True
    assert caplog.text.count("Presence recording stopped") == 1


def test_an_agent_without_a_recorder_records_nothing_and_needs_none(presence_rig: AgentRig) -> None:
    presence_rig.presence.set(True)  # type: ignore[union-attr]
    presence_after(presence_rig, 1.0)
    presence_rig.agent.stop()

    assert presence_rig.agent._presence_recorder is None


def test_run_calls_on_tick_at_once_and_then_every_tick(rig: AgentRig) -> None:
    ticks: list[float] = []

    def pass_time() -> None:
        # The wait just asked for is over.
        rig.clock.advance(stop.waits[-1])

    stop = ScriptedStop(ticks=5, on_wait=pass_time)
    rig.agent.run(stop, on_tick=lambda: ticks.append(rig.clock.now), tick_seconds=10.0)

    # The interval is 60 s, so the waits are the 10 s ticks.
    assert stop.waits[:3] == [10.0, 10.0, 10.0]
    assert ticks == [1000.0, 1010.0, 1020.0, 1030.0, 1040.0, 1050.0]


def test_run_keeps_the_diagnostics_rhythm_with_ticks(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    rig.client.clear()

    def pass_time() -> None:
        rig.clock.advance(stop.waits[-1])

    stop = ScriptedStop(ticks=12, on_wait=pass_time)
    rig.agent.run(stop, on_tick=lambda: None, tick_seconds=10.0)

    # 12 passes of 10 s is 120 s: the diagnostics are due at 60 s and 120 s, whatever the ticks do between.
    assert [p.topic for p in rig.client.publishes] == [CPU, UPTIME] * 2


def test_run_with_a_tick_longer_than_the_interval_still_publishes_on_time(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    rig.client.clear()

    def pass_time() -> None:
        rig.clock.advance(stop.waits[-1])

    stop = ScriptedStop(ticks=1, on_wait=pass_time)
    rig.agent.run(stop, on_tick=lambda: None, tick_seconds=600.0)

    assert stop.waits[0] == 60.0
    assert [p.topic for p in rig.client.publishes] == [CPU, UPTIME]


def test_run_without_a_tick_waits_for_the_interval_only(rig: AgentRig) -> None:
    stop = ScriptedStop(ticks=1)

    rig.agent.run(stop, on_tick=None)

    assert 0 < stop.waits[0] <= 60


def test_connected_follows_the_broker(rig: AgentRig) -> None:
    assert rig.agent.connected is False

    rig.client.broker_accepts()

    assert rig.agent.connected is True


# The kiosk switch: pi/kiosk/set is handed to the kiosk's control on the host, as a file.


def test_every_connect_subscribes_to_kiosk_requests_at_qos_1(rig: AgentRig) -> None:
    rig.client.broker_accepts()
    assert (KIOSK_SET, 1) in rig.client.subscriptions

    rig.client.subscriptions.clear()
    rig.client.connection_drops()
    rig.client.broker_accepts()
    assert (KIOSK_SET, 1) in rig.client.subscriptions


@pytest.mark.parametrize("mode", ["console", "kiosk"])
def test_a_kiosk_request_is_written_for_the_kiosk_control(rig: AgentRig, kiosk_request: Path, mode: str) -> None:
    kiosk_request.parent.mkdir()
    rig.client.broker_accepts()

    rig.client.message_arrives(KIOSK_SET, mode)

    assert kiosk_request.read_text() == mode + "\n"
    # Nothing is left behind beside it, and nothing is published: the control's switch is the answer.
    assert [path.name for path in kiosk_request.parent.iterdir()] == ["request"]


def test_the_newest_kiosk_request_replaces_one_not_yet_read(rig: AgentRig, kiosk_request: Path) -> None:
    kiosk_request.parent.mkdir()
    rig.client.broker_accepts()

    rig.client.message_arrives(KIOSK_SET, "console")
    rig.client.message_arrives(KIOSK_SET, "kiosk")

    assert kiosk_request.read_text() == "kiosk\n"


@pytest.mark.parametrize("payload", ["CONSOLE", "wall", "on", " kiosk", "console\n"])
def test_a_bad_kiosk_request_is_logged_and_ignored(
    rig: AgentRig, kiosk_request: Path, payload: str, caplog: pytest.LogCaptureFixture
) -> None:
    kiosk_request.parent.mkdir()
    rig.client.broker_accepts()

    with caplog.at_level(logging.WARNING):
        rig.client.message_arrives(KIOSK_SET, payload)

    assert not kiosk_request.exists()
    assert 'expected "console" or "kiosk"' in caplog.text


def test_an_empty_kiosk_request_does_nothing(
    rig: AgentRig, kiosk_request: Path, caplog: pytest.LogCaptureFixture
) -> None:
    kiosk_request.parent.mkdir()
    rig.client.broker_accepts()

    with caplog.at_level(logging.WARNING):
        rig.client.message_arrives(KIOSK_SET, "")

    assert not kiosk_request.exists()
    assert caplog.text == ""


def test_a_retained_kiosk_request_is_ignored(rig: AgentRig, kiosk_request: Path) -> None:
    kiosk_request.parent.mkdir()
    rig.client.broker_accepts()

    rig.client.message_arrives(KIOSK_SET, "console", retain=True)

    assert not kiosk_request.exists()


def test_a_kiosk_request_without_the_kiosk_control_is_a_warning(
    rig: AgentRig, kiosk_request: Path, caplog: pytest.LogCaptureFixture
) -> None:
    # No folder: the kiosk's control isn't installed on this Pi.
    rig.client.broker_accepts()

    with caplog.at_level(logging.WARNING):
        rig.client.message_arrives(KIOSK_SET, "console")

    assert not kiosk_request.parent.exists()
    assert "Could not ask the kiosk's control for the console" in caplog.text
    assert "kiosk/setup.sh installs it" in caplog.text


# The screen timetable (schedules P.8)

# The wall clock at the fake monotonic clock's start (1000.0): the timetable's UTC instants are put on the monotonic
# clock by the difference to it, so the tests give the agent a wall clock that moves with the fake clock.
WALL_START = datetime(2026, 10, 28, 12, 0, tzinfo=UTC)


def follow_the_fake_clock(rig: AgentRig) -> None:
    start = rig.clock.now
    rig.agent._wall_clock = lambda: WALL_START + timedelta(seconds=rig.clock.now - start)


def timetable_payload(*windows: tuple[int, int, bool]) -> str:
    """A pi/screen/schedule payload whose windows are (start, end) seconds after WALL_START, and wake_on_presence."""

    def instant(seconds: int) -> str:
        return (WALL_START + timedelta(seconds=seconds)).strftime("%Y-%m-%dT%H:%M:%S.000Z")

    return json.dumps(
        {
            "windows": [{"start": instant(s), "end": instant(e), "wake_on_presence": w} for s, e, w in windows],
            "generated_at": instant(0),
        },
        separators=(",", ":"),
    )


def started_with_a_timetable_clock(make_agent: Callable[[Config], AgentRig], config: Config) -> AgentRig:
    rig = make_agent(config)
    follow_the_fake_clock(rig)
    rig.agent.start()
    return rig


def saved_timetable(path: str) -> str | None:
    return load_screen_schedule(path)


def test_the_timetable_is_subscribed_to_on_every_connect_when_the_fallback_is_in_use(fallback_rig: AgentRig) -> None:
    fallback_rig.client.broker_accepts()
    assert (SCREEN_SCHEDULE, 1) in fallback_rig.client.subscriptions

    fallback_rig.client.subscriptions.clear()
    fallback_rig.client.connection_drops()
    fallback_rig.client.broker_accepts()
    assert (SCREEN_SCHEDULE, 1) in fallback_rig.client.subscriptions


def test_the_timetable_is_subscribed_to_without_a_presence_sensor(rig: AgentRig) -> None:
    rig.client.broker_accepts()

    assert (SCREEN_SCHEDULE, 1) in rig.client.subscriptions


def test_the_timetable_is_not_subscribed_to_when_the_fallback_is_off(
    config: Config, make_agent: Callable[[Config], AgentRig]
) -> None:
    off = make_agent(replace(config, fallback=FallbackConfig(enabled=False)))
    off.agent.start()
    off.client.broker_accepts()

    assert SCREEN_SCHEDULE not in [topic for topic, _ in off.client.subscriptions]


def test_a_timetable_is_ignored_and_not_saved_when_the_fallback_is_off(
    config: Config, make_agent: Callable[[Config], AgentRig], state_file: str
) -> None:
    off = make_agent(replace(config, fallback=FallbackConfig(enabled=False)))
    off.agent.start()
    off.client.broker_accepts()

    off.client.message_arrives(SCREEN_SCHEDULE, timetable_payload((600, 1200, False)), retain=True)

    assert saved_timetable(state_file) is None
    assert off.agent._fallback is None


def test_a_retained_timetable_is_saved_and_followed_after_the_take_over_without_a_presence_sensor(
    config: Config, make_agent: Callable[[Config], AgentRig], state_file: str
) -> None:
    rig = started_with_a_timetable_clock(make_agent, config)
    assert rig.presence is None
    rig.client.broker_accepts()
    payload = timetable_payload((600, 1200, False))

    rig.client.message_arrives(SCREEN_SCHEDULE, payload, retain=True)

    assert saved_timetable(state_file) == payload
    # The app has been away for 5 minutes at the 300 s mark and takes over; the window begins at 600 s and ends at 1200.
    fallback_after(rig, 300)
    assert in_charge(rig) is True
    assert panel_requests(rig) == []
    fallback_after(rig, 299)
    assert panel_requests(rig) == []
    fallback_after(rig, 1)
    assert panel_requests(rig) == [False]
    fallback_after(rig, 599)
    assert panel_requests(rig) == []
    fallback_after(rig, 1)
    assert panel_requests(rig) == [True]
    # Nothing else happens, whatever is left of the day.
    fallback_after(rig, 24 * 3600)
    assert panel_requests(rig) == []


def test_the_window_edges_are_logged(
    config: Config, make_agent: Callable[[Config], AgentRig], caplog: pytest.LogCaptureFixture
) -> None:
    rig = started_with_a_timetable_clock(make_agent, config)
    rig.client.broker_accepts()

    with caplog.at_level(logging.INFO, logger=FALLBACK_LOGGER):
        rig.client.message_arrives(SCREEN_SCHEDULE, timetable_payload((600, 1200, False)), retain=True)
        fallback_after(rig, 300)
        fallback_after(rig, 300)
        fallback_after(rig, 600)

    assert "Screen timetable: 1 screen-off window" in caplog.text
    assert "Offline fallback: a screen-off time has begun, turning the panel off" in caplog.text
    assert "Offline fallback: a screen-off time is over, turning the panel on" in caplog.text


def test_a_timetable_that_arrives_while_the_app_is_up_is_followed_once_it_goes_away(
    config: Config, make_agent: Callable[[Config], AgentRig]
) -> None:
    rig = started_with_a_timetable_clock(make_agent, config)
    rig.client.broker_accepts()
    app_says(rig, "online")
    rig.client.message_arrives(SCREEN_SCHEDULE, timetable_payload((600, 1500, False)), retain=True)

    fallback_after(rig, 1000)
    assert panel_requests(rig) == []
    app_says(rig, "offline")
    fallback_after(rig, 299)
    assert in_charge(rig) is False
    fallback_after(rig, 1)
    assert in_charge(rig) is True
    # The window began while the app was up (it was the app's to switch), so the take-over leaves the screen alone.
    assert panel_requests(rig) == []
    fallback_after(rig, 200)
    assert panel_requests(rig) == [True]


def test_a_timetable_taking_over_inside_a_window_that_began_while_the_app_was_away_turns_the_panel_off(
    config: Config, make_agent: Callable[[Config], AgentRig]
) -> None:
    rig = started_with_a_timetable_clock(make_agent, config)
    rig.client.broker_accepts()
    rig.client.message_arrives(SCREEN_SCHEDULE, timetable_payload((100, 3000, False)), retain=True)

    fallback_after(rig, 300)

    assert in_charge(rig) is True
    assert panel_requests(rig) == [False]


def test_the_app_coming_back_hands_the_screen_back_and_the_window_is_not_acted_on(
    config: Config, make_agent: Callable[[Config], AgentRig]
) -> None:
    rig = started_with_a_timetable_clock(make_agent, config)
    rig.client.broker_accepts()
    rig.client.message_arrives(SCREEN_SCHEDULE, timetable_payload((600, 1200, False)), retain=True)
    fallback_after(rig, 300)
    assert in_charge(rig) is True

    app_says(rig, "online")
    rig.agent.run_fallback_work()
    assert in_charge(rig) is False
    panel_requests(rig)
    fallback_after(rig, 300)
    fallback_after(rig, 600)

    assert panel_requests(rig) == []


def test_a_bad_timetable_is_ignored_with_a_warning_and_the_one_before_is_kept(
    config: Config, make_agent: Callable[[Config], AgentRig], state_file: str, caplog: pytest.LogCaptureFixture
) -> None:
    rig = started_with_a_timetable_clock(make_agent, config)
    rig.client.broker_accepts()
    good = timetable_payload((600, 1200, False))
    rig.client.message_arrives(SCREEN_SCHEDULE, good, retain=True)

    with caplog.at_level(logging.WARNING, logger=FALLBACK_LOGGER):
        rig.client.message_arrives(SCREEN_SCHEDULE, "tonight", retain=True)
        rig.client.message_arrives(SCREEN_SCHEDULE, '{"windows": []}', retain=True)

    assert caplog.text.count("not a screen timetable the contract allows") == 2
    assert saved_timetable(state_file) == good
    fallback_after(rig, 600)
    assert panel_requests(rig) == [False]


def test_a_bad_timetable_with_nothing_before_it_is_saved_nowhere(
    config: Config, make_agent: Callable[[Config], AgentRig], state_file: str, caplog: pytest.LogCaptureFixture
) -> None:
    rig = started_with_a_timetable_clock(make_agent, config)
    rig.client.broker_accepts()

    with caplog.at_level(logging.WARNING, logger=FALLBACK_LOGGER):
        rig.client.message_arrives(SCREEN_SCHEDULE, "[]", retain=True)

    assert "Ignoring wallcal/hallway/pi/screen/schedule" in caplog.text
    assert saved_timetable(state_file) is None
    fallback_after(rig, 24 * 3600)
    assert panel_requests(rig) == []


def test_a_long_bad_timetable_is_cut_in_the_warning(
    config: Config, make_agent: Callable[[Config], AgentRig], caplog: pytest.LogCaptureFixture
) -> None:
    rig = started_with_a_timetable_clock(make_agent, config)
    rig.client.broker_accepts()

    with caplog.at_level(logging.WARNING, logger=FALLBACK_LOGGER):
        rig.client.message_arrives(SCREEN_SCHEDULE, "x" * 5000, retain=True)

    assert "x" * 5000 not in caplog.text
    assert "..." in caplog.text


def test_an_empty_payload_clears_the_timetable(config: Config, make_agent: Callable[[Config], AgentRig]) -> None:
    rig = started_with_a_timetable_clock(make_agent, config)
    rig.client.broker_accepts()
    rig.client.message_arrives(SCREEN_SCHEDULE, timetable_payload((600, 1200, False)), retain=True)

    rig.client.message_arrives(SCREEN_SCHEDULE, "", retain=True)

    fallback_after(rig, 300)
    fallback_after(rig, 300)
    fallback_after(rig, 600)
    assert panel_requests(rig) == []


def test_an_empty_payload_is_not_a_warning(
    config: Config, make_agent: Callable[[Config], AgentRig], caplog: pytest.LogCaptureFixture
) -> None:
    rig = started_with_a_timetable_clock(make_agent, config)
    rig.client.broker_accepts()

    with caplog.at_level(logging.WARNING, logger=FALLBACK_LOGGER):
        rig.client.message_arrives(SCREEN_SCHEDULE, "", retain=True)

    assert caplog.records == []


def test_a_timetable_cleared_by_an_empty_payload_is_not_loaded_as_an_invalid_one_after_a_restart(
    config: Config,
    make_agent: Callable[[Config], AgentRig],
    state_file: str,
    caplog: pytest.LogCaptureFixture,
) -> None:
    rig = started_with_a_timetable_clock(make_agent, config)
    rig.client.broker_accepts()
    rig.client.message_arrives(SCREEN_SCHEDULE, timetable_payload((600, 1200, False)), retain=True)
    rig.client.message_arrives(SCREEN_SCHEDULE, "", retain=True)
    rig.agent.stop()

    with caplog.at_level(logging.WARNING, logger=FALLBACK_LOGGER):
        again = started_with_a_timetable_clock(make_agent, config)

    assert "is not valid" not in caplog.text
    again.agent.stop()


def test_a_new_timetable_replaces_the_old_one_and_is_saved(
    config: Config, make_agent: Callable[[Config], AgentRig], state_file: str
) -> None:
    rig = started_with_a_timetable_clock(make_agent, config)
    rig.client.broker_accepts()
    rig.client.message_arrives(SCREEN_SCHEDULE, timetable_payload((600, 1200, False)), retain=True)
    newer = timetable_payload((900, 1200, False))

    rig.client.message_arrives(SCREEN_SCHEDULE, newer, retain=True)

    assert saved_timetable(state_file) == newer
    fallback_after(rig, 600)
    assert in_charge(rig) is True
    assert panel_requests(rig) == []
    fallback_after(rig, 300)
    assert panel_requests(rig) == [False]


def test_a_saved_timetable_is_loaded_at_start_and_followed_with_no_broker_at_all(
    config: Config, make_agent: Callable[[Config], AgentRig], state_file: str
) -> None:
    save_screen_schedule(state_file, timetable_payload((600, 1200, False)))
    rig = started_with_a_timetable_clock(make_agent, config)

    # The broker never accepts: the app is down from the start, and the fallback takes over and follows the saved times.
    assert rig.client.subscriptions == []
    fallback_after(rig, 300)
    assert in_charge(rig) is True
    assert panel_requests(rig) == []
    fallback_after(rig, 300)
    assert panel_requests(rig) == [False]
    fallback_after(rig, 600)
    assert panel_requests(rig) == [True]


def test_a_saved_timetable_is_followed_and_the_broker_replaying_it_changes_nothing(
    config: Config, make_agent: Callable[[Config], AgentRig], state_file: str
) -> None:
    payload = timetable_payload((600, 1200, False))
    save_screen_schedule(state_file, payload)
    rig = started_with_a_timetable_clock(make_agent, config)
    fallback_after(rig, 600)
    assert panel_requests(rig) == [False]

    rig.client.broker_accepts()
    rig.client.message_arrives(SCREEN_SCHEDULE, payload, retain=True)

    assert panel_requests(rig) == []
    fallback_after(rig, 600)
    assert panel_requests(rig) == [True]


def test_a_saved_timetable_that_is_not_valid_is_a_warning_and_no_timetable(
    config: Config,
    make_agent: Callable[[Config], AgentRig],
    state_file: str,
    caplog: pytest.LogCaptureFixture,
) -> None:
    save_screen_schedule(state_file, "not a timetable")

    with caplog.at_level(logging.WARNING, logger=FALLBACK_LOGGER):
        rig = started_with_a_timetable_clock(make_agent, config)

    assert "saved screen timetable" in caplog.text
    assert "is not valid" in caplog.text
    fallback_after(rig, 24 * 3600)
    assert panel_requests(rig) == []


def test_a_saved_timetable_with_windows_long_past_is_loaded_and_does_nothing(
    config: Config, make_agent: Callable[[Config], AgentRig], state_file: str
) -> None:
    save_screen_schedule(state_file, timetable_payload((-7200, -3600, False)))
    rig = started_with_a_timetable_clock(make_agent, config)

    fallback_after(rig, 300)
    fallback_after(rig, 24 * 3600)

    assert in_charge(rig) is True
    assert panel_requests(rig) == []


def test_the_same_payload_again_is_not_saved_again(
    config: Config, make_agent: Callable[[Config], AgentRig], monkeypatch: pytest.MonkeyPatch
) -> None:
    saves: list[str] = []
    real = agent_module.save_screen_schedule

    def counting(path: str, payload: str) -> None:
        saves.append(payload)
        real(path, payload)

    monkeypatch.setattr(agent_module, "save_screen_schedule", counting)
    rig = started_with_a_timetable_clock(make_agent, config)
    rig.client.broker_accepts()
    first = timetable_payload((600, 1200, False))

    rig.client.message_arrives(SCREEN_SCHEDULE, first, retain=True)
    rig.client.message_arrives(SCREEN_SCHEDULE, first, retain=True)
    rig.client.connection_drops()
    rig.client.broker_accepts()
    rig.client.message_arrives(SCREEN_SCHEDULE, first, retain=True)

    assert saves == [first]

    second = timetable_payload((900, 1200, False))
    rig.client.message_arrives(SCREEN_SCHEDULE, second, retain=True)
    assert saves == [first, second]


def test_the_payload_that_was_loaded_at_start_is_not_saved_again_when_it_arrives(
    config: Config, make_agent: Callable[[Config], AgentRig], state_file: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    payload = timetable_payload((600, 1200, False))
    save_screen_schedule(state_file, payload)
    saves: list[str] = []
    monkeypatch.setattr(agent_module, "save_screen_schedule", lambda path, text: saves.append(text))
    rig = started_with_a_timetable_clock(make_agent, config)
    rig.client.broker_accepts()

    rig.client.message_arrives(SCREEN_SCHEDULE, payload, retain=True)

    assert saves == []


def test_the_timetable_is_saved_beside_the_camera_switch(
    config: Config, make_agent: Callable[[Config], AgentRig], state_file: str
) -> None:
    Path(state_file).write_text(json.dumps({"camera": "OFF"}))
    rig = started_with_a_timetable_clock(make_agent, config)
    rig.client.broker_accepts()
    payload = timetable_payload((600, 1200, False))

    rig.client.message_arrives(SCREEN_SCHEDULE, payload, retain=True)

    assert json.loads(Path(state_file).read_text()) == {"camera": "OFF", "screen_schedule": payload}


def test_a_timetable_that_cannot_be_saved_is_a_warning_and_still_followed(
    config: Config, make_agent: Callable[[Config], AgentRig], tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    rig = make_agent(config)
    rig.agent._state_path = str(tmp_path / "missing" / "state.json")
    follow_the_fake_clock(rig)
    rig.agent.start()
    rig.client.broker_accepts()

    with caplog.at_level(logging.WARNING, logger=FALLBACK_LOGGER):
        rig.client.message_arrives(SCREEN_SCHEDULE, timetable_payload((600, 1200, False)), retain=True)

    assert "Could not save the screen timetable" in caplog.text
    fallback_after(rig, 300)
    fallback_after(rig, 300)
    assert panel_requests(rig) == [False]


def test_with_a_presence_sensor_a_window_beats_the_room_and_a_wake_window_does_not(
    fallback_rig: AgentRig,
) -> None:
    rig = fallback_rig
    follow_the_fake_clock(rig)
    rig.client.broker_accepts()
    rig.client.message_arrives(SCREEN_SCHEDULE, timetable_payload((600, 1200, False), (1800, 2400, True)), retain=True)
    fallback_after(rig, 300)
    presence_becomes(rig, False)

    fallback_after(rig, 300)
    assert panel_requests(rig) == [False]
    # Someone comes during the first window: it stays off.
    presence_becomes(rig, True)
    rig.agent.run_fallback_work()
    assert panel_requests(rig) == []
    fallback_after(rig, 600)
    assert panel_requests(rig) == [True]
    # The second window lets presence wake the screen: it goes off as the window begins, and someone coming turns it on.
    fallback_after(rig, 600)
    assert panel_requests(rig) == [False]
    presence_becomes(rig, False)
    presence_becomes(rig, True)
    rig.agent.run_fallback_work()
    assert panel_requests(rig) == [True]


def snapshot_answers(client: FakeMqttClient) -> list[dict[str, Any]]:
    found = [p for p in client.publishes if p.topic == CAMERA_SNAPSHOT]
    assert all(p.retain is False for p in found)
    return [json.loads(p.payload or "") for p in found]


def test_a_snapshot_request_is_answered_with_the_picture(camera_rig: CameraRig) -> None:
    assert (CAMERA_SNAPSHOT_GET, 1) in camera_rig.client.subscriptions

    camera_rig.client.message_arrives(CAMERA_SNAPSHOT_GET, '{"request_id":"abc-1"}')

    assert snapshot_answers(camera_rig.client) == [
        {"request_id": "abc-1", "input": "camera", "ok": True, "jpeg": "/9j/AAAA", "width": 480, "height": 270}
    ]


def test_a_refused_snapshot_says_why(camera_rig: CameraRig) -> None:
    camera_rig.camera.snapshot_answer = Snapshot("", None, None, None, "the camera is switched off")

    camera_rig.client.message_arrives(CAMERA_SNAPSHOT_GET, '{"request_id":"r","input":"camera"}')

    assert snapshot_answers(camera_rig.client) == [
        {"request_id": "r", "input": "camera", "ok": False, "error": "the camera is switched off"}
    ]


def test_a_snapshot_of_an_input_that_is_not_a_camera_is_refused(camera_rig: CameraRig) -> None:
    camera_rig.client.message_arrives(CAMERA_SNAPSHOT_GET, '{"request_id":"r","input":"door"}')

    assert snapshot_answers(camera_rig.client) == [
        {"request_id": "r", "input": "door", "ok": False, "error": "there is no camera input 'door'"}
    ]


@pytest.mark.parametrize("payload", ["", "nope", "[]", '{"request_id":""}', '{"request_id":"a b"}', '{"input":"x"}'])
def test_a_bad_snapshot_request_is_ignored(camera_rig: CameraRig, payload: str) -> None:
    camera_rig.client.message_arrives(CAMERA_SNAPSHOT_GET, payload)

    assert snapshot_answers(camera_rig.client) == []


def test_a_retained_snapshot_request_takes_no_picture(camera_rig: CameraRig) -> None:
    camera_rig.client.message_arrives(CAMERA_SNAPSHOT_GET, '{"request_id":"old"}', retain=True)

    assert snapshot_answers(camera_rig.client) == []


def test_without_a_camera_there_is_no_snapshot_subscription(presence_rig: AgentRig) -> None:
    assert (CAMERA_SNAPSHOT_GET, 1) not in presence_rig.client.subscriptions


CAMERA_IGNORED = "wallcal/hallway/pi/camera/ignored"


def test_the_camera_is_told_until_when_the_app_ignores_it(
    camera_rig: CameraRig, caplog: pytest.LogCaptureFixture
) -> None:
    assert (CAMERA_IGNORED, 1) in camera_rig.client.subscriptions

    # Retained, so this is also what an agent that starts in the night hears.
    night = '{"until":"2026-10-29T06:30:00.000Z","light_used":false}'
    camera_rig.client.message_arrives(CAMERA_IGNORED, night, retain=True)
    with caplog.at_level(logging.WARNING, logger="wallcal_agent.agent"):
        camera_rig.client.message_arrives(CAMERA_IGNORED, '{"until":"tonight"}')
    camera_rig.client.message_arrives(CAMERA_IGNORED, "")

    assert camera_rig.camera.ignored == [
        topics.CameraIgnored(datetime(2026, 10, 29, 6, 30, tzinfo=UTC), light_used=False),
        topics.CameraIgnored(),
    ]
    assert "Ignoring wallcal/hallway/pi/camera/ignored" in caplog.text


def test_no_ignored_subscription_without_a_camera(presence_rig: AgentRig) -> None:
    presence_rig.client.broker_accepts()
    assert (CAMERA_IGNORED, 1) not in presence_rig.client.subscriptions
