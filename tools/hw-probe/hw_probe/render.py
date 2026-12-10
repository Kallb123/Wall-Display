"""`hw-probe render`: how smoothly does the Pi's Chromium draw the calendar and photo pages?

A small web server on the loopback address serves a benchmark page (hw_probe/render/). Chromium opens it with the
kiosk's own flags, the page measures frame times and checks fonts, colours and the GPU, and posts the results back.
While it runs this module samples the memory of Chromium's processes from /proc.

With --video the page plays test clips instead (see video.py): the server also serves the clip files, with Range
requests, and the page posts a mark at the start and end of each measured phase so the CPU and memory of each phase
can be read from /proc.

With --resolutions it runs the page once per screen resolution, switching the HDMI mode before each (see
resolution.py), and compares the runs in one report.

The pieces are separate so they can be tested without a Pi: flags lookup, the server, the command that starts
Chromium, memory sampling, and the pure step from results to checks and tables.
"""

import argparse
import contextlib
import dataclasses
import json
import mimetypes
import os
import re
import shlex
import shutil
import signal
import subprocess
import tempfile
import threading
import time
import urllib.parse
from collections import defaultdict
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from . import resolution, system, wayland
from .context import Context
from .report import Section, Status, Table
from .runner import CommandMissing, CommandTimeout

# Rough lines for "smooth enough" on a wall display, not specifications.
MONTH_DROPPED_MAX_PCT = 1.0
CROSSFADE_DROPPED_MAX_PCT = 2.0
SOFTWARE_RENDERERS = ("swiftshader", "llvmpipe", "software")

# The slack on top of the page's own durations before giving up on it.
EXTRA_WAIT_SECONDS = 120
SAMPLE_INTERVAL = 2.0
STOP_GRACE_SECONDS = 10
MAX_POST_BYTES = 8 * 1024 * 1024
# How much of the end of Chromium's log goes into a "no results" check.
LOG_TAIL_CHARS = 600

INSTALLED_FLAGS = ("/etc/wallcal-kiosk/chromium-flags.conf", "/etc/wallcal-kiosk/chromium-flags.local.conf")
PHOTO_SUFFIXES = (".jpg", ".jpeg", ".png", ".webp")
CHROMIUM_NAMES = ("chromium", "chromium-browse", "chrome")
KIOSK_LAUNCHER = "wallcal-kiosk"
PROC_ROOT = "/proc"
# How much of a stray Chromium's command line the report quotes when the probe's own wasn't found.
MISSING_COMMAND_CHARS = 300
NO_CHROMIUM = "no Chromium process was running"
# The kiosk's invisible cursor theme (kiosk/setup.sh), which its session selects with XCURSOR_THEME.
BLANK_CURSOR_THEME = "wallcal-blank"
BLANK_CURSOR_DIR = f"/usr/share/icons/{BLANK_CURSOR_THEME}"
STATIC_ROOT = Path(__file__).with_name("render")

CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".svg": "image/svg+xml",
    ".txt": "text/plain; charset=utf-8",
}

# The page's "photo" phase holds only the frames outside crossfades; "crossfade" the frames inside them.
FRAME_LABELS = {"month": "month grid", "photo": "photo (between fades)", "crossfade": "crossfade"}

COMPOSITOR_MODES = ("auto", "existing", "cage", "labwc")

VIDEO_CHUNK_BYTES = 256 * 1024
FEATURE_FLAGS = ("--enable-features=", "--disable-features=")


def add_arguments(parser: argparse.ArgumentParser) -> None:
    from . import video  # video.py imports this module, so it is imported here, not at the top

    parser.add_argument("--seconds", type=float, default=60, help="seconds to measure the photo frame (default 60)")
    parser.add_argument(
        "--month-seconds", type=float, default=20, help="seconds to measure the month grid (default 20)"
    )
    parser.add_argument("--warmup", type=float, default=5, help="seconds of warm-up before measuring (default 5)")
    parser.add_argument("--fade-seconds", type=float, default=1.5, help="crossfade length (default 1.5, as the app)")
    parser.add_argument("--photo-interval", type=float, default=6, help="seconds between photos (default 6)")
    parser.add_argument(
        "--no-drift", action="store_true", help="turn off the slow pan and zoom on photos (on by default, as the app)"
    )
    parser.add_argument(
        "--photos",
        type=Path,
        metavar="DIR",
        help="use the real photos in DIR (jpg, jpeg, png, webp; at least 2) instead of generated ones",
    )
    parser.add_argument("--browser", metavar="PATH", help="Chromium to run (default: chromium or chromium-browser)")
    parser.add_argument("--flags", type=Path, metavar="FILE", help="Chromium flags file (default: the kiosk's)")
    parser.add_argument(
        "--compositor",
        choices=COMPOSITOR_MODES,
        default="auto",
        help="where to show the page: the running compositor, or start cage or labwc (default auto)",
    )
    parser.add_argument("--wayland-display", metavar="PATH", help="Wayland socket of the running compositor")
    parser.add_argument(
        "--no-launch",
        action="store_true",
        help="serve the page and print its URL, then wait for a browser to post results",
    )
    parser.add_argument(
        "--extra-flags",
        type=video.flags_arg,
        default=[],
        metavar="STRING",
        help="more Chromium flags, quoted as one string, added after the kiosk's (to try a hardware-decoding flag); "
        "--enable-features= and --disable-features= are merged with the kiosk's",
    )
    parser.add_argument(
        "--resolutions",
        type=resolution.resolutions_arg,
        metavar="LIST",
        help="run once per screen resolution and compare them, such as 1080p,1440p,2160p (also 720p, 4k, "
        "WIDTHxHEIGHT and @RATE); switches the HDMI mode with wlr-randr and puts it back afterwards",
    )
    parser.add_argument(
        "--mode",
        type=resolution.mode_arg,
        default=resolution.FROM_KIOSK,
        metavar="MODE",
        help="the screen mode when the probe starts its own compositor: kiosk (default: WALLCAL_MODE in "
        f"{resolution.KIOSK_CONF}), auto (the monitor's own) or a resolution such as 1440p or 2560x1440@60",
    )
    parser.add_argument(
        "--rotate",
        type=resolution.rotate_arg,
        default=resolution.FROM_KIOSK,
        metavar="DEGREES",
        help="the screen rotation when the probe starts its own compositor: kiosk (default: WALLCAL_ROTATE in "
        f"{resolution.KIOSK_CONF}), 0, 90, 180 or 270",
    )
    parser.add_argument(
        "--rotate-by",
        type=resolution.rotate_by_arg,
        default=("output",),
        metavar="LIST",
        help="how a rotated screen is turned when the probe starts its own compositor: output (wlr-randr, as the "
        "kiosk does; the default), page (the output left unrotated and the page turned with CSS), or output,page to "
        "run both and compare them",
    )
    parser.add_argument(
        "--video",
        action="store_true",
        help="play test clips (H.264, and HEVC on a Pi 5) instead of drawing the month grid and photo frame; "
        "needs ffmpeg to make them",
    )
    parser.add_argument(
        "--video-heights",
        type=video.heights_arg,
        default=video.DEFAULT_HEIGHTS,
        metavar="LIST",
        help="clip heights, comma-separated, each an even number from 144 to 2160 (default 720,1080,1440,2160)",
    )
    parser.add_argument(
        "--video-codecs",
        type=video.codecs_arg,
        default=("auto",),
        metavar="LIST",
        help="h264, hevc or both, comma-separated (default auto: h264, plus hevc on a Raspberry Pi 5)",
    )
    parser.add_argument(
        "--clip-seconds",
        type=video.clip_seconds_arg,
        default=video.DEFAULT_CLIP_SECONDS,
        metavar="N",
        help=f"clip length in seconds, at least {video.MIN_CLIP_SECONDS} (default {video.DEFAULT_CLIP_SECONDS})",
    )
    parser.add_argument(
        "--video-fps",
        type=video.fps_arg,
        default=video.DEFAULT_FPS,
        metavar="N",
        help=f"clip frame rate, 1 to 60 (default {video.DEFAULT_FPS})",
    )
    parser.add_argument(
        "--clip-dir",
        type=Path,
        metavar="DIR",
        help="where generated clips are kept and reused (default: ~/.cache/hw-probe/clips)",
    )


# ---------------------------------------------------------------------------------------------------------------
# Flags


def parse_flags(text: str) -> list[str]:
    """One flag per line, trimmed; blank lines and lines starting with # are skipped (as `read_flags` in the kiosk)."""
    flags = []
    for line in text.splitlines():
        line = line.strip()
        if line and not line.startswith("#"):
            flags.append(line)
    return flags


def repo_flags_file() -> Path:
    return Path(__file__).resolve().parents[3] / "kiosk" / "chromium-flags.conf"


