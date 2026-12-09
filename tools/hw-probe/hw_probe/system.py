"""Facts about the Pi that go at the top of every report section."""

import platform
import re
import socket
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path


def read_text(path: str) -> str | None:
    """The file's text, or None if it can't be read."""
    try:
        return Path(path).read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None


def pi_model(read: Callable[[str], str | None] = read_text) -> str:
    """The board's model from the device tree ("Raspberry Pi 5 Model B Rev 1.0"), or an empty string."""
    text = read("/proc/device-tree/model")
    return text.strip("\x00 \n") if text else ""


def _os_name(read: Callable[[str], str | None]) -> str:
    for line in (read("/etc/os-release") or "").splitlines():
        key, _, value = line.partition("=")
        if key == "PRETTY_NAME":
            return value.strip().strip("\"'")
    return ""


def _memory(read: Callable[[str], str | None]) -> str:
    match = re.search(r"^MemTotal:\s*(\d+)\s*kB", read("/proc/meminfo") or "", re.MULTILINE)
    if match is None:
        return ""
    return f"{int(match.group(1)) / 1024 / 1024:.1f} GiB"


def system_facts(read: Callable[[str], str | None] = read_text) -> list[tuple[str, str]]:
    return [
        ("Host", socket.gethostname() or "unknown"),
        ("Model", pi_model(read) or "unknown"),
        ("OS", _os_name(read) or "unknown"),
        ("Kernel", platform.release() or "unknown"),
        ("Memory", _memory(read) or "unknown"),
        ("Python", platform.python_version()),
    ]


def cpu_temperature(read: Callable[[str], str | None] = read_text) -> float | None:
    """The CPU temperature in degrees Celsius, or None if the sensor can't be read."""
    text = read("/sys/class/thermal/thermal_zone0/temp")
    try:
        return int((text or "").strip()) / 1000
    except ValueError:
        return None


@dataclass(frozen=True)
class CpuTimes:
    busy: int  # jiffies
    total: int


def parse_proc_stat(text: str | None) -> CpuTimes | None:
    """The system-wide CPU times from the `cpu` line of /proc/stat. Idle is `idle` plus `iowait`."""
    for line in (text or "").splitlines():
        fields = line.split()
        if fields and fields[0] == "cpu":
            try:
                values = [int(field) for field in fields[1:]]
            except ValueError:
                return None
            if len(values) < 4:
                return None
            idle = values[3] + (values[4] if len(values) > 4 else 0)
            total = sum(values[:8])  # guest time is already counted in user
            return CpuTimes(total - idle, total)
    return None


def cpu_busy(prev: CpuTimes | None, cur: CpuTimes | None) -> float | None:
    """How busy the whole system was between two readings of /proc/stat, 0 to 100. None if it can't be told."""
    if prev is None or cur is None or cur.total <= prev.total:
        return None
    return 100 * max(0, cur.busy - prev.busy) / (cur.total - prev.total)
