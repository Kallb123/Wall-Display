import json
from datetime import UTC, datetime, timedelta, timezone

import pytest

from wallcal_agent import topics
from wallcal_agent.fusion import Evidence, FusionInput, FusionSettings, PresenceFusion


def test_topic_for_puts_the_display_under_the_base() -> None:
    assert topics.topic_for("hallway", topics.UPTIME) == "wallcal/hallway/pi/uptime"
    assert topics.topic_for("living-room", topics.AVAILABILITY) == "wallcal/living-room/pi/availability"


def test_online_and_offline() -> None:
    assert (topics.ONLINE, topics.OFFLINE) == ("online", "offline")


def test_published_retains_the_states_and_the_connection_only() -> None:
    assert topics.PUBLISHED == {
        "pi/availability": True,
        "pi/cpu_temperature": False,
        "pi/uptime": False,
        "pi/cpu_usage": False,
        "pi/memory_usage": False,
        "pi/disk_usage": False,
        "pi/disk_read": False,
        "pi/disk_write": False,
        "pi/power_estimate": False,
        "pi/wifi_signal": False,
        "pi/connected_at": True,
        "pi/reconnects": True,
        "pi/wifi_watchdog_actions": False,
        "pi/wifi_watchdog_last_action": False,
        "pi/wifi_ssid": False,
        "pi/screen/state": True,
        "pi/screen/backend": True,
        "pi/camera/state": True,
        "pi/camera/snapshot": False,
        "pi/button": False,
        "pi/presence": True,
        "pi/illuminance": False,
        "pi/presence/detail": False,
        "pi/presence/distance": False,
        "pi/presence/people": False,
        "pi/presence/{input_id}": True,
        "pi/settings/state": True,
        "pi/settings/result": False,
    }
    assert topics.PRESENCE_PEOPLE == "pi/presence/people"


def test_the_apps_availability_is_watched_and_is_not_the_pis_own() -> None:
    assert topics.APP_AVAILABILITY == "availability"
    assert topics.WATCHED == ("availability",)
    assert topics.APP_AVAILABILITY != topics.AVAILABILITY
    assert topics.SUBSCRIBED == (
        "pi/screen/set",
        "pi/screen/route",
        "pi/camera/set",
        "pi/camera/ignored",
        "pi/camera/snapshot/get",
        "pi/kiosk/set",
        "pi/screen/schedule",
        "pi/settings/set",
        "pi/agent/restart",
        "pi/settings/camera_light/set",
        "pi/settings/camera_light_scale/set",
        "pi/settings/fallback/set",
    )


def test_the_app_availability_topic_is_not_under_pi() -> None:
    assert topics.topic_for("hallway", topics.APP_AVAILABILITY) == "wallcal/hallway/availability"


def test_online_and_offline_are_read_as_the_app_being_up_or_down() -> None:
    assert topics.parse_availability_payload("online") is True
    assert topics.parse_availability_payload("offline") is False


@pytest.mark.parametrize("text", ["", " ", "Online", "OFFLINE", "ON", "online ", " offline", "on", "true", "1"])
def test_anything_else_is_not_an_availability(text: str) -> None:
    assert topics.parse_availability_payload(text) is None


def test_the_button_topic() -> None:
    assert topics.BUTTON == "pi/button"
    assert topics.topic_for("hallway", topics.BUTTON) == "wallcal/hallway/pi/button"


@pytest.mark.parametrize("gesture", ["single", "double", "long"])
def test_button_payloads_are_the_bare_gesture(gesture: str) -> None:
    assert topics.button_payload(gesture) == gesture


@pytest.mark.parametrize("gesture", ["", "Single", "triple", "press", "long ", "SINGLE"])
def test_anything_else_is_not_a_button_gesture(gesture: str) -> None:
    with pytest.raises(ValueError, match="not a button gesture"):
        topics.button_payload(gesture)


def test_the_presence_topic() -> None:
    assert topics.PRESENCE == "pi/presence"
    assert topics.topic_for("hallway", topics.PRESENCE) == "wallcal/hallway/pi/presence"


