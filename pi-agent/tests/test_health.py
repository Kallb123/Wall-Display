import json
import logging
import os
import stat
from pathlib import Path

import pytest

from wallcal_agent import cli, health
from wallcal_agent.health import HEARTBEAT_PATH, Heartbeat, check

from .conftest import PASSWORD


def write(path: Path, now: float, **fields: object) -> None:
    path.write_text(json.dumps({"status": "ok", "monotonic": now, **fields}))


def test_a_beat_is_healthy_and_says_whether_mqtt_is_connected(tmp_path: Path) -> None:
    path = tmp_path / "heartbeat"
    beat = Heartbeat(path)

    beat.beat("ok", mqtt_connected=True)
    assert check(path) == (True, "healthy (MQTT connected)")

    beat.beat("ok", mqtt_connected=False)
    assert check(path) == (True, "healthy (MQTT not connected)")

    beat.beat("ok")
    assert check(path) == (True, "healthy")


def test_the_file_holds_the_status_clocks_and_pid(tmp_path: Path) -> None:
    path = tmp_path / "heartbeat"

    Heartbeat(path).beat("ok", mqtt_connected=True)

    data = json.loads(path.read_text())
    assert data["status"] == "ok"
    assert data["pid"] == os.getpid()
    assert data["mqtt"] == "connected"
    assert isinstance(data["monotonic"], float) and isinstance(data["time"], float)
    assert "detail" not in data


def test_the_file_is_world_readable_and_no_temporary_file_is_left(tmp_path: Path) -> None:
    path = tmp_path / "heartbeat"

    Heartbeat(path).beat("ok")

    assert stat.S_IMODE(path.stat().st_mode) == 0o644
    assert [p.name for p in tmp_path.iterdir()] == ["heartbeat"]


def test_an_old_heartbeat_is_unhealthy(tmp_path: Path) -> None:
    path = tmp_path / "heartbeat"
    write(path, 100.0)

    assert check(path, max_age=30, now=lambda: 130.0)[0] is True
    assert check(path, max_age=30, now=lambda: 145.4) == (False, "unhealthy: the last heartbeat was 45 s ago")


def test_a_heartbeat_from_the_future_is_from_a_previous_boot(tmp_path: Path) -> None:
    path = tmp_path / "heartbeat"
    write(path, 5000.0)

    healthy, message = check(path, now=lambda: 20.0)

    assert healthy is False
    assert message == "unhealthy: the last heartbeat was from before this boot"


def test_a_config_error_is_unhealthy_and_says_what(tmp_path: Path) -> None:
    path = tmp_path / "heartbeat"
    Heartbeat(path).beat("config-error", detail="mqtt.port: must be 1 to 65535")

    assert check(path) == (False, "unhealthy: the config has a problem: mqtt.port: must be 1 to 65535")


def test_a_stale_config_error_says_the_agent_is_stuck_instead(tmp_path: Path) -> None:
    path = tmp_path / "heartbeat"
    write(path, 100.0, status="config-error", detail="x")

    assert check(path, now=lambda: 200.0) == (False, "unhealthy: the last heartbeat was 100 s ago")


def test_a_missing_file_means_no_heartbeat_yet(tmp_path: Path) -> None:
    assert check(tmp_path / "none") == (False, "unhealthy: no heartbeat yet (is the agent running?)")


@pytest.mark.parametrize("text", ["", "not json", "[]", "{}", '{"status": "ok"}', '{"status": "ok", "monotonic": "x"}'])
def test_a_corrupt_file_is_unhealthy(tmp_path: Path, text: str) -> None:
    path = tmp_path / "heartbeat"
    path.write_text(text)

    assert check(path) == (False, "unhealthy: the heartbeat file can't be read")


def test_an_unknown_status_is_unhealthy(tmp_path: Path) -> None:
    path = tmp_path / "heartbeat"
    write(path, 0.0, status="odd")

    assert check(path, now=lambda: 1.0) == (False, "unhealthy: the heartbeat file can't be read")


def test_a_directory_in_place_of_the_file_is_unreadable(tmp_path: Path) -> None:
    assert check(tmp_path) == (False, "unhealthy: the heartbeat file can't be read")


def test_a_write_that_fails_never_raises_and_warns_once(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    beat = Heartbeat(tmp_path / "no-such-folder" / "heartbeat")
    caplog.set_level(logging.DEBUG)

    for _ in range(3):
        beat.beat("ok", mqtt_connected=True)

    levels = [r.levelno for r in caplog.records]
    assert levels == [logging.WARNING, logging.DEBUG, logging.DEBUG]


def test_the_detail_is_all_that_is_written_of_an_error(tmp_path: Path) -> None:
    path = tmp_path / "heartbeat"

    Heartbeat(path).beat("config-error", detail="mqtt.password: must be text")

    assert PASSWORD not in path.read_text()


def test_main_exits_0_when_healthy_and_1_when_not(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    path = tmp_path / "heartbeat"
    Heartbeat(path).beat("ok", mqtt_connected=True)

    assert health.main(["--heartbeat", str(path)]) == 0
    assert capsys.readouterr().out == "healthy (MQTT connected)\n"

    assert health.main(["--heartbeat", str(tmp_path / "none")]) == 1
    assert capsys.readouterr().out.startswith("unhealthy: no heartbeat yet")


def test_main_takes_a_max_age(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    path = tmp_path / "heartbeat"
    Heartbeat(path).beat("ok")
    health_time = health.time.monotonic()

    assert health.main(["--heartbeat", str(path), "--max-age", "100"]) == 0
    assert health.main(["--heartbeat", str(path), "--max-age", "-1"]) == 1
    assert health_time > 0
    assert "the last heartbeat was" in capsys.readouterr().out


def test_main_reads_the_path_from_the_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    path = tmp_path / "heartbeat"
    Heartbeat(path).beat("ok", mqtt_connected=False)
    monkeypatch.setenv("WALLCAL_HEARTBEAT_FILE", str(path))

    assert health.main([]) == 0
    assert capsys.readouterr().out == "healthy (MQTT not connected)\n"


def test_the_path_defaults_to_run_and_an_empty_variable_is_ignored(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("WALLCAL_HEARTBEAT_FILE", raising=False)
    assert health.heartbeat_path() == HEARTBEAT_PATH == "/run/wallcal-agent/heartbeat"

    monkeypatch.setenv("WALLCAL_HEARTBEAT_FILE", "  ")
    assert health.heartbeat_path() == HEARTBEAT_PATH


def test_the_cli_runs_health(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert cli.main(["health", "--heartbeat", str(tmp_path / "none")]) == 1
    assert "unhealthy" in capsys.readouterr().out
