"""Estimating the room's light from the camera, for a Pi with no light sensor (issue 214).

Pure and standard library only, like the protocol: the agent imports it, and the agent must not need numpy or OpenCV.
The vision service sends three numbers with each report (see vision/protocol.py): the mean brightness of the whole
frame (`scene_luma`, 0 to 255), and the exposure time and gain the camera used for it, as V4L2 gives them. This module
turns them into lux.

The brightness alone would be a poor light meter, because the camera's auto exposure pushes every picture back
towards mid-grey: a dim room and a bright one can give the same mean. What changes is how long the camera had to
look, and how much it had to amplify, to get there. So the estimate is the light the picture took, divided by the
exposure and the gain:

    lux = scale * K * linear(scene_luma) / (exposure_s * gain_factor)

- `linear` undoes the picture's gamma (luma is stored gamma-encoded, about the power 1/2.2), so that twice the light
  is twice the value.
- `exposure_s` is V4L2's `exposure_time_absolute`, which is in units of 100 microseconds, in seconds.
- `gain_factor` is the gain over `gain_unity`, the raw value at which the camera does not amplify. V4L2's gain has no
  unit, and what 1x is differs between cameras, so it is ignored (1) unless the config says what 1x is. Values below
  it count as 1x.
- `K` is chosen so that a typical webcam, in a room lit to about 250 lx, reads about that: mid-grey at 1/30 s. A
  webcam is not a calibrated meter, so `scale` (1 by default) is there to match it to a real one: read the value
  from Home Assistant next to a lux meter (a phone app is close enough) and set `scale` to the meter's reading over
  the camera's.

The answer is an estimate. It follows the room's light up and down well enough for auto brightness and for Home
Assistant automations ("dark in the kitchen"), which is what it is for, but it is not a measurement. A camera that does
not say what exposure it used cannot be read this way at all, and gives no estimate.
"""

import math
from dataclasses import dataclass

# V4L2's exposure_time_absolute is in units of 100 microseconds.
EXPOSURE_UNIT_S = 1e-4
# Undoes the picture's gamma: luma is about linear light to the power 1/2.2.
GAMMA = 2.2
# Mid-grey (18% linear) at 1/30 s and 1x gain reads about 270 lx.
K = 50.0
# The most this will ever say. Direct sunlight is about 100000 lx, and the contract's payload has no upper limit, but a
# reading past this would be a fault, not a room.
MAX_LUX = 100000.0

SCALE_RANGE = (0.001, 1000.0)
GAIN_UNITY_RANGE = (0.001, 100000.0)


@dataclass(frozen=True)
class CameraLight:
    """A camera input's `light` settings: how its picture is turned into lux."""

    # Multiplies the estimate, to match a real meter. 1: the module's own guess.
    scale: float = 1.0
    # The raw V4L2 gain that means 1x. None: the gain is ignored.
    gain_unity: float | None = None


def estimate_lux(scene_luma: float, exposure: float | None, gain: float | None, light: CameraLight) -> float | None:
    """The room's light in lux from one report's numbers, or None when they can't give one.

    None when the camera did not say what exposure it used (`exposure` None, zero or less, or not a number), or when the
    brightness is not a number from 0 to 255. A gain that is missing, or with no `gain_unity` to read it by, counts as
    1x. The answer is never below 0 or above MAX_LUX.
    """
    if exposure is None or not math.isfinite(exposure) or exposure <= 0:
        return None
    if not math.isfinite(scene_luma) or not 0 <= scene_luma <= 255:
        return None
    gain_factor = 1.0
    if light.gain_unity is not None and gain is not None and math.isfinite(gain):
        gain_factor = max(gain, light.gain_unity) / light.gain_unity
    linear = (scene_luma / 255.0) ** GAMMA
    lux = light.scale * K * linear / (exposure * EXPOSURE_UNIT_S * gain_factor)
    return min(max(lux, 0.0), MAX_LUX)
