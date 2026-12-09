"""`wallcal-vision doctor`: checks that this machine can run the camera service, and says what to change.

The camera service has no config file (the agent's holds the MQTT password, so the service never reads it), so this
checks what the service would use by default: every `/dev/video*` node, the default model path, the runtimes and the
agent's socket. Give `--device` or `--model` to check others.

It only reads, like `wallcal-agent doctor`. Most of all it never connects to the agent's socket: the agent keeps one
vision connection and drops it for any new one, so a connection made to look would knock the running service off.
It looks at the socket with stat and os.access instead. It opens each camera node and closes it at once, which a
running service doesn't mind (V4L2 lets a second opener look; doctor counts "busy" as fine).

Run it as the user the service runs as, because what it finds depends on the user's groups. OpenCV and onnxruntime are
only imported inside the check (through a probe), so this module loads on a machine without them.
"""

import argparse
import os
import stat
import sys
from collections.abc import Sequence

from ..doctor import (
    INFO,
    OK,
    PROBLEM,
    VISION_RUN_AS_USER,
    VISION_RUN_IN_DOCKER,
    Probes,
    Result,
    _megabytes,
    check_device,
    describe_user,
    render,
)
from .protocol import DEFAULT_MODEL_PATH, MODELS_DIR_ENV, SOCKET_GROUP, SOCKET_PATH, default_model_path

CAMERA_GLOB = "/dev/video*"


def check_cameras(devices: Sequence[str], probes: Probes) -> list[Result]:
    """Each named camera, else every video node there is. None at all is a problem."""
    paths = list(devices) or sorted(probes.glob(CAMERA_GLOB))
    if not paths:
        if probes.in_container():
            hint = "Plug the webcam in. The container sees the host's /dev, so a camera plugged in later shows up."
        else:
            hint = "Plug the webcam in, then run ls /dev/video* to see whether the kernel found it."
        return [Result(PROBLEM, "Camera", "no camera found", (hint,))]
    return [check_device("Camera", path, probes, service="vision") for path in paths]


def check_runtimes(probes: Probes) -> list[Result]:
    """OpenCV is needed for the camera at all; onnxruntime only for person detection with `runtime: onnxruntime`."""
    results: list[Result] = []
    try:
        version = probes.import_module("cv2")
    except (ImportError, OSError) as error:
        if probes.in_container():
            hint = "The vision image has OpenCV, so this looks like the wrong image. Run docker compose pull."
        else:
            hint = "Run sudo ./pi-agent/install.sh --vision."
        results.append(Result(PROBLEM, "OpenCV", f"can't be loaded ({error})", (hint,)))
    else:
        results.append(Result(OK, "OpenCV", f"cv2 {version}".strip()))
    try:
        version = probes.import_module("onnxruntime")
    except (ImportError, OSError):
        results.append(
            Result(
                INFO,
                "onnxruntime",
                "is not installed",
                ("Person detection can still use runtime: opencv in the agent's camera.person settings.",),
            )
        )
    else:
        results.append(Result(OK, "onnxruntime", f"onnxruntime {version}".strip()))
    return results


def check_model_file(path: str, probes: Probes) -> Result:
    """The model file, by its path only: nothing is loaded. Without one the camera uses motion only."""
    label = "Person model"
    try:
        info = probes.stat(path)
    except FileNotFoundError:
        if probes.in_container():
            how = f"To detect people, put a model in pi/models/{os.path.basename(path)} (the README's Camera section)."
        else:
            how = f"To detect people, put a model at {path} (the README's Camera section)."
        return Result(INFO, label, f"{path} is missing, so the camera uses motion only", (how,))
    except OSError as error:
        return Result(PROBLEM, label, f"{path}: {error.strerror or error}", ("Check the folder's permissions.",))
    if not stat.S_ISREG(info.st_mode):
        return Result(PROBLEM, label, f"{path} is not a file")
    if not probes.access(path, os.R_OK):
        return Result(
            PROBLEM,
            label,
            f"{path} can't be read by this user",
            (f"Make it readable by everyone: chmod a+r {path}.",),
        )
    return Result(OK, label, f"{path} ({_megabytes(info.st_size)})")


