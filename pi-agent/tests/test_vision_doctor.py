import errno
from dataclasses import replace
from pathlib import Path

import pytest

from wallcal_agent import doctor
from wallcal_agent.doctor import INFO, OK, PROBLEM, Result
from wallcal_agent.vision import doctor as vision_doctor
from wallcal_agent.vision import service
from wallcal_agent.vision.protocol import DEFAULT_MODEL_PATH, SOCKET_PATH

from .test_doctor import FakeMachine, one, text


@pytest.fixture
def machine() -> FakeMachine:
    """A machine as a good vision container is: a camera in group 44, both runtimes, the socket and no network."""
    fake = FakeMachine()
    fake.nodes["/dev/video0"] = (81, 0, 44)
    fake.modules = {"cv2": "4.9.0", "onnxruntime": "1.17.1"}
    fake.sockets.add(SOCKET_PATH)
    fake.socket_gid = 10003
    fake.files.add(DEFAULT_MODEL_PATH)
    fake.user_groups = [10002, 44, 10003]
    return fake


def run(machine: FakeMachine, devices: tuple[str, ...] = (), model: str = DEFAULT_MODEL_PATH) -> list[Result]:
    return vision_doctor.run_checks(devices, model, SOCKET_PATH, machine.probes())


def test_a_good_machine_has_no_problems(machine: FakeMachine) -> None:
    results = run(machine)

    assert [item.status for item in results] == [OK, OK, OK, OK, OK, OK]
    assert "cv2 4.9.0" in one(results, "OpenCV").message
    assert "onnxruntime 1.17.1" in one(results, "onnxruntime").message
    assert "no network" in one(results, "Network").message


def test_it_checks_every_video_node_unless_told_which(machine: FakeMachine) -> None:
    machine.nodes["/dev/video2"] = (81, 2, 44)
    machine.nodes["/dev/media0"] = (250, 0, 44)

    run(machine)
    assert machine.opened == ["/dev/video0", "/dev/video2"]

    machine.opened.clear()
    run(machine, devices=("/dev/video2",))
    assert machine.opened == ["/dev/video2"]


def test_no_camera_is_a_problem(machine: FakeMachine) -> None:
    del machine.nodes["/dev/video0"]

    result = one(run(machine), "Camera")

    assert result.status == PROBLEM
    assert result.message == "no camera found"


def test_a_camera_the_user_can_t_open_gets_the_vision_hint(machine: FakeMachine) -> None:
    machine.container = True
    machine.open_errors["/dev/video0"] = errno.EACCES

    result = one(run(machine), "Camera")

    assert result.status == PROBLEM
    assert "Set WALLCAL_VIDEO_GID=44 in pi/.env" in text(result)


def test_opencv_is_needed_and_onnxruntime_is_not(machine: FakeMachine) -> None:
    machine.modules = {}

    results = run(machine)

    assert one(results, "OpenCV").status == PROBLEM
    assert "install.sh --vision" in text(one(results, "OpenCV"))
    assert one(results, "onnxruntime").status == INFO
    assert "runtime: opencv" in text(one(results, "onnxruntime"))


def test_a_missing_model_means_motion_only(machine: FakeMachine) -> None:
    machine.files.clear()
    machine.container = True

    result = one(run(machine), "Person model")

    assert result.status == INFO
    assert "motion only" in result.message
    assert "pi/models/person.onnx" in text(result)


def test_a_model_the_service_can_t_read_is_a_problem(machine: FakeMachine) -> None:
    machine.unreadable.add(DEFAULT_MODEL_PATH)

    result = one(run(machine), "Person model")

    assert result.status == PROBLEM
    assert "can't be read" in result.message


def test_the_model_is_only_read_by_path(machine: FakeMachine) -> None:
    machine.files.add("/models/other.onnx")

    result = one(run(machine, model="/models/other.onnx"), "Person model")

    assert result.status == OK
    assert result.message.startswith("/models/other.onnx (")


def test_a_missing_socket_is_a_problem(machine: FakeMachine) -> None:
    machine.sockets.clear()

    result = one(run(machine), "Agent socket")

    assert result.status == PROBLEM
    assert "is the agent running" in text(result).lower()


