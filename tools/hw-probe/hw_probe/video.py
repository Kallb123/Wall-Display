"""`hw-probe render --video`: can this Pi's Chromium play the kiosk's videos, alone and crossfaded with a photo?

Three jobs, kept apart so they can be tested without a Pi:

- make the test clips with ffmpeg (H.264 always, HEVC on a Pi 5) and keep them in a cache folder, so later runs
  reuse them (`prepare`, `plan_clips`, `ffmpeg_command`, `prepare_clips`);
- describe them to the page (`video_config`) and give each its MIME type, which the page asks Chromium about;
- judge what the page measured, with the CPU and memory that render.py read from /proc for each phase
  (`evaluate`): which heights keep up, and what `photos.video.max_height` to use.

The page plays each clip alone and crossfaded with a photo; render.py serves the files and tells this module when
each phase starts and ends.
"""

import argparse
import contextlib
import os
import shlex
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from . import render
from .context import Context
from .report import Section, Status, Table
from .runner import CommandMissing, CommandTimeout

H264 = "h264"
HEVC = "hevc"
CODEC_LABELS = {H264: "H.264", HEVC: "HEVC"}
ENCODERS = {H264: "libx264", HEVC: "libx265"}

DEFAULT_HEIGHTS = (720, 1080, 1440, 2160)
MIN_HEIGHT = 144
MAX_HEIGHT = 2160
DEFAULT_CLIP_SECONDS = 12
MIN_CLIP_SECONDS = 4
DEFAULT_FPS = 30
MAX_FPS = 60

# Bump when the ffmpeg recipe changes, so old clips are not reused.
RECIPE_VERSION = "v1"
GENERATE_TIMEOUT_SECONDS = 1800
LOAD_TIMEOUT_SECONDS = 30
GAP_SECONDS = 1
# How long the page may take on a clip beyond playing it twice (loading, releasing, the gap).
CLIP_OVERHEAD_SECONDS = 10

# Rough lines for "plays well enough on a wall display", not specifications.
VIDEO_DROPPED_MAX_PCT = 1.0  # frames the decoder dropped, of all it was given
VIDEO_MISSED_MAX_PCT = 3.0  # frames that should have been shown but were not, of those expected
PLAYED_MIN_FRACTION = 0.9  # a phase that played less of the clip than this did not keep up

# H.264 / HEVC level by clip height at up to 30 fps, and the next level up for higher frame rates.
LEVELS = ((480, "3.0"), (720, "3.1"), (1080, "4.0"), (1440, "5.0"))
TOP_LEVEL = "5.1"
NEXT_LEVEL = {"3.0": "3.1", "3.1": "3.2", "4.0": "4.2", "5.0": "5.1", "5.1": "5.2"}

PHASE_ORDER = ("alone", "crossfade", "drift")

HW_ADVICE_PI4 = (
    "An H.264 clip was not decoded by the hardware: on a Pi 4 that usually means Chromium is decoding in software. "
    "Try a hardware-decoding flag with --extra-flags (for example the V4L2 video decoder features of this Chromium), "
    "compare the runs, and put a flag that helps in /etc/wallcal-kiosk/chromium-flags.local.conf."
)
HW_ADVICE_PI5 = (
    "The Pi 5 has no H.264 hardware decoder, so H.264 is decoded in software (the CPU columns show the cost); "
    "the table says whether that keeps up."
)


# ---------------------------------------------------------------------------------------------------------------
# Options


def _integer(text: str, what: str) -> int:
    try:
        return int(text.strip())
    except ValueError:
        raise argparse.ArgumentTypeError(f"{what} must be a whole number, not {text!r}") from None


def heights_arg(text: str) -> tuple[int, ...]:
    """`720,1080`: each an even whole number from 144 to 2160. Sorted, without repeats."""
    heights = set()
    for part in text.split(","):
        height = _integer(part, "a clip height")
        if not MIN_HEIGHT <= height <= MAX_HEIGHT or height % 2:
            raise argparse.ArgumentTypeError(f"clip heights must be even numbers from {MIN_HEIGHT} to {MAX_HEIGHT}")
        heights.add(height)
    return tuple(sorted(heights))


def codecs_arg(text: str) -> tuple[str, ...]:
    """`auto`, or `h264`, `hevc` or both."""
    names = [part.strip().lower() for part in text.split(",")]
    if names == ["auto"]:
        return ("auto",)
    if not names or any(name not in CODEC_LABELS for name in names):
        raise argparse.ArgumentTypeError("codecs are auto, h264 or hevc (comma-separated)")
    return tuple(name for name in CODEC_LABELS if name in names)


