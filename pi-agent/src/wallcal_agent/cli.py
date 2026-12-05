"""The `wallcal-agent` command: reads the config, starts the agent and runs until told to stop."""

import argparse
import logging
import signal
import sys
import threading
from collections.abc import Sequence
from types import FrameType

from . import __version__, calibrate, presence_replay
from .agent import Agent, default_client_factory
from .config import DEFAULT_CONFIG_PATH, ConfigError, load_config
from .hardware import build_hardware
from .presence_record import PresenceRecorder

logger = logging.getLogger(__name__)

LOG_LEVELS = ("DEBUG", "INFO", "WARNING", "ERROR")


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="wallcal-agent",
        description="The Wall Display agent for the Raspberry Pi: MQTT availability, Home Assistant discovery, "
        "diagnostics, panel power, the button, the mmWave presence sensor and the ambient light sensor.",
        epilog="Other commands: `wallcal-agent calibrate ld2420 --help` works out the LD2420's thresholds from an "
        "empty room, and `wallcal-agent replay --help` plays a recording made with --record-presence through "
        "another config.",
    )
    parser.add_argument(
        "--config",
        default=str(DEFAULT_CONFIG_PATH),
        metavar="PATH",
        help="the config file (default: %(default)s)",
    )
    parser.add_argument(
        "--fake-hardware",
        action="store_true",
        help="use made-up sensor values, a pretend panel, a button that is never pressed, a presence sensor that "
        "always sees nobody and a light sensor that always reads 150 lux, to try the agent somewhere that isn't a Pi",
    )
    parser.add_argument(
        "--record-presence",
        metavar="FILE",
        help="write what every presence input reported and every change of the presence answer to FILE, as JSON lines "
        "(numbers only, no images), to tune the presence settings later with `wallcal-agent replay`. The file is added "
        "to, never overwritten",
    )
    parser.add_argument(
        "--log-level",
        default="INFO",
        type=str.upper,
        choices=LOG_LEVELS,
        metavar="LEVEL",
        help=f"one of {', '.join(LOG_LEVELS)} (default: INFO)",
    )
    parser.add_argument("--version", action="version", version=f"wallcal-agent {__version__}")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    """Runs the agent. Returns 0 after a clean stop, and 2 if the config can't be used.
    `calibrate ...` and `replay ...` run those commands instead, and return their codes."""
    arguments = sys.argv[1:] if argv is None else list(argv)
    if arguments[:1] == ["calibrate"]:
        return calibrate.main(arguments[1:])
    if arguments[:1] == ["replay"]:
        return presence_replay.main(arguments[1:])
    args = _parser().parse_args(arguments)
    # No timestamp: systemd's journal adds its own.
    logging.basicConfig(level=args.log_level, format="%(levelname)s %(name)s: %(message)s")

    try:
        config = load_config(args.config)
    except ConfigError as error:
        print(f"wallcal-agent: config {args.config}: {error}", file=sys.stderr)
        return 2

    # Opened after the config is known to be good, so that a typo in the config never leaves an empty recording behind,
    # and before the agent starts, so that a path that can't be written is an error now and not a surprise at midnight.
    recorder: PresenceRecorder | None = None
    if args.record_presence:
        try:
            recorder = PresenceRecorder.open(args.record_presence, source=f"wallcal-agent {__version__}")
        except OSError as error:
            print(f"wallcal-agent: can't record presence to {args.record_presence}: {error}", file=sys.stderr)
            return 2
        logger.info("Recording presence to %s", args.record_presence)

    stop = threading.Event()

    def request_stop(signum: int, frame: FrameType | None) -> None:
        logger.info("Stopping (%s)", signal.Signals(signum).name)
        stop.set()

    previous = {sig: signal.signal(sig, request_stop) for sig in (signal.SIGTERM, signal.SIGINT)}
    try:
        agent = Agent(
            config,
            build_hardware(args.fake_hardware, config),
            client_factory=default_client_factory,
            presence_recorder=recorder,
        )
    except BaseException:
        if recorder is not None:
            recorder.close()
        raise
    try:
        agent.start()
        agent.run(stop)
    finally:
        agent.stop()
        # After the agent has stopped, so that its last record (the end of the segment) is in the file first.
        if recorder is not None:
            recorder.close()
        for sig, handler in previous.items():
            signal.signal(sig, handler)
    return 0
