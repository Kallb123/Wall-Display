"""Setting the screen's mode and rotation for `hw-probe render`.

When the probe starts its own compositor, the screen is given the kiosk's mode and rotation (WALLCAL_MODE and
WALLCAL_ROTATE in /etc/wallcal-kiosk/kiosk.conf, or --mode and --rotate), as the kiosk's launcher gives its own:
otherwise the benchmark would run at the monitor's preferred mode, unrotated, which is not what the wall shows.

The render probe can also run its benchmark once per resolution (--resolutions), to compare them on the same Pi
and monitor. Before each run the HDMI output is switched to that mode with `wlr-randr`, as the kiosk's launcher
does for its --mode.

- With a running compositor the probe switches the mode itself (`apply`), and puts the original mode back at
  the end (`restore`).
- When the probe starts its own compositor (cage or labwc), wlr-randr can only reach it from inside. So the
  compositor runs this module first (`python3 -m hw_probe.resolution`, see `helper_command`), which switches the
  mode and the rotation in one wlr-randr call, as the launcher does, writes what it did to a status file and then
  becomes Chromium. The compositor exits with Chromium, so there is nothing to put back.

Without a rate, a resolution gets the listed mode of that size whose rate is closest to the current mode's, so
every resolution is measured at the same refresh rate where the monitor allows it.
"""

import argparse
import contextlib
import json
import os
import re
import shlex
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
# The kiosk's settings, written by kiosk/setup.sh and read by its launcher.
KIOSK_CONF = "/etc/wallcal-kiosk/kiosk.conf"
ROTATIONS = (0, 90, 180, 270)
# What --mode and --rotate take to mean "as the kiosk has it" (their default).
FROM_KIOSK = "kiosk"
# How a portrait screen is turned (--rotate-by): by the compositor (wlr-randr --transform, as the kiosk does), or by
# the page, which turns its portrait stage with a CSS transform on an output left unrotated.
ROTATE_BY = ("output", "page")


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
    transform: str | None = None  # wlr-randr's Transform, such as normal or 90

    @property
    def current(self) -> wayland.Mode | None:
        return next((mode for mode in self.modes if mode.current), None)


@dataclass(frozen=True)
class Applied:
    output: str
    mode: wayland.Mode | None  # the listed mode asked for; None to leave the monitor's own
    previous: wayland.Mode | None
    after: wayland.Mode | None = None  # what wlr-randr listed as current once it was set; None if no listed mode
    rotate: int | None = None  # the rotation asked for; None to leave it
    transform: str | None = None  # wlr-randr's Transform once it was set

    @property
    def mode_landed(self) -> bool:
        if self.mode is None:
            return True
        return self.after is not None and _same(self.after, self.mode)

    @property
    def rotation_landed(self) -> bool:
        # A listing without a Transform line says nothing either way.
        return self.rotate is None or self.transform is None or self.transform == transform_name(self.rotate)

    @property
    def landed(self) -> bool:
        """Whether the output really is in the mode and rotation asked for, as far as wlr-randr can tell."""
        return self.mode_landed and self.rotation_landed

    def describe(self) -> str:
        """For the report: the mode and rotation, and what wlr-randr showed instead if they did not take."""
        if self.mode is not None:
            text = f"{self.output} at {self.mode}"
        else:
            text = f"{self.output} at its own mode" + (f", {self.after}" if self.after else "")
        if self.rotate is not None:
            text += f", {rotation_text(self.rotate)}"
        wrong: list[str] = []
        if not self.mode_landed:
            wrong.append(str(self.after) if self.after else "no listed mode as current (a custom mode?)")
        if not self.rotation_landed:
            wrong.append(f"the transform {self.transform}")
        if wrong:
            text += f", but wlr-randr then showed {' and '.join(wrong)}"
        return text


def transform_name(rotate: int) -> str:
    """wlr-randr's name for a rotation: what --transform takes and what its listing shows."""
    return "normal" if rotate == 0 else str(rotate)


def rotation_text(rotate: int) -> str:
    return "unrotated" if rotate == 0 else f"rotated {rotate}"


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
    modes = tuple(wayland.parse_wlr_randr_modes(text).get(chosen.name, []))
    return OutputModes(chosen.name, modes, chosen.transform)


def set_mode(
    runner: Runner,
    output: str,
    mode: wayland.Mode | None,
    env: Mapping[str, str] | None = None,
    rotate: int | None = None,
) -> None:
    """One wlr-randr call for the mode and the rotation, as the kiosk's launcher makes."""
    argv = ["--output", output]
    if mode is not None:
        argv += ["--mode", mode.arg]
    if rotate is not None:
        argv += ["--transform", transform_name(rotate)]
    _wlr_randr(runner, argv, env)


