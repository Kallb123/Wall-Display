"""What Home Assistant needs to show the Pi as a device (MQTT discovery, architecture section 7.4).

One config message per entity, mirroring calendar-app/server/mqtt/discovery.ts: keys are written out in full,
the messages are retained so Home Assistant has them even if it starts after the Pi, and every entity goes
unavailable with the agent (availability topic plus last will). The sensors also expire if the agent stops
reporting; the panel power does not, because its state is retained and can stay the same for days. The button is
an `event` entity, which is not a reading at all, so it neither expires nor counts as diagnostic: it is the one
entity here a person would put on a dashboard. Presence is a `binary_sensor` that is not diagnostic either, and does
not expire, because it is retained and can stay the same for days in an empty room. The illuminance sensor is not
diagnostic and is not retained, so it expires like the diagnostics, but counted in the light sensor's own reporting
interval, which is much shorter. Three more entities say more about presence, after the illuminance. "Presence detail"
is a diagnostic sensor whose state is the fused answer's reason and whose attributes are the whole JSON (the states and
health of every input), expiring after three of the detail's 30 s keep-alives. "Presence distance" is the metres to the
nearest person an LD2420 sees, and goes unknown (not 0) when nobody is in a zone. "Presence <id>" is a diagnostic
binary sensor for each input, only when there are several, with unknown for an input that has no reading, has failed
or is blind. A "Camera" switch comes after "Presence distance", when there is a camera input: Home Assistant's way to
turn the camera off (and back on), with the agent's own retained state, so it neither expires nor is diagnostic. After
the switch comes "People in view", a measurement sensor with how many people the camera counts, only when the camera
input has person detection on (`people`): it has no unit, is not diagnostic, and neither expires (the count is
published when it changes, and can stay put while someone sits still) nor goes unknown, because the agent never
publishes an empty count. An
input removed from the config leaves its entity behind in Home Assistant until someone deletes it there, because the
agent no longer knows its id to clear it. Pure: no I/O. agent.py publishes these on every connect, and again when Home
Assistant says it has restarted.
"""

import json
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from . import topics
from .camera_light import SCALE_RANGE
from .presence_report import DETAIL_KEEPALIVE

DEVICE_NAME = "Wall Calendar Pi"
ORIGIN_NAME = "Wall Calendar Pi agent"
ORIGIN_URL = "https://github.com/kallb123/wall-display"

# What Home Assistant publishes on the birth topic when it is up and wants the configs again.
BIRTH_ONLINE = "online"

# How many reporting intervals (the diagnostics', or the light sensor's) may pass with nothing published before Home
# Assistant calls the value unavailable. Three tolerates a missed publish or two but still catches an agent that is
# stuck while its connection stays up.
EXPIRY_INTERVALS = 3

# Home Assistant takes the text "None" from a template as "unknown", which is what an empty payload means for the
# distance and for an input's state.
EMPTY_IS_UNKNOWN = "{{ value if value else 'None' }}"


# The settings entities (settings_entities.py): the paths they change, the number's step (a scale is tuned against a
# lux meter, so two places is plenty), and the templates that read their state from pi/settings/state.
FALLBACK_PATH = "fallback.enabled"
SCALE_STEP = 0.01


def light_path(camera_id: str) -> str:
    return f"presence.inputs.{camera_id}.light"


def light_state_template(camera_id: str) -> str:
    """The camera light switch's state, from pi/settings/state: on when the light is an object."""
    return f"{{{{ 'ON' if value_json['values']['{light_path(camera_id)}'] is mapping else 'OFF' }}}}"


def scale_state_template(camera_id: str) -> str:
    """The scale number's state, from pi/settings/state: the scale, or None (unknown) while the light is off."""
    return (
        f"{{% set light = value_json['values']['{light_path(camera_id)}'] %}}"
        "{{ light['scale'] if light is mapping else 'None' }}"
    )


def fallback_state_template() -> str:
    """The fallback switch's state, from pi/settings/state."""
    return f"{{{{ 'ON' if value_json['values']['{FALLBACK_PATH}'] else 'OFF' }}}}"


@dataclass(frozen=True)
class DiscoveryMessage:
    """One message to publish: the topic and the JSON of a config."""

    topic: str
    payload: str


def birth_topic(prefix: str) -> str:
    """`homeassistant/status`, where Home Assistant says it has started."""
    return f"{prefix}/status"


