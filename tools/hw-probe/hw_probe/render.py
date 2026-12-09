"""`hw-probe render`: how smoothly does the Pi's Chromium draw the calendar and photo pages?

A small web server on the loopback address serves a benchmark page (hw_probe/render/). Chromium opens it with the
kiosk's own flags, the page measures frame times and checks fonts, colours and the GPU, and posts the results back.
While it runs this module samples the memory of Chromium's processes from /proc.

With --video the page plays test clips instead (see video.py): the server also serves the clip files, with Range
requests, and the page posts a mark at the start and end of each measured phase so the CPU and memory of each phase
can be read from /proc.

The pieces are separate so they can be tested without a Pi: flags lookup, the server, the command that starts
Chromium, memory sampling, and the pure step from results to checks and tables.
"""

import argparse
import contextlib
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

from . import system, wayland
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

INSTALLED_FLAGS = ("/etc/wallcal-kiosk/chromium-flags.conf", "/etc/wallcal-kiosk/chromium-flags.local.conf")
KIOSK_CONF = "/etc/wallcal-kiosk/kiosk.conf"
PHOTO_SUFFIXES = (".jpg", ".jpeg", ".png", ".webp")
CHROMIUM_NAMES = ("chromium", "chromium-browse", "chrome")
PROC_ROOT = "/proc"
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
# The kiosk's own patterns (kiosk/setup.sh): WIDTHxHEIGHT or WIDTHxHEIGHT@RATE, or auto; and the rotations.
OUTPUT_MODE_RE = re.compile(r"[0-9]+x[0-9]+(@[0-9]+(\.[0-9]+)?)?")
ROTATIONS = ("0", "90", "180", "270")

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
        "--mode",
        type=output_mode_arg,
        metavar="WxH[@R]|auto",
        help="HDMI mode for a compositor the probe starts (default: the kiosk's, from kiosk.conf, else auto)",
    )
    parser.add_argument(
        "--rotate",
        choices=ROTATIONS,
        help="rotation for a compositor the probe starts (default: the kiosk's, from kiosk.conf, else 0)",
    )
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
class OutputSetting:
    """The HDMI mode and rotation to give the screen before Chromium starts, as the kiosk's launcher does."""

    mode: str = "auto"
    rotate: str = "0"
    source: str = "default"  # where they came from: "the options", the kiosk.conf path, both, or "default"

    @property
    def changes(self) -> bool:
        return self.mode != "auto" or self.rotate != "0"

    def describe(self) -> str:
        parts = [] if self.mode == "auto" else [self.mode]
        if self.rotate != "0":
            parts.append(f"rotated {self.rotate}")
        return " ".join(parts) or "the monitor's own mode"

    def wlr_randr_args(self) -> list[str]:
        args = [] if self.mode == "auto" else ["--mode", self.mode]
        # 0 is wlr-randr's "normal", which the output already has.
        return args + (["--transform", self.rotate] if self.rotate != "0" else [])


def output_mode_arg(value: str) -> str:
    if value != "auto" and not OUTPUT_MODE_RE.fullmatch(value):
        raise argparse.ArgumentTypeError("must be auto, WIDTHxHEIGHT or WIDTHxHEIGHT@RATE")
    return value


def read_kiosk_conf(path: str = KIOSK_CONF) -> dict[str, str]:
    """The KEY=value lines of the kiosk's config (setup.sh writes them with printf %q), or {} if it can't be read."""
    values: dict[str, str] = {}
    for line in (_read(Path(path)) or "").splitlines():
        match = re.fullmatch(r"\s*([A-Z_][A-Z0-9_]*)=(.*)", line)
        if not match:
            continue
        try:
            words = shlex.split(match.group(2))
        except ValueError:
            continue
        values[match.group(1)] = words[0] if words else ""
    return values


