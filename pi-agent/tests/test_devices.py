from dataclasses import replace
from pathlib import Path

import pytest

from wallcal_agent import cli, devices
from wallcal_agent.config import (
    Config,
    Ld2420Config,
    LightConfig,
    PresenceConfig,
    PresenceInputConfig,
    ScreenConfig,
    SensorsConfig,
    UartConfig,
)
from wallcal_agent.devices import config_devices

from .conftest import PASSWORD


def no_nodes(pattern: str) -> list[str]:
    return []


def nodes(*paths: str):
    def fake(pattern: str) -> list[str]:
        prefix = pattern.rstrip("*")
        return [path for path in paths if path.startswith(prefix)]

    return fake


def with_sensors(config: Config, **sensors: bool) -> Config:
    return replace(config, sensors=SensorsConfig(**sensors))


def test_a_config_with_no_sensors_and_the_black_screen_needs_no_devices(config: Config) -> None:
    assert config_devices(config, no_nodes) == []


def test_the_button_needs_every_gpio_chip(config: Config) -> None:
    result = config_devices(with_sensors(config, button=True), nodes("/dev/gpiochip4", "/dev/gpiochip0", "/dev/null"))

    assert result == ["/dev/gpiochip0", "/dev/gpiochip4"]


def test_gpio_falls_back_to_chip_0_when_none_exist(config: Config) -> None:
    assert config_devices(with_sensors(config, button=True), no_nodes) == ["/dev/gpiochip0"]


def test_a_legacy_gpio_presence_sensor_needs_gpio(config: Config) -> None:
    result = config_devices(with_sensors(config, presence=True), nodes("/dev/gpiochip0"))

    assert result == ["/dev/gpiochip0"]


def test_gpio_is_listed_once_for_the_button_and_presence_together(config: Config) -> None:
    result = config_devices(with_sensors(config, button=True, presence=True), nodes("/dev/gpiochip0", "/dev/gpiochip4"))

    assert result == ["/dev/gpiochip0", "/dev/gpiochip4"]


def test_a_legacy_uart_presence_sensor_needs_its_serial_port_and_no_gpio(config: Config) -> None:
    presence = PresenceConfig(source="uart", uart=UartConfig(device="/dev/ttyUSB0"))

    result = config_devices(replace(with_sensors(config, presence=True), presence=presence), nodes("/dev/gpiochip0"))

    assert result == ["/dev/ttyUSB0"]


def test_presence_inputs_list_their_serial_ports_and_gpio(config: Config) -> None:
    presence = PresenceConfig(
        inputs=(
            PresenceInputConfig(id="a", type="ld2410_uart", uart=UartConfig(device="/dev/serial0")),
            PresenceInputConfig(id="b", type="ld2420_uart", ld2420=Ld2420Config(device="/dev/ttyAMA0")),
            PresenceInputConfig(id="c", type="gpio", pin=22),
            PresenceInputConfig(id="d", type="ld2410_uart", uart=UartConfig(device="/dev/serial0")),
            PresenceInputConfig(id="e", type="mqtt"),
            PresenceInputConfig(id="f", type="camera"),
        )
    )

    result = config_devices(replace(with_sensors(config, presence=True), presence=presence), nodes("/dev/gpiochip0"))

    assert result == ["/dev/gpiochip0", "/dev/serial0", "/dev/ttyAMA0"]


def test_presence_settings_count_only_with_the_sensor_on(config: Config) -> None:
    presence = PresenceConfig(source="uart", uart=UartConfig(device="/dev/ttyUSB0"))

    assert config_devices(replace(config, presence=presence), no_nodes) == []


def test_the_light_sensor_needs_its_i2c_bus(config: Config) -> None:
    light = LightConfig(bus=3)

    assert config_devices(replace(with_sensors(config, light=True), light=light), no_nodes) == ["/dev/i2c-3"]
    assert config_devices(replace(config, light=light), no_nodes) == []


def test_the_cec_backend_needs_every_cec_node_or_cec0(config: Config) -> None:
    cec = replace(config, screen=ScreenConfig(backend="cec"))

    assert config_devices(cec, nodes("/dev/cec1", "/dev/cec0")) == ["/dev/cec0", "/dev/cec1"]
    assert config_devices(cec, no_nodes) == ["/dev/cec0"]


def test_other_backends_need_no_device(config: Config) -> None:
    assert config_devices(replace(config, screen=ScreenConfig(backend="output")), no_nodes) == []


def test_the_order_is_gpio_serial_light_then_cec(config: Config) -> None:
    full = replace(
        with_sensors(config, button=True, presence=True, light=True),
        presence=PresenceConfig(source="uart", uart=UartConfig(device="/dev/serial0")),
        screen=ScreenConfig(backend="cec"),
    )

    assert config_devices(full, no_nodes) == ["/dev/gpiochip0", "/dev/serial0", "/dev/i2c-1", "/dev/cec0"]


def test_the_default_glob_is_the_real_one(config: Config) -> None:
    # Whatever the machine has, the result is a list of strings that is the same each time.
    full = with_sensors(config, button=True)

    assert config_devices(full) == config_devices(full)


def test_main_prints_one_path_per_line_from_the_file_and_the_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    path = tmp_path / "agent.yaml"
    path.write_text("sensors:\n  light: true\nlight:\n  bus: 2\n")
    monkeypatch.setenv("WALLCAL_DISPLAY_ID", "hall")
    monkeypatch.setenv("WALLCAL_MQTT_HOST", "broker")
    monkeypatch.setenv("WALLCAL_SCREEN_BACKEND", "output")
    monkeypatch.setenv("WALLCAL_MQTT_USERNAME", "wallcal")
    monkeypatch.setenv("WALLCAL_MQTT_PASSWORD", PASSWORD)

    assert devices.main(["--config", str(path)]) == 0

    captured = capsys.readouterr()
    assert captured.out == "/dev/i2c-2\n"
    assert PASSWORD not in captured.out + captured.err


def test_main_reads_wallcal_config_by_default(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    path = tmp_path / "agent.yaml"
    path.write_text("display_id: hall\nmqtt:\n  host: broker\nsensors:\n  light: true\n")
    monkeypatch.setenv("WALLCAL_CONFIG", str(path))

    assert devices.main([]) == 0
    assert capsys.readouterr().out == "/dev/i2c-1\n"


def test_main_exits_2_on_a_bad_config_without_printing_a_secret(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    path = tmp_path / "agent.yaml"
    path.write_text("display_id: Not_OK\nmqtt:\n  host: broker\n")
    monkeypatch.setenv("WALLCAL_MQTT_PASSWORD", PASSWORD)

    assert devices.main(["--config", str(path)]) == 2

    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err.startswith(f"wallcal-agent: config {path}: display_id:")
    assert PASSWORD not in captured.err


def test_main_exits_2_for_a_missing_file(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert devices.main(["--config", str(tmp_path / "none.yaml")]) == 2
    assert "file not found" in capsys.readouterr().err


def test_the_cli_runs_devices(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert cli.main(["devices", "--config", str(tmp_path / "none.yaml")]) == 2
