import errno
import json
import os
import stat
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path

import pytest

from wallcal_agent import cli, doctor
from wallcal_agent.config import (
    CameraSettings,
    Config,
    FallbackConfig,
    Ld2420Config,
    LightConfig,
    OutputConfig,
    PresenceConfig,
    PresenceInputConfig,
    ScreenConfig,
    SensorsConfig,
    UartConfig,
)
from wallcal_agent.doctor import OK, PROBLEM, Probes, Result, check_device, check_screen_timetable, run_checks
from wallcal_agent.vision.protocol import CameraPerson

from .conftest import PASSWORD


class FakeMachine:
    """A pretend /dev, filesystem and network. Nodes are (major, minor, gid); each can be made to fail on open."""

    def __init__(self) -> None:
        self.nodes: dict[str, tuple[int, int, int]] = {}
        self.links: dict[str, str] = {}
        self.sockets: set[str] = set()
        self.files: set[str] = set()
        self.open_errors: dict[str, int] = {}
        self.unix_error: int | None = None
        self.resolve_error = False
        self.tcp_error: OSError | None = None
        self.tools: set[str] = set()
        self.cmdline = "console=tty1 root=/dev/mmcblk0p2"
        self.container = False
        self.opened: list[str] = []
        self.tcp_calls: list[tuple[str, int, float]] = []
        self.user_groups = [1000, 20]
        self.group_ids = {"wallcal-vision": 10003}
        self.unreadable: set[str] = set()
        self.interfaces = ["lo"]
        self.modules: dict[str, str] = {}
        self.unix_connects = 0
        self.socket_gid = 0
        self.route: str | None = None
        self.route_calls: list[float] = []
        # The agent's state file (never the real one), and the time now.
        self.state_path = "/nonexistent/wallcal-agent/state.json"
        self.now = datetime(2026, 10, 28, 12, 0, tzinfo=UTC)

    def stat(self, path: str) -> os.stat_result:
        if path in self.nodes:
            major, minor, gid = self.nodes[path]
            mode, rdev = stat.S_IFCHR | 0o660, os.makedev(major, minor)
        elif path in self.sockets:
            mode, rdev, gid = stat.S_IFSOCK | 0o770, 0, self.socket_gid
        elif path in self.files:
            mode, rdev, gid = stat.S_IFREG | 0o644, 0, 0
        else:
            raise FileNotFoundError(errno.ENOENT, "No such file or directory", path)
        return _stat(mode, gid, rdev)

    def open_device(self, path: str) -> None:
        self.opened.append(path)
        if path in self.open_errors:
            raise OSError(self.open_errors[path], os.strerror(self.open_errors[path]))

    def access(self, path: str, mode: int) -> bool:
        return path not in self.unreadable

    def import_module(self, name: str) -> str:
        if name not in self.modules:
            raise ModuleNotFoundError(f"No module named '{name}'", name=name)
        return self.modules[name]

    def connect_unix(self, path: str) -> None:
        self.unix_connects += 1
        if self.unix_error is not None:
            raise OSError(self.unix_error, os.strerror(self.unix_error))

    def resolve(self, host: str, port: int) -> None:
        if self.resolve_error:
            raise OSError(-2, "Name or service not known")

    def connect_tcp(self, host: str, port: int, timeout: float) -> None:
        self.tcp_calls.append((host, port, timeout))
        if self.tcp_error is not None:
            raise self.tcp_error

    def read_route(self, config: Config, timeout: float) -> str | None:
        self.route_calls.append(timeout)
        return self.route

    def probes(self, environ: dict[str, str] | None = None) -> Probes:
        return Probes(
            environ=environ or {},
            in_container=lambda: self.container,
            ids=lambda: (1000, 1000, self.user_groups),
            group_name=lambda gid: {20: "dialout", 44: "video", 997: "gpio", 998: "i2c", 10003: "wallcal-vision"}.get(
                gid
            ),
            glob=lambda pattern: [path for path in self.nodes if path.startswith(pattern.rstrip("*"))],
            realpath=lambda path: self.links.get(path, path),
            stat=self.stat,
            open_device=self.open_device,
            resolve=self.resolve,
            connect_tcp=self.connect_tcp,
            connect_unix=self.connect_unix,
            which=lambda name: f"/usr/bin/{name}" if name in self.tools else None,
            read_cmdline=lambda: self.cmdline,
            access=self.access,
            group_id=self.group_ids.get,
            net_interfaces=lambda: self.interfaces,
            import_module=self.import_module,
            read_route=self.read_route,
            state_path=self.state_path,
            now=lambda: self.now,
        )


def _stat(mode: int, gid: int, rdev: int) -> os.stat_result:
    return os.stat_result((mode, 0, 0, 1, 0, gid, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, rdev))


@pytest.fixture
def machine() -> FakeMachine:
    return FakeMachine()


def sensors(config: Config, **flags: bool) -> Config:
    return replace(config, sensors=SensorsConfig(**flags))


