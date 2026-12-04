"""A presence input that reads another sensor's MQTT topic: a Zigbee PIR through zigbee2mqtt, an ESPHome radar.

Pure, like fusion.py: no paho, no threads and no clock of its own. The agent owns the one broker connection, subscribes
to the topic and hands each message in.
"""

# A value an `on` or `off` list may hold, and what a payload is read as.
MqttValue = str | bool | int | float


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