def test_a_socket_path_that_is_not_a_socket_is_a_problem(machine: FakeMachine) -> None:
    machine.sockets.clear()
    machine.files.add(SOCKET_PATH)

    assert one(run(machine), "Agent socket").message.endswith("is not a socket")


def test_a_socket_this_user_can_t_use_is_a_problem(machine: FakeMachine) -> None:
    machine.unreadable.add(SOCKET_PATH)
    machine.container = True

    result = one(run(machine), "Agent socket")

    assert result.status == PROBLEM
    assert "10003" in text(result)

    machine.container = False
    assert "install.sh --vision" in text(one(run(machine), "Agent socket"))


def test_it_looks_at_the_socket_without_connecting(machine: FakeMachine) -> None:
    # The agent drops its live vision connection for any new one, so doctor must only stat and check access.
    run(machine)

    assert machine.unix_connects == 0


def test_the_socket_line_says_who_may_connect(machine: FakeMachine) -> None:
    result = one(run(machine), "Agent socket")

    assert result.status == OK
    assert (
        result.message
        == f"{SOCKET_PATH} exists and this user may connect to it (srwxrwx---, group wallcal-vision (10003))"
    )


def test_a_network_in_the_container_is_a_problem(machine: FakeMachine) -> None:
    machine.interfaces = ["lo", "eth0"]
    machine.container = True

    result = one(run(machine), "Network")

    assert result.status == PROBLEM
    assert "network_mode: none" in text(result)


def test_a_network_under_systemd_is_only_information(machine: FakeMachine) -> None:
    machine.interfaces = ["lo", "wlan0"]

    assert one(run(machine), "Network").status == INFO


def test_main_prints_the_report_and_exits_0_when_all_is_well(
    machine: FakeMachine, capsys: pytest.CaptureFixture[str]
) -> None:
    assert vision_doctor.main([], machine.probes()) == 0

    out = capsys.readouterr().out
    assert out.startswith("Running as uid 1000")
    assert out.rstrip().endswith("No problems found.")


def test_main_exits_1_and_counts_the_problems(machine: FakeMachine, capsys: pytest.CaptureFixture[str]) -> None:
    del machine.nodes["/dev/video0"]
    machine.sockets.clear()

    assert vision_doctor.main([], machine.probes()) == 1

    assert capsys.readouterr().out.rstrip().endswith("2 problems found.")


def test_main_takes_device_and_model_options(machine: FakeMachine, capsys: pytest.CaptureFixture[str]) -> None:
    machine.nodes["/dev/video4"] = (81, 4, 44)
    machine.files.add("/srv/m.onnx")

    assert vision_doctor.main(["--device", "/dev/video4", "--model", "/srv/m.onnx"], machine.probes()) == 0

    assert machine.opened == ["/dev/video4"]
    assert "/srv/m.onnx" in capsys.readouterr().out


def test_the_default_model_follows_the_models_folder(machine: FakeMachine, capsys: pytest.CaptureFixture[str]) -> None:
    machine.files.add("/models/person.onnx")
    probes = replace(machine.probes(), environ={"WALLCAL_MODELS_DIR": "/models"})

    assert vision_doctor.main([], probes) == 0

    assert "/models/person.onnx" in capsys.readouterr().out


def test_the_service_hands_doctor_its_arguments(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[list[str]] = []
    monkeypatch.setattr(vision_doctor, "main", lambda argv: seen.append(list(argv)) or 7)

    assert service.main(["doctor", "--device", "/dev/video1"]) == 7
    assert seen == [["--device", "/dev/video1"]]


def test_doctor_neither_reads_the_agent_config_nor_imports_the_runtimes() -> None:
    source = Path(vision_doctor.__file__).read_text(encoding="utf-8")

    assert "load_config" not in source
    assert "import cv2" not in source
    assert "import onnxruntime" not in source
    assert doctor.Probes().import_module is doctor._import_module


def test_the_real_probes_report_a_missing_module() -> None:
    with pytest.raises(ImportError):
        doctor._import_module("wallcal_no_such_module")
    assert doctor._import_module("json")


def test_the_real_socket_check_does_not_connect_to_a_plain_file(tmp_path: Path) -> None:
    path = tmp_path / "vision.sock"
    path.write_text("")

    result = vision_doctor.check_socket(str(path), doctor.Probes())

    assert result.status == PROBLEM
    assert result.message.endswith("is not a socket")
