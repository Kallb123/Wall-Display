import argparse
import io
import re
from collections.abc import Callable
from typing import Any

import pytest

from hw_probe import cli, presence
from hw_probe.agent_code import AgentCodeMissing
from hw_probe.context import Context
from hw_probe.presence import InputStats
from hw_probe.report import Section, Status

from .fakes import FakeClock, FakeRunner, ScriptedPrompter

WALL = 1_700_000_000.0


def parse(*argv: str) -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    presence.add_arguments(parser)
    return parser.parse_args(argv)


def check(section: Section, name: str):
    return next(item for item in section.checks if item.name == name)


# --- The analysis, with made-up changes ---


def test_seconds_on_counts_the_time_the_state_was_true():
    changes = [(10.0, True), (20.0, False), (30.0, True), (35.0, False)]
    assert presence.seconds_on(changes, 0, 100) == 15
    # A window that cuts through the runs.
    assert presence.seconds_on(changes, 15, 32) == 7
    assert presence.seconds_on([], 0, 100) == 0


def test_seconds_on_counts_a_state_still_true_at_the_end():
    assert presence.seconds_on([(10.0, True)], 0, 25) == 15
    # Before the first change it counts as nobody.
    assert presence.seconds_on([(10.0, False)], 0, 25) == 0


def test_change_count_leaves_out_the_first_answer():
    assert presence.change_count([]) == 0
    assert presence.change_count([(1.0, False)]) == 0
    assert presence.change_count([(1.0, False), (5.0, True), (9.0, False)]) == 2


def test_durations_use_the_unit_that_reads_best():
    assert presence.format_duration(0.4) == "0 s"
    assert presence.format_duration(42) == "42 s"
    assert presence.format_duration(245) == "4 min 05 s"
    assert presence.format_duration(2 * 3600 + 7 * 60 + 30) == "2 h 07 min"


def test_sizes():
    assert presence.size_text(512) == "512 bytes"
    assert presence.size_text(20 * 1024) == "20 KB"
    assert presence.size_text(3 * 1024 * 1024) == "3.0 MB"


def test_live_lines():
    line = presence.input_line(WALL, "ld2420", True, 2.14)
    assert re.fullmatch(r"\d\d:\d\d:\d\d  ld2420   someone there 2\.1 m", line)
    assert presence.input_line(WALL, "gpio", False, None).endswith("nobody")
    fused = presence.fused_line(WALL, True, "ld2420 at 2.1 m")
    assert re.fullmatch(r"\d\d:\d\d:\d\d  FUSED    someone there ld2420 at 2\.1 m", fused)


def test_input_rows_have_a_row_for_each_input():
    stats = [
        InputStats(
            "radar",
            "ld2420_uart",
            readings=900,
            confirmed=[(0.0, False), (10.0, True), (70.0, False)],
            unhealthy=[(0.0, False), (80.0, True), (90.0, False)],
        ),
        InputStats("pin", "gpio"),
    ]
    assert presence.input_rows(stats, 0, 100) == [
        ["radar", "ld2420_uart", "900", "1 min 00 s", "2", "10 s"],
        ["pin", "gpio", "0", "0 s", "0", "0 s"],
    ]


def test_fused_summary():
    text = presence.fused_summary([(0.0, False), (10.0, True), (70.0, False)], 0, 120)
    assert text == "2 changes; someone was there for 1 min 00 s of the 2 min 00 s recorded (50%)"
    assert presence.fused_summary([], 0, 0).startswith("0 changes;")
    assert presence.fused_summary([(0.0, False), (1.0, True)], 0, 2).startswith("1 change;")


# --- The options ---


def test_the_options_have_the_documented_defaults():
    args = parse()
    assert (args.gpio, args.ld2410, args.ld2420) == (None, None, None)
    assert (args.hold_ms, args.mode, args.minutes, args.record) == (500, "any", None, None)
    assert (args.ld2410_baud, args.ld2420_baud, args.min_m, args.max_m) == (256000, "auto", 0, 11.2)


def test_a_bare_input_flag_takes_the_agents_default():
    args = parse("--gpio", "--ld2410", "--ld2420")
    assert (args.gpio, args.ld2410, args.ld2420) == (27, "/dev/serial0", "/dev/serial0")
    args = parse("--gpio", "17", "--ld2420", "/dev/ttyUSB0")
    assert (args.gpio, args.ld2420) == (17, "/dev/ttyUSB0")


