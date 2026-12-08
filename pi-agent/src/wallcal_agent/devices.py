"""`wallcal-agent devices`: the device nodes this config makes the agent open.

The container's entrypoint starts as root, runs this to learn which device groups the agent needs, and then drops to
the agent's user with just those groups. Nothing here opens a device or prints a setting, only paths.
"""

import argparse
import glob as globbing
import os
import sys
from collections.abc import Callable, Sequence

from .config import DEFAULT_CONFIG_PATH, Config, ConfigError, load_config

GPIO_GLOB = "/dev/gpiochip*"
CEC_GLOB = "/dev/cec*"
FALLBACK_GPIO = "/dev/gpiochip0"
FALLBACK_CEC = "/dev/cec0"
UART_INPUT_TYPES = ("ld2410_uart", "ld2420_uart")


def config_devices(config: Config, glob: Callable[[str], list[str]] = globbing.glob) -> list[str]:
    """The device nodes the agent will open for this config, once each, in a steady order.

    Not the camera (the vision service opens that) and not the Wayland socket (a file, not a device)."""
    paths: list[str] = []

    def add(*found: str) -> None:
        for path in found:
            if path not in paths:
                paths.append(path)

    inputs = config.presence.effective_inputs() if config.sensors.presence else ()
    if config.sensors.button or any(item.type == "gpio" for item in inputs):
        # Every chip, because on a Pi 5 the header's chip is not the one it is on a Pi 4.
        add(*(sorted(glob(GPIO_GLOB)) or [FALLBACK_GPIO]))
    for item in inputs:
        if item.type == "ld2410_uart":
            add(item.uart.device)
        elif item.type == "ld2420_uart":
            add(item.ld2420.device)
    if config.sensors.light:
        add(f"/dev/i2c-{config.light.bus}")
    if config.screen.backend == "cec":
        add(*(sorted(glob(CEC_GLOB)) or [FALLBACK_CEC]))
    return paths


def main(argv: Sequence[str] | None = None) -> int:
    """Prints one device path per line. Returns 0, or 2 if the config can't be used."""
    parser = argparse.ArgumentParser(
        prog="wallcal-agent devices",
        description="Lists the device nodes the config makes the agent open, one per line, so a container can give "
        "the agent the groups that own them. Settings in WALLCAL_* environment variables count.",
    )
    parser.add_argument(
        "--config",
        default=os.environ.get("WALLCAL_CONFIG", "").strip() or str(DEFAULT_CONFIG_PATH),
        metavar="PATH",
        help="the config file (default: $WALLCAL_CONFIG, else %(default)s)",
    )
    args = parser.parse_args(sys.argv[1:] if argv is None else list(argv))
    try:
        config = load_config(args.config, os.environ)
    except ConfigError as error:
        print(f"wallcal-agent: config {args.config}: {error}", file=sys.stderr)
        return 2
    for path in config_devices(config):
        print(path)
    return 0
