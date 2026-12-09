import argparse
import http.client
import json
import re
import shutil
import subprocess
import threading
import time
import urllib.parse
from collections.abc import Sequence
from pathlib import Path

import pytest

from hw_probe import render, system, video
from hw_probe.context import Context
from hw_probe.report import Section, Status
from hw_probe.runner import CommandMissing, CommandTimeout

from .fakes import FakeRunner, result


def parse(*argv: str) -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    render.add_arguments(parser)
    return parser.parse_args(list(argv))


def check(section: Section, name: str):
    found = [c for c in section.checks if c.name == name]
    assert found, f"no check {name!r} in {[c.name for c in section.checks]}"
    return found[0]


# -- levels, MIME types, names


@pytest.mark.parametrize(
    ("height", "fps", "level"),
    [
        (360, 30, "3.0"),
        (480, 30, "3.0"),
        (720, 30, "3.1"),
        (1080, 30, "4.0"),
        (1440, 30, "5.0"),
        (2160, 30, "5.1"),
        (480, 60, "3.1"),
        (720, 60, "3.2"),
        (1080, 60, "4.2"),
        (1440, 60, "5.1"),
        (2160, 60, "5.2"),
    ],
)
def test_levels_by_height_and_frame_rate(height: int, fps: int, level: str):
    assert video.level_for(height, fps) == level


def test_mime_types():
    assert video.mime_type("h264", "4.0") == 'video/mp4; codecs="avc1.640028"'
    assert video.mime_type("h264", "5.1") == 'video/mp4; codecs="avc1.640033"'
    assert video.mime_type("h264", "3.1") == 'video/mp4; codecs="avc1.64001f"'
    assert video.mime_type("hevc", "4.0") == 'video/mp4; codecs="hvc1.1.6.L120.90"'
    assert video.mime_type("hevc", "5.1") == 'video/mp4; codecs="hvc1.1.6.L153.90"'


def test_widths_names_ids_and_labels():
    widths = {height: video.Clip("h264", height, 30, 12).width for height in (720, 1080, 1440, 2160)}
    assert widths == {720: 1280, 1080: 1920, 1440: 2560, 2160: 3840}
    assert video.Clip("h264", 146, 30, 12).width % 2 == 0
    clip = video.Clip("hevc", 1080, 30, 12)
    assert clip.name == "hevc-1080p30-12s-v1.mp4"
    assert clip.id == "hevc-1080"
    assert clip.label == "HEVC 1080p"
    assert clip.mime == 'video/mp4; codecs="hvc1.1.6.L120.90"'


def test_plan_orders_h264_first_then_by_height():
    plan = video.plan_clips((1080, 720), ["hevc", "h264"], 30, 12)
    assert [c.id for c in plan] == ["h264-720", "h264-1080", "hevc-720", "hevc-1080"]


def test_drift_clip_choice():
    clips = video.plan_clips((720, 1080, 1440, 2160), ["h264", "hevc"], 30, 12)
    assert video.pick_drift_clip(clips).id == "h264-1080"
    assert video.pick_drift_clip(video.plan_clips((1440, 2160), ["h264"], 30, 12)).id == "h264-1440"
    assert video.pick_drift_clip(video.plan_clips((480, 720), ["h264"], 30, 12)).id == "h264-720"
    assert video.pick_drift_clip(video.plan_clips((720,), ["hevc"], 30, 12)) is None


# -- options


def test_defaults():
    args = parse()
    assert args.video is False
    assert args.video_heights == (720, 1080, 1440, 2160)
    assert args.video_codecs == ("auto",)
    assert args.clip_seconds == 12
    assert args.video_fps == 30
    assert args.clip_dir is None
    assert args.extra_flags == []


def test_option_values():
    args = parse(
        "--video",
        "--video-heights",
        "1080, 720,720",
        "--video-codecs",
        "hevc,h264",
        "--clip-seconds",
        "5",
        "--video-fps",
        "60",
        "--extra-flags=--foo=1 '--bar=a b'",
    )
    assert args.video is True
    assert args.video_heights == (720, 1080)
    assert args.video_codecs == ("h264", "hevc")
    assert args.clip_seconds == 5
    assert args.video_fps == 60
    assert args.extra_flags == ["--foo=1", "--bar=a b"]


@pytest.mark.parametrize(
    "argv",
    [
        ["--video-heights", "721"],
        ["--video-heights", "100"],
        ["--video-heights", "4320"],
        ["--video-heights", "abc"],
        ["--video-codecs", "vp9"],
        ["--video-codecs", "auto,h264"],
        ["--clip-seconds", "3"],
        ["--video-fps", "0"],
        ["--video-fps", "61"],
        ["--extra-flags='unterminated"],
    ],
)
def test_bad_option_values_are_usage_errors(argv: list[str], capsys: pytest.CaptureFixture[str]):
    with pytest.raises(SystemExit) as stop:
        parse(*argv)
    assert stop.value.code == 2
    assert "error" in capsys.readouterr().err


def test_codec_auto_by_model():
    assert video.resolve_codecs(("auto",), "Raspberry Pi 5 Model B Rev 1.0") == ["h264", "hevc"]
    assert video.resolve_codecs(("auto",), "Raspberry Pi 4 Model B Rev 1.5") == ["h264"]
    assert video.resolve_codecs(("auto",), "") == ["h264"]
    assert video.resolve_codecs(("hevc",), "Raspberry Pi 4 Model B") == ["hevc"]


def test_clip_dir_default(tmp_path: Path):
    assert video.default_clip_dir({"XDG_CACHE_HOME": "/x"}) == Path("/x/hw-probe/clips")
    assert video.default_clip_dir({}, home=tmp_path) == tmp_path / ".cache" / "hw-probe" / "clips"