def test_presence_payloads_are_on_and_off_in_capitals() -> None:
    assert topics.presence_payload(True) == "ON"
    assert topics.presence_payload(False) == "OFF"
    assert (topics.PRESENCE_ON, topics.PRESENCE_OFF) == ("ON", "OFF")


def test_the_illuminance_topic() -> None:
    assert topics.ILLUMINANCE == "pi/illuminance"
    assert topics.topic_for("hallway", topics.ILLUMINANCE) == "wallcal/hallway/pi/illuminance"
    # A reading is a measurement: a stale one replayed to a late subscriber is worse than none.
    assert topics.PUBLISHED[topics.ILLUMINANCE] is False


def test_the_agent_listens_for_screen_requests() -> None:
    assert topics.SUBSCRIBED == (
        "pi/screen/set",
        "pi/screen/route",
        "pi/camera/set",
        "pi/camera/ignored",
        "pi/camera/snapshot/get",
        "pi/kiosk/set",
        "pi/screen/schedule",
        "pi/settings/set",
        "pi/agent/restart",
        "pi/settings/camera_light/set",
        "pi/settings/camera_light_scale/set",
        "pi/settings/fallback/set",
    )
    assert topics.topic_for("hallway", topics.SCREEN_SET) == "wallcal/hallway/pi/screen/set"
    assert topics.topic_for("hallway", topics.SCREEN_STATE) == "wallcal/hallway/pi/screen/state"


@pytest.mark.parametrize(("text", "expected"), [("on", True), ("off", False)])
def test_screen_payloads_round_trip(text: str, expected: bool) -> None:
    assert topics.parse_screen_payload(text) is expected
    assert topics.screen_payload(expected) == text


@pytest.mark.parametrize("text", ["", "ON", "Off", " on", "on\n", "true", "1", "toggle", "onn", "WALL", "wall"])
def test_anything_else_is_not_a_screen_payload(text: str) -> None:
    assert topics.parse_screen_payload(text) is None


def test_wall_is_exactly_upper_case_and_is_not_an_on_or_off() -> None:
    assert topics.SCREEN_WALL == "WALL"
    assert topics.is_screen_wall_payload("WALL") is True
    for text in ("", "wall", "Wall", " WALL", "WALL\n", "on", "off", "WALLS"):
        assert topics.is_screen_wall_payload(text) is False, text


@pytest.mark.parametrize(
    ("celsius", "expected"),
    [
        (48.3, "48.3"),
        (48.25, "48.3"),
        (48.35, "48.4"),
        (48.0, "48.0"),
        (0, "0.0"),
        (0.04, "0.0"),
        (-0.04, "0.0"),
        (-0.0, "0.0"),
        (-0.05, "-0.1"),
        (-5.5, "-5.5"),
        (-20.04, "-20.0"),
        (99.99, "100.0"),
        (105, "105.0"),
    ],
)
def test_cpu_temperature_has_one_decimal_and_never_minus_zero(celsius: float, expected: str) -> None:
    assert topics.cpu_temperature_payload(celsius) == expected


@pytest.mark.parametrize("bad", [float("nan"), float("inf"), float("-inf")])
def test_cpu_temperature_refuses_a_value_that_is_not_a_number(bad: float) -> None:
    with pytest.raises(ValueError, match="cannot format"):
        topics.cpu_temperature_payload(bad)


@pytest.mark.parametrize(
    ("seconds", "expected"),
    [(0, "0"), (0.9, "0"), (59.99, "59"), (60, "60"), (86400.5, "86400"), (10**9, "1000000000"), (-3.2, "0")],
)
def test_uptime_is_whole_seconds_and_never_negative(seconds: float, expected: str) -> None:
    assert topics.uptime_payload(seconds) == expected


@pytest.mark.parametrize(("dbm", "expected"), [(-56.0, "-56"), (-56.4, "-56"), (-71.5, "-72"), (-0.2, "0"), (3, "0")])
def test_the_wifi_signal_is_whole_dbm_and_never_above_zero(dbm: float, expected: str) -> None:
    assert topics.wifi_signal_payload(dbm) == expected


