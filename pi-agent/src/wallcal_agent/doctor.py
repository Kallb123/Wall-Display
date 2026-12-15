"""`wallcal-agent doctor`: checks that this machine can do what the config asks of it, and says what to change.

It only reads: it opens each device node and closes it at once, connects to the broker and the Wayland socket without
speaking to either, and never writes a file or changes a device. It never prints the MQTT user name or password.
Run it as the user the agent runs as, because what it finds depends on the user's groups.
"""

import argparse
import errno
import glob as globbing
import grp
import importlib
import os
import re
import shutil
import socket
import stat
import sys
import threading
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

import paho.mqtt.client as mqtt
from paho.mqtt.client import CallbackAPIVersion

from . import topics
from .config import DEFAULT_CONFIG_PATH, Config, ConfigError, env_keys, load_config
from .devices import config_device_uses
from .state import STATE_PATH, load_screen_schedule
from .vision.protocol import MODEL_FILE_NAME, SOCKET_GROUP

CONNECT_TIMEOUT_SECONDS = 3.0
# How long to wait for the retained pi/screen/route. The broker sends it straight after the subscribe, so a quiet
# topic costs this much, once.
ROUTE_WAIT_SECONDS = 3.0
DOCKERENV_PATH = "/.dockerenv"
CMDLINE_PATH = "/proc/cmdline"
# A serial console on the port the sensor uses: the kernel's console=, or a login shell started by the same.
SERIAL_CONSOLE = re.compile(r"(?:^|\s)console=(serial0|serial1|ttyAMA\d+|ttyS\d+)(?=[,\s]|$)")
# The kernel's own serial ports. These are the ones a console can sit on.
CONSOLE_PORT = re.compile(r"^(serial[01]|ttyAMA\d+|ttyS\d+)$")

OK = "ok"
PROBLEM = "problem"
INFO = "info"
# A warning is an info line whose message starts with this: not a problem (the exit code stays 0), but not quiet.
WARNING_PREFIX = "warning: "

RUN_AS_USER = "sudo -u wallcal-agent /opt/wallcal-agent/venv/bin/wallcal-agent doctor"
RUN_IN_DOCKER = "docker compose run --rm agent wallcal-agent doctor"
VISION_RUN_AS_USER = "sudo -u wallcal-vision /opt/wallcal-agent/venv/bin/wallcal-vision doctor"
VISION_RUN_IN_DOCKER = "docker compose run --rm vision wallcal-vision doctor"
# What the Docker images and Compose file call things, which the hints below name.
MODELS_MOUNT = "/models"


@dataclass(frozen=True)
class Result:
    """One line of the report: `status` is ok, problem or info, `hints` say why and what to change."""

    status: str
    label: str
    message: str
    hints: tuple[str, ...] = ()


def _open_and_close(path: str) -> None:
    """Opens the way the agent does, without waiting on a port and without taking it as a console."""
    fd = os.open(path, os.O_RDWR | os.O_NONBLOCK | os.O_NOCTTY | os.O_CLOEXEC)
    os.close(fd)


def _group_name(gid: int) -> str | None:
    try:
        return grp.getgrgid(gid).gr_name
    except KeyError:
        return None


def _group_id(name: str) -> int | None:
    try:
        return grp.getgrnam(name).gr_gid
    except KeyError:
        return None


def _net_interfaces() -> list[str]:
    try:
        return sorted(os.listdir("/sys/class/net"))
    except OSError:
        return []


def _import_module(name: str) -> str:
    """Imports `name` and returns its version, or "" if it has none. Raises ImportError if it can't be loaded."""
    module = importlib.import_module(name)
    return str(getattr(module, "__version__", ""))


def _read_cmdline() -> str:
    return Path(CMDLINE_PATH).read_text(encoding="utf-8")


def _connect_tcp(host: str, port: int, timeout: float) -> None:
    socket.create_connection((host, port), timeout=timeout).close()


def _resolve(host: str, port: int) -> None:
    socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)


def _connect_unix(path: str) -> None:
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
        sock.settimeout(CONNECT_TIMEOUT_SECONDS)
        sock.connect(path)


