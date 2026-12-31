"""The agent's MQTT side: stays connected, says whether the Pi is online, publishes discovery and diagnostics,
turns the panel on and off when asked, reports presses of the button, says whether anyone is in front of the mmWave
sensor and reports how bright the room is.

Availability follows the usual pattern. The last will (retained "offline") is set before connecting, so the
broker announces it if the Pi vanishes. On every connect the agent publishes retained "online", and on a clean
stop it publishes "offline" itself, because a clean disconnect does not trigger the will.

paho-mqtt runs its own network thread (`loop_start`), reconnects by itself, and calls back on that thread. The
main thread only waits in `run`, so a broker that is missing or down never stops the agent: nothing here throws
or blocks on it.

Switching the panel runs commands that can take seconds, and a message handler must not wait on them: paho's
thread would stop answering the broker's pings. So the handler only notes what was asked for, and one worker
thread does the work (see `run_screen_work`). The worker also re-checks the panel now and then, because the panel
can be changed behind the agent's back (the monitor's own remote, say).

The button works the same way. The GPIO library calls back on its own thread for every edge, so the callback only
stamps the time and hands the edge to a gesture detector (button.py). A second worker thread sleeps until the
detector's next deadline, then publishes whatever gestures are due (see `run_button_work`). A press while the broker
is away is dropped, not saved: a "long press" arriving minutes late would do something nobody asked for.

Presence has the same shape, with a third worker thread and a filter (presence.py) that only believes a reading once
it has held for a moment. There can be several sensors: each is debounced on its own, and fusion.py combines them
(by default someone is there if any working sensor says so; a radar can need a second sensor to confirm it, or
the sensors can be weighed against each other). Where it differs is what happens while the broker is away. Presence
is a state, not an event, so nothing is dropped: the latest confirmed state is remembered and published, retained,
when the connection is back. The retained message is also how the app learns the current state when it starts. A clean
stop leaves it alone, so the last known state stays on the broker (the sensor's availability is the agent's own
`online`/`offline`).

An input can also be another sensor's MQTT topic (mqtt_input.py): a Zigbee PIR through zigbee2mqtt, say. It has no
hardware. The agent subscribes to its topic on the one broker connection, on every connect, and hands each message to
the input, which turns it into evidence for the fusion. While the broker is away nothing can be heard from it, so on a
disconnect it is taken out of the answer at once (`forget`), and it stays out until a good message arrives (a retained
one comes straight after a connect). An input that has a `stale_after_s` also fails by itself after that long without
a message that gives a yes or a no, and the worker logs that and its recovery once.

The camera is an input too (camera_input.py), but the agent never opens it: a separate service, `wallcal-vision`, runs
as its own user in a sandbox and reads the camera, and the input is the agent's end of the Unix socket it connects to.
The service sends numbers (whether it can see, how much moved), never a frame, and the input turns them into evidence
for the fusion, on its own thread. Motion alone is weak evidence, and a camera that can't see is blind, not empty. The
input is also told each light sensor reading (`note_lux`, from the light worker), so that a dark room counts as blind
sooner than the camera's own brightness shows it, and the fused presence each time it changes (`note_presence`, and the
current one at the start), which the service's person detector uses to decide when to look. With person detection on the
camera also counts people: the count goes to `pi/presence/people`, and is in the detail under the camera.

The same worker also says more about presence (presence_report.py decides when, and this module only publishes what
it is told is due). With several inputs each one's own state goes to `pi/presence/<id>`, retained, as soon as it
changes. With an LD2420 the distance to the nearest person goes to `pi/presence/distance` when it moves enough, at most
once a second, and a camera with person detection on has its count of people go to `pi/presence/people` when it
changes, at most once a second and never empty. `pi/presence/detail` has everything in one JSON (the fused answer, its
reason and every input's state and health), when anything but a distance changes, at most once a second, and at least
every 30 seconds. The detail, the distance and the people count are not retained, so nothing is saved while the broker
is away: a connect makes whatever is current due again, and the worker publishes it. The worker's wait includes these
reporters' deadlines, but only while connected (they would be due at once, for ever, with nobody to tell). The LD2420
reports ten times a second and a distance change does not move the fusion's deadline, so a reading wakes the worker only
when it makes something due sooner than the worker is sleeping for.

The light sensor is read, not watched, so its worker thread (a fourth) simply reads it every `light.sample_ms`. A
reading is a measurement, not a state: a stale one replayed to a late subscriber is worse than none, so it is never
retained and nothing is saved while the broker is away. Most readings are the same room again, so they are published
only when the light has changed meaningfully, or every `light.report_seconds` at the least (see light.py). A connect
starts that afresh, so the new connection hears the light at once.

A Pi with no light sensor can estimate the room's light from its camera instead (the camera input's `light`, issue 214,
camera_light.py). The camera input works the lux out from each of the vision service's reports, on its own thread, and
hands it to `_on_camera_lux`, which goes through the same kind of reporter and publishes to the same `pi/illuminance`.
There is no worker for it: the reports come about once a second. The estimate never goes to `note_lux`, because the
camera would then be judging its own blindness by its own eyes.

The offline fallback (fallback.py) is the fifth worker thread. The agent listens to the app's own availability, and
when the app has been away for `fallback.timeout_minutes` it looks after the panel itself: off when nobody has been
there for `fallback.off_after_minutes`, on again when someone comes. The policy only decides; the worker thread sleeps
until its next deadline and hands the result to the screen worker, so the panel is only ever switched in one place.
While the agent is in charge the app's retained screen request is ignored (it is the app's last word from before it went
away, and the broker replays it on every connect); it hands back the moment the app says it is online again.

It also keeps the screen timetable (schedules P.8): the screen-off windows of the display's schedule, which the app
publishes, retained, on pi/screen/schedule. The agent saves the newest in its state file, so a restart while the app is
away still has it, and hands the policy the windows in its own monotonic time. While in charge the fallback turns the
panel off as a window begins and on as it ends, whatever presence says, unless the window lets presence wake it. With
no presence sensor the fallback still runs, for the timetable alone: on a wall with no sensor it is the only thing that
turns the monitor off at night while the network is down.

The camera has a switch, for the person who does not want it watching: `pi/camera/set` (ON or OFF, from Home Assistant)
and `pi/camera/state`, retained, which says what the switch is. Both exist only when a camera input is configured. The
choice is saved in a small file (state.py), so a restart or a power cut does not quietly switch the camera back on, and
it is loaded before the camera input starts, so the camera never opens for a moment against a saved OFF. The input is
told the switch (`set_switch`, from paho's thread, which only notes it: the input does its own socket work on its own
thread) and tells the vision service, which closes the device. The switch is not the whole story, because the input has
`off_hours` as well: the state topic carries the switch, and the detail says when the camera is off for either reason.
The app also says until when it ignores the camera (`pi/camera/ignored`, retained: quiet hours, or a screen-off window),
and the input keeps it closed until shortly before then (`set_ignored`).
A retained `pi/camera/set` is ignored, as a request replayed by the broker after a restart must not undo what someone
chose at the wall. A save that fails is a warning and not an error: the switch still applies until the agent restarts.

`pi/kiosk/set` (console or kiosk, from the remote) switches the Pi's own screen between the kiosk and a command-line
login. The agent can't restart the host's getty, so it only writes the request into a file in the host's /run, where
the kiosk's control (kiosk/bin/wallcal-kiosk-control) picks it up and does the switching (kiosk_control.py). A retained
one is ignored, as a replayed request would take the wall away from whoever is using it.
"""

import logging
import math
import threading
import time
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Protocol

import paho.mqtt.client as mqtt
from paho.mqtt.client import CallbackAPIVersion, ConnectFlags, DisconnectFlags, MQTTMessage
from paho.mqtt.properties import Properties
from paho.mqtt.reasoncodes import ReasonCode

from . import __version__, discovery, settings_entities, topics
from .button import GestureDetector
from .config import Config, PresenceInputConfig
from .fallback import HAND_BACK, SCREEN_OFF, SCREEN_ON, TAKE_OVER, WINDOW_OFF, WINDOW_ON, FallbackPolicy, Window
from .fusion import Evidence, EvidenceInput, PresenceFusion, SwitchInput
from .hardware import ButtonError, Hardware, LightError, PresenceError, PresenceInput, ScreenError
from .kiosk_control import default_request_path, write_request
from .light import LightReporter
from .mqtt_input import MqttPresenceInput
from .presence_record import PresenceRecorder
from .presence_report import DISTANCE_TYPES, PresenceReporter
from .presence_report import MIN_INTERVAL as PRESENCE_REPORT_INTERVAL
from .settings_service import SettingsService, SettingsSource
from .state import STATE_PATH, load_camera_switch, load_screen_schedule, save_camera_switch, save_screen_schedule

logger = logging.getLogger(__name__)

KEEPALIVE_SECONDS = 30
# How long a clean stop waits for "offline" to reach the broker before giving up.
OFFLINE_PUBLISH_TIMEOUT = 2.0
# How long a clean stop waits for the button's thread. It only ever waits for a deadline, so it ends at once.
BUTTON_STOP_TIMEOUT = 2.0
# The same for the presence worker.
PRESENCE_STOP_TIMEOUT = 2.0
# How long a clean stop waits for the light worker. It may be in the middle of a reading, which takes up to about half a
# second when the sensor changes range, and is otherwise waiting for the next one, which it is woken from at once.
LIGHT_STOP_TIMEOUT = 2.0
# The same for the fallback worker, which only ever waits for a deadline.
FALLBACK_STOP_TIMEOUT = 2.0
# How much of a bad payload is quoted in the log. It came from the network, so it isn't trusted to be short.
MAX_LOGGED_PAYLOAD = 32


class MqttClient(Protocol):
    """The part of paho's Client the agent uses, so tests can pass a fake."""

    on_connect: Any
    on_connect_fail: Any
    on_disconnect: Any
    on_message: Any

    def will_set(self, topic: str, payload: str | None = None, qos: int = 0, retain: bool = False) -> Any: ...
    def username_pw_set(self, username: str, password: str | None = None) -> Any: ...
    def tls_set(self) -> Any: ...
    def reconnect_delay_set(self, min_delay: int = 1, max_delay: int = 120) -> Any: ...
    def connect_async(self, host: str, port: int = 1883, keepalive: int = 60) -> Any: ...
    def loop_start(self) -> Any: ...
    def loop_stop(self) -> Any: ...
    def publish(self, topic: str, payload: str | None = None, qos: int = 0, retain: bool = False) -> Any: ...
    def subscribe(self, topic: str, qos: int = 0) -> Any: ...
    def disconnect(self) -> Any: ...


ClientFactory = Callable[[str], MqttClient]


