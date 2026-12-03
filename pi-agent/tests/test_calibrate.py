import io
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
import yaml

from wallcal_agent import calibrate
from wallcal_agent.calibrate import Ld2420Calibration, select_input
from wallcal_agent.config import PresenceInputConfig, load_config, parse_config
from wallcal_agent.hardware.ld2420 import (
    CMD_END_CONFIG,
    FACTORY_ARRIVE,
    FACTORY_STAY,
    GATES,
    Ld2420Energy,
    gate_in_zone,
)
from wallcal_agent.ld2420_thresholds import suggest_thresholds

from .test_ld2420 import FakePort, FakePorts, FakeSensor, energy_frame

# --- The analysis, with plain tables ---


def calibration(**settings: Any) -> Ld2420Calibration:
    settings.setdefault("min_m", 0.0)
    settings.setdefault("max_m", 11.2)
    settings.setdefault("arrive_now", FACTORY_ARRIVE)
    settings.setdefault("stay_now", FACTORY_STAY)
    return Ld2420Calibration(**settings)


def gates_with(**by_gate: int) -> tuple[int, ...]:
    """Sixteen energies, 0 except the named gates: `gates_with(g2=100)`."""
    return tuple(by_gate.get(f"g{gate}", 0) for gate in range(GATES))


def test_the_table_has_median_p95_and_peak_per_gate() -> None:
    cal = calibration()
    for value in range(10, 101, 10):
        cal.add(gates_with(g2=value, g5=7), False)

    result = cal.result()

    assert result.frames == 10
    assert len(result.gates) == GATES
    two = result.gates[2]
    assert (two.median, two.p95, two.peak) == (50, 100, 100)
    five = result.gates[5]
    assert (five.median, five.p95, five.peak) == (7, 7, 7)
    assert (result.gates[0].median, result.gates[0].peak) == (0, 0)


def test_the_suggestion_is_the_shared_maths_on_the_peaks() -> None:
    cal = calibration(margin=1.5)
    for value in (10, 20, 100):
        cal.add(gates_with(g2=value, g7=3), False)

    result = cal.result()

    arrive, stay = suggest_thresholds([row.peak for row in result.gates], 1.5)
    assert (result.arrive, result.stay) == (arrive, stay)
    assert (result.gates[2].arrive, result.gates[2].stay) == (arrive[2], stay[2])
    assert all(row.stay > row.peak and row.arrive >= row.stay for row in result.gates)


def test_frames_without_sixteen_gates_are_ignored() -> None:
    cal = calibration()

    assert cal.add((1, 2, 3), True) is False
    assert cal.add((), True) is False
    assert cal.add(gates_with(g1=5), True) is True

    result = cal.result()
    assert (cal.frames, result.frames, result.flagged) == (1, 1, 1)


def test_the_sensors_own_flag_is_counted_and_noted() -> None:
    cal = calibration()
    for index in range(10):
        cal.add(gates_with(), index < 3)

    result = cal.result()

    assert result.flagged == 3
    notes = result.notes()
    assert "was on in 3 of 10 frames" in notes[0]
    assert "run this again" in notes[0]


def test_no_flag_note_when_the_flag_never_came_on() -> None:
    cal = calibration()
    cal.add(gates_with(), False)

    assert not any("presence flag" in note for note in cal.result().notes())


@pytest.mark.parametrize(
    ("min_m", "max_m", "expected"),
    [
        (0.0, 11.2, set(range(16))),
        (0.7, 2.0, {1, 2}),  # gate 0 ends exactly at 0.7, which is not inside; gate 3 starts at 2.1
        (0.0, 0.0, {0}),  # a gate whose start is at max_m counts
        (2.0, 2.0, {2}),
        (1.5, 1.6, {2}),
        (20.0, 30.0, set()),
    ],
)
def test_the_in_zone_column_follows_the_zones_rule(min_m: float, max_m: float, expected: set[int]) -> None:
    cal = calibration(min_m=min_m, max_m=max_m)
    cal.add(gates_with(), False)

    zone = {row.gate for row in cal.result().gates if row.in_zone}

    assert zone == expected
    assert zone == {gate for gate in range(GATES) if gate_in_zone(gate, min_m, max_m)}


