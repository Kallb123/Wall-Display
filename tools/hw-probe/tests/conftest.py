import io
from pathlib import Path

import pytest

from hw_probe.context import Context

from .fakes import FakeClock, FakeRunner, ScriptedPrompter


@pytest.fixture(autouse=True)
def no_kiosk_conf(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Points the render probe at a kiosk config that doesn't exist, so the Pi's own never leaks into a test."""
    path = tmp_path / "kiosk.conf"
    monkeypatch.setenv("WALLCAL_KIOSK_CONF", str(path))
    return path


@pytest.fixture
def runner() -> FakeRunner:
    return FakeRunner()


@pytest.fixture
def prompter() -> ScriptedPrompter:
    return ScriptedPrompter()


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock()


@pytest.fixture
def out() -> io.StringIO:
    return io.StringIO()


@pytest.fixture
def ctx(runner: FakeRunner, prompter: ScriptedPrompter, clock: FakeClock, out: io.StringIO) -> Context:
    """A context where every program is "installed" under /usr/bin. Tests may replace `which`."""
    return Context(
        runner=runner,
        prompter=prompter,
        out=out,
        sleep=clock.sleep,
        monotonic=clock.monotonic,
        which=lambda name: f"/usr/bin/{name}",
    )
