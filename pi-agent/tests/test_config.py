import copy
import re
import textwrap
from pathlib import Path
from typing import Any

import pytest
import yaml

from wallcal_agent.camera_light import CameraLight
from wallcal_agent.config import (
    ButtonConfig,
    CecConfig,
    Config,
    ConfigError,
    FallbackConfig,
    FusionConfig,
    Ld2420Config,
    LightConfig,
    MqttInputConfig,
    OutputConfig,
    PresenceConfig,
    PresenceInputConfig,
    ScreenConfig,
    UartConfig,
    load_config,
    parse_config,
)
from wallcal_agent.fusion import FusionInput, FusionSettings
from wallcal_agent.off_hours import OffHours
from wallcal_agent.vision.protocol import (
    CameraMotion,
    CameraPerson,
    CameraSettings,
    decode_settings,
    encode_settings,
)

EXAMPLE_PATH = Path(__file__).resolve().parents[1] / "config.example.yaml"


def minimal() -> dict[str, Any]:
    return {"display_id": "hallway", "mqtt": {"host": "broker.test"}}


def with_change(path: list[str], value: Any) -> dict[str, Any]:
    """The minimal config with one value set, or removed when `value` is the string "<missing>"."""
    data = minimal()
    node = data
    for key in path[:-1]:
        node = node.setdefault(key, {})
    if value == "<missing>":
        node.pop(path[-1], None)
    else:
        node[path[-1]] = value
    return data


def test_minimal_config_gets_the_defaults() -> None:
    config = parse_config(minimal())

    assert config.display_id == "hallway"
    assert config.mqtt.host == "broker.test"
    assert config.mqtt.port == 1883
    assert config.mqtt.username is None
    assert config.mqtt.password is None
    assert config.mqtt.tls is False
    assert config.mqtt.client_id == "wallcal-pi-hallway"
    assert config.mqtt.discovery is True
    assert config.mqtt.discovery_prefix == "homeassistant"
    assert config.diagnostics_interval_seconds == 60
    assert config.enabled_sensors() == []
    assert config.screen == ScreenConfig(
        backend="black",
        cec=CecConfig(device=0, take_input=True),
        output=OutputConfig(tool="wlopm", name="HDMI-A-1", wayland_display="/run/user/1000/wayland-0"),
        command_timeout_seconds=10,
        poll_seconds=60,
    )
    assert config.button == ButtonConfig(pin=17, bounce_ms=30, double_press_ms=400, long_press_ms=1000)
    assert config.presence == PresenceConfig(
        source="gpio", pin=27, hold_ms=500, uart=UartConfig(device="/dev/serial0", baud=256000)
    )
    assert config.light == LightConfig(
        chip="veml7700", bus=1, address=0x10, sample_ms=1000, change_percent=10, change_lux=0.5, report_seconds=30
    )
    assert config.fallback == FallbackConfig(enabled=True, timeout_minutes=5, off_after_minutes=10)


def test_full_config() -> None:
    config = parse_config(
        {
            "display_id": "living-room",
            "mqtt": {
                "host": "10.0.0.5",
                "port": 8883,
                "username": "pi",
                "password": "pw",
                "tls": True,
                "client_id": "my_pi-1",
                "discovery": False,
                "discovery_prefix": "ha/custom",
            },
            "diagnostics_interval_seconds": 5,
            "sensors": {"button": True, "presence": True, "light": True},
            "screen": {
                "backend": "output",
                "cec": {"device": 15, "take_input": False},
                "output": {"tool": "wlr-randr", "name": "DP-2", "wayland_display": "/run/user/1001/wayland-1"},
                "command_timeout_seconds": 60,
                "poll_seconds": 5,
            },
            "button": {"pin": 26, "bounce_ms": 0, "double_press_ms": 2000, "long_press_ms": 10000},
            "presence": {
                "source": "uart",
                "pin": 5,
                "hold_ms": 10000,
                "uart": {"device": "/dev/ttyUSB0", "baud": 115200},
            },
            "light": {
                "chip": "bh1750",
                "bus": 3,
                "address": 0x5C,
                "sample_ms": 200,
                "change_percent": 100,
                "change_lux": 1000,
                "report_seconds": 3600,
            },
        }
    )

    assert config.mqtt.port == 8883
    assert config.mqtt.tls is True
    assert config.mqtt.client_id == "my_pi-1"
    assert config.mqtt.discovery is False
    assert config.mqtt.discovery_prefix == "ha/custom"
    assert config.diagnostics_interval_seconds == 5
    assert config.enabled_sensors() == ["button", "presence", "light"]
    assert config.screen == ScreenConfig(
        backend="output",
        cec=CecConfig(device=15, take_input=False),
        output=OutputConfig(tool="wlr-randr", name="DP-2", wayland_display="/run/user/1001/wayland-1"),
        command_timeout_seconds=60,
        poll_seconds=5,
    )
    assert config.button == ButtonConfig(pin=26, bounce_ms=0, double_press_ms=2000, long_press_ms=10000)
    assert config.presence == PresenceConfig(
        source="uart", pin=5, hold_ms=10000, uart=UartConfig(device="/dev/ttyUSB0", baud=115200)
    )
    assert config.light == LightConfig(
        chip="bh1750", bus=3, address=0x5C, sample_ms=200, change_percent=100, change_lux=1000.0, report_seconds=3600
    )


def test_the_example_file_is_valid_as_it_stands() -> None:
    config = load_config(EXAMPLE_PATH)

    assert config.display_id == "hallway"
    assert config.mqtt.host == "homeserver.local"
    assert config.mqtt.username == "wallcal"
    assert config.mqtt.client_id == "wallcal-pi-hallway"
    assert config.enabled_sensors() == []
    assert config.screen.backend == "black"


def test_the_example_file_sets_every_key_to_its_default() -> None:
    # The example documents the defaults, so leaving a value out must mean the same as the example says.
    example = yaml.safe_load(EXAMPLE_PATH.read_text())
    trimmed = copy.deepcopy(example)
    for key in ("port", "tls", "client_id", "discovery", "discovery_prefix"):
        del trimmed["mqtt"][key]
    del trimmed["diagnostics_interval_seconds"]
    del trimmed["sensors"]
    del trimmed["screen"]
    del trimmed["button"]
    del trimmed["presence"]
    del trimmed["light"]
    del trimmed["fallback"]

    assert parse_config(trimmed).mqtt.port == parse_config(example).mqtt.port
    assert parse_config(trimmed).mqtt.client_id == parse_config(example).mqtt.client_id
    assert parse_config(trimmed).diagnostics_interval_seconds == parse_config(example).diagnostics_interval_seconds
    assert parse_config(trimmed).screen == parse_config(example).screen
    assert parse_config(trimmed).button == parse_config(example).button
    assert parse_config(trimmed).presence == parse_config(example).presence
    assert parse_config(trimmed).light == parse_config(example).light
    assert parse_config(trimmed).fallback == parse_config(example).fallback


def test_the_examples_screen_block_sets_every_screen_key_to_its_default() -> None:
    screen = yaml.safe_load(EXAMPLE_PATH.read_text())["screen"]

    assert set(screen) == {"backend", "cec", "output", "command_timeout_seconds", "poll_seconds"}
    assert parse_config({**minimal(), "screen": screen}).screen == ScreenConfig()


def test_the_examples_button_block_sets_every_button_key_to_its_default() -> None:
    button = yaml.safe_load(EXAMPLE_PATH.read_text())["button"]

    assert set(button) == {"pin", "bounce_ms", "double_press_ms", "long_press_ms"}
    assert parse_config({**minimal(), "button": button}).button == ButtonConfig()


def test_the_button_block_is_optional_and_may_be_left_empty() -> None:
    assert parse_config({**minimal(), "button": None}).button == ButtonConfig()
    assert parse_config({**minimal(), "button": {}}).button == ButtonConfig()


def test_each_button_setting_may_be_given_alone() -> None:
    assert parse_config(with_change(["button", "pin"], 4)).button == ButtonConfig(pin=4)
    assert parse_config(with_change(["button", "bounce_ms"], 50)).button == ButtonConfig(bounce_ms=50)
    assert parse_config(with_change(["button", "double_press_ms"], 250)).button == ButtonConfig(double_press_ms=250)
    assert parse_config(with_change(["button", "long_press_ms"], 1500)).button == ButtonConfig(long_press_ms=1500)


def test_the_button_settings_are_checked_even_when_the_button_is_off() -> None:
    data = with_change(["button", "pin"], 99)
    data["sensors"] = {"button": False}

    with pytest.raises(ConfigError, match=r"button\.pin"):
        parse_config(data)


@pytest.mark.parametrize(
    ("key", "low", "high"), [("bounce_ms", 0, 200), ("double_press_ms", 100, 2000), ("long_press_ms", 300, 10000)]
)
def test_button_times_accept_both_ends_of_their_range(key: str, low: int, high: int) -> None:
    assert getattr(parse_config(with_change(["button", key], low)).button, key) == low
    assert getattr(parse_config(with_change(["button", key], high)).button, key) == high


@pytest.mark.parametrize("pin", [0, 27])
def test_button_pin_accepts_both_ends_of_its_range(pin: int) -> None:
    assert parse_config(with_change(["button", "pin"], pin)).button.pin == pin


def test_the_examples_light_block_sets_every_light_key_to_its_default() -> None:
    light = yaml.safe_load(EXAMPLE_PATH.read_text())["light"]

    assert set(light) == {"chip", "bus", "address", "sample_ms", "change_percent", "change_lux", "report_seconds"}
    assert parse_config({**minimal(), "light": light}).light == LightConfig()


def test_the_examples_fallback_block_sets_every_fallback_key_to_its_default() -> None:
    fallback = yaml.safe_load(EXAMPLE_PATH.read_text())["fallback"]

    assert set(fallback) == {"enabled", "timeout_minutes", "off_after_minutes"}
    assert parse_config({**minimal(), "fallback": fallback}).fallback == FallbackConfig()


def test_the_fallback_block_is_optional_and_may_be_left_empty() -> None:
    assert parse_config({**minimal(), "fallback": None}).fallback == FallbackConfig()
    assert parse_config({**minimal(), "fallback": {}}).fallback == FallbackConfig()


def test_each_fallback_setting_may_be_given_alone() -> None:
    assert parse_config(with_change(["fallback", "enabled"], False)).fallback == FallbackConfig(enabled=False)
    assert parse_config(with_change(["fallback", "timeout_minutes"], 30)).fallback == FallbackConfig(timeout_minutes=30)
    assert parse_config(with_change(["fallback", "off_after_minutes"], 1)).fallback == FallbackConfig(
        off_after_minutes=1
    )


@pytest.mark.parametrize("key", ["timeout_minutes", "off_after_minutes"])
@pytest.mark.parametrize("minutes", [1, 1440])
def test_fallback_times_accept_both_ends_of_their_range(key: str, minutes: int) -> None:
    assert getattr(parse_config(with_change(["fallback", key], minutes)).fallback, key) == minutes


def test_the_fallback_settings_are_checked_even_when_presence_is_off() -> None:
    data = with_change(["fallback", "timeout_minutes"], 0)
    assert data.get("sensors") is None

    with pytest.raises(ConfigError, match=r"fallback.timeout_minutes"):
        parse_config(data)


def test_the_light_block_is_optional_and_may_be_left_empty() -> None:
    assert parse_config({**minimal(), "light": None}).light == LightConfig()
    assert parse_config({**minimal(), "light": {}}).light == LightConfig()


def test_each_light_setting_may_be_given_alone() -> None:
    assert parse_config(with_change(["light", "chip"], "bh1750")).light == LightConfig(chip="bh1750", address=0x23)
    assert parse_config(with_change(["light", "bus"], 0)).light == LightConfig(bus=0)
    assert parse_config(with_change(["light", "address"], 0x10)).light == LightConfig(address=0x10)
    assert parse_config(with_change(["light", "sample_ms"], 5000)).light == LightConfig(sample_ms=5000)
    assert parse_config(with_change(["light", "change_percent"], 25)).light == LightConfig(change_percent=25)
    assert parse_config(with_change(["light", "change_lux"], 2.5)).light == LightConfig(change_lux=2.5)
    assert parse_config(with_change(["light", "report_seconds"], 60)).light == LightConfig(report_seconds=60)


def test_the_light_settings_are_checked_even_when_the_sensor_is_off() -> None:
    data = with_change(["light", "sample_ms"], 10)
    data["sensors"] = {"light": False}

    with pytest.raises(ConfigError, match=r"light\.sample_ms"):
        parse_config(data)


@pytest.mark.parametrize(
    ("chip", "address"),
    [("veml7700", 0x10), ("bh1750", 0x23)],
)
def test_the_address_is_the_chips_own_when_left_out(chip: str, address: int) -> None:
    assert parse_config(with_change(["light", "chip"], chip)).light.address == address


@pytest.mark.parametrize(("chip", "address"), [("veml7700", 0x10), ("bh1750", 0x23), ("bh1750", 0x5C)])
def test_the_addresses_each_chip_answers_on_are_accepted(chip: str, address: int) -> None:
    data = with_change(["light", "chip"], chip)
    data["light"]["address"] = address

    assert parse_config(data).light.address == address


@pytest.mark.parametrize("address", [0x23, 0x5C, 0x11, 0])
def test_the_veml7700_has_only_the_one_address(address: int) -> None:
    data = with_change(["light", "chip"], "veml7700")
    data["light"]["address"] = address

    with pytest.raises(ConfigError, match=r"light\.address: must be 0x10 for the veml7700"):
        parse_config(data)


@pytest.mark.parametrize("address", [0x10, 0x22, 0x5D, 35.0, "0x23", True])
def test_the_bh1750_has_two_addresses(address: Any) -> None:
    data = with_change(["light", "chip"], "bh1750")
    data["light"]["address"] = address

    with pytest.raises(ConfigError, match=r"light\.address: must be 0x23 or 0x5c for the bh1750"):
        parse_config(data)


def test_a_hex_address_in_the_file_is_read_as_the_number_it_is(tmp_path: Path) -> None:
    path = write(
        tmp_path,
        """
        display_id: hallway
        mqtt:
          host: broker.test
        light:
          chip: bh1750
          address: 0x5C
          change_lux: 1
        """,
    )

    light = load_config(path).light

    assert (light.address, light.change_lux) == (0x5C, 1.0)
    assert isinstance(light.change_lux, float)


@pytest.mark.parametrize(
    ("key", "low", "high"),
    [
        ("bus", 0, 31),
        ("sample_ms", 200, 60000),
        ("change_percent", 1, 100),
        ("change_lux", 0, 1000),
        ("report_seconds", 5, 3600),
    ],
)
def test_light_settings_accept_both_ends_of_their_range(key: str, low: int, high: int) -> None:
    assert getattr(parse_config(with_change(["light", key], low)).light, key) == low
    assert getattr(parse_config(with_change(["light", key], high)).light, key) == high


@pytest.mark.parametrize("value", [0, 0.25, 0.5, 1, 999.5, 1000, 1000.0])
def test_change_lux_may_be_whole_or_fractional(value: float) -> None:
    assert parse_config(with_change(["light", "change_lux"], value)).light.change_lux == value


def test_the_examples_presence_block_sets_every_presence_key_to_its_default() -> None:
    presence = yaml.safe_load(EXAMPLE_PATH.read_text())["presence"]

    assert set(presence) == {"source", "pin", "hold_ms", "uart"}
    assert set(presence["uart"]) == {"device", "baud"}
    assert parse_config({**minimal(), "presence": presence}).presence == PresenceConfig()


def test_the_presence_block_is_optional_and_may_be_left_empty() -> None:
    assert parse_config({**minimal(), "presence": None}).presence == PresenceConfig()
    assert parse_config({**minimal(), "presence": {}}).presence == PresenceConfig()
    assert parse_config({**minimal(), "presence": {"uart": None}}).presence == PresenceConfig()
    assert parse_config({**minimal(), "presence": {"uart": {}}}).presence == PresenceConfig()


