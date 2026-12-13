"""Reading the Pi's own temperature, uptime and Wi-Fi signal from the kernel, and the Wi-Fi watchdog's state."""

import logging
import os
from pathlib import Path

from ..topics import WIFI_WATCHDOG_STEPS
from . import WifiWatchdogStatus

logger = logging.getLogger(__name__)

THERMAL_PATH = Path("/sys/class/thermal/thermal_zone0/temp")
UPTIME_PATH = Path("/proc/uptime")
# The kernel's table of wireless interfaces. It belongs to a network namespace, and the agent's container has its own,
# with no Wi-Fi in it, so the Compose file mounts the host's (/proc/1/net) and points this variable at it.
WIRELESS_PATH_VARIABLE = "WALLCAL_WIRELESS_PATH"
WIRELESS_PATH = Path("/proc/net/wireless")
# The Wi-Fi watchdog's state (pi/wifi-watchdog), in RAM on the host. The Compose file mounts its folder into the
# container and points this variable at the file.
WATCHDOG_PATH_VARIABLE = "WALLCAL_WIFI_WATCHDOG_PATH"
WATCHDOG_PATH = Path("/run/wallcal-wifi-watchdog/status")


def parse_wireless(text: str) -> float | None:
    """The signal level in dBm of the first interface in /proc/net/wireless, or None if it lists none.

    The file has two header lines, then one line per interface:
    `wlan0: 0000   54.  -56.  -256        0      0      0      0      0        0`
    (status, then link quality, signal level and noise, each with a trailing dot when it was updated). Drivers that
    report the level as an unsigned byte give 200-odd for a negative dBm, which is turned back.
    """
    for line in text.splitlines()[2:]:
        name, sep, rest = line.partition(":")
        fields = rest.split()
        if not sep or not name.strip() or len(fields) < 3:
            continue
        try:
            level = float(fields[2].rstrip("."))
        except ValueError:
            continue
        if level > 63:
            level -= 256
        return level
    return None


def parse_watchdog_status(text: str) -> WifiWatchdogStatus | None:
    """The watchdog's count of steps, its last step and the Wi-Fi network's name, from its `key=value` status file, or
    None if the count or the step is missing or not what the watchdog writes. The name is taken as it is (spaces are
    allowed at either end of one), and is empty when there is none."""
    values: dict[str, str] = {}
    for line in text.splitlines():
        key, sep, value = line.partition("=")
        if sep and not key.startswith("#"):
            values[key.strip()] = value
    actions = values.get("actions", "").strip()
    last_action = values.get("last_action", "").strip()
    if not actions.isascii() or not actions.isdigit() or last_action not in WIFI_WATCHDOG_STEPS:
        return None
    return WifiWatchdogStatus(actions=int(actions), last_action=last_action, ssid=values.get("ssid", ""))


class LinuxSystemInfo:
    """Reads /sys and /proc. The paths can be changed so a test can point them at temporary files."""

    def __init__(
        self,
        thermal_path: Path = THERMAL_PATH,
        uptime_path: Path = UPTIME_PATH,
        wireless_path: Path | None = None,
        watchdog_path: Path | None = None,
    ) -> None:
        self._thermal_path = thermal_path
        self._uptime_path = uptime_path
        if wireless_path is None:
            wireless_path = Path(os.environ.get(WIRELESS_PATH_VARIABLE) or WIRELESS_PATH)
        self._wireless_path = wireless_path
        self._wireless_logged = False
        if watchdog_path is None:
            watchdog_path = Path(os.environ.get(WATCHDOG_PATH_VARIABLE) or WATCHDOG_PATH)
        self._watchdog_path = watchdog_path
        # The agent asks every minute, so say why the temperature is missing once, not every time.
        self._unreadable_logged = False

    def cpu_temperature(self) -> float | None:
        """The thermal file holds thousandths of a degree ("48312"). Missing or garbled gives None."""
        try:
            millidegrees = int(self._thermal_path.read_text().strip())
        except (OSError, ValueError) as error:
            if not self._unreadable_logged:
                self._unreadable_logged = True
                logger.debug("CPU temperature is not readable from %s: %s", self._thermal_path, error)
            return None
        self._unreadable_logged = False
        return millidegrees / 1000

    def uptime_seconds(self) -> float:
        """The first number in /proc/uptime is seconds since boot. Raises OSError or ValueError if unreadable."""
        fields = self._uptime_path.read_text().split()
        if not fields:
            raise ValueError(f"{self._uptime_path} is empty")
        return float(fields[0])

    def wifi_signal(self) -> float | None:
        """The Wi-Fi signal in dBm, or None for a Pi with no Wi-Fi interface up or a file that can't be read."""
        try:
            text = self._wireless_path.read_text()
        except OSError as error:
            if not self._wireless_logged:
                self._wireless_logged = True
                logger.debug("Wi-Fi signal is not readable from %s: %s", self._wireless_path, error)
            return None
        return parse_wireless(text)

    def wifi_watchdog(self) -> WifiWatchdogStatus | None:
        """What the Wi-Fi watchdog has done since boot, or None where it isn't installed (no status file)."""
        try:
            text = self._watchdog_path.read_text()
        except OSError:
            return None
        return parse_watchdog_status(text)