def test_pi_model_reads_the_device_tree():
    assert system.pi_model(lambda path: "Raspberry Pi 5 Model B\x00") == "Raspberry Pi 5 Model B"
    assert system.pi_model(lambda path: None) == ""


# -- Chromium flags


def test_merge_flags_merges_feature_lists():
    kiosk = ["--kiosk", "--enable-features=A,B", "--disable-features=X", "--ozone-platform=wayland"]
    merged = render.merge_flags(kiosk, ["--enable-features=B,C", "--use-gl=egl"])
    assert merged == [
        "--kiosk",
        "--ozone-platform=wayland",
        "--use-gl=egl",
        "--enable-features=A,B,C",
        "--disable-features=X",
    ]
    assert render.merge_flags(kiosk, []) == [
        "--kiosk",
        "--ozone-platform=wayland",
        "--enable-features=A,B",
        "--disable-features=X",
    ]
    assert render.merge_flags(["--kiosk"], ["--enable-features=A", "--enable-features=B"]) == [
        "--kiosk",
        "--enable-features=A,B",
    ]


# -- generating clips


def test_ffmpeg_commands():
    h264 = video.ffmpeg_command(video.Clip("h264", 1080, 30, 12), Path("/c/out.part.mp4"))
    assert h264[:3] == ["ffmpeg", "-hide_banner", "-loglevel"]
    assert "testsrc2=size=1920x1080:rate=30:duration=12" in h264
    assert h264[h264.index("-c:v") + 1] == "libx264"
    assert h264[h264.index("-level:v") + 1] == "4.0"
    assert h264[h264.index("-crf") + 1] == "23"
    assert h264[h264.index("-profile:v") + 1] == "high"
    assert h264[-4:] == ["-movflags", "+faststart", "-an", "/c/out.part.mp4"] or h264[-3:] == [
        "+faststart",
        "-an",
        "/c/out.part.mp4",
    ]
    hevc = video.ffmpeg_command(video.Clip("hevc", 2160, 30, 12), Path("/c/out.part.mp4"))
    assert hevc[hevc.index("-c:v") + 1] == "libx265"
    assert hevc[hevc.index("-tag:v") + 1] == "hvc1"
    assert hevc[hevc.index("-x265-params") + 1] == "log-level=error:level-idc=5.1"
    assert hevc[hevc.index("-crf") + 1] == "26"


class WritingRunner(FakeRunner):
    """Answers like FakeRunner, and "encodes" by writing the output file when asked to generate a clip."""

    def __init__(self, fail: Sequence[str] = ()) -> None:
        super().__init__()
        self.fail = tuple(fail)
        self.generated: list[tuple[str, ...]] = []

    def __call__(self, argv, **kwargs):
        command = tuple(argv)
        if command[0] == "ffmpeg" and "lavfi" in command:
            self.calls.append(type("C", (), {"argv": command, "timeout": kwargs.get("timeout")})())  # type: ignore[arg-type]
            self.generated.append(command)
            if any(name in " ".join(command) for name in self.fail):
                return result(stderr="boom: bad thing\nmore\n", returncode=1)
            Path(command[-1]).write_bytes(b"x" * 100)
            return result()
        return super().__call__(argv, **kwargs)


ENCODERS_OUTPUT = """Encoders:
 V..... = Video
 ------
 V....D libx264              libx264 H.264 / AVC (codec h264)
 V....D libx265              libx265 H.265 / HEVC (codec hevc)
 A....D aac                  AAC
"""


def test_ffmpeg_encoders_parse():
    assert video.ffmpeg_encoders(ENCODERS_OUTPUT) == {"libx264", "libx265"}


def test_prepare_clips_generates_then_reuses(ctx: Context, tmp_path: Path):
    runner = WritingRunner()
    ctx.runner = runner
    clips = video.plan_clips((720, 1080), ["h264"], 30, 12)
    first = video.prepare_clips(clips, tmp_path / "clips", ctx)
    assert [f.reused for f in first] == [False, False]
    assert all(f.path is not None and f.path.read_bytes() == b"x" * 100 for f in first)
    assert not list((tmp_path / "clips").glob("*.part.mp4"))
    assert len(runner.generated) == 2
    again = video.prepare_clips(clips, tmp_path / "clips", ctx)
    assert [f.reused for f in again] == [True, True]
    assert len(runner.generated) == 2
    assert [call.timeout for call in runner.calls] == [1800, 1800]
    assert "Generating H.264 720p (12 s): this can take a few minutes on a Pi" in ctx.out.getvalue()


def test_prepare_clips_regenerates_an_empty_file(ctx: Context, tmp_path: Path):
    ctx.runner = WritingRunner()
    clip = video.Clip("h264", 720, 30, 12)
    (tmp_path / clip.name).write_bytes(b"")
    (found,) = video.prepare_clips([clip], tmp_path, ctx)
    assert not found.reused
    assert found.path is not None


def test_a_failed_clip_does_not_stop_the_others(ctx: Context, tmp_path: Path):
    ctx.runner = WritingRunner(fail=["1920x1080"])
    clips = video.plan_clips((720, 1080), ["h264"], 30, 12)
    low, high = video.prepare_clips(clips, tmp_path, ctx)
    assert low.path is not None
    assert high.path is None
    assert high.error == "boom: bad thing"
    assert not list(tmp_path.glob("*.part.mp4"))


@pytest.mark.parametrize("error", [CommandMissing("ffmpeg"), CommandTimeout("ffmpeg", 1800)])
def test_ffmpeg_missing_or_timing_out_while_generating(ctx: Context, runner: FakeRunner, tmp_path: Path, error):
    runner.on(video.ffmpeg_command(video.Clip("h264", 720, 30, 12), tmp_path / "hevc.part.mp4"), error)
    ctx.runner = lambda argv, **kw: (_ for _ in ()).throw(error)
    (found,) = video.prepare_clips([video.Clip("h264", 720, 30, 12)], tmp_path, ctx)
    assert found.path is None
    assert "ffmpeg" in found.error


