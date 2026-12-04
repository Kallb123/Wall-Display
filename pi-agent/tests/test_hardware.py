from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from gpiozero import Device, DigitalInputDevice
from gpiozero.pins.mock import MockFactory

from wallcal_agent.config import (
    ButtonConfig,
    CecConfig,
    Config,
    Ld2420Config,
    MqttConfig,
    MqttInputConfig,
    OutputConfig,
    PresenceConfig,
    PresenceInputConfig,
    ScreenConfig,
    SensorsConfig,
    UartConfig,
)
from wallcal_agent.hardware import ButtonError, Hardware, PresenceError, ScreenError, build_hardware
from wallcal_agent.hardware.fake import FakeButton, FakePresence, FakeScreen, FakeSystemInfo
from wallcal_agent.hardware.gpio import GpioButton, GpioPresence
from wallcal_agent.hardware.ld2410 import Ld2410Uart
from wallcal_agent.hardware.linux import LinuxSystemInfo
from wallcal_agent.hardware.screen import BlackScreen, CecScreen, OutputScreen


def test_fake_defaults_and_settable_values() -> None:
    fake = FakeSystemInfo()

    assert fake.cpu_temperature() == 45.0
    assert fake.uptime_seconds() == 0.0

    fake.temperature = None
    fake.uptime = 12.5

    assert fake.cpu_temperature() is None
    assert fake.uptime_seconds() == 12.5


def test_fake_uptime_advances_with_a_clock() -> None:
    now = [100.0]
    fake = FakeSystemInfo(uptime=10.0, clock=lambda: now[0])

    now[0] = 130.0

    assert fake.uptime_seconds() == 40.0


def make_config(
    screen: ScreenConfig | None = None,
    button: ButtonConfig | None = None,
    sensors: SensorsConfig | None = None,
    presence: PresenceConfig | None = None,
) -> Config:
    return Config(
        display_id="hallway",
        mqtt=MqttConfig(host="broker.test", client_id="wallcal-pi-hallway"),
        screen=screen or ScreenConfig(),
        button=button or ButtonConfig(),
        sensors=sensors or SensorsConfig(),
        presence=presence or PresenceConfig(),
    )


def test_build_hardware_gives_fake_or_linux() -> None:
    assert isinstance(build_hardware(fake=True, config=make_config()).system, FakeSystemInfo)
    assert isinstance(build_hardware(fake=False, config=make_config()).system, LinuxSystemInfo)
    assert isinstance(build_hardware(fake=True, config=make_config()), Hardware)


def test_fake_hardware_has_a_pretend_panel_whatever_the_config_says() -> None:
    for backend in ("black", "cec", "output"):
        screen = build_hardware(fake=True, config=make_config(screen=ScreenConfig(backend=backend))).screen

        assert isinstance(screen, FakeScreen)
        assert screen.read_power() is True


@pytest.mark.parametrize(
    ("backend", "expected"), [("black", BlackScreen), ("cec", CecScreen), ("output", OutputScreen)]
)
def test_build_hardware_picks_the_screen_back_end_from_the_config(backend: str, expected: type) -> None:
    config = ScreenConfig(backend=backend, cec=CecConfig(device=4), output=OutputConfig(name="DP-1"))

    assert type(build_hardware(fake=False, config=make_config(screen=config)).screen) is expected


def test_fake_screen_follows_requests_and_records_them() -> None:
    fake = FakeScreen()

    assert fake.read_power() is None
    fake.set_power(True)
    fake.set_power(False)

    assert fake.set_calls == [True, False]
    assert fake.read_power() is False
    assert fake.read_count == 2


def test_fake_screen_can_ignore_requests() -> None:
    fake = FakeScreen(power=True)
    fake.applies_requests = False

    fake.set_power(False)

    assert fake.set_calls == [False]
    assert fake.read_power() is True


def test_fake_screen_can_be_told_to_fail() -> None:
    fake = FakeScreen(power=True)
    fake.set_error = "no adapter"
    fake.read_error = "timed out"

    with pytest.raises(ScreenError, match="no adapter"):
        fake.set_power(False)
    with pytest.raises(ScreenError, match="timed out"):
        fake.read_power()

    # The request was made, but it did not change the panel.
    assert fake.set_calls == [False]
    assert fake.power is True