@pytest.mark.parametrize(
    ("percent", "expected"),
    [(0, "0"), (0.4, "0"), (12.5, "13"), (99.6, "100"), (100.0, "100"), (-0.3, "0"), (101, "100")],
)
def test_a_percentage_is_whole_and_from_0_to_100(percent: float, expected: str) -> None:
    assert topics.percentage_payload(percent) == expected


def test_a_percentage_that_is_not_a_number_is_refused() -> None:
    with pytest.raises(ValueError, match="cannot format"):
        topics.percentage_payload(float("nan"))


@pytest.mark.parametrize(
    ("rate", "expected"), [(0, "0"), (499, "0"), (500, "1"), (1_250_000, "1250"), (2e9, "2000000")]
)
def test_a_speed_is_whole_kilobytes_a_second(rate: float, expected: str) -> None:
    assert topics.data_rate_payload(rate) == expected


@pytest.mark.parametrize(("watts", "expected"), [(0.5879, "0.6"), (4.25, "4.3"), (5, "5.0"), (12.94, "12.9")])
def test_power_is_watts_to_one_decimal_place(watts: float, expected: str) -> None:
    assert topics.power_payload(watts) == expected


@pytest.mark.parametrize("bad", [-1, float("nan"), float("inf")])
def test_a_power_below_zero_or_not_a_number_is_refused(bad: float) -> None:
    with pytest.raises(ValueError, match="cannot format"):
        topics.power_payload(bad)


@pytest.mark.parametrize("bad", [-1, float("nan"), float("inf")])
def test_a_speed_below_zero_or_not_a_number_is_refused(bad: float) -> None:
    with pytest.raises(ValueError, match="cannot format"):
        topics.data_rate_payload(bad)


def test_a_signal_that_is_not_a_number_is_refused() -> None:
    with pytest.raises(ValueError, match="cannot format"):
        topics.wifi_signal_payload(float("nan"))


def test_connected_at_is_utc_to_the_second() -> None:
    when = datetime(2026, 12, 12, 20, 40, 5, 999999, tzinfo=timezone(timedelta(hours=1)))
    assert topics.connected_at_payload(when) == "2026-12-12T19:40:05+00:00"


def test_connected_at_refuses_a_time_with_no_zone() -> None:
    with pytest.raises(ValueError, match="zone"):
        topics.connected_at_payload(datetime(2026, 12, 12, 19, 40, 5))


def test_reconnects_are_a_whole_number() -> None:
    assert topics.reconnects_payload(0) == "0"
    assert topics.reconnects_payload(12) == "12"
    with pytest.raises(ValueError):
        topics.reconnects_payload(-1)


def test_wifi_watchdog_actions_are_a_whole_number() -> None:
    assert topics.wifi_watchdog_actions_payload(0) == "0"
    assert topics.wifi_watchdog_actions_payload(3) == "3"
    with pytest.raises(ValueError):
        topics.wifi_watchdog_actions_payload(-1)


@pytest.mark.parametrize("action", ["none", "reconnect", "restart_networkmanager", "reload_driver", "reboot"])
def test_wifi_watchdog_last_action_is_one_of_the_steps(action: str) -> None:
    assert topics.wifi_watchdog_last_action_payload(action) == action


@pytest.mark.parametrize("ssid", ["Home", " spaced ", "x" * 32, "Café"])
def test_a_wifi_ssid_is_published_as_it_is(ssid: str) -> None:
    assert topics.wifi_ssid_payload(ssid) == ssid


@pytest.mark.parametrize("ssid", ["", "x" * 33])
def test_an_empty_or_too_long_ssid_is_refused(ssid: str) -> None:
    with pytest.raises(ValueError):
        topics.wifi_ssid_payload(ssid)


def test_an_unknown_wifi_watchdog_action_is_refused() -> None:
    with pytest.raises(ValueError, match="unknown"):
        topics.wifi_watchdog_last_action_payload("restart")