def output_setting(mode: str | None, rotate: str | None, conf_path: str = KIOSK_CONF) -> OutputSetting:
    """--mode and --rotate where given, else the kiosk's saved ones, else the monitor's own mode, unrotated."""
    conf = read_kiosk_conf(conf_path)
    saved_mode = conf.get("WALLCAL_MODE", "")
    saved_rotate = conf.get("WALLCAL_ROTATE", "")
    if saved_mode != "auto" and not OUTPUT_MODE_RE.fullmatch(saved_mode):
        saved_mode = ""
    if saved_rotate not in ROTATIONS:
        saved_rotate = ""
    sources = []
    if mode is not None or rotate is not None:
        sources.append("the options")
    if (mode is None and saved_mode) or (rotate is None and saved_rotate):
        sources.append(conf_path)
    source = " and ".join(sources) or "default"
    return OutputSetting(mode or saved_mode or "auto", rotate or saved_rotate or "0", source)


# Run inside the new compositor before Chromium: set the first output's mode and rotation, as the kiosk's launcher
# does (its output names are the unindented lines of wlr-randr's listing), then become the command in "$@".
_SET_OUTPUT = (
    'out=$(wlr-randr 2>/dev/null | sed -n "/^[^[:space:]]/{s/ .*//p;q}"); '
    'if [ -z "$out" ]; then echo "hw-probe: wlr-randr listed no outputs" >&2; '
    'elif ! wlr-randr --output "$out" {args}; then echo "hw-probe: could not set $out to {what}" >&2; fi; '
    'exec "$@"'
)


@dataclass(frozen=True)
class LaunchPlan:
    kind: str  # "existing", "cage" or "labwc"
    description: str
    env: dict[str, str] = field(default_factory=dict)

    def argv(self, command: list[str], output: OutputSetting | None = None) -> list[str]:
        """The command line to start. `output` is applied only inside a compositor the probe starts itself."""
        if self.kind != "existing" and output is not None and output.changes:
            script = _SET_OUTPUT.replace("{args}", shlex.join(output.wlr_randr_args())).replace(
                "{what}", output.describe()
            )
            command = ["sh", "-c", script, "sh", *command]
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
    root_pid: int, browser: str, proc_root: str = PROC_ROOT, marker: str | None = None
) -> list[tuple[int, list[str]]]:
    """(pid, command line) of Chromium's processes among `root_pid` and its descendants.

    `marker` is an argument only our Chromium has (its throwaway `--user-data-dir=`). A process with it, and its
    descendants, count too, wherever it sits: labwc starts its `-s` command with a double fork, so the Chromium it runs
    is not a descendant of labwc.
    """
    processes = list_processes(proc_root)
    children: dict[int, list[int]] = defaultdict(list)
    for pid, (ppid, _comm) in processes.items():
        children[ppid].append(pid)
    wanted = os.path.basename(browser)
    found: list[tuple[int, list[str]]] = []
    queue = [root_pid]
    if marker:
        queue.extend(pid for pid in processes if marker in _cmdline(proc_root, pid))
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


def sample_memory(root_pid: int, browser: str, proc_root: str = PROC_ROOT, marker: str | None = None) -> MemorySample:
    """Memory of Chromium's processes (see `chromium_processes`)."""
    found: list[ProcessMemory] = []
    for pid, argv in chromium_processes(root_pid, browser, proc_root, marker):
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
    root_pid: int, browser: str, proc_root: str = PROC_ROOT, marker: str | None = None
) -> int | None:
    """CPU ticks used so far by Chromium's processes (see `chromium_processes`), or None when none was found."""
    found = chromium_processes(root_pid, browser, proc_root, marker)
    if not found:
        return None
    return sum(_process_ticks(proc_root, pid) or 0 for pid, _argv in found)