def default_client_factory(client_id: str) -> MqttClient:
    """A real paho client. A persistent session isn't wanted: everything is republished on connect."""
    return mqtt.Client(callback_api_version=CallbackAPIVersion.VERSION2, client_id=client_id, clean_session=True)


class Agent:
    """Owns the MQTT connection for one display's Pi."""

    def __init__(
        self,
        config: Config,
        hardware: Hardware,
        client_factory: ClientFactory = default_client_factory,
        clock: Callable[[], float] = time.monotonic,
        screen_worker: bool = True,
        button_worker: bool = True,
        presence_worker: bool = True,
        light_worker: bool = True,
        fallback_worker: bool = True,
        state_path: str | None = None,
        presence_recorder: PresenceRecorder | None = None,
        wall_clock: Callable[[], datetime] | None = None,
        kiosk_control_path: Path | None = None,
        settings_source: SettingsSource | None = None,
        on_reload: Callable[[], None] | None = None,
    ) -> None:
        self._config = config
        self._hardware = hardware
        self._client_factory = client_factory
        self._clock = clock
        # The time of day, for `pi/connected_at`. `clock` is monotonic and says nothing about when.
        self._wall_clock = wall_clock if wall_clock is not None else (lambda: datetime.now(UTC))
        # Connections to the broker since the agent started. Every one after the first is a reconnect.
        self._connections = 0
        self._client: MqttClient | None = None
        self._connected = threading.Event()
        # Whether the current outage has been logged yet, so a broker that stays down doesn't fill the journal.
        self._failure_logged = False
        self._stopped = False

        # The camera switch. A camera is configured when presence is on and one of its inputs is a camera: only then is
        # there a switch to subscribe to and publish. `_camera_on` is the saved choice (loaded in `start`, before the
        # camera input starts). `_camera_lock` guards it and the save. `state_path` None means the default path, looked
        # up here and not in the signature, so that tests can point the default somewhere safe.
        self._state_path = STATE_PATH if state_path is None else state_path
        # The settings the app can change (issue 219, settings_service.py). `on_reload` is how a saved change restarts
        # the agent: the command line stops it and exits for Docker or systemd to start it again.
        self._settings = SettingsService(
            config, settings_source, self._state_path, __version__, self._publish_settings, on_reload
        )
        self._camera_configured = config.sensors.presence and any(
            item.type == "camera" for item in config.presence.inputs
        )
        self._camera_on = True
        self._camera_lock = threading.Lock()
        # Where a request to switch the Pi's screen between the kiosk and a console goes (see kiosk_control.py). None
        # means the default, looked up here for the same reason as `state_path`.
        self._kiosk_control_path = default_request_path() if kiosk_control_path is None else kiosk_control_path
        # The inputs that take the switch (the camera's `set_switch`), found when presence starts.
        self._switch_listeners: list[Any] = []
        # The inputs that are told until when the app ignores them (the camera's `set_ignored`).
        self._ignored_listeners: list[Any] = []
        # The camera inputs that take a picture for the motion mask (`request_snapshot`), by input id.
        self._snapshot_sources: dict[str, Any] = {}
        # The inputs that are told the fused presence (the camera's `note_presence`), found when presence starts.
        self._presence_listeners: list[Any] = []
        # The inputs that are told when the panel is switched (the camera's `note_screen`), found when presence starts.
        self._screen_listeners: list[Any] = []
        # A camera input with person detection on: only then is there a people count to publish and a sensor for it.
        self._people_configured = config.sensors.presence and any(
            item.type == "camera" and item.camera.person.enabled for item in config.presence.inputs
        )
        # A camera that estimates the room's light, for a Pi with no light sensor (the config allows only one source).
        self._camera_light_configured = (
            config.sensors.presence
            and not config.sensors.light
            and any(item.type == "camera" and item.camera_light is not None for item in config.presence.inputs)
        )

        # The panel. `_screen_cond` guards everything in this block, and wakes the worker thread when there is
        # something for it to do. The worker is what runs the screen commands; tests turn it off (`screen_worker`)
        # and call `run_screen_work` and `poll_screen` themselves, so they need no threads or sleeps.
        self._use_screen_worker = screen_worker
        self._screen_thread: threading.Thread | None = None
        self._screen_cond = threading.Condition()
        self._screen_stop = False
        # The newest request that hasn't been applied yet. A later request replaces an earlier one.
        self._screen_wanted: bool | None = None
        # Set when a WALL request is waiting: the monitor should be switched to the Pi's input, power untouched.
        self._screen_take_input = False
        # The power the panel is meant to be in: the newest on or off asked for. None until the first request. A WALL
        # request is skipped while this is off, because Active Source wakes some monitors.
        self._screen_power_wanted: bool | None = None
        # The last on or off the worker applied, to tell a switch from a repeat. Used by the worker only.
        self._screen_applied: bool | None = None
        # Whether the log has already said that this back end can't switch the input, so it is said once, not on
        # every request.
        self._screen_input_unsupported_logged = False
        # Set on each connect: the current panel state should be published.
        self._screen_announce = False
        # What was last published on this connection, so a poll only publishes a change.
        self._screen_published: bool | None = None
        # The last failure message for each kind of screen call, so a repeat is logged at debug, not warning.
        self._screen_failures: dict[str, str] = {}

        # The button. `_button_cond` guards the detector and the stop flag, and wakes the worker when an edge
        # arrives. Tests turn the worker off (`button_worker`), press the fake button, move their clock, and call
        # `run_button_work` themselves.
        self._use_button_worker = button_worker
        self._button_thread: threading.Thread | None = None
        self._button_cond = threading.Condition()
        self._button_stop = False
        # Only set while the button is open: it stays None when there is no button, or it could not be opened.
        self._detector: GestureDetector | None = None

        # Presence. `_presence_cond` guards the fusion, the stop flag and the confirmed state, and wakes the worker
        # when a reading changes its deadline. Tests turn the worker off (`presence_worker`), set the fake sensor,
        # move their clock and call `run_presence_work` themselves.
        self._use_presence_worker = presence_worker
        self._presence_thread: threading.Thread | None = None
        self._presence_cond = threading.Condition()
        self._presence_stop = False
        # Only set while a sensor is open: it stays None when there is none, or none could be opened.
        self._presence_fusion: PresenceFusion | None = None
        # When each message about presence may be published (presence_report.py). Guarded by `_presence_cond` too.
        self._presence_reporter: PresenceReporter | None = None
        # What the worker is sleeping until (the clock's time), or None when it is not asleep. Guarded by
        # `_presence_cond`. A reading compares it with when the reporter says something is due.
        self._presence_sleep_until: float | None = None
        # After a publish that failed, the report is not tried again before this time, so a broken client does not
        # make the worker spin. Guarded by `_presence_cond`.
        self._presence_retry_at = 0.0
        # The inputs that opened, with their settings, so a stop closes only those.
        self._presence_inputs: list[tuple[PresenceInputConfig, EvidenceInput]] = []
        # Where the presence evidence and the fused changes are written down (`--record-presence`), if anywhere. Its
        # calls that are about what the fusion saw are made under `_presence_cond`, in the order the fusion saw them, so
        # a replay of the file gets the same answers. It never raises, so it can't break the worker. The agent doesn't
        # close it: whoever opened it does. `_presence_recording` is set once its `start` record is written, so that a
        # `stop` record is only written for a segment that began.
        self._presence_recorder = presence_recorder
        self._presence_recording = False
        # The inputs that want the light sensor's readings (the camera's `note_lux`), found when presence starts.
        self._lux_listeners: list[Any] = []
        # The latest confirmed state, kept for the next connect. None until a reading has held.
        self._presence_state: bool | None = None
        # Whether every input had failed at the last tick, so the warning comes once and the recovery once.
        self._presence_failed = False
        # The mqtt inputs that opened, by id, and the inputs the fusion called stale at the last tick, so each is
        # logged once. The first is set before connecting and then only read; the second is the worker's own.
        self._mqtt_inputs: dict[str, MqttPresenceInput] = {}
        self._presence_stale: tuple[str, ...] = ()
        # Taken around reading `_presence_state` and publishing it, so an older state can never be published after
        # a newer one when a connect and a change happen together.
        self._presence_publish_lock = threading.Lock()

        # The light sensor. `_light_cond` guards the reporter and the stop flag, and wakes the worker when it is to
        # stop. Tests turn the worker off (`light_worker`), set the fake sensor, move their clock and call
        # `run_light_work` themselves.
        self._use_light_worker = light_worker
        self._light_thread: threading.Thread | None = None
        self._light_cond = threading.Condition()
        self._light_stop = False
        # Only set when there is a sensor: it stays None when `sensors.light` is off.
        self._light_reporter: LightReporter | None = None
        # The message of the last failed reading, so a repeat is logged at debug, not warning. None while it works.
        # Only the worker touches it.
        self._light_failure: str | None = None

        # The offline fallback. `_fallback_cond` guards the policy, the stop flag and whether the app is up, and wakes
        # the worker when an input changes its deadline. Tests turn the worker off (`fallback_worker`), move their
        # clock and call `run_fallback_work` themselves.
        self._use_fallback_worker = fallback_worker
        self._fallback_thread: threading.Thread | None = None
        self._fallback_cond = threading.Condition()
        self._fallback_stop = False
        # Only set when the fallback is in use: it stays None when it is switched off.
        self._fallback: FallbackPolicy | None = None
        # Whether the app is up: connected, and the last availability heard on this connection was "online".
        self._app_up = False
        # The newest valid pi/screen/set, applied again at the hand-back. An app that never went away (it was the
        # Pi that lost the broker) does not publish it again, and the fallback may have switched the panel since.
        self._latest_request: bool | None = None
        # The newest valid pi/screen/schedule payload, as saved, so a repeat (every reconnect replays it) is not saved
        # again.
        self._timetable_text: str | None = None
        # The newest valid pi/screen/route, so a repeat (every reconnect replays the retained one) is not warned about
        # again. Forgotten when the retained message is cleared.
        self._route: str | None = None

    def _topic(self, name: str) -> str:
        return topics.topic_for(self._config.display_id, name)

    def start(self) -> None:
        """Sets up the last will and starts connecting in the background. Returns at once, connected or not."""
        mqtt_config = self._config.mqtt
        client = self._client_factory(mqtt_config.client_id)
        client.on_connect = self._on_connect
        client.on_connect_fail = self._on_connect_fail
        client.on_disconnect = self._on_disconnect
        client.on_message = self._on_message

        # The will must be set before connecting: the broker only takes it as part of the CONNECT packet.
        client.will_set(self._topic(topics.AVAILABILITY), topics.OFFLINE, qos=1, retain=True)
        if mqtt_config.username is not None:
            client.username_pw_set(mqtt_config.username, mqtt_config.password)
        if mqtt_config.tls:
            client.tls_set()
        client.reconnect_delay_set(min_delay=1, max_delay=60)

        logger.info(
            "Connecting to MQTT broker %s:%d as %s%s",
            mqtt_config.host,
            mqtt_config.port,
            mqtt_config.client_id,
            " (TLS)" if mqtt_config.tls else "",
        )
        logger.info("Panel power back end: %s", self._config.screen.backend)
        # Before connecting: the fallback must be there for the first connect to subscribe to the app's availability,
        # or the agent would take over from an app that is there all along. It needs to know whether presence opened.
        # The camera switch is loaded first, because the camera input is given it before it starts.
        if self._camera_configured:
            self._camera_on = load_camera_switch(self._state_path)
            logger.info("Camera switch: %s", topics.camera_payload(self._camera_on))
        self._start_presence()
        self._start_fallback()
        client.connect_async(mqtt_config.host, mqtt_config.port, keepalive=KEEPALIVE_SECONDS)
        client.loop_start()
        self._client = client
        if self._use_screen_worker:
            self._screen_thread = threading.Thread(target=self._screen_loop, name="wallcal-screen", daemon=True)
            self._screen_thread.start()
        self._start_button()
        self._start_light()

    def run(self, stop: threading.Event, on_tick: Callable[[], None] | None = None, tick_seconds: float = 10.0) -> None:
        """Publishes the diagnostics every interval until `stop` is set.

        `on_tick`, if given, is called at once and then at least every `tick_seconds`, between the diagnostics. The
        command line uses it to write the heartbeat file. Without it the waits are the diagnostics interval alone."""
        interval = self._config.diagnostics_interval_seconds
        due = self._clock() + interval
        next_tick = math.inf
        if on_tick is not None:
            on_tick()
            next_tick = self._clock() + tick_seconds
        while not stop.wait(max(0.0, min(due, next_tick) - self._clock())):
            now = self._clock()
            if on_tick is not None and now >= next_tick:
                on_tick()
                next_tick = max(next_tick + tick_seconds, now)
            # Without a tick, every wake is the diagnostics, as the wait was for nothing else.
            if on_tick is None or now >= due:
                # Counting from the due time keeps the rhythm steady; if the Pi was suspended, don't fire a burst.
                due = max(due + interval, self._clock())
                if self._connected.is_set():
                    self.publish_diagnostics()

    @property
    def connected(self) -> bool:
        """Whether the agent is connected to the broker now."""
        return self._connected.is_set()

    def stop(self) -> None:
        """Says the Pi is offline, then disconnects. Safe to call more than once."""
        client = self._client
        if client is None or self._stopped:
            return
        self._stopped = True
        # Before disconnecting, so the workers can't publish into a closed connection. The panel is never left
        # half-set: a command already running finishes (or times out), and nothing new is started.
        self._stop_button()
        self._stop_presence()
        self._stop_light()
        self._stop_fallback()
        self._stop_screen_worker()
        if self._connected.is_set():
            # A clean disconnect doesn't send the will, so the offline state is published by hand.
            try:
                info = client.publish(self._topic(topics.AVAILABILITY), topics.OFFLINE, qos=1, retain=True)
                info.wait_for_publish(timeout=OFFLINE_PUBLISH_TIMEOUT)
            except (RuntimeError, ValueError) as error:
                logger.debug("Could not confirm the offline message was sent: %s", error)
        client.disconnect()
        client.loop_stop()
        self._connected.clear()
        logger.info("Disconnected from MQTT broker")

    def publish_diagnostics(self) -> None:
        """Publishes the uptime and, each if it can be read, the CPU temperature, the CPU, memory and disk usage, the
        disk speeds, the estimated power, the Wi-Fi signal and the Wi-Fi watchdog's work."""
        client = self._client
        if client is None:
            return
        system = self._hardware.system
        try:
            celsius = system.cpu_temperature()
            uptime = system.uptime_seconds()
        except (OSError, ValueError) as error:
            logger.warning("Could not read the Pi's diagnostics: %s", error)
            return
        # A missing temperature is left unpublished rather than sent as a made-up value.
        if celsius is not None:
            client.publish(
                self._topic(topics.CPU_TEMPERATURE), topics.cpu_temperature_payload(celsius), qos=1, retain=False
            )
        client.publish(self._topic(topics.UPTIME), topics.uptime_payload(uptime), qos=1, retain=False)
        # None when it can't be read, and for the first CPU and disk speed readings, which have nothing to count from.
        for name, percent in (
            (topics.CPU_USAGE, system.cpu_usage()),
            (topics.MEMORY_USAGE, system.memory_usage()),
            (topics.DISK_USAGE, system.disk_usage()),
        ):
            if percent is not None:
                client.publish(self._topic(name), topics.percentage_payload(percent), qos=1, retain=False)
        speed = system.disk_speed()
        if speed is not None:
            for name, rate in ((topics.DISK_READ, speed.read), (topics.DISK_WRITE, speed.write)):
                client.publish(self._topic(name), topics.data_rate_payload(rate), qos=1, retain=False)
        # None on a Pi without the power meter, and then nothing is published.
        watts = system.power_estimate()
        if watts is not None:
            client.publish(self._topic(topics.POWER_ESTIMATE), topics.power_payload(watts), qos=1, retain=False)
        # None on a Pi with no Wi-Fi (on Ethernet), and then nothing is published.
        try:
            signal = system.wifi_signal()
        except (OSError, ValueError) as error:
            logger.debug("Could not read the Wi-Fi signal: %s", error)
            signal = None
        if signal is not None and math.isfinite(signal):
            client.publish(self._topic(topics.WIFI_SIGNAL), topics.wifi_signal_payload(signal), qos=1, retain=False)
        # None on a Pi without the Wi-Fi watchdog, and then nothing is published.
        try:
            watchdog = system.wifi_watchdog()
        except (OSError, ValueError) as error:
            logger.debug("Could not read the Wi-Fi watchdog's state: %s", error)
            watchdog = None
        if watchdog is not None:
            client.publish(
                self._topic(topics.WIFI_WATCHDOG_ACTIONS),
                topics.wifi_watchdog_actions_payload(watchdog.actions),
                qos=1,
                retain=False,
            )
            client.publish(
                self._topic(topics.WIFI_WATCHDOG_LAST_ACTION),
                topics.wifi_watchdog_last_action_payload(watchdog.last_action),
                qos=1,
                retain=False,
            )
            # Empty while the Pi is on no Wi-Fi network, and then nothing is published, as for the signal.
            if watchdog.ssid:
                try:
                    ssid = topics.wifi_ssid_payload(watchdog.ssid)
                except ValueError as error:
                    logger.debug("Not publishing the Wi-Fi network's name: %s", error)
                else:
                    client.publish(self._topic(topics.WIFI_SSID), ssid, qos=1, retain=False)

    def publish_discovery(self) -> None:
        """Publishes every Home Assistant discovery config, retained."""
        client = self._client
        if client is None:
            return
        sensors = self._config.sensors
        # The configured inputs, not the ones that opened: an input that is there in the config but cannot be opened
        # shows as unknown in Home Assistant, and `_start_presence` makes the reporter from the same list.
        inputs = self._config.presence.effective_inputs()
        messages = discovery.discovery_messages(
            self._config.mqtt.discovery_prefix,
            self._config.display_id,
            __version__,
            self._config.diagnostics_interval_seconds,
            button=self._config.sensors.button,
            presence=self._config.sensors.presence,
            light=self._config.sensors.light or self._camera_light_configured,
            light_report_seconds=self._config.light.report_seconds,
            presence_inputs=[item.id for item in inputs] if sensors.presence and len(inputs) > 1 else (),
            presence_distance=sensors.presence and any(item.type in DISTANCE_TYPES for item in inputs),
            camera=self._camera_configured,
            people=self._people_configured,
            settings_editable=self._settings.editable,
            settings_camera=self._settings.camera_id(),
        )
        for message in messages:
            client.publish(message.topic, message.payload, qos=1, retain=True)

    def _on_connect(
        self,
        client: MqttClient,
        userdata: Any,
        flags: ConnectFlags,
        reason_code: ReasonCode,
        properties: Properties | None,
    ) -> None:
        if reason_code.is_failure:
            self._note_failure(f"MQTT broker refused the connection: {reason_code}")
            return

        self._failure_logged = False
        self._connected.set()
        logger.info("Connected to MQTT broker %s", self._config.mqtt.host)
        client.publish(self._topic(topics.AVAILABILITY), topics.ONLINE, qos=1, retain=True)
        if self._config.mqtt.discovery:
            self.publish_discovery()
            # Home Assistant says when it restarts, and then wants the configs again.
            client.subscribe(discovery.birth_topic(self._config.mqtt.discovery_prefix), qos=1)
        if self._fallback is not None:
            # Nothing has been heard on this connection yet, so the app is down until the retained message arrives.
            # Before the screen request, so the app's availability is known by the time its retained request arrives.
            self._feed_app(False)
            for name in topics.WATCHED:
                client.subscribe(self._topic(name), qos=1)
            # Retained, so the app's latest timetable arrives at once, even while the app is away.
            client.subscribe(self._topic(topics.SCREEN_SCHEDULE), qos=1)
        # Retained, so the last request arrives straight away: an agent that starts late still obeys it.
        client.subscribe(self._topic(topics.SCREEN_SET), qos=1)
        # Retained too. It only ever produces a warning, so it is subscribed to whatever the back end is.
        client.subscribe(self._topic(topics.SCREEN_ROUTE), qos=1)
        if self._camera_configured:
            # Not retained, so nothing arrives at once: the saved choice is the agent's own, and it publishes it below.
            client.subscribe(self._topic(topics.CAMERA_SET), qos=1)
            # Retained, so an agent that starts in the middle of the night closes the camera straight away.
            client.subscribe(self._topic(topics.CAMERA_IGNORED), qos=1)
            # Not retained: a request takes one picture, for the app that asked, while it waits.
            client.subscribe(self._topic(topics.CAMERA_SNAPSHOT_GET), qos=1)
        # Not retained, so nothing arrives at once. Subscribed to on every Pi: one without the kiosk's control logs why
        # a request did nothing, which says more than silence would.
        client.subscribe(self._topic(topics.KIOSK_SET), qos=1)
        # Not retained either: a request is answered once, by the agent that is there when it is sent.
        client.subscribe(self._topic(topics.SETTINGS_SET), qos=1)
        client.subscribe(self._topic(topics.AGENT_RESTART), qos=1)
        # Home Assistant's settings entities (settings_entities.py), subscribed to on every Pi like the requests above:
        # one that can't change its settings says why on pi/settings/result.
        for name in settings_entities.ENTITIES:
            client.subscribe(self._topic(name.topic), qos=1)
        # Each topic once, even when two inputs read different fields of it. The inputs are failed until a message
        # arrives, and a retained one arrives at once.
        for topic in dict.fromkeys(source.topic for source in self._mqtt_inputs.values()):
            client.subscribe(topic, qos=1)
        self._publish_connection()
        self.publish_diagnostics()
        self._publish_screen_backend()
        self._publish_settings_state()
        self._announce_on_connect()
        self._restart_light_reports()
        self._restart_presence_reports()
        # Last, so everything else is there when a subscriber sees the retained state. The inputs' own states and the
        # detail go just before it, for the same reason.
        self._publish_presence_reports(self._clock())
        self._publish_presence()
        self._publish_camera_state()

    def _publish_settings(self, name: str, payload: str, retain: bool) -> None:
        client = self._client
        if client is None:
            return
        try:
            client.publish(self._topic(name), payload, qos=1, retain=retain)
        except (RuntimeError, ValueError) as error:
            logger.debug("Could not publish %s: %s", name, error)

    def _publish_settings_state(self) -> None:
        try:
            self._settings.publish_state()
        except Exception:
            logger.exception("Could not publish the settings' state")

    def _publish_connection(self) -> None:
        """Says when this connection was made and how many times the agent has connected again since it started."""
        client = self._client
        if client is None:
            return
        self._connections += 1
        client.publish(
            self._topic(topics.CONNECTED_AT), topics.connected_at_payload(self._wall_clock()), qos=1, retain=True
        )
        client.publish(
            self._topic(topics.RECONNECTS), topics.reconnects_payload(self._connections - 1), qos=1, retain=True
        )

    def _on_connect_fail(self, client: MqttClient, userdata: Any) -> None:
        """paho couldn't reach the broker at all (nothing listening, no route). It keeps retrying."""
        self._note_failure(f"Could not reach MQTT broker {self._config.mqtt.host}:{self._config.mqtt.port}")
        self._feed_app(False)

    def _on_disconnect(
        self,
        client: MqttClient,
        userdata: Any,
        flags: DisconnectFlags,
        reason_code: ReasonCode,
        properties: Properties | None,
    ) -> None:
        # Only the first report of an outage: a broker that stays away is reported by _note_failure from then on.
        if self._connected.is_set():
            self._connected.clear()
            if not self._stopped:
                logger.info("Lost the MQTT connection (%s). Reconnecting in the background.", reason_code)
            self._failure_logged = True
        # Without the broker there is no way to hear the app. Repeats are fine: down stays dated from the first.
        self._feed_app(False)
        self._forget_mqtt_inputs()

    def _on_message(self, client: MqttClient, userdata: Any, message: MQTTMessage) -> None:
        text = message.payload.decode("utf-8", errors="replace")
        if message.topic == self._topic(topics.SCREEN_SET):
            self._on_screen_request(message.topic, text, message.retain)
        elif message.topic == self._topic(topics.SCREEN_ROUTE):
            self._on_screen_route(message.topic, text)
        elif self._camera_configured and message.topic == self._topic(topics.CAMERA_SET):
            self._on_camera_request(message.topic, text, message.retain)
        elif self._camera_configured and message.topic == self._topic(topics.CAMERA_IGNORED):
            self._on_camera_ignored(message.topic, text)
        elif self._camera_configured and message.topic == self._topic(topics.CAMERA_SNAPSHOT_GET):
            self._on_snapshot_request(message.topic, text, message.retain)
        elif message.topic == self._topic(topics.KIOSK_SET):
            self._on_kiosk_request(message.topic, text, message.retain)
        elif message.topic == self._topic(topics.SETTINGS_SET):
            self._on_settings_message(self._settings.handle_set, message)
        elif message.topic == self._topic(topics.AGENT_RESTART):
            self._on_settings_message(self._settings.handle_restart, message)
        elif message.topic in {self._topic(entity.topic) for entity in settings_entities.ENTITIES}:
            short = message.topic.removeprefix(self._topic(""))
            self._on_settings_message(
                lambda payload: self._settings.handle_entity(short, payload.decode("utf-8", errors="replace")), message
            )
        elif self._fallback is not None and message.topic == self._topic(topics.SCREEN_SCHEDULE):
            self._on_screen_schedule(message.topic, text)
        elif message.topic in {self._topic(name) for name in topics.WATCHED}:
            self._on_app_availability(message.topic, text)
        elif (
            message.topic == discovery.birth_topic(self._config.mqtt.discovery_prefix)
            and text == discovery.BIRTH_ONLINE
        ):
            logger.info("Home Assistant has started; publishing discovery again")
            self.publish_discovery()
        else:
            for source in self._mqtt_inputs.values():
                if source.topic == message.topic:
                    source.handle(message.payload)

    def _on_settings_message(self, handler: Callable[[bytes], None], message: MQTTMessage) -> None:
        if message.retain:
            # Someone published a request retained, which would act again at every connect: it is old news.
            logger.warning(
                "Ignored a retained message on %s: a request is acted on only when it is sent", message.topic
            )
            return
        try:
            handler(bytes(message.payload))
        except Exception:
            logger.exception("Could not handle the message on %s", message.topic)

    def _forget_mqtt_inputs(self) -> None:
        """The broker is lost, so the mqtt inputs can't be heard: they fail now, and come back with a good message.

        Otherwise a sensor that last said "someone is there" would hold the screen on until its `stale_after_s`, or for
        ever. Runs on paho's thread, so it only tells the fusion and wakes the worker."""
        if not self._mqtt_inputs:
            return
        with self._presence_cond:
            fusion = self._presence_fusion
            if fusion is None or self._presence_stop:
                return
            now = self._clock()
            for input_id in self._mqtt_inputs:
                fusion.forget(input_id, now)
                if self._presence_recorder is not None:
                    self._presence_recorder.forget(input_id, now)
            self._presence_cond.notify_all()

    def _on_app_availability(self, topic: str, text: str) -> None:
        """Runs on paho's thread. Only "online" means the app is up: anything else is down, and a bad one is logged."""
        up = topics.parse_availability_payload(text)
        if up is None and text != "":
            shown = text if len(text) <= MAX_LOGGED_PAYLOAD else text[:MAX_LOGGED_PAYLOAD] + "..."
            logger.warning('Ignoring %s: expected "online" or "offline", got %r', topic, shown)
        self._feed_app(bool(up))

    def _publish_screen_backend(self) -> None:
        """Publishes the screen back end, retained, so the app can tell whether it and `cec` would both switch power."""
        client = self._client
        if client is None or not self._connected.is_set():
            return
        payload = topics.screen_backend_payload(self._config.screen.backend)
        client.publish(self._topic(topics.SCREEN_BACKEND), payload, qos=1, retain=True)

    def _on_screen_route(self, topic: str, text: str) -> None:
        """Runs on paho's thread. Warns, once per change, when the app says Home Assistant switches the monitor's power
        and the `cec` back end does too. Changes nothing else: a bad payload is logged and ignored, and an empty one
        (a cleared retained message) forgets what was said."""
        route = topics.parse_route_payload(text)
        if route is None:
            if text == "":
                self._route = None
            else:
                shown = text if len(text) <= MAX_LOGGED_PAYLOAD else text[:MAX_LOGGED_PAYLOAD] + "..."
                logger.warning('Ignoring %s: expected "agent" or "homeassistant", got %r', topic, shown)
            return
        if route == self._route:
            return
        self._route = route
        if route == topics.ROUTE_HOME_ASSISTANT and self._config.screen.backend == "cec":
            logger.warning(
                "The app says Home Assistant switches the monitor's power (monitor.power), and screen.backend: cec "
                "does too. Turn one off: set screen.backend: black here, or monitor.power: false in the app's config"
            )

    def _on_screen_request(self, topic: str, text: str, retained: bool = False) -> None:
        """Runs on paho's thread, so it only passes the request on."""
        if text == "":
            # Someone cleared the retained request. There is nothing to do, and nothing wrong.
            return
        if topics.is_screen_wall_payload(text):
            # Show the wall. It is about the input, not the power, so it is not the latest on or off (the hand-back
            # would apply it as one), it is not "someone turned the screen on" for the fallback, and the panel's
            # power is left alone.
            if retained:
                # The app sends it without retain, so a retained one is a stale copy. The broker would replay it on
                # every reconnect and switch the monitor away from whatever someone is watching.
                logger.info("Ignoring the retained WALL on %s", topic)
                return
            self._request_input()
            return
        wanted = topics.parse_screen_payload(text)
        if wanted is None:
            shown = text if len(text) <= MAX_LOGGED_PAYLOAD else text[:MAX_LOGGED_PAYLOAD] + "..."
            logger.warning('Ignoring %s: expected "on", "off" or "WALL", got %r', topic, shown)
            return
        with self._fallback_cond:
            # Kept for the hand-back, ignored or not: it is the newest word on what the panel should be.
            self._latest_request = wanted
        if retained and self._fallback_in_charge():
            # The app's last word from before it went away. The broker replays it on every reconnect, so obeying it
            # would undo what the fallback has just done. It is applied at the hand-back instead.
            logger.info("Ignoring the retained pi/screen/set while the app is away")
            return
        if wanted and not retained:
            self._feed_screen_turned_on()
        self._request_panel(wanted)

    def _on_kiosk_request(self, topic: str, text: str, retained: bool) -> None:
        """Runs on paho's thread. Hands a request to switch the Pi's screen between the kiosk and a console to the
        kiosk's control on the host. Writing the small file in RAM takes a moment, which is fine."""
        if text == "":
            return
        if retained:
            # Not meant to be retained (the contract says so). A replayed one would take the wall away from whoever is
            # using it, or close a console someone is typing at, every time the agent connects.
            logger.info("Ignoring the retained pi/kiosk/set")
            return
        mode = topics.parse_kiosk_payload(text)
        if mode is None:
            shown = text if len(text) <= MAX_LOGGED_PAYLOAD else text[:MAX_LOGGED_PAYLOAD] + "..."
            logger.warning('Ignoring %s: expected "console" or "kiosk", got %r', topic, shown)
            return
        try:
            write_request(self._kiosk_control_path, mode)
        except OSError as error:
            logger.warning(
                "Could not ask the kiosk's control for the %s (%s). Is it installed? kiosk/setup.sh installs it",
                mode,
                error,
            )
            return
        logger.info("Asked the kiosk's control for the %s", mode)

    def _on_camera_request(self, topic: str, text: str, retained: bool) -> None:
        """Runs on paho's thread. Saves a changed switch, tells the camera input, and publishes the state again.

        Nothing here waits on the camera: `set_switch` only notes the wish, and the input does the socket work on its
        own thread. Writing the small file takes a moment, which is fine.
        """
        if text == "":
            # Someone cleared a retained request, or sent nothing. Nothing to do, and nothing wrong.
            return
        if retained:
            # Not meant to be retained (the contract says so), and a retained one is what an old request looks like when
            # the broker replays it. Obeying it would undo what someone chose at the wall since.
            logger.info("Ignoring the retained pi/camera/set")
            return
        wanted = topics.parse_camera_payload(text)
        if wanted is None:
            shown = text if len(text) <= MAX_LOGGED_PAYLOAD else text[:MAX_LOGGED_PAYLOAD] + "..."
            logger.warning('Ignoring %s: expected "ON" or "OFF", got %r', topic, shown)
            return
        with self._camera_lock:
            changed = wanted != self._camera_on
            self._camera_on = wanted
            if changed:
                try:
                    save_camera_switch(self._state_path, wanted)
                except OSError as error:
                    logger.warning(
                        "Could not save the camera switch to %s (%s); it applies until the agent restarts",
                        self._state_path,
                        error,
                    )
        if changed:
            logger.info("Camera switched %s from MQTT", "on" if wanted else "off")
            for source in self._switch_listeners:
                try:
                    source.set_switch(wanted)
                except Exception:
                    logger.exception("Camera input failed to take the switch")
        # Always, so a switch in Home Assistant that was already in this position is confirmed all the same.
        self._publish_camera_state()

    def _on_camera_ignored(self, topic: str, text: str) -> None:
        """Runs on paho's thread. Tells the camera input until when the app ignores it, which it only notes. A bad
        payload is logged and changes nothing; an empty one (the retained message cleared) is "not ignored"."""
        ignored = topics.CameraIgnored() if text == "" else topics.parse_camera_ignored_payload(text)
        if ignored is None:
            shown = text if len(text) <= MAX_LOGGED_PAYLOAD else text[:MAX_LOGGED_PAYLOAD] + "..."
            logger.warning("Ignoring %s: not a payload the contract allows: %r", topic, shown)
            return
        for source in self._ignored_listeners:
            try:
                source.set_ignored(ignored)
            except Exception:
                logger.exception("Camera input failed to take until when it is ignored")

    def _on_snapshot_request(self, topic: str, text: str, retained: bool) -> None:
        """Runs on paho's thread. Asks a camera input for one picture for the motion mask, and publishes the answer
        when it comes (on the input's thread). The picture goes out once, not retained, and is kept nowhere."""
        if text == "" or retained:
            # A retained request is an old one replayed: taking a picture for it would be one nobody asked for now.
            if retained:
                logger.info("Ignoring the retained pi/camera/snapshot/get")
            return
        request = topics.parse_snapshot_request(text)
        if request is None:
            shown = text if len(text) <= MAX_LOGGED_PAYLOAD else text[:MAX_LOGGED_PAYLOAD] + "..."
            logger.warning('Ignoring %s: expected {"request_id": ...}, got %r', topic, shown)
            return
        sources = self._snapshot_sources
        input_id = request.input if request.input is not None else next(iter(sources), None)
        source = sources.get(input_id) if input_id is not None else None
        if source is None:
            why = "no camera input is running" if not sources else f"there is no camera input {request.input!r}"
            self._publish_snapshot(topics.snapshot_payload(request.request_id, request.input, None, None, None, why))
            return
        logger.info("Taking a snapshot on camera input %s for the settings page", input_id)

        def done(snapshot: Any) -> None:
            self._publish_snapshot(
                topics.snapshot_payload(
                    request.request_id, input_id, snapshot.jpeg, snapshot.width, snapshot.height, snapshot.error
                )
            )

        try:
            source.request_snapshot(done)
        except Exception:
            logger.exception("Camera input failed to take the snapshot request")
            self._publish_snapshot(
                topics.snapshot_payload(request.request_id, input_id, None, None, None, "the camera input failed")
            )

    def _publish_snapshot(self, payload: str) -> None:
        """Publishes a snapshot answer, not retained, when the broker is there. Never logged: it is a picture."""
        client = self._client
        if client is None or not self._connected.is_set():
            return
        client.publish(self._topic(topics.CAMERA_SNAPSHOT), payload, qos=1, retain=False)

    def _publish_camera_state(self) -> None:
        """Publishes the camera switch, retained, when there is a camera and the broker is there."""
        client = self._client
        if client is None or not self._camera_configured or not self._connected.is_set():
            return
        with self._camera_lock:
            payload = topics.camera_payload(self._camera_on)
        client.publish(self._topic(topics.CAMERA_STATE), payload, qos=1, retain=True)

    def _request_panel(self, on: bool) -> None:
        """Notes what the panel should be, for the screen worker to apply. The newest request wins."""
        # A repeat (the broker replays the retained request at every reconnect) switches nothing.
        if self._screen_power_wanted != on:
            # At once, not when the worker gets to it: the display page goes black, or lights up, at the same moment.
            self._note_screen_switch()
        with self._screen_cond:
            self._screen_wanted = on
            self._screen_power_wanted = on
            self._screen_cond.notify_all()

    def _note_screen_switch(self) -> None:
        """Tells the camera that the panel's light is changing, so it doesn't take that for someone moving. It only
        notes it, but it must not stop the panel from being switched, whatever it does."""
        for source in self._screen_listeners:
            try:
                source.note_screen()
            except Exception:
                logger.exception("A presence input failed to take the screen's switch")

    def _request_input(self) -> None:
        """Notes that the monitor should be switched to the Pi's input, for the screen worker to do."""
        with self._screen_cond:
            self._screen_take_input = True
            self._screen_cond.notify_all()

    def _announce_on_connect(self) -> None:
        """Asks the worker to publish the panel's state, and forgets what was published on the last connection."""
        with self._screen_cond:
            self._screen_published = None
            self._screen_announce = True
            self._screen_cond.notify_all()

    def run_screen_work(self) -> None:
        """Does what the screen needs: applies the newest request, switches the input, or publishes the state after a
        connect.

        The worker thread calls this. If a request comes in while one is being applied, the newer one replaces any
        in between and is applied once the current one is done, so on, off, on in a burst ends with the panel on
        and the middle off is skipped. A request to show the wall (WALL) is done after the power, so one that arrives
        with an `on` is folded into it when the `on` already takes the input, and one that arrives with an `off` or
        while the panel is meant to be off is skipped. Without the worker (`screen_worker=False`) tests call it
        themselves.
        """
        while True:
            with self._screen_cond:
                if self._screen_stop:
                    return
                wanted, self._screen_wanted = self._screen_wanted, None
                take_input, self._screen_take_input = self._screen_take_input, False
                announce, self._screen_announce = self._screen_announce, False
                panel_meant_on = self._screen_power_wanted is not False
            took_input = False
            if wanted is not None:
                # Applying publishes the state too, which is all an announcement would do.
                took_input = self._apply_screen(wanted)
            if take_input:
                if not panel_meant_on:
                    logger.info("Not showing the wall: the panel is meant to be off, and the next on takes the input")
                elif not took_input:
                    self._take_screen_input()
            if wanted is None and announce:
                self._publish_read_screen_state(only_changes=False)
            elif wanted is None and not take_input:
                return

    def poll_screen(self) -> None:
        """Reads the panel again, and publishes its state if it is not what was last published on this connection."""
        if self._connected.is_set():
            self._publish_read_screen_state(only_changes=True)

    def _apply_screen(self, on: bool) -> bool:
        """Turns the panel on or off, and publishes its state. Returns whether it also switched the monitor to the
        Pi's input (only an `on` with the cec back end and `screen.cec.take_input` does)."""
        word = "on" if on else "off"
        logger.info("Turning the panel %s", word)
        succeeded = False
        took_input = False
        try:
            self._hardware.screen.set_power(on)
            succeeded = True
            self._screen_failures.pop("set", None)
        except ScreenError as error:
            self._note_screen_failure("set", f"Could not turn the panel {word}: {error}")
        screen_config = self._config.screen
        if on and succeeded and screen_config.backend == "cec" and screen_config.cec.take_input:
            # The monitor may have been on one of its own apps or a cast when it was last on. Turning it on does
            # not bring it back to the Pi by itself, so say that the Pi is the active source. This is also what the
            # offline fallback's "someone is there" goes through. A failure here is not a failure to turn it on.
            took_input = self._take_screen_input()
        if on != self._screen_applied:
            # Again now that it is done, as the commands can take seconds and the panel only changes at the end.
            self._screen_applied = on
            self._note_screen_switch()
        if self._screen_stopping():
            return took_input
        state = self._read_screen()
        if state is None and succeeded:
            # Some panels can't be asked. The command worked, so the request is the best answer there is.
            state = on
        if state is not None:
            self._publish_screen_state(state)
        return took_input

    def _take_screen_input(self) -> bool:
        """Switches the monitor to the Pi's input. Returns whether the request was sent. A back end that can't do it
        is said so once, and a failure is logged like the other screen failures, as kind "input"."""
        screen = self._hardware.screen
        logger.info("Making the Pi the monitor's active source")
        try:
            supported = screen.take_input()
        except ScreenError as error:
            self._note_screen_failure("input", f"Could not switch the monitor to the Pi's input: {error}")
            return False
        self._screen_failures.pop("input", None)
        if not supported and not self._screen_input_unsupported_logged:
            self._screen_input_unsupported_logged = True
            logger.info(
                "The %s back end can't switch the monitor's input; screen.backend: cec can", self._config.screen.backend
            )
        return supported

    def _publish_read_screen_state(self, only_changes: bool) -> None:
        state = self._read_screen()
        if state is None:
            return
        if only_changes and state == self._screen_published:
            return
        self._publish_screen_state(state)

    def _read_screen(self) -> bool | None:
        """The panel's state, or None if it can't be told or the check failed."""
        try:
            state = self._hardware.screen.read_power()
        except ScreenError as error:
            self._note_screen_failure("read", f"Could not read the panel's power state: {error}")
            return None
        self._screen_failures.pop("read", None)
        return state

    def _publish_screen_state(self, on: bool) -> None:
        client = self._client
        if client is None or self._screen_stopping() or not self._connected.is_set():
            return
        try:
            client.publish(self._topic(topics.SCREEN_STATE), topics.screen_payload(on), qos=1, retain=True)
        except (RuntimeError, ValueError) as error:
            logger.debug("Could not publish the panel state: %s", error)
            return
        with self._screen_cond:
            self._screen_published = on

    def _note_screen_failure(self, kind: str, text: str) -> None:
        """Warns about a failure, but only the first of a run of identical ones: a panel that stays unreachable
        would otherwise fill the journal every poll. No traceback: the message says what is wrong."""
        if self._screen_failures.get(kind) == text:
            logger.debug("%s", text)
        else:
            self._screen_failures[kind] = text
            logger.warning("%s", text)

    def _screen_stopping(self) -> bool:
        with self._screen_cond:
            return self._screen_stop

    def _screen_loop(self) -> None:
        """The worker thread: sleeps until there is work or a poll is due, and stops when asked."""
        poll = self._config.screen.poll_seconds
        next_poll = self._clock() + poll
        while True:
            with self._screen_cond:
                while (
                    not self._screen_stop
                    and self._screen_wanted is None
                    and not self._screen_take_input
                    and not self._screen_announce
                ):
                    if poll == 0:
                        self._screen_cond.wait()
                        continue
                    remaining = next_poll - self._clock()
                    if remaining <= 0:
                        break
                    self._screen_cond.wait(remaining)
                if self._screen_stop:
                    return
            self.run_screen_work()
            if poll and self._clock() >= next_poll:
                self.poll_screen()
                next_poll = self._clock() + poll

    def _stop_screen_worker(self) -> None:
        """Tells the worker to stop and waits for it, but not past the time one command is allowed to take."""
        with self._screen_cond:
            self._screen_stop = True
            self._screen_cond.notify_all()
        thread = self._screen_thread
        if thread is None:
            return
        thread.join(timeout=self._config.screen.command_timeout_seconds)
        if thread.is_alive():
            logger.warning("A panel command is still running; stopping without waiting for it")

    def _start_button(self) -> None:
        """Opens the button, if there is one, and starts the thread that watches its deadlines.

        A button that can't be opened (the pin is busy, the service user has no GPIO access) is a warning, not a
        reason to stop: the rest of the agent still works, and exiting would only have systemd restart it every
        five seconds.
        """
        button = self._hardware.button
        if button is None:
            return
        settings = self._config.button
        detector = GestureDetector(
            bounce=settings.bounce_ms / 1000,
            double_press=settings.double_press_ms / 1000,
            long_press=settings.long_press_ms / 1000,
        )
        self._detector = detector
        try:
            button.start(self._on_button_change)
        except ButtonError as error:
            self._detector = None
            logger.warning("Could not open the button on GPIO%d: %s; carrying on without it", settings.pin, error)
            return
        logger.info("Watching the button on GPIO%d", settings.pin)
        if self._use_button_worker:
            self._button_thread = threading.Thread(target=self._button_loop, name="wallcal-button", daemon=True)
            self._button_thread.start()

    def _on_button_change(self, pressed: bool) -> None:
        """Runs on the GPIO library's thread, so it only passes the edge on."""
        with self._button_cond:
            detector = self._detector
            if detector is None or self._button_stop:
                return
            # Stamped under the lock so edges reach the detector in the order they happened.
            detector.edge(pressed, self._clock())
            self._button_cond.notify_all()

    def run_button_work(self, now: float | None = None) -> None:
        """Publishes the gestures that are due by `now` (by default, the clock's time now).

        The worker thread calls this when a deadline arrives or an edge comes in. Without the worker
        (`button_worker=False`) tests call it themselves, with the time they want.
        """
        with self._button_cond:
            detector = self._detector
            if detector is None or self._button_stop:
                return
            gestures = detector.tick(self._clock() if now is None else now)
        for gesture in gestures:
            self._publish_gesture(gesture)

    def _publish_gesture(self, gesture: str) -> None:
        logger.info("Button: %s press", gesture)
        client = self._client
        if client is None or not self._connected.is_set():
            logger.debug("Dropped the %s press: not connected to the broker", gesture)
            return
        try:
            # Not retained: a press is something that happened, not something that is true until it changes.
            client.publish(self._topic(topics.BUTTON), topics.button_payload(gesture), qos=1, retain=False)
        except (RuntimeError, ValueError) as error:
            logger.debug("Could not publish the %s press: %s", gesture, error)

    def _button_loop(self) -> None:
        """The worker thread: sleeps until the detector's next deadline or a new edge, and stops when asked."""
        while True:
            with self._button_cond:
                while not self._button_stop:
                    detector = self._detector
                    deadline = detector.next_deadline() if detector is not None else None
                    if deadline is None:
                        self._button_cond.wait()
                        continue
                    remaining = deadline - self._clock()
                    if remaining <= 0:
                        break
                    self._button_cond.wait(remaining)
                if self._button_stop:
                    return
            self.run_button_work()

    def _stop_button(self) -> None:
        """Stops the worker, then closes the input, so nothing more is heard from it."""
        with self._button_cond:
            self._button_stop = True
            self._button_cond.notify_all()
        thread = self._button_thread
        if thread is not None:
            thread.join(timeout=BUTTON_STOP_TIMEOUT)
        button = self._hardware.button
        if button is not None and self._detector is not None:
            button.close()

    def _start_presence(self) -> None:
        """Opens the presence sensors, if there are any, and starts the thread that watches their deadlines.

        A sensor that can't be opened (the pin is busy, no access to the GPIO or the serial port) is a warning and
        not a reason to stop, for the reason the button's isn't. With several, the ones that open carry on without it.
        """
        settings = self._config.presence
        legacy = not settings.inputs
        wanted: list[tuple[PresenceInputConfig, PresenceInput | EvidenceInput]] = []
        if legacy:
            sensor = self._hardware.presence
            wanted = [(settings.effective_inputs()[0], sensor)] if sensor is not None else []
        else:
            for item in settings.inputs:
                if item.type == "mqtt":
                    # No hardware to open, so it is built here. Like every sensor it is off with `sensors.presence`.
                    if self._config.sensors.presence:
                        wanted.append((item, self._build_mqtt_input(item)))
                elif item.id in self._hardware.presence_inputs:
                    wanted.append((item, self._hardware.presence_inputs[item.id]))
        if not wanted:
            if self._presence_recorder is not None:
                logger.warning("Not recording presence: there is no presence input to record")
            return
        # Made before any sensor is started, because a sensor reports the level it finds from inside `start`.
        inputs = [item.fusion_input() for item, _ in wanted]
        fusion = PresenceFusion(inputs, settings.fusion.fusion_settings())
        # From the configured inputs, like the discovery configs, so that an input that does not open (and so stays
        # unknown in the fusion) is still reported.
        configured = settings.effective_inputs()
        reporter = PresenceReporter(
            distance_report_m=settings.distance_report_m,
            report_inputs=len(configured) > 1,
            report_distance=any(item.type in DISTANCE_TYPES for item in configured),
            report_people=self._people_configured,
        )
        with self._presence_cond:
            self._presence_fusion = fusion
            self._presence_reporter = reporter
            # Also before any sensor is started, for the same reason: the recording has to say what the inputs and the
            # fusion were set to before the first reading is written, and a replay reads that to know. It is the same
            # inputs and settings the fusion above was made from, so a replay "as recorded" is the fusion that ran.
            if self._presence_recorder is not None:
                self._presence_recorder.start(inputs, settings.fusion.fusion_settings(), self._clock())
                self._presence_recording = True
        opened: list[tuple[PresenceInputConfig, EvidenceInput]] = []
        for item, hardware_input in wanted:
            # An input that already hands in evidence (the LD2420) is used as it is. A bare yes or no is wrapped.
            source = (
                hardware_input
                if isinstance(hardware_input, EvidenceInput)
                else SwitchInput(hardware_input, self._clock)
            )
            # Before it starts, like the switch below, so that its first estimate has somewhere to go.
            lux_listener = getattr(source, "set_lux_listener", None)
            if callable(lux_listener) and getattr(source, "estimates_light", False) and self._camera_light_configured:
                lux_listener(self._on_camera_lux)
            # Before it starts, so a camera that is switched off never opens even for a moment.
            switch = getattr(source, "set_switch", None)
            if callable(switch):
                switch(self._camera_on)
            # The same for the fused presence, which is what it has so far (nothing, unless this is a restart).
            noter = getattr(source, "note_presence", None)
            if callable(noter):
                with self._presence_cond:
                    present = self._presence_state
                noter(present)
            try:
                source.start(lambda evidence, input_id=item.id: self._on_presence_evidence(input_id, evidence))
            except PresenceError as error:
                if legacy:
                    logger.warning(
                        "Could not open the presence sensor on %s: %s; carrying on without it", item.where(), error
                    )
                else:
                    logger.warning(
                        "Could not open presence input %s on %s: %s; carrying on without it",
                        item.id,
                        item.where(),
                        error,
                    )
                continue
            opened.append((item, source))
            if legacy:
                logger.info("Watching presence on %s", item.where())
            else:
                logger.info("Watching presence input %s on %s", item.id, item.where())
        if not opened:
            with self._presence_cond:
                self._presence_fusion = None
                self._presence_reporter = None
            return
        self._presence_inputs = opened
        self._lux_listeners = [source for _, source in opened if callable(getattr(source, "note_lux", None))]
        self._switch_listeners = [source for _, source in opened if callable(getattr(source, "set_switch", None))]
        self._ignored_listeners = [source for _, source in opened if callable(getattr(source, "set_ignored", None))]
        self._presence_listeners = [source for _, source in opened if callable(getattr(source, "note_presence", None))]
        self._screen_listeners = [source for _, source in opened if callable(getattr(source, "note_screen", None))]
        self._snapshot_sources = {
            item.id: source for item, source in opened if callable(getattr(source, "request_snapshot", None))
        }
        self._mqtt_inputs = {item.id: source for item, source in opened if isinstance(source, MqttPresenceInput)}
        if len(opened) > 1:
            joined = {"any": "any of", "confirm": "confirm with", "score": "score of"}[fusion.mode]
            logger.info("Presence: %s %d inputs", joined, len(opened))
        if self._use_presence_worker:
            self._presence_thread = threading.Thread(target=self._presence_loop, name="wallcal-presence", daemon=True)
            self._presence_thread.start()

    def _build_mqtt_input(self, item: PresenceInputConfig) -> MqttPresenceInput:
        wiring = item.mqtt
        return MqttPresenceInput(item.id, wiring.topic, wiring.json_path, wiring.on, wiring.off, self._clock)

    def _on_presence_evidence(self, input_id: str, evidence: Evidence) -> None:
        """Runs on a sensor's thread (the GPIO library's, or the serial reader's), so it only passes the reading on.

        The serial reader reports ten times a second, so the worker is only woken when the reading changes what it
        is waiting for."""
        with self._presence_cond:
            fusion = self._presence_fusion
            if fusion is None or self._presence_stop:
                return
            before = fusion.next_deadline()
            # Stamped by the input before it takes the lock, so a reading that waited here still counts from when it
            # happened.
            fusion.update(input_id, evidence)
            # Under the same lock as the update, so the file has the readings in the order the fusion took them.
            if self._presence_recorder is not None:
                self._presence_recorder.evidence(input_id, evidence)
            if fusion.next_deadline() != before or self._report_due_sooner(fusion):
                self._presence_cond.notify_all()

    def _report_due_sooner(self, fusion: PresenceFusion) -> bool:
        """Whether the reporter has something due before the time the worker is sleeping until. Under the lock.

        A change of the distance alone does not move the fusion's deadline, and nor does a change of what an input
        reports (a new `pi/presence/<id>`), so this is the other reason to wake the worker. Not while disconnected:
        nothing can be published, and a connect wakes the worker itself.
        """
        reporter = self._presence_reporter
        sleeping = self._presence_sleep_until
        if reporter is None or sleeping is None or not self._connected.is_set():
            return False
        return self._report_deadline(fusion, reporter) < sleeping

    def _report_deadline(self, fusion: PresenceFusion, reporter: PresenceReporter) -> float:
        """When the reporter wants the worker, never before a failed publish may be tried again. Under the lock."""
        now = self._clock()
        return max(reporter.next_due(fusion.snapshot(), now), self._presence_retry_at)

    def _restart_presence_reports(self) -> None:
        """A connect: everything about presence that is current is due again, and the worker is told."""
        with self._presence_cond:
            reporter = self._presence_reporter
            if reporter is None:
                return
            reporter.reset()
            self._presence_retry_at = 0.0
            self._presence_cond.notify_all()

    def _on_presence_reading(self, present: bool) -> None:
        """A bare yes or no from the first input, stamped with the clock now."""
        fusion = self._presence_fusion
        if fusion is None:
            return
        evidence = Evidence(present=present, confidence=1.0, healthy=True, at=self._clock())
        self._on_presence_evidence(fusion.input_ids[0], evidence)

    def run_presence_work(self, now: float | None = None) -> None:
        """Publishes the presence change that is confirmed by `now` (by default, the clock's time now), if any.

        The worker thread calls this when a deadline arrives or a reading changes one. Without the worker
        (`presence_worker=False`) tests call it themselves, with the time they want.
        """
        now = self._clock() if now is None else now
        with self._presence_cond:
            fusion = self._presence_fusion
            if fusion is None or self._presence_stop:
                return
            ghosts_before = fusion.ghosts
            changed, input_changes = fusion.tick(now)
            if changed is not None:
                self._presence_state = changed
                # Written with the time the fusion was ticked at, which is what a replay ticks at too.
                if self._presence_recorder is not None:
                    self._presence_recorder.state(changed, fusion.reason, now)
            reason = fusion.reason
            ghosts_after = fusion.ghosts
            failed = fusion.failed
            failed_before, self._presence_failed = self._presence_failed, failed
            stale = fusion.stale
            stale_before, self._presence_stale = self._presence_stale, stale
            heard_again = {item.id for item in fusion.snapshot().inputs if item.healthy} if stale_before else set()
        # With one input the line below would say the same thing twice, so it is only for several.
        if len(fusion.input_ids) > 1:
            for input_id, state in input_changes:
                logger.debug("Presence input %s: %s", input_id, "someone is there" if state else "nobody")
            for input_id, count in ghosts_after.items():
                if count > ghosts_before.get(input_id, 0):
                    logger.debug("Presence input %s: possible ghost (nothing confirmed it), %d so far", input_id, count)
        self._log_stale_changes(stale_before, stale, heard_again)
        if failed and not failed_before:
            logger.warning("Presence: every input has failed; keeping the last state")
        elif failed_before and not failed:
            logger.info("Presence: inputs are working again")
        if changed is None:
            self._publish_presence_reports(now)
            return
        self._note_presence(changed)
        words = "someone is there" if changed else "nobody"
        if len(fusion.input_ids) > 1 and reason:
            logger.info("Presence: %s (%s)", words, reason)
        else:
            logger.info("Presence: %s", words)
        self._publish_presence_reports(now)
        self._publish_presence()
        # After the presence lock is let go: the agent never holds two of its locks at once.
        self._feed_presence(changed, now)

    def _note_presence(self, present: bool) -> None:
        """Tells the inputs that use the fused presence (the camera's person detector) about a change. They only note
        it, but they must not make the presence worker fail, whatever they do."""
        for source in self._presence_listeners:
            try:
                source.note_presence(present)
            except Exception:
                logger.exception("A presence input failed to take the presence")

    def _log_stale_changes(self, before: tuple[str, ...], after: tuple[str, ...], healthy: set[str]) -> None:
        """Says when an mqtt input has gone quiet for its `stale_after_s`, and when it is heard from again.

        `stale` clears as soon as the input reports, so this compares with what the last tick saw. An input that
        stopped being stale because it was forgotten (the broker was lost) is not "heard from again"; it is not
        healthy."""
        limits = {item.id: item.mqtt.stale_after_s for item, _ in self._presence_inputs}
        for input_id in after:
            if input_id not in before and input_id in self._mqtt_inputs:
                logger.warning(
                    "Presence input %s: nothing heard on %s for %g s; leaving it out until it reports again",
                    input_id,
                    self._mqtt_inputs[input_id].topic,
                    limits[input_id] or 0,
                )
        for input_id in before:
            if input_id not in after and input_id in healthy:
                logger.info("Presence input %s: heard from again", input_id)

    def _publish_presence_reports(self, now: float) -> None:
        """Publishes what the reporter says is due: each input's state, the distance, the people count and the detail.

        Called after every turn of the worker and on every connect. Nothing is published while disconnected, and
        the reporter is only told about what was published, so the next call asks again for the rest. Under the
        publish lock (like `_publish_presence`) so that an older snapshot is never published after a newer one.
        """
        client = self._client
        with self._presence_publish_lock:
            with self._presence_cond:
                fusion = self._presence_fusion
                reporter = self._presence_reporter
                if fusion is None or reporter is None or self._presence_stop:
                    return
                if client is None or not self._connected.is_set():
                    return
                snapshot = fusion.snapshot()
                due = reporter.due(snapshot, now)
            if not due:
                return
            try:
                for input_id, state in due.inputs:
                    client.publish(
                        self._topic(topics.presence_input_topic(input_id)),
                        topics.presence_input_payload(state),
                        qos=1,
                        retain=True,
                    )
                    with self._presence_cond:
                        reporter.mark_input(input_id, state)
                if due.distance is not None:
                    metres = due.distance.metres
                    client.publish(
                        self._topic(topics.PRESENCE_DISTANCE), topics.presence_distance_payload(metres), qos=1
                    )
                    with self._presence_cond:
                        reporter.mark_distance(metres, now)
                if due.people is not None:
                    client.publish(
                        self._topic(topics.PRESENCE_PEOPLE), topics.presence_people_payload(due.people), qos=1
                    )
                    with self._presence_cond:
                        reporter.mark_people(due.people, now)
                if due.detail:
                    client.publish(self._topic(topics.PRESENCE_DETAIL), topics.presence_detail_payload(snapshot), qos=1)
                    with self._presence_cond:
                        reporter.mark_detail(snapshot, now)
            except (RuntimeError, ValueError) as error:
                logger.debug("Could not publish the presence detail: %s", error)
                with self._presence_cond:
                    self._presence_retry_at = now + PRESENCE_REPORT_INTERVAL

    def _publish_presence(self) -> None:
        """Publishes the latest confirmed state, retained, if there is one and the broker is there.

        Called for each change and on every connect. A state that changed while the broker was away is not lost:
        it is the state the next connect publishes.
        """
        client = self._client
        with self._presence_publish_lock:
            with self._presence_cond:
                present = self._presence_state
                stopping = self._presence_stop
            if client is None or present is None or stopping or not self._connected.is_set():
                return
            try:
                client.publish(self._topic(topics.PRESENCE), topics.presence_payload(present), qos=1, retain=True)
            except (RuntimeError, ValueError) as error:
                logger.debug("Could not publish presence: %s", error)

    def _presence_loop(self) -> None:
        """The worker thread: sleeps until a deadline (the fusion's or the reporters') or a reading, until stopped."""
        while True:
            with self._presence_cond:
                while not self._presence_stop:
                    fusion = self._presence_fusion
                    deadline = fusion.next_deadline() if fusion is not None else None
                    reporter = self._presence_reporter
                    if fusion is not None and reporter is not None and self._connected.is_set():
                        reports = self._report_deadline(fusion, reporter)
                        deadline = reports if deadline is None else min(deadline, reports)
                    if deadline is None:
                        self._presence_sleep_until = None
                        self._presence_cond.wait()
                        continue
                    remaining = deadline - self._clock()
                    if remaining <= 0:
                        break
                    self._presence_sleep_until = deadline
                    self._presence_cond.wait(remaining)
                self._presence_sleep_until = None
                if self._presence_stop:
                    return
            self.run_presence_work()

    def _stop_presence(self) -> None:
        """Stops the worker, then closes the sensors that opened, so nothing more is heard from them."""
        with self._presence_cond:
            self._presence_stop = True
            self._presence_cond.notify_all()
        thread = self._presence_thread
        if thread is not None:
            thread.join(timeout=PRESENCE_STOP_TIMEOUT)
        for _, source in self._presence_inputs:
            source.stop()
        # Last, once nothing can report any more: the end of the segment, so that a recording that stops here can be
        # told from one cut short by a crash or a power failure.
        if self._presence_recorder is not None and self._presence_recording:
            self._presence_recording = False
            self._presence_recorder.stop(self._clock())

    def _start_light(self) -> None:
        """Starts the thread that reads the light sensor, if there is one.

        Nothing is opened here: the sensor opens the bus on its first reading. If that fails (I2C is off, the chip is
        not there) it is a warning and not a reason to stop, for the reason the button's isn't, and the worker keeps
        trying, so a sensor that is plugged in later is found.
        """
        sensor = self._hardware.light
        settings = self._config.light
        if sensor is None:
            if self._camera_light_configured:
                # No worker: the camera input hands its estimates in as they come (`_on_camera_lux`).
                with self._light_cond:
                    self._light_reporter = LightReporter(
                        change_percent=settings.change_percent,
                        change_lux=settings.change_lux,
                        report_interval=settings.report_seconds,
                    )
                logger.info("Estimating the room's light from the camera")
            return
        self._light_reporter = LightReporter(
            change_percent=settings.change_percent,
            change_lux=settings.change_lux,
            report_interval=settings.report_seconds,
        )
        logger.info(
            "Reading the light sensor (%s at 0x%02x on /dev/i2c-%d)",
            settings.chip.upper(),
            settings.address,
            settings.bus,
        )
        if self._use_light_worker:
            self._light_thread = threading.Thread(target=self._light_loop, name="wallcal-light", daemon=True)
            self._light_thread.start()

    def run_light_work(self, now: float | None = None) -> None:
        """Reads the sensor once, and publishes the reading if it is worth it at `now` (by default, the clock's time
        now): see light.py.

        The worker thread calls this every `light.sample_ms`. Without the worker (`light_worker=False`) tests call
        it themselves, with the time they want.
        """
        sensor = self._hardware.light
        reporter = self._light_reporter
        if sensor is None or reporter is None or self._light_stopping():
            return
        try:
            # Outside the lock: it can take half a second, and the connect callback must not wait for it.
            lux = sensor.read_lux()
        except LightError as error:
            text = f"Could not read the light sensor: {error}; will keep trying"
            if self._light_failure == text:
                logger.debug("%s", text)
            else:
                self._light_failure = text
                logger.warning("%s", text)
            return
        if self._light_failure is not None:
            self._light_failure = None
            logger.info("The light sensor is reading again")
        # Before the broker check below: a camera in a dark room is blind whether or not anyone is listening to us.
        self._note_lux(lux, self._clock() if now is None else now)
        with self._light_cond:
            # While the broker is away the reporter isn't asked: nothing is published, so nothing may be marked as
            # published, or the first reading after the connect could be held back as "no change".
            if self._light_stop or not self._connected.is_set():
                return
            due = reporter.offer(lux, self._clock() if now is None else now)
        if due:
            self._publish_illuminance(lux)

    def _on_camera_lux(self, lux: float, at: float) -> None:
        """The room's light as the camera estimates it, on the camera input's thread. Published as the sensor's would
        be: when it has changed meaningfully, or at least every `light.report_seconds`."""
        with self._light_cond:
            reporter = self._light_reporter
            # As for the sensor: nothing is marked as published while there is nobody to publish to.
            if reporter is None or self._light_stop or not self._connected.is_set():
                return
            due = reporter.offer(lux, at)
        if due:
            self._publish_illuminance(lux)

    def _note_lux(self, lux: float, at: float) -> None:
        """Tells the inputs that use the room's light (the camera) about a reading. They must not make the light
        worker fail, whatever they do."""
        for source in self._lux_listeners:
            try:
                source.note_lux(lux, at)
            except Exception:
                logger.exception("A presence input failed to take the light reading")

    def _publish_illuminance(self, lux: float) -> None:
        client = self._client
        if client is None:
            return
        try:
            # Not retained: a reading is a measurement, and a stale one is worse than none.
            client.publish(self._topic(topics.ILLUMINANCE), topics.illuminance_payload(lux), qos=1, retain=False)
        except (RuntimeError, ValueError) as error:
            logger.debug("Could not publish the light reading: %s", error)

    def _restart_light_reports(self) -> None:
        """Forgets what was published, so the next reading is, now that there is a connection to hear it."""
        with self._light_cond:
            reporter = self._light_reporter
            if reporter is not None:
                reporter.reset()

    def _light_stopping(self) -> bool:
        with self._light_cond:
            return self._light_stop

    def _light_loop(self) -> None:
        """The worker thread: reads the sensor every `sample_ms`, and stops when asked."""
        interval = self._config.light.sample_ms / 1000
        due = self._clock()
        while True:
            with self._light_cond:
                while not self._light_stop:
                    remaining = due - self._clock()
                    if remaining <= 0:
                        break
                    self._light_cond.wait(remaining)
                if self._light_stop:
                    return
            self.run_light_work()
            # Counting from the due time keeps the rhythm steady; if a reading took longer than the interval, or the
            # Pi was suspended, don't fire a burst.
            due = max(due + interval, self._clock())

    def _stop_light(self) -> None:
        """Stops the worker, then closes the sensor, so nothing more is read."""
        with self._light_cond:
            self._light_stop = True
            self._light_cond.notify_all()
        thread = self._light_thread
        if thread is not None:
            thread.join(timeout=LIGHT_STOP_TIMEOUT)
            if thread.is_alive():
                logger.warning("A light sensor reading is still running; stopping without waiting for it")
        sensor = self._hardware.light
        if sensor is not None and self._light_reporter is not None:
            sensor.close()

    def _start_fallback(self) -> None:
        """Starts the fallback, if it is switched on, with the saved screen timetable, and says what it goes on."""
        settings = self._config.fallback
        if not settings.enabled:
            logger.info("Offline fallback: off")
            return
        # The app counts as down from now, so a Pi that boots while the server is away still takes over in time.
        self._fallback = FallbackPolicy(
            timeout=settings.timeout_minutes * 60, off_after=settings.off_after_minutes * 60, now=self._clock()
        )
        if self._presence_fusion is None:
            logger.info(
                "Offline fallback: on (takes over after %d min without the app; follows the screen-off times only, "
                "as there is no presence sensor)",
                settings.timeout_minutes,
            )
        else:
            logger.info(
                "Offline fallback: on (takes over after %d min without the app; screen off after %d min with nobody "
                "there, and at the screen-off times)",
                settings.timeout_minutes,
                settings.off_after_minutes,
            )
        saved = load_screen_schedule(self._state_path)
        if saved is not None:
            windows = topics.parse_screen_schedule_payload(saved)
            if windows is None:
                logger.warning(
                    "The saved screen timetable in %s is not valid; there is none until the app sends one",
                    self._state_path,
                )
            else:
                self._timetable_text = saved
                self._give_timetable(windows)
        if self._use_fallback_worker:
            self._fallback_thread = threading.Thread(target=self._fallback_loop, name="wallcal-fallback", daemon=True)
            self._fallback_thread.start()

    def _give_timetable(self, windows: tuple[topics.ScreenWindow, ...]) -> None:
        """Hands the policy the windows in its own time: each UTC instant moved onto the monotonic clock as of now."""
        with self._fallback_cond:
            policy = self._fallback
            if policy is None or self._fallback_stop:
                return
            now = self._clock()
            wall = self._wall_clock().timestamp()
            policy.timetable(
                [
                    Window(now + (w.start.timestamp() - wall), now + (w.end.timestamp() - wall), w.wake_on_presence)
                    for w in windows
                ],
                now,
            )
            self._fallback_cond.notify_all()

    def _on_screen_schedule(self, topic: str, text: str) -> None:
        """Runs on paho's thread. Keeps the newest timetable: saved (if it changed), and handed to the policy. A bad one
        is logged and ignored, and an empty text (the retained message cleared) is no timetable."""
        windows: tuple[topics.ScreenWindow, ...] | None = (
            () if text == "" else topics.parse_screen_schedule_payload(text)
        )
        if windows is None:
            shown = text if len(text) <= MAX_LOGGED_PAYLOAD else text[:MAX_LOGGED_PAYLOAD] + "..."
            logger.warning("Ignoring %s: not a screen timetable the contract allows: %r", topic, shown)
            return
        if text != self._timetable_text:
            self._timetable_text = text
            logger.info("Screen timetable: %d screen-off window%s", len(windows), "" if len(windows) == 1 else "s")
            try:
                save_screen_schedule(self._state_path, text)
            except OSError as error:
                logger.warning(
                    "Could not save the screen timetable in %s (%s); it applies until a restart",
                    self._state_path,
                    error,
                )
        self._give_timetable(windows)

    def _feed_app(self, up: bool) -> None:
        """Tells the policy whether the app is up, and wakes the worker."""
        with self._fallback_cond:
            policy = self._fallback
            if policy is None or self._fallback_stop:
                return
            self._app_up = up
            policy.app(up, self._clock())
            self._fallback_cond.notify_all()

    def _feed_presence(self, present: bool, now: float) -> None:
        with self._fallback_cond:
            policy = self._fallback
            if policy is None or self._fallback_stop:
                return
            policy.presence(present, now)
            self._fallback_cond.notify_all()

    def _feed_screen_turned_on(self) -> None:
        """A live request to turn the panel on: if nobody is there, the wait for an empty room starts again."""
        with self._fallback_cond:
            policy = self._fallback
            if policy is None or self._fallback_stop:
                return
            policy.screen_turned_on(self._clock())
            self._fallback_cond.notify_all()

    def _fallback_in_charge(self) -> bool:
        """Whether the fallback is looking after the panel now. The policy only takes over when a call settles a
        take-over that has fallen due, so it is told what it already knows first."""
        with self._fallback_cond:
            policy = self._fallback
            if policy is None or self._fallback_stop:
                return False
            policy.app(self._app_up, self._clock())
            return policy.in_charge

    def run_fallback_work(self, now: float | None = None) -> None:
        """Carries out what the fallback has decided by `now` (by default, the clock's time now), if anything.

        The worker thread calls this when a deadline arrives or an input changes one. Without the worker
        (`fallback_worker=False`) tests call it themselves, with the time they want. The panel is switched through
        the screen worker, as a request over MQTT is, never from here.
        """
        settings = self._config.fallback
        with self._fallback_cond:
            policy = self._fallback
            if policy is None or self._fallback_stop:
                return
            actions = policy.tick(self._clock() if now is None else now)
            latest = self._latest_request
        for action in actions:
            if action == TAKE_OVER:
                logger.warning(
                    "The app has been away for %d minutes; the agent is looking after the screen until it is back",
                    settings.timeout_minutes,
                )
            elif action == HAND_BACK:
                logger.info("The app is back; handing the screen back to it")
                if latest is not None:
                    # What the app last asked for. If it has just connected it is publishing this again anyway.
                    self._request_panel(latest)
            elif action == SCREEN_ON:
                logger.info("Offline fallback: someone is there, turning the panel on")
                self._request_panel(True)
            elif action == SCREEN_OFF:
                logger.info(
                    "Offline fallback: nobody for %d minutes, turning the panel off", settings.off_after_minutes
                )
                self._request_panel(False)
            elif action == WINDOW_OFF:
                logger.info("Offline fallback: a screen-off time has begun, turning the panel off")
                self._request_panel(False)
            elif action == WINDOW_ON:
                logger.info("Offline fallback: a screen-off time is over, turning the panel on")
                self._request_panel(True)

    def _fallback_loop(self) -> None:
        """The worker thread: sleeps until the policy's next deadline or a new input, and stops when asked."""
        while True:
            with self._fallback_cond:
                while not self._fallback_stop:
                    policy = self._fallback
                    deadline = policy.next_deadline() if policy is not None else None
                    if deadline is None:
                        self._fallback_cond.wait()
                        continue
                    remaining = deadline - self._clock()
                    if remaining <= 0:
                        break
                    self._fallback_cond.wait(remaining)
                if self._fallback_stop:
                    return
            self.run_fallback_work()

    def _stop_fallback(self) -> None:
        """Stops the worker. Before the screen worker, so nothing asks for a panel change that will not be made."""
        with self._fallback_cond:
            self._fallback_stop = True
            self._fallback_cond.notify_all()
        thread = self._fallback_thread
        if thread is not None:
            thread.join(timeout=FALLBACK_STOP_TIMEOUT)

    def _note_failure(self, text: str) -> None:
        """Warns about the first failure of an outage, then stays quiet at debug level, as the app does."""
        if self._failure_logged:
            logger.debug("%s", text)
        else:
            self._failure_logged = True
            logger.warning("%s. Will keep retrying.", text)