def uart_config(config: Config, device: str = "/dev/serial0") -> Config:
    presence = PresenceConfig(inputs=(PresenceInputConfig(id="a", type="ld2410_uart", uart=UartConfig(device=device)),))
    return replace(sensors(config, presence=True), presence=presence)


def one(results: list[Result], label: str) -> Result:
    return next(item for item in results if item.label == label)


def device(machine: FakeMachine, path: str = "/dev/gpiochip0") -> Result:
    return check_device("thing", path, machine.probes())


def text(result: Result) -> str:
    return " ".join([result.message, *result.hints])


# --- device nodes


def test_a_node_that_opens_is_ok_and_shows_the_symlink_numbers_and_group(machine: FakeMachine) -> None:
    machine.links["/dev/serial0"] = "/dev/ttyAMA0"
    machine.nodes["/dev/ttyAMA0"] = (204, 64, 20)

    result = device(machine, "/dev/serial0")

    assert result.status == OK
    assert result.message == "/dev/serial0 -> /dev/ttyAMA0 (204:64, group dialout (20))"
    assert machine.opened == ["/dev/ttyAMA0"]


def test_a_node_that_is_not_a_character_device_is_a_problem(machine: FakeMachine) -> None:
    machine.files.add("/dev/ttyUSB0")

    result = device(machine, "/dev/ttyUSB0")

    assert result.status == PROBLEM
    assert "not a device" in result.message
    assert machine.opened == []


@pytest.mark.parametrize(
    ("path", "words"),
    [
        ("/dev/i2c-1", "raspi-config, then Interface Options, I2C"),
        ("/dev/serial0", "Serial Port: no to a login shell"),
        ("/dev/ttyAMA0", "Serial Port: no to a login shell"),
        ("/dev/ttyS0", "Serial Port: no to a login shell"),
        ("/dev/ttyUSB0", "Plug the USB serial adapter in"),
        ("/dev/ttyACM0", "Plug the USB serial adapter in"),
        ("/dev/cec0", "HDMI 0"),
        ("/dev/gpiochip0", "Is this a Raspberry Pi"),
    ],
)
def test_a_missing_node_is_a_problem_with_a_hint_for_its_kind(machine: FakeMachine, path: str, words: str) -> None:
    result = device(machine, path)

    assert result.status == PROBLEM
    assert "missing" in result.message
    assert words in text(result)


def test_a_missing_serial0_link_target_gets_the_serial_hint(machine: FakeMachine) -> None:
    machine.links["/dev/serial0"] = "/dev/ttyAMA0"

    assert "raspi-config" in text(device(machine, "/dev/serial0"))


@pytest.mark.parametrize(
    ("path", "variable"),
    [("/dev/gpiochip4", "WALLCAL_GPIO_MAJOR=254"), ("/dev/cec0", "WALLCAL_CEC_MAJOR=254")],
)
def test_eperm_in_a_container_names_the_major_variable(machine: FakeMachine, path: str, variable: str) -> None:
    machine.container = True
    machine.nodes[path] = (254, 0, 997)
    machine.open_errors[path] = errno.EPERM

    result = device(machine, path)

    assert result.status == PROBLEM
    assert variable in text(result)
    assert "pi/.env" in text(result)
    assert "docker compose up -d" in text(result)


def test_eperm_in_a_container_for_another_node_names_the_device_cgroup_rule(machine: FakeMachine) -> None:
    machine.container = True
    machine.nodes["/dev/ttyUSB0"] = (188, 0, 20)
    machine.open_errors["/dev/ttyUSB0"] = errno.EPERM

    result = device(machine, "/dev/ttyUSB0")

    assert "c 188:* rw" in text(result)
    assert "device_cgroup_rules" in text(result)
    assert "docker-compose.override.yml" in text(result)


def test_eperm_outside_a_container_is_just_reported(machine: FakeMachine) -> None:
    machine.nodes["/dev/gpiochip0"] = (254, 0, 997)
    machine.open_errors["/dev/gpiochip0"] = errno.EPERM

    result = device(machine)

    assert result.status == PROBLEM
    assert "Operation not permitted" in result.message
    assert result.hints == ()


def test_eacces_in_a_container_says_to_restart_the_agent(machine: FakeMachine) -> None:
    machine.container = True
    machine.nodes["/dev/i2c-1"] = (89, 1, 998)
    machine.open_errors["/dev/i2c-1"] = errno.EACCES

    result = device(machine, "/dev/i2c-1")

    assert result.status == PROBLEM
    assert "Group i2c owns it" in text(result)
    assert "docker compose restart agent" in text(result)
    assert "usermod" not in text(result)


def test_eacces_outside_a_container_says_to_add_the_group(machine: FakeMachine) -> None:
    machine.nodes["/dev/i2c-1"] = (89, 1, 998)
    machine.open_errors["/dev/i2c-1"] = errno.EACCES

    result = device(machine, "/dev/i2c-1")

    assert "sudo usermod -aG i2c wallcal-agent" in text(result)
    assert "sudo systemctl restart wallcal-agent" in text(result)