def mem_available_kb(proc_root: str = PROC_ROOT) -> int | None:
    match = re.search(r"^MemAvailable:\s*(\d+)\s*kB", _read(Path(proc_root, "meminfo")) or "", re.MULTILINE)
    return int(match.group(1)) if match else None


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
    (--no-launch) only the system CPU is measured. `marker` finds Chromium outside that pid's tree
    (see `chromium_processes`).
    """

    def __init__(
        self,
        pid: int | None = None,
        browser: str = "",
        proc_root: str = PROC_ROOT,
        monotonic: Callable[[], float] = time.monotonic,
        tracker: MemoryTracker | None = None,
        ticks_per_second: float | None = None,
        marker: str | None = None,
    ) -> None:
        self.pid = pid
        self.browser = browser
        self.marker = marker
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
        memory = sample_memory(self.pid, self.browser, self.proc_root, self.marker)
        available = mem_available_kb(self.proc_root)
        self.tracker.add(memory, available)
        for phase in self._open.values():
            phase.memory.add(memory, available)

    def _stat(self) -> system.CpuTimes | None:
        return system.parse_proc_stat(system.read_text(os.path.join(self.proc_root, "stat")))

    def _ticks(self) -> int | None:
        if self.pid is None:
            return None
        return chromium_cpu_ticks(self.pid, self.browser, self.proc_root, self.marker)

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
                    peak.total_kb if peak else None,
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
        section.add(
            "Screen",
            Status.INFO,
            f"{viewport.get('width')}×{viewport.get('height')} at DPR {viewport.get('devicePixelRatio')}, "  # noqa: RUF001
            f"{'portrait ' if viewport.get('stage') == '1440x2560' else ''}stage at {scale}%",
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
        section.add("Memory", Status.INFO, "Chromium's processes were not found, so their memory was not measured")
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


def stop_strays(marker: str, proc_root: str = PROC_ROOT) -> None:
    """SIGTERM any process left with our marker: a Chromium that a compositor double-forked is not in our group."""
    for pid in list_processes(proc_root):
        if marker in _cmdline(proc_root, pid):
            with contextlib.suppress(ProcessLookupError, PermissionError):
                os.kill(pid, signal.SIGTERM)


def _tail(path: str, lines: int = 5) -> str:
    text = _read(Path(path)) or ""
    return " | ".join(line.strip() for line in text.splitlines()[-lines:] if line.strip())


def wait_for_results(
    server: BenchServer,
    ctx: Context,
    deadline: float,
    proc: subprocess.Popen[bytes] | None = None,
    sample: Callable[[], None] | None = None,
) -> Outcome:
    """Waits for the page's results, sampling memory every 2 s, until the browser exits or `deadline` seconds pass."""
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