def test_the_defaults_match_the_agents_config():
    from wallcal_agent import config

    presence_config = config.PresenceConfig()
    assert presence_config.pin == presence.DEFAULT_PIN
    assert presence_config.hold_ms == presence.DEFAULT_HOLD_MS
    assert presence_config.uart.device == presence.DEFAULT_DEVICE
    assert presence_config.uart.baud == presence.DEFAULT_LD2410_BAUD
    ld2420 = config.Ld2420Config()
    assert (ld2420.device, ld2420.baud, ld2420.min_m, ld2420.max_m) == (
        presence.DEFAULT_DEVICE,
        None,
        presence.DEFAULT_MIN_M,
        presence.DEFAULT_MAX_M,
    )
    assert presence.UART_BAUDS == config.UART_BAUDS
    assert config.FusionConfig().mode == "any"


def test_the_help_says_the_camera_is_left_to_the_agent():
    parser = argparse.ArgumentParser()
    presence.add_arguments(parser)
    assert "--record-presence" in parser.description


# --- The real inputs, built but not started ---


def test_build_inputs_makes_what_the_agent_makes():
    from wallcal_agent.fusion import EvidenceInput, SwitchInput

    args = parse("--gpio", "17", "--ld2410", "/dev/ttyA", "--ld2420", "/dev/ttyB", "--hold-ms", "750", "--max-m", "6")
    items = presence.build_inputs(args, lambda: 0.0)
    assert [(spec.id, spec.type, spec.hold) for spec, _ in items] == [
        ("gpio", "gpio", 0.75),
        ("ld2410", "ld2410_uart", 0.75),
        ("ld2420", "ld2420_uart", 0.75),
    ]
    gpio, ld2410, ld2420 = (source for _, source in items)
    assert isinstance(gpio, SwitchInput)
    assert isinstance(ld2410, SwitchInput)
    assert not isinstance(ld2420, SwitchInput)
    assert isinstance(ld2420, EvidenceInput)


def test_build_inputs_makes_only_what_was_asked_for():
    assert presence.build_inputs(parse("--ld2420"), lambda: 0.0)[0][0].id == "ld2420"
    assert len(presence.build_inputs(parse("--gpio"), lambda: 0.0)) == 1


# --- Running it, with fake inputs and a fake clock ---


class FakeInput:
    def __init__(self, error: Exception | None = None) -> None:
        self.error = error
        self.deliver: Callable[[Any], None] | None = None
        self.stops = 0

    def start(self, on_evidence: Callable[[Any], None]) -> None:
        if self.error is not None:
            raise self.error
        self.deliver = on_evidence

    def stop(self) -> None:
        self.stops += 1


class Sim:
    """Plays a script of readings against the fake clock: the clock moves when the probe sleeps, and every reading
    whose time has come is handed to its input then, stamped with the time it arrives."""

    def __init__(self, clock: FakeClock, script: list[tuple[float, str, dict[str, Any]]]) -> None:
        from wallcal_agent.fusion import FusionInput

        self.clock = clock
        self.begin = clock.now
        self.script = sorted(script, key=lambda item: item[0])
        self.inputs: dict[str, FakeInput] = {}
        self.interrupt_at: float | None = None
        self.FusionInput = FusionInput

    def build(self, args: argparse.Namespace, clock: Callable[[], float]):
        kinds = {"gpio": "gpio", "ld2410": "ld2410_uart", "ld2420": "ld2420_uart"}
        wanted = [name for name in kinds if getattr(args, name) is not None]
        return [
            (self.FusionInput(name, args.hold_ms / 1000, type=kinds[name]), self.inputs.setdefault(name, FakeInput()))
            for name in wanted
        ]

    def sleep(self, seconds: float) -> None:
        from wallcal_agent.fusion import Evidence

        self.clock.sleep(seconds)
        while self.script and self.begin + self.script[0][0] <= self.clock.now:
            _, name, fields = self.script.pop(0)
            fields = {"confidence": 1.0, "healthy": True, **fields}
            if name in self.inputs and self.inputs[name].deliver is not None:
                self.inputs[name].deliver(Evidence(at=self.clock.now, **fields))  # type: ignore[misc]
        if self.interrupt_at is not None and self.clock.now >= self.begin + self.interrupt_at:
            raise KeyboardInterrupt


