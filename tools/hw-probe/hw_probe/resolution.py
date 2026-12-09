"""Switching the screen's mode for `hw-probe render --resolutions`.

The render probe can run its benchmark once per resolution, to compare them on the same Pi and monitor. Before
each run the HDMI output is switched to that mode with `wlr-randr`, as the kiosk's launcher does for its --mode.

- With a running compositor the probe switches the mode itself (`apply`), and puts the original mode back at
  the end (`restore`).
- When the probe starts its own compositor (cage or labwc), wlr-randr can only reach it from inside. So the
  compositor runs this module first (`python3 -m hw_probe.resolution`, see `helper_command`), which switches the
  mode, writes what it did to a status file and then becomes Chromium. The compositor exits with Chromium, so
  there is nothing to put back.

Without a rate, a resolution gets the listed mode of that size whose rate is closest to the current mode's, so
every resolution is measured at the same refresh rate where the monitor allows it.
"""

import argparse
import contextlib
import json
import os
import re
import sys
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from . import wayland
from .runner import CommandMissing, CommandTimeout, Runner, subprocess_runner

NAMED = {
    "720p": (1280, 720),
    "1080p": (1920, 1080),
    "1440p": (2560, 1440),
    "2160p": (3840, 2160),
    "4k": (3840, 2160),
}
# How long the monitor gets to settle on a new mode before Chromium starts.
SETTLE_SECONDS = 3.0
# A rate asked for matches a listed one this close (60 matches 59.940 and 60.000; the closest wins).
RATE_TOLERANCE_HZ = 0.5
WLR_RANDR_TIMEOUT = 15
PACKAGE_ROOT = Path(__file__).resolve().parents[1]
FORMS = "720p, 1080p, 1440p, 2160p (or 4k), WIDTHxHEIGHT, or any of those with @RATE"


@dataclass(frozen=True)
class Resolution:
    width: int
    height: int
    rate: float | None = None
    name: str = ""  # "1080p" when asked for by name

    @property
    def size(self) -> str:
        return f"{self.width}x{self.height}"

    @property
    def label(self) -> str:
        """How the report names it: as asked for, such as 1080p, 1920x1080 or 1080p@50."""
        rate = f"@{self.rate:g}" if self.rate is not None else ""
        return f"{self.name or self.size}{rate}"

    @property
    def spec(self) -> str:
        """A form `parse_resolution` reads back, for the helper's command line."""
        rate = f"@{self.rate:g}" if self.rate is not None else ""
        return f"{self.size}{rate}"


def parse_resolution(text: str) -> Resolution:
    """One resolution: a name (1080p), WIDTHxHEIGHT, either with @RATE. Raises ValueError."""
    found = re.fullmatch(r"\s*(\d+p|4k|\d+x\d+)\s*(?:@\s*(\d+(?:\.\d+)?)\s*(?:hz)?)?\s*", text.lower())
    if found is None:
        raise ValueError(text)
    size, rate_text = found.groups()
    name = ""
    if size in NAMED:
        width, height = NAMED[size]
        name = "2160p" if size == "4k" else size
    elif "x" in size:
        width, height = (int(part) for part in size.split("x"))
    else:
        raise ValueError(text)
    rate = float(rate_text) if rate_text is not None else None
    if not (320 <= width <= 7680 and 200 <= height <= 4320) or (rate is not None and not 1 <= rate <= 500):
        raise ValueError(text)
    return Resolution(width, height, rate, name)


def resolutions_arg(text: str) -> tuple[Resolution, ...]:
    """The argparse type of --resolutions: a comma-separated list, each different."""
    found: list[Resolution] = []
    for part in text.split(","):
        if not part.strip():
            continue
        try:
            resolution = parse_resolution(part)
        except ValueError:
            raise argparse.ArgumentTypeError(f"{part.strip()!r} is not a resolution: use {FORMS}") from None
        if any((r.width, r.height, r.rate) == (resolution.width, resolution.height, resolution.rate) for r in found):
            raise argparse.ArgumentTypeError(f"{resolution.label} is listed twice")
        found.append(resolution)
    if not found:
        raise argparse.ArgumentTypeError(f"give at least one resolution: {FORMS}")
    return tuple(found)