def run(args: argparse.Namespace, ctx: Context) -> Section:
    video_mode = bool(getattr(args, "video", False))
    extra_flags: list[str] = list(getattr(args, "extra_flags", None) or [])
    section = Section("Render probe (video)" if video_mode else "Render probe")
    photos: list[Path] = []
    if args.photos is not None:
        try:
            photos = list_photos(args.photos)
        except OSError as error:
            section.add("Photos", Status.FAIL, f"cannot read {args.photos}: {error.strerror or error}")
            return section
        if len(photos) < 2:
            section.add("Photos", Status.FAIL, f"need at least 2 photos (jpg, jpeg, png, webp) in {args.photos}")
            return section
        section.add("Photos", Status.INFO, f"{len(photos)} from {args.photos}")

    command: list[str] | None = None
    plan: LaunchPlan | None = None
    output: OutputSetting | None = None
    browser = ""
    if not args.no_launch:
        browser = args.browser or ctx.which("chromium") or ctx.which("chromium-browser") or ""
        if not browser:
            section.add("Chromium", Status.FAIL, "not installed (sudo apt install chromium)")
            return section
        version = _browser_version(browser, ctx)
        section.add("Chromium", Status.PASS if version else Status.INFO, version or browser)
        if version:
            section.fact("Chromium", version)
        found = find_flags(args.flags)
        if found is None:
            where = args.flags or f"{INSTALLED_FLAGS[0]} or {repo_flags_file()}"
            section.add("Kiosk flags", Status.FAIL, f"cannot read {where}")
            return section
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
            return section
        section.add("Compositor", Status.INFO, plan.description)
        if plan.kind == "existing":
            if args.mode is not None or args.rotate is not None:
                section.add(
                    "Screen mode",
                    Status.INFO,
                    "the running compositor's own: --mode and --rotate only apply to a compositor the probe starts",
                )
        else:
            output = output_setting(args.mode, args.rotate)
            if output.changes and not ctx.which("wlr-randr"):
                section.add(
                    "Screen mode",
                    Status.FAIL,
                    f"cannot set {output.describe()}: wlr-randr is not installed (sudo apt install wlr-randr)",
                )
                output = None
            elif output.changes:
                section.add("Screen mode", Status.INFO, f"{output.describe()}, from {output.source}")
            else:
                section.add("Screen mode", Status.INFO, "the monitor's own mode, unrotated (no kiosk.conf, no --mode)")
        if plan.kind != "existing" and not on_console_vt():
            ctx.say("Warning: a compositor normally has to be started from the Pi's own console (a text login).")
        if other_chromium_running():
            section.add(
                "Other Chromium",
                Status.INFO,
                "the kiosk's Chromium is running too, so these numbers include its work; "
                "stop it first for a clean baseline (see the README)",
            )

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
    tracker = MemoryTracker()
    meter = PhaseMeter(browser=browser, proc_root=PROC_ROOT, tracker=tracker)
    server = BenchServer(
        config,
        photos,
        on_progress=lambda phase, msg: ctx.say(f"{phase}: {msg}"),
        videos=setup.paths if setup else None,
        on_mark=meter.mark,
    )
    temperature_start = system.cpu_temperature()
    proc: subprocess.Popen[bytes] | None = None
    profile = log_path = None
    outcome = Outcome(False, 0.0, "deadline")
    try:
        url = server.start()
        if args.no_launch:
            ctx.say(f"Serving the benchmark page at {url} (open it in a browser; waiting up to {deadline:g} s)")
        else:
            assert plan is not None
            profile = tempfile.mkdtemp(prefix="hw-probe-chromium-")
            log_fd, log_path = tempfile.mkstemp(prefix="hw-probe-chromium-", suffix=".log")
            command = build_command(browser, flags, profile, url)
            meter.marker = f"--user-data-dir={profile}"
            ctx.say(f"Running Chromium on {url} (about {deadline - EXTRA_WAIT_SECONDS:g} s)")
            with os.fdopen(log_fd, "wb") as log:
                proc = subprocess.Popen(
                    plan.argv(command, output),
                    env={**os.environ, **plan.env},
                    stdin=subprocess.DEVNULL,
                    stdout=log,
                    stderr=subprocess.STDOUT,
                    start_new_session=True,
                )
            meter.pid = proc.pid

        outcome = wait_for_results(server, ctx, deadline, proc, meter.sample)
    finally:
        if proc is not None:
            stop_process_group(proc, ctx.sleep)
        if meter.marker:
            stop_strays(meter.marker)
        server.stop()
        if profile:
            shutil.rmtree(profile, ignore_errors=True)

    _temperature_fact(section, temperature_start, system.cpu_temperature())
    if not args.no_launch:
        _throttled(ctx, section)

    if not outcome.results or server.results is None:
        if outcome.message.startswith("exited:"):
            detail = f"Chromium exited with status {outcome.message.removeprefix('exited:')} before the page finished"
            if log_path and (tail := _tail(log_path)):
                detail += f": {tail}"
        else:
            detail = f"no results after {outcome.seconds:.0f} s"
        section.add("Page ran", Status.FAIL, detail)
    else:
        section.add("Page ran", Status.PASS, f"ran for {outcome.seconds:.0f} s")
        memory = tracker if tracker.peak else None
        if setup is not None:
            video.evaluate(server.results, meter.usage, memory, section, setup.clips, model, extra_flags)
        else:
            evaluate(server.results, memory, section)
    if log_path:
        with contextlib.suppress(OSError):
            os.unlink(log_path)
    return section
