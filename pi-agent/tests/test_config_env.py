"""WALLCAL_* environment settings on top of the config file (the Docker image's way of configuring the agent)."""

from pathlib import Path

import pytest

from wallcal_agent.config import ENV_SETTINGS, ConfigError, env_keys, load_config

from .conftest import PASSWORD

FILE = """\
display_id: from-file
mqtt:
  host: file-broker
  port: 1884
  username: file-user
  password: file-pass
"""


def write(tmp_path: Path, text: str = FILE) -> Path:
    path = tmp_path / "agent.yaml"
    path.write_text(text, encoding="utf-8")
    return path


def test_the_settings_and_their_order() -> None:
    assert list(ENV_SETTINGS.items()) == [
        ("WALLCAL_DISPLAY_ID", "display_id"),
        ("WALLCAL_MQTT_HOST", "mqtt.host"),
        ("WALLCAL_MQTT_PORT", "mqtt.port"),
        ("WALLCAL_MQTT_USERNAME", "mqtt.username"),
        ("WALLCAL_MQTT_PASSWORD", "mqtt.password"),
        ("WALLCAL_MQTT_TLS", "mqtt.tls"),
        ("WALLCAL_SENSORS", "sensors"),
        ("WALLCAL_SCREEN_BACKEND", "screen.backend"),
    ]


def test_no_environment_argument_reads_nothing_from_the_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("WALLCAL_DISPLAY_ID", "from-env")
    assert load_config(write(tmp_path)).display_id == "from-file"


def test_a_missing_file_without_environment_settings_is_still_an_error(tmp_path: Path) -> None:
    for environ in (None, {}, {"WALLCAL_TAG": "v1", "WALLCAL_MQTT_HOST": "  "}):
        with pytest.raises(ConfigError, match=r"^file not found$"):
            load_config(tmp_path / "nope.yaml", environ)


def test_every_variable_wins_over_the_file(tmp_path: Path) -> None:
    config = load_config(
        write(tmp_path, FILE + "sensors:\n  light: true\nscreen:\n  backend: cec\n"),
        {
            "WALLCAL_DISPLAY_ID": "hall",
            "WALLCAL_MQTT_HOST": "broker.local",
            "WALLCAL_MQTT_PORT": "8883",
            "WALLCAL_MQTT_USERNAME": "pi",
            "WALLCAL_MQTT_PASSWORD": PASSWORD,
            "WALLCAL_MQTT_TLS": "yes",
            "WALLCAL_SENSORS": "button, presence",
            "WALLCAL_SCREEN_BACKEND": "black",
        },
    )
    assert config.display_id == "hall"
    assert config.mqtt.host == "broker.local"
    assert config.mqtt.port == 8883
    assert config.mqtt.username == "pi"
    assert config.mqtt.password == PASSWORD
    assert config.mqtt.tls is True
    assert (config.sensors.button, config.sensors.presence, config.sensors.light) == (True, True, False)
    assert config.screen.backend == "black"


def test_the_file_is_used_for_what_the_environment_leaves_out(tmp_path: Path) -> None:
    config = load_config(write(tmp_path), {"WALLCAL_DISPLAY_ID": "hall"})
    assert config.display_id == "hall"
    assert (config.mqtt.host, config.mqtt.port, config.mqtt.username) == ("file-broker", 1884, "file-user")
    assert config.mqtt.password == "file-pass"


def test_unset_and_empty_variables_are_ignored(tmp_path: Path) -> None:
    environ = {
        "WALLCAL_DISPLAY_ID": "",
        "WALLCAL_MQTT_HOST": "   ",
        "WALLCAL_MQTT_PORT": "",
        "WALLCAL_MQTT_USERNAME": "",
        "WALLCAL_MQTT_PASSWORD": "",
        "WALLCAL_MQTT_TLS": "",
        "WALLCAL_SENSORS": "",
        "WALLCAL_SCREEN_BACKEND": "",
    }
    assert env_keys(environ) == []
    config = load_config(write(tmp_path), environ)
    assert config == load_config(write(tmp_path))


def test_other_wallcal_variables_are_ignored(tmp_path: Path) -> None:
    environ = {
        "WALLCAL_TAG": "v1",
        "WALLCAL_CONFIG": "/config/agent.yaml",
        "WALLCAL_CONFIG_WAIT": "1",
        "WALLCAL_X": "?",
    }
    assert env_keys(environ) == []
    assert load_config(write(tmp_path), environ) == load_config(write(tmp_path))


