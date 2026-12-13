"""Shared test helpers: the MQTT contract, a fake MQTT client and a ready-made config."""

import json
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

import pytest
from paho.mqtt.client import MQTTMessage
from paho.mqtt.packettypes import PacketTypes
from paho.mqtt.reasoncodes import ReasonCode

from wallcal_agent import agent as agent_module
from wallcal_agent.agent import Agent
from wallcal_agent.config import Config, MqttConfig, SensorsConfig
from wallcal_agent.hardware import Hardware
from wallcal_agent.hardware.fake import FakeButton, FakeLight, FakePresence, FakeScreen, FakeSystemInfo

CONTRACT_PATH = Path(__file__).resolve().parents[2] / "contracts" / "mqtt.json"

SUCCESS = ReasonCode(PacketTypes.CONNACK, "Success")
NOT_AUTHORISED = ReasonCode(PacketTypes.CONNACK, "Not authorized")
NORMAL_DISCONNECT = ReasonCode(PacketTypes.DISCONNECT, "Normal disconnection")

PASSWORD = "s3cret-hunter2"


@pytest.fixture(autouse=True)
def state_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> str:
    """Where every Agent saves the camera switch, unless a test gives it a path: a temporary one, so that no test can
    read or write /var/lib/wallcal-agent. Returned so a test can look at the file."""
    path = str(tmp_path / "state.json")
    monkeypatch.setattr(agent_module, "STATE_PATH", path)
    return path