def test_eacces_with_an_unknown_group_shows_its_number(machine: FakeMachine) -> None:
    machine.nodes["/dev/i2c-1"] = (89, 1, 4242)
    machine.open_errors["/dev/i2c-1"] = errno.EACCES

    assert "usermod -aG 4242 " in text(device(machine, "/dev/i2c-1"))


def test_a_busy_node_is_ok_and_says_it_is_in_use(machine: FakeMachine) -> None:
    machine.nodes["/dev/ttyAMA0"] = (204, 64, 20)
    machine.open_errors["/dev/ttyAMA0"] = errno.EBUSY

    result = device(machine, "/dev/ttyAMA0")

    assert result.status == OK
    assert "in use" in result.message


def test_another_open_error_is_a_problem_with_its_text(machine: FakeMachine) -> None:
    machine.nodes["/dev/ttyAMA0"] = (204, 64, 20)
    machine.open_errors["/dev/ttyAMA0"] = errno.EIO

    result = device(machine, "/dev/ttyAMA0")

    assert result.status == PROBLEM
    assert "Input/output error" in result.message


# --- the checks a config turns on


def test_with_only_mqtt_it_says_nothing_else_is_on(config: Config, machine: FakeMachine) -> None:
    results = run_checks(config, machine.probes())

    assert [item.status for item in results] == [OK, "info", "info"]
    assert "only MQTT" in results[1].message
    assert results[2].label == "Screen timetable"


def test_devices_are_labelled_by_what_uses_them(config: Config, machine: FakeMachine) -> None:
    machine.nodes.update({"/dev/gpiochip0": (254, 0, 997), "/dev/i2c-1": (89, 1, 998)})
    full = replace(sensors(config, button=True, light=True), light=LightConfig(bus=1))

    results = run_checks(full, machine.probes())

    assert one(results, "GPIO chip for the button").status == OK
    assert one(results, "light sensor (I2C bus)").status == OK


def test_a_uart_input_is_labelled_with_its_id(config: Config, machine: FakeMachine) -> None:
    machine.nodes["/dev/ttyUSB0"] = (188, 0, 20)

    results = run_checks(uart_config(config, "/dev/ttyUSB0"), machine.probes())

    assert one(results, "presence input a (serial port)").status == OK


def test_the_cec_backend_checks_cec_client_and_the_nodes(config: Config, machine: FakeMachine) -> None:
    cec = replace(config, screen=ScreenConfig(backend="cec"))
    machine.nodes["/dev/cec0"] = (239, 0, 44)

    missing_tool = run_checks(cec, machine.probes())
    machine.tools.add("cec-client")
    with_tool = run_checks(cec, machine.probes())

    assert one(missing_tool, "Screen tool").status == PROBLEM
    assert one(with_tool, "Screen tool").status == OK
    assert one(with_tool, "screen (HDMI CEC)").status == OK


def cec_with_tool(config: Config, machine: FakeMachine) -> Config:
    machine.nodes["/dev/cec0"] = (239, 0, 44)
    machine.tools.add("cec-client")
    return replace(config, screen=ScreenConfig(backend="cec"))


def test_cec_with_home_assistant_switching_power_is_a_warning_with_a_hint(config: Config, machine: FakeMachine) -> None:
    cec = cec_with_tool(config, machine)
    machine.route = "homeassistant"

    results = run_checks(cec, machine.probes())

    warning = one(results, "Monitor power")
    assert warning.status == doctor.INFO
    assert warning.message.startswith("warning: ")
    assert "screen.backend: black" in warning.hints[0]
    assert "monitor.power: false" in warning.hints[0]
    assert machine.route_calls == [doctor.ROUTE_WAIT_SECONDS]


@pytest.mark.parametrize("route", [None, "agent", "", "HA"])
def test_cec_with_the_agent_switching_power_or_no_word_is_quiet(
    config: Config, machine: FakeMachine, route: str | None
) -> None:
    cec = cec_with_tool(config, machine)
    machine.route = route

    results = run_checks(cec, machine.probes())

    assert all(item.label != "Monitor power" for item in results)
    assert machine.route_calls == [doctor.ROUTE_WAIT_SECONDS]


@pytest.mark.parametrize("backend", ["black", "output"])
def test_the_route_is_not_read_without_the_cec_backend(config: Config, machine: FakeMachine, backend: str) -> None:
    machine.route = "homeassistant"
    machine.tools.add("wlopm")

    run_checks(replace(config, screen=ScreenConfig(backend=backend)), machine.probes())

    assert machine.route_calls == []


def test_the_route_is_not_read_when_the_broker_cannot_be_reached(config: Config, machine: FakeMachine) -> None:
    cec = cec_with_tool(config, machine)
    machine.route = "homeassistant"
    machine.tcp_error = ConnectionRefusedError(errno.ECONNREFUSED, "Connection refused")

    results = run_checks(cec, machine.probes())

    assert machine.route_calls == []
    assert all(item.label != "Monitor power" for item in results)


