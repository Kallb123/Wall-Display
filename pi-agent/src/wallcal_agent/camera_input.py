"""A presence input that listens to `wallcal-vision`, the separate service that watches the camera.

The camera is read by its own process, as its own user, in a sandbox with no network (see vision/protocol.py for what
the two say to each other, and docs/presence-sensing-plan.md section 4 for why). This module is the agent's end of the
socket, and it needs neither numpy nor OpenCV: the service sends numbers, never a frame, and a frame is not something
this module could even hold.

It is in two parts, like `mqtt_input.py` and the fusion. `CameraEvidence` is pure and is told the time: it turns the
service's reports, the room's light and silence into the `Evidence` the fusion takes. `CameraInput` is the socket and
its one thread, and it implements `fusion.EvidenceInput`.

What motion alone can say is little, and the fusion knows it (`Evidence.motion_only`: it can start an arrival but never
confirm one or keep presence on), so this module only has to be honest about it:

- Something moving is a yes from motion alone, 0.4 sure.
- Nothing moving is *not* a no for a while. A person sitting still reads a book. So for `QUIET_S` after the last motion
  the answer stays a (motion only) yes, and only then does it become a no.
- A person seen is a yes that is not from motion alone (`motion_only` is False): in `confirm` mode that is what lets
  the camera confirm a radar and keep presence on. The person detector (in the service, see vision/gate.py) looks when
  something moves, and every `person.still_interval_s` while presence is on, so someone who sits still is found by it
  and not by motion. The report carries its latest count while that is current (twice the still interval), and this
  module passes the count on as `Evidence.people`. With person detection on and working, "no person and no motion for
  twice the still interval" is the no, because a person who sits still is looked for that often; without it (switched
  off, or the service says it can't work: no model, no runtime) it is `QUIET_S` of no motion, as before.
- A camera that can't see (too dark by its own brightness, or by the light sensor, which sees a dark room sooner) is
  blind: "don't know", never "nobody". So is one that has just connected, or has just come out of the dark, until it
  has watched `QUIET_S` of a lit room and seen nothing move.
- A service that is not there, has hung up, has stopped reporting or says its camera is broken is unhealthy, which the
  fusion leaves out of the answer: a dead camera must never read as an empty room.

The camera can also be switched off, by the switch (`set_switch`, from Home Assistant over MQTT, and saved by the agent
across restarts) or by the camera's `off_hours` (a window of the day, on the Pi's own clock). This input works out
whether the camera is allowed, which is the switch being on and the time not being inside the off hours, and tells the
service with the `enabled` message: it is sent with the settings on every connection, and again each time the answer
changes. The service opens nothing until it has been told true, and closes the device at once when told false, so a
camera that is switched off is not merely ignored: it is not open, and nothing can read from it.

The service is also told the agent's fused presence (`note_presence`, from the agent whenever the answer changes, and
once at the start), with the `presence` message: it is what makes the person detector keep looking every
`person.still_interval_s` while the room is occupied and nothing moves, and not look at all while it is empty and
nothing moves. It is sent with the settings and `enabled` on every connection, and again each time it changes.

The app can also say that it ignores what the camera says until some time (`set_ignored`, from pi/camera/ignored: quiet
hours, or a schedule's screen-off window). With `pause_when_ignored` the camera is not allowed then either, up to
`IGNORED_LEAD` before that time, so that it is open and has watched the room by the time its answer counts again. The
end comes with the message and is judged by the Pi's own clock, so an app that goes away can't leave the camera closed.
A camera that estimates the room's light stays open while the app uses the light.

What it says while it is switched off is "don't know", never "nobody": `Evidence.off`, which comes with blind and no
reading. A camera someone has switched off is not a room that has been seen empty, so the fusion leaves it out as it
does a dark one, and only the wording of the reasons ("switched off") differs. A service that is not there is still
unhealthy, whether the camera is switched off or not.

With `light` set (the camera's `light` config), each report is also turned into an estimate of the room's light, in lux
(camera_light.py), which goes to the listener `set_lux_listener` gave: the agent publishes it as the room's light when
the Pi has no light sensor. Only a healthy camera that is switched on gives one. A blind camera does too, because "too
dark to see anyone" is just what the light is for. A camera that won't say what exposure it used gives none, with one
warning.
"""

import contextlib
import logging
import os
import secrets
import select
import socket
import stat
import threading
from collections.abc import Callable
from datetime import UTC, datetime, timedelta