@pytest.mark.parametrize(
    ("lux", "expected"),
    [
        (0, "0"),
        (0.0, "0"),
        (-0.0, "0"),
        (0.004, "0"),
        (0.005, "0.01"),
        (0.01, "0.01"),
        (0.25, "0.25"),
        (0.255, "0.26"),
        (0.1, "0.1"),
        (0.1 + 0.2, "0.3"),
        (1, "1"),
        (12.5, "12.5"),
        (12.50, "12.5"),
        (12.504, "12.5"),
        (12.505, "12.51"),
        (99.999, "100"),
        (100, "100"),
        (100.0, "100"),
        (430, "430"),
        (430.004, "430"),
        (1000, "1000"),
        (1200.5, "1200.5"),
        (120000, "120000"),
        (65535.5, "65535.5"),
        (1e15, "1000000000000000"),
        (1e-9, "0"),
    ],
)
def test_illuminance_has_at_most_two_decimals_no_trailing_zeros_and_never_minus_zero_or_an_exponent(
    lux: float, expected: str
) -> None:
    assert topics.illuminance_payload(lux) == expected


@pytest.mark.parametrize("bad", [float("nan"), float("inf"), float("-inf"), -0.01, -1, -1e-9, -430.5])
def test_illuminance_refuses_a_reading_that_is_negative_or_not_a_number(bad: float) -> None:
    with pytest.raises(ValueError, match="cannot format an illuminance"):
        topics.illuminance_payload(bad)


def test_the_presence_topics() -> None:
    assert topics.PRESENCE_DETAIL == "pi/presence/detail"
    assert topics.PRESENCE_DISTANCE == "pi/presence/distance"
    assert topics.PRESENCE_INPUT == "pi/presence/{input_id}"
    assert topics.presence_input_topic("radar") == "pi/presence/radar"
    assert topics.topic_for("hallway", topics.presence_input_topic("pin-2")) == "wallcal/hallway/pi/presence/pin-2"
    assert topics.PUBLISHED[topics.PRESENCE_DETAIL] is False
    assert topics.PUBLISHED[topics.PRESENCE_DISTANCE] is False
    assert topics.PUBLISHED[topics.PRESENCE_INPUT] is True


@pytest.mark.parametrize(("state", "expected"), [(True, "ON"), (False, "OFF"), (None, "")])
def test_an_inputs_payload_is_on_off_or_empty_for_unknown(state: bool | None, expected: str) -> None:
    assert topics.presence_input_payload(state) == expected


@pytest.mark.parametrize(
    ("metres", "expected"),
    [
        (None, ""),
        (0, "0.00"),
        (0.0, "0.00"),
        (0.004, "0.00"),
        (0.005, "0.01"),
        (0.35, "0.35"),
        (1.005, "1.01"),
        (2.1, "2.10"),
        (2.104, "2.10"),
        (2.105, "2.11"),
        (11.2, "11.20"),
        (100, "100.00"),
        (1e-9, "0.00"),
    ],
)
def test_distance_has_exactly_two_decimals_and_is_empty_for_nobody(metres: float | None, expected: str) -> None:
    assert topics.presence_distance_payload(metres) == expected


@pytest.mark.parametrize("bad", [float("nan"), float("inf"), float("-inf"), -0.01, -1, -1e-9])
def test_distance_refuses_a_value_that_is_negative_or_not_a_number(bad: float) -> None:
    with pytest.raises(ValueError, match="cannot format a distance"):
        topics.presence_distance_payload(bad)


@pytest.mark.parametrize(("people", "text"), [(0, "0"), (1, "1"), (2, "2"), (10, "10"), (100, "100")])
def test_people_is_a_whole_number(people: int, text: str) -> None:
    assert topics.presence_people_payload(people) == text


@pytest.mark.parametrize("bad", [-1, 1.5, 2.0, True, None, "2"])
def test_people_refuses_what_is_not_a_count(bad: object) -> None:
    with pytest.raises(ValueError, match="cannot format a people count"):
        topics.presence_people_payload(bad)  # type: ignore[arg-type]


def test_people_is_a_topic_of_its_own_and_is_not_retained() -> None:
    assert topics.topic_for("hall", topics.PRESENCE_PEOPLE) == "wallcal/hall/pi/presence/people"
    assert topics.PUBLISHED[topics.PRESENCE_PEOPLE] is False


