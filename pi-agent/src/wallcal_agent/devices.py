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


def config_device_uses(config: Config, glob: Callable[[str], list[str]] = globbing.glob) -> list[tuple[str, str]]:
    """The device nodes the agent will open for this config, as (what uses it, path), in a steady order.

    A path can come up more than once, for two uses. Not the camera (the vision service opens that) and not the Wayland
    socket (a file, not a device)."""
    uses: list[tuple[str, str]] = []
    inputs = config.presence.effective_inputs() if config.sensors.presence else ()
    gpio_users = ["the button"] if config.sensors.button else []
    gpio_users += [f"presence input {item.id}" for item in inputs if item.type == "gpio"]
    if gpio_users:
        # Every chip, because on a Pi 5 the header's chip is not the one it is on a Pi 4.
        for path in sorted(glob(GPIO_GLOB)) or [FALLBACK_GPIO]:
            uses.append((f"GPIO chip for {' and '.join(gpio_users)}", path))
    for item in inputs:
        if item.type == "ld2410_uart":
            uses.append((f"presence input {item.id} (serial port)", item.uart.device))
        elif item.type == "ld2420_uart":
            uses.append((f"presence input {item.id} (serial port)", item.ld2420.device))
    if config.sensors.light:
        uses.append(("light sensor (I2C bus)", f"/dev/i2c-{config.light.bus}"))
    if config.screen.backend == "cec":
        for path in sorted(glob(CEC_GLOB)) or [FALLBACK_CEC]:
            uses.append(("screen (HDMI CEC)", path))
    return uses


def config_devices(config: Config, glob: Callable[[str], list[str]] = globbing.glob) -> list[str]:
    """The device nodes the agent will open for this config, once each, in a steady order."""
    paths: list[str] = []
    for _, path in config_device_uses(config, glob):
        if path not in paths:
            paths.append(path)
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