def recorder_to(stream: io.StringIO):
    from wallcal_agent.presence_record import PresenceRecorder

    return lambda path: PresenceRecorder(stream, source="hw-probe test", wall_clock=lambda: WALL)


def run_probe(
    ctx: Context,
    clock: FakeClock,
    script: list[tuple[float, str, dict[str, Any]]],
    *argv: str,
    stream: io.StringIO | None = None,
    sim: Sim | None = None,
    **kwargs: Any,
) -> tuple[Section, Sim]:
    sim = sim or Sim(clock, script)
    ctx.sleep = sim.sleep
    if stream is not None:
        kwargs["open_recorder"] = recorder_to(stream)
    section = presence.run(parse(*argv), ctx, build_inputs=sim.build, wall_clock=lambda: WALL, **kwargs)
    return section, sim


EVENING = [
    (1.0, "gpio", {"present": True}),
    (1.2, "ld2420", {"present": True, "distance_m": 2.1}),
    (20.0, "gpio", {"present": False}),
    (20.0, "ld2420", {"present": False}),
]


def test_a_run_ticks_the_fusion_and_summarises(ctx, clock, out):
    section, sim = run_probe(ctx, clock, EVENING, "--gpio", "--ld2420", "--minutes", "1")
    assert section.title == "Presence recording"
    assert not section.failed
    assert section.fact_value("Inputs") == "gpio (gpio), ld2420 (ld2420_uart)"
    assert section.fact_value("Fusion mode") == "any"
    assert section.fact_value("Duration") == "1 min 00 s (ended by time)"
    table = section.tables[0]
    rows = {row[0]: row for row in table.rows}
    assert int(rows["gpio"][2]) >= 2
    # The hold is 0.5 s, so each input's confirmed times are a little after the readings.
    assert rows["ld2420"][3] == "19 s"
    assert rows["ld2420"][4] == "1"
    assert "someone was there for 19 s" in check(section, "Fused answer").detail
    assert sim.inputs["gpio"].stops == 1
    assert sim.inputs["ld2420"].stops == 1
    live = out.getvalue()
    assert re.search(r"ld2420 +someone there 2\.1 m", live)
    assert re.search(r"FUSED +someone there", live)
    assert re.search(r"FUSED +nobody", live)
    assert "Press Enter to stop" in live


def test_the_clock_ends_the_run(ctx, clock):
    section, _ = run_probe(ctx, clock, [(0.0, "gpio", {"present": False})], "--gpio", "--minutes", "0.5")
    assert clock.now == pytest.approx(1030.0, abs=0.2)
    assert section.fact_value("Duration").endswith("(ended by time)")


def test_enter_ends_the_run(clock, out):
    prompter = ScriptedPrompter(enter_polls=[False, False, True])
    ctx = Context(runner=FakeRunner(), prompter=prompter, out=out, sleep=clock.sleep, monotonic=clock.monotonic)
    section, _ = run_probe(ctx, clock, [(0.0, "gpio", {"present": True})], "--gpio")
    assert section.fact_value("Duration") == "0 s (ended by Enter)"
    assert prompter.poll_timeouts == [0, 0, 0]
    assert not section.failed


def test_ctrl_c_ends_the_recording_cleanly(ctx, clock):
    from wallcal_agent.presence_record import read_recording

    stream = io.StringIO()
    sim = Sim(clock, EVENING)
    sim.interrupt_at = 10.0
    section, _ = run_probe(ctx, clock, [], "--gpio", "--ld2420", "--record", "x.jsonl", stream=stream, sim=sim)
    assert section.fact_value("Duration").endswith("(ended by Ctrl-C)")
    assert not section.failed
    assert sim.inputs["gpio"].stops == 1
    assert sim.inputs["ld2420"].stops == 1
    segment = read_recording(stream.getvalue().splitlines()).segments[0]
    assert segment.stopped
    assert segment.end_at == pytest.approx(clock.now)
    assert check(section, "Recording").status is Status.PASS