def discovery_messages(
    prefix: str,
    display_id: str,
    version: str,
    diagnostics_interval: int,
    button: bool,
    presence: bool,
    light: bool,
    light_report_seconds: int,
    presence_inputs: Sequence[str] = (),
    presence_distance: bool = False,
    camera: bool = False,
    people: bool = False,
    settings_editable: bool = False,
    settings_camera: str | None = None,
) -> list[DiscoveryMessage]:
    """Every discovery message for one Pi, in a fixed order, at `<prefix>/<kind>/wallcal_pi_<id>/<object>/config`.

    The button, presence and then the light sensor come last. With any of them false its message is empty: Home
    Assistant takes an empty retained config to mean "remove this entity", which cleans up after a sensor that has
    since been switched off in the agent's config. `light_report_seconds` is how often the light sensor publishes at
    the least, which is what its entity's expiry is counted in.

    After the illuminance come "Presence detail" (present whenever `presence` is), "Presence distance" (when
    `presence` and `presence_distance` are), "Camera" (a switch, when `presence` and `camera` are), "People in view" (a
    sensor, when `presence` and `people` are: the camera input has person detection on) and one "Presence <id>" for
    each id in `presence_inputs` (the ids of the inputs, given only when there is more than one; ignored without
    `presence`). With `presence` false the first two, the switch and "People in view" are empty messages as above, and
    so are the switch without a camera input and "People in view" without one that has person detection on. The
    per-input ones are only emitted for the ids given: nothing names the ones that have gone from the config.

    Last come the settings entities (settings_entities.py), configuration controls whose state is read from the
    retained pi/settings/state: "Camera light" (a switch) and "Camera light scale" (a number) when `settings_editable`
    and `settings_camera` (the camera input's id) are given, and "Offline fallback" (a switch) when
    `settings_editable` is. Otherwise each is an empty message.
    """
    node = f"wallcal_pi_{display_id}"
    device = {
        "identifiers": [node],
        "name": DEVICE_NAME,
        "manufacturer": "Wall Display",
        "model": "Pi agent",
        "sw_version": version,
    }
    origin = {"name": ORIGIN_NAME, "sw_version": version, "url": ORIGIN_URL}

    diagnostics_expiry = EXPIRY_INTERVALS * diagnostics_interval

    # (component, object id, name, seconds before it expires or None if it doesn't, whether it is diagnostic, what is
    # particular to the entity, or None for an entity that is switched off, which gets an empty message where its
    # config would be)
    entities: list[tuple[str, str, str, int | None, bool, dict[str, Any] | None]] = [
        (
            "sensor",
            "cpu_temperature",
            "CPU temperature",
            diagnostics_expiry,
            True,
            {
                "state_topic": topics.topic_for(display_id, topics.CPU_TEMPERATURE),
                "device_class": "temperature",
                "unit_of_measurement": "°C",
                "state_class": "measurement",
                "suggested_display_precision": 1,
            },
        ),
        (
            "sensor",
            "uptime",
            "Uptime",
            diagnostics_expiry,
            True,
            {
                "state_topic": topics.topic_for(display_id, topics.UPTIME),
                "device_class": "duration",
                "unit_of_measurement": "s",
                "icon": "mdi:timer-outline",
            },
        ),
        (
            "sensor",
            "cpu_usage",
            "CPU usage",
            diagnostics_expiry,
            True,
            {
                "state_topic": topics.topic_for(display_id, topics.CPU_USAGE),
                "unit_of_measurement": "%",
                "state_class": "measurement",
                "icon": "mdi:chip",
            },
        ),
        (
            "sensor",
            "memory_usage",
            "Memory usage",
            diagnostics_expiry,
            True,
            {
                "state_topic": topics.topic_for(display_id, topics.MEMORY_USAGE),
                "unit_of_measurement": "%",
                "state_class": "measurement",
                "icon": "mdi:memory",
            },
        ),
        (
            "sensor",
            "disk_usage",
            "Disk usage",
            diagnostics_expiry,
            True,
            {
                "state_topic": topics.topic_for(display_id, topics.DISK_USAGE),
                "unit_of_measurement": "%",
                "state_class": "measurement",
                "icon": "mdi:harddisk",
            },
        ),
        (
            "sensor",
            "disk_read",
            "Disk read speed",
            diagnostics_expiry,
            True,
            {
                "state_topic": topics.topic_for(display_id, topics.DISK_READ),
                "device_class": "data_rate",
                "unit_of_measurement": "kB/s",
                "state_class": "measurement",
                "icon": "mdi:database-arrow-up",
            },
        ),
        (
            "sensor",
            "disk_write",
            "Disk write speed",
            diagnostics_expiry,
            True,
            {
                "state_topic": topics.topic_for(display_id, topics.DISK_WRITE),
                "device_class": "data_rate",
                "unit_of_measurement": "kB/s",
                "state_class": "measurement",
                "icon": "mdi:database-arrow-down",
            },
        ),
        (
            "sensor",
            "power_estimate",
            "Estimated power",
            diagnostics_expiry,
            True,
            {
                "state_topic": topics.topic_for(display_id, topics.POWER_ESTIMATE),
                "device_class": "power",
                "unit_of_measurement": "W",
                "state_class": "measurement",
                "suggested_display_precision": 1,
            },
        ),
        (
            "sensor",
            "wifi_signal",
            "Wi-Fi signal",
            diagnostics_expiry,
            True,
            {
                "state_topic": topics.topic_for(display_id, topics.WIFI_SIGNAL),
                "device_class": "signal_strength",
                "unit_of_measurement": "dBm",
                "state_class": "measurement",
            },
        ),
        (
            "sensor",
            "connected_at",
            "Last connected",
            None,
            True,
            {
                "state_topic": topics.topic_for(display_id, topics.CONNECTED_AT),
                "device_class": "timestamp",
                "icon": "mdi:lan-connect",
            },
        ),
        (
            "sensor",
            "reconnects",
            "Reconnects",
            None,
            True,
            {
                "state_topic": topics.topic_for(display_id, topics.RECONNECTS),
                "state_class": "total_increasing",
                "icon": "mdi:lan-pending",
            },
        ),
        (
            "sensor",
            "wifi_ssid",
            "Wi-Fi network",
            diagnostics_expiry,
            True,
            {
                "state_topic": topics.topic_for(display_id, topics.WIFI_SSID),
                "icon": "mdi:wifi",
            },
        ),
        (
            "sensor",
            "wifi_watchdog_actions",
            "Wi-Fi watchdog actions",
            diagnostics_expiry,
            True,
            {
                "state_topic": topics.topic_for(display_id, topics.WIFI_WATCHDOG_ACTIONS),
                "state_class": "total_increasing",
                "icon": "mdi:wifi-refresh",
            },
        ),
        (
            "sensor",
            "wifi_watchdog_last_action",
            "Wi-Fi watchdog last action",
            diagnostics_expiry,
            True,
            {
                "state_topic": topics.topic_for(display_id, topics.WIFI_WATCHDOG_LAST_ACTION),
                "device_class": "enum",
                "options": list(topics.WIFI_WATCHDOG_STEPS),
                "icon": "mdi:wifi-cog",
            },
        ),
        (
            "binary_sensor",
            "panel_power",
            "Panel power",
            None,
            True,
            {
                "state_topic": topics.topic_for(display_id, topics.SCREEN_STATE),
                "device_class": "power",
                "payload_on": topics.screen_payload(True),
                "payload_off": topics.screen_payload(False),
            },
        ),
    ]

    def config_topic(component: str, object_id: str) -> str:
        return f"{prefix}/{component}/{node}/{object_id}/config"

    entities.append(
        (
            "event",
            "button",
            "Button",
            None,
            False,
            {
                "state_topic": topics.topic_for(display_id, topics.BUTTON),
                "event_types": list(topics.BUTTON_GESTURES),
                # Home Assistant's MQTT event wants JSON with an `event_type`, and the contract's payload is
                # the bare word, so the template wraps it.
                "value_template": "{{ {'event_type': value} | tojson }}",
                "device_class": "button",
                "icon": "mdi:gesture-tap-button",
            }
            if button
            else None,
        )
    )
    entities.append(
        (
            "binary_sensor",
            "presence",
            "Presence",
            None,
            False,
            {
                "state_topic": topics.topic_for(display_id, topics.PRESENCE),
                "device_class": "occupancy",
                "payload_on": topics.presence_payload(True),
                "payload_off": topics.presence_payload(False),
            }
            if presence
            else None,
        )
    )
    entities.append(
        (
            "sensor",
            "illuminance",
            "Illuminance",
            EXPIRY_INTERVALS * light_report_seconds,
            False,
            {
                "state_topic": topics.topic_for(display_id, topics.ILLUMINANCE),
                "device_class": "illuminance",
                "unit_of_measurement": "lx",
                "state_class": "measurement",
            }
            if light
            else None,
        )
    )
    # JSON with the reason in it, and the rest as attributes. HA's state is at most 255 characters, and the reason (up
    # to 500 by the contract) is cut to fit. Empty config when presence is off.
    entities.append(
        (
            "sensor",
            "presence_detail",
            "Presence detail",
            int(EXPIRY_INTERVALS * DETAIL_KEEPALIVE),
            True,
            {
                "state_topic": topics.topic_for(display_id, topics.PRESENCE_DETAIL),
                "value_template": "{{ value_json.reason[:255] }}",
                "json_attributes_topic": topics.topic_for(display_id, topics.PRESENCE_DETAIL),
                "icon": "mdi:account-search",
            }
            if presence
            else None,
        )
    )
    # Empty payload (nobody in a zone) is "None", which is Home Assistant's own word for unknown, so the sensor is not
    # a number that is stuck at its last value. Not retained and no expiry: it is published when it moves, and can
    # stay put while someone sits still.
    entities.append(
        (
            "sensor",
            "presence_distance",
            "Presence distance",
            None,
            False,
            {
                "state_topic": topics.topic_for(display_id, topics.PRESENCE_DISTANCE),
                "device_class": "distance",
                "unit_of_measurement": "m",
                "state_class": "measurement",
                "suggested_display_precision": 2,
                "value_template": EMPTY_IS_UNKNOWN,
            }
            if presence and presence_distance
            else None,
        )
    )
    # The switch for the camera: a command topic and its own retained state, so Home Assistant shows what the agent
    # says and not what it last sent. No expiry (the state is retained and can stay put for months), and not
    # diagnostic: it is the one control a person would put on a dashboard. Empty config without a camera input.
    entities.append(
        (
            "switch",
            "camera",
            "Camera",
            None,
            False,
            {
                "command_topic": topics.topic_for(display_id, topics.CAMERA_SET),
                "state_topic": topics.topic_for(display_id, topics.CAMERA_STATE),
                "payload_on": topics.camera_payload(True),
                "payload_off": topics.camera_payload(False),
                "icon": "mdi:cctv",
            }
            if presence and camera
            else None,
        )
    )
    # How many people the camera counts. A plain measurement: `pi/presence/people` is a whole number, never empty, and
    # not retained, so there is no expiry (it is published on a change and can stay put while someone sits still).
    # Empty config without a camera input that has person detection on.
    entities.append(
        (
            "sensor",
            "presence_people",
            "People in view",
            None,
            False,
            {
                "state_topic": topics.topic_for(display_id, topics.PRESENCE_PEOPLE),
                "state_class": "measurement",
                "icon": "mdi:account-group",
            }
            if presence and people
            else None,
        )
    )
    # The settings entities: controls, so `config` and never expiring (their state is retained and only changes when
    # someone changes it). Each command is handled like a change from the app's settings page, which restarts the agent
    # for a few seconds, so the number is a box and not a slider, which would send a change at every step.
    settings_state = topics.topic_for(display_id, topics.SETTINGS_STATE)
    camera_settings = settings_editable and settings_camera is not None
    entities.append(
        (
            "switch",
            "camera_light",
            "Camera light",
            None,
            False,
            {
                "command_topic": topics.topic_for(display_id, topics.SETTINGS_CAMERA_LIGHT_SET),
                "state_topic": settings_state,
                "value_template": light_state_template(settings_camera or ""),
                "entity_category": "config",
                "icon": "mdi:brightness-auto",
            }
            if camera_settings
            else None,
        )
    )
    entities.append(
        (
            "number",
            "camera_light_scale",
            "Camera light scale",
            None,
            False,
            {
                "command_topic": topics.topic_for(display_id, topics.SETTINGS_CAMERA_LIGHT_SCALE_SET),
                "state_topic": settings_state,
                "value_template": scale_state_template(settings_camera or ""),
                "min": SCALE_RANGE[0],
                "max": SCALE_RANGE[1],
                "step": SCALE_STEP,
                "mode": "box",
                "entity_category": "config",
                "icon": "mdi:tune-variant",
            }
            if camera_settings
            else None,
        )
    )
    entities.append(
        (
            "switch",
            "fallback",
            "Offline fallback",
            None,
            False,
            {
                "command_topic": topics.topic_for(display_id, topics.SETTINGS_FALLBACK_SET),
                "state_topic": settings_state,
                "value_template": fallback_state_template(),
                "entity_category": "config",
                "icon": "mdi:monitor-shimmer",
            }
            if settings_editable
            else None,
        )
    )
    for input_id in presence_inputs if presence else ():
        entities.append(
            (
                "binary_sensor",
                f"presence_input_{input_id}",
                f"Presence {input_id}",
                None,
                True,
                {
                    "state_topic": topics.topic_for(display_id, topics.presence_input_topic(input_id)),
                    "device_class": "occupancy",
                    "payload_on": topics.presence_payload(True),
                    "payload_off": topics.presence_payload(False),
                    "value_template": EMPTY_IS_UNKNOWN,
                },
            )
        )

    messages: list[DiscoveryMessage] = []
    for component, object_id, name, expiry, diagnostic, particular in entities:
        if particular is None:
            messages.append(DiscoveryMessage(topic=config_topic(component, object_id), payload=""))
            continue
        config: dict[str, Any] = {
            "name": name,
            "unique_id": f"{node}_{object_id}",
            **particular,
            "availability_topic": topics.topic_for(display_id, topics.AVAILABILITY),
            "payload_available": topics.ONLINE,
            "payload_not_available": topics.OFFLINE,
            **({"entity_category": "diagnostic"} if diagnostic else {}),
            **({"expire_after": expiry} if expiry is not None else {}),
            "device": device,
            "origin": origin,
            "qos": 1,
        }
        messages.append(
            DiscoveryMessage(topic=config_topic(component, object_id), payload=json.dumps(config, ensure_ascii=False))
        )
    return messages