def find_flags(
    explicit: Path | None,
    read: Callable[[str], str | None] = system.read_text,
    repo_file: Path | None = None,
) -> tuple[list[str], str] | None:
    """The flags and the file(s) they came from: --flags, else the installed kiosk files, else the repo copy."""
    if explicit is not None:
        text = read(os.fspath(explicit))
        return (parse_flags(text), os.fspath(explicit)) if text is not None else None
    main_text = read(INSTALLED_FLAGS[0])
    if main_text is not None:
        flags = parse_flags(main_text)
        source = INSTALLED_FLAGS[0]
        local_text = read(INSTALLED_FLAGS[1])
        if local_text is not None:
            flags += parse_flags(local_text)
            source += f" and {INSTALLED_FLAGS[1]}"
        return flags, source
    repo = os.fspath(repo_file or repo_flags_file())
    text = read(repo)
    return (parse_flags(text), repo) if text is not None else None


def _feature_list(flag: str) -> list[str]:
    return [name for name in flag.partition("=")[2].split(",") if name]


def merge_flags(flags: list[str], extra: list[str]) -> list[str]:
    """The kiosk's flags with `extra` added after them.

    Chromium honours only the last --enable-features= (and the last --disable-features=), so a second one would
    silently replace the kiosk's list. Those are merged into one flag at the end instead.
    """
    merged = [flag for flag in flags if not flag.startswith(FEATURE_FLAGS)]
    plain = [flag for flag in extra if not flag.startswith(FEATURE_FLAGS)]
    for prefix in FEATURE_FLAGS:
        names: list[str] = []
        for flag in [*flags, *extra]:
            if flag.startswith(prefix):
                names += [name for name in _feature_list(flag) if name not in names]
        if names:
            plain.append(prefix + ",".join(names))
    return merged + plain


# ---------------------------------------------------------------------------------------------------------------
# Config, photos and the server


def _number(value: float) -> float | int:
    return int(value) if float(value).is_integer() else value


def list_photos(directory: Path) -> list[Path]:
    return sorted(p for p in directory.iterdir() if p.is_file() and p.suffix.lower() in PHOTO_SUFFIXES)


def build_config(args: argparse.Namespace, photos: list[Path], video: dict[str, Any] | None = None) -> dict[str, Any]:
    """What the page reads from /config.json. `video` (see video.video_config) switches it to video mode."""
    config: dict[str, Any] = {
        "mode": "video" if video is not None else "render",
        "warmupSeconds": _number(args.warmup),
        "monthSeconds": _number(args.month_seconds),
        "photoSeconds": _number(args.seconds),
        "fadeSeconds": _number(args.fade_seconds),
        "photoIntervalSeconds": _number(args.photo_interval),
        "drift": not args.no_drift,
        "photos": [f"/photos/{index}" for index in range(len(photos))],
    }
    if video is not None:
        config["video"] = video
    return config


class RangeNotSatisfiable(Exception):
    """The Range header names bytes the file does not have."""


def parse_byte_range(header: str | None, size: int) -> tuple[int, int] | None:
    """The (first, last) byte of a single `bytes=` range, or None to send the whole file.

    A header that is not a single byte range, or is malformed, is ignored (the whole file, as HTTP allows).
    Raises RangeNotSatisfiable when the range starts after the end of the file.
    """
    if not header:
        return None
    unit, _, spec = header.strip().partition("=")
    if unit.strip().lower() != "bytes" or "," in spec:
        return None
    first_text, dash, last_text = spec.strip().partition("-")
    first_text, last_text = first_text.strip(), last_text.strip()
    if not dash or not (first_text.isascii() and last_text.isascii()):
        return None
    if not first_text:  # "-n": the last n bytes
        if not last_text.isdigit():
            return None
        count = int(last_text)
        if count == 0 or size == 0:
            raise RangeNotSatisfiable
        return max(0, size - count), size - 1
    if not first_text.isdigit() or (last_text and not last_text.isdigit()):
        return None
    first = int(first_text)
    last = int(last_text) if last_text else size - 1
    if last_text and last < first:
        return None
    if first >= size:
        raise RangeNotSatisfiable
    return first, min(last, size - 1)


def content_type(path: Path) -> str:
    return CONTENT_TYPES.get(path.suffix.lower()) or mimetypes.guess_type(path.name)[0] or "application/octet-stream"


class BenchServer:
    """Serves the page on 127.0.0.1 and collects what it posts. `start()` returns the URL."""

    def __init__(
        self,
        config: dict[str, Any],
        photos: list[Path] | None = None,
        root: Path = STATIC_ROOT,
        on_progress: Callable[[str, str], None] | None = None,
        videos: list[Path] | None = None,
        on_mark: Callable[[str, str, str], None] | None = None,
    ) -> None:
        self.config = config
        self.photos = photos or []
        self.videos = videos or []
        self.on_mark = on_mark
        self.root = root.resolve()
        self.on_progress = on_progress
        self.results: dict[str, Any] | None = None
        self._done = threading.Event()
        self._httpd: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None

    @property
    def url(self) -> str:
        assert self._httpd is not None, "server not started"
        return f"http://127.0.0.1:{self._httpd.server_address[1]}/"

    def start(self) -> str:
        server = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:
                return None

            def do_GET(self) -> None:
                server._get(self)

            def do_HEAD(self) -> None:
                server._get(self)

            def do_POST(self) -> None:
                server._post(self)

        httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        httpd.daemon_threads = True
        self._httpd = httpd
        self._thread = threading.Thread(target=httpd.serve_forever, kwargs={"poll_interval": 0.1}, daemon=True)
        self._thread.start()
        return self.url

    def stop(self) -> None:
        if self._httpd is not None:
            self._httpd.shutdown()
            self._httpd.server_close()
            self._httpd = None
        if self._thread is not None:
            self._thread.join(timeout=5)
            self._thread = None

    def wait(self, timeout: float) -> bool:
        """Waits up to `timeout` seconds for results; True once they have arrived."""
        return self._done.wait(timeout)

    @property
    def done(self) -> bool:
        return self._done.is_set()

    # -- request handling

    def _send(
        self, handler: BaseHTTPRequestHandler, status: HTTPStatus, body: bytes = b"", ctype: str | None = None
    ) -> None:
        handler.send_response(status)
        if ctype:
            handler.send_header("Content-Type", ctype)
        handler.send_header("Content-Length", str(len(body)))
        handler.send_header("Cache-Control", "no-store")
        handler.end_headers()
        if handler.command != "HEAD":
            handler.wfile.write(body)

    def _send_file(self, handler: BaseHTTPRequestHandler, path: Path) -> None:
        try:
            body = path.read_bytes()
        except OSError:
            self._send(handler, HTTPStatus.NOT_FOUND)
            return
        self._send(handler, HTTPStatus.OK, body, content_type(path))

    def _send_video(self, handler: BaseHTTPRequestHandler, path: Path) -> None:
        """The clip, in chunks (it can be tens of MB), honouring a single Range."""
        try:
            size = path.stat().st_size
            file = path.open("rb")
        except OSError:
            self._send(handler, HTTPStatus.NOT_FOUND)
            return
        with file:
            try:
                span = parse_byte_range(handler.headers.get("Range"), size)
            except RangeNotSatisfiable:
                handler.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                handler.send_header("Content-Range", f"bytes */{size}")
                handler.send_header("Content-Length", "0")
                handler.end_headers()
                return
            first, last = span if span is not None else (0, size - 1)
            length = max(0, last - first + 1)
            try:
                handler.send_response(HTTPStatus.PARTIAL_CONTENT if span is not None else HTTPStatus.OK)
                handler.send_header("Content-Type", "video/mp4")
                handler.send_header("Accept-Ranges", "bytes")
                handler.send_header("Content-Length", str(length))
                if span is not None:
                    handler.send_header("Content-Range", f"bytes {first}-{last}/{size}")
                handler.send_header("Cache-Control", "no-store")
                handler.end_headers()
                if handler.command == "HEAD":
                    return
                file.seek(first)
                remaining = length
                while remaining > 0:
                    chunk = file.read(min(VIDEO_CHUNK_BYTES, remaining))
                    if not chunk:
                        break
                    handler.wfile.write(chunk)
                    remaining -= len(chunk)
            except (BrokenPipeError, ConnectionResetError):
                handler.close_connection = True  # the page stopped asking (a seek, or the clip was released)

    def _static_file(self, url_path: str) -> Path | None:
        relative = urllib.parse.unquote(url_path).lstrip("/") or "index.html"
        if "\x00" in relative:
            return None
        candidate = (self.root / relative).resolve()
        if not candidate.is_relative_to(self.root) or not candidate.is_file():
            return None
        return candidate

    def _get(self, handler: BaseHTTPRequestHandler) -> None:
        path = urllib.parse.urlsplit(handler.path).path
        if path == "/config.json":
            self._send(handler, HTTPStatus.OK, json.dumps(self.config).encode(), "application/json")
            return
        if path.startswith("/photos/"):
            index = path.removeprefix("/photos/")
            if index.isascii() and index.isdigit() and int(index) < len(self.photos):
                self._send_file(handler, self.photos[int(index)])
            else:
                self._send(handler, HTTPStatus.NOT_FOUND)
            return
        if path.startswith("/videos/"):
            index = path.removeprefix("/videos/")
            if index.isascii() and index.isdigit() and int(index) < len(self.videos):
                self._send_video(handler, self.videos[int(index)])
            else:
                self._send(handler, HTTPStatus.NOT_FOUND)
            return
        file = self._static_file(path)
        if file is None:
            self._send(handler, HTTPStatus.NOT_FOUND)
        else:
            self._send_file(handler, file)

    def _read_json(self, handler: BaseHTTPRequestHandler) -> dict[str, Any] | None:
        try:
            length = int(handler.headers.get("Content-Length", "0"))
            if not 0 < length <= MAX_POST_BYTES:
                return None
            data = json.loads(handler.rfile.read(length))
        except (ValueError, OSError):
            return None
        return data if isinstance(data, dict) else None

    def _post(self, handler: BaseHTTPRequestHandler) -> None:
        path = urllib.parse.urlsplit(handler.path).path
        if path not in ("/progress", "/results", "/mark"):
            self._send(handler, HTTPStatus.NOT_FOUND)
            return
        data = self._read_json(handler)
        if data is None:
            self._send(handler, HTTPStatus.BAD_REQUEST)
            return
        if path == "/progress":
            if self.on_progress is not None:
                self.on_progress(str(data.get("phase", "")), str(data.get("message", "")))
        elif path == "/mark":
            if self.on_mark is not None:
                self.on_mark(str(data.get("clip", "")), str(data.get("phase", "")), str(data.get("event", "")))
        else:
            self.results = data
            self._done.set()
        self._send(handler, HTTPStatus.NO_CONTENT)