def test_fake_screen_runs_its_hook_during_a_request() -> None:
    fake = FakeScreen()
    seen: list[bool] = []
    fake.on_set = seen.append

    fake.set_power(True)

    assert seen == [True]


def test_fake_hardware_uptime_moves_on_its_own() -> None:
    system = build_hardware(fake=True, config=make_config()).system

    assert system.uptime_seconds() >= 0.0
    first = system.uptime_seconds()
    assert system.uptime_seconds() >= first


def test_linux_reads_millidegrees_and_uptime(tmp_path: Path) -> None:
    thermal = tmp_path / "temp"
    thermal.write_text("48312\n")
    uptime = tmp_path / "uptime"
    uptime.write_text("12345.67 54321.00\n")
    system = LinuxSystemInfo(thermal_path=thermal, uptime_path=uptime)

    assert system.cpu_temperature() == pytest.approx(48.312)
    assert system.uptime_seconds() == pytest.approx(12345.67)


@pytest.mark.parametrize("content", ["", "abc", "48.3", "\n"])
def test_linux_garbled_temperature_is_none(tmp_path: Path, content: str) -> None:
    thermal = tmp_path / "temp"
    thermal.write_text(content)

    assert LinuxSystemInfo(thermal_path=thermal).cpu_temperature() is None


