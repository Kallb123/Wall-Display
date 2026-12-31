"""What the agent needs from the Pi, behind small interfaces so everything can be tested off the Pi.

Each has a real implementation for the Pi and a fake one for tests and for `--fake-hardware`.
"""

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Protocol

# Only for the annotation below. Imported at run time it would pull in the config loader, and so PyYAML, into every
# module under here, which the `hw-probe` sensor probes (they run on the Pi's apt packages alone) must not need.
if TYPE_CHECKING:
    from ..config import Config
    from ..fusion import EvidenceInput


class ScreenError(Exception):
    """The panel could not be switched or read. The message is short and says what went wrong, for the log."""


class ButtonError(Exception):
    """The button's GPIO could not be opened. The message is short and says what went wrong, for the log."""


class PresenceError(Exception):
    """The presence sensor could not be opened (its GPIO or its serial port). The message is short and says what went
    wrong, for the log."""


class LightError(Exception):
    """The light sensor could not be opened or read. The message is short and says what went wrong, for the log."""


@dataclass(frozen=True)
class DiskSpeed:
    """How fast the Pi has read from and written to its disks, in bytes per second."""

    read: float
    write: float


@dataclass(frozen=True)
class WifiWatchdogStatus:
    """What the Wi-Fi watchdog (pi/wifi-watchdog) has done since the Pi booted: how many recovery steps it has taken,
    and the last one (`none` before the first). It also says which Wi-Fi network the Pi is on, which the agent can't see
    from inside its container: `ssid`, empty when it is on none."""

    actions: int
    last_action: str
    ssid: str = ""


class SystemInfo(Protocol):
    """Facts about the Pi itself, for the diagnostic sensors."""

    def cpu_temperature(self) -> float | None:
        """The CPU temperature in degrees Celsius, or None where it can't be read."""
        ...

    def uptime_seconds(self) -> float:
        """Seconds since the Pi booted."""
        ...

    def cpu_usage(self) -> float | None:
        """How busy the whole Pi's processor has been since the last reading, as a percentage of all its cores. None for
        the first reading, for one too soon after the last, and where it can't be read."""
        ...

    def memory_usage(self) -> float | None:
        """The percentage of the whole Pi's memory in use, or None where it can't be read. Memory the kernel would give
        back when asked (its file cache) doesn't count as in use."""
        ...

    def disk_usage(self) -> float | None:
        """The percentage of the Pi's disk in use, or None where it can't be read."""
        ...

    def disk_speed(self) -> DiskSpeed | None:
        """How fast the whole Pi has read and written since the last reading, all its disks together. None when
        `cpu_usage` would be: for the first reading, for one too soon after the last, and where it can't be read."""
        ...

    def power_estimate(self) -> float | None:
        """Roughly what the Pi draws in watts, without its USB devices, averaged over the last minute. None where the
        power meter (pi/power-meter) isn't installed or has no recent reading, as on a Pi that isn't a Pi 5."""
        ...

    def wifi_signal(self) -> float | None:
        """The Wi-Fi signal in dBm, or None where the Pi has no Wi-Fi or it can't be read."""
        ...

    def wifi_watchdog(self) -> WifiWatchdogStatus | None:
        """What the Wi-Fi watchdog has done since boot, or None where it isn't installed or its state can't be read."""
        ...


class ScreenControl(Protocol):
    """The panel's power. Both calls may take seconds (they run commands), so the agent never calls them from
    paho's network thread."""

    def set_power(self, on: bool) -> None:
        """Turns the panel on or off. Raises ScreenError if that failed."""
        ...

    def read_power(self) -> bool | None:
        """Whether the panel is on, or None when that can't be told. Raises ScreenError if the check itself failed."""
        ...

    def take_input(self) -> bool:
        """Switches the monitor to the Pi's input, so it shows the wall again after it had gone to one of its own apps
        or a cast. Returns False when this back end can't do that (it did nothing), True when it sent the request.
        Raises ScreenError if it tried and failed. It leaves the panel's power alone."""
        ...


class ButtonInput(Protocol):
    """The button's raw level. It does no debouncing and knows nothing about presses: the agent's gesture detector
    does that."""

    def start(self, on_change: Callable[[bool], None]) -> None:
        """Starts watching the input. `on_change(True)` means pressed and `on_change(False)` released, and it may be
        called from any thread, so it must be quick. Raises ButtonError if the input can't be opened."""
        ...

    def close(self) -> None:
        """Lets go of the input. Safe to call twice, or before `start`."""
        ...


class PresenceInput(Protocol):
    """Whether the mmWave sensor sees someone. It does no debouncing: the agent's presence filter does that."""

    def start(self, on_change: Callable[[bool], None]) -> None:
        """Starts watching the sensor. `on_change(True)` means someone is there and `on_change(False)` nobody. It is
        called once straight away with the current reading where there is one, and then on changes (or on every
        reading, for a sensor that reports them), from any thread, so it must be quick. Raises PresenceError if the
        sensor can't be opened."""
        ...

    def close(self) -> None:
        """Lets go of the sensor. Safe to call twice, or before `start`."""
        ...