def test_each_presence_setting_may_be_given_alone() -> None:
    assert parse_config(with_change(["presence", "source"], "uart")).presence == PresenceConfig(source="uart")
    assert parse_config(with_change(["presence", "pin"], 4)).presence == PresenceConfig(pin=4)
    assert parse_config(with_change(["presence", "hold_ms"], 1500)).presence == PresenceConfig(hold_ms=1500)
    assert parse_config(with_change(["presence", "uart", "device"], "/dev/ttyAMA0")).presence == PresenceConfig(
        uart=UartConfig(device="/dev/ttyAMA0")
    )
    assert parse_config(with_change(["presence", "uart", "baud"], 9600)).presence == PresenceConfig(
        uart=UartConfig(baud=9600)
    )


def test_the_presence_settings_are_checked_even_when_the_sensor_is_off() -> None:
    data = with_change(["presence", "pin"], 99)
    data["sensors"] = {"presence": False}

    with pytest.raises(ConfigError, match=r"presence\.pin"):
        parse_config(data)


def test_the_uart_settings_are_checked_even_when_the_source_is_gpio() -> None:
    data = with_change(["presence", "uart", "baud"], 1234)
    data["presence"]["source"] = "gpio"

    with pytest.raises(ConfigError, match=r"presence\.uart\.baud"):
        parse_config(data)


@pytest.mark.parametrize("pin", [0, 27])
def test_presence_pin_accepts_both_ends_of_its_range(pin: int) -> None:
    assert parse_config(with_change(["presence", "pin"], pin)).presence.pin == pin


@pytest.mark.parametrize("hold_ms", [0, 10000])
def test_presence_hold_accepts_both_ends_of_its_range(hold_ms: int) -> None:
    assert parse_config(with_change(["presence", "hold_ms"], hold_ms)).presence.hold_ms == hold_ms


@pytest.mark.parametrize("baud", [9600, 19200, 38400, 57600, 115200, 230400, 256000, 460800])
def test_every_baud_the_sensor_supports_is_accepted(baud: int) -> None:
    assert parse_config(with_change(["presence", "uart", "baud"], baud)).presence.uart.baud == baud


def _both_sensors(**presence: Any) -> dict[str, Any]:
    data = minimal()
    data["sensors"] = {"button": True, "presence": True}
    data["presence"] = presence
    return data


def test_the_button_and_a_gpio_presence_sensor_may_not_share_a_pin() -> None:
    data = _both_sensors(pin=17)

    with pytest.raises(ConfigError) as error:
        parse_config(data)

    assert str(error.value).startswith("presence.pin: ")
    assert "GPIO17" in str(error.value)
    assert "button.pin" in str(error.value)


def test_the_shared_pin_is_checked_against_a_changed_button_pin_too() -> None:
    data = _both_sensors(pin=22)
    data["button"] = {"pin": 22}

    with pytest.raises(ConfigError, match=r"presence\.pin"):
        parse_config(data)


def test_a_shared_pin_is_fine_when_either_sensor_is_off_or_presence_is_not_on_gpio() -> None:
    both = _both_sensors(pin=17)
    no_button = {**both, "sensors": {"presence": True}}
    no_presence = {**both, "sensors": {"button": True}}
    neither = {**both, "sensors": {}}
    uart = _both_sensors(pin=17, source="uart")

    for data in (no_button, no_presence, neither, uart):
        assert parse_config(data).presence.pin == 17


def test_different_pins_are_fine_with_both_sensors_on() -> None:
    config = parse_config(_both_sensors(pin=22))

    assert (config.button.pin, config.presence.pin) == (17, 22)


def test_the_default_presence_pin_does_not_clash_with_the_default_button_pin() -> None:
    data = minimal()
    data["sensors"] = {"button": True, "presence": True}

    config = parse_config(data)

    assert (config.button.pin, config.presence.pin) == (17, 27)


@pytest.mark.parametrize("backend", ["black", "cec", "output"])
def test_each_screen_backend_is_accepted(backend: str) -> None:
    assert parse_config(with_change(["screen", "backend"], backend)).screen.backend == backend


@pytest.mark.parametrize("value", [0, 5, 6, 3600])
def test_screen_poll_seconds_accepts_zero_for_never_or_five_and_up(value: int) -> None:
    assert parse_config(with_change(["screen", "poll_seconds"], value)).screen.poll_seconds == value


@pytest.mark.parametrize("name", ["HDMI-A-1", "DP-1", "eDP-1", "HDMI-A-2", "Virtual-1", "NOOP-1", "out_put.2", "A:1"])
def test_screen_output_names_that_are_accepted(name: str) -> None:
    assert parse_config(with_change(["screen", "output", "name"], name)).screen.output.name == name


def test_a_screen_section_may_be_left_empty() -> None:
    data = minimal()
    data["screen"] = None

    assert parse_config(data).screen == ScreenConfig()


def test_screen_sub_blocks_may_be_left_empty() -> None:
    data = with_change(["screen"], {"backend": "cec", "cec": None, "output": None})

    assert parse_config(data).screen == ScreenConfig(backend="cec")


def test_cec_take_input_is_on_by_default_and_can_be_set_either_way() -> None:
    assert parse_config(minimal()).screen.cec.take_input is True
    for value in (True, False):
        data = with_change(["screen", "cec"], {"take_input": value})
        assert parse_config(data).screen.cec.take_input is value
    # An empty value is the default, as with the other settings.
    assert parse_config(with_change(["screen", "cec"], {"take_input": None})).screen.cec.take_input is True


@pytest.mark.parametrize("value", ["false", "yes", 1, 0, 1.5, []])
def test_cec_take_input_must_be_true_or_false(value: Any) -> None:
    with pytest.raises(ConfigError, match=r"screen.cec.take_input: must be true or false"):
        parse_config(with_change(["screen", "cec", "take_input"], value))


def test_a_back_end_that_is_not_selected_is_still_checked() -> None:
    # Backend black, but the output name is wrong: found now, not on the day someone switches to it.
    data = with_change(["screen"], {"backend": "black", "output": {"name": "bad name"}})

    with pytest.raises(ConfigError, match=r"screen.output.name"):
        parse_config(data)

    data = with_change(["screen"], {"backend": "output", "cec": {"device": 16}})

    with pytest.raises(ConfigError, match=r"screen.cec.device"):
        parse_config(data)


def test_sensors_may_be_left_empty() -> None:
    data = minimal()
    data["sensors"] = None

    assert parse_config(data).enabled_sensors() == []


