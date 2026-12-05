"""The saved camera switch (state.py)."""

import json
import logging
import os
from pathlib import Path

import pytest

from wallcal_agent.state import STATE_PATH, load_camera_switch, save_camera_switch


def test_the_default_path_is_in_the_services_state_directory() -> None:
    assert STATE_PATH == "/var/lib/wallcal-agent/state.json"


def test_a_missing_file_is_on_and_says_nothing(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.WARNING):
        assert load_camera_switch(str(tmp_path / "state.json")) is True

    assert caplog.records == []


def test_a_missing_key_is_on_and_says_nothing(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    path = tmp_path / "state.json"
    path.write_text('{"other": 1}')

    with caplog.at_level(logging.WARNING):
        assert load_camera_switch(str(path)) is True

    assert caplog.records == []


@pytest.mark.parametrize(("saved", "expected"), [("ON", True), ("OFF", False)])
def test_a_saved_value_is_read(tmp_path: Path, saved: str, expected: bool) -> None:
    path = tmp_path / "state.json"
    path.write_text(json.dumps({"camera": saved}))

    assert load_camera_switch(str(path)) is expected


@pytest.mark.parametrize(
    "text",
    ["{not json", "", "[]", '"OFF"', "null", '{"camera": "off"}', '{"camera": false}', '{"camera": null}'],
)
def test_a_bad_file_is_on_with_one_warning(tmp_path: Path, caplog: pytest.LogCaptureFixture, text: str) -> None:
    path = tmp_path / "state.json"
    path.write_text(text)

    with caplog.at_level(logging.WARNING):
        assert load_camera_switch(str(path)) is True

    assert len([r for r in caplog.records if r.levelno == logging.WARNING]) == 1


def test_a_file_that_is_not_text_is_on_with_one_warning(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    path = tmp_path / "state.json"
    path.write_bytes(b"\xff\xfe\x00")

    with caplog.at_level(logging.WARNING):
        assert load_camera_switch(str(path)) is True

    assert len(caplog.records) == 1


def test_a_directory_in_the_files_place_is_on_with_one_warning(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    path = tmp_path / "state.json"
    path.mkdir()

    with caplog.at_level(logging.WARNING):
        assert load_camera_switch(str(path)) is True

    assert len(caplog.records) == 1


@pytest.mark.parametrize("on", [True, False])
def test_what_is_saved_is_read_back(tmp_path: Path, on: bool) -> None:
    path = str(tmp_path / "state.json")

    save_camera_switch(path, on)

    assert load_camera_switch(path) is on
    assert json.loads(Path(path).read_text()) == {"camera": "ON" if on else "OFF"}


def test_saving_again_replaces_the_value(tmp_path: Path) -> None:
    path = str(tmp_path / "state.json")

    save_camera_switch(path, False)
    save_camera_switch(path, True)

    assert load_camera_switch(path) is True


def test_saving_keeps_the_other_keys(tmp_path: Path) -> None:
    path = tmp_path / "state.json"
    path.write_text(json.dumps({"camera": "ON", "future": {"a": [1, 2]}}))

    save_camera_switch(str(path), False)

    assert json.loads(path.read_text()) == {"camera": "OFF", "future": {"a": [1, 2]}}


def test_saving_over_a_bad_file_makes_it_good(tmp_path: Path) -> None:
    path = tmp_path / "state.json"
    path.write_text("{not json")

    save_camera_switch(str(path), False)

    assert json.loads(path.read_text()) == {"camera": "OFF"}


def test_saving_leaves_no_temporary_file_behind(tmp_path: Path) -> None:
    save_camera_switch(str(tmp_path / "state.json"), False)
    save_camera_switch(str(tmp_path / "state.json"), True)

    assert os.listdir(tmp_path) == ["state.json"]


def test_saving_is_a_rename_so_a_failed_write_keeps_the_old_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "state.json"
    save_camera_switch(str(path), False)

    def broken(source: str, target: str) -> None:
        raise OSError("disk gone")

    monkeypatch.setattr(os, "replace", broken)
    with pytest.raises(OSError):
        save_camera_switch(str(path), True)

    assert json.loads(path.read_text()) == {"camera": "OFF"}
    assert os.listdir(tmp_path) == ["state.json"]


def test_an_unwritable_directory_raises_oserror(tmp_path: Path) -> None:
    with pytest.raises(OSError):
        save_camera_switch(str(tmp_path / "missing" / "state.json"), False)