from .camera_light import CameraLight, estimate_lux
from .fusion import Evidence
from .hardware import PresenceError
from .off_hours import OffHours
from .topics import CameraIgnored
from .vision.protocol import (
    DEFAULT_SCREEN_SETTLE_S,
    MAX_SERVICE_LINE_BYTES,
    SILENCE_SECONDS,
    SOCKET_GROUP,
    SOCKET_PATH,
    CameraPerson,
    CameraSettings,
    LineReader,
    ProtocolError,
    Snapshot,
    VisionReport,
    decode_from_service,
    encode_enabled,
    encode_presence,
    encode_settings,
    encode_snapshot_request,
)

logger = logging.getLogger(__name__)

# How long after the last motion, or after being able to see again, a still room has to be before it counts as nobody
# there, when motion is all the camera has. Seconds. With person detection working it is twice the person detector's
# `still_interval_s` instead, because someone sitting still is found by that and not by motion.
QUIET_S = 30.0
# How long before the app stops ignoring the camera it is opened again: enough to start and to watch `QUIET_S` of a
# still room, or twice a usual `person.still_interval_s`.
IGNORED_LEAD = timedelta(minutes=2)
# How sure a yes from motion alone is. The most the fusion will take from it anyway.
MOTION_CONFIDENCE = 0.4
# A light reading older than this says nothing about the room now, and is ignored. Seconds.
LUX_MAX_AGE_S = 300.0
# How often the thread looks up from the socket to check the time and whether it is to stop. Seconds.
POLL_S = 0.2
# How long the join in `stop` waits for the thread. Seconds.
STOP_TIMEOUT = 2.0
# The most one read takes from the socket, in bytes.
READ_SIZE = 4096
# How long sending the settings may take before the connection is dropped. They are a few kilobytes at most. Seconds.
SEND_TIMEOUT_S = 2.0
# How long a snapshot may take, from the request to the picture. The next frame is at most a second or so away.
SNAPSHOT_TIMEOUT_S = 6.0


