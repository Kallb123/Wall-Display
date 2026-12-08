"""Switching the monitor to the Pi's input: the `WALL` request on pi/screen/set, and the Active Source that follows an
`on` with the cec back end. As with the other screen tests the rig has no worker thread, so `run_screen_work()` is the
worker's turn and each test decides when it comes."""

import logging
from collections.abc import Callable
from dataclasses import replace

import pytest

from wallcal_agent.config import CecConfig, Config, ScreenConfig

from .conftest import AgentRig

SCREEN_SET = "wallcal/hallway/pi/screen/set"
SCREEN_STATE = "wallcal/hallway/pi/screen/state"
AGENT_LOGGER = "wallcal_agent.agent"


def cec_config(config: Config, take_input: bool = True) -> Config:
    return replace(config, screen=ScreenConfig(backend="cec", cec=CecConfig(take_input=take_input)))


@pytest.fixture
def cec_rig(config: Config, make_agent: Callable[[Config], AgentRig]) -> AgentRig:
    """A started, connected agent with the cec back end (and `take_input` on, the default), and the panel on."""
    built = make_agent(cec_config(config))
    built.agent.start()
    built.client.broker_accepts()
    built.agent.run_screen_work()
    built.client.clear()
    return built


def ask(rig: AgentRig, payload: str, retain: bool = False) -> None:
    rig.client.message_arrives(SCREEN_SET, payload, retain=retain)


def work(rig: AgentRig) -> None:
    rig.agent.run_screen_work()


def test_wall_takes_the_input_and_leaves_the_power_alone(cec_rig: AgentRig) -> None:
    ask(cec_rig, "WALL")

    # Nothing happens on paho's thread.
    assert cec_rig.screen.input_calls == 0
    work(cec_rig)

    assert cec_rig.screen.input_calls == 1
    assert cec_rig.screen.set_calls == []


def test_a_retained_wall_is_ignored_with_a_note(cec_rig: AgentRig, caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.INFO, logger=AGENT_LOGGER):
        ask(cec_rig, "WALL", retain=True)
        work(cec_rig)

    assert cec_rig.screen.input_calls == 0
    assert "Ignoring the retained WALL on wallcal/hallway/pi/screen/set" in caplog.text


def test_wall_while_the_panel_is_off_is_skipped(cec_rig: AgentRig, caplog: pytest.LogCaptureFixture) -> None:
    ask(cec_rig, "off")
    work(cec_rig)

    with caplog.at_level(logging.INFO, logger=AGENT_LOGGER):
        ask(cec_rig, "WALL")
        work(cec_rig)

    assert cec_rig.screen.input_calls == 0
    assert cec_rig.screen.set_calls == [False]
    assert "Not showing the wall" in caplog.text


def test_wall_arriving_with_an_off_is_skipped(cec_rig: AgentRig) -> None:
    ask(cec_rig, "off")
    ask(cec_rig, "WALL")
    work(cec_rig)

    assert cec_rig.screen.set_calls == [False]
    assert cec_rig.screen.input_calls == 0


def test_on_takes_the_input_after_the_power(cec_rig: AgentRig) -> None:
    ask(cec_rig, "on")
    work(cec_rig)

    assert cec_rig.screen.set_calls == [True]
    assert cec_rig.screen.input_calls == 1


def test_off_does_not_take_the_input(cec_rig: AgentRig) -> None:
    ask(cec_rig, "off")
    work(cec_rig)

    assert cec_rig.screen.input_calls == 0


def test_on_does_not_take_the_input_when_the_config_says_not_to(
    config: Config, make_agent: Callable[[Config], AgentRig]
) -> None:
    rig = make_agent(cec_config(config, take_input=False))
    rig.agent.start()
    rig.client.broker_accepts()

    ask(rig, "on")
    work(rig)

    assert rig.screen.set_calls == [True]
    assert rig.screen.input_calls == 0


def test_wall_still_works_when_on_does_not_take_the_input(
    config: Config, make_agent: Callable[[Config], AgentRig]
) -> None:
    rig = make_agent(cec_config(config, take_input=False))
    rig.agent.start()
    rig.client.broker_accepts()

    ask(rig, "on")
    ask(rig, "WALL")
    work(rig)

    assert rig.screen.input_calls == 1