# ---------------------------------------------------------------------------------------------------------------
# Choosing and setting a mode


class ModeError(Exception):
    """wlr-randr could not list or set the mode."""


class NotOffered(ModeError):
    """The monitor does not list the mode asked for."""


@dataclass(frozen=True)
class OutputModes:
    name: str
    modes: tuple[wayland.Mode, ...]

    @property
    def current(self) -> wayland.Mode | None:
        return next((mode for mode in self.modes if mode.current), None)


@dataclass(frozen=True)
class Applied:
    output: str
    mode: wayland.Mode  # the listed mode asked for
    previous: wayland.Mode | None
    after: wayland.Mode | None = None  # what wlr-randr listed as current once it was set; None if no listed mode

    @property
    def landed(self) -> bool:
        """Whether the output really is in the mode asked for, as far as wlr-randr can tell."""
        return self.after is not None and _same(self.after, self.mode)

    def describe(self) -> str:
        """For the report: the mode, and what wlr-randr showed instead if it is not in it."""
        text = f"{self.output} at {self.mode}"
        if not self.landed:
            shown = str(self.after) if self.after else "no listed mode as current (a custom mode?)"
            text += f", but wlr-randr then showed {shown}"
        return text


def _same(one: wayland.Mode, other: wayland.Mode) -> bool:
    return (one.width, one.height, one.millihertz) == (other.width, other.height, other.millihertz)


def choose_mode(
    want: Resolution, modes: Sequence[wayland.Mode], like: wayland.Mode | None = None
) -> wayland.Mode | None:
    """The listed mode to use for `want`, or None if there is none of that size (and rate, if one was given)."""
    same = [mode for mode in modes if (mode.width, mode.height) == (want.width, want.height)]
    if want.rate is not None:
        target = want.rate
        same = [mode for mode in same if abs(mode.hz - target) <= RATE_TOLERANCE_HZ]
    else:
        target = like.hz if like is not None else 60.0
    if not same:
        return None
    # Closest to the rate wanted; between two as close, the higher.
    return min(same, key=lambda mode: (abs(mode.hz - target), -mode.millihertz))


def _wlr_randr(runner: Runner, argv: list[str], env: Mapping[str, str] | None) -> str:
    try:
        result = runner(["wlr-randr", *argv], env=env, timeout=WLR_RANDR_TIMEOUT)
    except CommandMissing:
        raise ModeError("wlr-randr is not installed (sudo apt install wlr-randr)") from None
    except CommandTimeout as error:
        raise ModeError(str(error)) from None
    if not result.ok:
        raise ModeError(f"wlr-randr failed: {result.first_error_line() or f'status {result.returncode}'}")
    return result.stdout


def find_output(runner: Runner, env: Mapping[str, str] | None = None) -> OutputModes:
    """The output to switch: the first one that is on, else the first listed (as the kiosk's launcher)."""
    text = _wlr_randr(runner, [], env)
    outputs = wayland.parse_wlr_randr(text)
    chosen = next((output for output in outputs if output.enabled), outputs[0] if outputs else None)
    if chosen is None:
        raise ModeError("wlr-randr listed no outputs")
    return OutputModes(chosen.name, tuple(wayland.parse_wlr_randr_modes(text).get(chosen.name, [])))


def set_mode(runner: Runner, output: str, mode: wayland.Mode, env: Mapping[str, str] | None = None) -> None:
    _wlr_randr(runner, ["--output", output, "--mode", mode.arg], env)


def _offered(modes: Sequence[wayland.Mode]) -> str:
    sizes: list[str] = []
    for mode in modes:
        if mode.size not in sizes:
            sizes.append(mode.size)
    return ", ".join(sizes) or "no modes"


def apply(
    want: Resolution,
    runner: Runner,
    env: Mapping[str, str] | None = None,
    sleep: Callable[[float], None] = time.sleep,
    like: wayland.Mode | None = None,
) -> Applied:
    """Switches the output to `want` and waits for the monitor to settle. Raises NotOffered or ModeError.

    `like` is the mode whose rate to match when `want` has none; by default the output's current one.
    """
    output = find_output(runner, env)
    previous = output.current
    mode = choose_mode(want, output.modes, like or previous)
    if mode is None:
        rate = f" at {want.rate:g} Hz" if want.rate is not None else ""
        raise NotOffered(f"{output.name} does not offer {want.size}{rate} (it offers {_offered(output.modes)})")
    if previous is not None and _same(previous, mode):
        return Applied(output.name, mode, previous, previous)
    set_mode(runner, output.name, mode, env)
    sleep(SETTLE_SECONDS)
    # Read it back: wlr-randr sets a custom mode, rather than failing, when what it is given matches no listed one.
    try:
        after = find_output(runner, env).current
    except ModeError:
        after = None
    return Applied(output.name, mode, previous, after)


