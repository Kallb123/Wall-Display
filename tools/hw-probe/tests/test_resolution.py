import argparse
import json
import os
import stat
import subprocess
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path

import pytest

from hw_probe import render, resolution, wayland
from hw_probe.context import Context
from hw_probe.report import Status
from hw_probe.resolution import Resolution
from hw_probe.runner import CommandMissing, Result
from hw_probe.wayland import Mode

from .fakes import FakeRunner, result
from .test_render import check, parse, sample_results

LISTING = """\
HDMI-A-1 "Samsung Electric Company Odyssey G80SD (HDMI-A-1)"
  Make: Samsung Electric Company
  Enabled: yes
  Modes:
    3840x2160 px, 60.000000 Hz (preferred)
    3840x2160 px, 30.000000 Hz
    2560x1440 px, 59.951002 Hz (current)
    1920x1080 px, 60.000000 Hz
    1920x1080 px, 59.940060 Hz
    1920x1080 px, 50.000000 Hz
  Position: 0,0
  Transform: normal
  Scale: 1.000000
HDMI-A-2 "Unknown"
  Enabled: no
  Modes:
    1280x720 px, 60.000000 Hz (preferred)
"""

UHD60 = Mode(3840, 2160, 60000, preferred=True)
UHD30 = Mode(3840, 2160, 30000)
QHD = Mode(2560, 1440, 59951, current=True)
FHD60 = Mode(1920, 1080, 60000)
FHD5994 = Mode(1920, 1080, 59940)
FHD50 = Mode(1920, 1080, 50000)


# -- parsing what is asked for


@pytest.mark.parametrize(
    ("text", "want", "label"),
    [
        ("1080p", Resolution(1920, 1080, None, "1080p"), "1080p"),
        (" 1440P ", Resolution(2560, 1440, None, "1440p"), "1440p"),
        ("2160p", Resolution(3840, 2160, None, "2160p"), "2160p"),
        ("4k", Resolution(3840, 2160, None, "2160p"), "2160p"),
        ("720p@50", Resolution(1280, 720, 50.0, "720p"), "720p@50"),
        ("1920x1080", Resolution(1920, 1080), "1920x1080"),
        ("2560x1440@59.951Hz", Resolution(2560, 1440, 59.951), "2560x1440@59.951"),
    ],
)
def test_parse_resolution(text: str, want: Resolution, label: str):
    assert resolution.parse_resolution(text) == want
    assert want.label == label
    assert resolution.parse_resolution(want.spec) == Resolution(want.width, want.height, want.rate)


@pytest.mark.parametrize("text", ["", "1080", "999p", "1920x", "x1080", "1920x1080@", "10x10", "1920x1080@0", "hd"])
def test_parse_resolution_rejects(text: str):
    with pytest.raises(ValueError):
        resolution.parse_resolution(text)


def test_resolutions_arg():
    assert [r.label for r in resolution.resolutions_arg("1080p,1440p, 2160p,")] == ["1080p", "1440p", "2160p"]
    assert [r.label for r in resolution.resolutions_arg("1080p@60,1080p@50")] == ["1080p@60", "1080p@50"]
    for text, message in (
        ("", "at least one"),
        (",", "at least one"),
        ("1080p,nope", "'nope' is not a resolution"),
        ("4k,2160p", "2160p is listed twice"),
    ):
        with pytest.raises(argparse.ArgumentTypeError, match=message):
            resolution.resolutions_arg(text)


def test_render_option():
    args = parse("--resolutions", "1080p,1440p,2160p")
    assert [r.size for r in args.resolutions] == ["1920x1080", "2560x1440", "3840x2160"]
    assert parse().resolutions is None
    with pytest.raises(SystemExit):
        parse("--resolutions", "huge")


# -- wlr-randr's modes and choosing one


def test_parse_wlr_randr_modes():
    modes = wayland.parse_wlr_randr_modes(LISTING)
    assert modes == {
        "HDMI-A-1": [UHD60, UHD30, QHD, FHD60, FHD5994, FHD50],
        "HDMI-A-2": [Mode(1280, 720, 60000, preferred=True)],
    }
    assert str(QHD) == "2560x1440 @ 59.951 Hz"
    assert QHD.arg == "2560x1440@59.951"
    assert wayland.parse_wlr_randr_modes("") == {}
    both = wayland.parse_wlr_randr_modes("X\n  Modes:\n    800x600 px, 60.000000 Hz (preferred, current)\n")
    assert both == {"X": [Mode(800, 600, 60000, preferred=True, current=True)]}


def test_choose_mode_matches_the_current_rate_by_default():
    modes = [UHD60, UHD30, QHD, FHD60, FHD5994, FHD50]
    assert resolution.choose_mode(Resolution(1920, 1080), modes, QHD) == FHD5994  # 59.940 is nearest 59.951
    assert resolution.choose_mode(Resolution(1920, 1080), modes, UHD60) == FHD60
    assert resolution.choose_mode(Resolution(1920, 1080), modes, Mode(1, 1, 50000)) == FHD50
    assert resolution.choose_mode(Resolution(3840, 2160), modes, Mode(1, 1, 24000)) == UHD30
    assert resolution.choose_mode(Resolution(3840, 2160), modes, None) == UHD60  # 60 Hz without a current mode
    assert resolution.choose_mode(Resolution(1280, 720), modes, QHD) is None


def test_choose_mode_with_a_rate():
    modes = [FHD60, FHD5994, FHD50]
    assert resolution.choose_mode(Resolution(1920, 1080, 59.94), modes) == FHD5994
    assert resolution.choose_mode(Resolution(1920, 1080, 60), modes) == FHD60
    assert resolution.choose_mode(Resolution(1920, 1080, 50), modes, FHD60) == FHD50
    assert resolution.choose_mode(Resolution(1920, 1080, 30), modes) is None