def clip_seconds_arg(text: str) -> int:
    seconds = _integer(text, "the clip length")
    if seconds < MIN_CLIP_SECONDS:
        raise argparse.ArgumentTypeError(f"clips must be at least {MIN_CLIP_SECONDS} seconds long")
    return seconds


def fps_arg(text: str) -> int:
    fps = _integer(text, "the frame rate")
    if not 1 <= fps <= MAX_FPS:
        raise argparse.ArgumentTypeError(f"the frame rate must be from 1 to {MAX_FPS}")
    return fps


def flags_arg(text: str) -> list[str]:
    """Chromium flags written as one shell-quoted string."""
    try:
        return shlex.split(text)
    except ValueError as error:
        raise argparse.ArgumentTypeError(f"cannot read the flags: {error}") from None


def resolve_codecs(codecs: tuple[str, ...], model: str) -> list[str]:
    """`auto` is H.264, plus HEVC on a Raspberry Pi 5 (the Pi 4 decodes HEVC in hardware only through its own path)."""
    if codecs == ("auto",):
        return [H264, HEVC] if "Raspberry Pi 5" in model else [H264]
    return list(codecs)


def default_clip_dir(environ: Mapping[str, str] | None = None, home: Path | None = None) -> Path:
    env = os.environ if environ is None else environ
    cache = env.get("XDG_CACHE_HOME")
    base = Path(cache) if cache else (home or Path.home()) / ".cache"
    return base / "hw-probe" / "clips"


# ---------------------------------------------------------------------------------------------------------------
# Clips


@dataclass(frozen=True)
class Clip:
    codec: str
    height: int
    fps: int
    seconds: int

    @property
    def id(self) -> str:
        return f"{self.codec}-{self.height}"

    @property
    def label(self) -> str:
        return f"{CODEC_LABELS[self.codec]} {self.height}p"

    @property
    def width(self) -> int:
        """16:9, rounded to an even number (yuv420p needs it)."""
        return round(self.height * 16 / 9 / 2) * 2

    @property
    def name(self) -> str:
        return f"{self.codec}-{self.height}p{self.fps}-{self.seconds}s-{RECIPE_VERSION}.mp4"

    @property
    def level(self) -> str:
        return level_for(self.height, self.fps)

    @property
    def mime(self) -> str:
        return mime_type(self.codec, self.level)


def level_for(height: int, fps: int) -> str:
    """The codec level that fits a clip: by height up to 30 fps, one step higher above that."""
    level = next((name for limit, name in LEVELS if height <= limit), TOP_LEVEL)
    return NEXT_LEVEL[level] if fps > 30 else level


def mime_type(codec: str, level: str) -> str:
    """The `type` string the page gives `canPlayType` and `decodingInfo`."""
    if codec == HEVC:
        return f'video/mp4; codecs="hvc1.1.6.L{round(float(level) * 30)}.90"'
    return f'video/mp4; codecs="avc1.6400{round(float(level) * 10):02x}"'


def plan_clips(heights: tuple[int, ...], codecs: list[str], fps: int, seconds: int) -> list[Clip]:
    """Every clip to play: H.264 first, then HEVC, each by height ascending."""
    return [
        Clip(codec, height, fps, seconds) for codec in (H264, HEVC) if codec in codecs for height in sorted(heights)
    ]


def ffmpeg_command(clip: Clip, output: Path) -> list[str]:
    """H.264 High (or HEVC), yuv420p, faststart, no audio: what the photo frame's videos will be."""
    source = f"testsrc2=size={clip.width}x{clip.height}:rate={clip.fps}:duration={clip.seconds}"
    command = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", source]
    command += ["-vf", "noise=alls=12:allf=t+u"]
    if clip.codec == HEVC:
        command += ["-c:v", "libx265", "-preset", "veryfast", "-crf", "26", "-tag:v", "hvc1", "-pix_fmt", "yuv420p"]
        command += ["-x265-params", f"log-level=error:level-idc={clip.level}"]
    else:
        command += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-profile:v", "high"]
        command += ["-level:v", clip.level, "-pix_fmt", "yuv420p"]
    return [*command, "-movflags", "+faststart", "-an", os.fspath(output)]