def test_a_route_that_cannot_be_read_does_not_break_the_report(config: Config, machine: FakeMachine) -> None:
    cec = cec_with_tool(config, machine)

    def broken(config: Config, timeout: float) -> str | None:
        raise OSError("boom")

    probes = replace(machine.probes(), read_route=broken)

    results = run_checks(cec, probes)

    assert one(results, "MQTT broker").status == OK
    assert all(item.label != "Monitor power" for item in results)


def camera_config(config: Config, person: CameraPerson | None = None, *, mqtt: bool = False) -> Config:
    settings = CameraSettings() if person is None else CameraSettings(person=person)
    inputs = [PresenceInputConfig(id="cam", type="camera", camera=settings)]
    if mqtt:
        inputs.append(PresenceInputConfig(id="z2m", type="mqtt"))
    return replace(sensors(config, presence=True), presence=PresenceConfig(inputs=tuple(inputs)))


def test_camera_and_mqtt_inputs_are_info_lines(config: Config, machine: FakeMachine) -> None:
    machine.user_groups.append(10003)
    machine.files.add(CameraPerson().model)
    results = run_checks(camera_config(config, mqtt=True), machine.probes())

    assert [item.status for item in results] == [OK, "info", OK, OK, "info", "info"]
    assert "vision service opens it" in one(results, "Presence input cam").message
    assert "broker" in one(results, "Presence input z2m").message


def test_a_camera_input_says_how_to_check_the_camera(config: Config, machine: FakeMachine) -> None:
    results = run_checks(camera_config(config), machine.probes())
    assert "camera /dev/video0" in one(results, "Presence input cam").message
    assert "sudo -u wallcal-vision /opt/wallcal-agent/venv/bin/wallcal-vision doctor" in text(
        one(results, "Presence input cam")
    )

    machine.container = True
    results = run_checks(camera_config(config), machine.probes())
    assert "docker compose run --rm vision wallcal-vision doctor" in text(one(results, "Presence input cam"))


def test_the_socket_group_must_be_one_of_the_users(config: Config, machine: FakeMachine) -> None:
    not_in = one(run_checks(camera_config(config), machine.probes()), "Vision socket group")
    assert not_in.status == PROBLEM
    assert "install.sh --vision" in text(not_in)

    machine.user_groups.append(10003)
    assert one(run_checks(camera_config(config), machine.probes()), "Vision socket group").status == OK

    machine.group_ids.clear()
    machine.container = True
    missing = one(run_checks(camera_config(config), machine.probes()), "Vision socket group")
    assert missing.status == PROBLEM
    assert "docker compose pull" in text(missing)


def test_the_model_is_checked_only_with_person_detection_on(config: Config, machine: FakeMachine) -> None:
    machine.files.add(CameraPerson().model)
    present = one(run_checks(camera_config(config), machine.probes()), "Person model")
    assert present.status == OK
    assert "0.0 MB" in present.message

    off = one(run_checks(camera_config(config, CameraPerson(enabled=False)), machine.probes()), "Person model")
    assert off.status == "info"
    assert "motion only" in off.message


def test_a_missing_model_is_a_problem(config: Config, machine: FakeMachine) -> None:
    systemd = one(run_checks(camera_config(config), machine.probes()), "Person model")
    assert systemd.status == PROBLEM
    assert "Camera section" in text(systemd)

    machine.container = True
    elsewhere = one(run_checks(camera_config(config), machine.probes()), "Person model")
    assert "pi/models/person.onnx" in text(elsewhere)
    assert "see only /models" in text(elsewhere)

    under_models = CameraPerson(model="/models/person.onnx")
    inside = one(run_checks(camera_config(config, under_models), machine.probes()), "Person model")
    assert "pi/models/person.onnx" in text(inside)
    assert "see only" not in text(inside)


def test_a_model_this_user_can_t_reach_is_only_information(config: Config, machine: FakeMachine) -> None:
    def refuse(path: str) -> os.stat_result:
        raise PermissionError(errno.EACCES, "Permission denied", path)

    probes = replace(machine.probes(), stat=refuse)
    result = one(run_checks(camera_config(config), probes), "Person model")
    assert result.status == "info"
    assert "as its own user" in result.message


# --- the camera's device node


def test_video_nodes_have_their_own_hints(machine: FakeMachine) -> None:
    missing = device(machine, "/dev/video0")
    assert missing.status == PROBLEM
    assert "Plug the webcam in" in text(missing)

    machine.container = True
    machine.nodes["/dev/video0"] = (81, 0, 44)
    machine.open_errors["/dev/video0"] = errno.EPERM
    refused = device(machine, "/dev/video0")
    assert "video4linux (major 81)" in text(refused)
    assert "device_cgroup_rules under vision" in text(refused)