class FakeWlrRandr:
    """wlr-randr against one monitor, whose current mode changes when it is set. Other commands are refused."""

    def __init__(
        self, listing: str = LISTING, screen_file: Path | None = None, fail_set: bool = False, custom: bool = False
    ) -> None:
        self.listing = listing
        self.screen_file = screen_file
        self.fail_set = fail_set
        self.custom = custom  # a set lands on no listed mode, as wlr-randr's custom-mode fallback would
        self.calls: list[tuple[tuple[str, ...], Mapping[str, str] | None]] = []
        self.current = QHD.arg
        self.transform = "normal"
        self.ignore_transform = False  # a --transform that does not take

    def text(self) -> str:
        lines = []
        for line in self.listing.splitlines():
            found = wayland._MODE.match(line)
            if found:
                line = line.replace(" (current)", "").replace(", current", "")
                mode = f"{found.group(1)}@{float(found.group(2)):.3f}"
                if mode == self.current:
                    line = line[:-1] + ", current)" if line.endswith(")") else line + " (current)"
            elif line.strip().startswith("Transform:"):
                line = f"  Transform: {self.transform}"
            lines.append(line)
        return "\n".join(lines) + "\n"

    def __call__(
        self,
        argv: Sequence[str],
        *,
        stdin: str | None = None,
        env: Mapping[str, str] | None = None,
        timeout: float = 30,
    ) -> Result:
        command = tuple(argv)
        self.calls.append((command, env))
        if command == ("wlr-randr",):
            return result(self.text())
        if command[:2] == ("wlr-randr", "--output") and command[3] in ("--mode", "--transform"):
            if self.fail_set:
                return result(stderr="failed to apply configuration\n", returncode=1)
            options = dict(zip(command[3::2], command[4::2], strict=True))
            if "--mode" in options:
                self.current = "custom" if self.custom else options["--mode"]
                if self.screen_file is not None:
                    self.screen_file.write_text(options["--mode"].partition("@")[0])
            if "--transform" in options and not self.ignore_transform:
                self.transform = options["--transform"]
            return result()
        raise AssertionError(f"unexpected command: {command!r}")

    def sets(self) -> list[str]:
        """The modes set, in order."""
        return [argv[argv.index("--mode") + 1] for argv, _env in self.calls if "--mode" in argv]

    def set_calls(self) -> list[tuple[str, ...]]:
        """Every call that set something, without the leading wlr-randr --output NAME."""
        return [argv[3:] for argv, _env in self.calls if len(argv) > 2]


def test_find_output_takes_the_first_one_that_is_on():
    disabled_first = "HDMI-A-2\n  Enabled: no\n" + LISTING.split("HDMI-A-2")[0]
    output = resolution.find_output(FakeWlrRandr(disabled_first))
    assert output.name == "HDMI-A-1"
    assert output.current == QHD
    assert resolution.find_output(FakeWlrRandr("HDMI-A-1\n  Modes:\n")).name == "HDMI-A-1"
    with pytest.raises(resolution.ModeError, match="listed no outputs"):
        resolution.find_output(FakeWlrRandr(""))


def test_apply_sets_the_mode_and_waits():
    wlr = FakeWlrRandr()
    sleeps: list[float] = []
    env = {"WAYLAND_DISPLAY": "/run/user/1/wayland-0"}
    applied = resolution.apply(Resolution(1920, 1080), wlr, env, sleeps.append)
    assert applied == resolution.Applied(
        "HDMI-A-1", FHD5994, QHD, Mode(1920, 1080, 59940, current=True), transform="normal"
    )
    assert applied.landed
    assert applied.describe() == "HDMI-A-1 at 1920x1080 @ 59.940 Hz"
    assert wlr.calls[-2] == (("wlr-randr", "--output", "HDMI-A-1", "--mode", "1920x1080@59.940"), env)
    assert wlr.calls[-1] == (("wlr-randr",), env)  # read back
    assert sleeps == [resolution.SETTLE_SECONDS]


def test_apply_says_when_the_mode_did_not_take():
    applied = resolution.apply(Resolution(1920, 1080), FakeWlrRandr(custom=True), None, lambda s: None)
    assert not applied.landed
    assert applied.after is None
    assert applied.describe() == (
        "HDMI-A-1 at 1920x1080 @ 59.940 Hz, but wlr-randr then showed no listed mode as current (a custom mode?)"
    )
    other = resolution.Applied("HDMI-A-1", FHD5994, QHD, FHD60)
    assert other.describe() == "HDMI-A-1 at 1920x1080 @ 59.940 Hz, but wlr-randr then showed 1920x1080 @ 60.000 Hz"


def test_apply_leaves_the_mode_it_is_already_in():
    wlr = FakeWlrRandr()
    sleeps: list[float] = []
    applied = resolution.apply(Resolution(2560, 1440), wlr, None, sleeps.append)
    assert applied.mode == QHD
    assert wlr.sets() == []
    assert sleeps == []


def test_apply_errors():
    with pytest.raises(resolution.NotOffered, match=r"HDMI-A-1 does not offer 1280x720 \(it offers 3840x2160, "):
        resolution.apply(Resolution(1280, 720), FakeWlrRandr(), None, lambda s: None)
    with pytest.raises(resolution.NotOffered, match="does not offer 1920x1080 at 24 Hz"):
        resolution.apply(Resolution(1920, 1080, 24), FakeWlrRandr(), None, lambda s: None)
    with pytest.raises(resolution.ModeError, match="wlr-randr failed: failed to apply configuration"):
        resolution.apply(Resolution(1920, 1080), FakeWlrRandr(fail_set=True), None, lambda s: None)
    runner = FakeRunner()
    runner.on(["wlr-randr"], CommandMissing("wlr-randr"))
    with pytest.raises(resolution.ModeError, match="sudo apt install wlr-randr"):
        resolution.find_output(runner)
    runner.on(["wlr-randr"], result(stderr="failed to connect to display\n", returncode=1))
    with pytest.raises(resolution.ModeError, match="wlr-randr failed: failed to connect to display"):
        resolution.find_output(runner)


def test_restore():
    wlr = FakeWlrRandr()
    original = resolution.find_output(wlr)
    resolution.apply(Resolution(3840, 2160), wlr, None, lambda s: None)
    assert wlr.current == "3840x2160@60.000"
    assert resolution.restore(wlr, original) == QHD
    assert wlr.current == "2560x1440@59.951"
    assert resolution.restore(wlr, resolution.OutputModes("X", ())) is None


def test_screen_matches():
    want = Resolution(1920, 1080)
    assert resolution.screen_matches(want, 1920, 1080)
    assert resolution.screen_matches(want, 1080, 1920)
    assert not resolution.screen_matches(want, 2560, 1440)


# -- the helper that runs inside a compositor


