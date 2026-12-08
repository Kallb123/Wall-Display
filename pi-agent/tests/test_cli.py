import json
import logging
import os
import re
import signal
import threading
import time
from pathlib import Path

import pytest

from wallcal_agent import __version__, cli
from wallcal_agent.presence_record import load_recording

from .conftest import PASSWORD, FakeMqttClient

CONFIG = f"""\
display_id: hallway
mqtt:
  host: broker.test
  username: wallcal
  password: {PASSWORD}
sensors:
  button: true
  presence: true
  light: true
"""


@pytest.fixture(autouse=True)
def heartbeat_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Keeps the heartbeat out of /run, and the machine's own WALLCAL_* settings out of the tests."""
    for name in [name for name in os.environ if name.startswith("WALLCAL_")]:
        monkeypatch.delenv(name)
    path = tmp_path / "run" / "heartbeat"
    path.parent.mkdir()
    monkeypatch.setenv("WALLCAL_HEARTBEAT_FILE", str(path))
    return path


@pytest.fixture
def config_file(tmp_path: Path) -> Path:
    path = tmp_path / "config.yaml"
    path.write_text(CONFIG)
    return path


@pytest.fixture
def fake_client(monkeypatch: pytest.MonkeyPatch) -> FakeMqttClient:
    client = FakeMqttClient()

    def factory(client_id: str) -> FakeMqttClient:
        client.client_id = client_id
        return client

    monkeypatch.setattr(cli, "default_client_factory", factory)
    return client


def test_version(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit) as exit_info:
        cli.main(["--version"])

    assert exit_info.value.code == 0
    assert capsys.readouterr().out.strip() == f"wallcal-agent {__version__}"


def test_help_lists_the_options(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit) as exit_info:
        cli.main(["--help"])

    # Joined again where the help broke a long word at its hyphen.
    out = re.sub(r"-\s*\n\s*", "-", capsys.readouterr().out)
    assert exit_info.value.code == 0
    for option in (
        "--config",
        "--fake-hardware",
        "--record-presence",
        "--log-level",
        "--version",
        "/etc/wallcal-agent/config.yaml",
    ):
        assert option in out


def test_a_bad_option_exits_2() -> None:
    with pytest.raises(SystemExit) as exit_info:
        cli.main(["--log-level", "LOUD"])

    assert exit_info.value.code == 2