def _offered(modes: Sequence[wayland.Mode]) -> str:
    sizes: list[str] = []
    for mode in modes:
        if mode.size not in sizes:
            sizes.append(mode.size)
    return ", ".join(sizes) or "no modes"


def apply(
    want: Resolution | None,
    runner: Runner,
    env: Mapping[str, str] | None = None,
    sleep: Callable[[float], None] = time.sleep,
    like: wayland.Mode | None = None,
    rotate: int | None = None,
) -> Applied:
    """Switches the output to `want` and `rotate` and waits for the monitor to settle. Raises NotOffered or ModeError.

    None leaves that one as it is. `like` is the mode whose rate to match when `want` has none; by default the
    output's current one.
    """
    output = find_output(runner, env)
    previous = output.current
    mode = None
    if want is not None:
        mode = choose_mode(want, output.modes, like or previous)
        if mode is None:
            rate = f" at {want.rate:g} Hz" if want.rate is not None else ""
            raise NotOffered(f"{output.name} does not offer {want.size}{rate} (it offers {_offered(output.modes)})")
    new_mode = mode if mode is not None and (previous is None or not _same(previous, mode)) else None
    new_rotate = rotate if rotate is not None and output.transform != transform_name(rotate) else None
    if new_mode is None and new_rotate is None:
        return Applied(output.name, mode, previous, previous, rotate, output.transform)
    set_mode(runner, output.name, new_mode, env, new_rotate)
    sleep(SETTLE_SECONDS)
    # Read it back: wlr-randr sets a custom mode, rather than failing, when what it is given matches no listed one.
    try:
        now = find_output(runner, env)
    except ModeError:
        return Applied(output.name, mode, previous, None, rotate, None)
    return Applied(output.name, mode, previous, now.current, rotate, now.transform)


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
# The kiosk's mode and rotation


@dataclass(frozen=True)
class Screen:
    """The mode and rotation to give a compositor the probe starts. None and 0 leave the monitor's own."""

    mode: Resolution | None
    rotate: int
    source: str  # where they came from, for the report

    @property
    def needed(self) -> bool:
        """Whether there is anything to set, as the launcher sees it: it leaves auto and 0 alone."""
        return self.mode is not None or self.rotate != 0

    def describe(self) -> str:
        mode = self.mode.label if self.mode is not None else "the monitor's own mode"
        return f"{mode}, {rotation_text(self.rotate)}"


def mode_arg(text: str) -> str | Resolution:
    """The argparse type of --mode: kiosk, auto or one resolution."""
    if text.strip().lower() in (FROM_KIOSK, "auto"):
        return text.strip().lower()
    try:
        return parse_resolution(text)
    except ValueError:
        raise argparse.ArgumentTypeError(f"{text!r} is not a mode: use kiosk, auto or {FORMS}") from None


def rotate_arg(text: str) -> str | int:
    """The argparse type of --rotate: kiosk, or 0, 90, 180 or 270."""
    if text.strip().lower() == FROM_KIOSK:
        return FROM_KIOSK
    with contextlib.suppress(ValueError):
        if int(text) in ROTATIONS:
            return int(text)
    raise argparse.ArgumentTypeError(f"{text!r} is not a rotation: use kiosk, 0, 90, 180 or 270")


def kiosk_conf_path(environ: Mapping[str, str] | None = None) -> str:
    """The kiosk's config: WALLCAL_KIOSK_CONF if set, as the launcher reads it, else /etc/wallcal-kiosk/kiosk.conf."""
    return (os.environ if environ is None else environ).get("WALLCAL_KIOSK_CONF") or KIOSK_CONF


def rotate_by_arg(text: str) -> tuple[str, ...]:
    """The argparse type of --rotate-by: output, page, or both comma-separated to compare them."""
    found: list[str] = []
    for part in text.split(","):
        word = part.strip().lower()
        if not word:
            continue
        if word not in ROTATE_BY:
            raise argparse.ArgumentTypeError(f"{part.strip()!r} is not a way to rotate: use output, page or both")
        if word in found:
            raise argparse.ArgumentTypeError(f"{word} is listed twice")
        found.append(word)
    if not found:
        raise argparse.ArgumentTypeError("give output, page or both")
    return tuple(found)


def page_angle(rotate: int) -> int:
    """The CSS rotate() angle (clockwise) that turns the page as `wlr-randr --transform <rotate>` turns the output.

    A wl_output transform of 90 is "90 degrees counter-clockwise": the compositor turns what it draws that way. So the
    page turns its stage the other way round from the number: 270 is rotate(90deg).
    """
    return (360 - rotate) % 360