@pytest.mark.parametrize(
    ("data", "message"),
    [
        (None, "display_id: is required"),
        ([], "config: must be a mapping"),
        ("hallway", "config: must be a mapping"),
        ({"mqtt": {"host": "h"}}, "display_id: is required"),
        (with_change(["display_id"], 7), "display_id: must be text"),
        (with_change(["display_id"], "Hall"), "display_id: must be lowercase"),
        (with_change(["display_id"], "-hall"), "display_id: must be lowercase"),
        (with_change(["display_id"], "hall way"), "display_id: must be lowercase"),
        (with_change(["display_id"], ""), "display_id: must be lowercase"),
        ({"display_id": "hallway"}, "mqtt: is required"),
        ({"display_id": "hallway", "mqtt": None}, "mqtt: is required"),
        ({"display_id": "hallway", "mqtt": "broker"}, "mqtt: must be a mapping"),
        (with_change(["mqtt", "host"], "<missing>"), "mqtt.host: is required"),
        (with_change(["mqtt", "host"], "  "), "mqtt.host: is required"),
        (with_change(["mqtt", "host"], "mqtt://broker"), "mqtt.host: must be just a host name"),
        (with_change(["mqtt", "host"], "bro ker"), "mqtt.host: must be just a host name"),
        (with_change(["mqtt", "host"], 5), "mqtt.host: must be text"),
        (with_change(["mqtt", "port"], 0), "mqtt.port: must be 1 to 65535"),
        (with_change(["mqtt", "port"], 65536), "mqtt.port: must be 1 to 65535"),
        (with_change(["mqtt", "port"], "1883"), "mqtt.port: must be 1 to 65535"),
        (with_change(["mqtt", "port"], 1883.5), "mqtt.port: must be 1 to 65535"),
        (with_change(["mqtt", "port"], True), "mqtt.port: must be 1 to 65535"),
        (with_change(["mqtt", "username"], ""), "mqtt.username: must not be empty"),
        (with_change(["mqtt", "password"], "pw"), "mqtt.password: needs a username"),
        (with_change(["mqtt", "client_id"], "has space"), "mqtt.client_id: must be 1 to 64"),
        (with_change(["mqtt", "client_id"], "x" * 65), "mqtt.client_id: must be 1 to 64"),
        (with_change(["mqtt", "client_id"], ""), "mqtt.client_id: must be 1 to 64"),
        (with_change(["mqtt", "tls"], "yes"), "mqtt.tls: must be true or false"),
        (with_change(["mqtt", "discovery"], 1), "mqtt.discovery: must be true or false"),
        (with_change(["mqtt", "discovery_prefix"], "ha/"), "mqtt.discovery_prefix: must be one or more"),
        (with_change(["mqtt", "discovery_prefix"], "/ha"), "mqtt.discovery_prefix: must be one or more"),
        (with_change(["mqtt", "discovery_prefix"], "ha/#"), "mqtt.discovery_prefix: must be one or more"),
        (with_change(["mqtt", "discovery_prefix"], "ha/+/x"), "mqtt.discovery_prefix: must be one or more"),
        (with_change(["mqtt", "discovery_prefix"], ""), "mqtt.discovery_prefix: must be one or more"),
        (with_change(["diagnostics_interval_seconds"], 4), "diagnostics_interval_seconds: must be at least 5"),
        (with_change(["diagnostics_interval_seconds"], "60"), "diagnostics_interval_seconds: must be a whole number"),
        (with_change(["diagnostics_interval_seconds"], 2.5), "diagnostics_interval_seconds: must be a whole number"),
        (with_change(["sensors"], ["button"]), "sensors: must be a mapping"),
        (with_change(["sensors", "button"], "on"), "sensors.button: must be true or false"),
        (with_change(["screen"], ["cec"]), "screen: must be a mapping"),
        (with_change(["screen", "backend"], "hdmi"), "screen.backend: must be one of black, cec, output"),
        (with_change(["screen", "backend"], "CEC"), "screen.backend: must be one of black, cec, output"),
        (with_change(["screen", "backend"], ""), "screen.backend: must be one of black, cec, output"),
        (with_change(["screen", "backend"], 1), "screen.backend: must be text"),
        (with_change(["screen", "cec"], "0"), "screen.cec: must be a mapping"),
        (with_change(["screen", "cec", "device"], -1), "screen.cec.device: must be a CEC logical address, 0 to 15"),
        (with_change(["screen", "cec", "device"], 16), "screen.cec.device: must be a CEC logical address, 0 to 15"),
        (with_change(["screen", "cec", "device"], "0"), "screen.cec.device: must be a CEC logical address, 0 to 15"),
        (with_change(["screen", "cec", "device"], 1.5), "screen.cec.device: must be a CEC logical address, 0 to 15"),
        (with_change(["screen", "cec", "device"], True), "screen.cec.device: must be a CEC logical address, 0 to 15"),
        (with_change(["screen", "output"], ["HDMI-A-1"]), "screen.output: must be a mapping"),
        (with_change(["screen", "output", "tool"], "xrandr"), "screen.output.tool: must be one of wlopm, wlr-randr"),
        (with_change(["screen", "output", "tool"], 3), "screen.output.tool: must be text"),
        (with_change(["screen", "output", "name"], ""), "screen.output.name: must be one output name"),
        (with_change(["screen", "output", "name"], "HDMI A 1"), "screen.output.name: must be one output name"),
        (with_change(["screen", "output", "name"], "HDMI-A-1 "), "screen.output.name: must be one output name"),
        (with_change(["screen", "output", "name"], "-HDMI"), "screen.output.name: must be one output name"),
        (with_change(["screen", "output", "name"], "a;b"), "screen.output.name: must be one output name"),
        (with_change(["screen", "output", "name"], "a\nb"), "screen.output.name: must be one output name"),
        (with_change(["screen", "output", "name"], 1), "screen.output.name: must be text"),
        (
            with_change(["screen", "output", "wayland_display"], "wayland-0"),
            "screen.output.wayland_display: must be the absolute path",
        ),
        (
            with_change(["screen", "output", "wayland_display"], ""),
            "screen.output.wayland_display: must be the absolute path",
        ),
        (
            with_change(["screen", "output", "wayland_display"], "/"),
            "screen.output.wayland_display: must be the absolute path",
        ),
        (
            with_change(["screen", "output", "wayland_display"], "/run/user/1000/"),
            "screen.output.wayland_display: must be the absolute path",
        ),
        (with_change(["screen", "output", "wayland_display"], 0), "screen.output.wayland_display: must be text"),
        (
            with_change(["screen", "command_timeout_seconds"], 0),
            "screen.command_timeout_seconds: must be a whole number of seconds, 1 to 60",
        ),
        (
            with_change(["screen", "command_timeout_seconds"], 61),
            "screen.command_timeout_seconds: must be a whole number of seconds, 1 to 60",
        ),
        (
            with_change(["screen", "command_timeout_seconds"], "10"),
            "screen.command_timeout_seconds: must be a whole number of seconds",
        ),
        (
            with_change(["screen", "command_timeout_seconds"], 2.5),
            "screen.command_timeout_seconds: must be a whole number of seconds",
        ),
        (with_change(["screen", "poll_seconds"], 1), "screen.poll_seconds: must be at least 5 (or 0 to never check)"),
        (with_change(["screen", "poll_seconds"], 4), "screen.poll_seconds: must be at least 5 (or 0 to never check)"),
        (with_change(["screen", "poll_seconds"], -1), "screen.poll_seconds: must be at least 5 (or 0 to never check)"),
        (with_change(["screen", "poll_seconds"], "60"), "screen.poll_seconds: must be a whole number of seconds"),
        (with_change(["screen", "poll_seconds"], 7.5), "screen.poll_seconds: must be a whole number of seconds"),
        (with_change(["screen", "poll_seconds"], False), "screen.poll_seconds: must be a whole number of seconds"),
        (with_change(["button"], ["pin"]), "button: must be a mapping"),
        (with_change(["presence"], ["gpio"]), "presence: must be a mapping"),
        (with_change(["presence", "source"], "i2c"), "presence.source: must be one of gpio, uart"),
        (with_change(["presence", "source"], "GPIO"), "presence.source: must be one of gpio, uart"),
        (with_change(["presence", "source"], ""), "presence.source: must be one of gpio, uart"),
        (with_change(["presence", "source"], 1), "presence.source: must be text"),
        (with_change(["presence", "pin"], -1), "presence.pin: must be a BCM GPIO number, 0 to 27"),
        (with_change(["presence", "pin"], 28), "presence.pin: must be a BCM GPIO number, 0 to 27"),
        (with_change(["presence", "pin"], "27"), "presence.pin: must be a BCM GPIO number, 0 to 27"),
        (with_change(["presence", "pin"], 27.5), "presence.pin: must be a BCM GPIO number, 0 to 27"),
        (with_change(["presence", "pin"], True), "presence.pin: must be a BCM GPIO number, 0 to 27"),
        (
            with_change(["presence", "hold_ms"], -1),
            "presence.hold_ms: must be a whole number of milliseconds, 0 to 10000",
        ),
        (
            with_change(["presence", "hold_ms"], 10001),
            "presence.hold_ms: must be a whole number of milliseconds, 0 to 10000",
        ),
        (
            with_change(["presence", "hold_ms"], "500"),
            "presence.hold_ms: must be a whole number of milliseconds, 0 to 10000",
        ),
        (
            with_change(["presence", "hold_ms"], 0.5),
            "presence.hold_ms: must be a whole number of milliseconds, 0 to 10000",
        ),
        (
            with_change(["presence", "hold_ms"], False),
            "presence.hold_ms: must be a whole number of milliseconds, 0 to 10000",
        ),
        (with_change(["presence", "uart"], "/dev/serial0"), "presence.uart: must be a mapping"),
        (
            with_change(["fallback", "timeout_minutes"], 0),
            "fallback.timeout_minutes: must be a whole number of minutes, 1 to 1440",
        ),
        (
            with_change(["fallback", "timeout_minutes"], 1441),
            "fallback.timeout_minutes: must be a whole number of minutes, 1 to 1440",
        ),
        (
            with_change(["fallback", "timeout_minutes"], -1),
            "fallback.timeout_minutes: must be a whole number of minutes, 1 to 1440",
        ),
        (
            with_change(["fallback", "timeout_minutes"], "5"),
            "fallback.timeout_minutes: must be a whole number of minutes, 1 to 1440",
        ),
        (
            with_change(["fallback", "timeout_minutes"], 5.5),
            "fallback.timeout_minutes: must be a whole number of minutes, 1 to 1440",
        ),
        (
            with_change(["fallback", "timeout_minutes"], 5.0),
            "fallback.timeout_minutes: must be a whole number of minutes, 1 to 1440",
        ),
        (
            with_change(["fallback", "timeout_minutes"], True),
            "fallback.timeout_minutes: must be a whole number of minutes, 1 to 1440",
        ),
        (
            with_change(["fallback", "off_after_minutes"], 0),
            "fallback.off_after_minutes: must be a whole number of minutes, 1 to 1440",
        ),
        (
            with_change(["fallback", "off_after_minutes"], 1441),
            "fallback.off_after_minutes: must be a whole number of minutes, 1 to 1440",
        ),
        (
            with_change(["fallback", "off_after_minutes"], -1),
            "fallback.off_after_minutes: must be a whole number of minutes, 1 to 1440",
        ),
        (
            with_change(["fallback", "off_after_minutes"], "5"),
            "fallback.off_after_minutes: must be a whole number of minutes, 1 to 1440",
        ),
        (
            with_change(["fallback", "off_after_minutes"], 5.5),
            "fallback.off_after_minutes: must be a whole number of minutes, 1 to 1440",
        ),
        (
            with_change(["fallback", "off_after_minutes"], 5.0),
            "fallback.off_after_minutes: must be a whole number of minutes, 1 to 1440",
        ),
        (
            with_change(["fallback", "off_after_minutes"], True),
            "fallback.off_after_minutes: must be a whole number of minutes, 1 to 1440",
        ),
        (with_change(["fallback", "enabled"], "yes"), "fallback.enabled: must be true or false"),
        (with_change(["fallback", "enabled"], 1), "fallback.enabled: must be true or false"),
        (with_change(["fallback"], ["enabled"]), "fallback: must be a mapping"),
        (with_change(["light"], ["veml7700"]), "light: must be a mapping"),
        (with_change(["light", "chip"], "tsl2561"), "light.chip: must be one of veml7700, bh1750"),
        (with_change(["light", "chip"], "VEML7700"), "light.chip: must be one of veml7700, bh1750"),
        (with_change(["light", "chip"], ""), "light.chip: must be one of veml7700, bh1750"),
        (with_change(["light", "chip"], 7700), "light.chip: must be text"),
        (with_change(["light", "bus"], -1), "light.bus: must be an I2C bus number, 0 to 31"),
        (with_change(["light", "bus"], 32), "light.bus: must be an I2C bus number, 0 to 31"),
        (with_change(["light", "bus"], "1"), "light.bus: must be an I2C bus number, 0 to 31"),
        (with_change(["light", "bus"], 1.5), "light.bus: must be an I2C bus number, 0 to 31"),
        (with_change(["light", "bus"], True), "light.bus: must be an I2C bus number, 0 to 31"),
        (with_change(["light", "address"], 16.0), "light.address: must be 0x10 for the veml7700"),
        (with_change(["light", "address"], "0x10"), "light.address: must be 0x10 for the veml7700"),
        (with_change(["light", "address"], True), "light.address: must be 0x10 for the veml7700"),
        (
            with_change(["light", "sample_ms"], 199),
            "light.sample_ms: must be a whole number of milliseconds, 200 to 60000",
        ),
        (
            with_change(["light", "sample_ms"], 60001),
            "light.sample_ms: must be a whole number of milliseconds, 200 to 60000",
        ),
        (
            with_change(["light", "sample_ms"], "1000"),
            "light.sample_ms: must be a whole number of milliseconds, 200 to 60000",
        ),
        (
            with_change(["light", "sample_ms"], 500.5),
            "light.sample_ms: must be a whole number of milliseconds, 200 to 60000",
        ),
        (
            with_change(["light", "change_percent"], 0),
            "light.change_percent: must be a whole number of percent, 1 to 100",
        ),
        (
            with_change(["light", "change_percent"], 101),
            "light.change_percent: must be a whole number of percent, 1 to 100",
        ),
        (
            with_change(["light", "change_percent"], 12.5),
            "light.change_percent: must be a whole number of percent, 1 to 100",
        ),
        (
            with_change(["light", "change_percent"], False),
            "light.change_percent: must be a whole number of percent, 1 to 100",
        ),
        (with_change(["light", "change_lux"], -0.1), "light.change_lux: must be a number of lux, 0 to 1000"),
        (with_change(["light", "change_lux"], 1000.5), "light.change_lux: must be a number of lux, 0 to 1000"),
        (with_change(["light", "change_lux"], "0.5"), "light.change_lux: must be a number of lux, 0 to 1000"),
        (with_change(["light", "change_lux"], True), "light.change_lux: must be a number of lux, 0 to 1000"),
        (with_change(["light", "change_lux"], float("nan")), "light.change_lux: must be a number of lux, 0 to 1000"),
        (with_change(["light", "change_lux"], float("inf")), "light.change_lux: must be a number of lux, 0 to 1000"),
        (
            with_change(["light", "report_seconds"], 4),
            "light.report_seconds: must be a whole number of seconds, 5 to 3600",
        ),
        (
            with_change(["light", "report_seconds"], 3601),
            "light.report_seconds: must be a whole number of seconds, 5 to 3600",
        ),
        (
            with_change(["light", "report_seconds"], 30.0),
            "light.report_seconds: must be a whole number of seconds, 5 to 3600",
        ),
        (
            with_change(["presence", "uart", "device"], "serial0"),
            "presence.uart.device: must be the absolute path of the serial port",
        ),
        (
            with_change(["presence", "uart", "device"], ""),
            "presence.uart.device: must be the absolute path of the serial port",
        ),
        (
            with_change(["presence", "uart", "device"], "/dev/"),
            "presence.uart.device: must be the absolute path of the serial port",
        ),
        (
            with_change(["presence", "uart", "device"], "/dev/tty\0"),
            "presence.uart.device: must be the absolute path of the serial port",
        ),
        (with_change(["presence", "uart", "device"], 1), "presence.uart.device: must be text"),
        (
            with_change(["presence", "uart", "baud"], 1234),
            "presence.uart.baud: must be one of 9600, 19200, 38400, 57600, 115200, 230400, 256000, 460800",
        ),
        (
            with_change(["presence", "uart", "baud"], "256000"),
            "presence.uart.baud: must be one of 9600, 19200, 38400, 57600, 115200, 230400, 256000, 460800",
        ),
        (
            with_change(["presence", "uart", "baud"], 115200.0),
            "presence.uart.baud: must be one of 9600, 19200, 38400, 57600, 115200, 230400, 256000, 460800",
        ),
        (
            with_change(["presence", "uart", "baud"], True),
            "presence.uart.baud: must be one of 9600, 19200, 38400, 57600, 115200, 230400, 256000, 460800",
        ),
        (with_change(["button", "pin"], -1), "button.pin: must be a BCM GPIO number, 0 to 27"),
        (with_change(["button", "pin"], 28), "button.pin: must be a BCM GPIO number, 0 to 27"),
        (with_change(["button", "pin"], "17"), "button.pin: must be a BCM GPIO number, 0 to 27"),
        (with_change(["button", "pin"], 17.5), "button.pin: must be a BCM GPIO number, 0 to 27"),
        (with_change(["button", "pin"], True), "button.pin: must be a BCM GPIO number, 0 to 27"),
        (
            with_change(["button", "bounce_ms"], -1),
            "button.bounce_ms: must be a whole number of milliseconds, 0 to 200",
        ),
        (
            with_change(["button", "bounce_ms"], 201),
            "button.bounce_ms: must be a whole number of milliseconds, 0 to 200",
        ),
        (
            with_change(["button", "bounce_ms"], "30"),
            "button.bounce_ms: must be a whole number of milliseconds, 0 to 200",
        ),
        (
            with_change(["button", "bounce_ms"], 0.5),
            "button.bounce_ms: must be a whole number of milliseconds, 0 to 200",
        ),
        (
            with_change(["button", "double_press_ms"], 99),
            "button.double_press_ms: must be a whole number of milliseconds, 100 to 2000",
        ),
        (
            with_change(["button", "double_press_ms"], 2001),
            "button.double_press_ms: must be a whole number of milliseconds, 100 to 2000",
        ),
        (
            with_change(["button", "double_press_ms"], False),
            "button.double_press_ms: must be a whole number of milliseconds, 100 to 2000",
        ),
        (
            with_change(["button", "long_press_ms"], 299),
            "button.long_press_ms: must be a whole number of milliseconds, 300 to 10000",
        ),
        (
            with_change(["button", "long_press_ms"], 10001),
            "button.long_press_ms: must be a whole number of milliseconds, 300 to 10000",
        ),
        (
            with_change(["button", "long_press_ms"], "1s"),
            "button.long_press_ms: must be a whole number of milliseconds, 300 to 10000",
        ),
    ],
)
def test_bad_config_names_the_key(data: Any, message: str) -> None:
    with pytest.raises(ConfigError) as error:
        parse_config(data)

    assert message in str(error.value)


@pytest.mark.parametrize(
    ("data", "message"),
    [
        ({**minimal(), "dicovery": True}, "dicovery: unknown key"),
        (with_change(["mqtt", "prot"], 1883), "mqtt.prot: unknown key"),
        (with_change(["sensors", "lidar"], True), "sensors.lidar: unknown key"),
        (with_change(["screen", "backen"], "cec"), "screen.backen: unknown key"),
        (with_change(["screen", "cec", "address"], 0), "screen.cec.address: unknown key"),
        (with_change(["screen", "output", "display"], "x"), "screen.output.display: unknown key"),
        (with_change(["button", "gpio"], 17), "button.gpio: unknown key"),
        (with_change(["presence", "gpio"], 27), "presence.gpio: unknown key"),
        (with_change(["presence", "uart", "port"], "/dev/serial0"), "presence.uart.port: unknown key"),
        (with_change(["light", "pin"], 2), "light.pin: unknown key"),
        (with_change(["fallback", "timeout"], 5), "fallback.timeout: unknown key"),
    ],
)
def test_unknown_keys_are_errors(data: Any, message: str) -> None:
    with pytest.raises(ConfigError) as error:
        parse_config(data)

    assert message in str(error.value)
    assert "allowed here:" in str(error.value)


def test_the_password_is_not_in_repr_or_str() -> None:
    config = parse_config(with_change(["mqtt"], {"host": "h", "username": "u", "password": "hunter2-secret"}))

    for text in (repr(config), repr(config.mqtt), str(config), str(config.mqtt)):
        assert "hunter2-secret" not in text
    assert config.mqtt.password == "hunter2-secret"


def test_config_is_frozen() -> None:
    config = parse_config(minimal())

    with pytest.raises(AttributeError):
        config.display_id = "other"  # type: ignore[misc]


def write(tmp_path: Path, text: str) -> Path:
    path = tmp_path / "config.yaml"
    path.write_text(textwrap.dedent(text))
    return path


def test_load_config_reads_a_file(tmp_path: Path) -> None:
    path = write(
        tmp_path,
        """
        display_id: kitchen
        mqtt:
          host: broker.test
          username: pi
          password: "12345"
        """,
    )

    config = load_config(path)

    assert isinstance(config, Config)
    assert config.display_id == "kitchen"
    assert config.mqtt.password == "12345"
    assert load_config(str(path)) == config


def test_load_config_missing_file(tmp_path: Path) -> None:
    with pytest.raises(ConfigError, match="file not found"):
        load_config(tmp_path / "nope.yaml")


def test_load_config_unreadable_file(tmp_path: Path) -> None:
    # A directory is "unreadable" for any user, including root, unlike a chmod 000 file.
    with pytest.raises(ConfigError, match="could not be read"):
        load_config(tmp_path)


def test_load_config_empty_file(tmp_path: Path) -> None:
    with pytest.raises(ConfigError, match="display_id: is required"):
        load_config(write(tmp_path, ""))


def test_load_config_numeric_password_must_be_quoted(tmp_path: Path) -> None:
    path = write(tmp_path, "display_id: a\nmqtt:\n  host: h\n  username: u\n  password: 12345\n")

    with pytest.raises(ConfigError, match=r"mqtt.password: must be text") as error:
        load_config(path)

    assert "12345" not in str(error.value)


def test_load_config_bad_yaml_gives_the_line_but_not_the_text(tmp_path: Path) -> None:
    path = write(tmp_path, "display_id: a\nmqtt:\n  host: h\n  password: [hunter2-secret\n")

    with pytest.raises(ConfigError, match=r"is not valid YAML \(line \d+, column \d+\)") as error:
        load_config(path)

    assert "hunter2-secret" not in str(error.value)


def _with_inputs(*inputs: Any, **presence: Any) -> dict[str, Any]:
    data = minimal()
    data["presence"] = {"inputs": list(inputs), **presence}
    return data


def _refused(data: dict[str, Any]) -> str:
    with pytest.raises(ConfigError) as error:
        parse_config(data)
    return str(error.value)


def test_the_old_presence_form_has_no_inputs_and_reads_as_one() -> None:
    config = parse_config(with_change(["presence", "source"], "uart"))

    assert config.presence.inputs == ()
    assert config.presence.fusion == FusionConfig(mode="any")
    assert config.presence.effective_inputs() == (
        PresenceInputConfig(id="presence", type="ld2410_uart", hold_ms=500, pin=27, uart=UartConfig()),
    )


def test_the_old_gpio_form_reads_as_one_gpio_input() -> None:
    data = minimal()
    data["presence"] = {"pin": 4, "hold_ms": 1500}

    assert parse_config(data).presence.effective_inputs() == (
        PresenceInputConfig(id="presence", type="gpio", hold_ms=1500, pin=4),
    )


def test_the_new_form_gets_its_defaults() -> None:
    config = parse_config(_with_inputs({"id": "radar", "type": "ld2410_uart"}, {"id": "door", "type": "gpio"}))

    assert config.presence.inputs == (
        PresenceInputConfig(id="radar", type="ld2410_uart", hold_ms=500, uart=UartConfig()),
        PresenceInputConfig(id="door", type="gpio", hold_ms=500, pin=27),
    )
    assert config.presence.fusion == FusionConfig(mode="any")
    assert config.presence.effective_inputs() == config.presence.inputs


def test_the_new_form_takes_each_inputs_own_settings() -> None:
    config = parse_config(
        _with_inputs(
            {"id": "radar", "type": "ld2410_uart", "device": "/dev/ttyUSB0", "baud": 115200, "hold_ms": 2000},
            {"id": "door", "type": "gpio", "pin": 22, "hold_ms": 0},
        )
    )

    assert config.presence.inputs == (
        PresenceInputConfig(
            id="radar", type="ld2410_uart", hold_ms=2000, uart=UartConfig(device="/dev/ttyUSB0", baud=115200)
        ),
        PresenceInputConfig(id="door", type="gpio", hold_ms=0, pin=22),
    )