@pytest.mark.parametrize(
    ("container", "expected"),
    [
        (True, "Set WALLCAL_VIDEO_GID=44 in pi/.env, then run docker compose up -d."),
        (False, "sudo usermod -aG video wallcal-vision, then sudo systemctl restart wallcal-vision"),
    ],
)
def test_the_vision_service_gets_its_own_group_hints(machine: FakeMachine, container: bool, expected: str) -> None:
    machine.container = container
    machine.nodes["/dev/video0"] = (81, 0, 44)
    machine.open_errors["/dev/video0"] = errno.EACCES

    result = check_device("Camera", "/dev/video0", machine.probes(), service="vision")
    assert result.status == PROBLEM
    assert expected in text(result)
    assert "wallcal-agent" not in text(result)
    assert "restart agent" in text(check_device("Camera", "/dev/video0", machine.probes())) or not container


# --- the serial console


@pytest.mark.parametrize(
    "cmdline", ["console=serial0,115200 console=tty1", "quiet console=ttyAMA10,115200", "console=ttyS0"]
)
def test_a_serial_console_on_a_uart_port_is_a_problem(config: Config, machine: FakeMachine, cmdline: str) -> None:
    machine.nodes["/dev/ttyAMA0"] = (204, 64, 20)
    machine.links["/dev/serial0"] = "/dev/ttyAMA0"
    machine.cmdline = cmdline

    results = run_checks(uart_config(config), machine.probes())

    result = one(results, "Serial console")
    assert result.status == PROBLEM
    assert "raspi-config" in text(result)
    assert "reboot" in text(result)


def test_no_serial_console_is_ok(config: Config, machine: FakeMachine) -> None:
    machine.nodes["/dev/ttyAMA0"] = (204, 64, 20)

    assert one(run_checks(uart_config(config, "/dev/ttyAMA0"), machine.probes()), "Serial console").status == OK


def test_a_usb_adapter_is_not_checked_for_a_console(config: Config, machine: FakeMachine) -> None:
    machine.nodes["/dev/ttyUSB0"] = (188, 0, 20)
    machine.cmdline = "console=serial0,115200"

    results = run_checks(uart_config(config, "/dev/ttyUSB0"), machine.probes())

    assert all(item.label != "Serial console" for item in results)


def test_an_unreadable_cmdline_adds_no_line(config: Config, machine: FakeMachine) -> None:
    def broken() -> str:
        raise FileNotFoundError("/proc/cmdline")

    machine.nodes["/dev/ttyAMA0"] = (204, 64, 20)
    probes = machine.probes()
    probes.read_cmdline = broken

    results = run_checks(uart_config(config, "/dev/ttyAMA0"), probes)

    assert all(item.label != "Serial console" for item in results)


def test_an_ld2420_input_counts_for_the_console_too(config: Config, machine: FakeMachine) -> None:
    machine.nodes["/dev/ttyAMA0"] = (204, 64, 20)
    machine.cmdline = "console=ttyAMA0,115200"
    presence = PresenceConfig(
        inputs=(PresenceInputConfig(id="b", type="ld2420_uart", ld2420=Ld2420Config(device="/dev/ttyAMA0")),)
    )

    results = run_checks(replace(sensors(config, presence=True), presence=presence), machine.probes())

    assert one(results, "Serial console").status == PROBLEM


# --- the output backend


@pytest.fixture
def output(config: Config) -> Config:
    return replace(config, screen=ScreenConfig(backend="output", output=OutputConfig(tool="wlopm")))


SOCKET = "/run/user/1000/wayland-0"


def test_the_output_backend_is_ok_with_the_tool_and_a_socket_that_accepts(output: Config, machine: FakeMachine) -> None:
    machine.tools.add("wlopm")
    machine.sockets.add(SOCKET)

    results = run_checks(output, machine.probes())

    assert [item.status for item in results] == [OK, OK, OK, "info"]


def test_a_missing_tool_is_a_problem(output: Config, machine: FakeMachine) -> None:
    machine.sockets.add(SOCKET)

    result = one(run_checks(output, machine.probes()), "Screen tool")

    assert result.status == PROBLEM
    assert "wlopm" in text(result)


def test_the_other_tool_is_looked_for_when_configured(config: Config, machine: FakeMachine) -> None:
    machine.tools.add("wlopm")
    other = replace(config, screen=ScreenConfig(backend="output", output=OutputConfig(tool="wlr-randr")))

    assert "wlr-randr" in one(run_checks(other, machine.probes()), "Screen tool").message


def test_a_missing_socket_says_the_kiosk_is_not_running(output: Config, machine: FakeMachine) -> None:
    result = one(run_checks(output, machine.probes()), "Wayland socket")

    assert result.status == PROBLEM
    assert "kiosk is not running" in text(result)
    assert "/run/user in pi/docker-compose.yml" not in text(result)


def test_a_missing_socket_in_a_container_mentions_the_shared_folder(output: Config, machine: FakeMachine) -> None:
    machine.container = True

    assert "/run/user in pi/docker-compose.yml" in text(one(run_checks(output, machine.probes()), "Wayland socket"))