def _read_route(config: Config, timeout: float) -> str | None:
    """The retained pi/screen/route text, or None when the broker has none or can't be spoken to within `timeout`.

    Logs in as the config says (user name, password, TLS) but under its own client id, so the running agent isn't
    kicked off the broker. It only subscribes: it publishes nothing and sets no will.
    """
    mqtt_config = config.mqtt
    client = mqtt.Client(
        callback_api_version=CallbackAPIVersion.VERSION2,
        client_id=f"{mqtt_config.client_id}-doctor",
        clean_session=True,
    )
    topic = topics.topic_for(config.display_id, topics.SCREEN_ROUTE)
    heard: list[str] = []
    done = threading.Event()

    def on_connect(
        client: mqtt.Client, userdata: object, flags: object, reason_code: object, properties: object
    ) -> None:
        if getattr(reason_code, "is_failure", False):
            done.set()
        else:
            client.subscribe(topic, qos=1)

    def on_message(client: mqtt.Client, userdata: object, message: mqtt.MQTTMessage) -> None:
        if message.retain and message.topic == topic:
            heard.append(message.payload.decode("utf-8", errors="replace"))
            done.set()

    client.on_connect = on_connect
    client.on_message = on_message
    if mqtt_config.username is not None:
        client.username_pw_set(mqtt_config.username, mqtt_config.password)
    if mqtt_config.tls:
        client.tls_set()
    try:
        client.connect_async(mqtt_config.host, mqtt_config.port, keepalive=10)
        client.loop_start()
        done.wait(timeout)
    except OSError:
        return None
    finally:
        client.loop_stop()
        client.disconnect()
    return heard[0] if heard else None


@dataclass
class Probes:
    """Everything doctor asks of the machine, so that a test can answer for a Pi it isn't on."""

    environ: Mapping[str, str] = field(default_factory=lambda: os.environ)
    in_container: Callable[[], bool] = lambda: Path(DOCKERENV_PATH).exists()
    ids: Callable[[], tuple[int, int, list[int]]] = lambda: (os.getuid(), os.getgid(), os.getgroups())
    group_name: Callable[[int], str | None] = _group_name
    glob: Callable[[str], list[str]] = globbing.glob
    realpath: Callable[[str], str] = os.path.realpath
    stat: Callable[[str], os.stat_result] = os.stat
    open_device: Callable[[str], None] = _open_and_close
    resolve: Callable[[str, int], None] = _resolve
    connect_tcp: Callable[[str, int, float], None] = _connect_tcp
    connect_unix: Callable[[str], None] = _connect_unix
    which: Callable[[str], str | None] = shutil.which
    read_cmdline: Callable[[], str] = _read_cmdline
    # Added for the camera. `access` is os.access (the real user's rights, no side effects), `group_id` finds a group
    # by name, `net_interfaces` lists the network interfaces, and `import_module` imports a module and returns its
    # version (raising ImportError if it can't), so a test needn't have OpenCV installed.
    access: Callable[[str, int], bool] = os.access
    group_id: Callable[[str], int | None] = _group_id
    net_interfaces: Callable[[], list[str]] = _net_interfaces
    import_module: Callable[[str], str] = _import_module
    # Added for the monitor's power route: the retained pi/screen/route text (None if there is none), waiting up to the
    # given seconds for it.
    read_route: Callable[[Config, float], str | None] = _read_route
    # Added for the screen timetable: the agent's state file, and the time now (aware, so `astimezone()` shows it in
    # the machine's local time).
    state_path: str = STATE_PATH
    now: Callable[[], datetime] = lambda: datetime.now(UTC)


def _kind(path: str) -> str:
    name = os.path.basename(path)
    if name.startswith("i2c-"):
        return "i2c"
    if name.startswith("gpiochip"):
        return "gpio"
    if name.startswith("cec"):
        return "cec"
    if name.startswith("video"):
        return "video"
    if name in ("serial0", "serial1") or name.startswith(("ttyAMA", "ttyS")):
        return "serial"
    if name.startswith(("ttyUSB", "ttyACM")):
        return "usb"
    return "other"


def _missing_hints(path: str, real: str) -> tuple[str, ...]:
    kind = _kind(path)
    if kind == "serial" or _kind(real) == "serial":
        return (
            "The serial port is off. Run sudo raspi-config, then Interface Options, Serial Port: "
            "no to a login shell, yes to the serial hardware. Then reboot.",
        )
    if kind == "i2c":
        return ("I2C is off. Run sudo raspi-config, then Interface Options, I2C, and reboot.",)
    if kind == "usb":
        return ("Plug the USB serial adapter in, or check the device name in the config.",)
    if kind == "cec":
        return (
            "There is no CEC device. Is the screen on HDMI 0, the port nearest the power socket, "
            "and is the KMS graphics driver on?",
        )
    if kind == "gpio":
        return ("No GPIO chip was found. Is this a Raspberry Pi?",)
    if kind == "video":
        return ("There is no camera at that path. Plug the webcam in, or check camera.device in the config.",)
    return ("Check the device name in the config.",)