def test_a_ctrl_c_while_an_input_starts_still_stops_and_closes_the_recording(ctx, clock):
    from wallcal_agent.presence_record import read_recording

    stream = io.StringIO()
    sim = Sim(clock, [])
    sim.inputs["gpio"] = FakeInput()
    sim.inputs["ld2420"] = FakeInput(error=KeyboardInterrupt())
    section, _ = run_probe(ctx, clock, [], "--gpio", "--ld2420", "--record", "x.jsonl", stream=stream, sim=sim)
    assert sim.inputs["gpio"].stops == 1
    assert read_recording(stream.getvalue().splitlines()).segments[0].stopped
    assert section.fact_value("Duration").endswith("(ended by Ctrl-C)")


def test_the_recording_is_what_the_agent_would_read(ctx, clock):
    from wallcal_agent.fusion import FusionSettings
    from wallcal_agent.presence_record import read_recording

    stream = io.StringIO()
    section, _ = run_probe(
        ctx, clock, EVENING, "--gpio", "--ld2420", "--mode", "confirm", "--minutes", "1", "--record", "x", stream=stream
    )
    recording = read_recording(stream.getvalue().splitlines())
    assert recording.skipped == 0
    segment = recording.segments[0]
    assert segment.source == "hw-probe test"
    assert segment.wall == WALL
    assert segment.stopped
    assert segment.settings == FusionSettings(mode="confirm")
    assert [(item.id, item.type, item.hold) for item in segment.inputs] == [
        ("gpio", "gpio", 0.5),
        ("ld2420", "ld2420_uart", 0.5),
    ]
    assert [(event.input_id, event.evidence.present) for event in segment.events] == [
        ("gpio", True),
        ("ld2420", True),
        ("gpio", False),
        ("ld2420", False),
    ]
    assert [state.present for state in segment.states] == [True, False]
    assert segment.events[1].evidence.distance_m == 2.1
    # What is said about the file adds up: start, four readings, two states and stop.
    assert check(section, "Recording").detail.startswith("8 records written to x")
    assert section.fact_value("Record file") == "x"
    assert any("wallcal-agent replay x --config your-config.yaml --rename ld2420=radar" in n for n in section.notes)


def test_the_default_recorder_appends_to_a_real_file(ctx, clock, tmp_path):
    from wallcal_agent.presence_record import load_recording

    path = tmp_path / "evening.jsonl"
    for _ in range(2):
        section, _ = run_probe(ctx, clock, EVENING, "--gpio", "--minutes", "0.5", "--record", str(path))
        assert not section.failed
    assert len(load_recording(path).segments) == 2
    assert "KB" in check(section, "Recording").detail or "bytes" in check(section, "Recording").detail


def test_an_unhealthy_input_is_counted(ctx, clock):
    script = [
        (0.0, "ld2420", {"present": False}),
        (10.0, "ld2420", {"present": None, "healthy": False}),
        (25.0, "ld2420", {"present": False}),
    ]
    section, _ = run_probe(ctx, clock, script, "--ld2420", "--minutes", "1")
    row = section.tables[0].rows[0]
    assert row[5] == "15 s"
    assert "15 s" in check(section, "Input ld2420 not working").detail


def test_an_input_that_never_reads_fails_the_probe(ctx, clock):
    section, _ = run_probe(ctx, clock, [(0.0, "gpio", {"present": False})], "--gpio", "--ld2420", "--minutes", "0.2")
    assert check(section, "Input ld2420").status is Status.FAIL
    assert section.failed
    assert "Input gpio" not in [item.name for item in section.checks]


def test_an_input_that_will_not_start_fails_and_the_others_are_stopped(ctx, clock):
    from wallcal_agent.hardware import PresenceError

    sim = Sim(clock, [])
    sim.inputs["gpio"] = FakeInput()
    sim.inputs["ld2420"] = FakeInput(error=PresenceError("No module named 'serial'"))
    stream = io.StringIO()
    section, _ = run_probe(
        ctx, clock, [], "--gpio", "--ld2420", "--minutes", "1", "--record", "x", stream=stream, sim=sim
    )
    failed = check(section, "Input ld2420")
    assert failed.status is Status.FAIL
    assert "sudo apt install python3-serial" in failed.detail
    assert sim.inputs["gpio"].stops == 1
    assert section.tables == []
    # The segment is still closed properly.
    assert stream.getvalue().rstrip().endswith("}") and '"type":"stop"' in stream.getvalue()


def test_a_pin_that_will_not_open_says_what_to_check(ctx, clock):
    from wallcal_agent.hardware import PresenceError

    sim = Sim(clock, [])
    sim.inputs["gpio"] = FakeInput(error=PresenceError("Permission denied"))
    section, _ = run_probe(ctx, clock, [], "--gpio", "--minutes", "1", sim=sim)
    assert "gpio group" in check(section, "Input gpio").detail