def _ev(present: bool | None, at: float, **more: object) -> Evidence:
    return Evidence(present=present, confidence=1.0, healthy=more.pop("healthy", True), at=at, **more)  # type: ignore[arg-type]


def test_a_detail_with_no_answer_yet_says_so_and_never_has_an_empty_reason() -> None:
    detail = json.loads(topics.presence_detail_payload(PresenceFusion({"presence": 0.5}).snapshot()))
    assert detail == {
        "state": None,
        "mode": "any",
        "reason": "no reading yet",
        "failed": False,
        "inputs": {"presence": {"present": None, "healthy": True, "blind": False, "ghosts": 0}},
    }


def test_a_detail_for_one_input_is_compact_json() -> None:
    fusion = PresenceFusion({"presence": 0.0})
    fusion.update("presence", _ev(True, 1.0))
    fusion.tick(1.0)
    assert topics.presence_detail_payload(fusion.snapshot()) == (
        '{"state":"ON","mode":"any","reason":"presence","failed":false,'
        '"inputs":{"presence":{"present":true,"healthy":true,"blind":false,"ghosts":0}}}'
    )


def test_a_detail_has_every_input_in_config_order_and_the_distance_of_an_ld2420_only() -> None:
    fusion = PresenceFusion(
        [FusionInput(id="radar", hold=0.0, type="ld2420_uart"), FusionInput(id="pin", hold=0.0)],
        FusionSettings(mode="score"),
    )
    fusion.update("radar", _ev(True, 1.0, distance_m=2.104))
    fusion.update("pin", _ev(False, 1.0))
    fusion.tick(1.0)
    detail = json.loads(topics.presence_detail_payload(fusion.snapshot()))
    assert list(detail["inputs"]) == ["radar", "pin"]
    assert detail["mode"] == "score"
    assert detail["inputs"]["radar"] == {
        "present": True,
        "healthy": True,
        "blind": False,
        "ghosts": 0,
        "distance_m": 2.1,
    }
    assert "distance_m" not in detail["inputs"]["pin"]


def test_a_detail_has_a_null_distance_for_an_ld2420_that_sees_nobody_or_has_failed() -> None:
    fusion = PresenceFusion([FusionInput(id="radar", hold=0.0, type="ld2420_uart")])
    fusion.update("radar", _ev(True, 1.0, distance_m=1.5))
    fusion.tick(1.0)
    fusion.update("radar", _ev(None, 2.0, healthy=False, distance_m=1.5))
    fusion.tick(2.0)
    detail = json.loads(topics.presence_detail_payload(fusion.snapshot()))
    assert detail["failed"] is True
    assert detail["state"] == "ON"
    assert detail["inputs"]["radar"] == {
        "present": None,
        "healthy": False,
        "blind": False,
        "ghosts": 0,
        "distance_m": None,
    }


def test_a_detail_does_not_escape_non_ascii_and_cuts_a_reason_to_the_contracts_length() -> None:
    fusion = PresenceFusion({"stue-é": 0.0})
    fusion.update("stue-é", _ev(True, 1.0))
    fusion.tick(1.0)
    assert "é" in topics.presence_detail_payload(fusion.snapshot())
    snapshot = fusion.snapshot()
    from dataclasses import replace

    long = replace(snapshot, reason="x" * 900)
    assert len(json.loads(topics.presence_detail_payload(long))["reason"]) == 500


def test_importing_topics_does_not_import_fusion() -> None:
    import subprocess
    import sys

    code = "import sys; import wallcal_agent.topics; sys.exit(1 if 'wallcal_agent.fusion' in sys.modules else 0)"
    assert subprocess.run([sys.executable, "-c", code], check=False).returncode == 0