@dataclass
class ClipFile:
    clip: Clip
    path: Path | None  # None when it could not be made
    reused: bool = False
    error: str = ""


def prepare_clips(clips: list[Clip], directory: Path, ctx: Context) -> list[ClipFile]:
    """Each clip's file in `directory`: reused when it is already there, else made with ffmpeg. A failure is kept."""
    files = []
    for clip in clips:
        path = directory / clip.name
        if path.is_file() and path.stat().st_size > 0:
            files.append(ClipFile(clip, path, reused=True))
            continue
        ctx.say(f"Generating {clip.label} ({clip.seconds} s): this can take a few minutes on a Pi")
        files.append(_generate(clip, path, ctx))
    return files


def _generate(clip: Clip, path: Path, ctx: Context) -> ClipFile:
    part = path.with_name(f"{path.stem}.part.mp4")
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        result = ctx.runner(ffmpeg_command(clip, part), timeout=GENERATE_TIMEOUT_SECONDS)
    except CommandMissing:
        return ClipFile(clip, None, error="ffmpeg is not installed")
    except CommandTimeout:
        _remove(part)
        return ClipFile(clip, None, error=f"ffmpeg did not finish within {GENERATE_TIMEOUT_SECONDS // 60} minutes")
    except OSError as error:
        return ClipFile(clip, None, error=f"cannot write to {path.parent}: {error.strerror or error}")
    if not result.ok:
        _remove(part)
        return ClipFile(clip, None, error=result.first_error_line() or f"ffmpeg exited with status {result.returncode}")
    try:
        if part.stat().st_size == 0:
            raise OSError("empty")
        os.replace(part, path)
    except OSError:
        _remove(part)
        return ClipFile(clip, None, error="ffmpeg finished but wrote no file")
    return ClipFile(clip, path)


def _remove(path: Path) -> None:
    with contextlib.suppress(OSError):
        path.unlink()


def pick_drift_clip(clips: list[Clip]) -> Clip | None:
    """The H.264 clip with the largest height up to 1080 (else the smallest H.264 clip); None without H.264."""
    h264 = [clip for clip in clips if clip.codec == H264]
    if not h264:
        return None
    small = [clip for clip in h264 if clip.height <= 1080]
    return max(small, key=lambda clip: clip.height) if small else min(h264, key=lambda clip: clip.height)


def video_config(files: list[ClipFile], drift: bool) -> dict[str, Any]:
    """The `video` part of /config.json for the clips that exist (`path` set), in order."""
    clips = []
    made = [f for f in files if f.path is not None]
    for index, file in enumerate(made):
        assert file.path is not None
        clip = file.clip
        clips.append(
            {
                "id": clip.id,
                "label": clip.label,
                "url": f"/videos/{index}",
                "codec": clip.codec,
                "width": clip.width,
                "height": clip.height,
                "fps": clip.fps,
                "seconds": clip.seconds,
                "bytes": file.path.stat().st_size,
                "mime": clip.mime,
            }
        )
    chosen = pick_drift_clip([f.clip for f in made]) if drift else None
    return {
        "clips": clips,
        "loadTimeoutSeconds": LOAD_TIMEOUT_SECONDS,
        "gapSeconds": GAP_SECONDS,
        "driftClip": chosen.id if chosen else None,
    }


def wait_seconds(clips: list[Clip], drift: bool) -> float:
    """How long the page should take after its warm-up: each clip twice plus overhead, and one drift pass."""
    total = sum(2 * clip.seconds + CLIP_OVERHEAD_SECONDS for clip in clips)
    chosen = pick_drift_clip(clips) if drift else None
    return total + (chosen.seconds if chosen else 0)


# ---------------------------------------------------------------------------------------------------------------
# Getting ready to run


@dataclass
class VideoSetup:
    clips: list[Clip]  # the ones that exist
    paths: list[Path]  # their files, in the order of the page's /videos/<n> urls
    config: dict[str, Any]
    wait_seconds: float


def ffmpeg_encoders(text: str) -> set[str]:
    """The names of the encoders in the output of `ffmpeg -encoders`."""
    names = set()
    for line in text.splitlines():
        fields = line.split()
        if len(fields) >= 2 and fields[0].startswith("V") and len(fields[0]) == 6 and fields[1] != "=":
            names.add(fields[1])
    return names


