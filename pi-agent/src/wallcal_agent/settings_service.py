"""The agent's end of the settings the app can change (issue 219): it answers pi/settings/set and pi/agent/restart, and
publishes pi/settings/state. What may be set, and the messages, are in remote_settings.py; this module keeps the
overrides and their revision (saved in the state file, state.py), and asks for a restart when a change needs one.

A change that is saved restarts the agent, so that it runs with the new config from the start, exactly as it would
after a reboot: every part of the agent (the presence inputs, the camera service's settings, the light reporter, the
button's timings) is built from the config when it starts. The restart is the process's: the agent stops cleanly (it
says it is offline) and exits with `RELOAD_EXIT_CODE`, and Docker (`restart: unless-stopped`) or systemd
(`Restart=always`) starts it again, which takes a few seconds. A change that leaves the config the agent runs as it was
(say, setting a value to what the file already says) is saved and needs no restart.

`SettingsSource` is where the config comes from: the config file, read again for each request, so a change to the file
since the start is seen, with the environment's settings on top. An agent started without one (the tests, mostly) says
its settings can't be changed, and refuses every request with that reason.
"""

import logging
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any, Protocol

from .config import Config, ConfigError, config_from_data, read_config_data
from .remote_settings import (
    Problem,
    SettingsError,
    apply_overrides,
    decide,
    parse_restart,
    parse_set,
    request_id_of,
    result_payload,
    state_payload,
)
from .state import load_settings, save_settings

logger = logging.getLogger(__name__)

# The exit status that means "start me again": EX_TEMPFAIL. Docker and systemd restart the agent whatever it exits
# with; this one says in their logs that it was asked to.
RELOAD_EXIT_CODE = 75


class SettingsSource(Protocol):
    """Where the config comes from."""

    def file_data(self) -> Any:
        """The config file's data, not yet checked. Raises ConfigError if it can't be read."""
        ...

    def load(self, overrides: Mapping[str, Any]) -> Config:
        """The config with the overrides laid over the file. Raises ConfigError or SettingsError."""
        ...


class FileSettingsSource:
    """The config file at `path`, read again each time, with `environ`'s settings on top (see `load_config`)."""

    def __init__(self, path: Path | str, environ: Mapping[str, str] | None) -> None:
        self._path = path
        self._environ = environ

    def file_data(self) -> Any:
        return read_config_data(self._path, self._environ)

    def load(self, overrides: Mapping[str, Any]) -> Config:
        return config_from_data(apply_overrides(self.file_data(), overrides), self._environ)


def load_with_settings(source: SettingsSource, state_path: str) -> Config:
    """The config to start with: the file with the app's saved settings over it. Settings that no longer fit (the file
    has changed under them, an input has gone) are a warning and the file alone is used, never a failed start: the
    file is what a person can fix. Raises ConfigError only for the file's own problems."""
    overrides, _ = load_settings(state_path)
    if overrides:
        try:
            return source.load(overrides)
        except (ConfigError, SettingsError) as error:
            logger.warning(
                "The settings saved from the app (%s) don't fit the config any more (%s); using the config file's. "
                "Change them in the app again, or run `wallcal-agent settings reset`",
                ", ".join(sorted(overrides)),
                error,
            )
    return source.load({})