def test_a_detail_has_the_motion_of_a_camera_to_three_decimals_and_null_when_it_has_none() -> None:
    fusion = PresenceFusion(
        [FusionInput(id="camera", hold=0.0, type="camera"), FusionInput(id="pin", hold=0.0)],
        FusionSettings(mode="any"),
    )
    fusion.update("camera", _ev(True, 1.0, motion=0.123456, motion_only=True))
    fusion.update("pin", _ev(False, 1.0))
    fusion.tick(1.0)
    detail = json.loads(topics.presence_detail_payload(fusion.snapshot()))
    assert detail["inputs"]["camera"] == {
        "present": True,
        "healthy": True,
        "blind": False,
        "ghosts": 0,
        "motion": 0.123,
        "people": None,
        "off": False,
    }
    assert "motion" not in detail["inputs"]["pin"]

    fusion.update("camera", _ev(None, 2.0, healthy=False, motion=0.5))
    fusion.tick(2.0)
    failed = json.loads(topics.presence_detail_payload(fusion.snapshot()))
    assert failed["inputs"]["camera"]["motion"] is None


def test_a_detail_has_the_people_a_camera_counted_and_null_when_it_has_none() -> None:
    fusion = PresenceFusion(
        [FusionInput(id="camera", hold=0.0, type="camera"), FusionInput(id="pin", hold=0.0)],
        FusionSettings(mode="any"),
    )
    fusion.update("camera", _ev(True, 1.0, people=2, motion=0.2))
    fusion.update("pin", _ev(False, 1.0))
    fusion.tick(1.0)
    detail = json.loads(topics.presence_detail_payload(fusion.snapshot()))
    assert detail["inputs"]["camera"]["people"] == 2
    assert "people" not in detail["inputs"]["pin"]

    fusion.update("camera", _ev(False, 2.0, people=0))
    assert json.loads(topics.presence_detail_payload(fusion.snapshot()))["inputs"]["camera"]["people"] == 0

    fusion.update("camera", _ev(None, 3.0, healthy=False, people=3))
    fusion.tick(3.0)
    failed = json.loads(topics.presence_detail_payload(fusion.snapshot()))
    assert failed["inputs"]["camera"]["people"] is None


def test_a_camera_that_has_not_reported_has_a_null_motion() -> None:
    fusion = PresenceFusion([FusionInput(id="camera", hold=0.0, type="camera")])

    detail = json.loads(topics.presence_detail_payload(fusion.snapshot()))

    assert detail["inputs"]["camera"]["motion"] is None


def test_the_camera_topics() -> None:
    assert topics.CAMERA_SET == "pi/camera/set"
    assert topics.CAMERA_STATE == "pi/camera/state"
    assert topics.topic_for("hallway", topics.CAMERA_SET) == "wallcal/hallway/pi/camera/set"
    assert topics.PUBLISHED[topics.CAMERA_STATE] is True
    assert topics.CAMERA_SET in topics.SUBSCRIBED


def test_camera_payloads_are_on_and_off_in_capitals() -> None:
    assert topics.camera_payload(True) == "ON"
    assert topics.camera_payload(False) == "OFF"


@pytest.mark.parametrize(("text", "expected"), [("ON", True), ("OFF", False)])
def test_camera_payloads_round_trip(text: str, expected: bool) -> None:
    assert topics.parse_camera_payload(text) is expected
    assert topics.camera_payload(expected) == text


@pytest.mark.parametrize("text", ["on", "off", "On", " ON", "ON ", "true", "1", "", "ON\n"])
def test_anything_else_is_not_a_camera_payload(text: str) -> None:
    assert topics.parse_camera_payload(text) is None


def test_a_detail_says_a_camera_is_off() -> None:
    fusion = PresenceFusion(
        [FusionInput(id="camera", hold=0.0, type="camera"), FusionInput(id="pin", hold=0.0)],
        FusionSettings(mode="any"),
    )
    fusion.update("camera", Evidence(present=None, confidence=0.0, healthy=True, at=1.0, blind=True, off=True))
    fusion.update("pin", _ev(False, 1.0))
    fusion.tick(1.0)

    detail = json.loads(topics.presence_detail_payload(fusion.snapshot()))

    assert detail["inputs"]["camera"] == {
        "present": None,
        "healthy": True,
        "blind": True,
        "ghosts": 0,
        "motion": None,
        "people": None,
        "off": True,
    }


def test_the_route_payload_is_exact() -> None:
    assert topics.topic_for("hallway", topics.SCREEN_ROUTE) == "wallcal/hallway/pi/screen/route"
    assert topics.parse_route_payload("agent") == "agent"
    assert topics.parse_route_payload("homeassistant") == "homeassistant"
    for text in ("", "HA", "Agent", " agent", "homeassistant\n"):
        assert topics.parse_route_payload(text) is None, text