def test_a_loud_gate_in_the_zone_is_noted_against_the_stay_level_in_use() -> None:
    cal = calibration(min_m=0.7, max_m=2.0, stay_now=[50] * GATES)
    for _ in range(3):
        cal.add(gates_with(g2=100, g5=900), False)

    notes = cal.result().notes()

    loud = [note for note in notes if "above the stay threshold in use now" in note]
    assert len(loud) == 1
    assert "2 (peak 100, stay now 50)" in loud[0]
    assert "empty room can hold presence" in loud[0]
    # Gate 5 is louder still but outside the zone, so it is not named.
    assert "5 (peak" not in loud[0]


def test_a_quiet_room_has_only_the_explanation_note() -> None:
    cal = calibration(margin=1.25)
    for _ in range(5):
        cal.add(gates_with(g3=10), False)

    notes = cal.result().notes()

    assert len(notes) == 1
    assert "stay is each gate's empty-room peak times 1.25, rounded up to two significant figures" in notes[0]
    assert "arrive is 1.5 times stay" in notes[0]
    assert "capped at 65535" in notes[0]


def test_a_deaf_gate_in_the_zone_says_to_narrow_the_zone_and_one_outside_says_it_does_not_matter() -> None:
    cal = calibration(min_m=0.7, max_m=2.0)
    cal.add(gates_with(g1=65535, g9=65535), False)

    result = cal.result()
    notes = result.notes()

    assert result.gates[1].arrive == 65535
    deaf_in = [note for note in notes if "nobody can ever arrive" in note]
    assert len(deaf_in) == 1
    assert "Gate 1 was" in deaf_in[0]
    assert "min_m and max_m" in deaf_in[0]
    outside = [note for note in notes if "outside the zone" in note]
    assert len(outside) == 1
    assert "Gate 9 is" in outside[0]


def test_the_table_lists_every_gate_with_its_distance_and_the_thresholds_in_use() -> None:
    cal = calibration(min_m=0.7, max_m=2.0)
    cal.add(gates_with(g1=30), False)

    lines = cal.result().table()

    assert len(lines) == 1 + GATES
    assert lines[0].split() == [
        "Gate",
        "Distance",
        "In",
        "zone",
        "Median",
        "p95",
        "Peak",
        "Now",
        "(arrive/stay)",
        "Suggested",
        "(arrive/stay)",
    ]
    one = lines[2].split()
    assert one[:6] == ["1", "0.70-1.40", "m", "yes", "30", "30"]
    assert f"{FACTORY_ARRIVE[1]}/{FACTORY_STAY[1]}" in lines[2]
    assert "0.00-0.70 m" in lines[1]
    assert "no" in lines[1].split()
    assert all(len(line) <= 120 for line in lines)


# --- Choosing the input ---


def write_config(tmp_path: Path, *inputs: dict[str, Any], presence: bool = False) -> Path:
    data: dict[str, Any] = {"display_id": "hallway", "mqtt": {"host": "broker.test"}}
    if inputs:
        data["presence"] = {"inputs": list(inputs)}
    if presence:
        data["sensors"] = {"presence": True}
    path = tmp_path / "config.yaml"
    path.write_text(yaml.safe_dump(data))
    return path


RADAR = {"id": "radar", "type": "ld2420_uart", "device": "/dev/ttyFAKE", "baud": 115200}
OTHER = {"id": "hall", "type": "ld2420_uart", "device": "/dev/ttyFAKE2", "baud": 115200}
DOOR = {"id": "door", "type": "gpio", "pin": 22}


def inputs_of(path: Path) -> tuple[PresenceInputConfig, ...]:
    return load_config(path).presence.inputs


def never_opened(device: str, baud: int, timeout: float) -> Any:
    pytest.fail("the port must not be opened")


def run(args: list[str], capsys: pytest.CaptureFixture[str], **kwargs: Any) -> tuple[int, str, str]:
    code = calibrate.main(args, **kwargs)
    captured = capsys.readouterr()
    return code, captured.out, captured.err