def _ffmpeg_version(ctx: Context) -> str | None:
    try:
        result = ctx.runner(["ffmpeg", "-hide_banner", "-version"], timeout=10)
    except (CommandMissing, CommandTimeout):
        return None
    return next((line.strip() for line in result.stdout.splitlines() if line.strip()), None) if result.ok else None


def _encoders(ctx: Context) -> set[str] | None:
    try:
        result = ctx.runner(["ffmpeg", "-hide_banner", "-encoders"], timeout=30)
    except (CommandMissing, CommandTimeout):
        return None
    return ffmpeg_encoders(result.stdout) if result.ok else None


def prepare(args: argparse.Namespace, ctx: Context, section: Section, model: str) -> VideoSetup | None:
    """The ffmpeg checks and the clips. None (with a FAIL check added) when the probe cannot go on."""
    codecs = resolve_codecs(args.video_codecs, model)
    if not ctx.which("ffmpeg"):
        section.add("ffmpeg", Status.FAIL, "ffmpeg is not installed (sudo apt install ffmpeg)")
        return None
    version = _ffmpeg_version(ctx)
    section.add("ffmpeg", Status.PASS if version else Status.INFO, version or "found, but its version was unreadable")
    encoders = _encoders(ctx)
    if encoders is not None:
        for codec in list(codecs):
            if ENCODERS[codec] in encoders:
                continue
            if codec == H264 and codecs == [H264]:
                section.add(ENCODERS[codec], Status.FAIL, "this ffmpeg cannot encode H.264 (sudo apt install ffmpeg)")
                return None
            section.add(f"{CODEC_LABELS[codec]} clips", Status.SKIP, f"this ffmpeg has no {ENCODERS[codec]} encoder")
            codecs.remove(codec)
    if not codecs:
        section.add("Clips", Status.FAIL, "no clips to play")
        return None
    directory = args.clip_dir or default_clip_dir()
    plan = plan_clips(args.video_heights, codecs, args.video_fps, args.clip_seconds)
    files = prepare_clips(plan, directory, ctx)
    for file in files:
        if file.path is None:
            section.add(file.clip.label, Status.FAIL, f"could not make the clip: {file.error}")
    made = [file for file in files if file.path is not None]
    reused = sum(file.reused for file in made)
    section.add("Clips", Status.INFO, f"{len(made) - reused} generated, {reused} reused, in {directory}")
    if not made:
        return None
    drift = not args.no_drift
    clips = [file.clip for file in made]
    return VideoSetup(
        clips,
        [file.path for file in made if file.path is not None],
        video_config(made, drift),
        wait_seconds(clips, drift),
    )


# ---------------------------------------------------------------------------------------------------------------
# Judging


@dataclass(frozen=True)
class PhaseJudgement:
    ok: bool  # everything within the limits
    detail: str
    dropped_pct: float | None  # decoder dropped, of its frames
    missed_pct: float | None
    page_pct: float | None  # the page's own dropped refreshes (fades for a crossfade)
    plays: bool = True  # played to the end without stalling: the decoder was not the thing that gave out
    frames_ok: bool = True  # the video's dropped and missed frames are within the limits


def _video_dropped_pct(video: Mapping[str, Any]) -> float | None:
    total = video.get("totalFrames")
    if not total:
        return None
    return 100 * (video.get("droppedFrames") or 0) / total


def _missed_pct(video: Mapping[str, Any]) -> float | None:
    expected, presented = video.get("expectedFrames"), video.get("presentedFrames")
    if not expected or presented is None:
        return None
    return 100 * max(0, expected - presented) / expected


def _page_pct(phase: Mapping[str, Any]) -> float | None:
    """Dropped refreshes inside the fades for a crossfade, over the whole phase otherwise."""
    stats = phase.get("fade") if phase.get("name") == "crossfade" else phase
    if not isinstance(stats, Mapping) or not stats.get("frames"):
        return None
    return render._dropped_pct(stats)


