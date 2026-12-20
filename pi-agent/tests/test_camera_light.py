"""The room's light from the camera's numbers (camera_light.py, issue 214)."""

import math

import pytest

from wallcal_agent.camera_light import MAX_LUX, CameraLight, estimate_lux

DEFAULT = CameraLight()


def test_mid_grey_at_a_thirtieth_of_a_second_is_a_lit_room() -> None:
    # 18% linear is about luma 117. At 1/30 s (333 units of 100 us) that is a room lit to a few hundred lux.
    lux = estimate_lux(117.0, 333.0, None, DEFAULT)
    assert lux is not None
    assert 200 < lux < 350


def test_the_same_picture_from_a_longer_exposure_is_a_darker_room() -> None:
    # Auto exposure keeps the picture about the same: the exposure is what tells the rooms apart.
    bright = estimate_lux(110.0, 100.0, None, DEFAULT)
    dim = estimate_lux(110.0, 1000.0, None, DEFAULT)
    assert bright is not None and dim is not None
    assert bright == pytest.approx(dim * 10)


def test_twice_the_light_in_the_picture_is_twice_the_lux() -> None:
    # Luma is gamma encoded, so twice the light is not twice the luma.
    low = estimate_lux(80.0, 333.0, None, DEFAULT)
    high = estimate_lux(80.0 * 2 ** (1 / 2.2), 333.0, None, DEFAULT)
    assert low is not None and high is not None
    assert high == pytest.approx(low * 2)


def test_scale_multiplies_the_estimate() -> None:
    plain = estimate_lux(100.0, 333.0, None, DEFAULT)
    scaled = estimate_lux(100.0, 333.0, None, CameraLight(scale=1.5))
    assert plain is not None and scaled is not None
    assert scaled == pytest.approx(plain * 1.5)


def test_gain_is_ignored_without_gain_unity() -> None:
    assert estimate_lux(100.0, 333.0, 128.0, DEFAULT) == estimate_lux(100.0, 333.0, None, DEFAULT)


def test_gain_above_unity_divides_the_estimate_and_below_it_counts_as_one() -> None:
    light = CameraLight(gain_unity=32.0)
    base = estimate_lux(100.0, 333.0, 32.0, light)
    doubled = estimate_lux(100.0, 333.0, 64.0, light)
    low = estimate_lux(100.0, 333.0, 0.0, light)
    missing = estimate_lux(100.0, 333.0, None, light)
    assert base is not None and doubled is not None
    assert doubled == pytest.approx(base / 2)
    assert low == base
    assert missing == base


@pytest.mark.parametrize("exposure", [None, 0.0, -1.0, math.nan, math.inf])
def test_no_estimate_without_an_exposure(exposure: float | None) -> None:
    assert estimate_lux(100.0, exposure, None, DEFAULT) is None


@pytest.mark.parametrize("luma", [-1.0, 256.0, math.nan])
def test_no_estimate_from_a_brightness_that_is_not_one(luma: float) -> None:
    assert estimate_lux(luma, 333.0, None, DEFAULT) is None


def test_the_estimate_stays_within_zero_and_max_lux() -> None:
    assert estimate_lux(0.0, 333.0, None, DEFAULT) == 0.0
    assert estimate_lux(255.0, 0.001, None, CameraLight(scale=1000.0)) == MAX_LUX