def read_kiosk_conf(path: str) -> dict[str, str] | None:
    """The NAME=value lines of the kiosk's config (setup.sh writes them shell-quoted), or None if it can't be read."""
    try:
        with open(path, encoding="utf-8") as handle:
            text = handle.read()
    except OSError:
        return None
    values: dict[str, str] = {}
    for line in text.splitlines():
        found = re.fullmatch(r"\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)", line)
        if found is None:
            continue
        try:
            words = shlex.split(found.group(2), comments=True)
        except ValueError:
            continue
        values[found.group(1)] = words[0] if words else ""
    return values


def kiosk_screen(
    mode: str | Resolution = FROM_KIOSK, rotate: str | int = FROM_KIOSK, conf_path: str | None = None
) -> tuple[Screen, list[str]]:
    """The mode and rotation to use, from --mode and --rotate, and the kiosk's config for those left as `kiosk`.

    Also returns what was wrong with the config, if anything, for the report. A value the launcher would not
    use counts as the monitor's own, as it does there.
    """
    conf_path = conf_path or kiosk_conf_path()
    problems: list[str] = []
    conf: dict[str, str] | None = None
    if FROM_KIOSK in (mode, rotate):
        conf = read_kiosk_conf(conf_path)
    from_conf: list[str] = []
    chosen_mode: Resolution | None = None
    if isinstance(mode, Resolution):
        chosen_mode = mode
    elif mode == FROM_KIOSK and conf is not None:
        text = conf.get("WALLCAL_MODE", "auto") or "auto"
        from_conf.append("mode")
        if text != "auto":
            try:
                chosen_mode = parse_resolution(text)
            except ValueError:
                problems.append(f"WALLCAL_MODE={text!r} in {conf_path} is not a mode, so it is left as the monitor's")
    chosen_rotate = 0
    if isinstance(rotate, int):
        chosen_rotate = rotate
    elif rotate == FROM_KIOSK and conf is not None:
        text = conf.get("WALLCAL_ROTATE", "0") or "0"
        from_conf.append("rotation")
        if text in {str(r) for r in ROTATIONS}:
            chosen_rotate = int(text)
        else:
            problems.append(f"WALLCAL_ROTATE={text!r} in {conf_path} is not 0, 90, 180 or 270, so it is left at 0")
    if from_conf:
        source = f"the kiosk's {' and '.join(from_conf)} in {conf_path}"
    elif conf is None and FROM_KIOSK in (mode, rotate):
        source = f"no kiosk config at {conf_path}"
    else:
        source = "--mode and --rotate"
    if from_conf and (mode != FROM_KIOSK or rotate != FROM_KIOSK):
        source += ", with --mode or --rotate"
    return Screen(chosen_mode, chosen_rotate, source), problems


# ---------------------------------------------------------------------------------------------------------------
# The helper that runs inside a compositor the probe started


def helper_command(
    want: Resolution | None, status_path: str, command: list[str], rotate: int | None = None
) -> list[str]:
    """Runs `command` (Chromium) after switching to `want` and `rotate`, inside the compositor. Needs `helper_env()`.

    None leaves that one as the compositor has it.
    """
    argv = [sys.executable, "-m", "hw_probe.resolution", "--mode", want.spec if want is not None else "auto"]
    if rotate is not None:
        argv += ["--rotate", str(rotate)]
    return [*argv, "--status", status_path, "--", *command]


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
    parser.add_argument("--mode", default="auto", type=lambda text: None if text == "auto" else parse_resolution(text))
    parser.add_argument("--rotate", type=int, choices=ROTATIONS)
    parser.add_argument("--status", required=True)
    parser.add_argument("command", nargs=argparse.REMAINDER)
    args = parser.parse_args(argv)
    command = args.command[1:] if args.command[:1] == ["--"] else args.command
    if not command:
        parser.error("give the command to run after --")
    try:
        applied = apply(args.mode, runner or subprocess_runner(), None, sleep, rotate=args.rotate)
    except ModeError as error:
        write_status(args.status, {"ok": False, "not_offered": isinstance(error, NotOffered), "error": str(error)})
        print(f"hw-probe: {error}", file=sys.stderr)
        return 3
    write_status(
        args.status,
        {
            "ok": True,
            "output": applied.output,
            "mode": str(applied.mode or applied.after or "its own mode"),
            "previous": str(applied.previous) if applied.previous else None,
            "rotate": applied.rotate,
            "transform": applied.transform,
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
