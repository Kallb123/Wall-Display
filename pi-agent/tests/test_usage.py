"""Reading how busy and full the Pi is: /proc/stat, /proc/meminfo and the disk."""

import os
from pathlib import Path

import pytest

from wallcal_agent.hardware import DiskSpeed
from wallcal_agent.hardware.linux import LinuxSystemInfo, parse_cpu_times, parse_disk_sectors, parse_memory_usage

from .conftest import FakeClock

MEMINFO = "MemTotal:        2000000 kB\nMemFree:          100000 kB\nMemAvailable:    1500000 kB\n"


def stat(user: int, idle: int, iowait: int = 0, guest: int = 0) -> str:
    return f"cpu  {user} 0 0 {idle} {iowait} 0 0 0 {guest} 0\ncpu0 {user} 0 0 {idle} {iowait} 0 0 0 {guest} 0\nintr 1\n"


def test_busy_leaves_out_idle_and_waiting_for_the_disk_and_counts_guests_once() -> None:
    assert parse_cpu_times("cpu  10 20 30 400 50 6 7 8 9 9\n") == (81, 531)


@pytest.mark.parametrize("text", ["", "cpu  1 2 3\n", "cpu0 1 2 3 4 5 6 7 8\n", "cpu  1 2 x 4 5 6 7 8\n"])
def test_a_garbled_stat_gives_none(text: str) -> None:
    assert parse_cpu_times(text) is None


def test_cpu_usage_is_the_share_since_the_last_reading(tmp_path: Path) -> None:
    path, clock = tmp_path / "stat", FakeClock()
    info = LinuxSystemInfo(stat_path=path, clock=clock)

    path.write_text(stat(user=5000, idle=5000))
    assert info.cpu_usage() is None  # nothing to count from yet

    clock.advance(60)
    path.write_text(stat(user=5100, idle=5250, iowait=50))
    assert info.cpu_usage() == 25.0

    # Too soon after the last, so it says nothing and the next still counts from that one.
    clock.advance(1)
    path.write_text(stat(user=5200, idle=5250, iowait=50))
    assert info.cpu_usage() is None
    clock.advance(59)
    path.write_text(stat(user=5200, idle=5350, iowait=50))
    assert info.cpu_usage() == 50.0


def test_cpu_usage_stays_within_0_and_100_and_needs_time_to_have_passed(tmp_path: Path) -> None:
    path, clock = tmp_path / "stat", FakeClock()
    info = LinuxSystemInfo(stat_path=path, clock=clock)
    path.write_text(stat(user=100, idle=100, iowait=50))
    info.cpu_usage()

    clock.advance(60)
    path.write_text(stat(user=200, idle=100, iowait=40))  # iowait stepped back
    assert info.cpu_usage() == 100.0
    clock.advance(60)
    assert info.cpu_usage() is None  # the same totals


def test_memory_usage_counts_what_is_not_available() -> None:
    assert parse_memory_usage(MEMINFO) == 25.0


@pytest.mark.parametrize("text", ["", "MemTotal: 2000 kB\n", "MemTotal: 0 kB\nMemAvailable: 0 kB\n", "MemTotal:\n"])
def test_a_garbled_meminfo_gives_none(text: str) -> None:
    assert parse_memory_usage(text) is None


def test_disk_usage_is_what_df_says(monkeypatch: pytest.MonkeyPatch) -> None:
    # 1000 blocks, 700 free, of which 100 are kept back for root: 300 used of the 900 that count.
    result = os.statvfs_result((4096, 4096, 1000, 700, 600, 0, 0, 0, 0, 255))
    monkeypatch.setattr(os, "statvfs", lambda path: result)
    assert LinuxSystemInfo().disk_usage() == pytest.approx(100 / 3)


def disk(name: str, read: int, written: int) -> str:
    return f" 179 0 {name} 10 0 {read} 5 20 0 {written} 9 0 0 0 0 0 0 0 0\n"


def test_only_whole_disks_are_counted() -> None:
    names = ["mmcblk0", "mmcblk0p2", "mmcblk0boot0", "nvme0n1", "nvme0n1p1", "sda", "sda1", "loop0", "zram0", "dm-0"]
    text = "".join(disk(name, 1, 2) for name in names) + "short line\n"
    assert parse_disk_sectors(text) == {"mmcblk0": (1, 2), "nvme0n1": (1, 2), "sda": (1, 2)}


def test_disk_speed_is_what_was_read_and_written_since_the_last_reading(tmp_path: Path) -> None:
    path, clock = tmp_path / "diskstats", FakeClock()
    info = LinuxSystemInfo(diskstats_path=path, clock=clock)

    path.write_text(disk("mmcblk0", 1000, 1000))
    assert info.disk_speed() is None  # nothing to count from yet

    # A drive plugged in since doesn't count yet: its total goes back to before the last reading.
    clock.advance(64)
    path.write_text(disk("mmcblk0", 1000, 1640) + disk("sda", 9000, 9000))
    assert info.disk_speed() == DiskSpeed(0.0, 5120.0)

    # Too soon after the last, so it says nothing and the next still counts from that one.
    clock.advance(1)
    assert info.disk_speed() is None
    clock.advance(63)
    path.write_text(disk("mmcblk0", 1128, 1640) + disk("sda", 10, 9128))  # sda was put back, so it starts again
    assert info.disk_speed() == DiskSpeed(1024.0, 1024.0)


def test_files_that_are_not_there_give_none(tmp_path: Path) -> None:
    missing = tmp_path / "nope"
    info = LinuxSystemInfo(stat_path=missing, meminfo_path=missing, disk_path=missing, diskstats_path=missing)

    assert info.cpu_usage() is None
    assert info.memory_usage() is None
    assert info.disk_usage() is None
    assert info.disk_speed() is None
