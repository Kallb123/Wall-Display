"""`wallcal-vision`: watches the webcam for motion and tells the agent over a Unix socket.

This is the separate, sandboxed process of docs/presence-sensing-plan.md section 4.2. The agent listens on the socket
and this service connects (see `protocol.py` for the messages). The agent sends the camera's settings as soon as the
service connects, and then says whether the camera may run (the camera switch and the off hours). Only when it has both,
and the answer is yes, does the service open the camera, look at it a few times a second and report what it sees:
healthy, blind (too dark to see) or moving, as a line on change and otherwise once a second. A frame never leaves this
process: it is reduced to a few numbers by the motion detector, and nothing else is logged, written or sent.

Off is the default, and it is the privacy point: a new connection starts switched off, so no camera device is opened
until the agent has said `enabled: true` on it, and the moment it says `false` the device is closed (a webcam's
activity light goes off). While switched off the service keeps reporting once a second, `healthy` and not `enabled`,
with no numbers, so the agent can tell "switched off" from a stuck service.

The service holds no state worth keeping, so every failure has the same answer, which is to close what is broken and
start again:

- The agent isn't there (not started yet, restarting): the camera is closed and the socket retried every 2 seconds.
- The agent sends a line that isn't understood, or hangs up: the connection is closed and the camera with it.
- The camera can't be opened (unplugged, in use) or stops giving frames: it reports `healthy: false` with the reason,
  every second as usual so the agent sees the error and not silence, and tries again every 5 seconds.

The work is done in `VisionService.step(now)`, which does one small piece of work and says how long to wait before the
next, so the tests drive it with a fake clock, a fake camera and a socket pair, and never sleep. `run()` is the loop
around it, and `main()` the command line. The camera, the socket, the clock and the sleep are all injected.

While the camera is open every frame it gives is grabbed (which keeps its queue empty and costs nothing, as nothing is
decoded). Only every `1 / rate` seconds is one read and handed to the motion detector. The rate is `motion.fps` while
something moves, and drops to `motion.idle_fps` once nothing has moved for `IDLE_AFTER_S`; a single frame in which
something changed brings it back up at once, without waiting for `min_frames` slow frames to say so.

OpenCV and numpy are imported only when they are needed, so that `--help` works and a missing install gets a clear
message instead of a traceback.
"""

import argparse
import contextlib
import logging
import signal
import socket
import sys
import time
from collections.abc import Callable, Sequence
from types import FrameType
from typing import TYPE_CHECKING, Any, Protocol

from .protocol import (
    REPORT_INTERVAL_S,
    SOCKET_PATH,
    CameraSettings,
    Enabled,
    LineReader,
    ProtocolError,
    VisionReport,
    decode_from_agent,
    encode_report,
)

if TYPE_CHECKING:
    from .capture import Camera
    from .motion import MotionResult

logger = logging.getLogger(__name__)

# Seconds between tries to reach the agent's socket, and to open the camera.
CONNECT_RETRY_S = 2.0
OPEN_RETRY_S = 5.0
# The agent sends its settings the moment we connect; this long without them is a stuck agent.
SETTINGS_TIMEOUT_S = 10.0
# Nothing moved for this long: drop from `fps` to `idle_fps`.
IDLE_AFTER_S = 10.0
# The camera is counted unplugged after this many failed grabs or reads in a row, or this long without a good frame.
MAX_FAILED_FRAMES = 30
NO_FRAMES_S = 3.0
# How long to wait before looking again when there is no frame to wait for (no camera, a failed grab).
POLL_S = 0.1
# What one read from the socket takes at most. The agent sends one short line and then nothing.
RECV_BYTES = 4096


class Connection(Protocol):
    """The part of a socket used here."""

    def setblocking(self, flag: bool, /) -> None: ...

    def recv(self, bufsize: int, /) -> bytes: ...

    def send(self, data: bytes, /) -> int: ...

    def close(self) -> None: ...


class Detector(Protocol):
    def process(self, gray: Any, at: float) -> "MotionResult": ...


