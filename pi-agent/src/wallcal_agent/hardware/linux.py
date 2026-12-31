"""Reading the Pi's own temperature, uptime, load and Wi-Fi signal from the kernel, and what the Wi-Fi watchdog and the
power meter leave for the agent."""

import logging
import os
import re
import threading
import time
from collections.abc import Callable
from pathlib import Path

from ..topics import WIFI_WATCHDOG_STEPS
from . import DiskSpeed, WifiWatchdogStatus

logger = logging.getLogger(__name__)

THERMAL_PATH = Path("/sys/class/thermal/thermal_zone0/temp")
UPTIME_PATH = Path("/proc/uptime")
# Unlike the wireless table below, these three are the whole Pi's from inside a container too: the kernel has no
# per-container version of them.
STAT_PATH = Path("/proc/stat")
MEMINFO_PATH = Path("/proc/meminfo")
DISKSTATS_PATH = Path("/proc/diskstats")
# The whole disks in /proc/diskstats: an SD card, an NVMe drive, a USB drive and a virtual machine's. Their partitions
# would count everything twice, and loop, zram and device mapper devices aren't disks.
DISK_NAME = re.compile(r"mmcblk\d+|nvme\d+n\d+|sd[a-z]+|vd[a-z]+")
# /proc/diskstats counts in sectors of this many bytes, whatever the disk's own are.
SECTOR_BYTES = 512
# The disk to measure. In the agent's container this is an overlay, which reports the size and free space of the host's
# filesystem that Docker keeps its data on: the Pi's SD card.
DISK_PATH = Path("/")
# The least time between two CPU readings, or two disk speed readings. A reconnect can come just after the regular
# reading, and the share over a moment is mostly the agent's own work.
MIN_WINDOW = 4.0
# The kernel's table of wireless interfaces. It belongs to a network namespace, and the agent's container has its own,
# with no Wi-Fi in it, so the Compose file mounts the host's (/proc/1/net) and points this variable at it.
WIRELESS_PATH_VARIABLE = "WALLCAL_WIRELESS_PATH"
WIRELESS_PATH = Path("/proc/net/wireless")
# The Wi-Fi watchdog's state (pi/wifi-watchdog), in RAM on the host. The Compose file mounts its folder into the
# container and points this variable at the file.
WATCHDOG_PATH_VARIABLE = "WALLCAL_WIFI_WATCHDOG_PATH"
WATCHDOG_PATH = Path("/run/wallcal-wifi-watchdog/status")
# The power meter's result (pi/power-meter), in RAM on the host, mounted into the container like the watchdog's.
POWER_PATH_VARIABLE = "WALLCAL_POWER_METER_PATH"
POWER_PATH = Path("/run/wallcal-power-meter/status")
# The meter writes every 5 seconds. A result older than this is from one that has stopped.
POWER_MAX_AGE = 60.0
# The meter adds up what the Pi 5's power chip measures, which is less than the Pi draws: it misses the 5 V supply and
# the losses in the conversion. This line turns one into the other, fitted by the author of
# https://github.com/jfikar/RPi5-power to their own Pi 5 and a USB-C power meter, so it is close for another, not exact.
POWER_SCALE = 1.1451
POWER_OFFSET_WATTS = 0.5879


def parse_cpu_times(text: str) -> tuple[int, int] | None:
    """The time all the cores have spent busy, and in total, since boot, from the first line of /proc/stat:
    `cpu  user nice system idle iowait irq softirq steal guest guest_nice`. Waiting for the disk (iowait) is not busy,
    and the guest times are left out because user and nice already have them. None if the line isn't there."""
    fields = text.partition("\n")[0].split()
    if len(fields) < 9 or fields[0] != "cpu":
        return None
    try:
        times = [int(field) for field in fields[1:9]]
    except ValueError:
        return None
    total = sum(times)
    return total - times[3] - times[4], total


def parse_memory_usage(text: str) -> float | None:
    """The percentage of memory in use from /proc/meminfo (`MemTotal:  2072544 kB`), or None if it doesn't say."""
    values: dict[str, int] = {}
    for line in text.splitlines():
        name, _, rest = line.partition(":")
        if name in ("MemTotal", "MemAvailable"):
            try:
                values[name] = int(rest.split()[0])
            except (IndexError, ValueError):
                return None
    total, available = values.get("MemTotal", 0), values.get("MemAvailable")
    if total <= 0 or available is None:
        return None
    return 100 * (total - available) / total


def parse_disk_sectors(text: str) -> dict[str, tuple[int, int]]:
    """The sectors read and written since boot by each whole disk, from /proc/diskstats:
    `179 0 mmcblk0 <reads> <merged> <sectors read> <ms> <writes> <merged> <sectors written> ...`"""
    disks: dict[str, tuple[int, int]] = {}
    for line in text.splitlines():
        fields = line.split()
        if len(fields) < 10 or not DISK_NAME.fullmatch(fields[2]):
            continue
        try:
            disks[fields[2]] = (int(fields[5]), int(fields[9]))
        except ValueError:
            continue
    return disks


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