# ---------------------------------------------------------------------------------------------------------------
# Starting Chromium


def build_command(browser: str, flags: list[str], profile: str, url: str) -> list[str]:
    """Exactly what the kiosk runs, with a throwaway profile and the benchmark URL."""
    return [browser, *flags, f"--user-data-dir={profile}", url]


@dataclass(frozen=True)
class LaunchPlan:
    kind: str  # "existing", "cage" or "labwc"
    description: str
    env: dict[str, str] = field(default_factory=dict)

    def argv(self, command: list[str]) -> list[str]:
        if self.kind == "cage":
            return ["cage", "--", *command]
        if self.kind == "labwc":
            return ["labwc", "-s", shlex.join(command)]
        return command


def plan_launch(
    mode: str, session: wayland.Session | None, which: Callable[[str], str | None], explicit_display: bool = False
) -> LaunchPlan | None:
    """Where to show the page, or None when there is nowhere. `session` is the running compositor, if one was found."""
    if mode in ("auto", "existing"):
        if session is not None:
            return LaunchPlan("existing", f"the running one at {session.socket}", session.env())
        if mode == "existing" or explicit_display:
            return None
    for compositor in ("cage", "labwc") if mode in ("auto", "cage") else (mode,):
        if mode in ("auto", compositor) and which(compositor):
            return LaunchPlan(compositor, f"started {compositor}")
    return None


def on_console_vt() -> bool:
    """True when stdin is a Linux virtual terminal (/dev/tty1 ...), where a compositor can be started."""
    try:
        return re.fullmatch(r"/dev/tty\d+", os.ttyname(0)) is not None
    except OSError:
        return False


# ---------------------------------------------------------------------------------------------------------------
# Memory


@dataclass(frozen=True)
class ProcessMemory:
    pid: int
    kind: str  # browser, renderer, gpu-process, utility, zygote ...
    kb: int


@dataclass(frozen=True)
class MemorySample:
    processes: tuple[ProcessMemory, ...]

    @property
    def total_kb(self) -> int:
        return sum(p.kb for p in self.processes)

    def by_kind(self) -> dict[str, int]:
        totals: dict[str, int] = defaultdict(int)
        for process in self.processes:
            totals[process.kind] += process.kb
        return dict(totals)


@dataclass
class MemoryTracker:
    """The largest sample seen, the latest, and the lowest MemAvailable."""

    peak: MemorySample | None = None
    last: MemorySample | None = None
    min_available_kb: int | None = None
    missing: str = ""  # what was running when a sample found none of the probe's Chromium, for the report

    def add(self, sample: MemorySample, available_kb: int | None = None) -> None:
        self.last = sample
        if self.peak is None or sample.total_kb > self.peak.total_kb:
            self.peak = sample
        if available_kb is not None and (self.min_available_kb is None or available_kb < self.min_available_kb):
            self.min_available_kb = available_kb


def _read(path: Path) -> str | None:
    try:
        return path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None


def list_processes(proc_root: str = PROC_ROOT) -> dict[int, tuple[int, str]]:
    """pid -> (parent pid, command name), from /proc/<pid>/stat."""
    found: dict[int, tuple[int, str]] = {}
    try:
        names = os.listdir(proc_root)
    except OSError:
        return found
    for name in names:
        if not name.isdigit():
            continue
        text = _read(Path(proc_root, name, "stat"))
        if not text:
            continue
        # "pid (comm) S ppid ...": the name may contain spaces and brackets, so split at the last ")".
        close = text.rfind(")")
        open_ = text.find("(")
        fields = text[close + 2 :].split()
        if close < 0 or open_ < 0 or len(fields) < 2 or not fields[1].isdigit():
            continue
        found[int(name)] = (int(fields[1]), text[open_ + 1 : close])
    return found


def _cmdline(proc_root: str, pid: int) -> list[str]:
    text = _read(Path(proc_root, str(pid), "cmdline")) or ""
    return [part for part in text.split("\x00") if part]


def _process_kb(proc_root: str, pid: int) -> int | None:
    """PSS from smaps_rollup, else the resident set from status."""
    for filename, key in (("smaps_rollup", "Pss"), ("status", "VmRSS")):
        match = re.search(rf"^{key}:\s*(\d+)\s*kB", _read(Path(proc_root, str(pid), filename)) or "", re.MULTILINE)
        if match:
            return int(match.group(1))
    return None


def chromium_processes(
    root_pid: int, browser: str, proc_root: str = PROC_ROOT, profile: str | None = None
) -> list[tuple[int, list[str]]]:
    """(pid, command line) of Chromium's processes among `root_pid` and its descendants.

    With `profile`, also the processes started with `--user-data-dir=<profile>` and their descendants: a
    compositor such as labwc starts its command detached, so Chromium is no descendant of the compositor's pid.
    Chromium rewrites its processes' titles, which can join the arguments into one string, so the flag is looked
    for in the whole command line, not as an argument of its own.
    """
    processes = list_processes(proc_root)
    children: dict[int, list[int]] = defaultdict(list)
    for pid, (ppid, _comm) in processes.items():
        children[ppid].append(pid)
    wanted = os.path.basename(browser)
    found: list[tuple[int, list[str]]] = []
    queue = [root_pid]
    if profile:
        marker = re.compile(rf"(?:^|\s)--user-data-dir={re.escape(profile)}(?:\s|$)")
        queue += [pid for pid in processes if pid != root_pid and marker.search(" ".join(_cmdline(proc_root, pid)))]
    seen = set()
    while queue:
        pid = queue.pop()
        if pid in seen:
            continue
        seen.add(pid)
        queue.extend(children.get(pid, []))
        if pid not in processes:
            continue
        argv = _cmdline(proc_root, pid)
        if processes[pid][1].startswith("chrom") or (argv and os.path.basename(argv[0]) == wanted):
            found.append((pid, argv))
    return found


def sample_memory(root_pid: int, browser: str, proc_root: str = PROC_ROOT, profile: str | None = None) -> MemorySample:
    """Memory of Chromium's processes (see `chromium_processes`)."""
    found: list[ProcessMemory] = []
    for pid, argv in chromium_processes(root_pid, browser, proc_root, profile):
        kb = _process_kb(proc_root, pid)
        if kb is None:
            continue
        kind = next((a.removeprefix("--type=") for a in argv if a.startswith("--type=")), "browser")
        found.append(ProcessMemory(pid, kind, kb))
    return MemorySample(tuple(sorted(found, key=lambda p: p.pid)))


def _process_ticks(proc_root: str, pid: int) -> int | None:
    """utime + stime in clock ticks (fields 14 and 15 of /proc/<pid>/stat)."""
    text = _read(Path(proc_root, str(pid), "stat")) or ""
    fields = text[text.rfind(")") + 2 :].split()
    try:
        return int(fields[11]) + int(fields[12])
    except (IndexError, ValueError):
        return None


def chromium_cpu_ticks(
    root_pid: int, browser: str, proc_root: str = PROC_ROOT, profile: str | None = None
) -> int | None:
    """CPU ticks used so far by Chromium's processes (see `chromium_processes`), or None when none were found."""
    found = chromium_processes(root_pid, browser, proc_root, profile)
    if not found:
        return None
    return sum(_process_ticks(proc_root, pid) or 0 for pid, _argv in found)


def describe_chromium(proc_root: str = PROC_ROOT) -> str:
    """For the report when a sample found none of the probe's Chromium: the Chromium processes there were, if any."""
    seen = sorted(pid for pid, (_ppid, comm) in list_processes(proc_root).items() if comm.startswith("chrom"))
    if not seen:
        return NO_CHROMIUM
    command = " ".join(_cmdline(proc_root, seen[0]))
    if len(command) > MISSING_COMMAND_CHARS:
        command = command[:MISSING_COMMAND_CHARS] + "…"
    return f"{len(seen)} Chromium processes were running, the first (pid {seen[0]}) as: {command}"