def test_linux_missing_temperature_is_none_and_logged_once(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    system = LinuxSystemInfo(thermal_path=tmp_path / "nope")

    with caplog.at_level("DEBUG", logger="wallcal_agent.hardware.linux"):
        assert system.cpu_temperature() is None
        assert system.cpu_temperature() is None
        assert system.cpu_temperature() is None

    assert len(caplog.records) == 1


def test_linux_temperature_logs_again_after_it_recovers(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    thermal = tmp_path / "temp"
    system = LinuxSystemInfo(thermal_path=thermal)

    with caplog.at_level("DEBUG", logger="wallcal_agent.hardware.linux"):
        assert system.cpu_temperature() is None
        thermal.write_text("50000")
        assert system.cpu_temperature() == 50.0
        thermal.unlink()
        assert system.cpu_temperature() is None

    assert len(caplog.records) == 2


@pytest.mark.parametrize("content", ["", "soon"])
def test_linux_unreadable_uptime_raises(tmp_path: Path, content: str) -> None:
    uptime = tmp_path / "uptime"
    uptime.write_text(content)

    with pytest.raises(ValueError, match=r"."):
        LinuxSystemInfo(uptime_path=uptime).uptime_seconds()


def test_linux_missing_uptime_raises_oserror(tmp_path: Path) -> None:
    with pytest.raises(OSError, match=r"."):
        LinuxSystemInfo(uptime_path=tmp_path / "nope").uptime_seconds()


# The button


def test_the_button_is_only_built_when_sensors_button_is_on() -> None:
    off = make_config(sensors=SensorsConfig(button=False))
    on = make_config(sensors=SensorsConfig(button=True))

    assert build_hardware(fake=True, config=off).button is None
    assert build_hardware(fake=False, config=off).button is None
    assert isinstance(build_hardware(fake=True, config=on).button, FakeButton)


def test_fake_hardware_has_a_button_that_is_never_pressed() -> None:
    button = build_hardware(fake=True, config=make_config(sensors=SensorsConfig(button=True))).button
    assert isinstance(button, FakeButton)
    seen: list[bool] = []

    button.start(seen.append)

    assert button.started is True
    assert seen == []


def test_the_real_button_is_a_gpio_button_on_the_configured_pin(monkeypatch: pytest.MonkeyPatch) -> None:
    # Nothing is opened until start(), so this is safe off a Pi.
    config = make_config(button=ButtonConfig(pin=22), sensors=SensorsConfig(button=True))

    button = build_hardware(fake=False, config=config).button

    assert isinstance(button, GpioButton)
    assert button._pin == 22


def test_fake_button_reports_presses_and_releases_to_whoever_started_it() -> None:
    fake = FakeButton()
    seen: list[bool] = []

    fake.press()  # nobody is listening yet
    fake.start(seen.append)
    fake.press()
    fake.release()
    fake.close()
    fake.press()  # and nobody is listening now

    assert seen == [True, False]
    assert fake.started is True
    assert fake.closed is True


def test_fake_button_can_fail_to_start() -> None:
    fake = FakeButton()
    fake.start_error = "pin busy"

    with pytest.raises(ButtonError, match="pin busy"):
        fake.start(lambda pressed: None)

    assert fake.started is False


# The real one, on gpiozero's mock pins. The button goes between the pin and ground, with the pull-up on, so pressing
# it pulls the pin low and letting go lets it float back up.


@pytest.fixture
def mock_pins() -> Iterator[MockFactory]:
    factory = MockFactory()
    yield factory
    factory.reset()
    factory.close()


def test_a_gpio_button_reports_the_pin_going_low_as_pressed_and_high_as_released(mock_pins: MockFactory) -> None:
    pin = mock_pins.pin(17)
    button = GpioButton(17, pin_factory=mock_pins)
    seen: list[bool] = []
    button.start(seen.append)
    try:
        pin.drive_low()
        pin.drive_high()
        pin.drive_low()
    finally:
        button.close()

    assert seen == [True, False, True]


def test_a_gpio_button_reads_every_edge_because_the_detector_does_the_debouncing(mock_pins: MockFactory) -> None:
    pin = mock_pins.pin(17)
    button = GpioButton(17, pin_factory=mock_pins)
    seen: list[bool] = []
    button.start(seen.append)
    try:
        # A chattering contact, far quicker than gpiozero's own default debounce would pass.
        for _ in range(3):
            pin.drive_low()
            pin.drive_high()
    finally:
        button.close()

    assert seen == [True, False] * 3


def test_a_gpio_button_uses_the_pin_it_was_given_with_the_pull_up_on(mock_pins: MockFactory) -> None:
    pin = mock_pins.pin(23)
    button = GpioButton(23, pin_factory=mock_pins)
    button.start(lambda pressed: None)
    try:
        assert pin.pull == "up"
        assert pin.function == "input"
    finally:
        button.close()


def test_closing_a_gpio_button_frees_the_pin_and_stops_the_reports(mock_pins: MockFactory) -> None:
    pin = mock_pins.pin(17)
    seen: list[bool] = []
    first = GpioButton(17, pin_factory=mock_pins)
    first.start(seen.append)

    first.close()
    pin.drive_low()
    pin.drive_high()
    # Free again, so another can be opened on it.
    second = GpioButton(17, pin_factory=mock_pins)
    second.start(seen.append)
    second.close()

    assert seen == []


def test_closing_a_gpio_button_twice_or_before_it_started_is_harmless(mock_pins: MockFactory) -> None:
    button = GpioButton(17, pin_factory=mock_pins)
    button.close()
    button.start(lambda pressed: None)
    button.close()
    button.close()


def test_starting_a_gpio_button_again_lets_go_of_the_first_open(mock_pins: MockFactory) -> None:
    button = GpioButton(17, pin_factory=mock_pins)
    seen: list[bool] = []

    button.start(lambda pressed: None)
    button.start(seen.append)
    try:
        mock_pins.pin(17).drive_low()
    finally:
        button.close()

    assert seen == [True]


def test_a_pin_that_is_already_in_use_is_a_button_error_with_a_short_message(mock_pins: MockFactory) -> None:
    taken = GpioButton(17, pin_factory=mock_pins)
    taken.start(lambda pressed: None)
    try:
        with pytest.raises(ButtonError) as error:
            GpioButton(17, pin_factory=mock_pins).start(lambda pressed: None)
    finally:
        taken.close()

    assert "in use" in str(error.value)
    assert "\n" not in str(error.value)
    assert len(str(error.value)) <= 210


def test_a_pin_that_cannot_be_opened_is_a_button_error(mock_pins: MockFactory) -> None:
    class Denied(MockFactory):
        def pin(self, *args: Any, **kwargs: Any) -> Any:
            raise PermissionError("no access to /dev/gpiochip4")

    factory = Denied()

    with pytest.raises(ButtonError, match="no access to /dev/gpiochip4"):
        GpioButton(17, pin_factory=factory).start(lambda pressed: None)


def test_no_pin_factory_at_all_is_a_button_error(monkeypatch: pytest.MonkeyPatch) -> None:
    # What a machine that is not a Pi, or has no lgpio, looks like: gpiozero can't find a default pin factory.
    monkeypatch.setattr(Device, "pin_factory", None)
    monkeypatch.setenv("GPIOZERO_PIN_FACTORY", "no-such-factory")

    with pytest.raises(ButtonError) as error:
        GpioButton(17).start(lambda pressed: None)

    assert str(error.value) != ""
    assert "\n" not in str(error.value)


def test_an_error_with_no_message_is_reported_by_its_kind(mock_pins: MockFactory) -> None:
    class Odd(MockFactory):
        def pin(self, *args: Any, **kwargs: Any) -> Any:
            raise OSError

    with pytest.raises(ButtonError, match="OSError"):
        GpioButton(17, pin_factory=Odd()).start(lambda pressed: None)


def test_a_very_long_library_message_is_cut_short(mock_pins: MockFactory) -> None:
    class Wordy(MockFactory):
        def pin(self, *args: Any, **kwargs: Any) -> Any:
            raise OSError("x " * 500)

    with pytest.raises(ButtonError) as error:
        GpioButton(17, pin_factory=Wordy()).start(lambda pressed: None)

    assert len(str(error.value)) < 250
    assert str(error.value).endswith("...")


# The presence sensor


def test_presence_is_only_built_when_sensors_presence_is_on() -> None:
    off = make_config(sensors=SensorsConfig(presence=False))
    on = make_config(sensors=SensorsConfig(presence=True))

    assert build_hardware(fake=True, config=off).presence is None
    assert build_hardware(fake=False, config=off).presence is None
    assert isinstance(build_hardware(fake=True, config=on).presence, FakePresence)
    assert isinstance(build_hardware(fake=False, config=on).presence, GpioPresence)


def test_fake_hardware_has_a_presence_sensor_that_sees_nobody_once_at_start() -> None:
    sensor = build_hardware(fake=True, config=make_config(sensors=SensorsConfig(presence=True))).presence
    assert isinstance(sensor, FakePresence)
    seen: list[bool] = []

    sensor.start(seen.append)

    assert sensor.started is True
    assert seen == [False]


def test_fake_hardware_ignores_the_presence_source() -> None:
    config = make_config(sensors=SensorsConfig(presence=True), presence=PresenceConfig(source="uart"))

    assert isinstance(build_hardware(fake=True, config=config).presence, FakePresence)


def test_the_real_presence_sensor_on_gpio_is_a_gpio_presence_on_the_configured_pin() -> None:
    # Nothing is opened until start(), so this is safe off a Pi.
    config = make_config(sensors=SensorsConfig(presence=True), presence=PresenceConfig(pin=22))

    sensor = build_hardware(fake=False, config=config).presence

    assert isinstance(sensor, GpioPresence)
    assert sensor._pin == 22


def test_the_real_presence_sensor_on_uart_is_an_ld2410_on_the_configured_port() -> None:
    config = make_config(
        sensors=SensorsConfig(presence=True),
        presence=PresenceConfig(source="uart", pin=22, uart=UartConfig(device="/dev/ttyAMA0", baud=115200)),
    )

    sensor = build_hardware(fake=False, config=config).presence

    assert isinstance(sensor, Ld2410Uart)
    assert (sensor._device, sensor._baud) == ("/dev/ttyAMA0", 115200)


def test_building_the_real_hardware_does_not_open_the_serial_port() -> None:
    config = make_config(
        sensors=SensorsConfig(presence=True),
        presence=PresenceConfig(source="uart", uart=UartConfig(device="/dev/nope")),
    )

    assert build_hardware(fake=False, config=config).presence is not None


def two_inputs() -> PresenceConfig:
    return PresenceConfig(
        inputs=(
            PresenceInputConfig(id="radar", type="ld2410_uart", uart=UartConfig(device="/dev/ttyAMA0", baud=115200)),
            PresenceInputConfig(id="door", type="gpio", pin=22),
        )
    )


def test_the_old_presence_form_leaves_presence_inputs_empty() -> None:
    config = make_config(sensors=SensorsConfig(presence=True))

    assert build_hardware(fake=True, config=config).presence_inputs == {}
    assert build_hardware(fake=False, config=config).presence_inputs == {}


def test_presence_inputs_are_only_built_when_sensors_presence_is_on() -> None:
    config = make_config(sensors=SensorsConfig(presence=False), presence=two_inputs())

    for fake in (True, False):
        hardware = build_hardware(fake=fake, config=config)
        assert hardware.presence is None
        assert hardware.presence_inputs == {}


def test_real_presence_inputs_are_built_one_per_input_in_config_order() -> None:
    config = make_config(sensors=SensorsConfig(presence=True), presence=two_inputs())

    hardware = build_hardware(fake=False, config=config)

    assert hardware.presence is None
    assert list(hardware.presence_inputs) == ["radar", "door"]
    radar, door = hardware.presence_inputs.values()
    assert isinstance(radar, Ld2410Uart)
    assert (radar._device, radar._baud) == ("/dev/ttyAMA0", 115200)
    assert isinstance(door, GpioPresence)
    assert door._pin == 22


def test_fake_presence_inputs_are_separate_sensors_that_see_nobody() -> None:
    config = make_config(sensors=SensorsConfig(presence=True), presence=two_inputs())

    hardware = build_hardware(fake=True, config=config)

    assert hardware.presence is None
    assert list(hardware.presence_inputs) == ["radar", "door"]
    radar, door = hardware.presence_inputs.values()
    assert isinstance(radar, FakePresence) and isinstance(door, FakePresence)
    assert radar is not door
    seen: list[bool] = []
    radar.start(seen.append)
    assert seen == [False]


def test_fake_presence_reports_readings_to_whoever_started_it() -> None:
    fake = FakePresence()
    seen: list[bool] = []

    fake.set(True)  # nobody is listening yet
    fake.start(seen.append)
    fake.set(True)
    fake.set(False)
    fake.close()
    fake.set(True)  # and nobody is listening now

    assert seen == [True, False]
    assert fake.started is True
    assert fake.closed is True


def test_fake_presence_can_report_a_reading_when_it_starts() -> None:
    seen: list[bool] = []

    FakePresence(initial=True).start(seen.append)

    assert seen == [True]


def test_fake_presence_can_fail_to_start() -> None:
    fake = FakePresence(initial=True)
    fake.start_error = "pin busy"
    seen: list[bool] = []

    with pytest.raises(PresenceError, match="pin busy"):
        fake.start(seen.append)

    assert fake.started is False
    assert seen == []


# The real one on GPIO, on gpiozero's mock pins. The sensor's OUT pin is high while it sees someone, and the pin has
# the pull-down on, so with nothing driving it (a loose wire) it reads low.


def test_a_gpio_presence_reports_the_level_it_finds_then_every_change(mock_pins: MockFactory) -> None:
    pin = mock_pins.pin(27)
    sensor = GpioPresence(27, pin_factory=mock_pins)
    seen: list[bool] = []
    sensor.start(seen.append)
    try:
        assert seen == [False]
        pin.drive_high()
        pin.drive_low()
        pin.drive_high()
    finally:
        sensor.close()

    assert seen == [False, True, False, True]


def test_a_gpio_presence_that_finds_the_pin_already_high_says_someone_is_there(
    mock_pins: MockFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The mock pin falls to its pull-down as the device opens, so the level is forced here: a sensor already
    # driving the pin high when the agent starts.
    monkeypatch.setattr(DigitalInputDevice, "value", property(lambda self: 1))
    sensor = GpioPresence(27, pin_factory=mock_pins)
    seen: list[bool] = []

    sensor.start(seen.append)
    sensor.close()

    assert seen == [True]


def test_a_gpio_presence_reads_every_edge_because_the_filter_does_the_debouncing(mock_pins: MockFactory) -> None:
    pin = mock_pins.pin(27)
    sensor = GpioPresence(27, pin_factory=mock_pins)
    seen: list[bool] = []
    sensor.start(seen.append)
    try:
        for _ in range(3):
            pin.drive_high()
            pin.drive_low()
    finally:
        sensor.close()

    assert seen == [False] + [True, False] * 3


def test_a_gpio_presence_uses_the_pin_it_was_given_with_the_pull_down_on(mock_pins: MockFactory) -> None:
    pin = mock_pins.pin(23)
    sensor = GpioPresence(23, pin_factory=mock_pins)
    sensor.start(lambda present: None)
    try:
        assert pin.pull == "down"
        assert pin.function == "input"
    finally:
        sensor.close()


def test_closing_a_gpio_presence_frees_the_pin_and_stops_the_reports(mock_pins: MockFactory) -> None:
    pin = mock_pins.pin(27)
    first = GpioPresence(27, pin_factory=mock_pins)
    seen: list[bool] = []
    first.start(seen.append)
    first.close()

    pin.drive_high()
    second = GpioPresence(27, pin_factory=mock_pins)
    second.start(lambda present: None)  # would fail if the pin were still held
    second.close()

    assert seen == [False]


def test_closing_a_gpio_presence_twice_or_before_it_started_is_harmless(mock_pins: MockFactory) -> None:
    sensor = GpioPresence(27, pin_factory=mock_pins)
    sensor.close()
    sensor.start(lambda present: None)
    sensor.close()
    sensor.close()


def test_starting_a_gpio_presence_again_lets_go_of_the_first_open(mock_pins: MockFactory) -> None:
    sensor = GpioPresence(27, pin_factory=mock_pins)
    first: list[bool] = []
    second: list[bool] = []
    sensor.start(first.append)
    sensor.start(second.append)
    try:
        mock_pins.pin(27).drive_high()
    finally:
        sensor.close()

    assert first == [False]
    assert second == [False, True]


def test_a_presence_pin_that_is_already_in_use_is_a_presence_error_with_a_short_message(
    mock_pins: MockFactory,
) -> None:
    taken = GpioPresence(27, pin_factory=mock_pins)
    taken.start(lambda present: None)
    try:
        with pytest.raises(PresenceError) as error:
            GpioPresence(27, pin_factory=mock_pins).start(lambda present: None)
    finally:
        taken.close()

    assert "in use" in str(error.value)
    assert "\n" not in str(error.value)
    assert len(str(error.value)) <= 210


def test_a_presence_pin_that_cannot_be_opened_is_a_presence_error() -> None:
    class Denied(MockFactory):
        def pin(self, *args: Any, **kwargs: Any) -> Any:
            raise PermissionError("no access to /dev/gpiochip4")

    with pytest.raises(PresenceError, match="no access to /dev/gpiochip4"):
        GpioPresence(27, pin_factory=Denied()).start(lambda present: None)


def test_no_pin_factory_at_all_is_a_presence_error(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Device, "pin_factory", None)
    monkeypatch.setenv("GPIOZERO_PIN_FACTORY", "no-such-factory")

    with pytest.raises(PresenceError) as error:
        GpioPresence(27).start(lambda present: None)

    assert str(error.value) != ""
    assert "\n" not in str(error.value)


def test_a_presence_error_with_no_message_is_reported_by_its_kind() -> None:
    class Odd(MockFactory):
        def pin(self, *args: Any, **kwargs: Any) -> Any:
            raise OSError

    with pytest.raises(PresenceError, match="OSError"):
        GpioPresence(27, pin_factory=Odd()).start(lambda present: None)


def test_a_very_long_library_message_is_cut_short_for_presence_too() -> None:
    class Wordy(MockFactory):
        def pin(self, *args: Any, **kwargs: Any) -> Any:
            raise OSError("x " * 500)

    with pytest.raises(PresenceError) as error:
        GpioPresence(27, pin_factory=Wordy()).start(lambda present: None)

    assert len(str(error.value)) < 250
    assert str(error.value).endswith("...")


def ld2420_inputs(**settings: Any) -> PresenceConfig:
    return PresenceConfig(
        inputs=(PresenceInputConfig(id="radar", type="ld2420_uart", ld2420=Ld2420Config(**settings)),)
    )


def test_a_fake_ld2420_input_is_a_fake_presence_that_sees_nobody() -> None:
    config = make_config(sensors=SensorsConfig(presence=True), presence=ld2420_inputs())

    hardware = build_hardware(fake=True, config=config)

    assert list(hardware.presence_inputs) == ["radar"]
    radar = hardware.presence_inputs["radar"]
    assert isinstance(radar, FakePresence)
    seen: list[bool] = []
    radar.start(seen.append)
    assert seen == [False]


def test_a_real_ld2420_input_is_built_but_not_opened() -> None:
    ld2420 = pytest.importorskip("wallcal_agent.hardware.ld2420")
    from wallcal_agent.fusion import EvidenceInput

    arrive = tuple(range(100, 116))
    stay = tuple(range(50, 66))
    config = make_config(
        sensors=SensorsConfig(presence=True),
        presence=ld2420_inputs(device="/dev/nope", baud=115200, min_m=0.3, max_m=3.5, arrive=arrive, stay=stay),
    )

    radar = build_hardware(fake=False, config=config).presence_inputs["radar"]

    assert isinstance(radar, ld2420.Ld2420Uart)
    assert isinstance(radar, EvidenceInput)
    # Built, not opened: the port is only touched by `start`.


def test_fake_hardware_builds_nothing_for_an_mqtt_input() -> None:
    inputs = (
        PresenceInputConfig(id="hall_pir", type="mqtt", mqtt=MqttInputConfig(topic="zigbee2mqtt/hall_motion")),
        PresenceInputConfig(id="door", type="gpio", pin=22),
    )
    config = make_config(sensors=SensorsConfig(presence=True), presence=PresenceConfig(inputs=inputs))

    hardware = build_hardware(fake=True, config=config)

    assert list(hardware.presence_inputs) == ["door"]
    assert hardware.presence is None
    # Only mqtt inputs: nothing at all, and not the single fake sensor of the old form either.
    only_mqtt = make_config(sensors=SensorsConfig(presence=True), presence=PresenceConfig(inputs=inputs[:1]))
    assert build_hardware(fake=True, config=only_mqtt).presence_inputs == {}
    assert build_hardware(fake=True, config=only_mqtt).presence is None


def test_real_hardware_builds_nothing_for_an_mqtt_input() -> None:
    inputs = (PresenceInputConfig(id="hall_pir", type="mqtt", mqtt=MqttInputConfig(topic="zigbee2mqtt/hall_motion")),)
    config = make_config(sensors=SensorsConfig(presence=True), presence=PresenceConfig(inputs=inputs))

    hardware = build_hardware(fake=False, config=config)

    assert hardware.presence_inputs == {}
    assert hardware.presence is None


def camera_inputs() -> PresenceConfig:
    return PresenceConfig(inputs=(PresenceInputConfig(id="camera", type="camera"),))


def test_a_fake_camera_input_is_a_fake_presence_that_sees_nobody() -> None:
    config = make_config(sensors=SensorsConfig(presence=True), presence=camera_inputs())

    hardware = build_hardware(fake=True, config=config)

    assert isinstance(hardware.presence_inputs["camera"], FakePresence)


def test_a_real_camera_input_is_built_but_not_opened_and_never_touches_the_camera() -> None:
    from wallcal_agent.camera_input import CameraInput
    from wallcal_agent.fusion import EvidenceInput

    config = make_config(sensors=SensorsConfig(presence=True), presence=camera_inputs())

    camera = build_hardware(fake=False, config=config).presence_inputs["camera"]

    assert isinstance(camera, CameraInput)
    assert isinstance(camera, EvidenceInput)
    assert camera._off_hours is None
    # Built, not opened: the socket is only made by `start`.
    assert not Path(camera.socket_path).exists() or Path(camera.socket_path).is_socket()


def test_a_camera_input_is_given_its_off_hours() -> None:
    from wallcal_agent.camera_input import CameraInput
    from wallcal_agent.off_hours import OffHours

    window = OffHours(23 * 60, 6 * 60)
    presence = PresenceConfig(inputs=(PresenceInputConfig(id="camera", type="camera", off_hours=window),))
    config = make_config(sensors=SensorsConfig(presence=True), presence=presence)

    camera = build_hardware(fake=False, config=config).presence_inputs["camera"]

    assert isinstance(camera, CameraInput)
    assert camera._off_hours == window