def test_an_inputs_hold_defaults_to_the_top_level_hold() -> None:
    config = parse_config(
        _with_inputs(
            {"id": "a", "type": "gpio", "pin": 4}, {"id": "b", "type": "gpio", "pin": 5, "hold_ms": 100}, hold_ms=3000
        )
    )

    assert [item.hold_ms for item in config.presence.inputs] == [3000, 100]
    assert config.presence.hold_ms == 3000


def test_the_top_level_hold_is_checked_in_the_new_form() -> None:
    message = _refused(_with_inputs({"id": "a", "type": "gpio"}, hold_ms=20000))

    assert message.startswith("presence.hold_ms: ")


@pytest.mark.parametrize("key", ["source", "pin", "uart"])
def test_the_old_keys_cannot_go_with_inputs(key: str) -> None:
    message = _refused(_with_inputs({"id": "a", "type": "gpio"}, **{key: None}))

    assert message == f"presence.{key}: can't be used with presence.inputs (give each input its own settings)"


def test_the_first_old_key_is_the_one_named() -> None:
    message = _refused(_with_inputs({"id": "a", "type": "gpio"}, uart={}, pin=4))

    assert message.startswith("presence.pin: can't be used")


@pytest.mark.parametrize(
    "inputs", [[], "radar", {"id": "a"}, 3, [{"id": f"i{n}", "type": "gpio", "pin": n} for n in range(9)]]
)
def test_inputs_must_be_a_list_of_one_to_eight(inputs: Any) -> None:
    data = minimal()
    data["presence"] = {"inputs": inputs}

    assert _refused(data) == "presence.inputs: must be a list of 1 to 8 inputs"


def test_eight_inputs_are_accepted() -> None:
    inputs = [{"id": f"i{n}", "type": "gpio", "pin": n} for n in range(8)]

    assert len(parse_config(_with_inputs(*inputs)).presence.inputs) == 8


def test_inputs_left_null_is_the_old_form() -> None:
    data = minimal()
    data["presence"] = {"inputs": None, "pin": 4}

    assert parse_config(data).presence == PresenceConfig(pin=4)


def test_an_input_must_be_a_mapping() -> None:
    assert _refused(_with_inputs("radar")) == "presence.inputs[0]: must be a mapping of settings"


def test_an_input_needs_an_id_and_a_type() -> None:
    assert _refused(_with_inputs({"type": "gpio"})) == "presence.inputs[0].id: is required"
    assert _refused(_with_inputs({"id": "a", "type": "gpio"}, {"id": "b"})) == "presence.inputs[1].type: is required"


@pytest.mark.parametrize("bad", ["", "has space", "dot.dot", "x" * 33, "caf\u00e9"])
def test_an_inputs_id_must_be_short_and_plain(bad: str) -> None:
    message = _refused(_with_inputs({"id": bad, "type": "gpio"}))

    assert message == "presence.inputs[0].id: must be 1 to 32 letters, digits, - and _"


def test_an_inputs_id_may_use_every_allowed_character() -> None:
    config = parse_config(_with_inputs({"id": "Az09_-" + "x" * 26, "type": "gpio"}))

    assert len(config.presence.inputs[0].id) == 32


def test_an_inputs_id_must_be_text() -> None:
    assert _refused(_with_inputs({"id": 5, "type": "gpio"})).startswith("presence.inputs[0].id: must be text")


def test_an_inputs_type_must_be_known() -> None:
    message = _refused(_with_inputs({"id": "a", "type": "webcam"}))

    assert message == "presence.inputs[0].type: must be one of gpio, ld2410_uart, ld2420_uart, mqtt, camera"


def test_an_input_refuses_keys_that_belong_to_the_other_type() -> None:
    gpio_with_device = _refused(_with_inputs({"id": "a", "type": "gpio", "device": "/dev/serial0"}))
    uart_with_pin = _refused(_with_inputs({"id": "a", "type": "ld2410_uart", "pin": 4}))
    stray = _refused(_with_inputs({"id": "a", "type": "gpio", "colour": "red"}))

    assert gpio_with_device.startswith("presence.inputs[0].device: unknown key")
    assert uart_with_pin.startswith("presence.inputs[0].pin: unknown key")
    assert "allowed here: id, type, hold_ms, device, baud" in uart_with_pin
    assert stray.startswith("presence.inputs[0].colour: unknown key")


@pytest.mark.parametrize("bad", [-1, 28, "4", True, 1.5])
def test_an_inputs_pin_is_checked_with_its_path(bad: Any) -> None:
    message = _refused(_with_inputs({"id": "a", "type": "gpio", "pin": 4}, {"id": "b", "type": "gpio", "pin": bad}))

    assert message == "presence.inputs[1].pin: must be a BCM GPIO number, 0 to 27"


@pytest.mark.parametrize("bad", [-1, 10001, "500", 1.5])
def test_an_inputs_hold_is_checked_with_its_path(bad: Any) -> None:
    message = _refused(_with_inputs({"id": "a", "type": "gpio", "hold_ms": bad}))

    assert message == "presence.inputs[0].hold_ms: must be a whole number of milliseconds, 0 to 10000"


@pytest.mark.parametrize("bad", ["serial0", "/dev/serial0/", ""])
def test_an_inputs_device_is_checked_with_its_path(bad: str) -> None:
    message = _refused(_with_inputs({"id": "a", "type": "ld2410_uart", "device": bad}))

    assert message == "presence.inputs[0].device: must be the absolute path of the serial port, such as /dev/serial0"


def test_an_inputs_baud_is_checked_with_its_path() -> None:
    message = _refused(_with_inputs({"id": "a", "type": "ld2410_uart", "baud": 1234}))

    assert message.startswith("presence.inputs[0].baud: must be one of 9600, ")


def test_two_inputs_may_not_share_an_id() -> None:
    message = _refused(
        _with_inputs({"id": "radar", "type": "gpio", "pin": 4}, {"id": "radar", "type": "gpio", "pin": 5})
    )

    assert message == "presence.inputs[1].id: radar is already the id of presence.inputs[0]"


def test_two_gpio_inputs_may_not_share_a_pin() -> None:
    message = _refused(
        _with_inputs(
            {"id": "a", "type": "gpio", "pin": 4},
            {"id": "b", "type": "gpio", "pin": 5},
            {"id": "c", "type": "gpio", "pin": 4},
        )
    )

    assert message == "presence.inputs[2].pin: GPIO4 is already used by presence.inputs[0]"


def test_two_serial_inputs_may_not_share_a_device() -> None:
    message = _refused(_with_inputs({"id": "a", "type": "ld2410_uart"}, {"id": "b", "type": "ld2410_uart"}))

    assert message == "presence.inputs[1].device: /dev/serial0 is already used by presence.inputs[0]"


def test_a_gpio_input_and_a_serial_input_may_use_what_looks_alike() -> None:
    config = parse_config(
        _with_inputs(
            {"id": "a", "type": "gpio", "pin": 27}, {"id": "b", "type": "ld2410_uart", "device": "/dev/ttyAMA0"}
        )
    )

    assert [item.id for item in config.presence.inputs] == ["a", "b"]


def test_a_gpio_input_may_not_use_the_buttons_pin() -> None:
    data = _with_inputs({"id": "a", "type": "gpio", "pin": 4}, {"id": "b", "type": "gpio", "pin": 17})
    data["sensors"] = {"button": True, "presence": True}

    assert _refused(data) == "presence.inputs[1].pin: GPIO17 is already the button's pin (button.pin)"


def test_the_buttons_pin_is_fine_for_inputs_when_either_sensor_is_off_or_the_input_is_serial() -> None:
    gpio = _with_inputs({"id": "a", "type": "gpio", "pin": 17})
    for sensors in ({"presence": True}, {"button": True}, {}):
        assert parse_config({**gpio, "sensors": sensors}).presence.inputs[0].pin == 17

    serial = _with_inputs({"id": "a", "type": "ld2410_uart"})
    assert parse_config({**serial, "sensors": {"button": True, "presence": True}}).presence.inputs[0].pin == 27


def test_the_inputs_are_checked_even_when_the_sensor_is_off() -> None:
    data = _with_inputs({"id": "a", "type": "gpio", "pin": 99})
    data["sensors"] = {"presence": False}

    assert _refused(data).startswith("presence.inputs[0].pin: ")


def test_fusion_defaults_to_any_and_may_be_given() -> None:
    inputs = ({"id": "a", "type": "gpio"},)

    assert parse_config(_with_inputs(*inputs, fusion=None)).presence.fusion == FusionConfig(mode="any")
    assert parse_config(_with_inputs(*inputs, fusion={})).presence.fusion == FusionConfig(mode="any")
    assert parse_config(_with_inputs(*inputs, fusion={"mode": "any"})).presence.fusion == FusionConfig(mode="any")


def test_fusion_mode_must_be_known() -> None:
    message = _refused(_with_inputs({"id": "a", "type": "gpio"}, fusion={"mode": "all"}))

    assert message == "presence.fusion.mode: must be one of any, confirm, score"


def test_fusion_gets_its_defaults() -> None:
    fusion = parse_config(_with_inputs({"id": "a", "type": "gpio"}, fusion={})).presence.fusion

    assert fusion == FusionConfig(
        mode="any",
        hold_ms=0,
        confirm_window_s=5.0,
        unconfirmable="trust_trigger",
        veto_after_s=None,
        on_score=1.0,
        off_score=0.4,
    )


def test_fusion_takes_every_setting() -> None:
    data = _with_inputs(
        {"id": "radar", "type": "ld2410_uart", "roles": ["trigger", "hold"]},
        {"id": "cam", "type": "gpio", "pin": 5, "roles": ["confirm", "veto"]},
        fusion={
            "mode": "confirm",
            "hold_ms": 1500,
            "confirm_window_s": 3,
            "unconfirmable": "wait",
            "veto_after_s": 60,
            "on_score": 2.5,
            "off_score": 1,
        },
    )

    assert parse_config(data).presence.fusion == FusionConfig(
        mode="confirm",
        hold_ms=1500,
        confirm_window_s=3,
        unconfirmable="wait",
        veto_after_s=60,
        on_score=2.5,
        off_score=1,
    )


def test_fusion_settings_carry_every_field_with_the_hold_in_seconds() -> None:
    mixing = FusionConfig(
        mode="confirm",
        hold_ms=1500,
        confirm_window_s=3,
        unconfirmable="wait",
        veto_after_s=60,
        on_score=2.5,
        off_score=1,
    )

    assert mixing.fusion_settings() == FusionSettings(
        mode="confirm",
        hold=1.5,
        confirm_window_s=3,
        unconfirmable="wait",
        veto_after_s=60,
        on_score=2.5,
        off_score=1,
    )
    assert FusionConfig().fusion_settings() == FusionSettings()


def test_an_input_becomes_a_fusion_input_with_its_defaults_filled_in() -> None:
    item = parse_config(_with_inputs({"id": "a", "type": "gpio", "hold_ms": 250})).presence.inputs[0]

    assert item.fusion_input() == FusionInput("a", 0.25, "gpio", ("trigger", "hold"), None, 5.0, None, None)


def test_an_input_becomes_a_fusion_input_with_everything_it_was_given() -> None:
    data = _with_inputs(
        {
            "id": "radar",
            "type": "ld2420_uart",
            "roles": ["hold", "trigger"],
            "weight": 2,
            "decay_s": 8,
            "trust_within_m": 1.5,
        },
        {"id": "hall", "type": "mqtt", "topic": "zigbee2mqtt/hall", "stale_after_s": 3600},
    )
    radar, hall = (item.fusion_input() for item in parse_config(data).presence.inputs)

    assert radar == FusionInput("radar", 0.5, "ld2420_uart", ("hold", "trigger"), 2, 8, 1.5, None)
    assert hall.stale_after == 3600
    assert hall.roles == ("trigger", "hold")


def test_fusion_ranges_may_be_met_at_the_edges() -> None:
    data = _with_inputs(
        {"id": "a", "type": "gpio", "roles": ["trigger", "confirm", "hold", "veto"]},
        fusion={"hold_ms": 10000, "confirm_window_s": 0, "veto_after_s": 3600, "on_score": 100, "off_score": 0},
    )

    fusion = parse_config(data).presence.fusion
    assert (fusion.hold_ms, fusion.confirm_window_s, fusion.veto_after_s, fusion.on_score, fusion.off_score) == (
        10000,
        0,
        3600,
        100,
        0,
    )


def _fusion_refused(**fusion: Any) -> str:
    return _refused(_with_inputs({"id": "a", "type": "gpio", "roles": ["veto", "trigger"]}, fusion=fusion))


@pytest.mark.parametrize(
    ("key", "bad", "message"),
    [
        ("mode", "all", "must be one of any, confirm, score"),
        ("mode", 1, "must be text"),
        ("hold_ms", -1, "must be a whole number of milliseconds, 0 to 10000"),
        ("hold_ms", 10001, "must be a whole number of milliseconds, 0 to 10000"),
        ("hold_ms", 1.5, "must be a whole number of milliseconds, 0 to 10000"),
        ("hold_ms", "500", "must be a whole number of milliseconds, 0 to 10000"),
        ("confirm_window_s", -1, "must be a number of seconds, 0 to 60"),
        ("confirm_window_s", 61, "must be a number of seconds, 0 to 60"),
        ("confirm_window_s", "5", "must be a number of seconds, 0 to 60"),
        ("confirm_window_s", True, "must be a number of seconds, 0 to 60"),
        ("confirm_window_s", float("nan"), "must be a number of seconds, 0 to 60"),
        ("unconfirmable", "ignore", "must be one of trust_trigger, wait"),
        ("veto_after_s", 0.5, "must be a number of seconds, 1 to 3600"),
        ("veto_after_s", 3601, "must be a number of seconds, 1 to 3600"),
        ("veto_after_s", "60", "must be a number of seconds, 1 to 3600"),
        ("on_score", 0, "must be a number, more than 0 and at most 100"),
        ("on_score", 101, "must be a number, more than 0 and at most 100"),
        ("on_score", "1", "must be a number, more than 0 and at most 100"),
        ("off_score", -0.1, "must be a number, 0 or more and less than on_score (1)"),
        ("off_score", 1, "must be a number, 0 or more and less than on_score (1)"),
        ("off_score", "0.4", "must be a number, 0 or more and less than on_score (1)"),
    ],
)
def test_fusion_settings_are_checked_with_their_paths(key: str, bad: Any, message: str) -> None:
    assert _fusion_refused(**{key: bad}).startswith(f"presence.fusion.{key}: ")
    if message != "must be text":
        assert _fusion_refused(**{key: bad}) == f"presence.fusion.{key}: {message}"


def test_off_score_is_compared_with_the_on_score_given() -> None:
    assert (
        _fusion_refused(on_score=0.3)
        == "presence.fusion.off_score: must be a number, 0 or more and less than on_score (0.3)"
    )
    assert _fusion_refused(on_score=3, off_score=3).endswith("less than on_score (3)")


def test_the_veto_must_wait_longer_than_the_confirm_window() -> None:
    assert _fusion_refused(veto_after_s=5) == "presence.fusion.veto_after_s: must be more than confirm_window_s (5)"
    assert _fusion_refused(veto_after_s=10, confirm_window_s=20).endswith("confirm_window_s (20)")


def test_fusion_settings_are_checked_whatever_the_mode() -> None:
    assert _fusion_refused(mode="any", confirm_window_s=99).startswith("presence.fusion.confirm_window_s: ")
    assert _fusion_refused(mode="score", unconfirmable="no").startswith("presence.fusion.unconfirmable: ")