def prepared_runner(tmp_path: Path, encoders: str = ENCODERS_OUTPUT) -> WritingRunner:
    runner = WritingRunner()
    runner.on(["ffmpeg", "-hide_banner", "-version"], "ffmpeg version 6.1.1 Copyright (c)\nbuilt with gcc\n")
    runner.on(["ffmpeg", "-hide_banner", "-encoders"], encoders)
    return runner


def test_prepare_without_ffmpeg_fails_with_the_install_hint(ctx: Context, tmp_path: Path):
    ctx.which = lambda name: None
    section = Section("x")
    assert video.prepare(parse("--video", "--clip-dir", str(tmp_path)), ctx, section, "") is None
    got = check(section, "ffmpeg")
    assert got.status is Status.FAIL
    assert got.detail == "ffmpeg is not installed (sudo apt install ffmpeg)"


def test_prepare_missing_h264_encoder_fails(ctx: Context, tmp_path: Path):
    ctx.runner = prepared_runner(tmp_path, " V....D libx265 HEVC\n")
    section = Section("x")
    assert video.prepare(parse("--video", "--clip-dir", str(tmp_path)), ctx, section, "") is None
    assert check(section, "libx264").status is Status.FAIL


def test_prepare_missing_hevc_encoder_skips_hevc(ctx: Context, tmp_path: Path):
    runner = prepared_runner(tmp_path, " V....D libx264 H.264\n")
    ctx.runner = runner
    section = Section("x")
    setup = video.prepare(
        parse("--video", "--video-codecs", "h264,hevc", "--video-heights", "720", "--clip-dir", str(tmp_path)),
        ctx,
        section,
        "",
    )
    assert setup is not None
    assert [c.id for c in setup.clips] == ["h264-720"]
    assert check(section, "HEVC clips").status is Status.SKIP
    assert check(section, "ffmpeg").detail == "ffmpeg version 6.1.1 Copyright (c)"
    assert check(section, "Clips").detail == f"1 generated, 0 reused, in {tmp_path}"


def test_prepare_builds_the_page_config(ctx: Context, tmp_path: Path):
    ctx.runner = prepared_runner(tmp_path)
    section = Section("x")
    args = parse("--video", "--video-heights", "720,2160", "--clip-dir", str(tmp_path))
    setup = video.prepare(args, ctx, section, "Raspberry Pi 5 Model B")
    assert setup is not None
    assert [c.id for c in setup.clips] == ["h264-720", "h264-2160", "hevc-720", "hevc-2160"]
    assert setup.paths[0].name == "h264-720p30-12s-v1.mp4"
    config = setup.config
    assert config["driftClip"] == "h264-720"
    assert config["loadTimeoutSeconds"] == 30
    assert config["gapSeconds"] == 1
    first = config["clips"][1]
    assert first == {
        "id": "h264-2160",
        "label": "H.264 2160p",
        "url": "/videos/1",
        "codec": "h264",
        "width": 3840,
        "height": 2160,
        "fps": 30,
        "seconds": 12,
        "bytes": 100,
        "mime": 'video/mp4; codecs="avc1.640033"',
    }
    # 4 clips * (2 * 12 + 10) + one drift pass of 12 s
    assert setup.wait_seconds == 4 * 34 + 12
    no_drift = video.prepare(
        parse("--video", "--no-drift", "--clip-dir", str(tmp_path), "--video-heights", "720"), ctx, Section("y"), ""
    )
    assert no_drift is not None
    assert no_drift.config["driftClip"] is None


def test_config_in_video_mode():
    config = render.build_config(parse("--video"), [], {"clips": []})
    assert config["mode"] == "video"
    assert config["video"] == {"clips": []}
    assert render.build_config(parse(), [])["mode"] == "render"


# -- the server: clips and marks

CLIP_BYTES = bytes(range(256)) * 20  # 5120 bytes


@pytest.fixture
def clip_server(tmp_path: Path):
    path = tmp_path / "clip.mp4"
    path.write_bytes(CLIP_BYTES)
    marks: list[tuple[str, str, str]] = []
    server = render.BenchServer({"mode": "video"}, videos=[path], on_mark=lambda *m: marks.append(m))
    server.start()
    server.marks = marks  # type: ignore[attr-defined]
    yield server
    server.stop()


def request(server: render.BenchServer, path: str, method: str = "GET", headers: dict[str, str] | None = None):
    parts = urllib.parse.urlsplit(server.url)
    conn = http.client.HTTPConnection(parts.hostname, parts.port, timeout=5)
    try:
        conn.request(method, path, headers=headers or {})
        response = conn.getresponse()
        return response.status, dict(response.getheaders()), response.read()
    finally:
        conn.close()


def test_video_whole_file(clip_server):
    status, headers, body = request(clip_server, "/videos/0")
    assert status == 200
    assert headers["Content-Type"] == "video/mp4"
    assert headers["Accept-Ranges"] == "bytes"
    assert int(headers["Content-Length"]) == len(CLIP_BYTES)
    assert body == CLIP_BYTES


def test_video_head_has_no_body(clip_server):
    status, headers, body = request(clip_server, "/videos/0", "HEAD")
    assert status == 200
    assert int(headers["Content-Length"]) == len(CLIP_BYTES)
    assert body == b""