def mem_available_kb(proc_root: str = PROC_ROOT) -> int | None:
    match = re.search(r"^MemAvailable:\s*(\d+)\s*kB", _read(Path(proc_root, "meminfo")) or "", re.MULTILINE)
    return int(match.group(1)) if match else None


def kiosk_launchers(proc_root: str | None = None) -> list[int]:
    """The pids of running kiosk launchers (`wallcal-kiosk`, a bash script, so look at the arguments)."""
    root = PROC_ROOT if proc_root is None else proc_root
    return sorted(
        pid
        for pid in list_processes(root)
        if any(os.path.basename(arg) == KIOSK_LAUNCHER for arg in _cmdline(root, pid)[:3])
    )


def other_chromium_running(proc_root: str = PROC_ROOT) -> bool:
    return any(comm in CHROMIUM_NAMES for _ppid, comm in list_processes(proc_root).values())


@dataclass(frozen=True)
class PhaseUsage:
    """What one measured phase cost: wall seconds, system CPU %, Chromium CPU % of one core, peak memory."""

    seconds: float
    system_cpu: float | None
    chromium_cpu: float | None
    peak_kb: int | None


@dataclass
class _OpenPhase:
    started: float
    stat: system.CpuTimes | None
    ticks: int | None
    memory: MemoryTracker = field(default_factory=MemoryTracker)


class PhaseMeter:
    """CPU and memory per phase, from the marks the page posts (`mark`) and the periodic `sample()`.

    A start mark records the time, /proc/stat and Chromium's CPU ticks; the end mark turns the difference into a
    `PhaseUsage` keyed by (clip, phase). Every memory sample also goes to the overall tracker and to each phase
    that is open. Marks arrive on the server's thread, so the state is behind a lock. Without a Chromium pid
    (--no-launch) only the system CPU is measured.
    """

    def __init__(
        self,
        pid: int | None = None,
        browser: str = "",
        proc_root: str = PROC_ROOT,
        monotonic: Callable[[], float] = time.monotonic,
        tracker: MemoryTracker | None = None,
        ticks_per_second: float | None = None,
        profile: str | None = None,
    ) -> None:
        self.pid = pid
        self.browser = browser
        self.profile = profile  # Chromium's --user-data-dir, to find it wherever the compositor started it
        self.proc_root = proc_root
        self.tracker = tracker if tracker is not None else MemoryTracker()
        self.usage: dict[tuple[str, str], PhaseUsage] = {}
        self._monotonic = monotonic
        self._ticks_per_second = ticks_per_second or _clock_ticks()
        self._open: dict[tuple[str, str], _OpenPhase] = {}
        self._lock = threading.Lock()

    def sample(self) -> None:
        with self._lock:
            self._sample()

    def _sample(self) -> None:
        if self.pid is None:
            return
        memory = sample_memory(self.pid, self.browser, self.proc_root, self.profile)
        # Keep the first sighting of a Chromium that wasn't the probe's: that says most about why.
        if not memory.processes and self.tracker.missing in ("", NO_CHROMIUM):
            self.tracker.missing = describe_chromium(self.proc_root)
        available = mem_available_kb(self.proc_root)
        self.tracker.add(memory, available)
        for phase in self._open.values():
            phase.memory.add(memory, available)

    def _stat(self) -> system.CpuTimes | None:
        return system.parse_proc_stat(system.read_text(os.path.join(self.proc_root, "stat")))

    def _ticks(self) -> int | None:
        if self.pid is None:
            return None
        return chromium_cpu_ticks(self.pid, self.browser, self.proc_root, self.profile)

    def mark(self, clip: str, phase: str, event: str) -> None:
        """A start or end mark. An end with no start is ignored; a second start restarts the phase."""
        key = (clip, phase)
        with self._lock:
            if event == "start":
                self._sample()
                opened = _OpenPhase(self._monotonic(), self._stat(), self._ticks())
                opened.memory = MemoryTracker()
                if self.tracker.last is not None:
                    opened.memory.add(self.tracker.last)
                self._open[key] = opened
            elif event == "end":
                opened = self._open.get(key)
                if opened is None:
                    return
                self._sample()
                del self._open[key]
                seconds = self._monotonic() - opened.started
                ticks = self._ticks()
                chromium = None
                if opened.ticks is not None and ticks is not None and seconds > 0:
                    chromium = 100 * max(0, ticks - opened.ticks) / self._ticks_per_second / seconds
                peak = opened.memory.peak
                self.usage[key] = PhaseUsage(
                    seconds,
                    system.cpu_busy(opened.stat, self._stat()),
                    chromium,
                    peak.total_kb if peak and peak.processes else None,
                )


def _clock_ticks() -> float:
    try:
        return float(os.sysconf("SC_CLK_TCK"))
    except (ValueError, OSError, AttributeError):
        return 100.0


# ---------------------------------------------------------------------------------------------------------------
# Results -> checks and tables


def _mib(kb: float) -> str:
    return f"{kb / 1024:.0f}"


def _phase(results: Mapping[str, Any], name: str) -> dict[str, Any] | None:
    for phase in results.get("phases") or []:
        if isinstance(phase, dict) and phase.get("name") == name:
            return phase
    return None


def _dropped_pct(phase: Mapping[str, Any]) -> float:
    """The share of the screen's refreshes that got no new frame: drawn frames plus dropped ones is every refresh."""
    dropped = phase.get("droppedFrames") or 0
    refreshes = (phase.get("frames") or 0) + dropped
    return 100 * dropped / refreshes if refreshes else 0.0


def _font_summary(fonts: list[dict[str, Any]]) -> str:
    weights: dict[str, list[str]] = {}
    for font in fonts:
        weights.setdefault(str(font.get("family")), []).append(str(font.get("weight")))
    return ", ".join(f"{family} {'/'.join(w)}" for family, w in weights.items())


def _rgb(value: Any) -> str:
    return f"rgb({', '.join(str(v) for v in value)})" if value else "unreadable"


def _check_gpu(results: Mapping[str, Any], section: Section) -> None:
    gpu = results.get("gpu") or {}
    renderer = str(gpu.get("renderer") or "unknown renderer")
    if not gpu.get("webgl"):
        section.add("GPU", Status.FAIL, "WebGL is not available")
    elif any(word in renderer.lower() for word in SOFTWARE_RENDERERS):
        section.add("GPU", Status.FAIL, f"drawing in software: the GPU is not being used ({renderer})")
    else:
        section.add("GPU", Status.PASS, f"WebGL on {renderer}")


def _check_screen(results: Mapping[str, Any], section: Section) -> None:
    viewport = results.get("viewport") or {}
    if viewport:
        scale = round(100 * float(viewport.get("stageScale") or 1))
        turned = f", turned {viewport['rotation']}° by the page" if viewport.get("rotation") else ""
        section.add(
            "Screen",
            Status.INFO,
            f"{viewport.get('width')}×{viewport.get('height')} at DPR {viewport.get('devicePixelRatio')}, "  # noqa: RUF001
            f"stage at {scale}%{turned}",
        )
    interval = results.get("refreshIntervalMs")
    if interval:
        section.fact("Refresh", f"{1000 / interval:.2f} Hz ({interval:g} ms)")


def _check_fonts(results: Mapping[str, Any], section: Section) -> None:
    fonts = [f for f in results.get("fonts") or [] if isinstance(f, dict)]
    bad = [f for f in fonts if f.get("status") != "loaded"]
    if not fonts:
        section.add("Fonts", Status.FAIL, "the page reported no fonts")
    elif bad:
        listed = ", ".join(f"{f.get('family')} {f.get('weight')} ({f.get('status')})" for f in bad)
        section.add("Fonts", Status.FAIL, f"not loaded: {listed}")
    else:
        section.add("Fonts", Status.PASS, f"{_font_summary(fonts)} loaded")


def _check_colour(results: Mapping[str, Any], section: Section) -> None:
    colour = results.get("colour") or {}
    for name, supported_key, pixel_key in (
        ("OKLCH colours", "oklchSupported", "oklchPixel"),
        ("color-mix() in OKLCH", "colorMixSupported", "colorMixPixel"),
    ):
        pixel = colour.get(pixel_key) or {}
        if not colour.get(supported_key):
            section.add(name, Status.FAIL, "this Chromium does not support it")
        elif pixel.get("ok"):
            section.add(name, Status.PASS, f"{pixel.get('css')} drew {_rgb(pixel.get('actual'))}")
        else:
            section.add(
                name,
                Status.FAIL,
                f"{pixel.get('css')}: expected {_rgb(pixel.get('expected'))}, got {_rgb(pixel.get('actual'))}",
            )