def _refused_by_container_hints(kind: str, major: int) -> tuple[str, ...]:
    if kind == "gpio":
        return (
            f"The container's device rules don't allow major {major}. Add WALLCAL_GPIO_MAJOR={major} "
            "to pi/.env, then run docker compose up -d.",
        )
    if kind == "cec":
        return (
            f"The container's device rules don't allow major {major}. Add WALLCAL_CEC_MAJOR={major} "
            "to pi/.env, then run docker compose up -d.",
        )
    if kind == "video":
        return (
            f"The container's device rules don't allow major {major}, and the vision container's rules allow only "
            "video4linux (major 81). Check device_cgroup_rules under vision in pi/docker-compose.yml.",
        )
    return (
        f"The container's device rules don't allow major {major}. Add c {major}:* rw under the agent's "
        "device_cgroup_rules in a docker-compose.override.yml, then run docker compose up -d.",
    )


def _no_access_hints(name: str, container: bool, service: str) -> tuple[str, ...]:
    """What to do when the device's group isn't one of this user's, for the agent or for the vision service."""
    if service == "vision":
        if container:
            return (
                f"Group {name} owns it and this user is not in it. Set WALLCAL_VIDEO_GID={name} in pi/.env, "
                "then run docker compose up -d.",
            )
        return (
            f"Group {name} owns it and this user is not in it. Run sudo usermod -aG {name} wallcal-vision, "
            "then sudo systemctl restart wallcal-vision.",
        )
    if container:
        return (
            f"Group {name} owns it and this user is not in it. The agent gets the device groups when it "
            "starts, so run docker compose restart agent.",
        )
    return (
        f"Group {name} owns it and this user is not in it. Run sudo usermod -aG {name} wallcal-agent, "
        "then sudo systemctl restart wallcal-agent.",
    )


def check_device(label: str, path: str, probes: Probes, service: str = "agent") -> Result:
    """One device node: that it is there, what it is, and that this user can open it.

    `service` is "agent" or "vision" and only changes the advice: which user to put in the device's group, and how.
    """
    real = probes.realpath(path)
    shown = path if real == path else f"{path} -> {real}"
    try:
        info = probes.stat(real)
    except FileNotFoundError:
        return Result(PROBLEM, label, f"{shown} is missing", _missing_hints(path, real))
    except OSError as error:
        return Result(PROBLEM, label, f"{shown}: {error.strerror or error}")
    if not stat.S_ISCHR(info.st_mode):
        return Result(PROBLEM, label, f"{shown} is not a device", ("Check the device name in the config.",))
    major, minor = os.major(info.st_rdev), os.minor(info.st_rdev)
    group = probes.group_name(info.st_gid)
    group_text = f"{group} ({info.st_gid})" if group else str(info.st_gid)
    described = f"{shown} ({major}:{minor}, group {group_text})"
    container = probes.in_container()
    try:
        probes.open_device(real)
    except OSError as error:
        if error.errno == errno.EBUSY:
            return Result(OK, label, f"{described}, in use (most likely by the running agent)")
        if error.errno == errno.EPERM:
            if container:
                return Result(
                    PROBLEM, label, f"{described} is refused", _refused_by_container_hints(_kind(real), major)
                )
            return Result(PROBLEM, label, f"{described} is refused: {error.strerror}")
        if error.errno == errno.EACCES:
            # In a container the group has to be a number, because the container has no names for the host's groups.
            name = str(info.st_gid) if container and service == "vision" else (group or str(info.st_gid))
            hints = _no_access_hints(name, container, service)
            return Result(PROBLEM, label, f"{described} can't be opened", hints)
        return Result(PROBLEM, label, f"{described}: {error.strerror or error}")
    return Result(OK, label, described)