@pytest.mark.parametrize(
    ("header", "first", "last"),
    [
        ("bytes=0-99", 0, 99),
        ("bytes=100-", 100, len(CLIP_BYTES) - 1),
        ("bytes=-50", len(CLIP_BYTES) - 50, len(CLIP_BYTES) - 1),
        ("bytes=-999999", 0, len(CLIP_BYTES) - 1),
        ("bytes=5000-999999", 5000, len(CLIP_BYTES) - 1),
    ],
)
def test_video_ranges(clip_server, header: str, first: int, last: int):
    status, headers, body = request(clip_server, "/videos/0", headers={"Range": header})
    assert status == 206
    assert headers["Content-Range"] == f"bytes {first}-{last}/{len(CLIP_BYTES)}"
    assert int(headers["Content-Length"]) == last - first + 1
    assert body == CLIP_BYTES[first : last + 1]


@pytest.mark.parametrize("header", ["bytes=99999-", "bytes=-0", f"bytes={len(CLIP_BYTES)}-"])
def test_unsatisfiable_range(clip_server, header: str):
    status, headers, _body = request(clip_server, "/videos/0", headers={"Range": header})
    assert status == 416
    assert headers["Content-Range"] == f"bytes */{len(CLIP_BYTES)}"


@pytest.mark.parametrize("header", ["bytes=5-1", "items=0-5", "bytes=0-5,10-20", "bytes=abc", "garbage"])
def test_ignored_range_headers_send_the_whole_file(clip_server, header: str):
    status, _headers, body = request(clip_server, "/videos/0", headers={"Range": header})
    assert status == 200
    assert body == CLIP_BYTES


@pytest.mark.parametrize("path", ["/videos/1", "/videos/x", "/videos/-1", "/videos/"])
def test_bad_video_index(clip_server, path: str):
    assert request(clip_server, path)[0] == 404


def test_a_dropped_connection_is_ignored(clip_server, tmp_path: Path):
    big = tmp_path / "big.mp4"
    big.write_bytes(b"y" * (3 * 1024 * 1024))
    clip_server.videos.append(big)
    parts = urllib.parse.urlsplit(clip_server.url)
    conn = http.client.HTTPConnection(parts.hostname, parts.port, timeout=5)
    conn.request("GET", "/videos/1")
    conn.getresponse().read(10)
    conn.close()
    time.sleep(0.2)
    assert request(clip_server, "/videos/0")[0] == 200


def post_json(server: render.BenchServer, path: str, body: object) -> int:
    parts = urllib.parse.urlsplit(server.url)
    conn = http.client.HTTPConnection(parts.hostname, parts.port, timeout=5)
    try:
        conn.request("POST", path, body=json.dumps(body), headers={"Content-Type": "application/json"})
        return conn.getresponse().status
    finally:
        conn.close()


def test_marks(clip_server):
    assert post_json(clip_server, "/mark", {"clip": "h264-1080", "phase": "alone", "event": "start"}) == 204
    assert post_json(clip_server, "/mark", {"clip": "h264-1080", "phase": "alone", "event": "end"}) == 204
    assert clip_server.marks == [("h264-1080", "alone", "start"), ("h264-1080", "alone", "end")]
    assert post_json(clip_server, "/mark", ["not", "an", "object"]) == 400


# -- CPU and memory per phase


def write_proc(root: Path, cpu: tuple[int, int], ticks: dict[int, tuple[int, int]], kb: int = 51200) -> None:
    root.mkdir(exist_ok=True)
    (root / "stat").write_text(f"cpu  {cpu[0]} 0 {cpu[1]} {cpu[1] * 0 + 800} 0 0 0 0 0 0\n")
    for pid, (utime, stime) in ticks.items():
        directory = root / str(pid)
        directory.mkdir(exist_ok=True)
        ppid = 1 if pid == 100 else 100
        (directory / "stat").write_text(f"{pid} (chromium) S {ppid} " + "0 " * 9 + f"{utime} {stime} 0 0 20\n")
        kind = "" if pid == 100 else "\x00--type=renderer"
        (directory / "cmdline").write_text(f"/usr/bin/chromium{kind}\x00")
        (directory / "smaps_rollup").write_text(f"Pss:  {kb} kB\n")
    (root / "meminfo").write_text("MemAvailable:  1000000 kB\n")


class Ticker:
    def __init__(self) -> None:
        self.now = 50.0

    def __call__(self) -> float:
        return self.now


def test_phase_meter_measures_cpu_and_memory(tmp_path: Path):
    proc = tmp_path / "proc"
    write_proc(proc, (100, 100), {100: (10, 10), 200: (0, 0)})
    clock = Ticker()
    meter = render.PhaseMeter(100, "/usr/bin/chromium", str(proc), clock, ticks_per_second=100)
    meter.mark("h264-1080", "alone", "start")
    clock.now += 2
    write_proc(proc, (200, 200), {100: (100, 100), 200: (50, 50)}, kb=102400)
    meter.mark("h264-1080", "alone", "end")
    usage = meter.usage[("h264-1080", "alone")]
    assert usage.seconds == 2
    # busy went 200 -> 400 over a total that went 1000 -> 1200: 200 of 200 would be 100, here totals are 900 -> 1000
    assert usage.system_cpu is not None
    assert usage.chromium_cpu == pytest.approx(100 * (300 - 20) / 100 / 2)
    assert usage.peak_kb == 2 * 102400
    assert meter.tracker.peak is not None


def test_phase_meter_tolerates_odd_marks(tmp_path: Path):
    proc = tmp_path / "proc"
    write_proc(proc, (100, 100), {100: (0, 0)})
    clock = Ticker()
    meter = render.PhaseMeter(100, "/usr/bin/chromium", str(proc), clock, ticks_per_second=100)
    meter.mark("c", "alone", "end")  # no start
    meter.mark("c", "alone", "start")
    clock.now += 1
    meter.mark("c", "alone", "start")  # repeated: restarts
    clock.now += 1
    meter.mark("c", "alone", "end")
    meter.mark("c", "alone", "end")  # repeated end
    meter.mark("c", "alone", "pause")  # unknown event
    assert meter.usage[("c", "alone")].seconds == 1


