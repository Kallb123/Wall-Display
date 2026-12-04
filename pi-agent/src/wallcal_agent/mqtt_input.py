"""A presence input that reads another sensor's MQTT topic: a Zigbee PIR through zigbee2mqtt, an ESPHome radar.

Pure, like fusion.py: no paho, no threads and no clock of its own. The agent owns the one broker connection, subscribes
to the topic and hands each message in.

Only a message that gives a yes or a no counts as hearing from the sensor. An empty payload (a retained topic that was
cleared) and a payload that can't be read as either are ignored, so they neither switch presence nor keep the input
from going stale: what a sensor says about itself (a battery level, a link quality) is not a sign that it still sees.
"""

import json
import logging
import math
from collections.abc import Callable, Sequence

from .fusion import Evidence

logger = logging.getLogger(__name__)

# A value an `on` or `off` list may hold, and what a payload is read as.
MqttValue = str | bool | int | float

# The largest payload that is read. It came from the network, so it isn't trusted to be short.
MAX_PAYLOAD_BYTES = 16384
# How much of a bad payload is quoted in the log, as in agent.py.
MAX_LOGGED_PAYLOAD = 32


def values_match(a: MqttValue, b: MqttValue) -> bool:
    """Whether two values are the same, minding their kind: a bool only equals a bool, a number equals a number of the
    same value (1 and 1.0, but never True and 1), and text is exact, case and all."""
    if isinstance(a, bool) or isinstance(b, bool):
        return isinstance(a, bool) and isinstance(b, bool) and a == b
    if isinstance(a, int | float) and isinstance(b, int | float):
        return a == b
    if isinstance(a, str) and isinstance(b, str):
        return a == b
    return False


def _shown(text: str) -> str:
    return text if len(text) <= MAX_LOGGED_PAYLOAD else text[:MAX_LOGGED_PAYLOAD] + "..."


def _word(value: MqttValue) -> str:
    """A value as it is written in a payload: ON, true, 1."""
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


def _words(values: Sequence[MqttValue]) -> str:
    return " or ".join(_word(value) for value in values)


def _scalar(value: object) -> MqttValue | None:
    """The value if it is text, a bool or a finite number, else None (null, a list, an object, NaN)."""
    if isinstance(value, bool | str):
        return value
    if isinstance(value, int | float) and math.isfinite(value):
        return value
    return None


def read_presence(
    payload: bytes,
    json_path: Sequence[str] | None,
    on: Sequence[MqttValue],
    off: Sequence[MqttValue],
) -> bool | str:
    """Reads a payload as someone there (True) or nobody (False). Anything else is a short text saying what is wrong,
    to go in the log: "not JSON", "no field occupancy", "expected ON or true for someone, ...".

    Without a `json_path` the payload is one value: a JSON string, bool or number is read as that (so `true` is a bool
    and `"ON"` is the text ON), and anything else, bare ON included, is its text. With one, the payload must be a JSON
    object, and the value is the field the path leads to, through nested objects.
    """
    if len(payload) > MAX_PAYLOAD_BYTES:
        return f"longer than {MAX_PAYLOAD_BYTES} bytes"
    try:
        text = payload.decode("utf-8").strip()
    except UnicodeDecodeError:
        return "not UTF-8"
    hint = ""
    value: MqttValue
    if json_path is None:
        value = text
        try:
            parsed = json.loads(text)
        except (ValueError, RecursionError):
            parsed = None
        else:
            if isinstance(parsed, dict):
                hint = " (set json_path to read one field)"
        scalar = _scalar(parsed)
        if scalar is not None:
            value = scalar
    else:
        try:
            parsed = json.loads(text)
        except (ValueError, RecursionError):
            return "not JSON"
        for step, key in enumerate(json_path):
            if not isinstance(parsed, dict):
                return "not a JSON object" if step == 0 else f"{'.'.join(json_path[:step])} is not an object"
            if key not in parsed:
                return f"no field {'.'.join(json_path[: step + 1])}"
            parsed = parsed[key]
        scalar = _scalar(parsed)
        if scalar is None:
            return f"field {'.'.join(json_path)} is not a single value"
        value = scalar
    if any(values_match(value, wanted) for wanted in on):
        return True
    if any(values_match(value, wanted) for wanted in off):
        return False
    shown = _shown(value) if isinstance(value, str) else _word(value)
    quoted = repr(shown) if isinstance(value, str) else shown
    return f"expected {_words(on)} for someone, {_words(off)} for nobody, got {quoted}{hint}"


class MqttPresenceInput:
    """Another sensor's MQTT topic as a fusion input. It implements `fusion.EvidenceInput`.

    The agent subscribes to `topic` and calls `handle` for each message, from paho's thread. Evidence goes out only for
    a message that gives a yes or a no, and the staleness of a sensor that goes quiet is the fusion's business.
    """

    def __init__(
        self,
        input_id: str,
        topic: str,
        json_path: Sequence[str] | None,
        on: Sequence[MqttValue],
        off: Sequence[MqttValue],
        clock: Callable[[], float],
    ) -> None:
        self._id = input_id
        self._topic = topic
        self._json_path = None if json_path is None else tuple(json_path)
        self._on = tuple(on)
        self._off = tuple(off)
        self._clock = clock
        self._on_evidence: Callable[[Evidence], None] | None = None
        # Whether the last message was a problem, so a sensor that keeps sending one is warned about once.
        self._complained = False

    @property
    def topic(self) -> str:
        return self._topic

    def start(self, on_evidence: Callable[[Evidence], None]) -> None:
        # Nothing to open: the agent's connection does the listening.
        self._on_evidence = on_evidence

    def stop(self) -> None:
        self._on_evidence = None

    def handle(self, payload: bytes) -> None:
        """Takes one message. Runs on paho's thread, so it only reads the payload and passes the evidence on."""
        on_evidence = self._on_evidence
        if on_evidence is None:
            return
        if payload.strip() == b"":
            logger.debug("Presence input %s: empty message on %s, ignoring it", self._id, self._topic)
            return
        result = read_presence(payload, self._json_path, self._on, self._off)
        if isinstance(result, str):
            # Warn the first time, then only at debug until a good message arrives, so a chatty sensor can't flood the
            # log.
            log = logger.debug if self._complained else logger.warning
            self._complained = True
            log("Presence input %s: ignoring a message on %s: %s", self._id, self._topic, result)
            return
        self._complained = False
        on_evidence(Evidence(present=result, confidence=1.0, healthy=True, at=self._clock()))