def check_mqtt(config: Config, probes: Probes) -> Result:
    host, port = config.mqtt.host, config.mqtt.port
    where = f"{host}:{port}"
    try:
        probes.resolve(host, port)
    except OSError:
        hints = [f"The name {host} doesn't resolve."]
        if host.lower().endswith(".local") and probes.in_container():
            hints.append(
                ".local names don't resolve inside a container. Use the broker's IP address, "
                "or a name your router's DNS knows, as mqtt.host."
            )
        else:
            hints.append("Check mqtt.host, or use the broker's IP address.")
        return Result(PROBLEM, "MQTT broker", f"{where} can't be found", tuple(hints))
    try:
        probes.connect_tcp(host, port, CONNECT_TIMEOUT_SECONDS)
    except OSError as error:
        reason = "timed out" if isinstance(error, TimeoutError) else (error.strerror or str(error)).lower()
        return Result(
            PROBLEM,
            "MQTT broker",
            f"{where} can't be reached ({reason})",
            (f"Is the broker running and listening on port {port}? Check mqtt.host and mqtt.port.",),
        )
    return Result(OK, "MQTT broker", f"{where} accepts connections")


def check_screen_route(config: Config, probes: Probes) -> Result | None:
    """Warns when the app says Home Assistant switches the monitor's power and the `cec` back end does too.

    None when the back end isn't `cec` (nothing to fight over), or when the app says `agent` or hasn't said. It is a
    warning and not a problem: the agent runs, and both ways of switching the power are still there to be turned off.
    """
    if config.screen.backend != "cec":
        return None
    label = "Monitor power"
    try:
        text = probes.read_route(config, ROUTE_WAIT_SECONDS)
    except Exception:
        # The broker was reachable a moment ago, so a failure here is not worth a line of its own.
        return None
    if text != topics.ROUTE_HOME_ASSISTANT:
        return None
    return Result(
        INFO,
        label,
        f"{WARNING_PREFIX}the app switches the monitor's power through Home Assistant, and so does screen.backend: cec",
        (
            "Turn one off, or the two fight over the monitor. Set screen.backend: black here, "
            "or monitor.power: false for this display in the app's config.",
        ),
    )


def check_screen_timetable(config: Config, probes: Probes) -> Result | None:
    """Shows the screen-off times the agent kept from the app (pi/screen/schedule), which its offline fallback follows.

    None when the fallback is off: it is the only reader of the timetable. Otherwise always an INFO line, as a missing
    timetable is not a fault: the app sends it over MQTT, and until it has the fallback has no times to follow.
    """
    if not config.fallback.enabled:
        return None
    label = "Screen timetable"
    saved = load_screen_schedule(probes.state_path)
    if saved is None:
        return Result(INFO, label, "none kept yet (the app sends it over MQTT)")
    windows = topics.parse_screen_schedule_payload(saved)
    if windows is None:
        return Result(INFO, label, f"the saved one in {probes.state_path} is not valid (the app sends a new one)")
    if not windows:
        return Result(INFO, label, "the app's schedule has no screen-off times")
    now = probes.now()
    kept = [window for window in windows if window.end > now]
    if not kept:
        return Result(INFO, label, "all kept screen-off times are past")
    first = kept[0]

    def local(moment: datetime) -> str:
        return moment.astimezone().strftime("%Y-%m-%d %H:%M")

    if first.start <= now:
        text = f"screen off now until {local(first.end)} (local time), {len(kept)} kept"
    else:
        text = (
            f"the next screen-off time is {local(first.start)}\u2013{local(first.end)} (local time), {len(kept)} kept"
        )
    if first.wake_on_presence:
        text += " (presence may wake it)"
    return Result(INFO, label, text)


def check_serial_console(uart_paths: Sequence[str], probes: Probes) -> Result | None:
    """A serial console still on the port the sensor uses garbles both. None if no sensor uses such a port."""
    ports = [
        path
        for path in uart_paths
        if CONSOLE_PORT.match(os.path.basename(path)) or CONSOLE_PORT.match(os.path.basename(probes.realpath(path)))
    ]
    if not ports:
        return None
    try:
        found = SERIAL_CONSOLE.findall(probes.read_cmdline())
    except OSError:
        return None
    if not found:
        return Result(OK, "Serial console", "not on the serial port")
    return Result(
        PROBLEM,
        "Serial console",
        f"the kernel still uses console={found[0]}",
        (
            "The serial console is on the port the sensor uses. Run sudo raspi-config, then Interface Options, "
            "Serial Port: no to a login shell. Then reboot.",
        ),
    )