def check_socket(path: str, probes: Probes) -> Result:
    """The agent's socket: that it is there and this user may connect, without connecting (see the module text)."""
    label = "Agent socket"
    try:
        info = probes.stat(path)
    except FileNotFoundError:
        return Result(
            PROBLEM,
            label,
            f"{path} is missing",
            ("Is the agent running, with a camera input under presence.inputs? It makes the socket when it starts.",),
        )
    except OSError as error:
        return Result(PROBLEM, label, f"{path}: {error.strerror or error}")
    if not stat.S_ISSOCK(info.st_mode):
        return Result(PROBLEM, label, f"{path} is not a socket", ("Is something else using that path?",))
    group = probes.group_name(info.st_gid)
    group_text = f"{group} ({info.st_gid})" if group else str(info.st_gid)
    if not probes.access(path, os.R_OK | os.W_OK):
        if probes.in_container():
            hint = f"Group {group_text} owns the socket and this user is not in it. The image gives the vision "
            hint += "container gid 10003, so run docker compose pull, then docker compose up -d."
        else:
            hint = f"Group {group_text} owns the socket and this user is not in it. Run sudo ./pi-agent/install.sh "
            hint += f"--vision, which puts the {SOCKET_GROUP} user in the group."
        return Result(PROBLEM, label, f"{path} can't be used by this user", (hint,))
    return Result(
        OK, label, f"{path} exists and this user may connect to it ({stat.filemode(info.st_mode)}, group {group_text})"
    )


def check_network(probes: Probes) -> Result:
    """The service needs no network (it talks to the agent over a socket), so a sandbox gives it none."""
    label = "Network"
    interfaces = [name for name in probes.net_interfaces() if name != "lo"]
    if not interfaces:
        return Result(OK, label, "no network: lo is the only interface")
    shown = ", ".join(interfaces)
    if probes.in_container():
        return Result(
            PROBLEM,
            label,
            f"the container has a network ({shown})",
            ("The vision service needs none. Set network_mode: none under vision in pi/docker-compose.yml.",),
        )
    return Result(INFO, label, f"the machine has a network ({shown}); the service doesn't use it")


def run_checks(devices: Sequence[str], model: str, socket_path: str, probes: Probes) -> list[Result]:
    results = check_cameras(devices, probes)
    results.extend(check_runtimes(probes))
    results.append(check_model_file(model, probes))
    results.append(check_socket(socket_path, probes))
    results.append(check_network(probes))
    return results


def main(argv: Sequence[str] | None = None, probes: Probes | None = None) -> int:
    """Prints the report. Returns 0 for no problems and 1 for problems."""
    parser = argparse.ArgumentParser(
        prog="wallcal-vision doctor",
        description="Checks that this machine can run the camera service: the camera, OpenCV and onnxruntime, the "
        "person model, the agent's socket and (in Docker) that there is no network. It only reads, and never "
        "connects to the socket. It doesn't read the agent's config, so it checks every /dev/video* node and the "
        "default model path unless you say otherwise. Run it as the user the service runs as, because the groups "
        f"matter: under systemd, `{VISION_RUN_AS_USER}`; in Docker, `{VISION_RUN_IN_DOCKER}`.",
    )
    parser.add_argument(
        "--device",
        action="append",
        default=[],
        metavar="PATH",
        help="a camera to check, such as /dev/video0; repeat for more (default: every /dev/video* node)",
    )
    parser.add_argument(
        "--model",
        metavar="PATH",
        help=f"the person model to check (default: ${MODELS_DIR_ENV}/person.onnx if that is set, else "
        f"{DEFAULT_MODEL_PATH})",
    )
    args = parser.parse_args(sys.argv[1:] if argv is None else list(argv))
    probes = probes or Probes()
    print(describe_user(probes))
    model = args.model or default_model_path(probes.environ)
    results = run_checks(args.device, model, SOCKET_PATH, probes)
    for text in render(results):
        print(text)
    problems = sum(1 for item in results if item.status == PROBLEM)
    if not problems:
        print("No problems found.")
        return 0
    print(f"{problems} problem{'s' if problems != 1 else ''} found.")
    return 1
