"""The `wallcal-agent` command: reads the config, starts the agent and runs until told to stop."""

import argparse
import logging
import os
import signal
import sys
import threading
import time
from collections.abc import Sequence
from types import FrameType

from . import __version__, calibrate, devices, doctor, health, presence_replay, settings_command
from .agent import Agent, default_client_factory
from .config import DEFAULT_CONFIG_PATH, Config, ConfigError, env_keys
from .hardware import build_hardware
from .health import HEARTBEAT_SECONDS, Heartbeat
from .presence_record import PresenceRecorder
from .settings_service import RELOAD_EXIT_CODE, FileSettingsSource, load_with_settings
from .state import STATE_PATH

logger = logging.getLogger(__name__)

LOG_LEVELS = ("DEBUG", "INFO", "WARNING", "ERROR")
# How often a config that was wrong is read again, when WALLCAL_CONFIG_WAIT is on.
CONFIG_WAIT_SECONDS = 30
TRUE_WORDS = ("1", "true", "yes")


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="wallcal-agent",
        description="The Wall Display agent for the Raspberry Pi: MQTT availability, Home Assistant discovery, "
        "diagnostics, panel power, the button, the mmWave presence sensor and the ambient light sensor.",
        epilog="Other commands: `wallcal-agent calibrate ld2420 --help` works out the LD2420's thresholds from an "
        "empty room, and `wallcal-agent replay --help` plays a recording made with --record-presence through "
        "another config. `wallcal-agent health` says whether a running agent is well (for a Docker healthcheck), "
        "`wallcal-agent devices` lists the device nodes the config uses, and `wallcal-agent doctor` checks that this "
        "machine can do what the config asks and says what to change. `wallcal-agent settings` shows or clears the "
        "settings changed from the app's settings page. Settings can also come from "
        "WALLCAL_* environment variables: see the README.",
    )
    parser.add_argument(
        "--config",
        default=os.environ.get("WALLCAL_CONFIG", "").strip() or str(DEFAULT_CONFIG_PATH),
        metavar="PATH",
        help="the config file (default: $WALLCAL_CONFIG, else %(default)s)",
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
        default=os.environ.get("WALLCAL_RECORD_PRESENCE", "").strip() or None,
        help="write what every presence input reported and every change of the presence answer to FILE, as JSON lines "
        "(numbers only, no images), to tune the presence settings later with `wallcal-agent replay`. The file is added "
        "to, never overwritten (default: $WALLCAL_RECORD_PRESENCE)",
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


def _wait_for_config(path: str, stop: threading.Event, heartbeat: Heartbeat) -> Config | None:
    """Reads the config until it is good, for a container that is told to wait (WALLCAL_CONFIG_WAIT).

    A container that exits on a bad config is restarted in a loop that fills the log and hides the one useful line.
    This reports the problem once, says so in the heartbeat (so `health` can name it) and tries again every
    CONFIG_WAIT_SECONDS. Returns None if told to stop meanwhile."""
    last: str | None = None
    while True:
        try:
            config = load_with_settings(FileSettingsSource(path, os.environ), STATE_PATH)
        except ConfigError as error:
            message = str(error)
            if message != last:
                logger.error("config %s: %s", path, message)
                if last is None:
                    logger.info("The config is read again every %d seconds", CONFIG_WAIT_SECONDS)
                last = message
            deadline = time.monotonic() + CONFIG_WAIT_SECONDS
            while True:
                heartbeat.beat(health.STATUS_CONFIG_ERROR, detail=message)
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                if stop.wait(min(HEARTBEAT_SECONDS, remaining)):
                    return None
            if stop.is_set():
                return None
            continue
        if last is not None:
            logger.info("The config is good now")
        return config


def main(argv: Sequence[str] | None = None) -> int:
    """Runs the agent. Returns 0 after a clean stop, 2 if the config can't be used, and RELOAD_EXIT_CODE (75) when it
    stops to restart with settings changed from the app.
    `calibrate ...`, `replay ...`, `health ...`, `devices ...` and `doctor ...` run those commands instead, and return
    their codes."""
    arguments = sys.argv[1:] if argv is None else list(argv)
    if arguments[:1] == ["calibrate"]:
        return calibrate.main(arguments[1:])
    if arguments[:1] == ["replay"]:
        return presence_replay.main(arguments[1:])
    if arguments[:1] == ["health"]:
        return health.main(arguments[1:])
    if arguments[:1] == ["devices"]:
        return devices.main(arguments[1:])
    if arguments[:1] == ["doctor"]:
        return doctor.main(arguments[1:])
    if arguments[:1] == ["settings"]:
        return settings_command.main(arguments[1:])
    args = _parser().parse_args(arguments)
    # No timestamp: systemd's journal adds its own.
    logging.basicConfig(level=args.log_level, format="%(levelname)s %(name)s: %(message)s")

    stop = threading.Event()

    def request_stop(signum: int, frame: FrameType | None) -> None:
        logger.info("Stopping (%s)", signal.Signals(signum).name)
        stop.set()

    # Before the config is read, so that a stop while waiting for a good config ends the wait.
    previous = {sig: signal.signal(sig, request_stop) for sig in (signal.SIGTERM, signal.SIGINT)}
    try:
        return _run(args, stop)
    finally:
        for sig, handler in previous.items():
            signal.signal(sig, handler)


def _run(args: argparse.Namespace, stop: threading.Event) -> int:
    heartbeat = Heartbeat(health.heartbeat_path())
    if os.environ.get("WALLCAL_CONFIG_WAIT", "").strip().lower() in TRUE_WORDS:
        config = _wait_for_config(args.config, stop, heartbeat)
        if config is None:
            return 0
    else:
        try:
            config = load_with_settings(FileSettingsSource(args.config, os.environ), STATE_PATH)
        except ConfigError as error:
            print(f"wallcal-agent: config {args.config}: {error}", file=sys.stderr)
            return 2
    from_environment = env_keys(os.environ)
    if from_environment:
        # Names only: one of them is the password.
        logger.info("Settings from the environment: %s", ", ".join(from_environment))
    if config.mqtt.host_from_server_profile:
        logger.info("MQTT broker: %s, from the server profile (no mqtt.host is set)", config.mqtt.host)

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

    # A change saved from the app's settings page restarts the agent: it stops as for a signal, and exits with
    # RELOAD_EXIT_CODE for Docker or systemd to start it again with the new config.
    reload = threading.Event()

    def request_reload() -> None:
        reload.set()
        stop.set()

    try:
        agent = Agent(
            config,
            build_hardware(args.fake_hardware, config),
            client_factory=default_client_factory,
            presence_recorder=recorder,
            settings_source=FileSettingsSource(args.config, os.environ),
            on_reload=request_reload,
        )
    except BaseException:
        if recorder is not None:
            recorder.close()
        raise
    try:
        agent.start()
        agent.run(
            stop,
            on_tick=lambda: heartbeat.beat(health.STATUS_OK, mqtt_connected=agent.connected),
            tick_seconds=HEARTBEAT_SECONDS,
        )
    finally:
        agent.stop()
        # After the agent has stopped, so that its last record (the end of the segment) is in the file first.
        if recorder is not None:
            recorder.close()
    if reload.is_set():
        logger.info("Exiting to restart with the new settings (Docker or systemd starts the agent again)")
        return RELOAD_EXIT_CODE
    return 0