def judge_phase(phase: Mapping[str, Any], seconds: float | None = None) -> PhaseJudgement:
    """Does a phase's video play within the limits? A number the page could not read is not held against it.

    `seconds` is the clip's length: a phase that played well under it (the page gives up on a stalled clip) fails.
    """
    video = phase.get("video") if isinstance(phase.get("video"), Mapping) else {}
    assert isinstance(video, Mapping)
    dropped = _video_dropped_pct(video)
    missed = _missed_pct(video)
    page = _page_pct(phase)
    stalls = video.get("stalls") or 0
    frames_ok = plays = fades_ok = True
    parts = []
    if dropped is not None:
        parts.append(f"{video.get('droppedFrames') or 0} of {video.get('totalFrames')} frames dropped ({dropped:.1f}%)")
        frames_ok = dropped <= VIDEO_DROPPED_MAX_PCT
    if missed is not None:
        parts.append(f"{missed:.1f}% not shown")
        frames_ok = frames_ok and missed <= VIDEO_MISSED_MAX_PCT
    if phase.get("name") == "crossfade" and page is not None:
        parts.append(f"fade drops {page:.1f}%")
        fades_ok = page <= render.CROSSFADE_DROPPED_MAX_PCT
    played = video.get("playedSeconds")
    if seconds and played is not None and played < PLAYED_MIN_FRACTION * seconds:
        parts.append(f"played only {played:.1f} of {seconds:g} s")
        plays = False
    if stalls:
        parts.append(f"{stalls} stalls")
        plays = False
    if not parts:
        parts.append("no video numbers")
    ok = frames_ok and plays and fades_ok
    return PhaseJudgement(ok, ", ".join(parts), dropped, missed, page, plays, frames_ok)


def _phase_of(clip_result: Mapping[str, Any], name: str) -> dict[str, Any] | None:
    for phase in clip_result.get("phases") or []:
        if isinstance(phase, dict) and phase.get("name") == name:
            return phase
    return None


def _percent(value: float | None) -> str:
    return "-" if value is None else f"{value:.0f}"


def _usage_text(usages: list[render.PhaseUsage]) -> str:
    system_cpu = [u.system_cpu for u in usages if u.system_cpu is not None]
    chromium = [u.chromium_cpu for u in usages if u.chromium_cpu is not None]
    parts = []
    if system_cpu:
        parts.append(f"system CPU {max(system_cpu):.0f}%")
    if chromium:
        parts.append(f"Chromium {max(chromium):.0f}% of a core")
    return ", ".join(parts)


@dataclass(frozen=True)
class ClipVerdict:
    clip: Clip
    status: Status
    detail: str
    keeps_up: bool = False
    fade_pct: float | None = None  # the page's dropped refreshes in the fades to and from the clip


def judge_clip(
    clip: Clip, result: Mapping[str, Any] | None, usage: Mapping[tuple[str, str], render.PhaseUsage]
) -> ClipVerdict:
    """PASS when the decoder keeps up; the HEVC-not-playable case is SKIP.

    The decoder keeps up when the clip plays alone within the limits, and plays through its crossfade without
    stalling. Frames dropped while it crossfades with a photo are the fade's smoothness, not the decoder's: they are
    in the detail and judged with the other clips' fades by "Fades over video", as the render probe judges the
    crossfade between photos.
    """
    if result is None:
        return ClipVerdict(clip, Status.FAIL, "the page did not report this clip")
    error = result.get("error")
    if error:
        if clip.codec == HEVC and result.get("canPlayType") == "":
            return ClipVerdict(clip, Status.SKIP, "this Chromium can't play HEVC")
        return ClipVerdict(clip, Status.FAIL, f"could not play it: {error}")
    parts = []
    keeps_up = True
    fades_smooth = True
    fade_pct = None
    used = []
    for name in ("alone", "crossfade"):
        phase = _phase_of(result, name)
        if phase is None:
            parts.append(f"{name}: not reported")
            keeps_up = False
            continue
        judged = judge_phase(phase, clip.seconds)
        if name == "alone":
            keeps_up = keeps_up and judged.ok
        else:
            keeps_up = keeps_up and judged.plays
            fades_smooth = judged.ok
            fade_pct = judged.page_pct
        parts.append(f"{name}: {judged.detail}")
        if (clip.id, name) in usage:
            used.append(usage[(clip.id, name)])
    if used:
        parts.append(_usage_text(used))
    if (result.get("decodingInfo") or {}).get("powerEfficient"):
        parts.append("hardware decoding")
    if not keeps_up:
        verb = "does not keep up"
    elif fades_smooth:
        verb = "keeps up"
    else:
        verb = "keeps up, but the fades to and from it are not smooth"
    status = Status.PASS if keeps_up else Status.FAIL
    return ClipVerdict(clip, status, f"{verb} ({'; '.join(parts)})", keeps_up, fade_pct)