def test_a_socket_path_that_is_a_file_is_a_problem(output: Config, machine: FakeMachine) -> None:
    machine.files.add(SOCKET)

    result = one(run_checks(output, machine.probes()), "Wayland socket")

    assert result.status == PROBLEM
    assert "not a socket" in result.message


def test_a_socket_that_refuses_access_in_a_container_names_the_kiosk_setup(
    output: Config, machine: FakeMachine
) -> None:
    machine.container = True
    machine.sockets.add(SOCKET)
    machine.unix_error = errno.EACCES

    result = one(run_checks(output, machine.probes()), "Wayland socket")

    assert result.status == PROBLEM
    assert "uid 10001" in text(result)
    assert "WALLCAL_KIOSK_AGENT_UID" in text(result)
    assert "kiosk/setup.sh" in text(result)


def test_a_socket_that_refuses_access_outside_a_container_names_the_agent_user(
    output: Config, machine: FakeMachine
) -> None:
    machine.sockets.add(SOCKET)
    machine.unix_error = errno.EACCES

    result = one(run_checks(output, machine.probes()), "Wayland socket")

    assert "wallcal-agent user" in text(result)
    assert "restart the kiosk" in text(result)


def test_a_socket_nothing_listens_on_is_a_problem(output: Config, machine: FakeMachine) -> None:
    machine.sockets.add(SOCKET)
    machine.unix_error = errno.ECONNREFUSED

    result = one(run_checks(output, machine.probes()), "Wayland socket")

    assert result.status == PROBLEM
    assert "compositor is not running" in text(result)


# --- the broker


def test_mqtt_connects_to_the_host_and_port_with_a_timeout(config: Config, machine: FakeMachine) -> None:
    result = run_checks(config, machine.probes())[0]

    assert result.status == OK
    assert machine.tcp_calls == [("broker.test", 1883, 3.0)]


def test_mqtt_that_does_not_resolve_is_a_problem(config: Config, machine: FakeMachine) -> None:
    machine.resolve_error = True

    result = run_checks(config, machine.probes())[0]

    assert result.status == PROBLEM
    assert "can't be found" in result.message
    assert ".local" not in text(result)
    assert machine.tcp_calls == []


def test_a_local_name_in_a_container_gets_the_mdns_hint(config: Config, machine: FakeMachine) -> None:
    machine.resolve_error = True
    machine.container = True
    local = replace(config, mqtt=replace(config.mqtt, host="homeserver.local"))

    result = run_checks(local, machine.probes())[0]

    assert ".local names don't resolve inside a container" in text(result)
    assert "IP address" in text(result)


def test_a_local_name_outside_a_container_gets_no_mdns_hint(config: Config, machine: FakeMachine) -> None:
    machine.resolve_error = True
    local = replace(config, mqtt=replace(config.mqtt, host="homeserver.local"))

    assert "inside a container" not in text(run_checks(local, machine.probes())[0])


def test_a_refused_connection_names_the_host_and_port(config: Config, machine: FakeMachine) -> None:
    machine.tcp_error = ConnectionRefusedError(errno.ECONNREFUSED, "Connection refused")

    result = run_checks(config, machine.probes())[0]

    assert result.status == PROBLEM
    assert "broker.test:1883" in result.message
    assert "connection refused" in result.message


def test_a_timeout_is_a_problem(config: Config, machine: FakeMachine) -> None:
    machine.tcp_error = TimeoutError("timed out")

    result = run_checks(config, machine.probes())[0]

    assert result.status == PROBLEM
    assert "timed out" in result.message


# --- the command


def write_config(tmp_path: Path, extra: str = "") -> Path:
    path = tmp_path / "agent.yaml"
    path.write_text(
        f"display_id: hall\nmqtt:\n  host: broker.test\n  username: wallcal-user\n  password: {PASSWORD}\n{extra}"
    )
    return path


def test_all_good_prints_the_user_the_config_and_no_problems(
    tmp_path: Path, machine: FakeMachine, capsys: pytest.CaptureFixture[str]
) -> None:
    machine.container = True

    code = doctor.main(["--config", str(write_config(tmp_path))], machine.probes({"WALLCAL_SCREEN_BACKEND": "black"}))

    out = capsys.readouterr().out.splitlines()
    assert code == 0
    assert out[0] == "Running as uid 1000, gid 1000, groups dialout, 1000; in a Docker container."
    assert out[1].endswith("is good. Settings from the environment: screen.backend.")
    assert out[-1] == "No problems found."


def test_doctor_says_when_the_broker_is_the_server_profiles(
    tmp_path: Path, machine: FakeMachine, capsys: pytest.CaptureFixture[str]
) -> None:
    path = tmp_path / "agent.yaml"
    path.write_text("display_id: hall\n")

    doctor.main(["--config", str(path)], machine.probes({"WALLCAL_COMPOSE_PROFILES": "server"}))

    assert "The broker, mosquitto, is the server profile's." in capsys.readouterr().out