def test_confirm_with_several_inputs_needs_the_roles_to_work_with() -> None:
    two = ({"id": "a", "type": "gpio", "pin": 4}, {"id": "b", "type": "gpio", "pin": 5})

    # Today's input types are trigger and hold by default, and none can confirm.
    assert _refused(_with_inputs(*two, fusion={"mode": "confirm"})) == (
        "presence.fusion.mode: confirm needs an input with the confirm role "
        "(add roles: [...] to one, such as the camera)"
    )
    no_trigger = ({**two[0], "roles": ["confirm", "hold"]}, {**two[1], "roles": ["hold"]})
    assert _refused(_with_inputs(*no_trigger, fusion={"mode": "confirm"})) == (
        "presence.fusion.mode: confirm needs an input with the trigger role (add roles: [...] to one)"
    )
    no_hold = ({**two[0], "roles": ["trigger"]}, {**two[1], "roles": ["confirm"]})
    assert _refused(_with_inputs(*no_hold, fusion={"mode": "confirm"})) == (
        "presence.fusion.mode: confirm needs an input with the hold role (add roles: [...] to one)"
    )


def test_confirm_works_when_the_roles_are_there() -> None:
    inputs = (
        {"id": "a", "type": "gpio", "pin": 4},
        {"id": "b", "type": "gpio", "pin": 5, "roles": ["confirm", "hold"]},
    )

    assert parse_config(_with_inputs(*inputs, fusion={"mode": "confirm"})).presence.fusion.mode == "confirm"
    # One input with all three roles is enough, as a camera seeing a person will be.
    one = ({"id": "a", "type": "gpio", "roles": ["trigger", "confirm", "hold"]}, {"id": "b", "type": "gpio", "pin": 5})
    assert parse_config(_with_inputs(*one, fusion={"mode": "confirm"})).presence.fusion.mode == "confirm"


def test_confirm_with_one_input_passes_its_answer_through() -> None:
    config = parse_config(_with_inputs({"id": "a", "type": "gpio"}, fusion={"mode": "confirm"}))

    assert config.presence.fusion.mode == "confirm"


def test_the_veto_role_and_veto_after_s_go_together() -> None:
    radar = {"id": "a", "type": "ld2410_uart"}
    cam = {"id": "b", "type": "gpio", "pin": 5, "roles": ["confirm", "hold", "veto"]}

    assert _refused(_with_inputs(radar, cam, fusion={"mode": "any"})) == (
        "presence.inputs[1].roles: veto needs presence.fusion.veto_after_s"
    )
    assert _refused(_with_inputs(radar, {**cam, "roles": ["confirm", "hold"]}, fusion={"veto_after_s": 60})) == (
        "presence.fusion.veto_after_s: needs an input with the veto role (add roles: [...] to one)"
    )
    assert _refused(_with_inputs(radar, fusion={"veto_after_s": 60})).startswith("presence.fusion.veto_after_s: needs")
    config = parse_config(_with_inputs(radar, cam, fusion={"mode": "confirm", "veto_after_s": 60}))
    assert config.presence.fusion.veto_after_s == 60


def test_an_input_gets_its_fusion_defaults() -> None:
    item = parse_config(_with_inputs({"id": "a", "type": "gpio"})).presence.inputs[0]

    assert (item.roles, item.weight, item.decay_s, item.trust_within_m) == (None, None, 5.0, None)
    assert item.effective_roles() == ("trigger", "hold")


def test_an_inputs_roles_weight_and_decay_may_be_given() -> None:
    item = parse_config(
        _with_inputs({"id": "a", "type": "ld2410_uart", "roles": ["hold", "trigger"], "weight": 2, "decay_s": 0})
    ).presence.inputs[0]

    assert item.roles == ("hold", "trigger")
    assert item.effective_roles() == ("hold", "trigger")
    assert (item.weight, item.decay_s) == (2, 0)


def test_every_input_type_has_default_roles() -> None:
    for kind in ("gpio", "ld2410_uart", "ld2420_uart"):
        assert PresenceInputConfig(id="a", type=kind).effective_roles() == ("trigger", "hold")


@pytest.mark.parametrize("kind", ["gpio", "ld2410_uart", "ld2420_uart"])
def test_every_input_type_takes_roles_weight_and_decay(kind: str) -> None:
    item = parse_config(_with_inputs({"id": "a", "type": kind, "roles": ["trigger"], "weight": 1.5, "decay_s": 2.5}))
    assert item.presence.inputs[0].roles == ("trigger",)
    assert (item.presence.inputs[0].weight, item.presence.inputs[0].decay_s) == (1.5, 2.5)


@pytest.mark.parametrize(
    ("bad", "message"),
    [
        ([], "must be a list of 1 to 4 different roles from trigger, confirm, hold, veto"),
        ("trigger", "must be a list of 1 to 4 different roles from trigger, confirm, hold, veto"),
        (
            ["trigger", "confirm", "hold", "veto", "hold"],
            "must be a list of 1 to 4 different roles from trigger, confirm, hold, veto",
        ),
    ],
)
def test_an_inputs_roles_must_be_a_short_list(bad: Any, message: str) -> None:
    assert _refused(_with_inputs({"id": "a", "type": "gpio", "roles": bad})) == f"presence.inputs[0].roles: {message}"


def test_an_inputs_roles_must_be_known_and_different() -> None:
    assert _refused(_with_inputs({"id": "a", "type": "gpio", "roles": ["trigger", "boss"]})) == (
        "presence.inputs[0].roles[1]: must be one of trigger, confirm, hold, veto"
    )
    assert _refused(_with_inputs({"id": "a", "type": "gpio", "roles": ["trigger", 3]})).startswith(
        "presence.inputs[0].roles[1]: must be one of"
    )
    assert _refused(_with_inputs({"id": "a", "type": "gpio", "roles": ["hold", "hold"]})) == (
        "presence.inputs[0].roles[1]: hold is listed twice"
    )


@pytest.mark.parametrize("bad", [-0.1, 10.1, "1", True, float("nan")])
def test_an_inputs_weight_is_checked_with_its_path(bad: Any) -> None:
    message = _refused(_with_inputs({"id": "a", "type": "gpio"}, {"id": "b", "type": "gpio", "pin": 5, "weight": bad}))

    assert message == "presence.inputs[1].weight: must be a number, 0 to 10"


@pytest.mark.parametrize("bad", [-1, 601, "5", False])
def test_an_inputs_decay_is_checked_with_its_path(bad: Any) -> None:
    message = _refused(_with_inputs({"id": "a", "type": "gpio", "decay_s": bad}))

    assert message == "presence.inputs[0].decay_s: must be a number of seconds, 0 to 600"


def test_trust_within_m_goes_with_the_ld2420_only() -> None:
    assert parse_config(_ld2420(trust_within_m=1.2)).presence.inputs[0].trust_within_m == 1.2
    assert parse_config(_ld2420(trust_within_m=11.2)).presence.inputs[0].trust_within_m == 11.2
    assert parse_config(_ld2420()).presence.inputs[0].trust_within_m is None
    for kind in ("gpio", "ld2410_uart"):
        message = _refused(_with_inputs({"id": "a", "type": kind, "trust_within_m": 1}))
        assert message.startswith("presence.inputs[0].trust_within_m: unknown key")


@pytest.mark.parametrize("bad", [0, -1, 11.3, "1", True])
def test_trust_within_m_is_checked_with_its_path(bad: Any) -> None:
    message = _refused(_ld2420(trust_within_m=bad))

    assert message == "presence.inputs[0].trust_within_m: must be a number of metres, more than 0 and at most 11.2"


def test_the_inputs_fusion_settings_are_checked_even_when_the_sensor_is_off() -> None:
    data = _with_inputs({"id": "a", "type": "gpio", "weight": 99})
    data["sensors"] = {"presence": False}

    assert _refused(data).startswith("presence.inputs[0].weight: ")


def test_fusion_refuses_unknown_keys_and_non_mappings() -> None:
    inputs = ({"id": "a", "type": "gpio"},)

    assert _refused(_with_inputs(*inputs, fusion={"weight": 1})).startswith("presence.fusion.weight: unknown key")
    assert _refused(_with_inputs(*inputs, fusion="any")) == "presence.fusion: must be a mapping of settings"


def test_fusion_only_goes_with_inputs() -> None:
    data = minimal()
    data["presence"] = {"fusion": {"mode": "any"}}

    assert _refused(data) == "presence.fusion: only goes with presence.inputs"


def test_the_example_file_documents_the_multi_input_form_too() -> None:
    text = EXAMPLE_PATH.read_text()
    start = text.index("# presence:\n#   inputs:")
    block = "\n".join(line[2:] if line.startswith("# ") else line for line in text[start:].splitlines()[:11])
    data = yaml.safe_load(block)

    config = parse_config({**minimal(), "presence": data["presence"]})
    assert [(item.id, item.type, item.pin, item.uart.device) for item in config.presence.inputs] == [
        ("radar", "ld2410_uart", 27, "/dev/serial0"),
        ("door", "gpio", 22, "/dev/serial0"),
    ]
    assert config.presence.fusion == FusionConfig(mode="any")


# The LD2420 input.


def _ld2420(**settings: Any) -> dict[str, Any]:
    return _with_inputs({"id": "radar", "type": "ld2420_uart", **settings})


def _ld2420_config(**settings: Any) -> Ld2420Config:
    return parse_config(_ld2420(**settings)).presence.inputs[0].ld2420


GATES_16 = list(range(100, 116))


def test_an_ld2420_input_gets_its_defaults() -> None:
    config = parse_config(_ld2420())

    assert config.presence.inputs == (
        PresenceInputConfig(id="radar", type="ld2420_uart", hold_ms=500, ld2420=Ld2420Config()),
    )
    assert Ld2420Config() == Ld2420Config(device="/dev/serial0", baud=None, min_m=0, max_m=11.2, arrive=None, stay=None)
    assert config.presence.inputs[0].where() == "/dev/serial0 (UART)"


def test_an_ld2420_input_takes_its_own_settings() -> None:
    arrive = [300] * 16
    stay = [200] * 16
    config = parse_config(
        _ld2420(
            device="/dev/ttyUSB0",
            baud=115200,
            hold_ms=250,
            min_m=0.3,
            max_m=3.5,
            thresholds={"arrive": arrive, "stay": stay},
        )
    )

    assert config.presence.inputs[0] == PresenceInputConfig(
        id="radar",
        type="ld2420_uart",
        hold_ms=250,
        ld2420=Ld2420Config(
            device="/dev/ttyUSB0", baud=115200, min_m=0.3, max_m=3.5, arrive=tuple(arrive), stay=tuple(stay)
        ),
    )
    assert config.presence.inputs[0].where() == "/dev/ttyUSB0 (UART)"


def test_the_ld2420_baud_may_be_auto_or_a_known_speed() -> None:
    assert _ld2420_config().baud is None
    assert _ld2420_config(baud="auto").baud is None
    assert _ld2420_config(baud=None).baud is None
    assert _ld2420_config(baud=256000).baud == 256000


@pytest.mark.parametrize("bad", [1234, "fast", "115200", True, 1.5])
def test_the_ld2420_baud_is_checked_with_its_path(bad: Any) -> None:
    assert _refused(_ld2420(baud=bad)).startswith("presence.inputs[0].baud: must be one of 9600, ")


def test_an_ld2420_inputs_device_is_checked_with_its_path() -> None:
    message = _refused(_ld2420(device="serial0"))

    assert message == "presence.inputs[0].device: must be the absolute path of the serial port, such as /dev/serial0"


def test_the_ld2420_zone_accepts_both_ends_of_the_range_and_fractions() -> None:
    config = _ld2420_config(min_m=0, max_m=11.2)
    assert (config.min_m, config.max_m) == (0, 11.2)

    config = _ld2420_config(min_m=11, max_m=11.2)
    assert (config.min_m, config.max_m) == (11, 11.2)

    assert _ld2420_config(min_m=1, max_m=2).max_m == 2


@pytest.mark.parametrize("key", ["min_m", "max_m"])
@pytest.mark.parametrize("bad", [-0.1, 11.3, 20, "3", True, [1]])
def test_the_ld2420_zone_ends_are_checked_with_their_path(key: str, bad: Any) -> None:
    message = _refused(_ld2420(**{key: bad}))

    assert message == f"presence.inputs[0].{key}: must be a number of metres, 0 to 11.2"


def test_the_ld2420_zone_must_have_room_in_it() -> None:
    assert _refused(_ld2420(min_m=3, max_m=3)) == "presence.inputs[0].min_m: must be less than max_m (3)"
    assert _refused(_ld2420(min_m=4, max_m=3.5)) == "presence.inputs[0].min_m: must be less than max_m (3.5)"
    assert _refused(_ld2420(min_m=11.2)) == "presence.inputs[0].min_m: must be less than max_m (11.2)"


def test_ld2420_thresholds_are_optional_but_come_as_a_pair() -> None:
    assert _ld2420_config(thresholds=None).arrive is None

    both = _ld2420_config(thresholds={"arrive": GATES_16, "stay": GATES_16})
    assert both.arrive == both.stay == tuple(GATES_16)

    assert _refused(_ld2420(thresholds={"arrive": GATES_16})).startswith(
        "presence.inputs[0].thresholds.stay: is required"
    )
    assert _refused(_ld2420(thresholds={"stay": GATES_16})).startswith(
        "presence.inputs[0].thresholds.arrive: is required"
    )


def test_ld2420_thresholds_refuse_unknown_keys_and_non_mappings() -> None:
    assert _refused(_ld2420(thresholds={"arrive": GATES_16, "stay": GATES_16, "move": 1})).startswith(
        "presence.inputs[0].thresholds.move: unknown key"
    )
    assert _refused(_ld2420(thresholds=[1, 2])) == "presence.inputs[0].thresholds: must be a mapping of settings"


@pytest.mark.parametrize("bad", [[1] * 15, [1] * 17, [], 250, "250", {"0": 1}])
def test_ld2420_thresholds_must_be_a_list_of_sixteen(bad: Any) -> None:
    message = _refused(_ld2420(thresholds={"arrive": bad, "stay": GATES_16}))

    assert message == "presence.inputs[0].thresholds.arrive: must be a list of 16 whole numbers, 0 to 65535"


@pytest.mark.parametrize("bad", [-1, 65536, 1.5, "250", True, None])
def test_each_ld2420_threshold_is_checked_with_its_gate(bad: Any) -> None:
    levels = [100] * 16
    levels[5] = bad

    message = _refused(_ld2420(thresholds={"arrive": GATES_16, "stay": levels}))

    assert message == "presence.inputs[0].thresholds.stay[5]: must be a whole number, 0 to 65535"


def test_ld2420_thresholds_accept_both_ends_of_their_range() -> None:
    config = _ld2420_config(thresholds={"arrive": [65535] * 16, "stay": [0] * 16})

    assert config.arrive == (65535,) * 16
    assert config.stay == (0,) * 16


def test_ld2420_stay_may_equal_arrive_but_not_exceed_it() -> None:
    assert _ld2420_config(thresholds={"arrive": GATES_16, "stay": GATES_16}).stay == tuple(GATES_16)

    stay = [250] * 16
    arrive = [250] * 16
    arrive[3] = 249
    message = _refused(_ld2420(thresholds={"arrive": arrive, "stay": stay}))

    assert message == "presence.inputs[0].thresholds.stay[3]: must not be more than arrive[3] (249)"


def test_an_ld2420_input_refuses_keys_that_belong_to_other_types() -> None:
    with_pin = _refused(_ld2420(pin=4))
    gpio_with_zone = _refused(_with_inputs({"id": "a", "type": "gpio", "min_m": 1}))
    ld2410_with_zone = _refused(_with_inputs({"id": "a", "type": "ld2410_uart", "thresholds": {}}))

    assert with_pin.startswith("presence.inputs[0].pin: unknown key")
    assert "allowed here: id, type, hold_ms, device, baud, min_m, max_m, thresholds" in with_pin
    assert gpio_with_zone.startswith("presence.inputs[0].min_m: unknown key")
    assert ld2410_with_zone.startswith("presence.inputs[0].thresholds: unknown key")