def test_wall_arriving_with_a_pending_on_is_folded_into_it(cec_rig: AgentRig) -> None:
    ask(cec_rig, "on")
    ask(cec_rig, "WALL")
    work(cec_rig)

    assert cec_rig.screen.set_calls == [True]
    assert cec_rig.screen.input_calls == 1


def test_wall_arriving_while_an_on_is_being_applied_takes_the_input_once_more(cec_rig: AgentRig) -> None:
    # It came after the on had been applied, so the monitor may have been switched away since.
    ask(cec_rig, "on")
    work(cec_rig)
    ask(cec_rig, "WALL")
    work(cec_rig)

    assert cec_rig.screen.input_calls == 2


def test_wall_does_not_change_what_the_app_last_asked_for(cec_rig: AgentRig) -> None:
    ask(cec_rig, "off", retain=True)
    ask(cec_rig, "WALL")

    assert cec_rig.agent._latest_request is False


def test_wall_is_not_the_screen_being_turned_on_for_the_fallback(
    config: Config, make_agent: Callable[[Config], AgentRig]
) -> None:
    rig = make_agent(cec_config(config))
    rig.agent.start()
    rig.client.broker_accepts()
    calls: list[str] = []
    rig.agent._feed_screen_turned_on = lambda: calls.append("on")  # type: ignore[method-assign]

    ask(rig, "WALL")
    ask(rig, "on")

    assert calls == ["on"]