def test_problems_are_counted_with_the_right_wording(
    tmp_path: Path, machine: FakeMachine, capsys: pytest.CaptureFixture[str]
) -> None:
    path = write_config(tmp_path, "sensors:\n  light: true\n")
    machine.tcp_error = ConnectionRefusedError(errno.ECONNREFUSED, "Connection refused")

    assert doctor.main(["--config", str(path)], machine.probes()) == 1
    assert capsys.readouterr().out.splitlines()[-1] == "2 problems found."

    machine.tcp_error = None
    assert doctor.main(["--config", str(path)], machine.probes()) == 1
    assert capsys.readouterr().out.splitlines()[-1] == "1 problem found."


def test_a_bad_config_names_the_file_and_exits_2(
    tmp_path: Path, machine: FakeMachine, capsys: pytest.CaptureFixture[str]
) -> None:
    path = tmp_path / "agent.yaml"
    path.write_text("display_id: hall\n")

    code = doctor.main(["--config", str(path)], machine.probes())

    captured = capsys.readouterr()
    assert code == 2
    assert f"config {path}:" in captured.err
    assert "found" not in captured.out


def test_the_report_never_shows_the_mqtt_login(
    tmp_path: Path, machine: FakeMachine, capsys: pytest.CaptureFixture[str]
) -> None:
    environ = {"WALLCAL_MQTT_USERNAME": "env-user", "WALLCAL_MQTT_PASSWORD": "env-" + PASSWORD}
    machine.tcp_error = ConnectionRefusedError(errno.ECONNREFUSED, "Connection refused")

    doctor.main(["--config", str(write_config(tmp_path))], machine.probes(environ))

    captured = capsys.readouterr()
    shown = captured.out + captured.err
    assert "mqtt.password" in shown
    for secret in (PASSWORD, "wallcal-user", "env-user", "env-" + PASSWORD):
        assert secret not in shown


def test_the_report_lines_are_aligned(tmp_path: Path, machine: FakeMachine, capsys: pytest.CaptureFixture[str]) -> None:
    path = write_config(tmp_path, "sensors:\n  light: true\n")

    doctor.main(["--config", str(path)], machine.probes())

    lines = capsys.readouterr().out.splitlines()
    assert any(line.startswith("ok       MQTT broker             ") for line in lines)
    assert any(line.startswith("problem  light sensor (I2C bus)  ") for line in lines)
    assert any(line.startswith("         I2C is off.") for line in lines)


