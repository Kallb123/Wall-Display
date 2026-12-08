"""`wallcal-agent doctor`: checks that this machine can do what the config asks of it, and says what to change.

It only reads: it opens each device node and closes it at once, connects to the broker and the Wayland socket without
speaking to either, and never writes a file or changes a device. It never prints the MQTT user name or password.
Run it as the user the agent runs as, because what it finds depends on the user's groups.
"""

import argparse
import errno
import glob as globbing
import grp
import os
import re
import shutil
import socket
import stat
import sys
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path

from .config import DEFAULT_CONFIG_PATH, Config, ConfigError, env_keys, load_config
from .devices import config_device_uses

CONNECT_TIMEOUT_SECONDS = 3.0
DOCKERENV_PATH = "/.dockerenv"
CMDLINE_PATH = "/proc/cmdline"
# A serial console on the port the sensor uses: the kernel's console=, or a login shell started by the same.
SERIAL_CONSOLE = re.compile(r"(?:^|\s)console=(serial0|serial1|ttyAMA\d+|ttyS\d+)(?=[,\s]|$)")
# The kernel's own serial ports. These are the ones a console can sit on.
CONSOLE_PORT = re.compile(r"^(serial[01]|ttyAMA\d+|ttyS\d+)$")

OK = "ok"
PROBLEM = "problem"
INFO = "info"

RUN_AS_USER = "sudo -u wallcal-agent /opt/wallcal-agent/venv/bin/wallcal-agent doctor"
RUN_IN_DOCKER = "docker compose run --rm agent wallcal-agent doctor"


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


def _kind(path: str) -> str:
    name = os.path.basename(path)
    if name.startswith("i2c-"):
        return "i2c"
    if name.startswith("gpiochip"):
        return "gpio"
    if name.startswith("cec"):
        return "cec"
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
    return (
        f"The container's device rules don't allow major {major}. Add c {major}:* rw under the agent's "
        "device_cgroup_rules in a docker-compose.override.yml, then run docker compose up -d.",
    )


def check_device(label: str, path: str, probes: Probes) -> Result:
    """One device node: that it is there, what it is, and that this user can open it."""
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
            name = group or str(info.st_gid)
            if container:
                hints = (
                    f"Group {name} owns it and this user is not in it. The agent gets the device groups when it "
                    "starts, so run docker compose restart agent.",
                )
            else:
                hints = (
                    f"Group {name} owns it and this user is not in it. Run sudo usermod -aG {name} wallcal-agent, "
                    "then sudo systemctl restart wallcal-agent.",
                )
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


def run_checks(config: Config, probes: Probes) -> list[Result]:
    """Every check the config turns on, in a steady order."""
    results = [check_mqtt(config, probes)]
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
        others += 1
    elif config.screen.backend == "output":
        results.extend(check_wayland(config, probes))
        others += 1
    for item in inputs:
        if item.type == "camera":
            results.append(
                Result(
                    INFO, f"Presence input {item.id}", "camera: the vision service opens it, so it is not checked here"
                )
            )
            others += 1
        elif item.type == "mqtt":
            results.append(Result(INFO, f"Presence input {item.id}", "read from the broker, so nothing more to check"))
            others += 1
    if not others:
        results.append(Result(INFO, "Nothing else", "only MQTT is turned on, so there is nothing more to check"))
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
