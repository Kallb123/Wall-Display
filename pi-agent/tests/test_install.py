"""Tests for install.sh, run against a scratch tree with --target (no root, no network)."""

import re
import shutil
import subprocess
from pathlib import Path

import pytest

PI_AGENT = Path(__file__).resolve().parents[1]
INSTALL = PI_AGENT / "install.sh"
UNIT_SOURCE = PI_AGENT / "systemd" / "wallcal-agent.service"
VISION_UNIT_SOURCE = PI_AGENT / "systemd" / "wallcal-vision.service"
CONFIG_SOURCE = PI_AGENT / "config.example.yaml"

pytestmark = pytest.mark.skipif(shutil.which("bash") is None, reason="bash is not installed")


def run_install(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(["bash", str(INSTALL), *args], capture_output=True, text=True, check=False)


def install_into(target: Path) -> subprocess.CompletedProcess[str]:
    return run_install("--target", str(target))


def test_help_prints_usage() -> None:
    result = run_install("--help")
    assert result.returncode == 0
    assert "Usage:" in result.stdout
    assert "install.sh" in result.stdout
    assert "--target" not in result.stdout  # the test hook stays hidden


def test_help_mentions_the_vision_option() -> None:
    result = run_install("--help")
    assert result.returncode == 0
    assert "--vision" in result.stdout


def test_unknown_option_is_a_usage_error() -> None:
    result = run_install("--nope")
    assert result.returncode == 2
    assert "unknown option" in result.stderr


def test_installs_unit_and_config(tmp_path: Path) -> None:
    result = install_into(tmp_path)
    assert result.returncode == 0, result.stderr

    unit = tmp_path / "etc/systemd/system/wallcal-agent.service"
    assert unit.read_text() == UNIT_SOURCE.read_text()
    assert unit.stat().st_mode & 0o777 == 0o644

    config = tmp_path / "etc/wallcal-agent/config.yaml"
    assert config.read_text() == CONFIG_SOURCE.read_text()
    assert config.stat().st_mode & 0o777 == 0o640

    # The first run leaves the service stopped, and says the config needs editing.
    assert "not started yet" in result.stdout


def test_second_run_is_safe_and_keeps_the_config(tmp_path: Path) -> None:
    assert install_into(tmp_path).returncode == 0

    config = tmp_path / "etc/wallcal-agent/config.yaml"
    config.write_text("display_id: kitchen\nmqtt:\n  host: broker.example\n")
    unit = tmp_path / "etc/systemd/system/wallcal-agent.service"
    unit.write_text("stale unit\n")

    result = install_into(tmp_path)
    assert result.returncode == 0, result.stderr
    assert config.read_text() == "display_id: kitchen\nmqtt:\n  host: broker.example\n"
    assert unit.read_text() == UNIT_SOURCE.read_text()
    assert "not started yet" not in result.stdout
    assert "config" in result.stdout and "kept" in result.stdout


def test_existing_config_gets_the_right_mode(tmp_path: Path) -> None:
    config = tmp_path / "etc/wallcal-agent/config.yaml"
    config.parent.mkdir(parents=True)
    config.write_text("display_id: kitchen\n")
    config.chmod(0o666)

    assert install_into(tmp_path).returncode == 0
    assert config.read_text() == "display_id: kitchen\n"
    assert config.stat().st_mode & 0o777 == 0o640


def test_target_mode_touches_nothing_outside_the_target(tmp_path: Path) -> None:
    assert install_into(tmp_path).returncode == 0
    created = {path.relative_to(tmp_path).parts[0] for path in tmp_path.rglob("*")}
    assert created == {"etc"}


def test_the_installer_adds_the_video_group_and_the_screen_tools() -> None:
    # install_packages and create_user need root and a real system, so they can't run here: check what they say.
    script = INSTALL.read_text()

    assert re.search(r"^DEVICE_GROUPS=\(.*\bvideo\b.*\)$", script, re.MULTILINE)
    assert re.search(r"apt-get install -y python3 python3-venv .*\bcec-utils\b", script)
    assert re.search(r"apt-get install -y wlopm", script)


def test_the_installer_adds_lgpio_for_the_button_and_lets_the_venv_see_it() -> None:
    script = INSTALL.read_text()

    assert re.search(r"apt-get install -y python3 python3-venv .*\bpython3-lgpio\b", script)
    # python3-lgpio is only in apt, so a venv has to be made able to see the system's packages.
    assert re.search(r'python3 -m venv --system-site-packages "\$VENV_DIR"', script)
    assert re.search(r'enable_system_site_packages "\$VENV_DIR/pyvenv.cfg"', script)


def test_the_installer_adds_the_groups_the_presence_sensor_needs_and_the_package_depends_on_pyserial() -> None:
    script = INSTALL.read_text()

    # gpio for the OUT pin, dialout for /dev/serial0 and /dev/ttyUSB*. pyserial comes from the package's own
    # dependencies, so the venv's pip install fetches it and there is nothing for apt to add.
    assert re.search(r"^DEVICE_GROUPS=\(.*\bgpio\b.*\bdialout\b.*\)$", script, re.MULTILINE)
    assert re.search(r'^\s*"pyserial>=3\.5,<4",$', (PI_AGENT / "pyproject.toml").read_text(), re.MULTILINE)


def test_the_installer_adds_the_i2c_group_the_light_sensor_needs_and_the_package_depends_on_smbus2() -> None:
    script = INSTALL.read_text()

    # i2c for /dev/i2c-1. smbus2 is pure Python and comes from the package's own dependencies, so the venv's pip
    # install fetches it and there is nothing for apt to add.
    assert re.search(r"^DEVICE_GROUPS=\(.*\bi2c\b.*\)$", script, re.MULTILINE)
    assert "still to come" not in script
    assert re.search(r'^\s*"smbus2>=0\.4\.3,<1",$', (PI_AGENT / "pyproject.toml").read_text(), re.MULTILINE)


def test_the_summary_tells_the_light_sensor_user_to_switch_i2c_on_and_the_installer_does_not_do_it(
    tmp_path: Path,
) -> None:
    result = install_into(tmp_path)

    assert result.returncode == 0, result.stderr
    assert "switch I2C on first: sudo raspi-config" in result.stdout
    # It is the person's to switch on: nothing in the script edits the boot settings or loads the module.
    script = INSTALL.read_text()
    assert not re.search(r"^[^#\n]*(raspi-config nonint|config\.txt|modprobe|dtparam)", script, re.MULTILINE)


def enable_system_site_packages(cfg: Path) -> None:
    """Runs install.sh's own function on a file, by sourcing the script (which does not run `main` then)."""
    result = subprocess.run(
        ["bash", "-c", 'source "$1"; enable_system_site_packages "$2"', "_", str(INSTALL), str(cfg)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr


PYVENV_WITHOUT = "home = /usr/bin\ninclude-system-site-packages = false\nversion = 3.11.2\n"
PYVENV_WITH = PYVENV_WITHOUT.replace("false", "true")


def test_an_existing_venv_made_without_system_packages_is_switched_over(tmp_path: Path) -> None:
    cfg = tmp_path / "pyvenv.cfg"
    cfg.write_text(PYVENV_WITHOUT)

    enable_system_site_packages(cfg)

    assert cfg.read_text() == PYVENV_WITH


def test_a_venv_that_can_already_see_system_packages_is_left_alone(tmp_path: Path) -> None:
    cfg = tmp_path / "pyvenv.cfg"
    cfg.write_text(PYVENV_WITH)

    enable_system_site_packages(cfg)
    enable_system_site_packages(cfg)

    assert cfg.read_text() == PYVENV_WITH


def test_a_venv_config_without_the_setting_gets_it(tmp_path: Path) -> None:
    cfg = tmp_path / "pyvenv.cfg"
    cfg.write_text("home = /usr/bin\nversion = 3.11.2\n")

    enable_system_site_packages(cfg)

    assert cfg.read_text() == "home = /usr/bin\nversion = 3.11.2\ninclude-system-site-packages = true\n"


def test_the_unit_lets_the_service_reach_the_kiosks_wayland_socket() -> None:
    unit = UNIT_SOURCE.read_text()

    # "yes" would hide /run/user, where the socket is.
    assert re.search(r"^ProtectHome=read-only$", unit, re.MULTILINE)
    assert not re.search(r"^ProtectHome=yes", unit, re.MULTILINE)


def test_the_vision_unit_is_installed_only_with_the_vision_option(tmp_path: Path) -> None:
    plain = tmp_path / "plain"
    assert install_into(plain).returncode == 0
    assert not (plain / "etc/systemd/system/wallcal-vision.service").exists()
    # Without --vision the summary points at it, for someone who wants the camera.
    assert "--vision" in install_into(plain).stdout

    camera = tmp_path / "camera"
    result = run_install("--vision", "--target", str(camera))
    assert result.returncode == 0, result.stderr
    unit = camera / "etc/systemd/system/wallcal-vision.service"
    assert unit.read_text() == VISION_UNIT_SOURCE.read_text()
    assert unit.stat().st_mode & 0o777 == 0o644
    assert (camera / "etc/systemd/system/wallcal-agent.service").read_text() == UNIT_SOURCE.read_text()
    assert "journalctl -u wallcal-vision" in result.stdout
    # Still only the target is touched.
    assert {path.relative_to(camera).parts[0] for path in camera.rglob("*")} == {"etc", "var"}


def test_help_says_the_vision_option_adds_person_detection_and_the_model_folder() -> None:
    result = run_install("--help")

    assert result.returncode == 0
    assert "person detection" in result.stdout
    assert "onnxruntime" in result.stdout
    assert "/var/lib/wallcal-agent/models" in result.stdout


def test_the_vision_option_makes_a_world_readable_model_folder_and_the_plain_install_does_not(tmp_path: Path) -> None:
    plain = tmp_path / "plain"
    assert install_into(plain).returncode == 0
    assert not (plain / "var").exists()

    camera = tmp_path / "camera"
    result = run_install("--vision", "--target", str(camera))
    assert result.returncode == 0, result.stderr
    models = camera / "var/lib/wallcal-agent/models"
    assert models.is_dir()
    assert models.stat().st_mode & 0o777 == 0o755
    # No model is shipped or downloaded: the folder is empty.
    assert list(models.iterdir()) == []

    # The summary says where to put one, and how, so the wallcal-vision user can read it.
    assert "sudo install -D -m 0644 person.onnx /var/lib/wallcal-agent/models/person.onnx" in result.stdout
    assert "Getting a model" in result.stdout


def test_the_extra_has_onnxruntime_and_the_unit_has_room_for_it() -> None:
    assert re.search(r'^\s*"onnxruntime>=1\.17",$', (PI_AGENT / "pyproject.toml").read_text(), re.MULTILINE)
    unit = VISION_UNIT_SOURCE.read_text()
    assert re.search(r"^MemoryMax=450M$", unit, re.MULTILINE)
    assert "person detection" in unit.splitlines()[1]
    # onnxruntime needs executable memory, so the unit must not forbid it.
    assert not re.search(r"^MemoryDenyWriteExecute=yes", unit, re.MULTILINE)


def test_the_installer_gives_the_vision_service_its_own_user_and_the_extra() -> None:
    script = INSTALL.read_text()

    assert re.search(r"^VISION_USER=wallcal-vision$", script, re.MULTILINE)
    assert re.search(r'pip" install --upgrade "\$\{SRC_DIR\}\[vision\]"', script)
    # The agent joins the vision group so it can give the socket that group.
    assert re.search(r'usermod -aG "\$VISION_USER" "\$SERVICE_USER"', script)


def test_the_vision_unit_is_sandboxed_and_has_no_network() -> None:
    unit = VISION_UNIT_SOURCE.read_text()

    for line in (
        "User=wallcal-vision",
        "SupplementaryGroups=video",
        "ExecStart=/opt/wallcal-agent/venv/bin/wallcal-vision",
        "PrivateNetwork=yes",
        "IPAddressDeny=any",
        "RestrictAddressFamilies=AF_UNIX",
        "DevicePolicy=closed",
        "DeviceAllow=char-video4linux rw",
        "NoNewPrivileges=yes",
        "ProtectSystem=strict",
    ):
        assert re.search(rf"^{re.escape(line)}$", unit, re.MULTILINE), line
    for key in ("CPUQuota", "Nice", "MemoryMax"):
        assert re.search(rf"^{key}=\S+$", unit, re.MULTILINE), key
    # It is given its settings by the agent, so it must not be pointed at the config file.
    assert "--config" not in unit
    assert "/etc/wallcal-agent" not in unit


def test_the_agent_unit_has_the_runtime_directory_the_socket_lives_in() -> None:
    unit = UNIT_SOURCE.read_text()

    assert re.search(r"^RuntimeDirectory=wallcal-agent$", unit, re.MULTILINE)


def test_the_agent_unit_has_the_state_directory_the_saved_camera_switch_lives_in() -> None:
    unit = UNIT_SOURCE.read_text()

    assert re.search(r"^StateDirectory=wallcal-agent$", unit, re.MULTILINE)


def run_uninstall(target: Path, *args: str) -> subprocess.CompletedProcess[str]:
    return run_install("--uninstall", "--target", str(target), *args)


def make_installed(target: Path, *, vision: bool = False, state: bool = True, model: bool = True) -> None:
    result = run_install("--target", str(target), *(["--vision"] if vision else []))
    assert result.returncode == 0, result.stderr
    python = target / "opt/wallcal-agent/venv/bin/python"
    python.parent.mkdir(parents=True)
    python.write_text("#!/bin/sh\n")
    state_dir = target / "var/lib/wallcal-agent"
    state_dir.mkdir(parents=True, exist_ok=True)
    if state:
        (state_dir / "state.json").write_text("{}\n")
    if model:
        (state_dir / "models").mkdir(exist_ok=True)
        (state_dir / "models/person.onnx").write_text("model\n")


def test_help_mentions_the_uninstall_option() -> None:
    result = run_install("--help")
    assert result.returncode == 0
    assert "--uninstall" in result.stdout


def test_uninstall_with_vision_is_a_usage_error() -> None:
    result = run_install("--uninstall", "--vision")
    assert result.returncode == 2
    assert "--uninstall" in result.stderr


@pytest.mark.parametrize("vision", [False, True])
def test_uninstall_removes_the_install_and_keeps_the_config_and_state(tmp_path: Path, vision: bool) -> None:
    make_installed(tmp_path, vision=vision)

    result = run_uninstall(tmp_path)
    assert result.returncode == 0, result.stderr

    assert not (tmp_path / "etc/systemd/system/wallcal-agent.service").exists()
    assert not (tmp_path / "etc/systemd/system/wallcal-vision.service").exists()
    assert not (tmp_path / "opt/wallcal-agent").exists()
    assert (tmp_path / "etc/wallcal-agent/config.yaml").read_text() == CONFIG_SOURCE.read_text()
    assert (tmp_path / "var/lib/wallcal-agent/state.json").exists()
    assert (tmp_path / "var/lib/wallcal-agent/models/person.onnx").exists()
    assert "/etc/wallcal-agent" in result.stdout
    assert "/var/lib/wallcal-agent" in result.stdout
    assert "userdel" in result.stdout


def test_uninstall_prints_the_steps_for_moving_to_docker(tmp_path: Path) -> None:
    make_installed(tmp_path)

    result = run_uninstall(tmp_path)
    assert result.returncode == 0, result.stderr
    out = result.stdout
    assert "cp .env.example .env" in out
    assert "sudo install -o root -g 10001 -m 0640 /etc/wallcal-agent/config.yaml config/agent.yaml" in out
    assert "Your person-detection model stays in /var/lib/wallcal-agent/models" in out
    assert "docker compose up -d" in out
    assert "docker compose cp /var/lib/wallcal-agent/state.json agent:/var/lib/wallcal-agent/" in out
    assert "docker compose restart agent" in out
    assert "Run with Docker" in out
    assert str(tmp_path) not in out


def test_uninstall_leaves_out_the_state_and_model_steps_when_there_are_none(tmp_path: Path) -> None:
    make_installed(tmp_path, state=False, model=False)

    result = run_uninstall(tmp_path)
    assert result.returncode == 0, result.stderr
    assert "docker compose up -d" in result.stdout
    assert "state.json" not in result.stdout
    assert "models/" not in result.stdout


def test_uninstall_on_an_empty_target_says_there_is_nothing_to_remove(tmp_path: Path) -> None:
    result = run_uninstall(tmp_path)
    assert result.returncode == 0, result.stderr
    assert result.stdout.count("nothing to remove") == 3
    assert "Kept:" not in result.stdout
    assert list(tmp_path.iterdir()) == []


def test_uninstall_twice_is_safe(tmp_path: Path) -> None:
    make_installed(tmp_path, vision=True)

    assert run_uninstall(tmp_path).returncode == 0
    result = run_uninstall(tmp_path)
    assert result.returncode == 0, result.stderr
    assert result.stdout.count("nothing to remove") == 3
    assert (tmp_path / "etc/wallcal-agent/config.yaml").exists()


def test_uninstall_touches_nothing_outside_the_target(tmp_path: Path) -> None:
    make_installed(tmp_path, vision=True)
    before = {path.relative_to(tmp_path).parts[0] for path in tmp_path.rglob("*")}

    assert run_uninstall(tmp_path).returncode == 0
    after = {path.relative_to(tmp_path).parts[0] for path in tmp_path.rglob("*")}
    assert after <= before