def test_the_ld2420_has_no_keys_for_what_comes_later() -> None:
    for key in ("distance_report_m",):
        assert _refused(_ld2420(**{key: 1})).startswith(f"presence.inputs[0].{key}: unknown key")


def test_an_ld2420_input_and_an_ld2410_input_may_not_share_a_device() -> None:
    both = _with_inputs({"id": "a", "type": "ld2410_uart"}, {"id": "b", "type": "ld2420_uart"})
    twice = _with_inputs({"id": "a", "type": "ld2420_uart"}, {"id": "b", "type": "ld2420_uart"})
    apart = _with_inputs(
        {"id": "a", "type": "ld2420_uart"}, {"id": "b", "type": "ld2420_uart", "device": "/dev/ttyUSB0"}
    )

    assert _refused(both) == "presence.inputs[1].device: /dev/serial0 is already used by presence.inputs[0]"
    assert _refused(twice) == "presence.inputs[1].device: /dev/serial0 is already used by presence.inputs[0]"
    assert [item.id for item in parse_config(apart).presence.inputs] == ["a", "b"]


def test_an_ld2420_input_may_use_the_buttons_pin_number_since_it_has_no_pin() -> None:
    data = {**_ld2420(), "sensors": {"button": True, "presence": True}}

    assert parse_config(data).presence.inputs[0].type == "ld2420_uart"


def test_the_ld2420_inputs_are_checked_even_when_the_sensor_is_off() -> None:
    data = {**_ld2420(min_m=5, max_m=1), "sensors": {"presence": False}}

    assert _refused(data).startswith("presence.inputs[0].min_m: ")


def test_the_ld2420_numbers_here_match_the_hardware_module() -> None:
    ld2420 = pytest.importorskip("wallcal_agent.hardware.ld2420")
    from wallcal_agent import config

    assert config.LD2420_GATES == ld2420.GATES
    assert abs(ld2420.RANGE_METRES - config.LD2420_RANGE_M) < 1e-9
    assert len(ld2420.FACTORY_ARRIVE) == len(ld2420.FACTORY_STAY) == config.LD2420_GATES


def test_the_example_file_documents_the_ld2420_input() -> None:
    text = EXAMPLE_PATH.read_text()
    # The block that has the radar's own settings, with or without presence.distance_report_m above the inputs.
    found = re.search(
        r"# presence:\n(#   distance_report_m:[^\n]*\n)?#   inputs:\n"
        r"#     - id: radar\n#       type: ld2420_uart\n#       device:",
        text,
    )
    assert found is not None
    start = found.start()
    lines = []
    for line in text[start:].splitlines():
        if not line.startswith("#"):
            break
        lines.append(line[2:])
    data = yaml.safe_load("\n".join(lines))

    item = parse_config({**minimal(), "presence": data["presence"]}).presence.inputs[0]
    assert item.type == "ld2420_uart"
    assert (item.ld2420.device, item.ld2420.baud, item.ld2420.min_m, item.ld2420.max_m) == (
        "/dev/serial0",
        None,
        0.3,
        3.5,
    )
    assert item.ld2420.arrive is not None and item.ld2420.stay is not None
    assert parse_config({**minimal(), "presence": data["presence"]}).presence.distance_report_m == 0.1


# presence.distance_report_m and the reserved input ids


def test_distance_report_m_defaults_to_a_tenth_of_a_metre_in_both_forms() -> None:
    assert parse_config(minimal()).presence.distance_report_m == 0.1
    assert parse_config(_ld2420()).presence.distance_report_m == 0.1
    assert PresenceConfig().distance_report_m == 0.1


def _radar_with(distance_report_m: Any) -> dict[str, Any]:
    return _with_inputs({"id": "radar", "type": "ld2420_uart"}, distance_report_m=distance_report_m)


@pytest.mark.parametrize("value", [0.05, 0.1, 1, 0.5, 11.2])
def test_distance_report_m_is_read_in_the_inputs_form_and_the_old_form(value: float) -> None:
    assert parse_config(_radar_with(value)).presence.distance_report_m == value
    assert parse_config(with_change(["presence", "distance_report_m"], value)).presence.distance_report_m == value


@pytest.mark.parametrize("bad", [0, -0.1, 11.3, "0.1", True, float("nan"), float("inf")])
def test_a_bad_distance_report_m_is_refused_with_its_path(bad: Any) -> None:
    message = "presence.distance_report_m: must be a number of metres, more than 0 and at most 11.2"
    assert _refused(_radar_with(bad)) == message
    assert _refused(with_change(["presence", "distance_report_m"], bad)) == message


@pytest.mark.parametrize("reserved", ["detail", "distance", "people"])
def test_an_input_cannot_have_the_id_of_a_presence_topic(reserved: str) -> None:
    message = _refused(_with_inputs({"id": "a", "type": "gpio"}, {"id": reserved, "type": "gpio", "pin": 5}))
    assert message.startswith(f"presence.inputs[1].id: {reserved} is the name of a presence topic")
    assert f"pi/presence/{reserved}" in message


def test_ids_that_only_look_like_a_presence_topic_are_fine() -> None:
    config = parse_config(_with_inputs({"id": "details", "type": "gpio"}, {"id": "Distance", "type": "gpio", "pin": 5}))
    assert [item.id for item in config.presence.inputs] == ["details", "Distance"]


# The mqtt input


def _mqtt(**settings: Any) -> dict[str, Any]:
    return _with_inputs({"id": "hall_pir", "type": "mqtt", "topic": "zigbee2mqtt/hall_motion", **settings})


def _mqtt_item(**settings: Any) -> PresenceInputConfig:
    return parse_config(_mqtt(**settings)).presence.inputs[0]


def test_an_mqtt_input_gets_its_defaults() -> None:
    item = _mqtt_item()

    assert item.type == "mqtt"
    assert item.mqtt == MqttInputConfig(topic="zigbee2mqtt/hall_motion")
    assert item.mqtt.json_path is None
    assert item.mqtt.on == (True, "ON")
    assert item.mqtt.off == (False, "OFF")
    assert item.mqtt.stale_after_s is None
    assert item.hold_ms == 500
    assert item.effective_roles() == ("trigger", "hold")
    assert item.weight is None
    assert item.where() == "zigbee2mqtt/hall_motion (MQTT)"


def test_an_mqtt_input_reads_all_its_settings() -> None:
    item = _mqtt_item(
        json_path="state.motion",
        on=["detected", 1, 2.5, True],
        off=["clear", 0],
        stale_after_s=600,
        hold_ms=0,
        roles=["trigger"],
        weight=0.3,
        decay_s=2,
    )

    assert item.mqtt.json_path == ("state", "motion")
    assert item.mqtt.on == ("detected", 1, 2.5, True)
    assert item.mqtt.off == ("clear", 0)
    assert item.mqtt.stale_after_s == 600
    assert (item.hold_ms, item.roles, item.weight, item.decay_s) == (0, ("trigger",), 0.3, 2)


def test_an_mqtt_input_may_sit_beside_a_radar() -> None:
    data = _with_inputs(
        {"id": "radar", "type": "ld2420_uart"}, {"id": "hall_pir", "type": "mqtt", "topic": "zigbee2mqtt/hall"}
    )

    assert [item.type for item in parse_config(data).presence.inputs] == ["ld2420_uart", "mqtt"]


def test_an_mqtt_input_needs_a_topic() -> None:
    data = _with_inputs({"id": "hall_pir", "type": "mqtt"})

    assert _refused(data).startswith("presence.inputs[0].topic: is required")


@pytest.mark.parametrize("bad", [5, True, ["a"]])
def test_an_mqtt_topic_must_be_text(bad: Any) -> None:
    assert _refused(_mqtt(topic=bad)).startswith("presence.inputs[0].topic: must be text")


@pytest.mark.parametrize(
    ("topic", "message"),
    [
        ("", "must not be empty"),
        ("a/" + "b" * 255, "must be at most 256 characters"),
        ("zigbee2mqtt/+", "must be one topic, with no + or # wildcards"),
        ("zigbee2mqtt/#", "must be one topic, with no + or # wildcards"),
        ("#", "must be one topic, with no + or # wildcards"),
        ("$SYS/broker/uptime", "must not start with $"),
        ("zigbee2mqtt/a\0b", "must not contain a NUL character"),
    ],
)
def test_an_mqtt_topic_that_cannot_be_read_is_refused(topic: str, message: str) -> None:
    assert _refused(_mqtt(topic=topic)).startswith(f"presence.inputs[0].topic: {message}")


def test_an_mqtt_topic_of_the_longest_allowed_length_is_fine() -> None:
    topic = "a" * 256

    assert _mqtt_item(topic=topic).mqtt.topic == topic


@pytest.mark.parametrize(
    "topic",
    [
        "wallcal/hallway/pi",
        "wallcal/hallway/pi/presence",
        "wallcal/hallway/pi/presence/radar",
        "wallcal/hallway/pi/screen/set",
        "wallcal/hallway/availability",
        "homeassistant/status",
        "homeassistant/binary_sensor/wallcal_pi_hallway/presence/config",
        "homeassistant/sensor/wallcal_pi_hallway/uptime/config",
    ],
)
def test_an_mqtt_input_may_not_read_the_agents_own_topics(topic: str) -> None:
    message = _refused(_mqtt(topic=topic))

    assert message.startswith(f"presence.inputs[0].topic: {topic} is ")
    assert message.endswith(", so it can't be read as a sensor")


def test_the_own_topic_error_reads_as_plain_english() -> None:
    assert _refused(_mqtt(topic="wallcal/hallway/pi/presence")) == (
        "presence.inputs[0].topic: wallcal/hallway/pi/presence is one of this agent's own topics, "
        "so it can't be read as a sensor"
    )


def test_the_app_availability_topic_comes_from_the_watched_list() -> None:
    from wallcal_agent import topics

    for name in topics.WATCHED:
        full = topics.topic_for("hallway", name)
        assert _refused(_mqtt(topic=full)).startswith(f"presence.inputs[0].topic: {full} is ")


@pytest.mark.parametrize(
    "topic",
    [
        "wallcal/kitchen/pi/presence",
        "wallcal/kitchen/availability",
        "wallcal/hallway/piano",
        "wallcal/hallway",
        "wallcal/hallway/availability/more",
        "wallcal/hallway/app/availability",
        "homeassistant/binary_sensor/wallcal_pi_kitchen/presence/config",
        "homeassistant/binary_sensor/other/wallcal_pi_hallway/config",
        "homeassistant/status/more",
        "homeassistant",
        "zigbee2mqtt/hall_motion",
    ],
)
def test_other_displays_and_lookalike_topics_may_be_read(topic: str) -> None:
    assert _mqtt_item(topic=topic).mqtt.topic == topic


def test_the_own_topic_check_follows_the_discovery_prefix() -> None:
    data = _mqtt(topic="ha/binary_sensor/wallcal_pi_hallway/presence/config")
    data["mqtt"]["discovery_prefix"] = "ha"
    assert "discovery topics" in _refused(data)

    data = _mqtt(topic="ha/status")
    data["mqtt"]["discovery_prefix"] = "ha"
    assert "announces itself" in _refused(data)

    # With another prefix, these are no longer the agent's.
    data = _mqtt(topic="homeassistant/status")
    data["mqtt"]["discovery_prefix"] = "ha"
    assert parse_config(data).presence.inputs[0].mqtt.topic == "homeassistant/status"


def test_the_own_topic_check_uses_this_displays_id() -> None:
    data = _mqtt(topic="wallcal/kitchen/pi/presence")
    data["display_id"] = "kitchen"

    assert "one of this agent's own topics" in _refused(data)


def test_the_own_topic_check_runs_even_when_the_sensor_is_off() -> None:
    data = _mqtt(topic="wallcal/hallway/pi/presence")
    data["sensors"] = {"presence": False}

    assert _refused(data).startswith("presence.inputs[0].topic: ")


def test_other_input_types_are_not_held_to_the_topic_checks() -> None:
    assert parse_config(_with_inputs({"id": "radar", "type": "ld2420_uart"})).presence.inputs[0].id == "radar"


@pytest.mark.parametrize(
    ("path", "expected"),
    [("occupancy", ("occupancy",)), ("a.b", ("a", "b")), (".".join("abcdefgh"), tuple("abcdefgh"))],
)
def test_json_path_is_split_at_the_dots(path: str, expected: tuple[str, ...]) -> None:
    assert _mqtt_item(json_path=path).mqtt.json_path == expected


@pytest.mark.parametrize("bad", ["", ".", "a.", ".a", "a..b", ".".join("abcdefghi")])
def test_a_bad_json_path_is_refused(bad: str) -> None:
    assert _refused(_mqtt(json_path=bad)).startswith("presence.inputs[0].json_path: must be 1 to 8 field names")


@pytest.mark.parametrize("bad", [5, True, ["a"]])
def test_json_path_must_be_text(bad: Any) -> None:
    assert _refused(_mqtt(json_path=bad)).startswith("presence.inputs[0].json_path: must be text")


def test_a_null_json_path_is_the_same_as_leaving_it_out() -> None:
    assert _mqtt_item(json_path=None).mqtt.json_path is None


def test_on_and_off_take_text_bools_and_numbers() -> None:
    item = _mqtt_item(on=["motion", "x" * 64, 1, 2.5, -1, True], off=["clear", 0, False])

    assert item.mqtt.on == ("motion", "x" * 64, 1, 2.5, -1, True)
    assert item.mqtt.off == ("clear", 0, False)


@pytest.mark.parametrize("key", ["on", "off"])
@pytest.mark.parametrize("bad", ["ON", True, 1, {"a": 1}, [], list(range(17))])
def test_on_and_off_must_be_a_list_of_1_to_16_values(key: str, bad: Any) -> None:
    message = _refused(_mqtt(**{key: bad}))

    assert message == f"presence.inputs[0].{key}: must be a list of 1 to 16 values (text, true, false or numbers)"


def test_on_and_off_may_hold_sixteen_values() -> None:
    assert len(_mqtt_item(on=[f"v{n}" for n in range(16)]).mqtt.on) == 16


@pytest.mark.parametrize("key", ["on", "off"])
@pytest.mark.parametrize(
    ("bad", "message"),
    [
        (None, "must be text, true, false or a number"),
        ("", "text must be 1 to 64 characters"),
        ("x" * 65, "text must be 1 to 64 characters"),
        ({"a": 1}, "must be text, true, false or a number"),
        (["a"], "must be text, true, false or a number"),
        (float("nan"), "must be a finite number"),
        (float("inf"), "must be a finite number"),
        (float("-inf"), "must be a finite number"),
    ],
)
def test_each_on_and_off_value_is_checked_with_its_place(key: str, bad: Any, message: str) -> None:
    assert _refused(_mqtt(**{key: ["good-value", bad]})) == f"presence.inputs[0].{key}[1]: {message}"


@pytest.mark.parametrize("key", ["on", "off"])
@pytest.mark.parametrize("values", [["ON", "ON"], [1, 1.0], [True, "x", True], [0, 0.0]])
def test_a_value_may_not_repeat_within_a_list(key: str, values: list[Any]) -> None:
    message = _refused(_mqtt(**{key: values}))

    assert message.startswith(f"presence.inputs[0].{key}[")
    assert message.endswith("is listed twice")


def test_true_and_1_are_different_values_in_a_list() -> None:
    assert _mqtt_item(on=[True, 1]).mqtt.on == (True, 1)
    assert _mqtt_item(on=["ON", "on", "On"]).mqtt.on == ("ON", "on", "On")


@pytest.mark.parametrize(
    ("on", "off", "shown"),
    [
        (["ON"], ["OFF", "ON"], '"ON"'),
        ([True, "ON"], [False, True], "true"),
        ([1], [0, 1.0], "1.0"),
        (["ON", 2], [2.0], "2.0"),
    ],
)
def test_no_value_may_be_in_both_on_and_off(on: list[Any], off: list[Any], shown: str) -> None:
    message = _refused(_mqtt(on=on, off=off))

    assert message == f"presence.inputs[0].off[{len(off) - 1}]: {shown} is also in presence.inputs[0].on"