def suggest_max_height(kept: list[int], screen_height: int | None) -> tuple[int, bool] | None:
    """The `photos.video.max_height` to use, and whether taller heights also kept up but would only be scaled down."""
    if not kept:
        return None
    best = max(kept)
    if screen_height is None or best <= screen_height:
        return best, False
    fitting = [height for height in kept if height <= screen_height]
    return (max(fitting) if fitting else min(kept)), True


def _screen_short_side(results: Mapping[str, Any]) -> int | None:
    """The screen's shorter side in device pixels: its height in landscape, its width in portrait.

    `max_height` is the short side of a clip at the stage's own shape (a landscape clip's height, a portrait one's
    width), so this is what it is compared with on a screen of either shape.
    """
    viewport = results.get("viewport") or {}
    try:
        sides = [float(viewport[key]) for key in ("width", "height") if viewport.get(key) is not None]
        if not sides:
            return None
        return round(min(sides) * float(viewport.get("devicePixelRatio") or 1))
    except (TypeError, ValueError):
        return None


def _hardware_notes(clips: list[Clip], results_by_id: Mapping[str, Mapping[str, Any]], model: str, section: Section):
    for codec in (H264, HEVC):
        played = [clip for clip in clips if clip.codec == codec and clip.id in results_by_id]
        played = [clip for clip in played if not results_by_id[clip.id].get("error")]
        if not played:
            continue
        efficient = [
            clip.height for clip in played if (results_by_id[clip.id].get("decodingInfo") or {}).get("powerEfficient")
        ]
        label = CODEC_LABELS[codec]
        if efficient:
            section.notes.append(f"{label} hardware decoding reported for: {', '.join(f'{h}p' for h in efficient)}.")
        else:
            section.notes.append(f"{label}: Chromium did not report hardware decoding for any height.")
    soft = [
        clip
        for clip in clips
        if clip.codec == H264
        and clip.height <= 1080
        and clip.id in results_by_id
        and not results_by_id[clip.id].get("error")
        and not (results_by_id[clip.id].get("decodingInfo") or {}).get("powerEfficient")
    ]
    if soft:
        if "Raspberry Pi 4" in model:
            section.notes.append(HW_ADVICE_PI4)
        elif "Raspberry Pi 5" in model:
            section.notes.append(HW_ADVICE_PI5)


def _number(value: Any, spec: str) -> str:
    return "-" if value is None else format(value, spec)


def _table_row(
    clip: Clip, result: Mapping[str, Any], phase: Mapping[str, Any], usage: render.PhaseUsage | None
) -> list[str]:
    video = phase.get("video") if isinstance(phase.get("video"), Mapping) else {}
    assert isinstance(video, Mapping)
    mbps = (result.get("bytes") or 0) * 8 / (clip.seconds * 1_000_000) if result.get("bytes") else None
    judged = judge_phase(phase)
    frame = phase.get("frameMs") or {}
    return [
        clip.label,
        str(phase.get("name")),
        _number(mbps, ".1f"),
        _number(video.get("totalFrames"), "d"),
        _number(video.get("droppedFrames"), "d"),
        _number(judged.missed_pct, ".1f"),
        _number(judged.page_pct, ".1f"),
        _number(frame.get("max"), ".1f"),
        _number(video.get("startMs"), ".0f"),
        _percent(usage.system_cpu) if usage else "-",
        _percent(usage.chromium_cpu) if usage else "-",
        render._mib(usage.peak_kb) if usage and usage.peak_kb is not None else "-",
    ]


TABLE_HEADERS = [
    "Clip",
    "Phase",
    "Mbps",
    "Video frames",
    "Dropped",
    "Missed %",
    "Page dropped %",
    "Worst ms",
    "Start ms",
    "System CPU %",
    "Chromium CPU %",
    "Peak MiB",
]


def _table(
    clips: list[Clip],
    results_by_id: Mapping[str, Mapping[str, Any]],
    usage: Mapping[tuple[str, str], render.PhaseUsage],
) -> Table:
    rows = []
    for clip in clips:
        result = results_by_id.get(clip.id)
        if result is None:
            continue
        phases = [p for name in PHASE_ORDER if (p := _phase_of(result, name)) is not None]
        for phase in phases:
            rows.append(_table_row(clip, result, phase, usage.get((clip.id, str(phase.get("name"))))))
        if not phases:
            # The clip's own check gives the reason; a long error here would stretch the whole table.
            rows.append([clip.label, "not played", *["-"] * (len(TABLE_HEADERS) - 2)])
    return Table("Video playback", TABLE_HEADERS, rows)