def test_a_failing_input_request_is_logged_as_an_input_failure_and_the_panel_is_still_on(
    cec_rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    cec_rig.screen.power = False
    cec_rig.screen.input_error = "cec-client exited with status 1: no adapter found"

    with caplog.at_level(logging.DEBUG, logger=AGENT_LOGGER):
        ask(cec_rig, "on")
        work(cec_rig)

    warnings = [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]
    assert warnings == [
        "Could not switch the monitor to the Pi's input: cec-client exited with status 1: no adapter found"
    ]
    assert [p.payload for p in cec_rig.client.publishes if p.topic == SCREEN_STATE] == ["on"]


def test_a_repeated_input_failure_is_a_warning_once(cec_rig: AgentRig, caplog: pytest.LogCaptureFixture) -> None:
    cec_rig.screen.input_error = "boom"

    with caplog.at_level(logging.DEBUG, logger=AGENT_LOGGER):
        for _ in range(3):
            ask(cec_rig, "WALL")
            work(cec_rig)

    assert [r.levelno for r in caplog.records if r.levelno >= logging.WARNING] == [logging.WARNING]


def test_wall_with_a_back_end_that_cannot_switch_says_so_once(rig: AgentRig, caplog: pytest.LogCaptureFixture) -> None:
    rig.client.broker_accepts()
    rig.screen.supports_input = False

    with caplog.at_level(logging.INFO, logger=AGENT_LOGGER):
        for _ in range(3):
            ask(rig, "WALL")
            work(rig)

    assert rig.screen.input_calls == 0
    assert rig.screen.set_calls == []
    notes = [r.getMessage() for r in caplog.records if "can't switch the monitor's input" in r.getMessage()]
    assert notes == ["The black back end can't switch the monitor's input; screen.backend: cec can"]


def test_the_black_back_end_never_takes_the_input_after_an_on(rig: AgentRig) -> None:
    rig.client.broker_accepts()

    ask(rig, "on")
    work(rig)

    assert rig.screen.set_calls == [True]
    assert rig.screen.input_calls == 0


def test_the_fallback_turning_the_panel_on_takes_the_input_too(
    fallback_config: Config, make_agent: Callable[[Config], AgentRig]
) -> None:
    rig = make_agent(cec_config(fallback_config))
    assert rig.presence is not None
    rig.agent.start()
    rig.client.broker_accepts()
    rig.presence.set(False)
    rig.clock.advance(1)
    rig.agent.run_presence_work()
    work(rig)
    rig.clock.advance(5 * 60)
    rig.agent.run_fallback_work()
    rig.screen.power = False
    rig.screen.input_calls = 0

    rig.presence.set(True)
    rig.clock.advance(1)
    rig.agent.run_presence_work()
    rig.agent.run_fallback_work()
    rig.screen.set_calls.clear()
    work(rig)

    assert rig.screen.set_calls == [True]
    assert rig.screen.input_calls == 1


# The app's word on who switches the monitor's power (pi/screen/route), and the agent's own back end.
SCREEN_ROUTE = "wallcal/hallway/pi/screen/route"
SCREEN_BACKEND = "wallcal/hallway/pi/screen/backend"


@pytest.mark.parametrize("backend", ["black", "cec", "output"])
def test_the_backend_is_published_retained_on_every_connect(
    config: Config, make_agent: Callable[[Config], AgentRig], backend: str
) -> None:
    rig = make_agent(replace(config, screen=ScreenConfig(backend=backend)))
    rig.agent.start()

    for _ in range(2):
        rig.client.clear()
        rig.client.broker_accepts()
        sent = [p for p in rig.client.publishes if p.topic == SCREEN_BACKEND]
        assert [(p.payload, p.qos, p.retain) for p in sent] == [(backend, 1, True)]
        rig.client.connection_drops()


def route(rig: AgentRig, payload: str) -> None:
    rig.client.message_arrives(SCREEN_ROUTE, payload, retain=True)


def warnings(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [r.getMessage() for r in caplog.records if r.levelno >= logging.WARNING]


def test_homeassistant_with_cec_warns_once_and_says_what_to_turn_off(
    cec_rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.DEBUG, logger=AGENT_LOGGER):
        route(cec_rig, "homeassistant")
        route(cec_rig, "homeassistant")

    [message] = warnings(caplog)
    assert "screen.backend: black" in message
    assert "monitor.power: false" in message


def test_the_warning_comes_again_after_a_change_and_not_for_a_reconnect(
    cec_rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.DEBUG, logger=AGENT_LOGGER):
        route(cec_rig, "homeassistant")
        route(cec_rig, "agent")
        route(cec_rig, "homeassistant")
        assert len(warnings(caplog)) == 2

        cec_rig.client.connection_drops()
        cec_rig.client.broker_accepts()
        route(cec_rig, "homeassistant")
        assert len(warnings(caplog)) == 2


def test_an_empty_route_forgets_it_so_the_next_homeassistant_warns(
    cec_rig: AgentRig, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.DEBUG, logger=AGENT_LOGGER):
        route(cec_rig, "homeassistant")
        route(cec_rig, "")
        route(cec_rig, "homeassistant")

    assert len(warnings(caplog)) == 2


@pytest.mark.parametrize("payload", ["agent", ""])
def test_agent_or_empty_route_is_quiet(cec_rig: AgentRig, caplog: pytest.LogCaptureFixture, payload: str) -> None:
    with caplog.at_level(logging.DEBUG, logger=AGENT_LOGGER):
        route(cec_rig, payload)

    assert warnings(caplog) == []


def test_an_invalid_route_is_logged_and_ignored(cec_rig: AgentRig, caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.DEBUG, logger=AGENT_LOGGER):
        route(cec_rig, "HA")

    [message] = warnings(caplog)
    assert "pi/screen/route" in message
    assert "'HA'" in message
    assert "switches the monitor" not in message


@pytest.mark.parametrize("backend", ["black", "output"])
def test_homeassistant_with_another_backend_is_quiet(
    config: Config, make_agent: Callable[[Config], AgentRig], caplog: pytest.LogCaptureFixture, backend: str
) -> None:
    rig = make_agent(replace(config, screen=ScreenConfig(backend=backend)))
    rig.agent.start()
    rig.client.broker_accepts()

    with caplog.at_level(logging.DEBUG, logger=AGENT_LOGGER):
        route(rig, "homeassistant")

    assert warnings(caplog) == []


def test_the_route_changes_nothing_else(cec_rig: AgentRig) -> None:
    cec_rig.screen.set_calls.clear()
    cec_rig.screen.input_calls = 0

    route(cec_rig, "homeassistant")
    work(cec_rig)

    assert cec_rig.screen.set_calls == []
    assert cec_rig.screen.input_calls == 0
    assert cec_rig.client.publishes == []