def test_doctor_runs_through_the_cli(
    tmp_path: Path, machine: FakeMachine, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(doctor, "Probes", lambda: machine.probes())

    code = cli.main(["doctor", "--config", str(write_config(tmp_path))])

    assert code == 0
    assert "No problems found." in capsys.readouterr().out


def test_the_help_says_how_to_run_it(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit):
        doctor.main(["--help"])

    out = " ".join(capsys.readouterr().out.split())
    assert "sudo -u wallcal-agent /opt/wallcal-agent/venv/bin/wallcal-agent doctor" in out
    assert "docker compose run --rm agent wallcal-agent doctor" in out


def test_the_help_of_the_agent_mentions_doctor(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit):
        cli.main(["--help"])

    # No spaces: the help may wrap a line at the hyphen in "wallcal-agent".
    assert "doctor`checksthatthismachine" in "".join(capsys.readouterr().out.split())


# The screen timetable

TIMETABLE_LABEL = "Screen timetable"


def timetable_file(tmp_path: Path, *windows: tuple[str, str, bool]) -> str:
    payload = {
        "windows": [{"start": start, "end": end, "wake_on_presence": wake} for start, end, wake in windows],
        "generated_at": "2026-10-28T12:00:00.000Z",
    }
    path = tmp_path / "state.json"
    path.write_text(json.dumps({"screen_schedule": json.dumps(payload)}))
    return str(path)


def local(text: str) -> str:
    """An instant of the contract as doctor shows it: in the machine's local time."""
    return datetime.fromisoformat(text.replace("Z", "+00:00")).astimezone().strftime("%Y-%m-%d %H:%M")


def timetable_message(config: Config, machine: FakeMachine) -> str:
    result = check_screen_timetable(config, machine.probes())
    assert result is not None
    assert result.label == TIMETABLE_LABEL
    assert result.status == "info"
    assert result.hints == ()
    return result.message


def test_no_timetable_kept_yet_is_an_info_line(config: Config, machine: FakeMachine) -> None:
    assert timetable_message(config, machine) == "none kept yet (the app sends it over MQTT)"


def test_the_timetable_line_is_the_last_of_run_checks(config: Config, machine: FakeMachine) -> None:
    results = run_checks(config, machine.probes())

    assert results[-1] == Result("info", TIMETABLE_LABEL, "none kept yet (the app sends it over MQTT)")


def test_there_is_no_timetable_line_when_the_fallback_is_off(
    config: Config, machine: FakeMachine, tmp_path: Path
) -> None:
    machine.state_path = timetable_file(tmp_path, ("2026-10-28T21:00:00.000Z", "2026-10-29T05:30:00.000Z", False))
    off = replace(config, fallback=FallbackConfig(enabled=False))

    assert check_screen_timetable(off, machine.probes()) is None
    assert all(item.label != TIMETABLE_LABEL for item in run_checks(off, machine.probes()))


def test_the_next_window_is_shown_in_local_time_with_how_many_are_kept(
    config: Config, machine: FakeMachine, tmp_path: Path
) -> None:
    machine.state_path = timetable_file(
        tmp_path,
        ("2026-10-28T21:00:00.000Z", "2026-10-29T05:30:00.000Z", False),
        ("2026-10-29T21:00:00.000Z", "2026-10-30T05:30:00.000Z", True),
    )

    assert timetable_message(config, machine) == (
        f"the next screen-off time is {local('2026-10-28T21:00:00Z')}\u2013{local('2026-10-29T05:30:00Z')} "
        "(local time), 2 kept"
    )


def test_a_next_window_that_presence_may_wake_says_so(config: Config, machine: FakeMachine, tmp_path: Path) -> None:
    machine.state_path = timetable_file(tmp_path, ("2026-10-28T21:00:00.000Z", "2026-10-29T05:30:00.000Z", True))

    assert timetable_message(config, machine).endswith("(local time), 1 kept (presence may wake it)")


def test_inside_a_window_it_says_the_screen_is_off_until_the_end(
    config: Config, machine: FakeMachine, tmp_path: Path
) -> None:
    machine.state_path = timetable_file(
        tmp_path,
        ("2026-10-28T11:00:00.000Z", "2026-10-28T13:00:00.000Z", False),
        ("2026-10-29T21:00:00.000Z", "2026-10-30T05:30:00.000Z", False),
    )

    assert timetable_message(config, machine) == (
        f"screen off now until {local('2026-10-28T13:00:00Z')} (local time), 2 kept"
    )


def test_inside_a_wake_window_it_says_presence_may_wake_it(
    config: Config, machine: FakeMachine, tmp_path: Path
) -> None:
    machine.state_path = timetable_file(tmp_path, ("2026-10-28T12:00:00.000Z", "2026-10-28T13:00:00.000Z", True))

    assert timetable_message(config, machine) == (
        f"screen off now until {local('2026-10-28T13:00:00Z')} (local time), 1 kept (presence may wake it)"
    )


def test_windows_already_over_are_not_counted_or_shown(config: Config, machine: FakeMachine, tmp_path: Path) -> None:
    machine.state_path = timetable_file(
        tmp_path,
        ("2026-10-27T21:00:00.000Z", "2026-10-28T05:30:00.000Z", False),
        ("2026-10-28T21:00:00.000Z", "2026-10-29T05:30:00.000Z", False),
    )

    assert timetable_message(config, machine) == (
        f"the next screen-off time is {local('2026-10-28T21:00:00Z')}\u2013{local('2026-10-29T05:30:00Z')} "
        "(local time), 1 kept"
    )


def test_a_timetable_that_has_all_passed_says_so(config: Config, machine: FakeMachine, tmp_path: Path) -> None:
    machine.state_path = timetable_file(tmp_path, ("2026-10-27T21:00:00.000Z", "2026-10-28T05:30:00.000Z", False))

    assert timetable_message(config, machine) == "all kept screen-off times are past"


def test_a_window_that_ends_exactly_now_is_past(config: Config, machine: FakeMachine, tmp_path: Path) -> None:
    machine.state_path = timetable_file(tmp_path, ("2026-10-28T11:00:00.000Z", "2026-10-28T12:00:00.000Z", False))

    assert timetable_message(config, machine) == "all kept screen-off times are past"


def test_a_timetable_with_no_windows_says_there_are_none(config: Config, machine: FakeMachine, tmp_path: Path) -> None:
    machine.state_path = timetable_file(tmp_path)

    assert timetable_message(config, machine) == "the app's schedule has no screen-off times"


def test_a_bad_saved_timetable_is_an_info_line_and_not_a_crash(
    config: Config, machine: FakeMachine, tmp_path: Path
) -> None:
    path = tmp_path / "state.json"
    path.write_text(json.dumps({"screen_schedule": "{not a timetable"}))
    machine.state_path = str(path)

    assert "is not valid" in timetable_message(config, machine)


def test_an_unreadable_state_file_is_none_kept(config: Config, machine: FakeMachine, tmp_path: Path) -> None:
    path = tmp_path / "state.json"
    path.write_text("{not json")
    machine.state_path = str(path)

    assert timetable_message(config, machine) == "none kept yet (the app sends it over MQTT)"


def test_the_default_state_path_and_clock_are_the_real_ones() -> None:
    probes = Probes()

    assert probes.state_path == "/var/lib/wallcal-agent/state.json"
    assert probes.now().tzinfo is not None
