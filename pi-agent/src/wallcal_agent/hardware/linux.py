"""Reading the Pi's own temperature, uptime and Wi-Fi signal from the kernel."""

import logging
import os
from pathlib import Path

logger = logging.getLogger(__name__)

THERMAL_PATH = Path("/sys/class/thermal/thermal_zone0/temp")
UPTIME_PATH = Path("/proc/uptime")
# The kernel's table of wireless interfaces. It belongs to a network namespace, and the agent's container has its own,
# with no Wi-Fi in it, so the Compose file mounts the host's (/proc/1/net) and points this variable at it.
WIRELESS_PATH_VARIABLE = "WALLCAL_WIRELESS_PATH"
WIRELESS_PATH = Path("/proc/net/wireless")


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


class LinuxSystemInfo:
    """Reads /sys and /proc. The paths can be changed so a test can point them at temporary files."""

    def __init__(
        self, thermal_path: Path = THERMAL_PATH, uptime_path: Path = UPTIME_PATH, wireless_path: Path | None = None
    ) -> None:
        self._thermal_path = thermal_path
        self._uptime_path = uptime_path
        if wireless_path is None:
            wireless_path = Path(os.environ.get(WIRELESS_PATH_VARIABLE) or WIRELESS_PATH)
        self._wireless_path = wireless_path
        self._wireless_logged = False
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