class CameraEvidence:
    """Turns what the vision service says into evidence. Pure: every call is told the time (seconds, monotonic), and
    the answer depends on nothing else, so a test can play any sequence with exact times.

    It remembers the latest report, when something last moved, when the room was last seen lit and still (healthy and
    not blind), and the latest light reading, which it needs only for `dark_lux`. Everything that makes the camera
    unable to say anything (blind, switched off, unhealthy, a new connection) forgets the last motion: a movement from
    before the dark is not a reason to think someone is there after it.

    With person detection on and working (`person.enabled`, and the latest report has no `person_error`) the quiet
    time is twice `person.still_interval_s`, which is how long a count stays current in the report. A report that
    counts someone (`people` 1 or more) is a yes that is not motion only, so the camera confirms and holds. A person
    seen also counts as activity: for `quiet_s` after the last report that counted someone (the service repeats its
    latest count in every report until a new look replaces it), a report that counts nobody is still a (person) yes,
    so one look in which the detector misses a reader who sits still doesn't turn the camera to nobody before the next
    look. The camera says nobody only once it has seen no person and no motion for `quiet_s`.
    A person who walks out moves as they go, so the quiet time runs from then, and the next look (every
    `still_interval_s` while presence is on) counts nobody. People are passed on as `Evidence.people` from every report
    of a camera that can see (None when the detector has no current answer, and for a camera that can't see).

    For `screen_settle_s` after the screen was switched (`note_screen`) a report's motion counts as stillness, because
    it is the panel's light and not a person. A person the detector sees still counts.

    It also knows whether the camera is allowed (the switch is on and it is not in its off hours), which the input
    tells it with `allow`. While it is not, every report gives off evidence, whatever the report says.
    """

    def __init__(
        self,
        dark_lux: float,
        quiet_s: float = QUIET_S,
        person: CameraPerson | None = None,
        screen_settle_s: float = DEFAULT_SCREEN_SETTLE_S,
    ) -> None:
        self._dark_lux = dark_lux
        self._screen_settle_s = screen_settle_s
        self._quiet_s = quiet_s
        self._person = person
        self._report: VisionReport | None = None
        self._last_motion: float | None = None
        # When a report last counted someone, and how sure that count was.
        self._last_person: float | None = None
        self._last_person_conf = MOTION_CONFIDENCE
        # When the camera started to see (healthy, not blind), for a camera that has seen no motion yet.
        self._calm_since: float | None = None
        self._lux: float | None = None
        self._lux_at = 0.0
        # Until when motion is put down to the screen having been switched. None: it has not been.
        self._screen_until: float | None = None
        self._allowed = True

    def reset(self) -> None:
        """A new connection: nothing is known until its first report."""
        self._report = None
        self._last_motion = None
        self._last_person = None
        self._calm_since = None

    def unhealthy(self, at: float) -> Evidence:
        """The service is gone, silent or broken. The fusion leaves the input out until the next healthy report."""
        self.reset()
        return Evidence(present=None, confidence=0.0, healthy=False, at=at)

    def off(self, at: float) -> Evidence:
        """The camera is switched off, by its switch or its off hours. That is "don't know", never "nobody": it is
        blind as well, so the fusion leaves it out, and it forgets the last motion as blindness does."""
        self._last_motion = None
        self._last_person = None
        self._calm_since = None
        return Evidence(present=None, confidence=0.0, healthy=True, at=at, blind=True, off=True)

    def allow(self, allowed: bool, at: float) -> Evidence | None:
        """Takes whether the camera is allowed now (the switch is on and it is not in its off hours). Returns the
        evidence that follows from the change: off evidence when it is not allowed, else the evidence for the latest
        report, or None when there is no report yet (it was unhealthy and still is)."""
        self._allowed = allowed
        if not allowed:
            return self.off(at)
        return None if self._report is None else self.evidence(at)

    def report(self, report: VisionReport, at: float) -> Evidence:
        """The evidence for a report that arrived at `at`."""
        self._report = report
        return self.evidence(at)

    def note_lux(self, lux: float, at: float) -> Evidence | None:
        """Takes a reading of the room's light. Returns evidence only when it changes whether the camera is blind,
        and only once the camera has reported (before that there is nothing to change)."""
        before = self._dark(at)
        self._lux = lux
        self._lux_at = at
        if self._report is None or self._dark(at) == before:
            return None
        return self.evidence(at)

    def note_screen(self, at: float) -> None:
        """The screen is being switched on or off, or has just been: motion says nothing for `screen_settle_s`."""
        self._screen_until = at + self._screen_settle_s

    def _dark(self, at: float) -> bool:
        """Whether the light sensor says the room is too dark for the camera: only a reading that is recent counts."""
        return self._lux is not None and at - self._lux_at <= LUX_MAX_AGE_S and self._lux < self._dark_lux

    def _quiet_for(self, report: VisionReport) -> float:
        """How long a still room must be seen before it is a no: twice the person detector's still interval when it is
        on and not failing, else `quiet_s`."""
        person = self._person
        if person is not None and person.enabled and report.person_error is None:
            return 2 * person.still_interval_s
        return self._quiet_s

    def evidence(self, at: float) -> Evidence:
        """What the camera says at `at`, from the latest report. Call it with the same report as time passes and a yes
        from motion becomes a no after `quiet_s`; the service reports every second, so that happens by itself."""
        report = self._report
        if report is None:
            return self.unhealthy(at)
        # Not allowed, or allowed but the service has not caught up with being told so: either way it can't be seeing.
        if not self._allowed or not report.enabled:
            return self.off(at)
        if not report.healthy:
            return self.unhealthy(at)
        if report.blind or self._dark(at):
            self._last_motion = None
            self._last_person = None
            self._calm_since = None
            return Evidence(present=None, confidence=0.0, healthy=True, at=at, blind=True, motion=report.motion)
        quiet_s = self._quiet_for(report)
        moving = report.moving and (self._screen_until is None or at >= self._screen_until)
        if moving:
            self._last_motion = at
            self._calm_since = at
        elif self._calm_since is None:
            self._calm_since = at
        # A person seen is a yes in its own right, and not from motion alone, so it confirms and holds.
        if report.people is not None and report.people >= 1:
            self._last_person = at
            self._last_person_conf = report.person_conf if report.person_conf is not None else MOTION_CONFIDENCE
            return self._person_yes(report, at, self._last_person_conf)
        # Someone was counted a moment ago and nothing has said they left: a missed look is not an empty room.
        if self._last_person is not None and at - self._last_person < quiet_s:
            return self._person_yes(report, at, self._last_person_conf)
        if moving:
            return self._motion_yes(report, at)
        if self._last_motion is not None:
            if at - self._last_motion < quiet_s:
                return self._motion_yes(report, at)
            return self._no(report, at)
        # No motion seen since it could see: a no only once it has looked at a still room for long enough.
        if at - self._calm_since >= quiet_s:
            return self._no(report, at)
        return Evidence(present=None, confidence=0.0, healthy=True, at=at, people=report.people, motion=report.motion)

    @staticmethod
    def _person_yes(report: VisionReport, at: float, confidence: float) -> Evidence:
        return Evidence(
            present=True,
            confidence=confidence,
            healthy=True,
            at=at,
            people=report.people,
            motion=report.motion,
            motion_only=False,
        )

    @staticmethod
    def _no(report: VisionReport, at: float) -> Evidence:
        return Evidence(present=False, confidence=1.0, healthy=True, at=at, people=report.people, motion=report.motion)

    @staticmethod
    def _motion_yes(report: VisionReport, at: float) -> Evidence:
        return Evidence(
            present=True,
            confidence=MOTION_CONFIDENCE,
            healthy=True,
            at=at,
            people=report.people,
            motion=report.motion,
            motion_only=True,
        )