def test_env_keys_lists_names_in_order_and_never_values() -> None:
    environ = {
        "WALLCAL_MQTT_PASSWORD": PASSWORD,
        "WALLCAL_DISPLAY_ID": "hall",
        "WALLCAL_MQTT_HOST": "broker",
        "WALLCAL_MQTT_USERNAME": "",
    }
    assert env_keys(environ) == ["display_id", "mqtt.host", "mqtt.password"]
    assert PASSWORD not in " ".join(env_keys(environ))


def test_the_environment_alone_is_enough_without_a_file(tmp_path: Path) -> None:
    config = load_config(tmp_path / "nope.yaml", {"WALLCAL_DISPLAY_ID": "hall", "WALLCAL_MQTT_HOST": "broker"})
    assert (config.display_id, config.mqtt.host, config.mqtt.port) == ("hall", "broker", 1883)
    assert config.mqtt.password is None


def test_an_empty_file_or_null_sections_are_filled_in(tmp_path: Path) -> None:
    environ = {"WALLCAL_DISPLAY_ID": "hall", "WALLCAL_MQTT_HOST": "broker", "WALLCAL_SCREEN_BACKEND": "cec"}
    for text in ("", "# nothing\n", "mqtt:\nscreen:\n"):
        config = load_config(write(tmp_path, text), environ)
        assert (config.mqtt.host, config.screen.backend) == ("broker", "cec")


def test_a_password_that_looks_like_a_number_stays_text(tmp_path: Path) -> None:
    config = load_config(write(tmp_path), {"WALLCAL_MQTT_PASSWORD": "1234"})
    assert config.mqtt.password == "1234"


@pytest.mark.parametrize("value", ["true", "TRUE", "1", "Yes", "on", " ON "])
def test_tls_accepts_true_words(tmp_path: Path, value: str) -> None:
    assert load_config(write(tmp_path), {"WALLCAL_MQTT_TLS": value}).mqtt.tls is True


@pytest.mark.parametrize("value", ["false", "False", "0", "no", "OFF"])
def test_tls_accepts_false_words(tmp_path: Path, value: str) -> None:
    assert load_config(write(tmp_path, FILE + "  tls: true\n"), {"WALLCAL_MQTT_TLS": value}).mqtt.tls is False


def test_a_bad_tls_names_the_variable_and_not_the_value(tmp_path: Path) -> None:
    with pytest.raises(ConfigError, match=r"^WALLCAL_MQTT_TLS: must be true or false") as caught:
        load_config(write(tmp_path), {"WALLCAL_MQTT_TLS": "maybe"})
    assert "maybe" not in str(caught.value)


@pytest.mark.parametrize("value", ["abc", "18.5", "-1", "1e3", "88 83"])
def test_a_port_that_is_not_a_whole_number(tmp_path: Path, value: str) -> None:
    with pytest.raises(ConfigError) as caught:
        load_config(write(tmp_path), {"WALLCAL_MQTT_PORT": value})
    assert str(caught.value) == "WALLCAL_MQTT_PORT: must be a whole number, 1 to 65535"


@pytest.mark.parametrize("value", ["0", "65536"])
def test_a_port_out_of_range_gets_the_files_check_and_a_hint(tmp_path: Path, value: str) -> None:
    with pytest.raises(ConfigError) as caught:
        load_config(write(tmp_path), {"WALLCAL_MQTT_PORT": value})
    assert str(caught.value) == "mqtt.port: must be 1 to 65535 (set by WALLCAL_MQTT_PORT)"


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("button", (True, False, False)),
        ("light,presence", (False, True, True)),
        (" button , presence , light ", (True, True, True)),
        ("Button", (True, False, False)),
        ("none", (False, False, False)),
        ("NONE", (False, False, False)),
    ],
)
def test_sensors_replace_the_files_section(tmp_path: Path, value: str, expected: tuple[bool, bool, bool]) -> None:
    config = load_config(
        write(tmp_path, FILE + "sensors:\n  button: true\n  light: true\n"), {"WALLCAL_SENSORS": value}
    )
    assert (config.sensors.button, config.sensors.presence, config.sensors.light) == expected


def test_an_unknown_sensor_is_named(tmp_path: Path) -> None:
    with pytest.raises(ConfigError) as caught:
        load_config(write(tmp_path), {"WALLCAL_SENSORS": "button,camera"})
    assert str(caught.value) == (
        "WALLCAL_SENSORS: unknown sensor 'camera' (use button, presence and light, separated by commas, or none)"
    )