def test_a_custom_list_clashes_with_the_other_lists_default() -> None:
    assert _refused(_mqtt(off=["ON"])) == 'presence.inputs[0].off[0]: "ON" is also in presence.inputs[0].on'
    assert _refused(_mqtt(on=[False])) == "presence.inputs[0].off[0]: false is also in presence.inputs[0].on"


def test_true_and_1_are_not_the_same_across_the_two_lists() -> None:
    item = _mqtt_item(on=[1], off=[False, "OFF"])

    assert item.mqtt.on == (1,)


@pytest.mark.parametrize("value", [1, 60, 600, 86400, 1.5, 86399.9])
def test_stale_after_s_accepts_its_range(value: float) -> None:
    assert _mqtt_item(stale_after_s=value).mqtt.stale_after_s == value


@pytest.mark.parametrize("bad", [0, 0.9, -1, 86401, float("nan"), float("inf"), "600", True, [1]])
def test_a_bad_stale_after_s_is_refused(bad: Any) -> None:
    assert _refused(_mqtt(stale_after_s=bad)) == (
        "presence.inputs[0].stale_after_s: must be a number of seconds, 1 to 86400"
    )


def test_a_null_stale_after_s_is_the_same_as_leaving_it_out() -> None:
    assert _mqtt_item(stale_after_s=None).mqtt.stale_after_s is None


@pytest.mark.parametrize("key", ["pin", "device", "baud", "min_m", "thresholds", "trust_within_m", "uart"])
def test_an_mqtt_input_refuses_keys_that_belong_to_other_types(key: str) -> None:
    assert _refused(_mqtt(**{key: 1})).startswith(f"presence.inputs[0].{key}: unknown key")


@pytest.mark.parametrize("key", ["topic", "json_path", "on", "off", "stale_after_s"])
def test_other_input_types_refuse_the_mqtt_keys(key: str) -> None:
    for item in (
        {"id": "a", "type": "gpio"},
        {"id": "a", "type": "ld2410_uart"},
        {"id": "a", "type": "ld2420_uart"},
    ):
        assert _refused(_with_inputs({**item, key: "x"})).startswith(f"presence.inputs[0].{key}: unknown key")


def test_the_mqtt_roles_weight_and_decay_are_checked_like_every_input() -> None:
    assert _refused(_mqtt(roles=["watch"])).startswith("presence.inputs[0].roles[0]: must be one of")
    assert _refused(_mqtt(weight=11)) == "presence.inputs[0].weight: must be a number, 0 to 10"
    assert _refused(_mqtt(decay_s=601)).startswith("presence.inputs[0].decay_s: ")
    assert _refused(_mqtt(hold_ms=10001)).startswith("presence.inputs[0].hold_ms: ")


def test_an_mqtt_input_works_in_the_fusion_modes() -> None:
    data = _with_inputs(
        {"id": "radar", "type": "ld2420_uart", "roles": ["trigger", "hold"]},
        {"id": "hall_pir", "type": "mqtt", "topic": "zigbee2mqtt/hall", "roles": ["confirm"]},
        fusion={"mode": "confirm"},
    )

    assert parse_config(data).presence.fusion.mode == "confirm"


def test_two_mqtt_inputs_may_not_read_the_same_topic_and_field() -> None:
    first = {"id": "one", "type": "mqtt", "topic": "z2m/hall", "json_path": "occupancy"}
    second = {"id": "two", "type": "mqtt", "topic": "z2m/hall", "json_path": "occupancy"}
    message = _refused(_with_inputs(first, second))

    assert message.startswith("presence.inputs[1].topic: z2m/hall is already read by presence.inputs[0]")
    assert "json_path" in message


def test_two_plain_mqtt_inputs_on_one_topic_are_refused() -> None:
    message = _refused(
        _with_inputs(
            {"id": "one", "type": "mqtt", "topic": "z2m/hall"}, {"id": "two", "type": "mqtt", "topic": "z2m/hall"}
        )
    )

    assert message.startswith("presence.inputs[1].topic: z2m/hall is already read by presence.inputs[0]")


def test_one_topic_may_be_read_for_two_different_fields_or_plain_and_field() -> None:
    fields = _with_inputs(
        {"id": "one", "type": "mqtt", "topic": "z2m/hall", "json_path": "occupancy"},
        {"id": "two", "type": "mqtt", "topic": "z2m/hall", "json_path": "presence"},
        {"id": "three", "type": "mqtt", "topic": "z2m/hall"},
    )

    assert [item.id for item in parse_config(fields).presence.inputs] == ["one", "two", "three"]


def test_mqtt_inputs_do_not_count_as_pins_or_serial_ports() -> None:
    data = _with_inputs(
        {"id": "pir", "type": "mqtt", "topic": "z2m/a"},
        {"id": "pir2", "type": "mqtt", "topic": "z2m/b"},
        {"id": "radar", "type": "ld2410_uart"},
        {"id": "door", "type": "gpio", "pin": 22},
    )
    data["sensors"] = {"button": True, "presence": True}

    assert len(parse_config(data).presence.inputs) == 4


def test_an_mqtt_input_may_not_use_the_old_presence_form_keys() -> None:
    data = _mqtt()
    data["presence"]["pin"] = 22

    assert _refused(data).startswith("presence.pin: can't be used with presence.inputs")


def test_the_mqtt_inputs_are_checked_even_when_the_sensor_is_off() -> None:
    data = _mqtt(stale_after_s=0)
    data["sensors"] = {"presence": False}

    assert _refused(data).startswith("presence.inputs[0].stale_after_s: ")


def test_configs_from_before_the_mqtt_input_still_parse() -> None:
    old = _with_inputs({"id": "radar", "type": "ld2420_uart"}, {"id": "door", "type": "gpio", "pin": 22})
    config = parse_config(old)

    assert [item.mqtt for item in config.presence.inputs] == [MqttInputConfig(), MqttInputConfig()]
    assert parse_config(minimal()).presence.effective_inputs()[0].mqtt == MqttInputConfig()
    assert parse_config(with_change(["presence", "source"], "uart")).presence.inputs == ()


def test_the_type_list_names_mqtt_when_a_type_is_wrong() -> None:
    message = _refused(_with_inputs({"id": "a", "type": "zigbee"}))

    assert message == "presence.inputs[0].type: must be one of gpio, ld2410_uart, ld2420_uart, mqtt, camera"


def _camera(**settings: Any) -> dict[str, Any]:
    return _with_inputs({"id": "camera", "type": "camera", **settings})


def _camera_item(**settings: Any) -> PresenceInputConfig:
    return parse_config(_camera(**settings)).presence.inputs[0]


def test_a_camera_input_gets_its_defaults() -> None:
    item = _camera_item()

    assert item.type == "camera"
    assert item.camera == CameraSettings()
    assert item.camera.device == "/dev/video0"
    assert (item.camera.dark_luma, item.camera.dark_lux) == (25.0, 3.0)
    assert item.camera.motion == CameraMotion(fps=5.0, idle_fps=2.0, learn_rate=0.05, min_area=0.005, min_frames=2)
    assert item.camera.motion.light_jump == 0.2
    assert item.camera.motion.mask == ()
    assert item.hold_ms == 500
    assert item.effective_roles() == ("trigger", "confirm", "hold")
    assert item.where() == "/dev/video0 (camera)"


def test_a_camera_input_reads_every_key() -> None:
    item = _camera_item(
        device="/dev/v4l/by-id/usb-Cam_One-video-index0",
        dark_luma=30,
        dark_lux=0.5,
        hold_ms=250,
        roles=["trigger"],
        motion={
            "fps": 10,
            "idle_fps": 1.5,
            "learn_rate": 0.1,
            "min_area": 0.01,
            "min_frames": 3,
            "light_jump": 0.3,
            "mask": [[[0.7, 0], [1, 0], [1, 0.45], [0.7, 0.45]], [[0, 0.9], [0.5, 1], [0, 1]]],
        },
    )

    assert item.camera == CameraSettings(
        device="/dev/v4l/by-id/usb-Cam_One-video-index0",
        dark_luma=30,
        dark_lux=0.5,
        motion=CameraMotion(
            fps=10,
            idle_fps=1.5,
            learn_rate=0.1,
            min_area=0.01,
            min_frames=3,
            light_jump=0.3,
            mask=(((0.7, 0.0), (1.0, 0.0), (1.0, 0.45), (0.7, 0.45)), ((0.0, 0.9), (0.5, 1.0), (0.0, 1.0))),
        ),
    )
    assert item.hold_ms == 250 and item.roles == ("trigger",)
    assert item.where() == "/dev/v4l/by-id/usb-Cam_One-video-index0 (camera)"


def test_a_camera_that_loads_always_encodes() -> None:
    item = _camera_item(motion={"mask": [[[0, 0], [1, 0], [1, 1]]]})

    assert decode_settings(encode_settings(item.camera)) == item.camera


def test_a_camera_input_may_sit_beside_a_radar_and_a_pir() -> None:
    data = _with_inputs(
        {"id": "radar", "type": "ld2420_uart"},
        {"id": "camera", "type": "camera"},
        {"id": "hall_pir", "type": "mqtt", "topic": "zigbee2mqtt/hall"},
    )

    assert [item.type for item in parse_config(data).presence.inputs] == ["ld2420_uart", "camera", "mqtt"]


def test_a_camera_does_not_estimate_the_light_unless_it_says_so() -> None:
    assert _camera_item().camera_light is None
    assert _camera_item(light=False).camera_light is None
    assert _camera_item(light=None).camera_light is None


def test_a_camera_reads_its_light_settings() -> None:
    assert _camera_item(light=True).camera_light == CameraLight()
    assert _camera_item(light={}).camera_light == CameraLight()
    assert _camera_item(light={"scale": 1.5, "gain_unity": 32}).camera_light == CameraLight(scale=1.5, gain_unity=32.0)


def test_bad_camera_light_settings_are_refused() -> None:
    assert _refused(_camera(light={"scale": 0})) == "presence.inputs[0].light.scale: must be a number, 0.001 to 1000"
    assert _refused(_camera(light={"gain_unity": -1})).startswith("presence.inputs[0].light.gain_unity: must be")
    assert "unknown" in _refused(_camera(light={"offset": 3}))
    assert _refused(_camera(light="yes")).startswith("presence.inputs[0].light")


def test_the_room_light_comes_from_the_camera_or_the_sensor_not_both() -> None:
    data = _camera(light=True)
    data["sensors"] = {**data.get("sensors", {}), "light": True}
    assert "the light sensor is on (sensors.light)" in _refused(data)


def test_a_camera_has_no_off_hours_unless_it_says_so() -> None:
    assert _camera_item().off_hours is None


def test_a_camera_reads_its_off_hours() -> None:
    item = _camera_item(off_hours={"from": "23:00", "to": "6:30"})

    assert item.off_hours == OffHours(start=23 * 60, end=6 * 60 + 30)
    assert item.off_hours is not None and item.off_hours.describe() == "23:00-06:30"


def test_off_hours_read_from_yaml_text() -> None:
    off_hours = yaml.safe_load('from: "22:00"\nto: "07:00"\n')

    assert _camera_item(off_hours=off_hours).off_hours == OffHours(22 * 60, 7 * 60)


def test_off_hours_given_as_unquoted_yaml_times_say_to_quote_them() -> None:
    # PyYAML reads an unquoted 23:00 as a base 60 number.
    data = yaml.safe_load("from: 23:00\nto: 06:30\n")
    assert isinstance(data["from"], int)

    message = _refused(_camera(off_hours=data))

    assert message == 'presence.inputs[0].off_hours.from: must be text, so put the time in quotes, such as "23:00"'
    assert _refused(_camera(off_hours={"from": "23:00", "to": 390})).startswith(
        'presence.inputs[0].off_hours.to: must be text, so put the time in quotes, such as "23:00"'
    )


@pytest.mark.parametrize("text", ["25:00", "7", "7:5", "noon", "23:60", ""])
def test_off_hours_times_must_be_clock_times(text: str) -> None:
    message = _refused(_camera(off_hours={"from": text, "to": "06:30"}))

    assert message.startswith("presence.inputs[0].off_hours.from: must be a time of day")


def test_off_hours_needs_both_times() -> None:
    assert _refused(_camera(off_hours={"from": "23:00"})) == "presence.inputs[0].off_hours.to: is required"
    assert _refused(_camera(off_hours={"to": "06:30"})) == "presence.inputs[0].off_hours.from: is required"
    assert _refused(_camera(off_hours={})) == "presence.inputs[0].off_hours.from: is required"


def test_off_hours_refuses_unknown_keys_and_a_non_mapping() -> None:
    assert _refused(_camera(off_hours={"from": "23:00", "to": "06:30", "until": "07:00"})).startswith(
        "presence.inputs[0].off_hours.until: unknown key"
    )
    assert _refused(_camera(off_hours="23:00-06:30")) == "presence.inputs[0].off_hours: must be a mapping of settings"


def test_off_hours_from_and_to_must_differ() -> None:
    message = _refused(_camera(off_hours={"from": "23:00", "to": "23:00"}))

    assert message.startswith("presence.inputs[0].off_hours: from and to must be different times")


def test_off_hours_belong_to_the_camera_only() -> None:
    message = _refused(
        _with_inputs({"id": "radar", "type": "ld2420_uart", "off_hours": {"from": "1:00", "to": "2:00"}})
    )

    assert message.startswith("presence.inputs[0].off_hours: unknown key")


def test_a_second_camera_input_is_refused() -> None:
    data = _with_inputs({"id": "a", "type": "camera"}, {"id": "b", "type": "camera", "device": "/dev/video2"})

    message = _refused(data)

    assert message.startswith("presence.inputs[1].type: camera is already presence.inputs[0]")
    assert "only one camera input" in message


def test_a_camera_may_not_share_its_device_with_a_serial_input() -> None:
    data = _with_inputs(
        {"id": "radar", "type": "ld2420_uart", "device": "/dev/video0"}, {"id": "camera", "type": "camera"}
    )

    assert _refused(data) == "presence.inputs[1].device: /dev/video0 is already used by presence.inputs[0]"


@pytest.mark.parametrize(
    "device",
    ["video0", "dev/video0", "/tmp/video0", "/dev/", "/dev/video0/", "/devices/video0", "", "/dev/" + "v" * 300],
)
def test_a_camera_device_must_be_a_path_under_dev(device: str) -> None:
    assert _refused(_camera(device=device)).startswith(
        "presence.inputs[0].device: must be the absolute path of a video"
    )


def test_a_camera_device_must_be_text() -> None:
    assert _refused(_camera(device=0)).startswith("presence.inputs[0].device: must be text")