def test_helper_main_sets_the_mode_then_runs_the_command(tmp_path: Path):
    status = tmp_path / "status.json"
    wlr = FakeWlrRandr()
    ran: list[list[str]] = []
    sleeps: list[float] = []
    code = resolution.helper_main(
        ["--mode", "1080p", "--status", str(status), "--", "chromium", "--kiosk", "http://x/"],
        runner=wlr,
        sleep=sleeps.append,
        execvp=lambda program, argv: ran.append(argv),
    )
    assert code == 0
    assert ran == [["chromium", "--kiosk", "http://x/"]]
    assert wlr.sets() == ["1920x1080@59.940"]
    assert sleeps == [resolution.SETTLE_SECONDS]
    assert resolution.read_status(str(status)) == {
        "ok": True,
        "output": "HDMI-A-1",
        "mode": "1920x1080 @ 59.940 Hz",
        "previous": "2560x1440 @ 59.951 Hz",
        "after": "1920x1080 @ 59.940 Hz",
        "landed": True,
        "detail": "HDMI-A-1 at 1920x1080 @ 59.940 Hz",
        "rotate": None,
        "transform": "normal",
    }


@pytest.mark.parametrize(
    ("wlr", "not_offered", "error"),
    [
        (FakeWlrRandr(), True, "HDMI-A-1 does not offer 1280x720"),
        (FakeWlrRandr(fail_set=True), False, "wlr-randr failed"),
    ],
)
def test_helper_main_stops_when_the_mode_is_not_set(
    wlr: FakeWlrRandr, not_offered: bool, error: str, tmp_path: Path, capsys: pytest.CaptureFixture[str]
):
    status = tmp_path / "status.json"
    mode = "720p" if not_offered else "1080p"
    ran: list[list[str]] = []
    code = resolution.helper_main(
        ["--mode", mode, "--status", str(status), "--", "chromium"],
        runner=wlr,
        sleep=lambda s: None,
        execvp=lambda program, argv: ran.append(argv),
    )
    assert code == 3
    assert ran == []
    written = resolution.read_status(str(status))
    assert written is not None
    assert written["ok"] is False
    assert written["not_offered"] is not_offered
    assert written["error"].startswith(error)
    assert f"hw-probe: {error}" in capsys.readouterr().err


def test_read_status_tolerates_missing_and_partial_files(tmp_path: Path):
    path = tmp_path / "status.json"
    assert resolution.read_status(str(path)) is None
    path.write_text("")
    assert resolution.read_status(str(path)) is None
    path.write_text('{"ok": tr')
    assert resolution.read_status(str(path)) is None
    path.write_text("[1]")
    assert resolution.read_status(str(path)) is None


FAKE_WLR_RANDR = """#!{python}
import sys
from pathlib import Path

state = Path({state!r})
transform = Path(str(state) + ".transform")
args = sys.argv[1:]
if args[:1] == ["--output"]:
    options = dict(zip(args[2::2], args[3::2]))
    if "--mode" in options:
        state.write_text(options["--mode"])
    if "--transform" in options:
        transform.write_text(options["--transform"])
    sys.exit(0)
current = state.read_text() if state.exists() else "2560x1440@59.951"
print("HDMI-A-1")
print("  Enabled: yes")
print("  Modes:")
for size, rate in (("2560x1440", "59.951002"), ("1920x1080", "60.000000")):
    flag = " (current)" if f"{{size}}@{{float(rate):.3f}}" == current else ""
    print(f"    {{size}} px, {{rate}} Hz{{flag}}")
print("  Transform: " + (transform.read_text() if transform.exists() else "normal"))
"""


def executable(path: Path, text: str) -> str:
    path.write_text(text)
    path.chmod(path.stat().st_mode | stat.S_IXUSR)
    return str(path)