def check_wayland(config: Config, probes: Probes) -> list[Result]:
    output = config.screen.output
    results: list[Result] = []
    if probes.which(output.tool):
        results.append(Result(OK, "Screen tool", f"{output.tool} is installed"))
    else:
        results.append(
            Result(
                PROBLEM,
                "Screen tool",
                f"{output.tool} is not on the PATH",
                (f"The screen's output backend runs {output.tool}. Install it, or change screen.output.tool.",),
            )
        )
    path = output.wayland_display
    label = "Wayland socket"
    container = probes.in_container()
    try:
        info = probes.stat(path)
    except FileNotFoundError:
        hint = "The kiosk is not running, or it has not made its socket yet."
        if container:
            hint += (
                " In a container, check that the kiosk's runtime folder is shared (/run/user in pi/docker-compose.yml)."
            )
        results.append(Result(PROBLEM, label, f"{path} is missing", (hint,)))
        return results
    except OSError as error:
        results.append(Result(PROBLEM, label, f"{path}: {error.strerror or error}"))
        return results
    if not stat.S_ISSOCK(info.st_mode):
        results.append(Result(PROBLEM, label, f"{path} is not a socket", ("Check screen.output.wayland_display.",)))
        return results
    try:
        probes.connect_unix(path)
    except OSError as error:
        if error.errno in (errno.EACCES, errno.EPERM):
            if container:
                hint = (
                    "The kiosk has not given this user access. Its launcher gives uid 10001 access "
                    "(WALLCAL_KIOSK_AGENT_UID), so update the kiosk with kiosk/setup.sh and restart it."
                )
            else:
                hint = (
                    "The kiosk has not given this user access. Its launcher gives the wallcal-agent user access, "
                    "so restart the kiosk."
                )
            results.append(Result(PROBLEM, label, f"{path} refuses this user", (hint,)))
        elif error.errno == errno.ECONNREFUSED:
            results.append(
                Result(
                    PROBLEM,
                    label,
                    f"{path} is there but nothing is listening",
                    ("The kiosk's compositor is not running.",),
                )
            )
        else:
            results.append(Result(PROBLEM, label, f"{path}: {error.strerror or error}"))
        return results
    results.append(Result(OK, label, f"{path} accepts connections"))
    return results


def check_socket_group(probes: Probes) -> Result:
    """The group that owns the vision socket must be one of this user's, or the agent can't hand the socket to it."""
    label = "Vision socket group"
    gid = probes.group_id(SOCKET_GROUP)
    _, _, groups = probes.ids()
    if gid is not None and gid in groups:
        return Result(OK, label, f"{SOCKET_GROUP} ({gid}) is one of this user's groups")
    if probes.in_container():
        hint = "The image gives the agent this group. Run docker compose pull, then docker compose up -d."
    else:
        hint = "Run sudo ./pi-agent/install.sh --vision, which makes the group and puts the agent in it."
    reason = "there is no such group" if gid is None else "this user is not in it"
    return Result(PROBLEM, label, f"{SOCKET_GROUP}: {reason}", (hint,))


def _megabytes(size: int) -> str:
    return f"{size / 1_000_000:.1f} MB"


def check_model(path: str, enabled: bool, probes: Probes) -> Result:
    """The person model, which the vision service reads. Only looked at when person detection is on."""
    label = "Person model"
    if not enabled:
        return Result(INFO, label, "person detection is off, so the camera uses motion only")
    container = probes.in_container()
    try:
        info = probes.stat(path)
    except FileNotFoundError:
        if container:
            hints = [
                f"Put the model in pi/models/{MODEL_FILE_NAME} (the containers see that folder as {MODELS_MOUNT})."
            ]
            if not path.startswith(f"{MODELS_MOUNT}/"):
                hints.append(
                    f"The containers see only {MODELS_MOUNT}, so set camera.person.model to a path under "
                    f"{MODELS_MOUNT}/ or leave it unset."
                )
        else:
            hints = [
                f"Put the model at {path}, or set camera.person.model. The README's Camera section says how to get one."
            ]
        return Result(PROBLEM, label, f"{path} is missing", tuple(hints))
    except PermissionError:
        return Result(INFO, label, f"{path} can't be read by this user; the vision service reads it as its own user")
    except OSError as error:
        return Result(PROBLEM, label, f"{path}: {error.strerror or error}")
    if not stat.S_ISREG(info.st_mode):
        return Result(PROBLEM, label, f"{path} is not a file", ("Check camera.person.model in the config.",))
    return Result(OK, label, f"{path} ({_megabytes(info.st_size)})")


