"""The camera's off hours: the clock text, and the window, which may run across midnight."""

from datetime import datetime

import pytest

from wallcal_agent.off_hours import OffHours, parse_clock


def at(hour: int, minute: int = 0, second: int = 0) -> datetime:
    return datetime(2026, 1, 5, hour, minute, second)


@pytest.mark.parametrize(
    ("text", "minutes"),
    [("00:00", 0), ("0:00", 0), ("6:30", 390), ("06:30", 390), ("12:05", 725), ("23:00", 1380), ("23:59", 1439)],
)
def test_a_clock_is_minutes_after_midnight(text: str, minutes: int) -> None:
    assert parse_clock(text) == minutes


@pytest.mark.parametrize(
    "text", ["", "24:00", "23:60", "6", "6:3", "06:30:00", "ab:cd", "-1:00", " 6:30", "6:30 ", "1380", "6.30", "٣:٣٠"]
)
def test_anything_else_is_not_a_clock(text: str) -> None:
    with pytest.raises(ValueError, match=r"HH:MM|00:00 to 23:59"):
        parse_clock(text)


def test_a_window_within_a_day_has_its_start_inside_and_its_end_outside() -> None:
    window = OffHours(parse_clock("09:00"), parse_clock("17:30"))

    assert not window.contains(at(8, 59, 59))
    assert window.contains(at(9, 0))
    assert window.contains(at(12))
    assert window.contains(at(17, 29, 59))
    assert not window.contains(at(17, 30))
    assert not window.contains(at(23, 59))
    assert not window.contains(at(0, 0))


def test_a_window_across_midnight_covers_the_night() -> None:
    window = OffHours(parse_clock("23:00"), parse_clock("06:30"))

    assert not window.contains(at(22, 59, 59))
    assert window.contains(at(23, 0))
    assert window.contains(at(23, 59, 59))
    assert window.contains(at(0, 0))
    assert window.contains(at(3))
    assert window.contains(at(6, 29, 59))
    assert not window.contains(at(6, 30))
    assert not window.contains(at(12))


def test_a_window_that_starts_at_midnight_and_one_that_ends_at_midnight() -> None:
    morning = OffHours(0, parse_clock("07:00"))
    evening = OffHours(parse_clock("20:00"), 0)

    assert morning.contains(at(0, 0)) and morning.contains(at(6, 59)) and not morning.contains(at(7, 0))
    assert evening.contains(at(20, 0)) and evening.contains(at(23, 59)) and not evening.contains(at(0, 0))


def test_only_the_wall_time_matters_not_the_date() -> None:
    window = OffHours(parse_clock("23:00"), parse_clock("06:30"))

    assert window.contains(datetime(2030, 7, 1, 23, 30))
    assert not window.contains(datetime(1999, 12, 31, 12, 0))


def test_a_window_is_described_as_two_clocks() -> None:
    assert OffHours(23 * 60, 6 * 60 + 30).describe() == "23:00-06:30"
    assert OffHours(0, 9 * 60 + 5).describe() == "00:00-09:05"


@pytest.mark.parametrize("start, end", [(5, 5), (-1, 5), (5, 1440)])
def test_a_window_needs_two_different_minutes_of_the_day(start: int, end: int) -> None:
    with pytest.raises(ValueError):
        OffHours(start, end)