def test_the_environment_is_checked_like_the_file(tmp_path: Path) -> None:
    with pytest.raises(ConfigError, match=r"^display_id: must be lowercase .* \(set by WALLCAL_DISPLAY_ID\)$"):
        load_config(write(tmp_path), {"WALLCAL_DISPLAY_ID": "Not_OK"})
    with pytest.raises(ConfigError, match=r"^screen.backend: must be one of .* \(set by WALLCAL_SCREEN_BACKEND\)$"):
        load_config(write(tmp_path), {"WALLCAL_SCREEN_BACKEND": "laser"})
    with pytest.raises(ConfigError, match=r"^mqtt.host: must be just a host name.* \(set by WALLCAL_MQTT_HOST\)$"):
        load_config(write(tmp_path), {"WALLCAL_MQTT_HOST": "mqtt://broker"})


def test_the_file_is_not_changed_in_place_by_a_second_load(tmp_path: Path) -> None:
    path = write(tmp_path)
    load_config(path, {"WALLCAL_MQTT_HOST": "broker"})
    assert load_config(path).mqtt.host == "file-broker"


def test_a_missing_value_gets_an_or_set_hint(tmp_path: Path) -> None:
    environ = {"WALLCAL_SCREEN_BACKEND": "black"}
    with pytest.raises(ConfigError) as caught:
        load_config(write(tmp_path, "mqtt:\n  host: broker\n"), environ)
    assert (
        str(caught.value)
        == "display_id: is required (the id of this display in the app's config) (or set WALLCAL_DISPLAY_ID)"
    )

    with pytest.raises(ConfigError) as caught:
        load_config(write(tmp_path, "display_id: hall\n"), environ)
    assert str(caught.value) == "mqtt: is required (at least the broker's host) (or set WALLCAL_MQTT_HOST)"

    with pytest.raises(ConfigError) as caught:
        load_config(write(tmp_path, "display_id: hall\nmqtt:\n  port: 1883\n"), environ)
    assert str(caught.value).endswith("(or set WALLCAL_MQTT_HOST)")
    assert str(caught.value).startswith("mqtt.host:")


def test_a_password_without_a_username_hints_at_the_password(tmp_path: Path) -> None:
    with pytest.raises(ConfigError) as caught:
        load_config(write(tmp_path, "display_id: hall\nmqtt:\n  host: broker\n"), {"WALLCAL_MQTT_PASSWORD": PASSWORD})
    assert str(caught.value).startswith("mqtt.password: needs a username")
    assert str(caught.value).endswith("(set by WALLCAL_MQTT_PASSWORD)")
    assert PASSWORD not in str(caught.value)


def test_errors_about_other_keys_get_no_hint(tmp_path: Path) -> None:
    with pytest.raises(ConfigError) as caught:
        load_config(write(tmp_path, FILE + "diagnostics_interval_seconds: 1\n"), {"WALLCAL_DISPLAY_ID": "hall"})
    assert str(caught.value) == "diagnostics_interval_seconds: must be at least 5"


def test_no_hint_without_an_environment(tmp_path: Path) -> None:
    with pytest.raises(ConfigError) as caught:
        load_config(write(tmp_path, "mqtt:\n  host: broker\n"))
    assert "WALLCAL_" not in str(caught.value)


@pytest.mark.parametrize(
    ("text", "message"),
    [
        ("display_id: hall\nmqtt: oops\n", "mqtt: must be a mapping of settings"),
        ("display_id: hall\nmqtt: [1, 2]\n", "mqtt: must be a mapping of settings"),
        ("display_id: hall\nmqtt:\n  host: broker\nscreen: oops\n", "screen: must be a mapping of settings"),
    ],
)
def test_a_section_that_is_not_a_mapping_is_left_for_the_files_own_error(
    tmp_path: Path, text: str, message: str
) -> None:
    environ = {
        "WALLCAL_MQTT_HOST": "broker",
        "WALLCAL_SCREEN_BACKEND": "black",
        "WALLCAL_MQTT_USERNAME": "pi",
        "WALLCAL_MQTT_PASSWORD": PASSWORD,
    }
    with pytest.raises(ConfigError) as caught:
        load_config(write(tmp_path, text), environ)
    assert str(caught.value) == message
    assert PASSWORD not in str(caught.value)


def test_a_top_level_document_that_is_not_a_mapping_is_rejected(tmp_path: Path) -> None:
    with pytest.raises(ConfigError, match=r"^config: must be a mapping of settings$"):
        load_config(write(tmp_path, "- a\n- b\n"), {"WALLCAL_DISPLAY_ID": "hall"})


def test_other_read_errors_are_unchanged(tmp_path: Path) -> None:
    path = write(tmp_path, "display_id: [unclosed\n")
    with pytest.raises(ConfigError, match=r"^is not valid YAML"):
        load_config(path, {"WALLCAL_DISPLAY_ID": "hall"})
    with pytest.raises(ConfigError, match=r"^could not be read: IsADirectoryError$"):
        load_config(tmp_path, {"WALLCAL_DISPLAY_ID": "hall"})