def test_a_record_file_that_cannot_be_opened_fails_before_anything_starts(ctx, clock):
    def refuse(path: str):
        raise PermissionError(13, "Permission denied")

    sim = Sim(clock, [])
    section, _ = run_probe(
        ctx, clock, [], "--gpio", "--minutes", "1", "--record", "/nope/x", sim=sim, open_recorder=refuse
    )
    assert check(section, "Record file").status is Status.FAIL
    assert "Permission denied" in check(section, "Record file").detail
    # The input was built, but never started.
    assert sim.inputs["gpio"].deliver is None


def test_a_recording_that_stopped_part_way_is_reported(ctx, clock):
    class Full(io.StringIO):
        def write(self, text: str) -> int:
            if self.tell() > 300:
                raise OSError(28, "No space left on device")
            return super().write(text)

    stream = Full()
    section, _ = run_probe(ctx, clock, EVENING, "--gpio", "--ld2420", "--minutes", "1", "--record", "x", stream=stream)
    assert check(section, "Recording").status is Status.FAIL


def test_nothing_to_read_is_a_failed_check(ctx, clock):
    section, _ = run_probe(ctx, clock, [], "--minutes", "1")
    assert check(section, "Options").status is Status.FAIL
    assert "--gpio" in check(section, "Options").detail


@pytest.mark.parametrize(
    "argv, words",
    [
        (("--ld2410", "/dev/a", "--ld2420", "/dev/a"), "one serial port"),
        (("--gpio", "--hold-ms", "99999"), "--hold-ms"),
        (("--gpio", "--minutes", "0"), "--minutes"),
        (("--ld2420", "--min-m", "5", "--max-m", "3"), "--max-m"),
    ],
)
def test_bad_options_fail_before_anything_opens(ctx, clock, argv, words):
    sim = Sim(clock, [])
    section, _ = run_probe(ctx, clock, [], *argv, sim=sim)
    assert check(section, "Options").status is Status.FAIL
    assert words in check(section, "Options").detail
    assert sim.inputs == {}


def test_without_a_terminal_it_needs_minutes(clock, out):
    ctx = Context(
        runner=FakeRunner(),
        prompter=ScriptedPrompter(interactive=False),
        out=out,
        sleep=clock.sleep,
        monotonic=clock.monotonic,
    )
    section, _ = run_probe(ctx, clock, [], "--gpio")
    assert "--minutes" in check(section, "Options").detail
    # With --minutes it runs, and says Ctrl-C rather than Enter.
    section, _ = run_probe(ctx, clock, [(0.0, "gpio", {"present": False})], "--gpio", "--minutes", "0.1")
    assert not section.failed
    assert "Ctrl-C stops it" in out.getvalue()
    assert "Press Enter" not in out.getvalue()


def test_missing_agent_code_is_a_failed_check(ctx, clock, monkeypatch):
    def missing() -> None:
        raise AgentCodeMissing("not here")

    monkeypatch.setattr(presence, "ensure_agent_code", missing)
    section, _ = run_probe(ctx, clock, [], "--gpio", "--minutes", "1")
    assert check(section, "Pi agent code").detail == "not here"


def test_it_is_registered_with_the_command_line():
    assert cli.PROBES["presence"] == "hw_probe.presence"
    assert "presence" in cli.HELP_SUMMARIES


def test_the_command_line_runs_it(clock, out):
    sim = Sim(clock, EVENING)
    ctx_made = Context(
        runner=FakeRunner(),
        prompter=ScriptedPrompter(),
        out=out,
        sleep=sim.sleep,
        monotonic=clock.monotonic,
    )

    class Probe:
        add_arguments = staticmethod(presence.add_arguments)

        @staticmethod
        def run(args, ctx):
            return presence.run(args, ctx, build_inputs=sim.build, wall_clock=lambda: WALL)

    code = cli.main(
        ["presence", "--gpio", "--minutes", "1", "--no-report"],
        ctx_factory=lambda args, stream: ctx_made,
        probes={"presence": Probe},
        out=out,
    )
    assert code == 0
    text = out.getvalue()
    assert "Presence recording" in text
    assert "Someone there" in text