class LightSensor(Protocol):
    """The ambient light sensor on the I2C bus. It is read, not watched: the agent asks for a reading when it wants
    one."""

    def read_lux(self) -> float:
        """One reading in lux. Opens the bus and sets the chip up on the first call, and again after a failure (the
        chip may have lost power). It can block for up to about half a second, so the agent only calls it from the
        light worker. Raises LightError if the sensor can't be opened or read."""
        ...

    def close(self) -> None:
        """Lets go of the bus. Safe to call twice, or before the first reading."""
        ...


@dataclass
class Hardware:
    """Everything the agent talks to on the Pi."""

    system: SystemInfo
    screen: ScreenControl
    # None when `sensors.button` is off.
    button: ButtonInput | None = None
    # None when `sensors.presence` is off.
    presence: PresenceInput | None = None
    # The sensors for `presence.inputs`, by id. Empty unless `sensors.presence` is on and the config gives its inputs
    # that way. For the old form `presence` is the one sensor and this stays empty, and for the new form it is the
    # other way round.
    # An input is a bare yes/no `PresenceInput`, or one that already hands in evidence (the LD2420).
    presence_inputs: "dict[str, PresenceInput | EvidenceInput]" = field(default_factory=dict)
    # None when `sensors.light` is off.
    light: LightSensor | None = None


def build_hardware(fake: bool, config: "Config") -> Hardware:
    """The fake hardware for `--fake-hardware`, otherwise the real thing, with the screen back end the config picks.

    The sensors are only built when their `sensors` switch is on, so a Pi without one never touches the GPIO, the
    serial port or the I2C bus. Even then nothing is opened here: the real light sensor opens the bus on its first
    reading.
    """
    # Imported here so the Linux-only code isn't loaded when it isn't wanted.
    if fake:
        import time

        from .fake import FakeButton, FakeLight, FakePresence, FakeScreen, FakeSystemInfo

        fake_inputs = config.presence.inputs if config.sensors.presence else ()
        return Hardware(
            system=FakeSystemInfo(
                clock=time.monotonic,
                cpu_usage=12.0,
                memory_usage=40.0,
                disk_usage=25.0,
                disk_speed=DiskSpeed(0.0, 20_000.0),
                power_estimate=4.2,
            ),
            screen=FakeScreen(power=True),
            # Never pressed: there is no finger to press it.
            button=FakeButton() if config.sensors.button else None,
            # Nobody is there: there is no one to walk in front of it.
            presence=FakePresence(initial=False) if config.sensors.presence and not fake_inputs else None,
            # An mqtt input has no hardware: the agent builds it, from its own connection.
            presence_inputs={item.id: FakePresence(initial=False) for item in fake_inputs if item.type != "mqtt"},
            # A lit room, as it might be on a wall in the daytime.
            light=FakeLight(lux=150.0) if config.sensors.light else None,
        )

    from .linux import LinuxSystemInfo
    from .screen import build_screen

    button = None
    if config.sensors.button:
        from .gpio import GpioButton

        button = GpioButton(config.button.pin)
    presence: PresenceInput | None = None
    presence_inputs: dict[str, PresenceInput | EvidenceInput] = {}
    if config.sensors.presence:
        settings = config.presence
        if settings.inputs:
            for item in settings.inputs:
                if item.type == "mqtt":
                    # No hardware: the agent builds it, from its own connection.
                    continue
                if item.type == "camera":
                    # Not hardware the agent opens: the vision service has the camera, and this is the agent's end of
                    # the socket to it.
                    import time

                    from ..camera_input import CameraInput

                    presence_inputs[item.id] = CameraInput(
                        item.id,
                        item.camera,
                        time.monotonic,
                        off_hours=item.off_hours,
                        light=item.camera_light,
                        screen_settle_s=item.screen_settle_s,
                        pause_when_ignored=item.pause_when_ignored,
                    )
                elif item.type == "ld2410_uart":
                    from .ld2410 import Ld2410Uart

                    presence_inputs[item.id] = Ld2410Uart(item.uart.device, item.uart.baud)
                elif item.type == "ld2420_uart":
                    from .ld2420 import FACTORY_ARRIVE, FACTORY_STAY, Ld2420Uart, Ld2420Zone

                    wiring = item.ld2420
                    zone = Ld2420Zone(
                        wiring.min_m, wiring.max_m, wiring.arrive or FACTORY_ARRIVE, wiring.stay or FACTORY_STAY
                    )
                    presence_inputs[item.id] = Ld2420Uart(wiring.device, wiring.baud, zone)
                else:
                    from .gpio import GpioPresence

                    presence_inputs[item.id] = GpioPresence(item.pin)
        elif settings.source == "uart":
            from .ld2410 import Ld2410Uart

            presence = Ld2410Uart(settings.uart.device, settings.uart.baud)
        else:
            from .gpio import GpioPresence

            presence = GpioPresence(settings.pin)
    light: LightSensor | None = None
    if config.sensors.light:
        from .light import Bh1750, Veml7700

        wiring = config.light
        light = Bh1750(wiring.bus, wiring.address) if wiring.chip == "bh1750" else Veml7700(wiring.bus, wiring.address)
    return Hardware(
        system=LinuxSystemInfo(),
        screen=build_screen(config.screen),
        button=button,
        presence=presence,
        presence_inputs=presence_inputs,
        light=light,
    )