@pytest.fixture(autouse=True)
def kiosk_request(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Where every Agent hands a kiosk request, unless a test gives it a path: a file in a temporary folder, so that no
    test can write /run/wallcal-kiosk-control. The folder isn't made, as on a Pi without the kiosk's control: a test
    that wants the request written makes it. Returned so a test can look at the file."""
    path = tmp_path / "kiosk-control" / "request"
    monkeypatch.setenv("WALLCAL_KIOSK_CONTROL_PATH", str(path))
    return path


@pytest.fixture(autouse=True)
def no_models_dir(monkeypatch: pytest.MonkeyPatch) -> None:
    """The Docker images set WALLCAL_MODELS_DIR, which moves the default person model. Not for any test."""
    monkeypatch.delenv("WALLCAL_MODELS_DIR", raising=False)


@pytest.fixture(scope="session")
def contract() -> dict[str, Any]:
    """contracts/mqtt.json, the wire contract both the app and the agent are tested against."""
    with CONTRACT_PATH.open(encoding="utf-8") as file:
        return json.load(file)


@dataclass(frozen=True)
class Published:
    topic: str
    payload: str | None
    qos: int
    retain: bool


class FakeMessageInfo:
    """What paho's publish returns: something to wait on."""

    def __init__(self) -> None:
        self.waited_with: float | None = None

    def wait_for_publish(self, timeout: float | None = None) -> None:
        self.waited_with = timeout


@dataclass
class FakeMqttClient:
    """Records what the agent asks of paho, and lets a test play the broker by calling the callbacks."""

    client_id: str = ""
    on_connect: Any = None
    on_connect_fail: Any = None
    on_disconnect: Any = None
    on_message: Any = None
    will: Published | None = None
    credentials: tuple[str, str | None] | None = None
    tls: bool = False
    reconnect_delays: tuple[int, int] | None = None
    connect_args: tuple[str, int, int] | None = None
    loop_running: bool = False
    disconnected: bool = False
    publishes: list[Published] = field(default_factory=list)
    infos: list[FakeMessageInfo] = field(default_factory=list)
    subscriptions: list[tuple[str, int]] = field(default_factory=list)
    # Calls in order, for tests about sequence (the will before connecting, offline before disconnecting).
    calls: list[str] = field(default_factory=list)

    def will_set(self, topic: str, payload: str | None = None, qos: int = 0, retain: bool = False) -> None:
        self.calls.append("will_set")
        self.will = Published(topic, payload, qos, retain)

    def username_pw_set(self, username: str, password: str | None = None) -> None:
        self.credentials = (username, password)

    def tls_set(self) -> None:
        self.tls = True

    def reconnect_delay_set(self, min_delay: int = 1, max_delay: int = 120) -> None:
        self.reconnect_delays = (min_delay, max_delay)

    def connect_async(self, host: str, port: int = 1883, keepalive: int = 60) -> None:
        self.calls.append("connect_async")
        self.connect_args = (host, port, keepalive)

    def loop_start(self) -> None:
        self.loop_running = True

    def loop_stop(self) -> None:
        self.calls.append("loop_stop")
        self.loop_running = False

    def publish(self, topic: str, payload: str | None = None, qos: int = 0, retain: bool = False) -> FakeMessageInfo:
        self.calls.append(f"publish {topic}")
        self.publishes.append(Published(topic, payload, qos, retain))
        info = FakeMessageInfo()
        self.infos.append(info)
        return info

    def subscribe(self, topic: str, qos: int = 0) -> None:
        self.subscriptions.append((topic, qos))

    def disconnect(self) -> None:
        self.calls.append("disconnect")
        self.disconnected = True

    # The broker's side: each calls the agent's callback with the arguments paho 2 gives.

    def broker_accepts(self) -> None:
        self.on_connect(self, None, None, SUCCESS, None)

    def broker_refuses(self) -> None:
        self.on_connect(self, None, None, NOT_AUTHORISED, None)

    def broker_unreachable(self) -> None:
        self.on_connect_fail(self, None)

    def connection_drops(self) -> None:
        self.on_disconnect(self, None, None, NORMAL_DISCONNECT, None)

    def message_arrives(self, topic: str, payload: str, retain: bool = False) -> None:
        message = MQTTMessage(topic=topic.encode())
        message.payload = payload.encode()
        message.retain = retain
        self.on_message(self, None, message)

    def clear(self) -> None:
        self.publishes.clear()


@pytest.fixture
def config() -> Config:
    return Config(
        display_id="hallway",
        mqtt=MqttConfig(host="broker.test", client_id="wallcal-pi-hallway", username="wallcal", password=PASSWORD),
        diagnostics_interval_seconds=60,
    )


@pytest.fixture
def system() -> FakeSystemInfo:
    return FakeSystemInfo(cpu_temperature=48.25, uptime=3600.0)


@pytest.fixture
def screen() -> FakeScreen:
    return FakeScreen(power=True)


class FakeClock:
    """A clock the test moves by hand, for the button's, presence's and light's timings (the agent's `clock`
    argument)."""

    def __init__(self, now: float = 1000.0) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> float:
        self.now += seconds
        return self.now


@dataclass
class AgentRig:
    agent: Agent
    client: FakeMqttClient
    system: FakeSystemInfo
    screen: FakeScreen
    clock: FakeClock
    # None unless the config has `sensors.button` on, as with the real hardware.
    button: FakeButton | None
    # None unless the config has `sensors.presence` on.
    presence: FakePresence | None
    # None unless the config has `sensors.light` on. It reads 100 lux until a test sets `lux` or `error`.
    light: FakeLight | None


@pytest.fixture
def make_agent(system: FakeSystemInfo, screen: FakeScreen, state_file: str) -> Callable[[Config], AgentRig]:
    """Builds an Agent wired to a FakeMqttClient and the fake hardware.

    The agent has no worker threads: a test makes the screen work happen by calling `run_screen_work()` (or
    `poll_screen()`), the button's by pressing `rig.button`, moving `rig.clock` and calling `run_button_work()`, and
    presence by calling `rig.presence.set(...)`, moving `rig.clock` and calling `run_presence_work()`, and the light
    sensor by setting `rig.light.lux`, moving `rig.clock` and calling `run_light_work()`, so what runs and when is
    under the test's control.
    """

    def build(config: Config) -> AgentRig:
        client = FakeMqttClient()

        def factory(client_id: str) -> FakeMqttClient:
            client.client_id = client_id
            return client

        clock = FakeClock()
        button = FakeButton() if config.sensors.button else None
        presence = FakePresence() if config.sensors.presence else None
        light = FakeLight(lux=100.0) if config.sensors.light else None
        agent = Agent(
            config,
            Hardware(system=system, screen=screen, button=button, presence=presence, light=light),
            client_factory=factory,
            clock=clock,
            screen_worker=False,
            button_worker=False,
            presence_worker=False,
            light_worker=False,
            fallback_worker=False,
            state_path=state_file,
        )
        return AgentRig(
            agent=agent,
            client=client,
            system=system,
            screen=screen,
            clock=clock,
            button=button,
            presence=presence,
            light=light,
        )

    return build


@pytest.fixture
def rig(config: Config, make_agent: Callable[[Config], AgentRig]) -> AgentRig:
    """A started agent that has not connected yet."""
    built = make_agent(config)
    built.agent.start()
    return built


@pytest.fixture
def button_config(config: Config) -> Config:
    """The same config with `sensors.button` on, so the agent is given a button."""
    return replace(config, sensors=SensorsConfig(button=True))


@pytest.fixture
def button_rig(button_config: Config, make_agent: Callable[[Config], AgentRig]) -> AgentRig:
    """A started agent with a button, not connected yet."""
    built = make_agent(button_config)
    built.agent.start()
    return built


@pytest.fixture
def presence_config(config: Config) -> Config:
    """The same config with `sensors.presence` on, so the agent is given a presence sensor."""
    return replace(config, sensors=SensorsConfig(presence=True))


@pytest.fixture
def presence_rig(presence_config: Config, make_agent: Callable[[Config], AgentRig]) -> AgentRig:
    """A started agent with a presence sensor, not connected yet."""
    built = make_agent(presence_config)
    built.agent.start()
    return built


@pytest.fixture
def light_config(config: Config) -> Config:
    """The same config with `sensors.light` on, so the agent is given a light sensor."""
    return replace(config, sensors=SensorsConfig(light=True))


@pytest.fixture
def light_rig(light_config: Config, make_agent: Callable[[Config], AgentRig]) -> AgentRig:
    """A started agent with a light sensor, not connected yet."""
    built = make_agent(light_config)
    built.agent.start()
    return built


@pytest.fixture
def fallback_config(presence_config: Config) -> Config:
    """Presence on and the fallback at its defaults (in charge after 5 min, screen off after 10 min): in use."""
    return presence_config


@pytest.fixture
def fallback_rig(fallback_config: Config, make_agent: Callable[[Config], AgentRig]) -> AgentRig:
    """A started agent with the fallback in use, not connected yet."""
    built = make_agent(fallback_config)
    built.agent.start()
    return built
