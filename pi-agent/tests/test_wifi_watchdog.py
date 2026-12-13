"""Reading the Wi-Fi watchdog's state, which pi/wifi-watchdog/wallcal-wifi-watchdog writes to /run."""

from pathlib import Path

import pytest

from wallcal_agent.hardware import WifiWatchdogStatus, linux
from wallcal_agent.hardware.linux import LinuxSystemInfo, parse_watchdog_status

# What the watchdog writes, as it writes it (see save_state in the script).
STATUS = (
    "# Written by wallcal-wifi-watchdog. Counts are since the Pi booted. Times are epoch seconds.\n"
    "offline_since=\n"
    "step=0\n"
    "last_step_at=\n"
    "actions=3\n"
    "last_action=reload_driver\n"
    "last_action_at=1765650000\n"
    "recoveries=1\n"
    "last_recovered_at=1765650100\n"
    "ssid= Home: 2.4 \n"
)


def test_the_count_and_the_last_step_are_read() -> None:
    assert parse_watchdog_status(STATUS) == WifiWatchdogStatus(
        actions=3, last_action="reload_driver", ssid=" Home: 2.4 "
    )


def test_a_status_from_before_the_name_was_added_has_none() -> None:
    assert parse_watchdog_status("actions=1\nlast_action=reconnect\n") == WifiWatchdogStatus(1, "reconnect", "")


def test_a_watchdog_that_has_done_nothing_yet() -> None:
    assert parse_watchdog_status("actions=0\nlast_action=none\n") == WifiWatchdogStatus(0, "none")


@pytest.mark.parametrize(
    "text",
    [
        "",
        "actions=3\n",
        "last_action=reconnect\n",
        "actions=-1\nlast_action=reconnect\n",
        "actions=three\nlast_action=reconnect\n",
        "actions=\uff13\nlast_action=reconnect\n",  # a full-width 3
        "actions=3\nlast_action=restart\n",
        "#actions=3\nlast_action=reconnect\n",
    ],
)
def test_anything_else_is_no_status(text: str) -> None:
    assert parse_watchdog_status(text) is None


def test_the_file_is_read_from_the_path_given(tmp_path: Path) -> None:
    status = tmp_path / "status"
    status.write_text(STATUS)
    info = LinuxSystemInfo(watchdog_path=status)
    assert info.wifi_watchdog() == WifiWatchdogStatus(3, "reload_driver", " Home: 2.4 ")


def test_no_file_means_no_watchdog(tmp_path: Path) -> None:
    assert LinuxSystemInfo(watchdog_path=tmp_path / "missing").wifi_watchdog() is None


def test_the_path_comes_from_the_environment(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    status = tmp_path / "status"
    status.write_text("actions=1\nlast_action=reconnect\n")
    monkeypatch.setenv(linux.WATCHDOG_PATH_VARIABLE, str(status))
    assert LinuxSystemInfo().wifi_watchdog() == WifiWatchdogStatus(1, "reconnect")


def test_without_the_variable_it_is_the_watchdogs_own_folder(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(linux.WATCHDOG_PATH_VARIABLE, raising=False)
    assert LinuxSystemInfo()._watchdog_path == Path("/run/wallcal-wifi-watchdog/status")