def test_phase_meter_without_chromium_measures_system_cpu_only(tmp_path: Path):
    proc = tmp_path / "proc"
    proc.mkdir()
    (proc / "stat").write_text("cpu  100 0 100 800 0 0 0 0\n")
    clock = Ticker()
    meter = render.PhaseMeter(None, "", str(proc), clock)
    meter.mark("c", "alone", "start")
    clock.now += 1
    (proc / "stat").write_text("cpu  200 0 200 1600 0 0 0 0\n")
    meter.mark("c", "alone", "end")
    usage = meter.usage[("c", "alone")]
    assert usage.system_cpu == pytest.approx(20.0)
    assert usage.chromium_cpu is None
    assert usage.peak_kb is None


# -- judging


def phase(
    name: str = "alone",
    *,
    total: int = 360,
    dropped: int = 0,
    expected: int = 360,
    presented: int | None = 360,
    stalls: int = 0,
    fade_frames: int = 180,
    fade_dropped: int = 0,
) -> dict:
    data = {
        "name": name,
        "seconds": 12,
        "frames": 720,
        "droppedFrames": 3,
        "frameMs": {"mean": 16.7, "median": 16.7, "p95": 17, "p99": 20, "max": 40.5},
        "fade": None,
        "video": {
            "playedSeconds": 12,
            "expectedFrames": expected,
            "totalFrames": total,
            "droppedFrames": dropped,
            "corruptedFrames": 0,
            "presentedFrames": presented,
            "stalls": stalls,
            "startMs": 41.2,
        },
    }
    if name == "crossfade":
        data["fade"] = {
            "name": "fade",
            "seconds": 3,
            "frames": fade_frames,
            "droppedFrames": fade_dropped,
            "frameMs": {},
        }
        data["fades"] = 2
    return data


def clip_result(clip: video.Clip, *phases: dict, error: str | None = None, **extra: object) -> dict:
    return {
        "id": clip.id,
        "label": clip.label,
        "codec": clip.codec,
        "width": clip.width,
        "height": clip.height,
        "fps": clip.fps,
        "seconds": clip.seconds,
        "bytes": 15_000_000,
        "canPlayType": "probably",
        "decodingInfo": {"supported": True, "smooth": True, "powerEfficient": False},
        "error": error,
        "phases": list(phases),
        **extra,
    }


def page_results(*clips: dict, viewport: tuple[int, float] = (1080, 1.0)) -> dict:
    return {
        "version": 1,
        "mode": "video",
        "userAgent": "Chrome/130",
        "viewport": {"width": 1920, "height": viewport[0], "devicePixelRatio": viewport[1], "stageScale": 1.0},
        "refreshIntervalMs": 16.7,
        "gpu": {"webgl": True, "renderer": "V3D 7.1"},
        "fonts": [{"family": "Figtree", "weight": "400", "status": "loaded"}],
        "colour": {
            "oklchSupported": True,
            "colorMixSupported": True,
            "oklchPixel": {"css": "a", "expected": [1, 2, 3], "actual": [1, 2, 3], "ok": True},
            "colorMixPixel": {"css": "b", "expected": [1, 2, 3], "actual": [1, 2, 3], "ok": True},
        },
        "photos": {"source": "generated", "decodeMs": [5, 6]},
        "memory": {"jsHeapUsedMB": 10, "jsHeapTotalMB": 20},
        "errors": [],
        "phases": [],
        "video": {"clips": list(clips)},
    }


def good_clip(clip: video.Clip, **extra: object) -> dict:
    return clip_result(clip, phase("alone"), phase("crossfade"), **extra)


def evaluate(results: dict, clips: list[video.Clip], model: str = "", usage=None, flags=None) -> Section:
    section = Section("Render probe (video)")
    video.evaluate(results, usage or {}, None, section, clips, model, flags)
    return section


H264_720 = video.Clip("h264", 720, 30, 12)
H264_1080 = video.Clip("h264", 1080, 30, 12)
H264_2160 = video.Clip("h264", 2160, 30, 12)
HEVC_1080 = video.Clip("hevc", 1080, 30, 12)


def test_a_clip_that_keeps_up_passes():
    usage = {
        ("h264-1080", "alone"): render.PhaseUsage(12, 40.0, 150.0, 300 * 1024),
        ("h264-1080", "crossfade"): render.PhaseUsage(12, 55.0, 190.0, 320 * 1024),
    }
    section = evaluate(page_results(good_clip(H264_1080)), [H264_1080], usage=usage)
    got = check(section, "H.264 1080p")
    assert got.status is Status.PASS
    assert got.detail.startswith("keeps up (alone: 0 of 360 frames dropped (0.0%)")
    assert "system CPU 55%" in got.detail
    assert "Chromium 190% of a core" in got.detail
    assert "hardware decoding" not in got.detail
    assert check(section, "Suggested max_height").detail == "1080"
    assert any("max_height: 1080" in note for note in section.notes)
    assert section.fact_value("CPU cores")


def test_hardware_decoding_is_mentioned():
    result = good_clip(H264_1080, decodingInfo={"supported": True, "smooth": True, "powerEfficient": True})
    section = evaluate(page_results(result), [H264_1080])
    assert check(section, "H.264 1080p").detail.endswith("hardware decoding)")
    assert any("H.264 hardware decoding reported for: 1080p" in n for n in section.notes)