def parse_power_status(text: str) -> tuple[int, int] | None:
    """The milliwatts the power chip measured and the uptime in seconds when the meter wrote them, from its `key=value`
    status file, or None if either is missing or not a whole number."""
    values = dict(line.split("=", 1) for line in text.splitlines() if "=" in line and not line.startswith("#"))
    milliwatts, uptime = values.get("milliwatts", ""), values.get("uptime", "")
    if not all(value.isascii() and value.isdigit() for value in (milliwatts, uptime)):
        return None
    return int(milliwatts), int(uptime)


class LinuxSystemInfo:
    """Reads /sys and /proc. The paths can be changed so a test can point them at temporary files."""

    def __init__(
        self,
        thermal_path: Path = THERMAL_PATH,
        uptime_path: Path = UPTIME_PATH,
        wireless_path: Path | None = None,
        watchdog_path: Path | None = None,
        stat_path: Path = STAT_PATH,
        meminfo_path: Path = MEMINFO_PATH,
        disk_path: Path = DISK_PATH,
        diskstats_path: Path = DISKSTATS_PATH,
        clock: Callable[[], float] = time.monotonic,
        power_path: Path | None = None,
    ) -> None:
        self._stat_path = stat_path
        self._meminfo_path = meminfo_path
        self._disk_path = disk_path
        self._diskstats_path = diskstats_path
        self._clock = clock
        # The last CPU reading (when, the busy time and the total) and the last disk one. Read from the agent's main
        # thread and, on a connect, from paho's, hence the lock.
        self._window_lock = threading.Lock()
        self._cpu_last: tuple[float, int, int] | None = None
        self._disk_last: tuple[float, dict[str, tuple[int, int]]] | None = None
        self._thermal_path = thermal_path
        self._uptime_path = uptime_path
        if wireless_path is None:
            wireless_path = Path(os.environ.get(WIRELESS_PATH_VARIABLE) or WIRELESS_PATH)
        self._wireless_path = wireless_path
        self._wireless_logged = False
        if watchdog_path is None:
            watchdog_path = Path(os.environ.get(WATCHDOG_PATH_VARIABLE) or WATCHDOG_PATH)
        self._watchdog_path = watchdog_path
        self._power_path = power_path or Path(os.environ.get(POWER_PATH_VARIABLE) or POWER_PATH)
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

    def cpu_usage(self) -> float | None:
        """The busy share of all the cores' time since the last reading. None for the first, and for one that comes less
        than MIN_WINDOW after the last, which is then left to count from."""
        with self._window_lock:
            now = self._clock()
            last = self._cpu_last
            if last is not None and now - last[0] < MIN_WINDOW:
                return None
            try:
                times = parse_cpu_times(self._stat_path.read_text())
            except OSError:
                return None
            if times is None:
                return None
            busy, total = times
            self._cpu_last = (now, busy, total)
        if last is None or total <= last[2]:
            return None
        # The kernel's idle time can step back a little, so the share can fall just outside 0 to 100.
        return min(100.0, max(0.0, 100 * (busy - last[1]) / (total - last[2])))

    def memory_usage(self) -> float | None:
        """The percentage of memory in use, or None where /proc/meminfo can't be read."""
        try:
            return parse_memory_usage(self._meminfo_path.read_text())
        except OSError:
            return None

    def disk_usage(self) -> float | None:
        """The percentage in use as `df` counts it: of the space that isn't kept back for root."""
        try:
            stats = os.statvfs(self._disk_path)
        except OSError:
            return None
        used = stats.f_blocks - stats.f_bfree
        usable = used + stats.f_bavail
        return 100 * used / usable if usable > 0 else None

    def disk_speed(self) -> DiskSpeed | None:
        """What the disks have read and written since the last reading, per second. None when `cpu_usage` would be.

        Only disks in both readings count: the total of one plugged in since goes back to before the last reading."""
        with self._window_lock:
            now = self._clock()
            last = self._disk_last
            if last is not None and now - last[0] < MIN_WINDOW:
                return None
            try:
                disks = parse_disk_sectors(self._diskstats_path.read_text())
            except OSError:
                return None
            self._disk_last = (now, disks)
        if last is None:
            return None
        seconds = now - last[0]
        both = [(disks[name], before) for name, before in last[1].items() if name in disks]
        if not both:
            return None
        # A disk taken out and put back starts from 0 again, so its difference can be below zero.
        read = sum(max(0, after[0] - before[0]) for after, before in both)
        write = sum(max(0, after[1] - before[1]) for after, before in both)
        return DiskSpeed(read * SECTOR_BYTES / seconds, write * SECTOR_BYTES / seconds)

    def power_estimate(self) -> float | None:
        """What the power meter last measured, corrected to what the Pi draws, or None where there is no meter (no
        status file) or it has stopped."""
        try:
            status = parse_power_status(self._power_path.read_text())
            if status is None or self.uptime_seconds() - status[1] > POWER_MAX_AGE:
                return None
        except (OSError, ValueError):
            return None
        return status[0] / 1000 * POWER_SCALE + POWER_OFFSET_WATTS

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