def test_the_only_ld2420_input_is_used_among_others(tmp_path: Path) -> None:
    path = write_config(tmp_path, DOOR, RADAR)

    assert select_input(inputs_of(path), None, str(path)).id == "radar"


def test_a_named_input_is_used(tmp_path: Path) -> None:
    path = write_config(tmp_path, RADAR, OTHER)

    assert select_input(inputs_of(path), "hall", str(path)).ld2420.device == "/dev/ttyFAKE2"


def test_an_unknown_id_lists_the_ld2420_inputs(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    path = write_config(tmp_path, DOOR, RADAR, OTHER)

    code, out, err = run(["ld2420", "--config", str(path), "--input", "nope"], capsys, port_factory=never_opened)

    assert code == 2
    assert out == ""
    assert "no input nope" in err
    assert "the ld2420_uart inputs are: radar, hall" in err


def test_an_unknown_id_with_no_ld2420_input_says_so(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    path = write_config(tmp_path, DOOR)

    code, _, err = run(["ld2420", "--config", str(path), "--input", "nope"], capsys, port_factory=never_opened)

    assert code == 2
    assert "there is no ld2420_uart input at all" in err


def test_an_id_of_another_type_is_refused_with_its_type(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    path = write_config(tmp_path, DOOR, RADAR)

    code, _, err = run(["ld2420", "--config", str(path), "--input", "door"], capsys, port_factory=never_opened)

    assert code == 2
    assert "input door is of type gpio, not ld2420_uart" in err


def test_no_ld2420_input_says_to_add_one(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    for inputs in ((), (DOOR,)):
        path = write_config(tmp_path, *inputs)

        code, _, err = run(["ld2420", "--config", str(path)], capsys, port_factory=never_opened)

        assert code == 2
        assert "no ld2420_uart input in presence.inputs" in err
        assert "README" in err


def test_several_ld2420_inputs_need_a_name(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    path = write_config(tmp_path, RADAR, OTHER)

    code, _, err = run(["ld2420", "--config", str(path)], capsys, port_factory=never_opened)

    assert code == 2
    assert "more than one ld2420_uart input (radar, hall)" in err
    assert "--input" in err


def test_a_missing_or_bad_config_exits_2(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    missing = tmp_path / "nope.yaml"
    bad = tmp_path / "bad.yaml"
    bad.write_text("display_id: hallway\nmqtt:\n  host: h\n  port: 99999\n")

    for path in (missing, bad):
        code, _, err = run(["ld2420", "--config", str(path)], capsys, port_factory=never_opened)

        assert code == 2
        assert str(path) in err
        assert "Traceback" not in err


@pytest.mark.parametrize(
    "bad",
    [
        ["--seconds", "0"],
        ["--seconds", "-5"],
        ["--seconds", "soon"],
        ["--seconds", "nan"],
        ["--wait", "-1"],
        ["--margin", "0.9"],
        ["--margin", "inf"],
        ["--log-level", "LOUD"],
    ],
)
def test_bad_options_exit_2(bad: list[str], tmp_path: Path) -> None:
    path = write_config(tmp_path, RADAR)

    with pytest.raises(SystemExit) as exit_info:
        calibrate.main(["ld2420", "--config", str(path), *bad], port_factory=never_opened)

    assert exit_info.value.code == 2


def test_a_sensor_command_is_required() -> None:
    with pytest.raises(SystemExit) as exit_info:
        calibrate.main([])

    assert exit_info.value.code == 2


# --- Against a fake port that keeps streaming ---

WRITE_THRESHOLDS = 0x0007


def streamed_frame(count: int) -> bytes:
    """Frame number `count`: gate g reads 3 g + (count mod 4), so each gate's peak is 3 g + 3. The sensor's own flag is
    on in no frame."""
    return energy_frame(0, 0, tuple(3 * gate + count % 4 for gate in range(GATES)))


class StreamingPort(FakePort):
    """A port that sends a frame on every read once it is streaming, so time passes the way it does with a sensor."""

    def __init__(self, sensor: "StreamingSensor", baud: int) -> None:
        super().__init__(sensor, baud)
        self.streaming = sensor.stream_on_open and baud == sensor.baud
        self.count = 0
        self.stream_sensor = sensor

    def write(self, data: bytes) -> int:
        written = super().write(data)
        command = int.from_bytes(data[6:8], "little")
        if command == CMD_END_CONFIG and self.baud == self.sensor.baud and self.sensor.answer_commands:
            self.streaming = True
        return written

    def read(self, size: int = 1) -> bytes:
        if self.queue or not self.streaming:
            return super().read(size)
        time.sleep(0.002)
        self.count += 1
        sensor = self.stream_sensor
        if sensor.first_frame_at is None:
            sensor.first_frame_at = time.monotonic()
        # By time, not by frame count, so the port is lost during the recording however fast this machine is.
        if (
            sensor.fail_after is not None
            and self.sensor.ports[0] is self
            and time.monotonic() - sensor.first_frame_at >= sensor.fail_after
        ):
            raise OSError("cable pulled")
        return sensor.make_frame(self.count)


class StreamingSensor(FakeSensor):
    def __init__(
        self,
        *,
        stream_on_open: bool = False,
        fail_after: float | None = None,
        make_frame: Callable[[int], bytes] = streamed_frame,
        **kwargs: Any,
    ) -> None:
        super().__init__(**kwargs)
        self.stream_on_open = stream_on_open
        # The first port fails this many seconds after its first streamed frame.
        self.fail_after = fail_after
        self.first_frame_at: float | None = None
        self.make_frame = make_frame


class StreamingPorts(FakePorts):
    def __call__(self, device: str, baud: int, timeout: float) -> StreamingPort:
        self.calls.append((device, baud, timeout))
        if self.failures:
            raise self.failures.popleft()
        assert isinstance(self.sensor, StreamingSensor)
        port = StreamingPort(self.sensor, baud)
        self.sensor.ports.append(port)
        return port


FAST_READER = {"retry": 0.01, "silence": 1000.0, "ack_timeout": 0.02, "baud_wait": 0.02}
SHORT = ["--seconds", "0.3", "--wait", "0.05"]


def calibrate_with(
    sensor: StreamingSensor,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    extra: list[str] | None = None,
    **kwargs: Any,
) -> tuple[int, str, str, StreamingPorts]:
    path = write_config(tmp_path, RADAR)
    ports = StreamingPorts(sensor)
    kwargs.setdefault("frame_timeout", 2.0)
    kwargs.setdefault("reader_options", FAST_READER)
    code, out, err = run(
        ["ld2420", "--config", str(path), *(SHORT if extra is None else extra)], capsys, port_factory=ports, **kwargs
    )
    return code, out, err, ports


def reader_threads() -> list[threading.Thread]:
    return [thread for thread in threading.enumerate() if thread.name == "wallcal-ld2420" and thread.is_alive()]


def assert_stopped(sensor: FakeSensor) -> None:
    assert reader_threads() == []
    assert all(port.closed for port in sensor.ports)


def pasted_block(out: str) -> str:
    lines = out.splitlines()
    start = next(index for index, line in enumerate(lines) if line.startswith("Paste this under"))
    end = next(index for index, line in enumerate(lines) if line.startswith("Then start the agent again"))
    return "\n".join(lines[start + 1 : end])


def test_a_calibration_prints_a_table_and_thresholds_the_config_accepts(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    sensor = StreamingSensor()

    code, out, err, ports = calibrate_with(sensor, tmp_path, capsys)

    assert code == 0, err
    assert sensor.commands() == [0x00FF, 0x0000, 0x0012, 0x00FE]
    assert WRITE_THRESHOLDS not in sensor.commands()
    assert ports.calls[0][:2] == ("/dev/ttyFAKE", 115200)
    assert "sudo systemctl stop wallcal-agent" in out
    assert "Leave the room now and keep out of it: recording starts in 0.05 s and lasts 0.3 s." in out
    assert "Input radar on /dev/ttyFAKE:" in out
    assert "frames of the empty room in 0.3 s" in out
    assert "Gate  Distance" in out
    assert "0.70-1.40 m" in out
    assert "Suggested (arrive/stay)" in out
    assert "Paste this under the `radar` input in" in out
    assert out.rstrip().endswith("Then start the agent again: sudo systemctl start wallcal-agent")

    block = yaml.safe_load(pasted_block(out))
    arrive, stay = suggest_thresholds([3 * gate + 3 for gate in range(GATES)])
    assert block == {"thresholds": {"arrive": arrive, "stay": stay}}

    path = tmp_path / "config.yaml"
    data = yaml.safe_load(path.read_text())
    data["presence"]["inputs"][0].update(block)
    parsed = parse_config(data).presence.inputs[0].ld2420
    assert (parsed.arrive, parsed.stay) == (tuple(arrive), tuple(stay))
    assert_stopped(sensor)


def test_it_works_whether_or_not_presence_is_switched_on(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    sensor = StreamingSensor()
    path = write_config(tmp_path, RADAR, presence=True)

    code, _, err = run(
        ["ld2420", "--config", str(path), *SHORT],
        capsys,
        port_factory=StreamingPorts(sensor),
        frame_timeout=2.0,
        reader_options=FAST_READER,
    )

    assert code == 0, err
    assert_stopped(sensor)


def test_progress_is_printed_while_recording(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    sensor = StreamingSensor()

    code, out, _, _ = calibrate_with(sensor, tmp_path, capsys, progress_every=0.05)

    assert code == 0
    assert " frames so far, " in out
    assert " s left" in out
    assert_stopped(sensor)


def test_the_zone_and_thresholds_in_the_config_are_the_ones_compared(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    sensor = StreamingSensor()
    radar = {**RADAR, "min_m": 0.7, "max_m": 2.0, "thresholds": {"arrive": [90] * GATES, "stay": [60] * GATES}}
    path = write_config(tmp_path, radar)

    code, out, err = run(
        ["ld2420", "--config", str(path), *SHORT],
        capsys,
        port_factory=StreamingPorts(sensor),
        frame_timeout=2.0,
        reader_options=FAST_READER,
    )

    assert code == 0, err
    rows = [
        line.split()
        for line in out.splitlines()
        if line.split()[:1] and line.split()[0].isdigit() and "m" in line.split()
    ]
    assert [row[3] for row in rows] == ["no", "yes", "yes"] + ["no"] * 13
    assert all("90/60" in " ".join(row) for row in rows)
    # Gate 2 peaks at 9, well under 60: no loud-gate note.
    assert "above the stay threshold in use now" not in out
    assert_stopped(sensor)


def test_a_sensor_that_ignores_commands_but_streams_is_calibrated(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    sensor = StreamingSensor(answer_commands=False, stream_on_open=True)

    code, out, err, _ = calibrate_with(sensor, tmp_path, capsys)

    assert code == 0, err
    assert "Paste this under" in out
    assert_stopped(sensor)


def test_a_port_that_is_lost_while_recording_is_noted(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    # Recording starts a little after the first frame (the poll for it, then the 0.05 s wait) and lasts 1 s.
    sensor = StreamingSensor(fail_after=0.3)

    code, out, err, ports = calibrate_with(sensor, tmp_path, capsys, extra=["--seconds", "1", "--wait", "0.05"])

    assert code == 0, err
    assert len(ports.calls) >= 2
    assert "went quiet or the port was lost during the recording" in out
    assert_stopped(sensor)


def test_no_frames_at_all_exits_1_and_says_where_to_look(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    sensor = StreamingSensor(baud=1)  # silent at the speed the config names

    code, out, err, _ = calibrate_with(sensor, tmp_path, capsys, frame_timeout=0.25)

    assert code == 1
    assert "no energy frames arrived from /dev/ttyFAKE in 0.25 s" in err
    assert "wiring" in err
    assert "Paste this under" not in out
    assert_stopped(sensor)


def test_a_sensor_that_sends_text_cannot_be_calibrated(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    sensor = StreamingSensor(answer_commands=False, streaming=b"OFF\r\n")

    code, out, err, _ = calibrate_with(sensor, tmp_path, capsys, frame_timeout=0.25)

    assert code == 1
    assert "sends text, not energy frames" in err
    assert "refused energy mode" in err
    assert "Paste this under" not in out
    assert_stopped(sensor)


def short_frame(count: int) -> bytes:
    """An energy frame with presence and distance but no gate energies."""
    return energy_frame(0, 0, ())


def test_frames_without_gate_energies_cannot_be_calibrated(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    sensor = StreamingSensor(make_frame=short_frame)

    code, out, err, _ = calibrate_with(sensor, tmp_path, capsys, frame_timeout=0.25)

    assert code == 1
    assert "don't carry the 16 gate energies" in err
    assert "sends text" not in err
    assert "Paste this under" not in out
    assert_stopped(sensor)


def test_a_port_that_cannot_be_opened_exits_1_with_hints(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    sensor = StreamingSensor()
    path = write_config(tmp_path, RADAR)
    ports = StreamingPorts(sensor)
    ports.failures.append(PermissionError("[Errno 13] Permission denied: '/dev/ttyFAKE'"))

    code, out, err = run(
        ["ld2420", "--config", str(path), *SHORT], capsys, port_factory=ports, reader_options=FAST_READER
    )

    assert code == 1
    assert "could not open /dev/ttyFAKE: [Errno 13] Permission denied" in err
    assert "sudo systemctl stop wallcal-agent" in err
    assert "dialout" in err
    assert "raspi-config" in err
    assert "must be stopped first" in out
    assert_stopped(sensor)


def test_too_few_frames_exit_1_and_explain(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    sensor = StreamingSensor()

    # 0.02 s of recording holds fewer than the 20 frames needed.
    code, out, err, _ = calibrate_with(sensor, tmp_path, capsys, extra=["--seconds", "0.01", "--wait", "0"])

    assert code == 1
    assert "frames in 0.01 s; at least 20 are needed" in err
    assert "Paste this under" not in out
    assert_stopped(sensor)


class Sleeper:
    """A sleep that raises Ctrl-C at the chosen point."""

    def __init__(self, interrupt: str) -> None:
        self.interrupt = interrupt
        self.calls: list[float] = []

    def __call__(self, seconds: float) -> None:
        self.calls.append(seconds)
        if (
            self.interrupt == "listening"
            or (self.interrupt == "waiting" and seconds == 0.07)
            or (self.interrupt == "recording" and 0.07 in self.calls[:-1])
        ):
            raise KeyboardInterrupt
        time.sleep(seconds)


@pytest.mark.parametrize("when", ["listening", "waiting", "recording"])
def test_ctrl_c_stops_the_reader_suggests_nothing_and_exits_130(
    when: str, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Silent while listening, so Ctrl-C certainly comes before the first frame.
    sensor = StreamingSensor(baud=1) if when == "listening" else StreamingSensor()

    code, out, err, _ = calibrate_with(
        sensor, tmp_path, capsys, extra=["--seconds", "0.5", "--wait", "0.07"], sleep=Sleeper(when), frame_timeout=5.0
    )

    assert code == 130
    assert "nothing was suggested" in err
    assert "Paste this under" not in out
    assert_stopped(sensor)


def test_the_hook_gets_frames_only_while_recording() -> None:
    cal = calibration()
    recorder = calibrate._Recorder(cal)
    frame = Ld2420Energy(present=True, distance_cm=100, gates=gates_with(g1=5), data_length=35)

    recorder.on_frame(frame, 0.0)
    assert recorder.first_frame.is_set()
    assert recorder.frames() == 0
    recorder.recording(True)
    recorder.on_frame(frame, 0.1)
    recorder.on_frame(Ld2420Energy(present=True, distance_cm=100, gates=(), data_length=3), 0.2)
    recorder.recording(False)
    recorder.on_frame(frame, 0.3)

    assert recorder.frames() == 1
    assert recorder.short_frames == 1
    assert cal.result().flagged == 1


def test_main_prints_to_the_streams_it_is_given(tmp_path: Path) -> None:
    sensor = StreamingSensor()
    path = write_config(tmp_path, RADAR)
    out, err = io.StringIO(), io.StringIO()

    code = calibrate.main(
        ["ld2420", "--config", str(path), *SHORT],
        port_factory=StreamingPorts(sensor),
        frame_timeout=2.0,
        reader_options=FAST_READER,
        out=out,
        err=err,
    )

    assert code == 0
    assert "Paste this under" in out.getvalue()
    assert err.getvalue() == ""