@pytest.mark.parametrize(
    ("bad", "word"),
    [
        (phase(total=360, dropped=10), "frames dropped"),
        (phase(expected=360, presented=300), "not shown"),
        (phase(stalls=2), "2 stalls"),
    ],
)
def test_problems_in_the_alone_phase_fail_the_clip(bad: dict, word: str):
    result = clip_result(H264_1080, bad, phase("crossfade"))
    got = check(evaluate(page_results(result), [H264_1080]), "H.264 1080p")
    assert got.status is Status.FAIL
    assert got.detail.startswith("does not keep up")
    assert word in got.detail


def test_fade_drops_are_judged_apart_from_the_decoder():
    # As measured on a Pi 5 at 4K: the clip plays alone cleanly, and the drops come with the fades over it.
    result = clip_result(
        H264_1080, phase("alone"), phase("crossfade", dropped=9, presented=353, fade_frames=100, fade_dropped=10)
    )
    section = evaluate(page_results(result), [H264_1080])
    got = check(section, "H.264 1080p")
    assert got.status is Status.PASS
    assert got.detail.startswith("keeps up, but the fades to and from it are not smooth")
    assert "fade drops 9.1%" in got.detail
    fades = check(section, "Fades over video")
    assert fades.status is Status.FAIL
    assert "H.264 1080p 9.1%" in fades.detail
    assert check(section, "Suggested max_height").detail == "1080"


def test_smooth_fades_pass():
    result = clip_result(H264_1080, phase("alone"), phase("crossfade", fade_frames=100, fade_dropped=1))
    section = evaluate(page_results(result), [H264_1080])
    assert check(section, "H.264 1080p").detail.startswith("keeps up (")
    fades = check(section, "Fades over video")
    assert fades.status is Status.PASS
    assert fades.detail == "worst 1.0% of refreshes dropped (H.264 1080p)"


def test_a_stall_in_the_crossfade_fails_the_clip():
    result = clip_result(H264_1080, phase("alone"), phase("crossfade", stalls=1))
    got = check(evaluate(page_results(result), [H264_1080]), "H.264 1080p")
    assert got.status is Status.FAIL
    assert got.detail.startswith("does not keep up")
    assert "1 stalls" in got.detail


def test_fades_are_judged_only_for_clips_that_keep_up():
    bad = clip_result(H264_2160, phase(total=360, dropped=50), phase("crossfade", fade_frames=100, fade_dropped=50))
    section = evaluate(page_results(bad), [H264_2160])
    assert not any(c.name == "Fades over video" for c in section.checks)


def test_unknown_presented_frames_are_not_held_against_a_clip():
    result = clip_result(H264_1080, phase("alone", presented=None), phase("crossfade", presented=None))
    assert check(evaluate(page_results(result), [H264_1080]), "H.264 1080p").status is Status.PASS


def test_page_drops_outside_the_fades_are_not_judged():
    bad = phase("alone")
    bad["droppedFrames"] = 500
    result = clip_result(H264_1080, bad, phase("crossfade"))
    assert check(evaluate(page_results(result), [H264_1080]), "H.264 1080p").status is Status.PASS


def test_a_missing_phase_fails_the_clip():
    result = clip_result(H264_1080, phase("alone"))
    got = check(evaluate(page_results(result), [H264_1080]), "H.264 1080p")
    assert got.status is Status.FAIL
    assert "crossfade: not reported" in got.detail


def test_h264_error_fails():
    result = clip_result(H264_1080, error="no canplaythrough in 30 s")
    got = check(evaluate(page_results(result), [H264_1080]), "H.264 1080p")
    assert got.status is Status.FAIL
    assert "no canplaythrough in 30 s" in got.detail


def test_hevc_that_cannot_play_is_skipped_but_a_load_error_fails():
    unplayable = clip_result(HEVC_1080, error="cannot play HEVC", canPlayType="")
    section = evaluate(page_results(good_clip(H264_1080), unplayable), [H264_1080, HEVC_1080])
    got = check(section, "HEVC 1080p")
    assert got.status is Status.SKIP
    assert got.detail == "this Chromium can't play HEVC"
    broken = clip_result(HEVC_1080, error="media decode error", canPlayType="probably")
    section = evaluate(page_results(good_clip(H264_1080), broken), [H264_1080, HEVC_1080])
    assert check(section, "HEVC 1080p").status is Status.FAIL
    assert check(section, "Suggested max_height").detail == "1080"


def test_a_clip_the_page_never_reported_fails():
    section = evaluate(page_results(good_clip(H264_720)), [H264_720, H264_1080])
    assert check(section, "H.264 1080p").detail == "the page did not report this clip"


def test_suggestion_is_the_tallest_that_keeps_up():
    bad = clip_result(H264_2160, phase(total=360, dropped=50), phase("crossfade"))
    results = page_results(good_clip(H264_720), good_clip(H264_1080), bad, viewport=(2160, 1.0))
    section = evaluate(results, [H264_720, H264_1080, H264_2160])
    assert check(section, "Suggested max_height").detail == "1080"
    assert not any("scaled down" in note for note in section.notes)


def test_suggestion_is_capped_at_the_screen_height():
    results = page_results(good_clip(H264_720), good_clip(H264_1080), good_clip(H264_2160), viewport=(1080, 1.0))
    section = evaluate(results, [H264_720, H264_1080, H264_2160])
    assert check(section, "Suggested max_height").detail == "1080"
    assert any("up to 2160p" in n and "scaled down" in n for n in section.notes)
    # device pixels count: 540 css pixels at 2x is 1080 high
    results = page_results(good_clip(H264_720), good_clip(H264_1080), good_clip(H264_2160), viewport=(540, 2.0))
    assert check(evaluate(results, [H264_720, H264_1080, H264_2160]), "Suggested max_height").detail == "1080"