@pytest.fixture
def fake_wlr_randr(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A `wlr-randr` on PATH that keeps the current mode in a file, which it returns."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    state = tmp_path / "mode"
    executable(bin_dir / "wlr-randr", FAKE_WLR_RANDR.format(python=sys.executable, state=str(state)))
    monkeypatch.setenv("PATH", f"{bin_dir}{os.pathsep}{os.environ['PATH']}")
    return state


def test_helper_command_runs_from_any_folder(tmp_path: Path, fake_wlr_randr: Path):
    status = tmp_path / "status.json"
    command = resolution.helper_command(
        Resolution(2560, 1440), str(status), [sys.executable, "-c", "print('chromium ran')"]
    )
    assert command[:3] == [sys.executable, "-m", "hw_probe.resolution"]
    env = {key: value for key, value in os.environ.items() if key != "PYTHONPATH"}
    done = subprocess.run(
        command, env={**env, **resolution.helper_env({})}, cwd="/", capture_output=True, text=True, timeout=60
    )
    assert done.returncode == 0, done.stderr
    assert done.stdout == "chromium ran\n"
    assert resolution.read_status(str(status))["mode"] == "2560x1440 @ 59.951 Hz"
    assert resolution.helper_env({"PYTHONPATH": "/x"})["PYTHONPATH"].endswith(f"{os.pathsep}/x")


# -- the render probe with --resolutions


POSTER = """
import json, os, sys, urllib.request
url = sys.argv[1]
results = json.load(open(sys.argv[0] + ".json"))
screen = os.environ.get("HW_TEST_SCREEN_FILE")
if screen and os.path.exists(screen):
    width, height = open(screen).read().split("@")[0].split("x")
    if os.path.exists(screen + ".transform") and open(screen + ".transform").read() in ("90", "270"):
        width, height = height, width
    results["viewport"].update(width=int(width), height=int(height))
body = json.dumps(results).encode()
urllib.request.urlopen(urllib.request.Request(url + "results", data=body, method="POST"))
"""

FAKE_BROWSER = """#!/bin/sh
for last; do :; done
exec {python} {poster} "$last"
"""


@pytest.fixture
def browser(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, isolated) -> str:
    """A stand-in Chromium that posts sample results, with the screen size from HW_TEST_SCREEN_FILE."""
    poster = tmp_path / "poster.py"
    poster.write_text(POSTER)
    Path(f"{poster}.json").write_text(json.dumps(sample_results()))
    monkeypatch.setenv("HW_TEST_SCREEN_FILE", str(tmp_path / "screen"))
    return executable(tmp_path / "fakechromium", FAKE_BROWSER.format(python=sys.executable, poster=poster))


@pytest.fixture
def isolated(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    proc = tmp_path / "emptyproc"
    proc.mkdir()
    monkeypatch.setattr(render, "PROC_ROOT", str(proc))
    monkeypatch.setattr(render, "on_console_vt", lambda: True)
    monkeypatch.setattr(render, "other_chromium_running", lambda: False)
    monkeypatch.delenv("WAYLAND_DISPLAY", raising=False)
    monkeypatch.setenv("XDG_RUNTIME_DIR", str(tmp_path / "no-runtime"))


def resolution_args(browser: str, tmp_path: Path, *extra: str) -> argparse.Namespace:
    flags = tmp_path / "flags.conf"
    flags.write_text("--kiosk\n")
    return parse(
        "--seconds", "1", "--month-seconds", "1", "--warmup", "1", "--browser", browser, "--flags", str(flags), *extra
    )


@pytest.fixture
def running_compositor(monkeypatch: pytest.MonkeyPatch, ctx: Context, runner: FakeRunner) -> None:
    monkeypatch.setattr(wayland, "find_session", lambda *a, **k: wayland.Session("/run/user/1/wayland-0"))
    ctx.which = lambda name: None


def test_resolutions_with_a_running_compositor(
    browser: str, running_compositor, ctx: Context, runner: FakeRunner, tmp_path: Path
):
    runner.on([browser, "--version"], "Fake Chromium 1\n")
    wlr = FakeWlrRandr(screen_file=tmp_path / "screen")

    def run(argv: Sequence[str], **kwargs) -> Result:
        return wlr(argv, **kwargs) if argv[0] == "wlr-randr" else runner(argv, **kwargs)

    ctx.runner = run
    section = render.run(resolution_args(browser, tmp_path, "--resolutions", "1080p,720p,2160p"), ctx)

    assert section.title == "Render probe at 1080p, 720p, 2160p"
    assert check(section, "Resolutions").detail == "switching HDMI-A-1 with wlr-randr, now at 2560x1440 @ 59.951 Hz"
    assert wlr.sets() == ["1920x1080@59.940", "3840x2160@60.000", "2560x1440@59.951"]
    assert all(
        env == {"WAYLAND_DISPLAY": "/run/user/1/wayland-0", "XDG_RUNTIME_DIR": "/run/user/1"} for _, env in wlr.calls
    )
    assert wlr.current == QHD.arg
    assert check(section, "1080p: Mode").status is Status.PASS
    assert check(section, "1080p: Mode").detail == "HDMI-A-1 at 1920x1080 @ 59.940 Hz"
    assert check(section, "1080p: Page ran").status is Status.PASS
    assert check(section, "1080p: Crossfade smoothness").status is Status.PASS
    assert check(section, "720p: Mode").status is Status.SKIP
    assert check(section, "720p: Mode").detail.startswith("HDMI-A-1 does not offer 1280x720")
    assert check(section, "2160p: Mode").status is Status.PASS
    assert check(section, "Mode restored").detail == "HDMI-A-1 back to 2560x1440 @ 59.951 Hz"
    assert [c.name for c in section.checks].count("GPU") == 1
    assert not section.failed

    table = section.tables[0]
    assert table.title == "Resolutions compared"
    rows = {row[0]: dict(zip(table.headers, row, strict=True)) for row in table.rows}
    assert list(rows) == ["1080p", "720p", "2160p"]
    assert rows["1080p"]["Mode"] == "1920x1080 @ 59.940 Hz"
    assert rows["1080p"]["Screen px"] == "1920x1080"
    assert rows["1080p"]["Crossfade dropped %"] == "0.5"
    assert rows["1080p"]["Result"] == "pass"
    assert rows["720p"]["Screen px"] == "-"
    assert rows["720p"]["Result"] == "skipped"
    assert rows["2160p"]["Screen px"] == "3840x2160"
    frame_tables = [t.title for t in section.tables if t.title.endswith("Frame times")]
    assert frame_tables == ["1080p: Frame times", "2160p: Frame times"]


def test_resolutions_fail_when_the_page_sees_another_size(
    browser: str, running_compositor, ctx: Context, runner: FakeRunner, tmp_path: Path
):
    runner.on([browser, "--version"], "Fake Chromium 1\n")
    wlr = FakeWlrRandr()  # writes no screen file, so the page reports the sample's 2560x1440
    ctx.runner = lambda argv, **kw: wlr(argv, **kw) if argv[0] == "wlr-randr" else runner(argv, **kw)
    section = render.run(resolution_args(browser, tmp_path, "--resolutions", "1080p"), ctx)
    mode = check(section, "1080p: Mode")
    assert mode.status is Status.FAIL
    assert mode.detail == "HDMI-A-1 at 1920x1080 @ 59.940 Hz, but the page saw 2560x1440 device pixels"
    assert section.tables[0].rows[0][-1] == "fail"


def test_resolutions_put_the_mode_back_when_stopped(
    browser: str,
    running_compositor,
    ctx: Context,
    runner: FakeRunner,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    runner.on([browser, "--version"], "Fake Chromium 1\n")
    wlr = FakeWlrRandr()
    ctx.runner = lambda argv, **kw: wlr(argv, **kw) if argv[0] == "wlr-randr" else runner(argv, **kw)

    def interrupted(*args, **kwargs):
        raise KeyboardInterrupt

    monkeypatch.setattr(render, "run_page", interrupted)
    with pytest.raises(KeyboardInterrupt):
        render.run(resolution_args(browser, tmp_path, "--resolutions", "2160p"), ctx)
    assert wlr.sets() == ["3840x2160@60.000", "2560x1440@59.951"]


def test_resolutions_cannot_read_the_modes(
    browser: str, running_compositor, ctx: Context, runner: FakeRunner, tmp_path
):
    runner.on([browser, "--version"], "Fake Chromium 1\n")
    runner.on(["wlr-randr"], CommandMissing("wlr-randr"))
    section = render.run(resolution_args(browser, tmp_path, "--resolutions", "1080p"), ctx)
    assert check(section, "Resolutions").status is Status.FAIL
    assert check(section, "Resolutions").detail == (
        "cannot read the screen's modes: wlr-randr is not installed (sudo apt install wlr-randr)"
    )


def test_resolutions_not_with_video_or_no_launch(ctx: Context, isolated):
    section = render.run(parse("--resolutions", "1080p", "--video"), ctx)
    assert check(section, "Resolutions").status is Status.FAIL
    section = render.run(parse("--resolutions", "1080p", "--no-launch"), ctx)
    assert "not --no-launch" in check(section, "Resolutions").detail


FAKE_CAGE = """#!/bin/sh
[ "$1" = "--" ] && shift
exec "$@"
"""


def test_resolutions_in_a_compositor_the_probe_starts(
    browser: str,
    fake_wlr_randr: Path,
    ctx: Context,
    runner: FakeRunner,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    no_kiosk_conf: Path,
):
    """cage (a stand-in that just runs its command) runs the helper, which runs the real-looking wlr-randr."""
    bin_dir = fake_wlr_randr.parent / "bin"
    executable(bin_dir / "cage", FAKE_CAGE)
    # The stand-in wlr-randr writes the mode; the stand-in browser reads the screen size from the same file.
    monkeypatch.setenv("HW_TEST_SCREEN_FILE", str(fake_wlr_randr))
    monkeypatch.setattr(resolution, "SETTLE_SECONDS", 0)
    runner.on([browser, "--version"], "Fake Chromium 1\n")
    ctx.which = lambda name: f"{bin_dir}/{name}" if name in ("cage", "wlr-randr") else None
    args = resolution_args(browser, tmp_path, "--compositor", "cage", "--resolutions", "1440p,720p,1080p")
    section = render.run(args, ctx)

    assert check(section, "Compositor").detail == "started cage"
    assert check(section, "Resolutions").detail == (
        f"switched with wlr-randr inside cage, before each run, unrotated (no kiosk config at {no_kiosk_conf})"
    )
    assert check(section, "1440p: Mode").detail == "HDMI-A-1 at 2560x1440 @ 59.951 Hz"
    assert check(section, "720p: Mode").status is Status.SKIP
    assert check(section, "720p: Mode").detail == "HDMI-A-1 does not offer 1280x720 (it offers 2560x1440, 1920x1080)"
    assert check(section, "1080p: Mode").status is Status.PASS
    assert check(section, "1080p: Mode").detail == "HDMI-A-1 at 1920x1080 @ 60.000 Hz"
    assert check(section, "1080p: Page ran").status is Status.PASS
    assert "Mode restored" not in [c.name for c in section.checks]
    assert not section.failed
    assert [row[2] for row in section.tables[0].rows] == ["2560x1440", "-", "1920x1080"]
    assert not list(Path(tmp_path).glob("hw-probe-mode-*"))


def test_resolutions_in_a_new_compositor_need_wlr_randr(browser: str, ctx: Context, runner: FakeRunner, tmp_path):
    runner.on([browser, "--version"], "Fake Chromium 1\n")
    ctx.which = lambda name: "/usr/bin/cage" if name == "cage" else None
    section = render.run(resolution_args(browser, tmp_path, "--compositor", "cage", "--resolutions", "1080p"), ctx)
    assert check(section, "Resolutions").detail == "wlr-randr is not installed (sudo apt install wlr-randr)"


def test_wait_for_results_stops_when_aborted(ctx: Context, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(render, "SAMPLE_INTERVAL", 0.01)
    server = render.BenchServer({})
    answers = iter([None, None, "HDMI-A-1 does not offer 1280x720"])
    outcome = render.wait_for_results(server, ctx, 1000, abort=lambda: next(answers))
    assert not outcome.results
    assert outcome.message == "aborted:HDMI-A-1 does not offer 1280x720"


def test_resolutions_fail_the_mode_check_when_the_mode_did_not_take(
    browser: str, running_compositor, ctx: Context, runner: FakeRunner, tmp_path: Path
):
    runner.on([browser, "--version"], "Fake Chromium 1\n")
    wlr = FakeWlrRandr(custom=True, screen_file=tmp_path / "screen")
    ctx.runner = lambda argv, **kw: wlr(argv, **kw) if argv[0] == "wlr-randr" else runner(argv, **kw)
    section = render.run(resolution_args(browser, tmp_path, "--resolutions", "1080p"), ctx)
    mode = check(section, "1080p: Mode")
    assert mode.status is Status.FAIL
    assert "but wlr-randr then showed no listed mode as current" in mode.detail
    assert check(section, "1080p: Page ran").status is Status.PASS  # it still ran, to show what it could


SILENT_POSTER = """
import json, sys, time, urllib.request
body = json.dumps({"phase": "warmup", "message": "Warming up"}).encode()
urllib.request.urlopen(urllib.request.Request(sys.argv[1] + "progress", data=body, method="POST"))
time.sleep(60)
"""

SILENT_BROWSER = """#!/bin/sh
echo "starting up"
echo "[ERROR:gpu] something went wrong"
for last; do :; done
exec {python} {poster} "$last"
"""


def test_no_results_says_how_far_the_page_got_and_quotes_the_log(
    running_compositor, ctx: Context, runner: FakeRunner, tmp_path: Path, isolated, monkeypatch: pytest.MonkeyPatch
):
    poster = tmp_path / "silent_poster.py"
    poster.write_text(SILENT_POSTER)
    browser = executable(tmp_path / "silent", SILENT_BROWSER.format(python=sys.executable, poster=poster))
    runner.on([browser, "--version"], "Fake Chromium 1\n")
    monkeypatch.setattr(render, "EXTRA_WAIT_SECONDS", 0)
    monkeypatch.setattr(render, "SAMPLE_INTERVAL", 0.2)
    clock = iter(range(0, 10_000, 1))
    ctx.monotonic = lambda: float(next(clock))
    args = resolution_args(browser, tmp_path, "--warmup", "1", "--month-seconds", "1", "--seconds", "10")
    section = render.run(args, ctx)
    detail = check(section, "Page ran").detail
    assert detail.startswith("no results after ")
    assert "the page last said 'warmup: Warming up'" in detail
    assert "Chromium's log ends: starting up | [ERROR:gpu] something went wrong" in detail


# -- the kiosk's mode and rotation (--mode, --rotate)


def write_conf(path: Path, mode: str = "2560x1440", rotate: str = "90") -> Path:
    path.write_text(
        "# Written by wall-display kiosk/setup.sh.\n"
        "WALLCAL_URL=http://wallcal.local:3000/display\n"
        "WALLCAL_COMPOSITOR=labwc\n"
        f"WALLCAL_MODE={mode}\n"
        f"WALLCAL_ROTATE={rotate}\n"
    )
    return path


def test_mode_and_rotate_options():
    args = parse()
    assert (args.mode, args.rotate) == ("kiosk", "kiosk")
    args = parse("--mode", "1080p", "--rotate", "270")
    assert (args.mode, args.rotate) == (Resolution(1920, 1080, None, "1080p"), 270)
    assert parse("--mode", "AUTO").mode == "auto"
    for option, value in (("--mode", "huge"), ("--rotate", "45"), ("--rotate", "ninety")):
        with pytest.raises(SystemExit):
            parse(option, value)


def test_read_kiosk_conf(tmp_path: Path):
    conf = tmp_path / "kiosk.conf"
    conf.write_text("# a comment\nWALLCAL_URL=http://x/a\\ b\nWALLCAL_MODE='1920x1080@60'\nnot a setting\nEMPTY=\n")
    assert resolution.read_kiosk_conf(str(conf)) == {
        "WALLCAL_URL": "http://x/a b",
        "WALLCAL_MODE": "1920x1080@60",
        "EMPTY": "",
    }
    assert resolution.read_kiosk_conf(str(tmp_path / "missing")) is None


def test_kiosk_screen_from_the_config(tmp_path: Path):
    conf = str(write_conf(tmp_path / "kiosk.conf"))
    screen, problems = resolution.kiosk_screen(conf_path=conf)
    assert screen == resolution.Screen(Resolution(2560, 1440), 90, f"the kiosk's mode and rotation in {conf}")
    assert screen.needed
    assert screen.describe() == "2560x1440, rotated 90"
    assert problems == []
    screen, _ = resolution.kiosk_screen(Resolution(1920, 1080, None, "1080p"), "kiosk", conf)
    assert (screen.mode, screen.rotate) == (Resolution(1920, 1080, None, "1080p"), 90)
    assert screen.source == f"the kiosk's rotation in {conf}, with --mode or --rotate"
    screen, _ = resolution.kiosk_screen("auto", 0, conf)
    assert screen == resolution.Screen(None, 0, "--mode and --rotate")
    assert not screen.needed
    assert screen.describe() == "the monitor's own mode, unrotated"


def test_kiosk_screen_without_a_config_or_with_bad_values(tmp_path: Path):
    missing = str(tmp_path / "missing.conf")
    screen, problems = resolution.kiosk_screen(conf_path=missing)
    assert screen == resolution.Screen(None, 0, f"no kiosk config at {missing}")
    assert problems == []
    conf = str(write_conf(tmp_path / "kiosk.conf", mode="huge", rotate="45"))
    screen, problems = resolution.kiosk_screen(conf_path=conf)
    assert (screen.mode, screen.rotate) == (None, 0)
    assert problems == [
        f"WALLCAL_MODE='huge' in {conf} is not a mode, so it is left as the monitor's",
        f"WALLCAL_ROTATE='45' in {conf} is not 0, 90, 180 or 270, so it is left at 0",
    ]
    screen, _ = resolution.kiosk_screen(conf_path=str(write_conf(tmp_path / "auto.conf", "auto", "0")))
    assert not screen.needed


def test_kiosk_conf_path_follows_the_launchers_variable():
    assert resolution.kiosk_conf_path({}) == "/etc/wallcal-kiosk/kiosk.conf"
    assert resolution.kiosk_conf_path({"WALLCAL_KIOSK_CONF": "/x/k.conf"}) == "/x/k.conf"


def test_apply_sets_the_mode_and_rotation_in_one_call():
    wlr = FakeWlrRandr()
    applied = resolution.apply(Resolution(1920, 1080), wlr, None, lambda s: None, rotate=90)
    assert wlr.set_calls() == [("--mode", "1920x1080@59.940", "--transform", "90")]
    assert applied.landed
    assert applied.describe() == "HDMI-A-1 at 1920x1080 @ 59.940 Hz, rotated 90"


def test_apply_can_rotate_alone_and_leaves_what_is_already_so():
    wlr = FakeWlrRandr()
    applied = resolution.apply(None, wlr, None, lambda s: None, rotate=270)
    assert wlr.set_calls() == [("--transform", "270")]
    assert applied.describe() == "HDMI-A-1 at its own mode, 2560x1440 @ 59.951 Hz, rotated 270"
    assert resolution.apply(None, wlr, None, lambda s: None, rotate=270).landed
    assert resolution.apply(Resolution(2560, 1440), wlr, None, lambda s: None, rotate=270).landed
    assert len(wlr.set_calls()) == 1  # nothing more to change
    resolution.apply(None, wlr, None, lambda s: None, rotate=0)
    assert wlr.set_calls()[-1] == ("--transform", "normal")


def test_apply_says_when_the_rotation_did_not_take():
    wlr = FakeWlrRandr()
    wlr.ignore_transform = True
    applied = resolution.apply(None, wlr, None, lambda s: None, rotate=90)
    assert not applied.landed
    assert applied.describe() == (
        "HDMI-A-1 at its own mode, 2560x1440 @ 59.951 Hz, rotated 90, but wlr-randr then showed the transform normal"
    )


def test_helper_main_rotates(tmp_path: Path):
    status = tmp_path / "status.json"
    wlr = FakeWlrRandr()
    ran: list[list[str]] = []
    code = resolution.helper_main(
        ["--rotate", "90", "--status", str(status), "--", "chromium"],
        runner=wlr,
        sleep=lambda s: None,
        execvp=lambda program, argv: ran.append(argv),
    )
    assert code == 0
    assert ran == [["chromium"]]
    assert wlr.set_calls() == [("--transform", "90")]
    written = resolution.read_status(str(status))
    assert written is not None
    assert (written["rotate"], written["transform"], written["landed"]) == (90, "90", True)
    assert written["mode"] == "2560x1440 @ 59.951 Hz"
    command = resolution.helper_command(None, "/s.json", ["chromium"], 90)
    assert command[3:] == ["--mode", "auto", "--rotate", "90", "--status", "/s.json", "--", "chromium"]


def started_cage(fake_wlr_randr: Path, ctx: Context, runner: FakeRunner, browser: str, monkeypatch) -> None:
    """cage (a stand-in that just runs its command) and the real-looking wlr-randr, as in the test above."""
    bin_dir = fake_wlr_randr.parent / "bin"
    executable(bin_dir / "cage", FAKE_CAGE)
    monkeypatch.setenv("HW_TEST_SCREEN_FILE", str(fake_wlr_randr))
    monkeypatch.setattr(resolution, "SETTLE_SECONDS", 0)
    runner.on([browser, "--version"], "Fake Chromium 1\n")
    ctx.which = lambda name: f"{bin_dir}/{name}" if name in ("cage", "wlr-randr") else None


def test_a_started_compositor_gets_the_kiosks_mode_and_rotation(
    browser: str,
    fake_wlr_randr: Path,
    ctx: Context,
    runner: FakeRunner,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    no_kiosk_conf: Path,
):
    started_cage(fake_wlr_randr, ctx, runner, browser, monkeypatch)
    write_conf(no_kiosk_conf, mode="1920x1080", rotate="90")
    section = render.run(resolution_args(browser, tmp_path, "--compositor", "cage"), ctx)
    assert check(section, "Mode and rotation").status is Status.PASS
    assert check(section, "Mode and rotation").detail == (
        f"HDMI-A-1 at 1920x1080 @ 60.000 Hz, rotated 90 (the kiosk's mode and rotation in {no_kiosk_conf})"
    )
    assert check(section, "Page ran").status is Status.PASS
    assert fake_wlr_randr.read_text() == "1920x1080@60.000"
    assert Path(f"{fake_wlr_randr}.transform").read_text() == "90"
    assert not list(Path(tmp_path).glob("hw-probe-mode-*"))


def test_a_started_compositor_without_a_kiosk_config_is_left_alone(
    browser: str,
    fake_wlr_randr: Path,
    ctx: Context,
    runner: FakeRunner,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    no_kiosk_conf: Path,
):
    started_cage(fake_wlr_randr, ctx, runner, browser, monkeypatch)
    section = render.run(resolution_args(browser, tmp_path, "--compositor", "cage"), ctx)
    assert check(section, "Mode and rotation").status is Status.INFO
    assert check(section, "Mode and rotation").detail == (
        f"the monitor's own mode, unrotated (no kiosk config at {no_kiosk_conf})"
    )
    assert check(section, "Page ran").status is Status.PASS
    assert not fake_wlr_randr.exists()  # wlr-randr never set anything


def test_a_mode_the_monitor_lacks_stops_the_run(
    browser: str, fake_wlr_randr: Path, ctx: Context, runner: FakeRunner, tmp_path: Path, monkeypatch
):
    started_cage(fake_wlr_randr, ctx, runner, browser, monkeypatch)
    section = render.run(resolution_args(browser, tmp_path, "--compositor", "cage", "--mode", "720p"), ctx)
    assert check(section, "Mode and rotation").status is Status.FAIL
    assert check(section, "Mode and rotation").detail.startswith("HDMI-A-1 does not offer 1280x720")
    assert check(section, "Page ran").status is Status.FAIL


def test_resolutions_in_a_started_compositor_keep_the_kiosks_rotation(
    browser: str,
    fake_wlr_randr: Path,
    ctx: Context,
    runner: FakeRunner,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    no_kiosk_conf: Path,
):
    started_cage(fake_wlr_randr, ctx, runner, browser, monkeypatch)
    write_conf(no_kiosk_conf, mode="2560x1440", rotate="270")
    args = resolution_args(browser, tmp_path, "--compositor", "cage", "--resolutions", "1080p")
    section = render.run(args, ctx)
    assert check(section, "Resolutions").detail == (
        f"switched with wlr-randr inside cage, before each run, rotated 270 (the kiosk's mode and rotation in "
        f"{no_kiosk_conf})"
    )
    assert check(section, "1080p: Mode").detail == "HDMI-A-1 at 1920x1080 @ 60.000 Hz, rotated 270"
    assert check(section, "1080p: Mode").status is Status.PASS  # the page saw 1080x1920: the same, turned
    assert Path(f"{fake_wlr_randr}.transform").read_text() == "270"


def test_mode_and_rotate_are_refused_where_the_probe_starts_no_compositor(
    browser: str, running_compositor, ctx: Context, runner: FakeRunner, tmp_path: Path
):
    runner.on([browser, "--version"], "Fake Chromium 1\n")
    section = render.run(resolution_args(browser, tmp_path, "--rotate", "90"), ctx)
    assert check(section, "Mode and rotation").status is Status.FAIL
    assert check(section, "Mode and rotation").detail.startswith(
        "--rotate set the screen of a compositor the probe starts, so not in the running compositor"
    )
    section = render.run(resolution_args(browser, tmp_path, "--resolutions", "1080p", "--mode", "auto"), ctx)
    assert "Mode and rotation" in [c.name for c in section.checks if c.status is Status.FAIL]


def test_mode_and_rotate_are_refused_with_no_launch(ctx: Context, isolated):
    section = render.run(parse("--no-launch", "--mode", "1080p", "--rotate", "90"), ctx)
    assert check(section, "Mode and rotation").detail.startswith("--mode and --rotate set the screen")
    assert "with --no-launch" in check(section, "Mode and rotation").detail


def test_mode_and_resolutions_together_are_refused(
    browser: str, fake_wlr_randr: Path, ctx: Context, runner: FakeRunner, tmp_path: Path, monkeypatch
):
    started_cage(fake_wlr_randr, ctx, runner, browser, monkeypatch)
    args = resolution_args(browser, tmp_path, "--compositor", "cage", "--resolutions", "1080p", "--mode", "1440p")
    section = render.run(args, ctx)
    assert check(section, "Mode and rotation").detail == (
        "--mode and --resolutions both choose the mode: give one of them"
    )


def test_a_kiosk_rotation_needs_wlr_randr(
    browser: str, ctx: Context, runner: FakeRunner, tmp_path: Path, no_kiosk_conf: Path, isolated
):
    write_conf(no_kiosk_conf, mode="auto", rotate="90")
    runner.on([browser, "--version"], "Fake Chromium 1\n")
    ctx.which = lambda name: "/usr/bin/cage" if name == "cage" else None
    section = render.run(resolution_args(browser, tmp_path, "--compositor", "cage"), ctx)
    assert check(section, "Mode and rotation").status is Status.FAIL
    assert check(section, "Mode and rotation").detail.startswith(
        "wlr-randr is not installed (sudo apt install wlr-randr), so the screen can't be set to "
        "the monitor's own mode, rotated 90"
    )


# -- turning the page instead of the output (--rotate-by)


def test_rotate_by_option_and_page_angle():
    assert parse().rotate_by == ("output",)
    assert parse("--rotate-by", "output,page").rotate_by == ("output", "page")
    assert parse("--rotate-by", " PAGE ").rotate_by == ("page",)
    for value in ("sideways", "page,page", ","):
        with pytest.raises(SystemExit):
            parse("--rotate-by", value)
    # wlr-randr's --transform 270 shows the same picture as the page turned 90 degrees clockwise (checked on labwc).
    assert [resolution.page_angle(r) for r in (0, 90, 180, 270)] == [0, 270, 180, 90]


@pytest.fixture
def served_configs(monkeypatch: pytest.MonkeyPatch) -> list[dict]:
    """The config each run's page was given."""
    configs: list[dict] = []
    real = render.BenchServer

    def recording(config, *args, **kwargs):
        configs.append(config)
        return real(config, *args, **kwargs)

    monkeypatch.setattr(render, "BenchServer", recording)
    return configs


def test_rotate_by_page_leaves_the_output_unrotated_and_turns_the_page(
    browser: str,
    fake_wlr_randr: Path,
    ctx: Context,
    runner: FakeRunner,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    no_kiosk_conf: Path,
    served_configs: list[dict],
):
    started_cage(fake_wlr_randr, ctx, runner, browser, monkeypatch)
    write_conf(no_kiosk_conf, mode="1920x1080", rotate="270")
    section = render.run(resolution_args(browser, tmp_path, "--compositor", "cage", "--rotate-by", "page"), ctx)
    assert check(section, "Mode and rotation").status is Status.PASS
    assert check(section, "Mode and rotation").detail == (
        "HDMI-A-1 at 1920x1080 @ 60.000 Hz, unrotated, and the page turned 90° with CSS (--rotate-by page) "
        f"(the kiosk's mode and rotation in {no_kiosk_conf})"
    )
    assert not Path(f"{fake_wlr_randr}.transform").exists()  # it was unrotated already: nothing to set
    assert served_configs[0]["rotate"] == 90
    assert check(section, "Page ran").status is Status.PASS


def test_rotate_by_output_and_page_compares_them(
    browser: str,
    fake_wlr_randr: Path,
    ctx: Context,
    runner: FakeRunner,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    no_kiosk_conf: Path,
    served_configs: list[dict],
):
    started_cage(fake_wlr_randr, ctx, runner, browser, monkeypatch)
    write_conf(no_kiosk_conf, mode="2560x1440", rotate="270")
    args = resolution_args(browser, tmp_path, "--compositor", "cage", "--rotate-by", "output,page")
    section = render.run(args, ctx)
    assert section.title == "Render probe: output rotation against page rotation"
    assert check(section, "Rotations").detail == (
        "switched with wlr-randr inside cage, before each run, rotated 270 or unrotated with the page turned 90° "
        f"(the kiosk's mode and rotation in {no_kiosk_conf})"
    )
    assert check(section, "output rotation: Mode").detail == "HDMI-A-1 at 2560x1440 @ 59.951 Hz, rotated 270"
    assert check(section, "page rotation: Mode").detail == (
        "HDMI-A-1 at 2560x1440 @ 59.951 Hz, unrotated, and the page turned 90° with CSS (--rotate-by page)"
    )
    assert check(section, "page rotation: Mode").status is Status.PASS
    assert Path(f"{fake_wlr_randr}.transform").read_text() == "normal"  # the page run put the output back upright
    assert [config.get("rotate") for config in served_configs] == [None, 90]
    table = section.tables[0]
    assert table.title == "Runs compared"
    assert table.headers[0] == "Run"
    assert [row[0] for row in table.rows] == ["output rotation", "page rotation"]
    assert any("Page rotation leaves the output unrotated" in note for note in section.notes)
    assert not section.failed


def test_rotate_by_with_resolutions_runs_each_pair(
    browser: str,
    fake_wlr_randr: Path,
    ctx: Context,
    runner: FakeRunner,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    no_kiosk_conf: Path,
):
    started_cage(fake_wlr_randr, ctx, runner, browser, monkeypatch)
    write_conf(no_kiosk_conf, mode="2560x1440", rotate="90")
    args = resolution_args(
        browser, tmp_path, "--compositor", "cage", "--resolutions", "1080p,1440p", "--rotate-by", "output,page"
    )
    section = render.run(args, ctx)
    assert section.title == "Render probe at 1080p, 1440p; output rotation against page rotation"
    assert [row[0] for row in section.tables[0].rows] == [
        "1080p, output rotation",
        "1080p, page rotation",
        "1440p, output rotation",
        "1440p, page rotation",
    ]
    detail = check(section, "1080p, page rotation: Mode").detail
    assert detail.endswith("the page turned 270° with CSS (--rotate-by page)")


def test_rotate_by_page_needs_a_rotation_and_a_compositor_the_probe_starts(
    browser: str, fake_wlr_randr: Path, ctx: Context, runner: FakeRunner, tmp_path: Path, monkeypatch
):
    started_cage(fake_wlr_randr, ctx, runner, browser, monkeypatch)
    section = render.run(resolution_args(browser, tmp_path, "--compositor", "cage", "--rotate-by", "page"), ctx)
    assert check(section, "Mode and rotation").detail.startswith(
        "--rotate-by page turns the page by the screen's rotation, which is 0 here"
    )
    assert "Page ran" not in [c.name for c in section.checks]


def test_rotate_by_page_is_refused_in_a_running_compositor(
    browser: str, running_compositor, ctx: Context, runner: FakeRunner, tmp_path: Path
):
    runner.on([browser, "--version"], "Fake Chromium 1\n")
    section = render.run(resolution_args(browser, tmp_path, "--rotate-by", "page"), ctx)
    assert check(section, "Mode and rotation").detail.startswith("--rotate-by page set the screen of a compositor")


def test_comparing_rotations_is_not_for_video(ctx: Context, isolated):
    section = render.run(parse("--rotate-by", "output,page", "--video"), ctx)
    assert check(section, "Rotations").detail == (
        "--rotate-by with more than one works with the month grid and photo frame only"
    )