class SettingsService:
    """Answers the app's requests. Not thread safe: the agent calls it from the MQTT thread only."""

    def __init__(
        self,
        config: Config,
        source: SettingsSource | None,
        state_path: str,
        agent_version: str,
        publish: Callable[[str, str, bool], None],
        on_reload: Callable[[], None] | None,
    ) -> None:
        self._config = config
        self._source = source
        self._state_path = state_path
        self._version = agent_version
        # (topic name, payload, retain): the agent fills in the display's prefix.
        self._publish = publish
        self._on_reload = on_reload
        self._overrides, self._revision = load_settings(state_path)
        # True once a restart has been asked for, so that a second request in the moment before it happens is refused
        # rather than saved on top.
        self._reloading = False

    @property
    def editable(self) -> bool:
        return self._source is not None and self._on_reload is not None

    def state_text(self) -> str:
        """The pi/settings/state payload as things are."""
        file_data: Any = None
        if self._source is not None:
            try:
                file_data = self._source.file_data()
            except ConfigError as error:
                logger.debug("Could not read the config file for the settings' sources: %s", error)
        # What the agent runs with, and so what the overrides it started with mean: an override it couldn't use at the
        # start is not in force, so it isn't called remote.
        in_force = self._overrides if self._overrides_in_force() else {}
        return state_payload(self._config, file_data, in_force, self._revision, self._version, self.editable)

    def _overrides_in_force(self) -> bool:
        if not self._overrides or self._source is None:
            return bool(self._overrides)
        try:
            return self._source.load(self._overrides) == self._config
        except (ConfigError, SettingsError):
            return False

    def publish_state(self) -> None:
        self._publish("pi/settings/state", self.state_text(), True)

    def _answer(self, request_id: str | None, ok: bool, applied: str | None, problems: list[Problem]) -> None:
        self._publish("pi/settings/result", result_payload(request_id, ok, self._revision, applied, problems), False)

    def handle_set(self, payload: bytes) -> None:
        """A pi/settings/set request: refused with its problems, or saved, answered and (if it changes the config the
        agent runs) followed by a restart."""
        request_id = request_id_of(payload)
        try:
            request = parse_set(payload)
        except SettingsError as error:
            logger.warning("Refused a settings request: %s", error)
            self._answer(request_id, False, None, [Problem(error.path, str(error))])
            return
        refusal = self._refusal()
        if refusal is not None:
            self._answer(request.request_id, False, None, [Problem(None, refusal)])
            return
        assert self._source is not None
        try:
            file_data = self._source.file_data()
        except ConfigError as error:
            self._answer(request.request_id, False, None, [Problem(None, f"the config file: {error}")])
            return
        outcome = decide(request, self._revision, self._overrides, file_data, self._source.load)
        if outcome.problems:
            logger.warning("Refused a settings request: %s", "; ".join(problem.message for problem in outcome.problems))
            self._answer(request.request_id, False, None, list(outcome.problems))
            return
        assert outcome.overrides is not None and outcome.config is not None
        try:
            save_settings(self._state_path, outcome.overrides, self._revision + 1)
        except OSError as error:
            self._answer(request.request_id, False, None, [Problem(None, f"could not save the settings: {error}")])
            return
        self._overrides = outcome.overrides
        self._revision += 1
        changed = sorted({*request.changes, *request.reset})
        if outcome.config == self._config:
            logger.info("Settings from the app saved (%s); nothing the agent runs has changed", ", ".join(changed))
            self._answer(request.request_id, True, "unchanged", [])
            self.publish_state()
            return
        logger.info("Settings from the app saved (%s); restarting to use them", ", ".join(changed))
        self._answer(request.request_id, True, "reloading", [])
        self._reload()

    def handle_restart(self, payload: bytes) -> None:
        """A pi/agent/restart request."""
        try:
            request_id = parse_restart(payload)
        except SettingsError as error:
            logger.warning("Refused a restart request: %s", error)
            self._answer(request_id_of(payload), False, None, [Problem(None, str(error))])
            return
        refusal = self._refusal()
        if refusal is not None:
            self._answer(request_id, False, None, [Problem(None, refusal)])
            return
        logger.info("Restarting, as the app asked")
        self._answer(request_id, True, "reloading", [])
        self._reload()

    def _refusal(self) -> str | None:
        if self._reloading:
            return "the agent is restarting: try again in a moment"
        if not self.editable:
            return "this agent's settings can't be changed from the app (it was started without its config file)"
        return None

    def _reload(self) -> None:
        self._reloading = True
        assert self._on_reload is not None
        self._on_reload()