def test_the_backend_payload_is_exact() -> None:
    assert topics.topic_for("hallway", topics.SCREEN_BACKEND) == "wallcal/hallway/pi/screen/backend"
    assert topics.PUBLISHED[topics.SCREEN_BACKEND] is True
    assert topics.SCREEN_ROUTE in topics.SUBSCRIBED
    for backend in ("black", "cec", "output"):
        assert topics.screen_backend_payload(backend) == backend
    for text in ("CEC", "", "hdmi"):
        with pytest.raises(ValueError):
            topics.screen_backend_payload(text)


# The screen timetable (pi/screen/schedule)

GENERATED = "2026-10-28T12:00:00.000Z"


def timetable_text(*windows: dict[str, object], **extra: object) -> str:
    return json.dumps({"windows": list(windows), "generated_at": GENERATED, **extra})


def window_dict(start: str, end: str, wake: object = False) -> dict[str, object]:
    return {"start": start, "end": end, "wake_on_presence": wake}


def test_the_timetable_topic_is_a_subscribed_one_under_the_display() -> None:
    assert topics.SCREEN_SCHEDULE == "pi/screen/schedule"
    assert topics.SCREEN_SCHEDULE in topics.SUBSCRIBED
    assert topics.topic_for("hallway", topics.SCREEN_SCHEDULE) == "wallcal/hallway/pi/screen/schedule"


def test_a_timetable_with_no_windows_is_an_empty_tuple() -> None:
    assert topics.parse_screen_schedule_payload(timetable_text()) == ()


def test_a_timetable_is_read_into_aware_utc_windows() -> None:
    text = timetable_text(
        window_dict("2026-10-28T21:00:00.000Z", "2026-10-29T05:30:00.500Z", True),
        window_dict("2026-10-29T21:00:00.000Z", "2026-10-30T05:30:00.000Z"),
    )

    assert topics.parse_screen_schedule_payload(text) == (
        topics.ScreenWindow(
            datetime(2026, 10, 28, 21, 0, tzinfo=UTC),
            datetime(2026, 10, 29, 5, 30, 0, 500000, tzinfo=UTC),
            True,
        ),
        topics.ScreenWindow(
            datetime(2026, 10, 29, 21, 0, tzinfo=UTC),
            datetime(2026, 10, 30, 5, 30, tzinfo=UTC),
            False,
        ),
    )


def test_the_windows_come_back_in_order_of_their_start() -> None:
    text = timetable_text(
        window_dict("2026-10-30T21:00:00.000Z", "2026-10-31T05:00:00.000Z"),
        window_dict("2026-10-28T21:00:00.000Z", "2026-10-29T05:00:00.000Z"),
    )

    result = topics.parse_screen_schedule_payload(text)

    assert result is not None
    assert [w.start.day for w in result] == [28, 30]


def test_the_windows_are_in_utc() -> None:
    result = topics.parse_screen_schedule_payload(
        timetable_text(window_dict("2026-10-28T21:00:00.000Z", "2026-10-28T22:00:00.000Z"))
    )

    assert result is not None
    assert result[0].start.utcoffset() == timedelta(0)
    assert result[0].start.timestamp() == datetime(2026, 10, 28, 21, 0, tzinfo=UTC).timestamp()