@pytest.mark.parametrize(
    ("settings", "path"),
    [
        ({"dark_luma": -1}, "dark_luma: must be a brightness, 0 to 255"),
        ({"dark_luma": 256}, "dark_luma: must be a brightness, 0 to 255"),
        ({"dark_luma": "dark"}, "dark_luma: must be a brightness, 0 to 255"),
        ({"dark_luma": True}, "dark_luma: must be a brightness, 0 to 255"),
        ({"dark_luma": float("nan")}, "dark_luma: must be a brightness, 0 to 255"),
        ({"dark_lux": -0.1}, "dark_lux: must be a number of lux, 0 to 100000"),
        ({"dark_lux": 100001}, "dark_lux: must be a number of lux, 0 to 100000"),
        ({"screen_settle_s": -1}, "screen_settle_s: must be a number of seconds, 0 to 60"),
        ({"pause_when_ignored": "yes"}, "pause_when_ignored: must be true or false"),
        ({"screen_settle_s": 61}, "screen_settle_s: must be a number of seconds, 0 to 60"),
        ({"motion": {"fps": 0}}, "motion.fps: must be a number of frames a second, 0.2 to 30"),
        ({"motion": {"fps": 31}}, "motion.fps: must be a number of frames a second, 0.2 to 30"),
        (
            {"motion": {"idle_fps": 0.1}},
            "motion.idle_fps: must be a number of frames a second, 0.2 to 30",
        ),
        ({"motion": {"fps": 2, "idle_fps": 3}}, "motion.idle_fps: must not be more than fps (2)"),
        ({"motion": {"learn_rate": 0}}, "motion.learn_rate: must be a share, 0.001 to 1"),
        ({"motion": {"learn_rate": 1.5}}, "motion.learn_rate: must be a share, 0.001 to 1"),
        ({"motion": {"min_area": -0.1}}, "motion.min_area: must be a share of the frame, 0 to 1"),
        ({"motion": {"min_area": 2}}, "motion.min_area: must be a share of the frame, 0 to 1"),
        (
            {"motion": {"min_frames": 0}},
            "motion.min_frames: must be a whole number of frames, 1 to 100",
        ),
        (
            {"motion": {"min_frames": 101}},
            "motion.min_frames: must be a whole number of frames, 1 to 100",
        ),
        (
            {"motion": {"min_frames": 2.5}},
            "motion.min_frames: must be a whole number of frames, 1 to 100",
        ),
        (
            {"motion": {"min_frames": True}},
            "motion.min_frames: must be a whole number of frames, 1 to 100",
        ),
        ({"motion": {"light_jump": 0}}, "motion.light_jump: must be a share, 0.01 to 10"),
        ({"motion": {"light_jump": 11}}, "motion.light_jump: must be a share, 0.01 to 10"),
        ({"motion": 5}, "motion: must be a mapping of settings"),
        ({"motion": {"speed": 1}}, "motion.speed: unknown key (allowed here: fps, idle_fps, "),
        ({"colour": "red"}, "colour: unknown key (allowed here: id, type, hold_ms, device, "),
    ],
)
def test_each_camera_setting_is_checked_and_the_error_names_its_key(settings: dict[str, Any], path: str) -> None:
    assert _refused(_camera(**settings)).startswith("presence.inputs[0]." + path)


@pytest.mark.parametrize(
    ("mask", "message"),
    [
        ("all", "motion.mask: must be a list of at most 16 polygons"),
        ([[[0, 0]] * 3] * 17, "motion.mask: must be a list of at most 16 polygons"),
        ([5], "motion.mask[0]: must be a list of 3 to 64 [x, y] points"),
        ([[[0, 0], [1, 1]]], "motion.mask[0]: must be a list of 3 to 64 [x, y] points"),
        ([[[0, 0]] * 65], "motion.mask[0]: must be a list of 3 to 64 [x, y] points"),
        ([[[0, 0], [1, 0], 5]], "motion.mask[0][2]: must be [x, y]"),
        ([[[0, 0], [1, 0], [1]]], "motion.mask[0][2]: must be [x, y]"),
        ([[[0, 0], [1, 0], [1, 1, 1]]], "motion.mask[0][2]: must be [x, y]"),
        ([[[0, 0], [1, 0], [1.5, 1]]], "motion.mask[0][2]: x must be [x, y]"),
        ([[[0, 0], [1, 0], [1, -0.1]]], "motion.mask[0][2]: y must be [x, y]"),
        ([[[0, 0], [1, 0], ["a", 1]]], "motion.mask[0][2]: x must be [x, y]"),
        ([[[0, 0], [1, 0], [True, 1]]], "motion.mask[0][2]: x must be [x, y]"),
        (
            [[[0, 0], [1, 0], [1, 1]], [[0, 0], [1, 0], [2, 1]]],
            "motion.mask[1][2]: x must be [x, y]",
        ),
    ],
)
def test_a_mask_must_be_polygons_of_points_inside_the_frame(mask: Any, message: str) -> None:
    assert _refused(_camera(motion={"mask": mask})).startswith("presence.inputs[0]." + message)


def test_a_mask_of_the_most_polygons_and_points_is_fine() -> None:
    polygon = [[i / 100, 0.5] for i in range(64)]

    item = _camera_item(motion={"mask": [polygon] * 16})

    assert len(item.camera.motion.mask) == 16 and len(item.camera.motion.mask[0]) == 64


def test_an_empty_mask_and_no_motion_block_are_both_fine() -> None:
    assert _camera_item(motion={"mask": []}).camera.motion.mask == ()
    assert _camera_item(motion={}).camera == CameraSettings()


@pytest.mark.parametrize("key", ["topic", "pin", "baud", "min_m", "stale_after_s", "thresholds"])
def test_a_camera_refuses_keys_that_belong_to_other_types(key: str) -> None:
    assert _refused(_camera(**{key: 1})).startswith(f"presence.inputs[0].{key}: unknown key")


def test_a_camera_has_the_default_person_detector_unless_it_says_otherwise() -> None:
    item = _camera_item()

    assert item.camera.person == CameraPerson()
    assert item.camera.person.enabled is True
    assert item.camera.person.model == "/var/lib/wallcal-agent/models/person.onnx"
    assert (item.camera.person.model_format, item.camera.person.size, item.camera.person.runtime) == (
        "yolov8",
        320,
        "onnxruntime",
    )
    assert (item.camera.person.min_confidence, item.camera.person.max_per_minute) == (0.45, 30)
    assert (item.camera.person.active_interval_s, item.camera.person.still_interval_s) == (2.0, 15.0)
    assert _camera_item(person={}).camera.person == CameraPerson()
    assert _camera_item(person=None).camera.person == CameraPerson()


def test_a_camera_model_defaults_to_the_models_folder_and_the_config_wins(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("WALLCAL_MODELS_DIR", "/models")

    assert _camera_item().camera.person.model == "/models/person.onnx"
    assert _camera_item(person={}).camera.person.model == "/models/person.onnx"
    assert _camera_item(person={"model": "/srv/m.onnx"}).camera.person.model == "/srv/m.onnx"
    assert "such as /models/person.onnx" in _refused(_camera(person={"model": "person.onnx"}))


def test_a_camera_reads_every_person_key() -> None:
    item = _camera_item(
        person={
            "enabled": False,
            "model": "/srv/models/yolox_nano.onnx",
            "model_format": "yolox",
            "size": 416,
            "runtime": "opencv",
            "min_confidence": 0.6,
            "active_interval_s": 1,
            "still_interval_s": 20.5,
            "max_per_minute": 12,
        }
    )

    assert item.camera.person == CameraPerson(
        enabled=False,
        model="/srv/models/yolox_nano.onnx",
        model_format="yolox",
        size=416,
        runtime="opencv",
        min_confidence=0.6,
        active_interval_s=1,
        still_interval_s=20.5,
        max_per_minute=12,
    )
    assert decode_settings(encode_settings(item.camera)) == item.camera


def test_a_camera_with_a_person_block_still_encodes_with_the_rest_of_its_settings() -> None:
    item = _camera_item(motion={"fps": 4}, person={"size": 256})

    assert decode_settings(encode_settings(item.camera)) == item.camera
    assert item.camera.motion.fps == 4 and item.camera.person.size == 256


@pytest.mark.parametrize(
    ("person", "message"),
    [
        ({"enabled": "yes"}, "person.enabled: must be true or false"),
        ({"enabled": 1}, "person.enabled: must be true or false"),
        ({"model": 5}, "person.model: must be text"),
        ({"model": "person.onnx"}, "person.model: must be the absolute path of a model file"),
        ({"model": "/var/lib/wallcal-agent/models/"}, "person.model: must be the absolute path of a model file"),
        ({"model": "/" + "m" * 256}, "person.model: must be the absolute path of a model file"),
        ({"model": "/a\nb.onnx"}, "person.model: must be the absolute path of a model file"),
        ({"model_format": "yolov5"}, "person.model_format: must be one of yolov8, yolox"),
        ({"model_format": 8}, "person.model_format: must be text"),
        ({"runtime": "tflite"}, "person.runtime: must be one of onnxruntime, opencv"),
        ({"size": 100}, "person.size: must be a multiple of 32 pixels, 128 to 640"),
        ({"size": 330}, "person.size: must be a multiple of 32 pixels, 128 to 640"),
        ({"size": 672}, "person.size: must be a multiple of 32 pixels, 128 to 640"),
        ({"size": 320.0}, "person.size: must be a multiple of 32 pixels, 128 to 640"),
        ({"size": True}, "person.size: must be a multiple of 32 pixels, 128 to 640"),
        ({"min_confidence": 0.04}, "person.min_confidence: must be a score, 0.05 to 0.99"),
        ({"min_confidence": 1}, "person.min_confidence: must be a score, 0.05 to 0.99"),
        ({"min_confidence": "high"}, "person.min_confidence: must be a score, 0.05 to 0.99"),
        ({"min_confidence": float("nan")}, "person.min_confidence: must be a score, 0.05 to 0.99"),
        ({"active_interval_s": 0.4}, "person.active_interval_s: must be a number of seconds, 0.5 to 60"),
        ({"active_interval_s": 61}, "person.active_interval_s: must be a number of seconds, 0.5 to 60"),
        ({"still_interval_s": 0.9}, "person.still_interval_s: must be a number of seconds, 1 to 600"),
        ({"still_interval_s": 601}, "person.still_interval_s: must be a number of seconds, 1 to 600"),
        (
            {"active_interval_s": 10, "still_interval_s": 5},
            "person.active_interval_s: must not be more than still_interval_s (5)",
        ),
        ({"max_per_minute": 0}, "person.max_per_minute: must be a whole number of runs, 1 to 600"),
        ({"max_per_minute": 601}, "person.max_per_minute: must be a whole number of runs, 1 to 600"),
        ({"max_per_minute": 2.5}, "person.max_per_minute: must be a whole number of runs, 1 to 600"),
        ({"max_per_minute": True}, "person.max_per_minute: must be a whole number of runs, 1 to 600"),
        ({"speed": 1}, "person.speed: unknown key (allowed here: enabled, model, "),
    ],
)
def test_each_person_setting_is_checked_and_the_error_names_its_key(person: dict[str, Any], message: str) -> None:
    assert _refused(_camera(person=person)).startswith("presence.inputs[0]." + message)


def test_the_person_block_must_be_a_mapping() -> None:
    assert _refused(_camera(person=5)) == "presence.inputs[0].person: must be a mapping of settings"
    assert _refused(_camera(person=["yolov8"])) == "presence.inputs[0].person: must be a mapping of settings"


def test_the_person_settings_are_checked_even_when_person_detection_is_off() -> None:
    assert _refused(_camera(person={"enabled": False, "size": 100})).startswith("presence.inputs[0].person.size:")
    assert _camera_item(person={"enabled": False}).camera.person.enabled is False


def test_the_person_model_is_not_looked_for_by_the_agent() -> None:
    # The service reads it, in its sandbox; the agent has no business with the file, and a config can be checked
    # on a machine that has no model.
    assert _camera_item(person={"model": "/nonexistent/person.onnx"}).camera.person.model == "/nonexistent/person.onnx"


@pytest.mark.parametrize("key", ["dark_luma", "dark_lux", "screen_settle_s", "pause_when_ignored", "motion", "person"])
def test_other_input_types_refuse_the_camera_keys(key: str) -> None:
    data = _with_inputs({"id": "radar", "type": "ld2420_uart", key: 1})

    assert _refused(data).startswith(f"presence.inputs[0].{key}: unknown key")


def test_the_screens_settling_time_is_fifteen_seconds_unless_it_is_set() -> None:
    assert _camera_item().screen_settle_s == 15.0
    assert _camera_item(screen_settle_s=0).screen_settle_s == 0.0
    assert _camera_item(screen_settle_s=25).screen_settle_s == 25.0


def test_a_camera_is_closed_while_it_is_ignored_unless_that_is_turned_off() -> None:
    assert _camera_item().pause_when_ignored is True
    assert _camera_item(pause_when_ignored=False).pause_when_ignored is False


def test_a_camera_works_in_the_fusion_modes_and_has_its_default_roles() -> None:
    for mode in ("any", "confirm", "score"):
        data = _with_inputs({"id": "camera", "type": "camera"}, fusion={"mode": mode})
        assert parse_config(data).presence.fusion.mode == mode


def test_a_camera_is_checked_even_when_the_sensor_is_off() -> None:
    data = _camera(motion={"fps": 99})
    data["sensors"] = {"presence": False}

    assert _refused(data).startswith("presence.inputs[0].motion.fps")


def test_a_camera_may_not_use_the_old_presence_form_keys() -> None:
    data = {**minimal(), "presence": {"pin": 22, "inputs": [{"id": "camera", "type": "camera"}]}}

    assert _refused(data).startswith("presence.pin: can't be used with presence.inputs")


def test_the_example_file_documents_the_mqtt_input() -> None:
    text = EXAMPLE_PATH.read_text()
    found = re.search(
        r"# presence:\n#   inputs:\n#     - id: radar\n#       type: ld2420_uart\n#     - id: hall_pir\n", text
    )
    assert found is not None
    lines = []
    for line in text[found.start() :].splitlines():
        if not line.startswith("#"):
            break
        lines.append(line[2:])
    data = yaml.safe_load("\n".join(lines))

    radar, pir = parse_config({**minimal(), "presence": data["presence"]}).presence.inputs
    assert radar.type == "ld2420_uart"
    assert pir.mqtt == MqttInputConfig(
        topic="zigbee2mqtt/hall_motion",
        json_path=("occupancy",),
        on=(True, "ON"),
        off=(False, "OFF"),
        stale_after_s=600,
    )


def test_unquoted_on_and_off_keys_in_a_yaml_file_are_read_as_on_and_off(tmp_path: Path) -> None:
    # YAML 1.1 reads a bare `on:` as true and `off:` as false, which is how the example file and most people write them.
    path = tmp_path / "config.yaml"
    path.write_text(
        textwrap.dedent(
            """
            display_id: hallway
            mqtt: {host: broker.test}
            presence:
              inputs:
                - id: hall_pir
                  type: mqtt
                  topic: zigbee2mqtt/hall_motion
                  on: [detected, 1]
                  off: [clear, 0]
            """
        )
    )

    item = load_config(path).presence.inputs[0]

    assert (item.mqtt.on, item.mqtt.off) == (("detected", 1), ("clear", 0))


def test_a_bool_key_on_another_input_type_is_still_an_unknown_key() -> None:
    assert _refused(_with_inputs({"id": "a", "type": "gpio", True: [1]})).startswith(
        "presence.inputs[0].True: unknown key"
    )


def test_the_example_file_documents_the_camera_input() -> None:
    # Needs the camera input type, which the agent side of the same PR adds. Imports are local to keep the top alone.
    import dataclasses

    from wallcal_agent.vision.protocol import CameraMotion, CameraSettings

    text = EXAMPLE_PATH.read_text()
    found = re.search(
        r"# presence:\n#   inputs:\n#     - id: radar\n#       type: ld2420_uart\n#     - id: camera\n", text
    )
    assert found is not None
    lines = []
    for line in text[found.start() :].splitlines():
        if not line.startswith("#"):
            break
        lines.append(line[2:])
    data = yaml.safe_load("\n".join(lines))

    radar, camera = parse_config({**minimal(), "presence": data["presence"]}).presence.inputs
    assert radar.type == "ld2420_uart"
    assert camera.type == "camera"
    mask = (((0.7, 0.0), (1.0, 0.0), (1.0, 0.45), (0.7, 0.45)),)
    assert camera.camera == CameraSettings(motion=CameraMotion(mask=mask))
    # The example sets every key to its default, so leaving them out means the same (the sample mask apart).
    bare = {**minimal(), "presence": {"inputs": [{"id": "camera", "type": "camera"}]}}
    assert parse_config(bare).presence.inputs[0].camera == dataclasses.replace(
        camera.camera, motion=dataclasses.replace(camera.camera.motion, mask=())
    )