def test_suggestion_on_a_portrait_screen_uses_its_width():
    # 2560x1440 rotated 270: 1440 wide and 2560 high, so a 2160p clip would only be scaled down.
    results = page_results(good_clip(H264_720), good_clip(H264_1080), good_clip(H264_2160), viewport=(2560, 1.0))
    results["viewport"]["width"] = 1440
    section = evaluate(results, [H264_720, H264_1080, H264_2160])
    assert check(section, "Suggested max_height").detail == "1080"
    assert any("short side is only 1440 pixels" in n for n in section.notes)


def test_suggestion_on_a_screen_shorter_than_every_kept_clip():
    assert video.suggest_max_height([1080, 2160], 480) == (1080, True)
    assert video.suggest_max_height([720, 1080], 1080) == (1080, False)
    assert video.suggest_max_height([720, 1080], None) == (1080, False)
    assert video.suggest_max_height([], 1080) is None


def test_no_h264_clip_keeping_up_fails_the_suggestion():
    bad = clip_result(H264_720, phase(stalls=3), phase("crossfade"))
    section = evaluate(page_results(bad), [H264_720])
    got = check(section, "Suggested max_height")
    assert got.status is Status.FAIL
    assert section.failed


def test_hevc_only_has_no_suggestion():
    section = evaluate(page_results(good_clip(HEVC_1080)), [HEVC_1080])
    assert check(section, "Suggested max_height").status is Status.SKIP


def test_ambient_motion():
    drift = phase("drift")
    with_drift = clip_result(H264_1080, phase("alone"), phase("crossfade"), drift)
    section = evaluate(page_results(with_drift), [H264_1080])
    assert check(section, "Ambient motion on video").status is Status.PASS
    stuttering = clip_result(H264_1080, phase("alone"), phase("crossfade"), phase("drift", total=360, dropped=40))
    assert check(evaluate(page_results(stuttering), [H264_1080]), "Ambient motion on video").status is Status.FAIL
    assert check(evaluate(page_results(good_clip(H264_1080)), [H264_1080]), "Ambient motion on video").status is (
        Status.SKIP
    )


def test_table_rows_and_unknowns():
    usage = {("h264-1080", "alone"): render.PhaseUsage(12, 40.4, 151.0, 300 * 1024)}
    drift = clip_result(H264_1080, phase("alone"), phase("crossfade", fade_frames=100, fade_dropped=1), phase("drift"))
    broken = clip_result(H264_720, error="cannot decode")
    section = evaluate(page_results(broken, drift), [H264_720, H264_1080], usage=usage)
    table = next(t for t in section.tables if t.title == "Video playback")
    assert table.headers[:3] == ["Clip", "Phase", "Mbps"]
    assert [row[:2] for row in table.rows] == [
        ["H.264 720p", "not played"],
        ["H.264 1080p", "alone"],
        ["H.264 1080p", "crossfade"],
        ["H.264 1080p", "drift"],
    ]
    alone, crossfade = table.rows[1], table.rows[2]
    assert alone[2] == "10.0"  # 15 MB over 12 s
    assert alone[3:6] == ["360", "0", "0.0"]
    assert alone[6] == "0.4"  # whole-phase page drops: 3 of 723 refreshes
    assert alone[7] == "40.5"
    assert alone[9:] == ["40", "151", "300"]
    assert crossfade[6] == "1.0"  # fade stats: 1 of 101
    assert crossfade[9:] == ["-", "-", "-"]
    assert all(len(row) == len(table.headers) for row in table.rows)


def test_hardware_decoding_advice_by_model():
    results = page_results(good_clip(H264_1080))
    pi4 = evaluate(results, [H264_1080], model="Raspberry Pi 4 Model B")
    assert any("--extra-flags" in n and "chromium-flags.local.conf" in n for n in pi4.notes)
    pi5 = evaluate(results, [H264_1080], model="Raspberry Pi 5 Model B")
    assert any("no H.264 hardware decoder" in n for n in pi5.notes)
    assert not any("--extra-flags" in n for n in pi5.notes)
    other = evaluate(results, [H264_1080], model="")
    assert not any("hardware decoder" in n or "--extra-flags" in n for n in other.notes)
    efficient = page_results(good_clip(H264_1080, decodingInfo={"powerEfficient": True}))
    assert not any("--extra-flags" in n for n in evaluate(efficient, [H264_1080], model="Raspberry Pi 4").notes)


def test_shared_checks_and_facts_are_kept():
    results = page_results(good_clip(H264_1080))
    results["errors"] = ["boom"]
    results["gpu"] = {"webgl": True, "renderer": "SwiftShader"}
    section = evaluate(results, [H264_1080], flags=["--use-gl=egl", "--enable-features=A B"])
    assert check(section, "GPU").status is Status.FAIL
    assert check(section, "Page errors").detail == "boom"
    assert check(section, "Fonts").status is Status.PASS
    assert check(section, "Screen").status is Status.INFO
    assert section.fact_value("Browser") == "Chrome/130"
    assert section.fact_value("Extra flags") == "--use-gl=egl '--enable-features=A B'"
    assert any(n.startswith("JS heap") for n in section.notes)


def test_no_clips_reported_fails():
    section = evaluate(page_results(), [H264_1080])
    assert check(section, "Video playback").status is Status.FAIL


# -- run() end to end


