"""Reading the Wi-Fi signal from /proc/net/wireless."""

from pathlib import Path

import pytest

from wallcal_agent.hardware import linux
from wallcal_agent.hardware.linux import LinuxSystemInfo, parse_wireless

HEADER = (
    "Inter-| sta-|   Quality        |   Discarded packets               | Missed | WE\n"
    " face | tus | link level noise |  nwid  crypt   frag  retry   misc | beacon | 22\n"
)


def test_the_first_interface_gives_the_signal_in_dbm() -> None:
    text = HEADER + " wlan0: 0000   54.  -56.  -256        0      0      0      0      0        0\n"
    assert parse_wireless(text) == -56.0


def test_a_level_without_the_updated_dot_is_read_too() -> None:
    assert parse_wireless(HEADER + "wlan0: 0000 40 -70 -256 0 0 0 0 0 0\n") == -70.0


def test_a_level_given_as_an_unsigned_byte_is_turned_back_into_dbm() -> None:
    assert parse_wireless(HEADER + " wlan0: 0000   54.  200.  0  0 0 0 0 0 0\n") == -56.0


@pytest.mark.parametrize(
    "text",
    [
        "",
        HEADER,  # no Wi-Fi interface (a Pi on Ethernet, or Wi-Fi switched off)
        HEADER + " wlan0: 0000\n",  # too short
        HEADER + " wlan0: 0000   54.  junk  -256\n",
    ],
)
def test_no_interface_or_a_garbled_line_gives_none(text: str) -> None:
    assert parse_wireless(text) is None


def test_the_system_info_reads_the_file(tmp_path: Path) -> None:
    wireless = tmp_path / "wireless"
    wireless.write_text(HEADER + " wlan0: 0000   61.  -49.  -256  0 0 0 0 0 0\n")

    assert LinuxSystemInfo(wireless_path=wireless).wifi_signal() == -49.0


def test_a_missing_file_gives_none(tmp_path: Path) -> None:
    assert LinuxSystemInfo(wireless_path=tmp_path / "nope").wifi_signal() is None


def test_the_environment_moves_the_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The container reads the host's table, mounted elsewhere, through WALLCAL_WIRELESS_PATH."""
    wireless = tmp_path / "host-wireless"
    wireless.write_text(HEADER + " wlan0: 0000   61.  -63.  -256  0 0 0 0 0 0\n")
    monkeypatch.setenv(linux.WIRELESS_PATH_VARIABLE, str(wireless))

    assert LinuxSystemInfo().wifi_signal() == -63.0