def test_the_password_is_in_no_message(tmp_path: Path) -> None:
    environ = {"WALLCAL_MQTT_PASSWORD": PASSWORD, "WALLCAL_MQTT_PORT": "x"}
    for text in ("", FILE):
        with pytest.raises(ConfigError) as caught:
            load_config(write(tmp_path, text), environ)
        assert PASSWORD not in str(caught.value)


# The server profile: Compose passes COMPOSE_PROFILES in as WALLCAL_COMPOSE_PROFILES, and with `server` in it the broker
# is the Mosquitto service of the same project.
NO_HOST = "display_id: from-file\n"


def test_the_server_profile_defaults_the_broker_to_mosquitto(tmp_path: Path) -> None:
    config = load_config(write(tmp_path, NO_HOST), {"WALLCAL_COMPOSE_PROFILES": "server"})
    assert config.mqtt.host == "mosquitto"
    assert config.mqtt.port == 1883
    assert config.mqtt.host_from_server_profile is True


def test_the_server_profile_works_with_only_a_display_id_and_no_file(tmp_path: Path) -> None:
    config = load_config(
        tmp_path / "none.yaml",
        {"WALLCAL_DISPLAY_ID": "hall", "WALLCAL_COMPOSE_PROFILES": "server", "WALLCAL_MQTT_HOST": ""},
    )
    assert (config.display_id, config.mqtt.host) == ("hall", "mosquitto")


def test_an_explicit_host_from_the_environment_wins_over_the_server_profile(tmp_path: Path) -> None:
    config = load_config(
        write(tmp_path, NO_HOST), {"WALLCAL_COMPOSE_PROFILES": "server", "WALLCAL_MQTT_HOST": "192.168.1.10"}
    )
    assert config.mqtt.host == "192.168.1.10"
    assert config.mqtt.host_from_server_profile is False


def test_the_files_host_wins_over_the_server_profile(tmp_path: Path) -> None:
    config = load_config(write(tmp_path), {"WALLCAL_COMPOSE_PROFILES": "server"})
    assert config.mqtt.host == "file-broker"
    assert config.mqtt.host_from_server_profile is False


def test_the_server_profile_keeps_the_rest_of_the_files_mqtt_section(tmp_path: Path) -> None:
    text = NO_HOST + "mqtt:\n  username: u\n  password: p\n  port: 1885\n"
    config = load_config(write(tmp_path, text), {"WALLCAL_COMPOSE_PROFILES": "server"})
    assert (config.mqtt.host, config.mqtt.port, config.mqtt.username) == ("mosquitto", 1885, "u")


@pytest.mark.parametrize("profiles", ["camera", "", "  ", "servers", "camera,observer", None])
def test_without_the_server_profile_there_is_no_default_broker(tmp_path: Path, profiles: str | None) -> None:
    environ = {"WALLCAL_DISPLAY_ID": "hall"}
    if profiles is not None:
        environ["WALLCAL_COMPOSE_PROFILES"] = profiles
    with pytest.raises(ConfigError, match=r"mqtt: is required"):
        load_config(tmp_path / "none.yaml", environ)


@pytest.mark.parametrize("profiles", ["server", " server ", "Server", "camera,server", "camera , SERVER", ",server,"])
def test_the_profile_list_ignores_spaces_and_case(tmp_path: Path, profiles: str) -> None:
    assert load_config(write(tmp_path, NO_HOST), {"WALLCAL_COMPOSE_PROFILES": profiles}).mqtt.host == "mosquitto"


def test_the_profile_alone_does_not_make_a_missing_file_good(tmp_path: Path) -> None:
    with pytest.raises(ConfigError, match=r"^file not found$"):
        load_config(tmp_path / "none.yaml", {"WALLCAL_COMPOSE_PROFILES": "server"})


def test_the_default_host_faces_the_same_checks_as_any_other(tmp_path: Path) -> None:
    # A password needs a username: the error is the usual one, and the default does not hide it.
    text = NO_HOST + "mqtt:\n  password: p\n"
    with pytest.raises(ConfigError, match=r"mqtt.password: needs a username"):
        load_config(write(tmp_path, text), {"WALLCAL_COMPOSE_PROFILES": "server"})


def test_a_file_whose_mqtt_section_is_not_a_mapping_is_still_its_own_error(tmp_path: Path) -> None:
    with pytest.raises(ConfigError, match=r"mqtt"):
        load_config(write(tmp_path, NO_HOST + "mqtt: nope\n"), {"WALLCAL_COMPOSE_PROFILES": "server"})