def _ambient_motion(clips: list[Clip], results_by_id: Mapping[str, Mapping[str, Any]], section: Section) -> None:
    for clip in clips:
        result = results_by_id.get(clip.id)
        phase = _phase_of(result, "drift") if result else None
        if phase is None:
            continue
        judged = judge_phase(phase, clip.seconds)
        text = f"{clip.label} with the slow pan and zoom: {judged.detail}"
        section.add("Ambient motion on video", Status.PASS if judged.ok else Status.FAIL, text)
        return
    section.add("Ambient motion on video", Status.SKIP, "the drift phase did not run")


def _suggestion(verdicts: list[ClipVerdict], results: Mapping[str, Any], section: Section) -> None:
    h264 = [v for v in verdicts if v.clip.codec == H264]
    if not h264:
        section.add("Suggested max_height", Status.SKIP, "no H.264 clip was played")
        return
    kept = [v.clip.height for v in h264 if v.keeps_up]
    suggestion = suggest_max_height(kept, _screen_short_side(results))
    if suggestion is None:
        section.add("Suggested max_height", Status.FAIL, "no H.264 clip kept up: even the smallest one stutters")
        return
    height, capped = suggestion
    section.add("Suggested max_height", Status.INFO, str(height))
    if capped:
        section.notes.append(
            f"Taller H.264 clips (up to {max(kept)}p) also kept up, but this screen's short side is only "
            f"{_screen_short_side(results)} pixels, so they would only be scaled down."
        )
    section.notes.append(
        f"For PR 4.7's default, or the config once PR 4.6 is in:\n  photos:\n    video:\n      max_height: {height}"
    )


def _fades(verdicts: list[ClipVerdict], section: Section) -> None:
    """One check for the fades between a photo and the clips that keep up: the GPU's share, not the decoder's."""
    measured = [v for v in verdicts if v.keeps_up and v.fade_pct is not None]
    if not measured:
        return
    rough = [v for v in measured if v.fade_pct is not None and v.fade_pct > render.CROSSFADE_DROPPED_MAX_PCT]
    worst = max(measured, key=lambda v: v.fade_pct or 0.0)
    if not rough:
        section.add(
            "Fades over video", Status.PASS, f"worst {worst.fade_pct:.1f}% of refreshes dropped ({worst.clip.label})"
        )
        return
    listed = ", ".join(f"{v.clip.label} {v.fade_pct:.1f}%" for v in rough)
    section.add(
        "Fades over video",
        Status.FAIL,
        f"refreshes dropped in the fades: {listed}. The decoder kept up, so this is the drawing of the fade itself; "
        "compare the render probe's Crossfade smoothness, the same fade between photos",
    )


def evaluate(
    results: Mapping[str, Any],
    usage: Mapping[tuple[str, str], render.PhaseUsage],
    memory: render.MemoryTracker | None,
    section: Section,
    clips: list[Clip],
    model: str,
    extra_flags: list[str] | None = None,
) -> None:
    """Adds the checks, facts, tables and notes for a video results report (everything except "Page ran")."""
    render.page_checks(results, section)
    if extra_flags:
        section.fact("Extra flags", shlex.join(extra_flags))
    section.fact("CPU cores", str(os.cpu_count() or "unknown"))
    video = results.get("video") if isinstance(results.get("video"), Mapping) else {}
    assert isinstance(video, Mapping)
    results_by_id = {str(c.get("id")): c for c in video.get("clips") or [] if isinstance(c, dict)}
    if not results_by_id:
        section.add("Video playback", Status.FAIL, "the page reported no clips")
    verdicts = []
    for clip in clips:
        verdict = judge_clip(clip, results_by_id.get(clip.id), usage)
        verdicts.append(verdict)
        section.add(clip.label, verdict.status, verdict.detail)
    _fades(verdicts, section)
    _ambient_motion(clips, results_by_id, section)
    played = [v for v in verdicts if v.status is not Status.SKIP]
    if played:
        _suggestion(played, results, section)
    render.page_errors(results, section)
    section.tables.append(_table(clips, results_by_id, usage))
    _hardware_notes(clips, results_by_id, model, section)
    render.memory_notes(results, memory, section)
    section.notes.append("Compare these numbers on the Pi 4 and the Pi 5 in the same mode.")
