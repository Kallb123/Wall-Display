import os
from pathlib import Path

import pytest

from wallcal_agent.kiosk_control import REQUEST_PATH, default_request_path, write_request


def test_the_request_path_is_the_hosts_own_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("WALLCAL_KIOSK_CONTROL_PATH")
    assert default_request_path() == REQUEST_PATH == Path("/run/wallcal-kiosk-control/request")

    # An empty value, as Compose passes when .env leaves it out, is the default too.
    monkeypatch.setenv("WALLCAL_KIOSK_CONTROL_PATH", "")
    assert default_request_path() == REQUEST_PATH


def test_the_variable_moves_the_request(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("WALLCAL_KIOSK_CONTROL_PATH", str(tmp_path / "request"))
    assert default_request_path() == tmp_path / "request"


def test_a_request_is_the_mode_on_a_line_readable_by_all(tmp_path: Path) -> None:
    path = tmp_path / "request"
    write_request(path, "console")

    assert path.read_text() == "console\n"
    assert os.stat(path).st_mode & 0o777 == 0o644


def test_a_request_replaces_the_one_before(tmp_path: Path) -> None:
    path = tmp_path / "request"
    write_request(path, "console")
    write_request(path, "kiosk")

    assert path.read_text() == "kiosk\n"
    assert [item.name for item in tmp_path.iterdir()] == ["request"]


def test_a_mode_that_isnt_one_is_refused(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="not a kiosk mode"):
        write_request(tmp_path / "request", "wall")
    assert list(tmp_path.iterdir()) == []


def test_a_missing_folder_is_an_os_error(tmp_path: Path) -> None:
    with pytest.raises(OSError):
        write_request(tmp_path / "missing" / "request", "console")
