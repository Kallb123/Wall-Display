"""The hours in which the camera is to be off, whatever its switch says (`off_hours` of a camera input).

Plain stdlib, like fusion.py, so the code that decides whether the camera is allowed needs nothing installed. The window
is on the wall clock of the Pi (local time), written `HH:MM` to `HH:MM`, and it may cross midnight: from 23:00 to 06:30
is the night. The start is inside the window and the end is outside it, so from 22:00 to 23:00 the camera is off at
22:59 and back on at 23:00. Pure: it is told the moment and keeps no clock, so a test can ask about any time.
"""

import re
from dataclasses import dataclass
from datetime import datetime

_CLOCK = re.compile(r"^([0-9]{1,2}):([0-9]{2})$")
MINUTES_PER_DAY = 24 * 60


def parse_clock(text: str) -> int:
    """`HH:MM` (or `H:MM`), 00:00 to 23:59, as minutes after midnight. Raises ValueError for anything else."""
    match = _CLOCK.match(text) if isinstance(text, str) else None
    if match is None:
        raise ValueError("must be a time of day as HH:MM, 24 hours, such as 23:00")
    hours, minutes = int(match.group(1)), int(match.group(2))
    if hours > 23 or minutes > 59:
        raise ValueError("must be a time of day from 00:00 to 23:59")
    return hours * 60 + minutes


@dataclass(frozen=True)
class OffHours:
    """A daily window, from `start` up to but not including `end`, which may run past midnight."""

    # Minutes after midnight, 0 to 1439: the config's `from`. The camera is off from this minute on.
    start: int
    # Minutes after midnight, 0 to 1439: the config's `to`. The camera is allowed again from this minute on. Never
    # the same as `start`: that would be no time at all, or all of it, and the config refuses it.
    end: int

    def __post_init__(self) -> None:
        if not (0 <= self.start < MINUTES_PER_DAY and 0 <= self.end < MINUTES_PER_DAY) or self.start == self.end:
            raise ValueError("off_hours needs two different minutes of the day, 0 to 1439")

    def contains(self, moment: datetime) -> bool:
        """Whether `moment`, read as the local wall time it carries, is inside the window."""
        now = moment.hour * 60 + moment.minute
        if self.start < self.end:
            return self.start <= now < self.end
        # Across midnight: from the start to the end of the day, or from the start of the day up to the end.
        return now >= self.start or now < self.end

    def describe(self) -> str:
        """`23:00-06:30`, for the log."""
        return f"{_clock(self.start)}-{_clock(self.end)}"


def _clock(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}"