def run_checks(config: Config, probes: Probes) -> list[Result]:
    """Every check the config turns on, in a steady order."""
    broker = check_mqtt(config, probes)
    results = [broker]
    others = 0
    uses = config_device_uses(config, probes.glob)
    for label, path in uses:
        results.append(check_device(label, path, probes))
        others += 1
    inputs = config.presence.effective_inputs() if config.sensors.presence else ()
    uart_paths = [path for label, path in uses if "serial port" in label]
    console = check_serial_console(uart_paths, probes)
    if console is not None:
        results.append(console)
    if config.screen.backend == "cec":
        if probes.which("cec-client"):
            results.append(Result(OK, "Screen tool", "cec-client is installed"))
        else:
            results.append(
                Result(PROBLEM, "Screen tool", "cec-client is not on the PATH", ("Install the cec-utils package.",))
            )
        # Only with a broker to ask.
        if broker.status == OK:
            route = check_screen_route(config, probes)
            if route is not None:
                results.append(route)
        others += 1
    elif config.screen.backend == "output":
        results.extend(check_wayland(config, probes))
        others += 1
    camera_seen = False
    for item in inputs:
        if item.type == "camera":
            container = probes.in_container()
            command = VISION_RUN_IN_DOCKER if container else VISION_RUN_AS_USER
            results.append(
                Result(
                    INFO,
                    f"Presence input {item.id}",
                    f"camera {item.camera.device}: the vision service opens it. Check it with {command}",
                )
            )
            if not camera_seen:
                results.append(check_socket_group(probes))
                camera_seen = True
            person = item.camera.person
            results.append(check_model(person.model, person.enabled, probes))
            others += 1
        elif item.type == "mqtt":
            results.append(Result(INFO, f"Presence input {item.id}", "read from the broker, so nothing more to check"))
            others += 1
    if not others:
        results.append(Result(INFO, "Nothing else", "only MQTT is turned on, so there is nothing more to check"))
    timetable = check_screen_timetable(config, probes)
    if timetable is not None:
        results.append(timetable)
    return results


def describe_user(probes: Probes) -> str:
    uid, gid, groups = probes.ids()
    names = ", ".join(f"{probes.group_name(g) or g}" for g in sorted(set(groups)))
    where = "in a Docker container" if probes.in_container() else "not in a container"
    return f"Running as uid {uid}, gid {gid}, groups {names or 'none'}; {where}."


def render(results: Sequence[Result]) -> list[str]:
    width = max((len(item.label) for item in results), default=0)
    lines: list[str] = []
    for item in results:
        lines.append(f"{item.status:<7}  {item.label:<{width}}  {item.message}")
        lines.extend(f"         {hint}" for hint in item.hints)
    return lines


def main(argv: Sequence[str] | None = None, probes: Probes | None = None) -> int:
    """Prints the report. Returns 0 for no problems, 1 for problems and 2 if the config can't be used."""
    parser = argparse.ArgumentParser(
        prog="wallcal-agent doctor",
        description="Checks that this machine can do what the config asks: the MQTT broker, the device nodes, the "
        "serial console and the screen. It only reads. Run it as the user the agent runs as, because the groups "
        f"matter: under systemd, `{RUN_AS_USER}`; in Docker, `{RUN_IN_DOCKER}` (it gets the same groups as the "
        "agent). Settings in WALLCAL_* environment variables count.",
    )
    parser.add_argument(
        "--config",
        default=os.environ.get("WALLCAL_CONFIG", "").strip() or str(DEFAULT_CONFIG_PATH),
        metavar="PATH",
        help="the config file (default: $WALLCAL_CONFIG, else %(default)s)",
    )
    args = parser.parse_args(sys.argv[1:] if argv is None else list(argv))
    probes = probes or Probes()
    print(describe_user(probes))
    try:
        config = load_config(args.config, probes.environ)
    except ConfigError as error:
        print(f"wallcal-agent: config {args.config}: {error}", file=sys.stderr)
        return 2
    line = f"Config {args.config} is good."
    from_environment = env_keys(probes.environ)
    if from_environment:
        # Names only: one of them is the password.
        line += f" Settings from the environment: {', '.join(from_environment)}."
    if config.mqtt.host_from_server_profile:
        line += f" The broker, {config.mqtt.host}, is the server profile's."
    print(line)
    results = run_checks(config, probes)
    for text in render(results):
        print(text)
    problems = sum(1 for item in results if item.status == PROBLEM)
    if not problems:
        print("No problems found.")
        return 0
    print(f"{problems} problem{'s' if problems != 1 else ''} found.")
    return 1