def test_a_missing_config_exits_2_with_a_message(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    missing = tmp_path / "nope.yaml"

    assert cli.main(["--config", str(missing)]) == 2

    err = capsys.readouterr().err
    assert str(missing) in err
    assert "file not found" in err
    assert "Traceback" not in err


def test_a_bad_config_exits_2_naming_the_key(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    path = tmp_path / "config.yaml"
    path.write_text(f"display_id: hallway\nmqtt:\n  host: h\n  port: 99999\n  password: {PASSWORD}\n")

    assert cli.main(["--config", str(path), "--fake-hardware"]) == 2

    err = capsys.readouterr().err
    assert "mqtt.port: must be 1 to 65535" in err
    assert "Traceback" not in err
    assert PASSWORD not in err


def stop_soon(sig: signal.Signals) -> threading.Timer:
    """Sends this process a signal shortly, as systemd would, from another thread."""
    timer = threading.Timer(0.3, os.kill, args=(os.getpid(), sig))
    timer.start()
    return timer


@pytest.mark.parametrize("sig", [signal.SIGTERM, signal.SIGINT])
def test_runs_until_signalled_then_says_offline(
    config_file: Path, fake_client: FakeMqttClient, sig: signal.Signals, caplog: pytest.LogCaptureFixture
) -> None:
    before = signal.getsignal(sig)
    timer = threading.Timer(0.3, lambda: (fake_client.broker_accepts(), os.kill(os.getpid(), sig)))
    timer.start()
    caplog.set_level(logging.DEBUG)

    code = cli.main(["--config", str(config_file), "--fake-hardware"])
    timer.join()

    assert code == 0
    assert fake_client.connect_args == ("broker.test", 1883, 30)
    assert fake_client.publishes[-1].payload == "offline"
    assert fake_client.disconnected is True
    # The handlers main installed are put back, so it can be called again (and doesn't leak into other tests).
    assert signal.getsignal(sig) == before
    assert PASSWORD not in caplog.text


def test_fake_hardware_has_a_pretend_panel_that_obeys_requests(config_file: Path, fake_client: FakeMqttClient) -> None:
    state_topic = "wallcal/hallway/pi/screen/state"

    def states() -> list[str | None]:
        return [p.payload for p in list(fake_client.publishes) if p.topic == state_topic]

    def play_the_broker() -> None:
        deadline = time.monotonic() + 10
        wait = threading.Event()
        fake_client.broker_accepts()
        while states() != ["on"] and time.monotonic() < deadline:
            wait.wait(0.005)
        fake_client.message_arrives("wallcal/hallway/pi/screen/set", "off")
        while states() != ["on", "off"] and time.monotonic() < deadline:
            wait.wait(0.005)
        os.kill(os.getpid(), signal.SIGTERM)

    player = threading.Timer(0.2, play_the_broker)
    player.start()

    code = cli.main(["--config", str(config_file), "--fake-hardware"])
    player.join()

    assert code == 0
    assert states() == ["on", "off"]
    assert ("wallcal/hallway/pi/screen/set", 1) in fake_client.subscriptions


def test_every_sensor_is_built_so_switching_all_of_them_on_raises_no_warning(
    config_file: Path, fake_client: FakeMqttClient, caplog: pytest.LogCaptureFixture
) -> None:
    timer = stop_soon(signal.SIGTERM)
    caplog.set_level(logging.INFO)

    cli.main(["--config", str(config_file), "--fake-hardware"])
    timer.join()

    assert [r for r in caplog.records if r.levelno >= logging.WARNING] == []
    assert "not built yet" not in caplog.text
    for line in ("Watching the button on GPIO17", "Watching presence on GPIO27", "Reading the light sensor"):
        assert line in caplog.text


def test_a_button_on_its_own_raises_no_warning_and_is_announced_to_home_assistant(
    tmp_path: Path, fake_client: FakeMqttClient, caplog: pytest.LogCaptureFixture
) -> None:
    path = tmp_path / "config.yaml"
    path.write_text("display_id: hallway\nmqtt:\n  host: broker.test\nsensors:\n  button: true\n")
    timer = threading.Timer(0.3, lambda: (fake_client.broker_accepts(), os.kill(os.getpid(), signal.SIGTERM)))
    timer.start()
    caplog.set_level(logging.INFO)

    code = cli.main(["--config", str(path), "--fake-hardware"])
    timer.join()

    assert code == 0
    assert [r for r in caplog.records if r.levelno >= logging.WARNING] == []
    assert "Watching the button on GPIO17" in caplog.text
    event = next(p for p in fake_client.publishes if p.topic == "homeassistant/event/wallcal_pi_hallway/button/config")
    assert event.payload
    assert json.loads(event.payload)["name"] == "Button"


def test_presence_on_its_own_raises_no_warning_and_is_announced_to_home_assistant(
    tmp_path: Path, fake_client: FakeMqttClient, caplog: pytest.LogCaptureFixture
) -> None:
    path = tmp_path / "config.yaml"
    path.write_text(
        "display_id: hallway\nmqtt:\n  host: broker.test\nsensors:\n  presence: true\npresence:\n  hold_ms: 0\n"
    )
    presence_topic = "wallcal/hallway/pi/presence"

    def play_the_broker() -> None:
        deadline = time.monotonic() + 10
        # The fake sensor sees nobody once at start, and with no hold that is confirmed straight away.
        while "Presence: nobody" not in caplog.text and time.monotonic() < deadline:
            threading.Event().wait(0.005)
        fake_client.broker_accepts()
        os.kill(os.getpid(), signal.SIGTERM)

    player = threading.Timer(0.2, play_the_broker)
    player.start()
    caplog.set_level(logging.INFO)

    code = cli.main(["--config", str(path), "--fake-hardware"])
    player.join()

    assert code == 0
    assert [r for r in caplog.records if r.levelno >= logging.WARNING] == []
    assert "Watching presence on GPIO27" in caplog.text
    # The state confirmed before the broker was there is published, retained, when it connects.
    assert [(p.payload, p.retain) for p in fake_client.publishes if p.topic == presence_topic] == [("OFF", True)]
    entity = next(
        p for p in fake_client.publishes if p.topic == "homeassistant/binary_sensor/wallcal_pi_hallway/presence/config"
    )
    assert entity.payload
    assert json.loads(entity.payload)["name"] == "Presence"


def test_the_light_sensor_on_its_own_raises_no_warning_publishes_its_reading_and_is_announced_to_home_assistant(
    tmp_path: Path, fake_client: FakeMqttClient, caplog: pytest.LogCaptureFixture
) -> None:
    path = tmp_path / "config.yaml"
    path.write_text(
        "display_id: hallway\nmqtt:\n  host: broker.test\nsensors:\n  light: true\nlight:\n  sample_ms: 200\n"
    )
    light_topic = "wallcal/hallway/pi/illuminance"

    def readings() -> list[tuple[str | None, bool]]:
        return [(p.payload, p.retain) for p in list(fake_client.publishes) if p.topic == light_topic]

    def play_the_broker() -> None:
        fake_client.broker_accepts()
        deadline = time.monotonic() + 10
        # The fake sensor reads 150 lux every time, and the first reading after a connect is the one that is published.
        while not readings() and time.monotonic() < deadline:
            threading.Event().wait(0.005)
        os.kill(os.getpid(), signal.SIGTERM)

    player = threading.Timer(0.2, play_the_broker)
    player.start()
    caplog.set_level(logging.INFO)

    code = cli.main(["--config", str(path), "--fake-hardware"])
    player.join()

    assert code == 0
    assert [r for r in caplog.records if r.levelno >= logging.WARNING] == []
    assert "Reading the light sensor (VEML7700 at 0x10 on /dev/i2c-1)" in caplog.text
    # A reading is a measurement, so it is not retained.
    assert readings() == [("150", False)]
    entity = next(
        p for p in fake_client.publishes if p.topic == "homeassistant/sensor/wallcal_pi_hallway/illuminance/config"
    )
    assert entity.payload
    assert json.loads(entity.payload)["name"] == "Illuminance"


def test_a_bad_light_setting_exits_2_naming_the_key_even_with_the_sensor_off(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = tmp_path / "config.yaml"
    path.write_text("display_id: hallway\nmqtt:\n  host: h\nlight:\n  chip: bh1750\n  address: 0x10\n")

    assert cli.main(["--config", str(path), "--fake-hardware"]) == 2

    assert "light.address: must be 0x23 or 0x5c for the bh1750" in capsys.readouterr().err


def test_a_bad_presence_setting_exits_2_naming_the_key_even_with_the_sensor_off(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = tmp_path / "config.yaml"
    path.write_text("display_id: hallway\nmqtt:\n  host: h\npresence:\n  uart:\n    baud: 1200\n")

    assert cli.main(["--config", str(path), "--fake-hardware"]) == 2

    assert "presence.uart.baud: must be one of 9600" in capsys.readouterr().err


def test_a_shared_pin_exits_2_naming_presence_pin(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    path = tmp_path / "config.yaml"
    path.write_text(
        "display_id: hallway\nmqtt:\n  host: h\nsensors:\n  button: true\n  presence: true\npresence:\n  pin: 17\n"
    )

    assert cli.main(["--config", str(path), "--fake-hardware"]) == 2

    assert "presence.pin" in capsys.readouterr().err


def test_the_help_says_what_the_fake_hardware_has(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit):
        cli.main(["--help"])

    out = " ".join(capsys.readouterr().out.split())
    assert "presence sensor" in out
    assert "light sensor" in out


def test_a_bad_button_setting_exits_2_naming_the_key_even_with_the_button_off(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = tmp_path / "config.yaml"
    path.write_text("display_id: hallway\nmqtt:\n  host: h\nbutton:\n  long_press_ms: 50\n")

    assert cli.main(["--config", str(path), "--fake-hardware"]) == 2

    err = capsys.readouterr().err
    assert "button.long_press_ms: must be a whole number of milliseconds, 300 to 10000" in err


def test_python_dash_m_works(tmp_path: Path) -> None:
    import subprocess
    import sys

    result = subprocess.run(
        [sys.executable, "-m", "wallcal_agent", "--version"], capture_output=True, text=True, check=False, timeout=30
    )

    assert result.returncode == 0
    assert result.stdout.strip() == f"wallcal-agent {__version__}"


def test_calibrate_hands_the_rest_of_the_arguments_to_that_command(monkeypatch: pytest.MonkeyPatch) -> None:
    received: list[list[str]] = []

    def fake_main(argv: list[str]) -> int:
        received.append(argv)
        return 130

    monkeypatch.setattr(cli.calibrate, "main", fake_main)

    assert cli.main(["calibrate", "ld2420", "--input", "radar", "--seconds", "5"]) == 130
    assert received == [["ld2420", "--input", "radar", "--seconds", "5"]]


def test_calibrate_without_a_sensor_is_a_usage_error(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit) as exit_info:
        cli.main(["calibrate"])

    assert exit_info.value.code == 2
    assert "ld2420" in capsys.readouterr().err


def test_calibrate_only_counts_as_the_first_argument(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(cli.calibrate, "main", lambda argv: pytest.fail("calibrate must not run"))

    assert cli.main(["--config", "calibrate"]) == 2

    assert "file not found" in capsys.readouterr().err


def test_the_agent_help_mentions_the_calibrate_command(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit):
        cli.main(["--help"])

    assert "calibrate ld2420" in capsys.readouterr().out


def test_record_presence_writes_a_recording_that_reads_back_and_ends_with_a_stop(
    tmp_path: Path, fake_client: FakeMqttClient, caplog: pytest.LogCaptureFixture
) -> None:
    config = tmp_path / "config.yaml"
    config.write_text(
        "display_id: hallway\nmqtt:\n  host: broker.test\nsensors:\n  presence: true\npresence:\n  hold_ms: 0\n"
    )
    recording_path = tmp_path / "evening.jsonl"
    caplog.set_level(logging.INFO)

    def play_the_broker() -> None:
        deadline = time.monotonic() + 10
        while "Presence: nobody" not in caplog.text and time.monotonic() < deadline:
            threading.Event().wait(0.005)
        fake_client.broker_accepts()
        os.kill(os.getpid(), signal.SIGTERM)

    player = threading.Timer(0.2, play_the_broker)
    player.start()

    code = cli.main(["--config", str(config), "--fake-hardware", "--record-presence", str(recording_path)])
    player.join()

    assert code == 0
    assert f"Recording presence to {recording_path}" in caplog.text
    (segment,) = load_recording(recording_path).segments
    assert segment.source == f"wallcal-agent {__version__}"
    assert segment.stopped is True
    assert [(state.present) for state in segment.states] == [False]


def test_record_presence_adds_to_an_existing_file(
    tmp_path: Path, fake_client: FakeMqttClient, config_file: Path
) -> None:
    recording_path = tmp_path / "evening.jsonl"
    recording_path.write_text("")
    for _ in range(2):
        timer = threading.Timer(0.3, lambda: (fake_client.broker_accepts(), os.kill(os.getpid(), signal.SIGTERM)))
        timer.start()
        assert (
            cli.main(["--config", str(config_file), "--fake-hardware", "--record-presence", str(recording_path)]) == 0
        )
        timer.join()

    assert len(load_recording(recording_path).segments) == 2


def test_record_presence_to_a_path_that_cannot_be_written_exits_2_before_starting(
    tmp_path: Path, config_file: Path, fake_client: FakeMqttClient, capsys: pytest.CaptureFixture[str]
) -> None:
    path = tmp_path / "no-such-folder" / "evening.jsonl"

    code = cli.main(["--config", str(config_file), "--fake-hardware", "--record-presence", str(path)])

    assert code == 2
    assert f"wallcal-agent: can't record presence to {path}:" in capsys.readouterr().err
    assert fake_client.connect_args is None


def test_a_bad_config_does_not_create_the_recording(tmp_path: Path) -> None:
    recording_path = tmp_path / "evening.jsonl"

    code = cli.main(["--config", str(tmp_path / "missing.yaml"), "--record-presence", str(recording_path)])

    assert code == 2
    assert not recording_path.exists()


def read_heartbeat(path: Path) -> dict[str, object]:
    return json.loads(path.read_text())


def test_the_config_file_defaults_to_wallcal_config(
    config_file: Path, fake_client: FakeMqttClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("WALLCAL_CONFIG", str(config_file))
    timer = threading.Timer(0.3, lambda: (fake_client.broker_accepts(), os.kill(os.getpid(), signal.SIGTERM)))
    timer.start()

    assert cli.main(["--fake-hardware"]) == 0
    timer.join()

    assert fake_client.connect_args == ("broker.test", 1883, 30)


def test_an_empty_wallcal_config_is_ignored_and_the_option_wins(
    config_file: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("WALLCAL_CONFIG", "")

    assert cli.main(["--config", "/nonexistent/agent.yaml"]) == 2
    assert "/nonexistent/agent.yaml" in capsys.readouterr().err


def test_settings_from_the_environment_reach_the_agent_and_the_log_names_only_their_keys(
    tmp_path: Path, fake_client: FakeMqttClient, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setenv("WALLCAL_DISPLAY_ID", "kitchen")
    monkeypatch.setenv("WALLCAL_MQTT_HOST", "env-broker.test")
    monkeypatch.setenv("WALLCAL_MQTT_PORT", "1884")
    monkeypatch.setenv("WALLCAL_MQTT_USERNAME", "wallcal")
    monkeypatch.setenv("WALLCAL_MQTT_PASSWORD", PASSWORD)
    caplog.set_level(logging.DEBUG)
    timer = threading.Timer(0.3, lambda: (fake_client.broker_accepts(), os.kill(os.getpid(), signal.SIGTERM)))
    timer.start()

    # The file does not exist: the environment alone is enough.
    assert cli.main(["--config", str(tmp_path / "none.yaml"), "--fake-hardware"]) == 0
    timer.join()

    assert fake_client.connect_args == ("env-broker.test", 1884, 30)
    assert fake_client.client_id is not None and "kitchen" in fake_client.client_id
    assert (
        "Settings from the environment: display_id, mqtt.host, mqtt.port, mqtt.username, mqtt.password" in caplog.text
    )
    assert PASSWORD not in caplog.text


def test_the_log_says_when_the_broker_came_from_the_server_profile(
    tmp_path: Path, fake_client: FakeMqttClient, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setenv("WALLCAL_DISPLAY_ID", "kitchen")
    monkeypatch.setenv("WALLCAL_MQTT_HOST", "")
    monkeypatch.setenv("WALLCAL_COMPOSE_PROFILES", "camera,server")
    caplog.set_level(logging.INFO)
    timer = threading.Timer(0.3, lambda: (fake_client.broker_accepts(), os.kill(os.getpid(), signal.SIGTERM)))
    timer.start()

    assert cli.main(["--config", str(tmp_path / "none.yaml"), "--fake-hardware"]) == 0
    timer.join()

    assert fake_client.connect_args == ("mosquitto", 1883, 30)
    assert "MQTT broker: mosquitto, from the server profile" in caplog.text


def test_no_environment_settings_means_no_log_line_about_them(
    config_file: Path, fake_client: FakeMqttClient, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    timer = threading.Timer(0.2, os.kill, args=(os.getpid(), signal.SIGTERM))
    timer.start()

    assert cli.main(["--config", str(config_file), "--fake-hardware"]) == 0
    timer.join()

    assert "Settings from the environment" not in caplog.text
    assert "server profile" not in caplog.text


def test_record_presence_defaults_to_wallcal_record_presence(
    tmp_path: Path, config_file: Path, fake_client: FakeMqttClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    recording_path = tmp_path / "from-env.jsonl"
    monkeypatch.setenv("WALLCAL_RECORD_PRESENCE", str(recording_path))
    timer = threading.Timer(0.3, os.kill, args=(os.getpid(), signal.SIGTERM))
    timer.start()

    assert cli.main(["--config", str(config_file), "--fake-hardware"]) == 0
    timer.join()

    assert len(load_recording(recording_path).segments) == 1


def test_the_heartbeat_says_ok_while_the_agent_runs(
    config_file: Path, fake_client: FakeMqttClient, heartbeat_file: Path
) -> None:
    seen: list[dict[str, object]] = []

    def look_then_stop() -> None:
        fake_client.broker_accepts()
        time.sleep(0.1)
        seen.append(read_heartbeat(heartbeat_file))
        os.kill(os.getpid(), signal.SIGTERM)

    timer = threading.Timer(0.2, look_then_stop)
    timer.start()

    assert cli.main(["--config", str(config_file), "--fake-hardware"]) == 0
    timer.join()

    assert seen[0]["status"] == "ok"
    assert seen[0]["pid"] == os.getpid()
    assert PASSWORD not in heartbeat_file.read_text()


def test_a_bad_config_without_the_wait_exits_2_and_writes_no_heartbeat(
    tmp_path: Path, heartbeat_file: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert cli.main(["--config", str(tmp_path / "none.yaml")]) == 2
    assert "file not found" in capsys.readouterr().err
    assert not heartbeat_file.exists()


def test_the_config_wait_reports_once_beats_config_error_and_starts_when_the_file_is_fixed(
    tmp_path: Path,
    fake_client: FakeMqttClient,
    heartbeat_file: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setenv("WALLCAL_CONFIG_WAIT", "True")
    monkeypatch.setattr(cli, "CONFIG_WAIT_SECONDS", 0.2)
    monkeypatch.setattr(cli, "HEARTBEAT_SECONDS", 0.05)
    path = tmp_path / "config.yaml"
    path.write_text(f"display_id: Not_OK\nmqtt:\n  host: broker.test\n  password: {PASSWORD}\n")
    caplog.set_level(logging.INFO)
    during: list[dict[str, object]] = []

    def fix_then_stop() -> None:
        during.append(read_heartbeat(heartbeat_file))
        time.sleep(0.5)  # Several re-reads of the same error.
        path.write_text(CONFIG)
        time.sleep(0.6)
        fake_client.broker_accepts()
        during.append(read_heartbeat(heartbeat_file))
        os.kill(os.getpid(), signal.SIGTERM)

    timer = threading.Timer(0.1, fix_then_stop)
    timer.start()

    assert cli.main(["--config", str(path), "--fake-hardware"]) == 0
    timer.join()

    errors = [r for r in caplog.records if r.levelno == logging.ERROR]
    assert len(errors) == 1
    assert errors[0].getMessage().startswith(f"config {path}: display_id:")
    assert sum("is read again every" in r.getMessage() for r in caplog.records) == 1
    assert "The config is good now" in caplog.text
    assert during[0]["status"] == "config-error"
    assert str(during[0]["detail"]).startswith("display_id:")
    assert during[1]["status"] == "ok"
    assert fake_client.connect_args == ("broker.test", 1883, 30)
    assert PASSWORD not in caplog.text
    assert PASSWORD not in heartbeat_file.read_text()


def test_a_changed_config_error_is_logged_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setenv("WALLCAL_CONFIG_WAIT", "1")
    monkeypatch.setattr(cli, "CONFIG_WAIT_SECONDS", 0.15)
    monkeypatch.setattr(cli, "HEARTBEAT_SECONDS", 0.05)
    path = tmp_path / "config.yaml"
    path.write_text("display_id: Not_OK\nmqtt:\n  host: h\n")
    caplog.set_level(logging.INFO)

    def change_then_stop() -> None:
        time.sleep(0.4)
        path.write_text("display_id: hallway\nmqtt:\n  host: h\n  port: 99999\n")
        time.sleep(0.4)
        os.kill(os.getpid(), signal.SIGTERM)

    timer = threading.Timer(0.1, change_then_stop)
    timer.start()

    assert cli.main(["--config", str(path)]) == 0
    timer.join()

    errors = [r.getMessage() for r in caplog.records if r.levelno == logging.ERROR]
    assert len(errors) == 2
    assert "display_id:" in errors[0]
    assert "mqtt.port:" in errors[1]


@pytest.mark.parametrize("sig", [signal.SIGTERM, signal.SIGINT])
def test_a_stop_while_waiting_for_the_config_returns_0_at_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, sig: signal.Signals
) -> None:
    monkeypatch.setenv("WALLCAL_CONFIG_WAIT", "yes")
    before = signal.getsignal(sig)
    timer = threading.Timer(0.2, os.kill, args=(os.getpid(), sig))
    timer.start()
    started = time.monotonic()

    assert cli.main(["--config", str(tmp_path / "none.yaml")]) == 0
    timer.join()

    # The wait is 30 s: it ended because of the signal.
    assert time.monotonic() - started < 5
    assert signal.getsignal(sig) == before


def test_health_and_devices_run_those_commands(monkeypatch: pytest.MonkeyPatch) -> None:
    received: list[tuple[str, list[str]]] = []
    monkeypatch.setattr(cli.health, "main", lambda argv: received.append(("health", argv)) or 1)
    monkeypatch.setattr(cli.devices, "main", lambda argv: received.append(("devices", argv)) or 2)

    assert cli.main(["health", "--max-age", "5"]) == 1
    assert cli.main(["devices", "--config", "x.yaml"]) == 2
    assert received == [("health", ["--max-age", "5"]), ("devices", ["--config", "x.yaml"])]


def test_the_help_mentions_health_devices_and_the_environment(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit):
        cli.main(["--help"])

    out = " ".join(capsys.readouterr().out.split())
    assert "wallcal-agent health" in out
    assert "wallcal-agent devices" in out
    assert "WALLCAL_*" in out
