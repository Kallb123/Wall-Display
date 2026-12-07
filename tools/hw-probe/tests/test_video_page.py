"""The video probe's page, run for real: headless Chromium, the real BenchServer, and tiny clips made by ffmpeg."""

import argparse
import shutil
import subprocess
from pathlib import Path

import pytest

from hw_probe import render

from .test_render import find_chromium

CLIP_SECONDS = 3

# (id, label, codec, ffmpeg encoder args, MIME the page asks about)
CLIPS = [
    (
        "h264-360",
        "H.264 360p",
        "h264",
        ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-profile:v", "high", "-level:v", "3.1"],
        'video/mp4; codecs="avc1.64001f"',
    ),
    (
        "hevc-360",
        "HEVC 360p",
        "hevc",
        ["-c:v", "libx265", "-preset", "veryfast", "-crf", "26", "-tag:v", "hvc1", "-x265-params", "log-level=error"],
        'video/mp4; codecs="hvc1.1.6.L93.90"',
    ),
]


def make_clip(path: Path, encoder: list[str]) -> bool:
    command = [
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        f"testsrc2=size=640x360:rate=30:duration={CLIP_SECONDS}",
        "-vf",
        "noise=alls=12:allf=t+u",
        *encoder,
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        "-an",
        str(path),
    ]
    return subprocess.run(command, capture_output=True, timeout=120).returncode == 0


def parse(*argv: str) -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    render.add_arguments(parser)
    return parser.parse_args(list(argv))


def test_video_page_in_headless_chromium(tmp_path: Path):
    browser = find_chromium()
    if browser is None:
        pytest.skip("no Chromium to run the page in")
    if shutil.which("ffmpeg") is None:
        pytest.skip("no ffmpeg to make test clips with")

    paths: list[Path] = []
    clips: list[dict] = []
    for clip_id, label, codec, encoder, mime in CLIPS:
        path = tmp_path / f"{clip_id}.mp4"
        if not make_clip(path, encoder):
            # An ffmpeg built without libx265 must not fail the page test; H.264 is the one that matters.
            if codec == "h264":
                pytest.skip("ffmpeg cannot encode H.264 here")
            continue
        paths.append(path)
        clips.append(
            {
                "id": clip_id,
                "label": label,
                "url": f"/videos/{len(paths) - 1}",
                "codec": codec,
                "width": 640,
                "height": 360,
                "fps": 30,
                "seconds": CLIP_SECONDS,
                "bytes": path.stat().st_size,
                "mime": mime,
            }
        )

    args = parse("--warmup", "1", "--fade-seconds", "0.5", "--photo-interval", "2")
    config = {
        **render.build_config(args, []),
        "mode": "video",
        "video": {"clips": clips, "loadTimeoutSeconds": 20, "gapSeconds": 0.5, "driftClip": "h264-360"},
    }
    marks: list[tuple[str, str, str]] = []
    server = render.BenchServer(config, [], videos=paths, on_mark=lambda *mark: marks.append(mark))
    url = server.start()
    proc = subprocess.Popen(
        [
            browser,
            "--headless=new",
            "--no-sandbox",
            "--disable-gpu-sandbox",
            "--autoplay-policy=no-user-gesture-required",
            "--window-size=1280,720",
            f"--user-data-dir={tmp_path / 'profile'}",
            url,
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    try:
        arrived = server.wait(120)
    finally:
        render.stop_process_group(proc, lambda s: None)
        server.stop()
    assert arrived, "the page posted no results within 120 s"

    results = server.results
    assert results["version"] == 1
    assert results["mode"] == "video"
    assert results["phases"] == []
    assert results["errors"] == []
    assert results["refreshIntervalMs"] > 0
    assert results["fonts"]
    assert results["photos"]["count"] > 0

    by_id = {clip["id"]: clip for clip in results["video"]["clips"]}
    assert list(by_id) == [clip["id"] for clip in clips]
    for clip in clips:
        got = by_id[clip["id"]]
        for key in ("label", "codec", "width", "height", "fps", "seconds", "bytes"):
            assert got[key] == clip[key]
        assert got["canPlayType"] in ("", "maybe", "probably")
        assert got["decodingInfo"] is None or "powerEfficient" in got["decodingInfo"]

    h264 = by_id["h264-360"]
    assert h264["error"] is None, h264["error"]
    assert [p["name"] for p in h264["phases"]] == ["alone", "crossfade", "drift"]
    for phase in h264["phases"]:
        assert phase["frames"] > 0
        assert set(phase["frameMs"]) == {"mean", "median", "p95", "p99", "max"}
        video = phase["video"]
        assert set(video) == {
            "playedSeconds",
            "expectedFrames",
            "totalFrames",
            "droppedFrames",
            "corruptedFrames",
            "presentedFrames",
            "stalls",
            "startMs",
        }
        # Played to its end (3 s, give or take the last frame), and the decoder counted what it decoded.
        assert video["playedSeconds"] > CLIP_SECONDS - 0.5
        assert video["expectedFrames"] > 0
        assert video["totalFrames"] > 0
        assert video["stalls"] == 0
    alone, crossfade, drift = h264["phases"]
    assert alone["fade"] is None and drift["fade"] is None
    assert crossfade["fades"] == 2
    assert crossfade["fade"]["frames"] > 0

    # Headless Chromium here cannot play HEVC, a build that can must play it all; either way the run goes on.
    hevc = by_id.get("hevc-360")
    if hevc is not None:
        if hevc["error"] is None:
            assert [p["name"] for p in hevc["phases"]] == ["alone", "crossfade"]
            assert all(p["video"]["totalFrames"] > 0 for p in hevc["phases"])
        else:
            assert isinstance(hevc["error"], str) and hevc["error"]

    # Every measured phase was bracketed by a start and an end mark, in that order.
    for clip_id, clip in by_id.items():
        for phase in clip["phases"]:
            wanted = [(clip_id, phase["name"], "start"), (clip_id, phase["name"], "end")]
            seen = [mark for mark in marks if mark[:2] == wanted[0][:2]]
            assert seen == wanted