class CameraInput:
    """The camera, as seen through `wallcal-vision`, as a fusion input. It implements `fusion.EvidenceInput`.

    `start` listens on a Unix socket at `socket_path` (so the directory has to exist: systemd's
    `RuntimeDirectory=wallcal-agent` makes it). A socket file left behind by a crash is removed first, but nothing
    else is: a path that is not a socket is an error. The socket is made group-readable and writable and given to
    `socket_group`, so the service, which is its own user in that group, may connect and nobody else. If that group
    doesn't exist the socket is left as it is and the service may not be able to connect; if the agent may not give it
    away (it is not in that group) that is a warning, once.

    One thread does everything. It accepts the service (a newer connection replaces an older one: the service has
    restarted), sends it the settings, reads its reports and turns each into evidence. When the service is not there it
    says so, once, as it also says once when it comes back. A line that isn't a report closes the connection, because a
    peer that says nonsense can't be believed about anything else.

    The camera is allowed while the switch is on (`set_switch`, on by default) and `wall_clock()` (the Pi's local time)
    is not inside `off_hours`. `set_switch` only records the wish, under the lock, and may be called from any thread at
    any time, before `start` as well, so it never blocks the caller (the MQTT thread). The thread looks at it every
    `poll`, and when "allowed" differs from what the service was last told it sends the new `enabled` message and hands
    in fresh evidence, so every use of the socket stays on the one thread. A new connection is sent the settings, then
    `enabled`, then the fused presence, in one write. `set_ignored` works the same way, with `pause_when_ignored`.

    `note_presence` is the same for the agent's fused presence (True, False or None before there is one): it records it,
    under the lock, from any thread, and the thread sends the `presence` message when it differs from what this
    connection was last sent. The agent calls it each time the fused answer changes, and with the current one at the
    start.

    When a report says person detection can't work (`person_error`: no model, no runtime, wrong shapes) that is a
    warning, once for each text, and the camera carries on with motion alone; when the detector has counted again that
    is said once, at info.

    `silence` is how long without the service connecting, or without a report, makes the input unhealthy; `poll` is how
    often the thread looks at the time. Both are there for tests, as is `wall_clock`.
    """

    def __init__(
        self,
        input_id: str,
        settings: CameraSettings,
        clock: Callable[[], float],
        socket_path: str = SOCKET_PATH,
        socket_group: str = SOCKET_GROUP,
        *,
        silence: float = SILENCE_SECONDS,
        poll: float = POLL_S,
        off_hours: OffHours | None = None,
        wall_clock: Callable[[], datetime] = datetime.now,
        light: CameraLight | None = None,
        screen_settle_s: float = DEFAULT_SCREEN_SETTLE_S,
        pause_when_ignored: bool = True,
    ) -> None:
        self._id = input_id
        self._settings = settings
        self._clock = clock
        self._path = socket_path
        self._group = socket_group
        self._silence = silence
        self._poll = poll
        self._off_hours = off_hours
        self._wall_clock = wall_clock
        self._light = light
        # Where the room's light goes (`set_lux_listener`). Called from the thread, with the lux and the time.
        self._on_lux: Callable[[float, float], None] | None = None
        # Whether the warning that the camera won't say its exposure has been given, since the last estimate.
        self._warned_no_exposure = False
        # The switch, which `set_switch` sets from any thread, under the lock. On until something says otherwise.
        self._switch = True
        # What the app does with the camera, which `set_ignored` sets from any thread, under the lock.
        self._pause_when_ignored = pause_when_ignored
        self._ignored = CameraIgnored()
        # The agent's fused presence, which `note_presence` sets from any thread, under the lock. None until it has one.
        self._presence: bool | None = None
        # Used by the thread only, once it runs: what the service was last told (None: nothing, on this connection),
        # what the evidence has been told, and what was last logged, so a change is one line.
        self._sent: bool | None = None
        # What the service was last told of the fused presence, as a one-item tuple (so that None, "unknown", is a
        # value too), or None: nothing, on this connection.
        self._sent_presence: tuple[bool | None] | None = None
        self._evidence_allowed = True
        self._logged_switch = True
        self._logged_in_hours = False
        self._logged_ignored = False
        # `_evidence` is used by the thread and by `note_lux` (the agent's light worker), so its lock guards it. The
        # evidence is handed in outside the lock.
        self._lock = threading.Lock()
        self._screen_settle_s = screen_settle_s
        self._evidence = self._new_evidence()
        # Snapshot requests (issue 219): queued by `request_snapshot` under the lock, then sent and waited for by the
        # thread alone.
        self._snapshot_queue: list[tuple[str, Callable[[Snapshot], None]]] = []
        self._snapshot_waiting: dict[str, tuple[Callable[[Snapshot], None], float]] = {}
        self._on_evidence: Callable[[Evidence], None] = lambda evidence: None
        self._thread: threading.Thread | None = None
        self._stopping = threading.Event()
        self._listener: socket.socket | None = None
        # Used by the thread only, once it runs.
        self._conn: socket.socket | None = None
        self._reader = LineReader(MAX_SERVICE_LINE_BYTES)
        self._started_at = 0.0
        self._last_report_at = 0.0
        # What is wrong, as it was last warned about, so it is a warning once and not every second. None: nothing.
        self._problem: str | None = None
        # The person detector's problem, as it was last warned about (None: none, or it has not been in trouble).
        self._person_problem: str | None = None

    @property
    def socket_path(self) -> str:
        return self._path

    def _new_evidence(self) -> CameraEvidence:
        settings = self._settings
        return CameraEvidence(settings.dark_lux, person=settings.person, screen_settle_s=self._screen_settle_s)

    def start(self, on_evidence: Callable[[Evidence], None]) -> None:
        """Listens and starts the thread. Raises PresenceError if the socket can't be made."""
        self.stop()
        self._listener = self._listen()
        self._on_evidence = on_evidence
        self._problem = None
        self._person_problem = None
        self._started_at = self._clock()
        self._sent = None
        self._sent_presence = None
        self._evidence_allowed = True
        self._logged_switch = True
        self._logged_in_hours = False
        self._logged_ignored = False
        with self._lock:
            self._evidence = self._new_evidence()
        self._stopping = threading.Event()
        self._thread = threading.Thread(target=self._run, args=(self._stopping,), name="wallcal-camera", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        """Stops the thread, closes the sockets and removes the socket file. Safe to call twice, or before `start`."""
        self._stopping.set()
        thread, self._thread = self._thread, None
        if thread is not None:
            thread.join(timeout=STOP_TIMEOUT)
            if thread.is_alive():
                logger.debug("The camera input is still busy; not waiting for it")
        self._close_connection()
        listener, self._listener = self._listener, None
        if listener is not None:
            _close(listener)
            with contextlib.suppress(OSError):
                os.unlink(self._path)

    def set_switch(self, on: bool) -> None:
        """The camera switch. It only records the wish: the thread acts on it within `poll` seconds, so this never
        blocks and is safe from any thread. Before `start` it sets the value the input starts with."""
        with self._lock:
            self._switch = on

    def set_ignored(self, ignored: CameraIgnored) -> None:
        """Until when the app ignores the camera. Like `set_switch` it only records it, and is safe from any thread."""
        with self._lock:
            self._ignored = ignored

    def note_presence(self, present: bool | None) -> None:
        """The agent's fused presence, which the person detector's gate uses: with presence on and nothing moving it
        looks every `still_interval_s`, with presence off it doesn't. Like `set_switch` it only records the value, and
        the thread sends it within `poll` seconds, so it never blocks and is safe from any thread, before `start` too.
        """
        with self._lock:
            self._presence = present

    def note_screen(self) -> None:
        """The screen is being switched on or off, or has just been, which lights or darkens the room: the camera's
        motion is left out for `screen_settle_s` from now. Never blocks, and is safe from any thread."""
        now = self._clock()
        with self._lock:
            self._evidence.note_screen(now)

    @property
    def estimates_light(self) -> bool:
        """Whether this camera estimates the room's light (its `light` config)."""
        return self._light is not None

    def set_lux_listener(self, listener: Callable[[float, float], None] | None) -> None:
        """Where the room's light, as this camera estimates it, goes: called on the input's thread with the lux and the
        time. Set it before `start`. Nothing is estimated without `light`."""
        self._on_lux = listener

    def note_lux(self, lux: float, at: float) -> None:
        """The room's light, from the agent's light sensor, so a camera in a dark room counts as blind (`dark_lux`).
        Called from the light worker's thread."""
        with self._lock:
            evidence = self._evidence.note_lux(lux, at)
        if evidence is not None:
            self._report(evidence)

    # --- The socket ---

    def _listen(self) -> socket.socket:
        path = self._path
        try:
            mode = os.lstat(path).st_mode
        except FileNotFoundError:
            pass
        except OSError as error:
            raise PresenceError(f"can't use {path}: {error.strerror or error}") from None
        else:
            # Only what a crash of ours could have left behind: never a file or a directory somebody else put there.
            if not stat.S_ISSOCK(mode):
                raise PresenceError(f"{path} exists and is not a socket")
            try:
                os.unlink(path)
            except OSError as error:
                raise PresenceError(f"can't remove the old socket {path}: {error.strerror or error}") from None
        listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            listener.bind(path)
            os.chmod(path, 0o660)
            self._give_to_group(path)
            listener.listen(4)
        except OSError as error:
            _close(listener)
            with contextlib.suppress(OSError):
                os.unlink(path)
            raise PresenceError(f"can't listen on {path}: {error.strerror or error}") from None
        return listener

    def _give_to_group(self, path: str) -> None:
        try:
            import grp

            gid = grp.getgrnam(self._group).gr_gid
        except (ImportError, KeyError):
            logger.debug(
                "Camera input %s: there is no group %s, so the socket keeps the agent's own", self._id, self._group
            )
            return
        try:
            os.chown(path, -1, gid)
        except PermissionError:
            logger.warning(
                "Camera input %s: can't give the socket to the group %s, so the vision service may not be able to "
                "connect (install.sh --vision puts the agent in that group)",
                self._id,
                self._group,
            )
        except OSError as error:
            logger.warning("Camera input %s: can't give the socket to the group %s: %s", self._id, self._group, error)

    def _close_connection(self) -> None:
        conn, self._conn = self._conn, None
        if conn is not None:
            _close(conn)

    def _accept(self, listener: socket.socket) -> None:
        try:
            conn, _ = listener.accept()
        except (BlockingIOError, InterruptedError):
            return
        except OSError as error:
            logger.debug("Camera input %s: accept failed: %s", self._id, error)
            return
        # A newer connection replaces an older one: the service has restarted, and the old one is dead or about to be.
        self._close_connection()
        allowed = self._allowed()
        with self._lock:
            presence = self._presence
        try:
            conn.settimeout(SEND_TIMEOUT_S)
            # The service opens nothing until it has been told it may, so the answer goes with the settings, and the
            # fused presence after them, so its gate knows what to do from the first frame.
            conn.sendall(encode_settings(self._settings) + encode_enabled(allowed) + encode_presence(presence))
        except (OSError, ProtocolError) as error:
            _close(conn)
            self._lost(f"the vision service went away as it connected: {error}")
            return
        conn.settimeout(None)
        self._conn = conn
        self._sent = allowed
        self._sent_presence = (presence,)
        self._reader = LineReader(MAX_SERVICE_LINE_BYTES)
        now = self._clock()
        self._last_report_at = now
        self._evidence_allowed = allowed
        with self._lock:
            self._evidence.reset()
            # A camera that is switched off is known to be so as soon as the service is there, with no report needed.
            evidence = self._evidence.allow(allowed, now)
        if allowed:
            evidence = None
        logger.debug("Camera input %s: the vision service connected", self._id)
        if evidence is not None:
            self._report(evidence)

    def request_snapshot(self, done: Callable[[Snapshot], None]) -> None:
        """Asks the vision service for one picture, to draw the motion mask on (issue 219). `done` is called once, on
        this input's thread or at once on the caller's, with the picture or why there is none. Refused while the
        camera is switched off, in its off hours or ignored: then it is closed, and stays closed for this."""
        if not self._allowed():
            with self._lock:
                switch = self._switch
            if not switch:
                reason = "the camera is switched off"
            elif self._in_off_hours():
                reason = "the camera is in its off hours"
            else:
                reason = "the camera is off while quiet hours or a screen-off window ignore it"
            done(Snapshot("", None, None, None, reason))
            return
        request_id = secrets.token_hex(8)
        with self._lock:
            self._snapshot_queue.append((request_id, done))

    def _serve_snapshots(self, now: float) -> None:
        """Sends the queued snapshot requests, and gives up on any that waited too long. Only the thread calls it."""
        with self._lock:
            queued, self._snapshot_queue = self._snapshot_queue, []
        for request_id, done in queued:
            conn = self._conn
            if conn is None:
                done(Snapshot(request_id, None, None, None, "the camera's vision service isn't connected"))
                continue
            # Waiting before the send, so that a send that fails answers it through `_lost` like the others.
            self._snapshot_waiting[request_id] = (done, now + SNAPSHOT_TIMEOUT_S)
            try:
                conn.settimeout(SEND_TIMEOUT_S)
                conn.sendall(encode_snapshot_request(request_id))
                conn.settimeout(None)
            except OSError as error:
                self._lost(f"the vision service went away: {error}")
        for request_id, (done, deadline) in list(self._snapshot_waiting.items()):
            if now >= deadline:
                del self._snapshot_waiting[request_id]
                done(Snapshot(request_id, None, None, None, "the camera didn't send a picture in time"))

    def _snapshot_arrived(self, snapshot: Snapshot) -> None:
        waiting = self._snapshot_waiting.pop(snapshot.id, None)
        if waiting is not None:
            waiting[0](snapshot)

    def _fail_snapshots(self, reason: str) -> None:
        waiting, self._snapshot_waiting = self._snapshot_waiting, {}
        for request_id, (done, _) in waiting.items():
            done(Snapshot(request_id, None, None, None, reason))

    def _allowed(self) -> bool:
        """Whether the camera may be on now: the switch is on, the time is not in the off hours, and the app is not
        ignoring it."""
        with self._lock:
            switch = self._switch
        return switch and not self._in_off_hours() and not self._is_ignored()

    def _in_off_hours(self) -> bool:
        return self._off_hours is not None and self._off_hours.contains(self._wall_clock())

    def _is_ignored(self) -> bool:
        """Whether the camera is to be closed because nothing uses what it says now, or will within `IGNORED_LEAD`."""
        with self._lock:
            ignored = self._ignored
        if not self._pause_when_ignored or ignored.until is None or (self._light is not None and ignored.light_used):
            return False
        # The wall clock is the Pi's local time with no zone, which `astimezone` takes it as.
        return self._wall_clock().astimezone(UTC) < ignored.until - IGNORED_LEAD

    def _sync(self) -> None:
        """Looks at the switch and the clock, logs a change, and when "allowed" is not what the service was told, tells
        it and hands in the evidence that follows. Only the thread calls it."""
        with self._lock:
            switch = self._switch
        in_hours = self._in_off_hours()
        ignored = self._is_ignored()
        if switch != self._logged_switch:
            self._logged_switch = switch
            logger.info("Camera input %s: switched %s", self._id, "on" if switch else "off")
        if in_hours != self._logged_in_hours:
            self._logged_in_hours = in_hours
            if in_hours and self._off_hours is not None:
                logger.info("Camera input %s: off for its off_hours (%s)", self._id, self._off_hours.describe())
            else:
                logger.info("Camera input %s: off_hours are over", self._id)
        if ignored != self._logged_ignored:
            self._logged_ignored = ignored
            if ignored:
                logger.info("Camera input %s: off while quiet hours or a screen-off window ignore it", self._id)
            else:
                logger.info("Camera input %s: no longer ignored", self._id)
        allowed = switch and not in_hours and not ignored
        evidence = None
        if allowed != self._evidence_allowed:
            # Known to the evidence even with no service, so that its next report is read the right way.
            self._evidence_allowed = allowed
            with self._lock:
                evidence = self._evidence.allow(allowed, self._clock())
        conn = self._conn
        if conn is None:
            return
        with self._lock:
            presence = (self._presence,)
        tell_enabled = allowed != self._sent
        if not tell_enabled and presence == self._sent_presence:
            return
        message = (encode_enabled(allowed) if tell_enabled else b"") + (
            encode_presence(presence[0]) if presence != self._sent_presence else b""
        )
        try:
            conn.settimeout(SEND_TIMEOUT_S)
            conn.sendall(message)
            conn.settimeout(None)
        except OSError as error:
            self._lost(f"the vision service went away: {error}")
            return
        self._sent = allowed
        self._sent_presence = presence
        if tell_enabled and evidence is not None:
            self._report(evidence)

    def _read(self, conn: socket.socket) -> None:
        try:
            data = conn.recv(READ_SIZE)
        except (BlockingIOError, InterruptedError):
            return
        except OSError as error:
            self._lost(f"the vision service's connection failed: {error}")
            return
        if not data:
            self._lost("the vision service hung up")
            return
        try:
            lines = self._reader.feed(data)
            messages = [decode_from_service(line) for line in lines]
        except ProtocolError as error:
            self._lost(f"the vision service sent something that is not a report ({error}); closing the connection")
            return
        for message in messages:
            if isinstance(message, Snapshot):
                self._snapshot_arrived(message)
            else:
                self._handle(message)

    def _handle(self, report: VisionReport) -> None:
        now = self._clock()
        self._last_report_at = now
        with self._lock:
            evidence = self._evidence.report(report, now)
        if report.healthy:
            if self._problem is not None:
                logger.info("Camera input %s: working again", self._id)
                self._problem = None
        else:
            # The service says why, in its own words, which are not trusted as more than text for the log.
            self._complain(f"the camera is not working: {report.error or 'no reason given'}")
        self._note_person(report)
        self._report(evidence)
        self._estimate_light(report, now)

    def _estimate_light(self, report: VisionReport, now: float) -> None:
        """Passes on the room's light from this report, if the camera estimates it and the report can give it."""
        light, listener = self._light, self._on_lux
        if light is None or listener is None:
            return
        if not (report.healthy and report.enabled) or report.scene_luma is None:
            return
        lux = estimate_lux(report.scene_luma, report.exposure, report.gain, light)
        if lux is None:
            if not self._warned_no_exposure:
                self._warned_no_exposure = True
                logger.warning(
                    "Camera input %s: the camera doesn't say what exposure it uses, so it can't estimate the room's "
                    "light",
                    self._id,
                )
            return
        self._warned_no_exposure = False
        try:
            listener(lux, now)
        except Exception:
            logger.exception("The camera's light listener failed")

    def _note_person(self, report: VisionReport) -> None:
        """A warning, once for each text, when the person detector can't work, and a line at info, once, when it has
        counted again. Motion carries on either way, which the warning says."""
        if report.person_error is not None:
            if report.person_error != self._person_problem:
                self._person_problem = report.person_error
                logger.warning(
                    "Camera input %s: person detection is not working: %s; using motion only",
                    self._id,
                    report.person_error,
                )
        elif self._person_problem is not None and report.people is not None:
            self._person_problem = None
            logger.info("Camera input %s: person detection is working again", self._id)

    def _lost(self, text: str) -> None:
        """The connection is over (or never worked). Unhealthy at once, with one warning."""
        self._close_connection()
        self._fail_snapshots("the camera's vision service went away")
        self._complain(text)
        with self._lock:
            evidence = self._evidence.unhealthy(self._clock())
        self._report(evidence)

    def _complain(self, text: str) -> None:
        """A warning, but only when what is wrong is not what was last warned about."""
        if text != self._problem:
            self._problem = text
            logger.warning("Camera input %s: %s", self._id, text)

    def _check_silence(self, now: float) -> None:
        """The service has not connected for a while after the start, or a connected one has stopped reporting."""
        if self._conn is None:
            if self._problem is None and now - self._started_at >= self._silence:
                self._complain("the vision service has not connected; is wallcal-vision running? (install.sh --vision)")
                self._hand_in_unhealthy(now)
        elif now - self._last_report_at >= self._silence:
            text = f"no report for {self._silence:g} s"
            if self._problem != text:
                self._complain(text)
                self._hand_in_unhealthy(now)

    def _hand_in_unhealthy(self, now: float) -> None:
        with self._lock:
            evidence = self._evidence.unhealthy(now)
        self._report(evidence)

    def _report(self, evidence: Evidence) -> None:
        try:
            self._on_evidence(evidence)
        except Exception:
            logger.exception("The camera evidence handler failed")

    def _run(self, stop: threading.Event) -> None:
        listener = self._listener
        assert listener is not None
        try:
            while not stop.is_set():
                waiting: list[socket.socket] = [listener]
                conn = self._conn
                if conn is not None:
                    waiting.append(conn)
                try:
                    ready, _, _ = select.select(waiting, [], [], self._poll)
                except (OSError, ValueError):
                    # A socket was closed under it, which `stop` does.
                    if stop.is_set():
                        return
                    self._lost("the vision service's connection failed")
                    continue
                for sock in ready:
                    if stop.is_set():
                        return
                    if sock is listener:
                        self._accept(listener)
                    elif sock is self._conn:
                        self._read(sock)
                self._sync()
                self._serve_snapshots(self._clock())
                self._check_silence(self._clock())
        except Exception:
            logger.exception("The camera input stopped unexpectedly")


def _close(sock: socket.socket) -> None:
    with contextlib.suppress(OSError):
        sock.close()