def _check_smoothness(results: Mapping[str, Any], section: Section) -> None:
    for name, phase_name, limit in (
        ("Month grid smoothness", "month", MONTH_DROPPED_MAX_PCT),
        ("Crossfade smoothness", "crossfade", CROSSFADE_DROPPED_MAX_PCT),
    ):
        phase = _phase(results, phase_name)
        if phase is None:
            section.add(name, Status.FAIL, f"the page did not report the {phase_name} phase")
            continue
        if not phase.get("frames"):
            # A photo phase shorter than one interval has no fades at all, which says nothing either way.
            section.add(name, Status.SKIP, "no frames measured (is --seconds longer than --photo-interval?)")
            continue
        pct = _dropped_pct(phase)
        worst = (phase.get("frameMs") or {}).get("max")
        detail = f"{phase.get('droppedFrames')} frames dropped, {pct:.1f}% of refreshes"
        if worst is not None:
            detail += f", worst {worst:g} ms"
        if phase_name == "crossfade" and phase.get("fades") is not None:
            detail += f", across {phase['fades']} fades"
        section.add(name, Status.PASS if pct <= limit else Status.FAIL, detail)


def _frame_table(results: Mapping[str, Any]) -> Table:
    rows = []
    for name in ("month", "photo", "crossfade"):
        label = FRAME_LABELS[name]
        phase = _phase(results, name)
        if phase is None:
            continue
        frame = phase.get("frameMs") or {}
        seconds = phase.get("seconds") or 0
        frames = phase.get("frames") or 0
        rows.append(
            [
                label,
                str(frames),
                f"{seconds:.1f}",
                f"{frames / seconds:.1f}" if seconds else "-",
                f"{frame.get('median', 0):.1f}",
                f"{frame.get('p95', 0):.1f}",
                f"{frame.get('p99', 0):.1f}",
                f"{frame.get('max', 0):.1f}",
                str(phase.get("droppedFrames", 0)),
                f"{_dropped_pct(phase):.1f}",
            ]
        )
    headers = ["Phase", "Frames", "Seconds", "Mean fps", "Median ms", "p95 ms", "p99 ms", "Worst ms", "Dropped"]
    return Table("Frame times", [*headers, "% of refreshes"], rows)


def _memory_parts(memory: MemoryTracker | None, section: Section) -> None:
    if memory is None or memory.peak is None:
        return
    peak = memory.peak
    if not peak.processes:
        seen = f" ({memory.missing})" if memory.missing else ""
        section.add("Memory", Status.INFO, f"not measured: the probe found none of its Chromium's processes{seen}")
        return
    section.add(
        "Memory", Status.INFO, f"peak {_mib(peak.total_kb)} MiB across {len(peak.processes)} Chromium processes"
    )
    last = memory.last.by_kind() if memory.last else {}
    peak_kinds = peak.by_kind()
    rows = [
        [kind, _mib(kb), _mib(last.get(kind, 0))] for kind, kb in sorted(peak_kinds.items(), key=lambda item: -item[1])
    ]
    rows.append(["Total", _mib(peak.total_kb), _mib(memory.last.total_kb if memory.last else 0)])
    section.tables.append(Table("Chromium memory (PSS)", ["Process", "Peak MiB", "End MiB"], rows))


def page_checks(results: Mapping[str, Any], section: Section) -> None:
    """The browser fact and the GPU, screen, font and colour checks, shared by the render and video reports."""
    if results.get("userAgent"):
        section.fact("Browser", str(results["userAgent"]))
    _check_gpu(results, section)
    _check_screen(results, section)
    _check_fonts(results, section)
    _check_colour(results, section)


def page_errors(results: Mapping[str, Any], section: Section) -> None:
    errors = [str(e) for e in results.get("errors") or []]
    if errors:
        more = f" (and {len(errors) - 3} more)" if len(errors) > 3 else ""
        section.add("Page errors", Status.FAIL, "; ".join(errors[:3]) + more)