def restore(runner: Runner, output: OutputModes, env: Mapping[str, str] | None = None) -> wayland.Mode | None:
    """Puts the output back in the mode it had. Returns that mode, or None if it had none to go back to."""
    if output.current is None:
        return None
    set_mode(runner, output.name, output.current, env)
    return output.current


def screen_matches(want: Resolution, width: int, height: int) -> bool:
    """Whether the screen the page saw, in device pixels, is `want` (either way round, for a rotated output)."""
    return (width, height) in ((want.width, want.height), (want.height, want.width))


# ---------------------------------------------------------------------------------------------------------------
# The helper that runs inside a compositor the probe started


def helper_command(want: Resolution, status_path: str, command: list[str]) -> list[str]:
    """Runs `command` (Chromium) after switching to `want`, inside the compositor. Needs `helper_env()`."""
    return [sys.executable, "-m", "hw_probe.resolution", "--mode", want.spec, "--status", status_path, "--", *command]


def helper_env(environ: Mapping[str, str] | None = None) -> dict[str, str]:
    """PYTHONPATH for the helper, so `-m hw_probe.resolution` finds this folder whatever the working directory."""
    existing = (os.environ if environ is None else environ).get("PYTHONPATH")
    return {"PYTHONPATH": os.pathsep.join([os.fspath(PACKAGE_ROOT), *([existing] if existing else [])])}


def write_status(path: str, status: dict[str, Any]) -> None:
    temporary = f"{path}.tmp"
    with open(temporary, "w", encoding="utf-8") as handle:
        json.dump(status, handle)
    os.replace(temporary, path)


def read_status(path: str) -> dict[str, Any] | None:
    """What the helper wrote, or None if it has not written anything (yet)."""
    try:
        with open(path, encoding="utf-8") as handle:
            text = handle.read()
    except OSError:
        return None
    if not text.strip():
        return None
    with contextlib.suppress(ValueError):
        status = json.loads(text)
        if isinstance(status, dict):
            return status
    return None


def helper_main(
    argv: list[str] | None = None,
    runner: Runner | None = None,
    sleep: Callable[[float], None] = time.sleep,
    execvp: Callable[[str, list[str]], Any] = os.execvp,
) -> int:
    """Switches the mode, writes the status file, then becomes the command. Returns 3 if the mode was not set."""
    parser = argparse.ArgumentParser(prog="python3 -m hw_probe.resolution")
    parser.add_argument("--mode", required=True, type=parse_resolution)
    parser.add_argument("--status", required=True)
    parser.add_argument("command", nargs=argparse.REMAINDER)
    args = parser.parse_args(argv)
    command = args.command[1:] if args.command[:1] == ["--"] else args.command
    if not command:
        parser.error("give the command to run after --")
    try:
        applied = apply(args.mode, runner or subprocess_runner(), None, sleep)
    except ModeError as error:
        write_status(args.status, {"ok": False, "not_offered": isinstance(error, NotOffered), "error": str(error)})
        print(f"hw-probe: {error}", file=sys.stderr)
        return 3
    write_status(
        args.status,
        {
            "ok": True,
            "output": applied.output,
            "mode": str(applied.mode),
            "previous": str(applied.previous) if applied.previous else None,
            "after": str(applied.after) if applied.after else None,
            "landed": applied.landed,
            "detail": applied.describe(),
        },
    )
    # Goes to the Chromium log, which the probe quotes if the page sends nothing.
    print(f"hw-probe: {applied.describe()} (was {applied.previous or 'unknown'})", file=sys.stderr, flush=True)
    execvp(command[0], command)
    return 0  # only reached when execvp is replaced in a test


if __name__ == "__main__":
    sys.exit(helper_main())