@pytest.mark.parametrize(
    "text",
    [
        "",
        " ",
        "{not json",
        "null",
        "[]",
        '"windows"',
        "5",
        '{"windows":[]}',
        '{"generated_at":"2026-10-28T12:00:00.000Z"}',
        '{"windows":{},"generated_at":"2026-10-28T12:00:00.000Z"}',
        '{"windows":null,"generated_at":"2026-10-28T12:00:00.000Z"}',
        '{"windows":[],"generated_at":"yesterday"}',
        '{"windows":[],"generated_at":"2026-10-28T12:00:00Z"}',
        '{"windows":[],"generated_at":12}',
        timetable_text(extra=1),
        timetable_text(5),
        timetable_text([]),
        timetable_text({"start": "2026-10-28T21:00:00.000Z", "end": "2026-10-29T05:00:00.000Z"}),
        timetable_text({"start": "2026-10-28T21:00:00.000Z", "wake_on_presence": False}),
        timetable_text({"end": "2026-10-29T05:00:00.000Z", "wake_on_presence": False}),
        timetable_text({**window_dict("2026-10-28T21:00:00.000Z", "2026-10-29T05:00:00.000Z"), "extra": 1}),
        timetable_text(window_dict("tonight", "2026-10-29T05:00:00.000Z")),
        timetable_text(window_dict("2026-10-28T21:00:00.000Z", "tomorrow")),
        timetable_text(window_dict("2026-10-28T21:00:00Z", "2026-10-29T05:00:00.000Z")),
        timetable_text(window_dict("2026-10-28T21:00:00.000+00:00", "2026-10-29T05:00:00.000Z")),
        timetable_text(window_dict("2026-10-28T21:00:00.000", "2026-10-29T05:00:00.000Z")),
        timetable_text(window_dict("2026-13-28T21:00:00.000Z", "2026-10-29T05:00:00.000Z")),
        timetable_text(window_dict("2026-10-28T25:00:00.000Z", "2026-10-29T05:00:00.000Z")),
        timetable_text(window_dict("2026-10-28T21:00:00.000Z", 1795986000)),
        timetable_text(window_dict(1795986000, "2026-10-29T05:00:00.000Z")),
        timetable_text(window_dict("2026-10-28T21:00:00.000Z", "2026-10-29T05:00:00.000Z", "true")),
        timetable_text(window_dict("2026-10-28T21:00:00.000Z", "2026-10-29T05:00:00.000Z", 1)),
        timetable_text(window_dict("2026-10-28T21:00:00.000Z", "2026-10-29T05:00:00.000Z", None)),
    ],
)
def test_a_timetable_the_contract_does_not_allow_is_none(text: str) -> None:
    assert topics.parse_screen_schedule_payload(text) is None


def test_a_window_that_ends_when_it_starts_or_before_is_none() -> None:
    same = timetable_text(window_dict("2026-10-28T21:00:00.000Z", "2026-10-28T21:00:00.000Z"))
    before = timetable_text(window_dict("2026-10-29T05:00:00.000Z", "2026-10-28T21:00:00.000Z"))

    assert topics.parse_screen_schedule_payload(same) is None
    assert topics.parse_screen_schedule_payload(before) is None


def test_one_bad_window_makes_the_whole_timetable_none() -> None:
    text = timetable_text(
        window_dict("2026-10-28T21:00:00.000Z", "2026-10-29T05:00:00.000Z"),
        window_dict("2026-10-29T21:00:00.000Z", "2026-10-29T21:00:00.000Z"),
    )

    assert topics.parse_screen_schedule_payload(text) is None


def test_a_snapshot_request_needs_an_id_and_may_name_an_input() -> None:
    assert topics.parse_snapshot_request('{"request_id":"a-1_B"}') == topics.CameraSnapshotRequest("a-1_B", None)
    assert topics.parse_snapshot_request('{"request_id":"a","input":"cam"}') == topics.CameraSnapshotRequest("a", "cam")
    for bad in ("", "x", "[]", "{}", '{"request_id":""}', '{"request_id":"a b"}', '{"request_id":"a","input":""}'):
        assert topics.parse_snapshot_request(bad) is None, bad
    assert topics.parse_snapshot_request('{"request_id":"' + "a" * 65 + '"}') is None


def test_a_snapshot_answer_has_the_picture_or_the_reason() -> None:
    assert json.loads(topics.snapshot_payload("a", "cam", "/9j/", 480, 270, None)) == {
        "request_id": "a",
        "input": "cam",
        "ok": True,
        "jpeg": "/9j/",
        "width": 480,
        "height": 270,
    }
    assert json.loads(topics.snapshot_payload("a", None, None, None, None, "no camera input is running")) == {
        "request_id": "a",
        "input": None,
        "ok": False,
        "error": "no camera input is running",
    }