ConnectFunction = Callable[[str], Connection]
OpenCameraFunction = Callable[[str], "Camera"]
DetectorFactory = Callable[[CameraSettings], Detector]


def connect_unix(path: str) -> Connection:
    """The default way to reach the agent: a stream socket on a path. Raises OSError if nothing is listening."""
    sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        sock.connect(path)
    except OSError:
        sock.close()
        raise
    return sock


def _open_camera(device: str) -> "Camera":
    from .capture import open_camera

    return open_camera(device)


def _detector(settings: CameraSettings) -> Detector:
    from .motion import MotionDetector, motion_settings

    return MotionDetector(motion_settings(settings))


class VisionService:
    """Connects to the agent, runs the camera and the motion detector, and reports. One thread, no real waiting inside
    `step`, except for the camera's own wait for its next frame."""

    def __init__(
        self,
        socket_path: str = SOCKET_PATH,
        *,
        connect: ConnectFunction = connect_unix,
        open_camera: OpenCameraFunction = _open_camera,
        detector_factory: DetectorFactory = _detector,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._socket_path = socket_path
        self._connect = connect
        self._open_camera = open_camera
        self._detector_factory = detector_factory
        self._clock = clock
        self._sleep = sleep
        self._stopping = False

        self._connection: Connection | None = None
        self._reader = LineReader()
        self._outbox = bytearray()
        self._next_connect = 0.0
        self._connect_note: str | None = None  # the last reason for not connecting, so each is logged once
        self._connected_at = 0.0

        self._settings: CameraSettings | None = None
        self._enabled = False  # told by the agent on this connection; off until it says otherwise
        self._detector: Detector | None = None
        self._camera: Camera | None = None
        self._next_open = 0.0
        self._open_note: str | None = None
        self._error: str | None = None
        self._failures = 0
        self._last_good = 0.0
        self._next_process = 0.0
        self._last_active = 0.0
        self._result: MotionResult | None = None

        self._last_sent: tuple[bool, bool, bool, bool] | None = None
        self._last_sent_at = 0.0

    # --- Running ---

    def stop(self) -> None:
        """Asks `run` to return. Safe to call from a signal handler."""
        self._stopping = True

    def run(self) -> None:
        """Steps until stopped, then closes the camera and the connection."""
        try:
            while not self._stopping:
                delay = self.step(self._clock())
                if delay > 0 and not self._stopping:
                    self._sleep(delay)
        finally:
            self.close()

    def close(self) -> None:
        """Closes the camera and the connection."""
        self._disconnect(None)

    def step(self, now: float) -> float:
        """Does one piece of work at time `now` and returns how many seconds to wait before the next (0: at once)."""
        if self._connection is None:
            return self._try_connect(now)
        if not self._poll_connection(now):
            return POLL_S
        if self._settings is None:
            if now - self._connected_at >= SETTINGS_TIMEOUT_S:
                self._disconnect("the agent sent no settings")
            return POLL_S
        delay = self._work_camera(now) if self._enabled else POLL_S
        if self._connection is not None:
            self._report(now)
        return delay

    # --- The socket ---

    def _try_connect(self, now: float) -> float:
        if now < self._next_connect:
            return min(POLL_S, self._next_connect - now)
        try:
            connection = self._connect(self._socket_path)
            connection.setblocking(False)
        except OSError as error:
            # Said once for each reason, and not again while it stays the same: the agent not running is the normal
            # state for a while at boot, and a retry every 2 seconds would fill the journal.
            note = f"{type(error).__name__}"
            if note != self._connect_note:
                self._connect_note = note
                if isinstance(error, PermissionError):
                    logger.warning(
                        "Not allowed to connect to %s: the wallcal-vision user must be in the socket's group",
                        self._socket_path,
                    )
                else:
                    logger.info("Waiting for the agent at %s (%s)", self._socket_path, error.strerror or note)
            self._next_connect = now + CONNECT_RETRY_S
            return POLL_S
        self._connection = connection
        self._connect_note = None
        self._connected_at = now
        self._enabled = False
        self._next_open = 0.0
        self._reader = LineReader()
        self._outbox.clear()
        self._last_sent = None
        logger.info("Connected to the agent at %s", self._socket_path)
        return 0.0

    def _disconnect(self, reason: str | None, now: float | None = None) -> None:
        """Closes the camera and the connection and goes back to waiting for the agent. `reason` is logged if given."""
        if reason is not None:
            logger.warning("Disconnected from the agent: %s", reason)
        self._close_camera()
        connection, self._connection = self._connection, None
        if connection is not None:
            with contextlib.suppress(OSError):
                connection.close()
        self._settings = None
        self._enabled = False
        self._detector = None
        self._result = None
        self._error = None
        self._open_note = None
        self._outbox.clear()
        self._next_connect = (self._clock() if now is None else now) + CONNECT_RETRY_S

    def _poll_connection(self, now: float) -> bool:
        """Reads what the agent has sent, if anything. False if the connection was closed."""
        assert self._connection is not None
        try:
            data = self._connection.recv(RECV_BYTES)
        except BlockingIOError:
            return True
        except OSError as error:
            self._disconnect(f"read failed ({error.strerror or type(error).__name__})", now)
            return False
        if not data:
            logger.info("The agent hung up")
            self._disconnect(None, now)
            return False
        try:
            for line in self._reader.feed(data):
                message = decode_from_agent(line)
                if isinstance(message, Enabled):
                    self._apply_enabled(message.enabled, now)
                else:
                    self._apply_settings(message, now)
        except ProtocolError as error:
            self._disconnect(f"bad line from the agent ({error})", now)
            return False
        return True

    def _apply_settings(self, settings: CameraSettings, now: float) -> None:
        if settings == self._settings:
            return
        previous = self._settings
        self._settings = settings
        self._detector = self._detector_factory(settings)
        self._result = None
        self._last_active = now
        if previous is None:
            logger.info("Got the camera's settings: %s", settings.device)
        else:
            logger.info("The camera's settings changed")
        if previous is not None and previous.device != settings.device:
            self._close_camera()
            self._next_open = now

    def _apply_enabled(self, enabled: bool, now: float) -> None:
        if enabled == self._enabled:
            return
        self._enabled = enabled
        if enabled:
            logger.info("The camera is switched on")
            self._next_open = now
            return
        # Closed here and now, not at the next step: this is what puts a webcam's activity light out. What the camera
        # said before is forgotten, so it doesn't come back stale when it is switched on again.
        self._close_camera("switched off")
        self._result = None
        self._error = None
        self._open_note = None
        self._failures = 0

    def _send(self, line: bytes) -> bool:
        """Queues a line and writes as much as the socket takes. False if the connection broke."""
        assert self._connection is not None
        self._outbox += line
        try:
            sent = self._connection.send(bytes(self._outbox))
        except BlockingIOError:
            sent = 0
        except OSError as error:
            self._disconnect(f"write failed ({error.strerror or type(error).__name__})")
            return False
        del self._outbox[:sent]
        if len(self._outbox) > 4 * len(line):
            self._disconnect("the agent is not reading")
            return False
        return True

    # --- The camera ---

    def _close_camera(self, reason: str | None = None) -> None:
        camera, self._camera = self._camera, None
        if camera is not None:
            camera.close()
            logger.info("Camera closed: %s", reason) if reason else logger.info("Camera closed")

    def _work_camera(self, now: float) -> float:
        """Opens the camera if it is time to, or takes one frame from it. Returns the wait before the next step."""
        assert self._settings is not None and self._detector is not None
        if self._camera is None:
            if now < self._next_open:
                return min(POLL_S, self._next_open - now)
            return self._try_open(now)
        camera = self._camera
        if not camera.grab():
            self._failures += 1
            return self._check_failures(now, POLL_S)
        self._last_good = now
        if now < self._next_process:
            return 0.0
        gray = camera.read_luma()
        if gray is None:
            self._failures += 1
            return self._check_failures(now, 0.0)
        self._failures = 0
        result = self._detector.process(gray, now)
        self._result = result
        motion = self._settings.motion
        if result.moving or result.motion > motion.min_area:
            self._last_active = now
        rate = motion.idle_fps if now - self._last_active >= IDLE_AFTER_S else motion.fps
        self._next_process = now + 1.0 / rate
        return 0.0

    def _check_failures(self, now: float, delay: float) -> float:
        if self._failures >= MAX_FAILED_FRAMES or now - self._last_good >= NO_FRAMES_S:
            self._close_camera()
            self._lose(now, "the camera stopped giving frames (unplugged?)")
            return POLL_S
        return delay

    def _lose(self, now: float, error: str) -> None:
        if error != self._open_note:
            self._open_note = error
            logger.warning("Camera %s: %s", self._settings.device if self._settings else "", error)
        self._error = error
        self._result = None
        self._next_open = now + OPEN_RETRY_S

    def _try_open(self, now: float) -> float:
        assert self._settings is not None and self._detector is not None
        from .capture import CameraError

        try:
            camera = self._open_camera(self._settings.device)
        except CameraError as error:
            self._lose(now, str(error))
            return POLL_S
        self._camera = camera
        self._error = None
        self._open_note = None
        self._failures = 0
        self._last_good = now
        self._next_process = now
        self._last_active = now
        self._result = None
        self._detector = self._detector_factory(self._settings)
        logger.info("Camera %s opened: %s", self._settings.device, camera.describe())
        return 0.0

    # --- Reporting ---

    def _report(self, now: float) -> None:
        enabled = self._enabled
        # Switched off is healthy: the service is doing what it was told.
        healthy = self._camera is not None or not enabled
        result = self._result if self._camera is not None else None
        blind = result.blind if result is not None else False
        moving = result.moving if result is not None else False
        state = (healthy, enabled, blind, moving)
        if state == self._last_sent and now - self._last_sent_at < REPORT_INTERVAL_S:
            return
        report = VisionReport(
            healthy=healthy,
            enabled=enabled,
            blind=blind,
            motion=min(max(result.motion, 0.0), 1.0) if result is not None else 0.0,
            moving=moving,
            luma=min(max(result.luma, 0.0), 255.0) if result is not None else None,
            error=None if healthy else (self._error or "the camera is not open yet"),
        )
        if self._send(encode_report(report)):
            self._last_sent = state
            self._last_sent_at = now


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="wallcal-vision",
        description="The Wall Display's camera service: watches a webcam for motion and tells the agent over a Unix "
        "socket. The agent sends it the camera's settings. No frame is ever logged, written or sent.",
    )
    parser.add_argument(
        "--socket",
        default=SOCKET_PATH,
        metavar="PATH",
        help="the agent's socket (default: %(default)s)",
    )
    parser.add_argument("--verbose", action="store_true", help="log at debug level")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    """Runs the service until SIGTERM or SIGINT. Returns 0 after a clean stop, and 1 if OpenCV or numpy is missing."""
    args = _parser().parse_args(sys.argv[1:] if argv is None else list(argv))
    # No timestamp: systemd's journal adds its own.
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO, format="%(levelname)s %(name)s: %(message)s"
    )
    try:
        import cv2  # noqa: F401
        import numpy  # noqa: F401
    except ImportError:
        print(
            "wallcal-vision needs OpenCV and numpy: install the agent with `install.sh --vision`",
            file=sys.stderr,
        )
        return 1

    service = VisionService(args.socket)

    def request_stop(signum: int, frame: FrameType | None) -> None:
        logger.info("Stopping (%s)", signal.Signals(signum).name)
        service.stop()

    previous = {sig: signal.signal(sig, request_stop) for sig in (signal.SIGTERM, signal.SIGINT)}
    try:
        service.run()
    finally:
        for sig, handler in previous.items():
            signal.signal(sig, handler)
    return 0
