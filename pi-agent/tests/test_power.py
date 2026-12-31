"""Reading what the power meter (pi/power-meter) leaves for the agent."""

from pathlib import Path

import pytest

from wallcal_agent.hardware.linux import LinuxSystemInfo


def info(tmp_path: Path, status: str | None, uptime: float = 3600.0) -> LinuxSystemInfo:
    (tmp_path / "uptime").write_text(f"{uptime} 7000.00\n")
    if status is not None:
        (tmp_path / "status").write_text(status)
    return LinuxSystemInfo(uptime_path=tmp_path / "uptime", power_path=tmp_path / "status")


def test_the_measurement_is_corrected_to_what_the_pi_draws(tmp_path: Path) -> None:
    status = "# Written by wallcal-power-meter: a=b\nmilliwatts=3000\nuptime=3595\n"
    assert info(tmp_path, status).power_estimate() == pytest.approx(3 * 1.1451 + 0.5879)


def test_no_meter_gives_none(tmp_path: Path) -> None:
    assert info(tmp_path, None).power_estimate() is None


def test_a_meter_that_has_stopped_gives_none(tmp_path: Path) -> None:
    status = "milliwatts=3000\nuptime=3600\n"
    assert info(tmp_path, status, uptime=3660).power_estimate() is not None
    assert info(tmp_path, status, uptime=3661).power_estimate() is None


@pytest.mark.parametrize(
    "status", ["", "milliwatts=3000\n", "milliwatts=-3\nuptime=3600\n", "milliwatts=x\nuptime=1\n"]
)
def test_a_garbled_status_gives_none(tmp_path: Path, status: str) -> None:
    assert info(tmp_path, status).power_estimate() is None


def test_the_path_can_come_from_the_environment(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    (tmp_path / "uptime").write_text("3600.0 7000.00\n")
    (tmp_path / "power").write_text("milliwatts=1000\nuptime=3600\n")
    monkeypatch.setenv("WALLCAL_POWER_METER_PATH", str(tmp_path / "power"))
    assert LinuxSystemInfo(uptime_path=tmp_path / "uptime").power_estimate() == pytest.approx(1.733)