@pytest.fixture
def isolated(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    proc = tmp_path / "emptyproc"
    proc.mkdir()
    monkeypatch.setattr(render, "PROC_ROOT", str(proc))
    monkeypatch.setattr(render, "on_console_vt", lambda: True)
    monkeypatch.setattr(system, "read_text", lambda path: "Raspberry Pi 4 Model B\x00" if "model" in path else None)


def wait_for_url(out) -> str:
    for _ in range(200):
        found = re.search(r"http://127\.0\.0\.1:\d+/", out.getvalue())
        if found:
            return found.group(0)
        time.sleep(0.05)
    raise AssertionError("the server never said where it was")


def test_run_in_no_launch_video_mode(ctx: Context, out, isolated, tmp_path: Path):
    ctx.runner = prepared_runner(tmp_path)
    args = parse(
        "--video",
        "--no-launch",
        "--video-heights",
        "720,1080",
        "--clip-dir",
        str(tmp_path / "clips"),
        "--warmup",
        "1",
        "--extra-flags=--use-gl=egl",
    )
    posted: dict[str, object] = {}

    def page() -> None:
        base = wait_for_url(out)
        with urllib_open(base + "config.json") as response:
            config = json.loads(response.read())
        posted["config"] = config
        clips = []
        for entry in config["video"]["clips"]:
            clip = video.Clip(entry["codec"], entry["height"], entry["fps"], entry["seconds"])
            assert urllib_open(base + entry["url"]).read() == b"x" * 100
            for name in ("alone", "crossfade"):
                for event in ("start", "end"):
                    post_to(base + "mark", {"clip": entry["id"], "phase": name, "event": event})
            clips.append(good_clip(clip))
        post_to(base + "progress", {"phase": "video", "message": "Playing H.264 720p alone"})
        post_to(base + "results", page_results(*clips))

    thread = threading.Thread(target=page)
    thread.start()
    section = render.run(args, ctx)
    thread.join(timeout=10)
    config = posted["config"]
    assert config["mode"] == "video"
    assert config["video"]["driftClip"] == "h264-1080"
    assert [c["id"] for c in config["video"]["clips"]] == ["h264-720", "h264-1080"]
    assert section.title == "Render probe (video)"
    assert check(section, "Page ran").status is Status.PASS
    assert check(section, "H.264 720p").status is Status.PASS
    assert check(section, "H.264 1080p").status is Status.PASS
    assert check(section, "Suggested max_height").detail == "1080"
    assert check(section, "Ambient motion on video").status is Status.SKIP
    assert section.fact_value("Extra flags") == "--use-gl=egl"
    assert "video: Playing H.264 720p alone" in out.getvalue()
    assert "Generating H.264 720p" in out.getvalue()
    assert not section.failed


def urllib_open(url: str):
    import urllib.request

    return urllib.request.urlopen(url, timeout=5)


def post_to(url: str, body: object) -> None:
    import urllib.request

    urllib.request.urlopen(urllib.request.Request(url, data=json.dumps(body).encode(), method="POST"), timeout=5)


def test_run_stops_when_ffmpeg_is_missing(ctx: Context, isolated, tmp_path: Path):
    ctx.which = lambda name: None
    section = render.run(parse("--video", "--no-launch", "--clip-dir", str(tmp_path)), ctx)
    assert check(section, "ffmpeg").detail == "ffmpeg is not installed (sudo apt install ffmpeg)"
    assert section.failed
    assert not [c for c in section.checks if c.name == "Page ran"]


def test_run_checks_chromium_before_ffmpeg(ctx: Context, isolated, tmp_path: Path):
    ctx.which = lambda name: None
    section = render.run(parse("--video", "--clip-dir", str(tmp_path)), ctx)
    assert [c.name for c in section.checks] == ["Chromium"]


def test_all_clips_failing_stops_the_probe(ctx: Context, isolated, tmp_path: Path):
    runner = prepared_runner(tmp_path)
    runner.fail = ("lavfi",)
    ctx.runner = runner
    section = render.run(parse("--video", "--no-launch", "--clip-dir", str(tmp_path / "c")), ctx)
    assert check(section, "H.264 720p").status is Status.FAIL
    assert check(section, "H.264 2160p").status is Status.FAIL
    assert section.failed
    assert not [c for c in section.checks if c.name == "Page ran"]


# -- real ffmpeg


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="no ffmpeg")
def test_real_ffmpeg_makes_a_tiny_clip(tmp_path: Path):
    from hw_probe.runner import subprocess_runner

    encoders = subprocess.run(["ffmpeg", "-hide_banner", "-encoders"], capture_output=True, text=True).stdout
    if "libx264" not in video.ffmpeg_encoders(encoders):
        pytest.skip("this ffmpeg has no libx264")
    ctx = Context(runner=subprocess_runner(), prompter=None, out=__import__("io").StringIO())  # type: ignore[arg-type]
    clip = video.Clip("h264", 144, 10, 1)
    (found,) = video.prepare_clips([clip], tmp_path, ctx)
    assert found.error == ""
    assert found.path is not None
    assert found.path.stat().st_size > 1000
    probe = shutil.which("ffprobe")
    if probe:
        info = subprocess.run(
            [
                probe,
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=codec_name,profile,width,height,pix_fmt",
                "-of",
                "csv=p=0",
                str(found.path),
            ],
            capture_output=True,
            text=True,
        ).stdout.strip()
        assert info == "h264,High,256,144,yuv420p"
    (again,) = video.prepare_clips([clip], tmp_path, ctx)
    assert again.reused


def test_a_phase_that_stopped_early_fails():
    slow = phase("alone")
    slow["video"]["playedSeconds"] = 5.0
    result = clip_result(H264_1080, slow, phase("crossfade"))
    got = check(evaluate(page_results(result), [H264_1080]), "H.264 1080p")
    assert got.status is Status.FAIL
    assert "played only 5.0 of 12 s" in got.detail


def test_presented_frames_above_expected_are_not_missed_frames():
    odd = phase("alone", total=300, expected=340, presented=345)
    assert video.judge_phase(odd, 12).ok
    assert video.judge_phase(odd, 12).missed_pct == 0
