"""The hardware modules and the sensor modules load without PyYAML, so `hw-probe` can use them on the Pi's apt
packages alone. The agent's side of the camera loads without numpy and OpenCV too: they are the vision service's."""

import subprocess
import sys

SCRIPT = """
import sys
sys.modules["yaml"] = None  # makes `import yaml` raise ImportError
import wallcal_agent.hardware.gpio
import wallcal_agent.hardware.ld2410
import wallcal_agent.hardware.ld2420
import wallcal_agent.hardware.light
import wallcal_agent.ld2420_thresholds
import wallcal_agent.button
import wallcal_agent.presence
import wallcal_agent.fusion
import wallcal_agent.presence_record
import wallcal_agent.presence_replay
import wallcal_agent.light
"""


# `None` in `sys.modules` makes an import fail, so this is the agent with none of what the vision service uses.
CAMERA_SCRIPT = """
import sys
for name in ("yaml", "numpy", "cv2"):
    sys.modules[name] = None
import wallcal_agent.vision
import wallcal_agent.vision.gate
import wallcal_agent.vision.protocol
import wallcal_agent.camera_input
"""


def test_the_sensor_code_imports_without_pyyaml() -> None:
    result = subprocess.run([sys.executable, "-c", SCRIPT], capture_output=True, text=True, timeout=60)

    assert result.returncode == 0, result.stderr


def test_the_agents_side_of_the_camera_imports_without_pyyaml_numpy_or_opencv() -> None:
    result = subprocess.run([sys.executable, "-c", CAMERA_SCRIPT], capture_output=True, text=True, timeout=60)

    assert result.returncode == 0, result.stderr