def memory_notes(results: Mapping[str, Any], memory: MemoryTracker | None, section: Section) -> None:
    """The memory table and the heap, MemAvailable and photo decode notes, shared by the render and video reports."""
    _memory_parts(memory, section)
    heap = results.get("memory")
    if heap:
        section.notes.append(f"JS heap: {heap.get('jsHeapUsedMB')} MB used of {heap.get('jsHeapTotalMB')} MB.")
    if memory is not None and memory.min_available_kb is not None:
        section.notes.append(f"Lowest MemAvailable: {_mib(memory.min_available_kb)} MiB.")
    photos = results.get("photos") or {}
    decodes = sorted(float(d) for d in photos.get("decodeMs") or [] if isinstance(d, int | float))
    if decodes:
        median = decodes[len(decodes) // 2]
        section.notes.append(
            f"Photo decode ({photos.get('source', 'unknown')}, {len(decodes)} decodes): "
            f"median {median:.1f} ms, worst {decodes[-1]:.1f} ms."
        )


def evaluate(results: Mapping[str, Any], memory: MemoryTracker | None, section: Section) -> None:
    """Adds the checks, facts, tables and notes for a results report (everything except "Page ran")."""
    page_checks(results, section)
    _check_smoothness(results, section)
    page_errors(results, section)
    section.tables.append(_frame_table(results))
    memory_notes(results, memory, section)
    section.notes.append(
        "Compare these numbers on the Pi 4 and the Pi 5 in the same mode; "
        "PR 4.2 checks the photo frame against the crossfade row."
    )


# ---------------------------------------------------------------------------------------------------------------
# The probe


@dataclass
class Outcome:
    results: bool
    seconds: float
    message: str = ""


def stop_process_group(proc: subprocess.Popen[bytes], sleep: Callable[[float], None]) -> None:
    """SIGTERM to the group, a grace period, then SIGKILL."""
    for sig in (signal.SIGTERM, signal.SIGKILL):
        with contextlib.suppress(ProcessLookupError, PermissionError):
            os.killpg(proc.pid, sig)
        try:
            proc.wait(timeout=STOP_GRACE_SECONDS if sig == signal.SIGTERM else 5)
            return
        except subprocess.TimeoutExpired:
            continue


def _tail(path: str, lines: int = 5) -> str:
    text = _read(Path(path)) or ""
    return " | ".join(line.strip() for line in text.splitlines()[-lines:] if line.strip())


def wait_for_results(
    server: BenchServer,
    ctx: Context,
    deadline: float,
    proc: subprocess.Popen[bytes] | None = None,
    sample: Callable[[], None] | None = None,
    abort: Callable[[], str | None] | None = None,
) -> Outcome:
    """Waits for the page's results, sampling memory every 2 s, until the browser exits or `deadline` seconds pass.

    `abort` is asked after each wait; a message from it ends the wait (the mode switch inside a compositor failed).
    """
    started = ctx.monotonic()
    while True:
        if server.wait(SAMPLE_INTERVAL):
            if sample:
                sample()
            return Outcome(True, ctx.monotonic() - started)
        if sample:
            sample()
        if proc is not None and proc.poll() is not None and not server.done:
            return Outcome(False, ctx.monotonic() - started, f"exited:{proc.returncode}")
        if abort is not None and (reason := abort()):
            return Outcome(False, ctx.monotonic() - started, f"aborted:{reason}")
        if ctx.monotonic() - started > deadline:
            return Outcome(False, ctx.monotonic() - started, "deadline")


def _first_line(text: str) -> str:
    return next((line.strip() for line in text.splitlines() if line.strip()), "")


def _browser_version(browser: str, ctx: Context) -> str | None:
    try:
        result = ctx.runner([browser, "--version"], timeout=10)
    except (CommandMissing, CommandTimeout):
        return None
    return _first_line(result.stdout) or None


def _throttled(ctx: Context, section: Section) -> None:
    if not ctx.which("vcgencmd"):
        return
    try:
        result = ctx.runner(["vcgencmd", "get_throttled"], timeout=10)
    except (CommandMissing, CommandTimeout):
        return
    if result.ok and result.stdout.strip():
        section.fact("Throttled", result.stdout.strip())


def _temperature_fact(section: Section, start: float | None, end: float | None) -> None:
    if start is not None and end is not None:
        section.fact("CPU temperature", f"{start:.1f} → {end:.1f} °C")
    elif end is not None or start is not None:
        section.fact("CPU temperature", f"{(end if end is not None else start):.1f} °C")


def _read_proc_text(path: str) -> str | None:
    return system.read_text(path)


@dataclass
class Launch:
    """The Chromium to run, its flags and where (`plan`). Empty with --no-launch."""

    browser: str = ""
    flags: list[str] = field(default_factory=list)
    plan: LaunchPlan | None = None


def _load_photos(args: argparse.Namespace, section: Section) -> list[Path] | None:
    """The --photos to use (none means the page draws its own), or None after a failed check."""
    if args.photos is None:
        return []
    try:
        photos = list_photos(args.photos)
    except OSError as error:
        section.add("Photos", Status.FAIL, f"cannot read {args.photos}: {error.strerror or error}")
        return None
    if len(photos) < 2:
        section.add("Photos", Status.FAIL, f"need at least 2 photos (jpg, jpeg, png, webp) in {args.photos}")
        return None
    section.add("Photos", Status.INFO, f"{len(photos)} from {args.photos}")
    return photos


def _prepare_launch(args: argparse.Namespace, ctx: Context, section: Section, extra_flags: list[str]) -> Launch | None:
    """Finds Chromium, its flags and a compositor, with a check for each; None after a failed one."""
    if args.no_launch:
        return Launch()
    browser = args.browser or ctx.which("chromium") or ctx.which("chromium-browser") or ""
    if not browser:
        section.add("Chromium", Status.FAIL, "not installed (sudo apt install chromium)")
        return None
    version = _browser_version(browser, ctx)
    section.add("Chromium", Status.PASS if version else Status.INFO, version or browser)
    if version:
        section.fact("Chromium", version)
    found = find_flags(args.flags)
    if found is None:
        where = args.flags or f"{INSTALLED_FLAGS[0]} or {repo_flags_file()}"
        section.add("Kiosk flags", Status.FAIL, f"cannot read {where}")
        return None
    flags, source = found
    section.add("Kiosk flags", Status.INFO, f"{len(flags)} flags from {source}")
    if extra_flags:
        flags = merge_flags(flags, extra_flags)
    session = None
    if args.compositor in ("auto", "existing"):
        session = wayland.find_session(args.wayland_display, os.environ, os.getuid())
    plan = plan_launch(args.compositor, session, ctx.which, explicit_display=bool(args.wayland_display))
    if plan is None:
        if args.compositor in ("auto", "existing"):
            section.add(
                "Compositor",
                Status.FAIL,
                "no Wayland session and no compositor to start: run this on the Pi's own console, "
                "or as the kiosk user while the kiosk is running",
            )
        else:
            section.add("Compositor", Status.FAIL, f"{args.compositor} is not installed")
        return None
    if plan.kind != "existing" and os.path.isdir(BLANK_CURSOR_DIR):
        # As the kiosk's session does, so no pointer is drawn over the benchmark.
        plan = dataclasses.replace(plan, env={**plan.env, "XCURSOR_THEME": BLANK_CURSOR_THEME})
    section.add("Compositor", Status.INFO, plan.description)
    if plan.kind != "existing" and (launchers := kiosk_launchers()):
        # Left over from the kiosk's last session (logout doesn't stop it): it keeps restarting Chromium, which
        # opens the real display over the benchmark as soon as the new compositor takes the Wayland socket.
        pids = " ".join(str(pid) for pid in launchers)
        section.add(
            "Kiosk launcher",
            Status.FAIL,
            f"the kiosk's launcher is still running (pid {pids}) and would open the real display over the "
            f"benchmark; stop it with: kill {pids}",
        )
        return None
    if plan.kind != "existing" and not on_console_vt():
        ctx.say("Warning: a compositor normally has to be started from the Pi's own console (a text login).")
    if other_chromium_running():
        section.add(
            "Other Chromium",
            Status.INFO,
            "the kiosk's Chromium is running too, so these numbers include its work; "
            "stop it first for a clean baseline (see the README)",
        )
    return Launch(browser, flags, plan)


@dataclass
class PageRun:
    """One run of the page: its results, if they came, and what Chromium cost meanwhile."""

    outcome: Outcome
    results: dict[str, Any] | None
    tracker: MemoryTracker
    usage: dict[tuple[str, str], PhaseUsage]
    failure: str = ""  # why there are no results, for "Page ran"

    @property
    def memory(self) -> MemoryTracker | None:
        return self.tracker if self.tracker.peak else None


def run_page(
    args: argparse.Namespace,
    ctx: Context,
    launch: Launch,
    config: dict[str, Any],
    photos: list[Path],
    deadline: float,
    videos: list[Path] | None = None,
    wrap: Callable[[list[str]], list[str]] | None = None,
    env: Mapping[str, str] | None = None,
    abort: Callable[[], str | None] | None = None,
) -> PageRun:
    """Serves the page, runs Chromium on it (`wrap` may put a command in front) and waits for the results."""
    tracker = MemoryTracker()
    meter = PhaseMeter(browser=launch.browser, proc_root=PROC_ROOT, tracker=tracker)
    last_progress: list[str] = []

    def on_progress(phase: str, message: str) -> None:
        last_progress[:] = [f"{phase}: {message}"]
        ctx.say(f"{phase}: {message}")

    server = BenchServer(
        config,
        photos,
        on_progress=on_progress,
        videos=videos,
        on_mark=meter.mark,
    )
    proc: subprocess.Popen[bytes] | None = None
    profile = log_path = None
    outcome = Outcome(False, 0.0, "deadline")
    try:
        url = server.start()
        if launch.plan is None:
            ctx.say(f"Serving the benchmark page at {url} (open it in a browser; waiting up to {deadline:g} s)")
        else:
            profile = tempfile.mkdtemp(prefix="hw-probe-chromium-")
            log_fd, log_path = tempfile.mkstemp(prefix="hw-probe-chromium-", suffix=".log")
            command = build_command(launch.browser, launch.flags, profile, url)
            if wrap is not None:
                command = wrap(command)
            ctx.say(f"Running Chromium on {url} (about {deadline - EXTRA_WAIT_SECONDS:g} s)")
            with os.fdopen(log_fd, "wb") as log:
                proc = subprocess.Popen(
                    launch.plan.argv(command),
                    env={**os.environ, **launch.plan.env, **(env or {})},
                    stdin=subprocess.DEVNULL,
                    stdout=log,
                    stderr=subprocess.STDOUT,
                    start_new_session=True,
                )
            meter.profile = profile
            meter.pid = proc.pid

        outcome = wait_for_results(server, ctx, deadline, proc, meter.sample, abort)
    finally:
        if proc is not None:
            stop_process_group(proc, ctx.sleep)
        server.stop()
        if profile:
            shutil.rmtree(profile, ignore_errors=True)

    results = server.results if outcome.results else None
    failure = ""
    if results is None:
        if outcome.message.startswith("exited:"):
            failure = f"Chromium exited with status {outcome.message.removeprefix('exited:')} before the page finished"
            if log_path and (tail := _tail(log_path)):
                failure += f": {tail}"
        elif outcome.message.startswith("aborted:"):
            failure = outcome.message.removeprefix("aborted:")
        else:
            failure = f"no results after {outcome.seconds:.0f} s"
            if launch.plan is not None:
                failure += (
                    f"; the page last said {last_progress[0]!r}" if last_progress else "; the page never reported in"
                )
                if log_path and (tail := _tail(log_path)):
                    failure += f"; Chromium's log ends: {tail[-LOG_TAIL_CHARS:]}"
    if log_path:
        with contextlib.suppress(OSError):
            os.unlink(log_path)
    return PageRun(outcome, results, tracker, meter.usage, failure)


def run(args: argparse.Namespace, ctx: Context) -> Section:
    video_mode = bool(getattr(args, "video", False))
    wanted: tuple[resolution.Resolution, ...] = tuple(getattr(args, "resolutions", None) or ())
    methods: tuple[str, ...] = tuple(getattr(args, "rotate_by", None) or ("output",))
    extra_flags: list[str] = list(getattr(args, "extra_flags", None) or [])
    section = Section("Render probe (video)" if video_mode else "Render probe")
    several = bool(wanted) or len(methods) > 1
    if several:
        parts = [", ".join(want.label for want in wanted)] if wanted else []
        if len(methods) > 1:
            parts.append(" against ".join(f"{method} rotation" for method in methods))
        section.title = f"Render probe at {'; '.join(parts)}" if wanted else f"Render probe: {parts[0]}"
        option = "--resolutions" if wanted else "--rotate-by with more than one"
        check_name = "Resolutions" if wanted else "Rotations"
        if video_mode:
            section.add(check_name, Status.FAIL, f"{option} works with the month grid and photo frame only")
            return section
        if args.no_launch:
            section.add(check_name, Status.FAIL, f"{option} needs the probe to start Chromium: not --no-launch")
            return section
    photos = _load_photos(args, section)
    if photos is None:
        return section
    launch = _prepare_launch(args, ctx, section, extra_flags)
    if launch is None:
        return section
    ok, screen = _choose_screen(args, ctx, launch, section, bool(wanted), methods)
    if not ok:
        return section
    if several:
        if extra_flags:
            section.fact("Extra flags", shlex.join(extra_flags))
        wants: tuple[resolution.Resolution | None, ...] = wanted or (screen.mode if screen is not None else None,)
        variants = [
            Variant(want, method, _variant_label(want if wanted else None, method if len(methods) > 1 else ""))
            for want in wants
            for method in methods
        ]
        run_resolutions(args, ctx, section, launch, photos, variants, screen)
        return section

    setup = None
    if video_mode:
        from . import video

        model = system.pi_model()
        setup = video.prepare(args, ctx, section, model)
        if setup is None:
            return section
        deadline = args.warmup + setup.wait_seconds + EXTRA_WAIT_SECONDS
    else:
        deadline = args.warmup + args.month_seconds + args.seconds + EXTRA_WAIT_SECONDS
        if extra_flags:
            section.fact("Extra flags", shlex.join(extra_flags))
    config = build_config(args, photos, setup.config if setup else None)
    temperature_start = system.cpu_temperature()
    videos = setup.paths if setup else None
    output_rotate, angle = _rotation(screen, methods[0])
    if angle:
        config["rotate"] = angle
    if screen is not None and (screen.needed or output_rotate is not None):
        ctx.say(f"Setting the screen to {_screen_text(screen, methods[0])} ({screen.source})")
        page, status = _page_with_helper(
            args, ctx, launch, config, photos, deadline, screen.mode, output_rotate, videos
        )
        _report_screen(screen, status, page, section, _page_turn_text(angle))
    else:
        page = run_page(args, ctx, launch, config, photos, deadline, videos=videos)

    _temperature_fact(section, temperature_start, system.cpu_temperature())
    if not args.no_launch:
        _throttled(ctx, section)

    if page.results is None:
        section.add("Page ran", Status.FAIL, page.failure)
    else:
        section.add("Page ran", Status.PASS, f"ran for {page.outcome.seconds:.0f} s")
        if setup is not None:
            video.evaluate(page.results, page.usage, page.memory, section, setup.clips, model, extra_flags)
        else:
            evaluate(page.results, page.memory, section)
    return section


# ---------------------------------------------------------------------------------------------------------------
# The screen's mode and rotation (--mode, --rotate)

SCREEN_CHECK = "Mode and rotation"


def _choose_screen(
    args: argparse.Namespace,
    ctx: Context,
    launch: Launch,
    section: Section,
    several: bool,
    methods: tuple[str, ...] = ("output",),
) -> tuple[bool, resolution.Screen | None]:
    """The mode and rotation to give a compositor the probe starts (None: there is none to give), or False.

    A running compositor (the kiosk's own) keeps the mode and rotation it has, so --mode, --rotate and
    --rotate-by page are refused there, and with --no-launch. With --resolutions (`several`) the list gives the
    modes, so only the rotation is used.
    """
    mode = getattr(args, "mode", resolution.FROM_KIOSK)
    rotate = getattr(args, "rotate", resolution.FROM_KIOSK)
    plan = launch.plan
    if plan is None or plan.kind == "existing":
        given = [name for name, value in (("--mode", mode), ("--rotate", rotate)) if value != resolution.FROM_KIOSK]
        if "page" in methods:
            given.append("--rotate-by page")
        if given:
            where = "with --no-launch" if plan is None else "in the running compositor, which keeps its own"
            section.add(
                SCREEN_CHECK,
                Status.FAIL,
                f"{' and '.join(given)} set the screen of a compositor the probe starts, so not {where} "
                "(stop the kiosk to have the probe start one; see the README)",
            )
            return False, None
        return True, None
    if several and mode != resolution.FROM_KIOSK:
        section.add(SCREEN_CHECK, Status.FAIL, "--mode and --resolutions both choose the mode: give one of them")
        return False, None
    screen, problems = resolution.kiosk_screen(mode, rotate)
    for problem in problems:
        section.add("Kiosk config", Status.INFO, problem)
    if several:
        screen = resolution.Screen(None, screen.rotate, screen.source)
    if "page" in methods and screen.rotate == 0:
        section.add(
            SCREEN_CHECK,
            Status.FAIL,
            f"--rotate-by page turns the page by the screen's rotation, which is 0 here ({screen.source}): "
            "give --rotate 90 or 270",
        )
        return False, None
    if (screen.needed or "page" in methods) and not ctx.which("wlr-randr"):
        section.add(
            SCREEN_CHECK,
            Status.FAIL,
            f"wlr-randr is not installed (sudo apt install wlr-randr), so the screen can't be set to "
            f"{screen.describe()} ({screen.source})",
        )
        return False, None
    if not screen.needed and not several:
        section.add(SCREEN_CHECK, Status.INFO, f"{screen.describe()} ({screen.source})")
    return True, screen


def _rotation(screen: resolution.Screen | None, method: str) -> tuple[int | None, int]:
    """For one way of rotating: the output's rotation to set (None: leave it) and the page's CSS angle (0: none)."""
    if screen is None:
        return None, 0
    if method == "page":
        # The output is made sure to be unrotated, and the page turns itself instead.
        return 0, resolution.page_angle(screen.rotate)
    return screen.rotate or None, 0


def _screen_text(screen: resolution.Screen, method: str) -> str:
    if method == "page" and screen.rotate:
        mode = screen.mode.label if screen.mode is not None else "the monitor's own mode"
        return f"{mode}, unrotated, with the page turned {resolution.page_angle(screen.rotate)}°"
    return screen.describe()


def _page_turn_text(angle: int) -> str:
    return f", and the page turned {angle}° with CSS (--rotate-by page)" if angle else ""


def _report_screen(
    screen: resolution.Screen,
    status: Mapping[str, Any] | None,
    page: PageRun,
    section: Section,
    suffix: str = "",
) -> None:
    """The check for the mode and rotation the helper set before Chromium started. `suffix` says how the page turned."""
    if status is None:
        section.add(SCREEN_CHECK, Status.FAIL, f"the screen was never set to {screen.describe()}: {page.failure}")
        return
    if not status.get("ok"):
        section.add(SCREEN_CHECK, Status.FAIL, f"{status.get('error')} ({screen.source})")
        return
    detail = str(status.get("detail") or screen.describe())
    landed = bool(status.get("landed", True))
    pixels = _screen_pixels(page.results) if page.results is not None else None
    wrong_size = pixels is not None and screen.mode is not None and not resolution.screen_matches(screen.mode, *pixels)
    if landed and wrong_size and pixels is not None:
        landed = False
        detail += f", but the page saw {pixels[0]}x{pixels[1]} device pixels"
    section.add(SCREEN_CHECK, Status.PASS if landed else Status.FAIL, f"{detail}{suffix} ({screen.source})")


# ---------------------------------------------------------------------------------------------------------------
# Several resolutions (--resolutions)


@dataclass(frozen=True)
class Variant:
    """One run of several: a resolution (None: the screen's mode as set for a single run) and how it is rotated."""

    want: resolution.Resolution | None
    rotate_by: str  # "output" or "page"
    label: str  # how the report names it, such as "1440p", "page rotation" or "1440p, page rotation"


def _variant_label(want: resolution.Resolution | None, method: str) -> str:
    """`want` and `method` are given only when they vary between the runs."""
    parts = [want.label] if want is not None else []
    if method:
        parts.append(f"{method} rotation")
    return ", ".join(parts)


@dataclass
class ResolutionRun:
    """One run of several: whether its mode was set (`status`, `detail`) and, if it was, the page's run."""

    want: resolution.Resolution | None
    status: Status
    detail: str
    mode: str = ""  # the mode set, such as "1920x1080 @ 60.000 Hz"
    page: PageRun | None = None
    landed: bool = True  # False when wlr-randr did not show the output in the mode asked for
    result: str = ""  # pass, fail or skipped, for the comparison table
    label: str = ""  # the variant's, when set; else the resolution's

    @property
    def name(self) -> str:
        return self.label or (self.want.label if self.want is not None else "the screen's mode")


def _run_with_running_compositor(
    args: argparse.Namespace,
    ctx: Context,
    launch: Launch,
    config: dict[str, Any],
    photos: list[Path],
    deadline: float,
    want: resolution.Resolution,
    like: wayland.Mode | None,
) -> ResolutionRun:
    assert launch.plan is not None
    try:
        applied = resolution.apply(want, ctx.runner, launch.plan.env, ctx.sleep, like)
    except resolution.NotOffered as error:
        return ResolutionRun(want, Status.SKIP, str(error))
    except resolution.ModeError as error:
        return ResolutionRun(want, Status.FAIL, str(error))
    ctx.say(applied.describe())
    page = run_page(args, ctx, launch, config, photos, deadline)
    status = Status.PASS if applied.landed else Status.FAIL
    return ResolutionRun(want, status, applied.describe(), str(applied.mode), page, landed=applied.landed)


def _page_with_helper(
    args: argparse.Namespace,
    ctx: Context,
    launch: Launch,
    config: dict[str, Any],
    photos: list[Path],
    deadline: float,
    want: resolution.Resolution | None,
    rotate: int | None,
    videos: list[Path] | None = None,
) -> tuple[PageRun, dict[str, Any] | None]:
    """The compositor runs the mode switch (resolution.py's helper) and then Chromium; the helper reports back.

    Returns the page's run and the helper's status (None if it never wrote one).
    """
    fd, status_path = tempfile.mkstemp(prefix="hw-probe-mode-", suffix=".json")
    os.close(fd)

    def abort() -> str | None:
        status = resolution.read_status(status_path)
        return str(status.get("error")) if status is not None and not status.get("ok") else None

    try:
        page = run_page(
            args,
            ctx,
            launch,
            config,
            photos,
            deadline,
            videos=videos,
            wrap=lambda command: resolution.helper_command(want, status_path, command, rotate),
            env=resolution.helper_env(),
            abort=abort,
        )
        return page, resolution.read_status(status_path)
    finally:
        for path in (status_path, f"{status_path}.tmp"):
            with contextlib.suppress(OSError):
                os.unlink(path)


def _run_in_new_compositor(
    args: argparse.Namespace,
    ctx: Context,
    launch: Launch,
    config: dict[str, Any],
    photos: list[Path],
    deadline: float,
    want: resolution.Resolution | None,
    rotate: int | None = None,
) -> ResolutionRun:
    page, status = _page_with_helper(args, ctx, launch, config, photos, deadline, want, rotate)
    if status is None:
        return ResolutionRun(want, Status.FAIL, f"the mode was never switched: {page.failure}")
    if not status.get("ok"):
        return ResolutionRun(want, Status.SKIP if status.get("not_offered") else Status.FAIL, str(status.get("error")))
    mode = str(status.get("mode"))
    landed = bool(status.get("landed", True))
    detail = str(status.get("detail") or f"{status.get('output')} at {mode}")
    return ResolutionRun(want, Status.PASS if landed else Status.FAIL, detail, mode, page, landed=landed)


def _screen_pixels(results: Mapping[str, Any]) -> tuple[int, int] | None:
    """The page's window in device pixels."""
    viewport = results.get("viewport") or {}
    try:
        scale = float(viewport.get("devicePixelRatio") or 1)
        return round(float(viewport["width"]) * scale), round(float(viewport["height"]) * scale)
    except (KeyError, TypeError, ValueError):
        return None


def _fold(part: Section, section: Section, prefix: str) -> None:
    """Adds one resolution's checks, tables and notes to the report, each named after it."""
    for item in part.checks:
        section.add(f"{prefix}: {item.name}", item.status, item.detail)
    for table in part.tables:
        section.tables.append(Table(f"{prefix}: {table.title}", table.headers, table.rows))
    section.notes += [f"{prefix}: {note}" for note in part.notes]


def _report_resolution(run: ResolutionRun, section: Section, first: bool) -> None:
    """The checks for one resolution. `first` adds the page-wide ones (GPU, fonts, colours) too."""
    part = Section(run.name)
    page = run.page
    if page is None:
        part.add("Mode", run.status, run.detail)
    else:
        mode_status, mode_detail = run.status, run.detail
        pixels = _screen_pixels(page.results) if page.results is not None else None
        if pixels is not None and run.want is not None and not resolution.screen_matches(run.want, *pixels):
            mode_status = Status.FAIL
            mode_detail += f", but the page saw {pixels[0]}x{pixels[1]} device pixels"
        part.add("Mode", mode_status, mode_detail)
        if page.results is None:
            part.add("Page ran", Status.FAIL, page.failure)
        else:
            part.add("Page ran", Status.PASS, f"ran for {page.outcome.seconds:.0f} s")
            if first:
                if page.results.get("userAgent"):
                    section.fact("Browser", str(page.results["userAgent"]))
                _check_gpu(page.results, section)
                _check_fonts(page.results, section)
                _check_colour(page.results, section)
            _check_smoothness(page.results, part)
            page_errors(page.results, part)
            part.tables.append(_frame_table(page.results))
            memory_notes(page.results, page.memory, part)
    run.result = "fail" if part.failed else "skipped" if run.status is Status.SKIP else "pass"
    _fold(part, section, run.name)


def _comparison_table(runs: list[ResolutionRun]) -> Table:
    # Only resolutions vary (--resolutions alone): the table and its first column are named after them.
    plain = all(run.want is not None and run.name == run.want.label for run in runs)
    rows = []
    for run in runs:
        results = run.page.results if run.page is not None else None
        cells = ["-"] * 8
        if results is not None:
            pixels = _screen_pixels(results)
            cells[0] = f"{pixels[0]}x{pixels[1]}" if pixels else "-"
            month, photo, fade = (_phase(results, name) for name in ("month", "photo", "crossfade"))
            if month and month.get("frames"):
                cells[1] = f"{_dropped_pct(month):.1f}"
            if photo and photo.get("frames") and photo.get("seconds"):
                cells[2] = f"{photo['frames'] / photo['seconds']:.1f}"
            if fade and fade.get("frames"):
                frame = fade.get("frameMs") or {}
                cells[3] = f"{_dropped_pct(fade):.1f}"
                cells[4] = f"{frame.get('p95', 0):.1f}"
                cells[5] = f"{frame.get('max', 0):.1f}"
            memory = run.page.memory if run.page is not None else None
            if memory is not None and memory.peak is not None and memory.peak.processes:
                cells[6] = _mib(memory.peak.total_kb)
            if memory is not None and memory.min_available_kb is not None:
                cells[7] = _mib(memory.min_available_kb)
        rows.append([run.name, run.mode or "-", *cells, run.result])
    headers = [
        "Resolution" if plain else "Run",
        "Mode",
        "Screen px",
        "Month dropped %",
        "Photo fps",
        "Crossfade dropped %",
        "Crossfade p95 ms",
        "Crossfade worst ms",
        "Peak MiB",
        "Lowest free MiB",
        "Result",
    ]
    return Table("Resolutions compared" if plain else "Runs compared", headers, rows)


def _restore(ctx: Context, original: resolution.OutputModes, env: Mapping[str, str], section: Section) -> None:
    if original.current is None:
        section.add("Mode restored", Status.SKIP, f"wlr-randr showed no current mode for {original.name}")
        return
    try:
        resolution.restore(ctx.runner, original, env)
    except resolution.ModeError as error:
        section.add(
            "Mode restored",
            Status.FAIL,
            f"could not put {original.name} back to {original.current} ({error}); "
            f"run: wlr-randr --output {original.name} --mode {original.current.arg}",
        )
        return
    ctx.say(f"Put {original.name} back to {original.current}")
    section.add("Mode restored", Status.PASS, f"{original.name} back to {original.current}")


def run_resolutions(
    args: argparse.Namespace,
    ctx: Context,
    section: Section,
    launch: Launch,
    photos: list[Path],
    wanted: "tuple[resolution.Resolution, ...] | list[Variant]",
    screen: resolution.Screen | None = None,
) -> None:
    """Runs the page once per resolution (or variant), switching the screen's mode before each, and compares them.

    `screen` gives the rotation, when the probe starts the compositor; a running one keeps its own. A variant
    rotated by the page leaves the output unrotated and has the page turn its stage with CSS instead.
    """
    variants = [w if isinstance(w, Variant) else Variant(w, "output", w.label) for w in wanted]
    name = "Resolutions" if all(v.want is not None and v.label == v.want.label for v in variants) else "Rotations"
    assert launch.plan is not None
    plan = launch.plan
    deadline = args.warmup + args.month_seconds + args.seconds + EXTRA_WAIT_SECONDS
    config = build_config(args, photos)
    original: resolution.OutputModes | None = None
    if plan.kind == "existing":
        try:
            original = resolution.find_output(ctx.runner, plan.env)
        except resolution.ModeError as error:
            section.add(name, Status.FAIL, f"cannot read the screen's modes: {error}")
            return
        now = f", now at {original.current}" if original.current else ""
        section.add(name, Status.INFO, f"switching {original.name} with wlr-randr{now}")
    elif ctx.which("wlr-randr"):
        rotated = ""
        if screen is not None:
            ways = sorted({v.rotate_by for v in variants}, key=resolution.ROTATE_BY.index)
            how = {
                "output": resolution.rotation_text(screen.rotate),
                "page": f"unrotated with the page turned {resolution.page_angle(screen.rotate)}°",
            }
            rotated = f", {' or '.join(how[way] for way in ways)} ({screen.source})"
        section.add(name, Status.INFO, f"switched with wlr-randr inside {plan.kind}, before each run{rotated}")
    else:
        section.add(name, Status.FAIL, "wlr-randr is not installed (sudo apt install wlr-randr)")
        return

    runs: list[ResolutionRun] = []
    temperature_start = system.cpu_temperature()
    try:
        for index, variant in enumerate(variants, 1):
            ctx.say(f"Run {index} of {len(variants)}: {variant.label}")
            if original is not None:
                assert variant.want is not None  # page rotation and a running compositor are refused together
                like = original.current
                run = _run_with_running_compositor(args, ctx, launch, config, photos, deadline, variant.want, like)
            else:
                rotate, angle = _rotation(screen, variant.rotate_by)
                own = {**config, "rotate": angle} if angle else config
                run = _run_in_new_compositor(args, ctx, launch, own, photos, deadline, variant.want, rotate)
                if angle and run.page is not None:
                    run.detail += _page_turn_text(angle)
            run.label = variant.label
            if run.status is not Status.PASS:
                ctx.say(f"{variant.label}: {run.detail}")
            first = not any(earlier.page is not None and earlier.page.results is not None for earlier in runs)
            runs.append(run)
            _report_resolution(run, section, first)
    finally:
        if original is not None:
            _restore(ctx, original, plan.env, section)

    _temperature_fact(section, temperature_start, system.cpu_temperature())
    _throttled(ctx, section)
    section.tables.insert(0, _comparison_table(runs))
    section.notes.append(
        "Each run was in a fresh Chromium, one after another, so the Pi was warmer for the later ones. "
        "If two rows are close, run again with the list in another order."
    )
    if any(v.rotate_by == "page" for v in variants):
        section.notes.append(
            "Output rotation turns the screen with wlr-randr --transform, as the kiosk does, so the compositor turns "
            "every frame. Page rotation leaves the output unrotated, and the page turns its portrait stage with a "
            "CSS transform, so Chromium turns it as it draws."
        )
    section.notes.append(
        f"The page draws its {_stage_text(runs)} stage scaled to fit each screen, as the display page does, with the "
        "same photos in every run."
    )


def _stage_text(runs: list[ResolutionRun]) -> str:
    stages = {
        str((run.page.results.get("viewport") or {}).get("stage") or "")
        for run in runs
        if run.page is not None and run.page.results is not None
    } - {""}
    return " and ".join(sorted(stages)) if stages else "2560x1440"
