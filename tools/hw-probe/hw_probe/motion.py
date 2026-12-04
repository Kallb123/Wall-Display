"""Cheap motion detection for the camera probe, written to be lifted into the Pi agent unchanged.

This is the "every frame" half of the presence camera (docs/presence-sensing-plan.md section 4.3). PR P.7 has lifted it
into `wallcal_agent/vision/motion.py` (the probe keeps this copy), so it imports nothing from `hw_probe`: only the
standard library, numpy and OpenCV.
Both are imported when the module is, because every function needs them; callers that must work without them import this
module lazily.

A frame is shrunk to a small size, blurred, and compared with a slowly learning background. The pixel difference is
thresholded from the frame's own noise, so it works in bright rooms and dim evenings. The share of watched pixels that
changed is the motion value. Two guards stop it reporting a person when there is none: a lighting guard (a light
switched on, a cloud, the camera's auto exposure: the whole frame changes at once) and blindness (the room is too dark
for the camera to see). Nothing here keeps a frame: each one is reduced to a few numbers and forgotten.

At 160 x 120 one frame costs well under a millisecond or two of OpenCV work, plus the resize from the capture size.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import cv2
import numpy as np

# The vision service wants one core at most, and OpenCV's thread pool costs more than it saves on a frame this small.
cv2.setNumThreads(1)

Polygon = tuple[tuple[float, float], ...]


@dataclass(frozen=True)
class MotionSettings:
    width: int = 160
    height: int = 120
    learn_rate: float = 0.05
    min_area: float = 0.005  # share of unmasked pixels
    min_frames: int = 2
    light_jump: float = 0.2  # relative jump in mean luma between processed frames
    light_share: float = 0.5  # more than this share changed at once = lighting, not a person
    settle_seconds: float = 1.0  # no motion reported after a lighting change
    noise_factor: float = 3.0  # threshold = max(noise_floor, noise_factor * median diff)
    noise_floor: int = 12
    dark_luma: float = 25.0  # 0-255
    dark_seconds: float = 3.0  # mean luma below dark_luma for this long = blind
    mask: tuple[Polygon, ...] = ()  # polygons to IGNORE, fractions of the frame


@dataclass(frozen=True)
class MotionResult:
    at: float
    motion: float  # share of unmasked pixels that changed, 0-1
    moving: bool  # motion > min_area for min_frames in a row (and not during the light guard)
    light_guard: bool  # this frame was (or is within settle_seconds of) a lighting change
    blind: bool
    luma: float  # mean luma of the unmasked area, 0-255
    threshold: int  # the pixel difference threshold used


def to_gray(frame: np.ndarray) -> np.ndarray:
    """A BGR, BGRA or single-channel frame as a 2-D uint8 grey image."""
    if frame.ndim == 3 and frame.shape[2] == 1:
        frame = frame[:, :, 0]
    if frame.ndim == 2:
        gray = frame
    elif frame.ndim == 3 and frame.shape[2] == 3:
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    elif frame.ndim == 3 and frame.shape[2] == 4:
        gray = cv2.cvtColor(frame, cv2.COLOR_BGRA2GRAY)
    else:
        raise ValueError(f"cannot make a grey image from an array of shape {frame.shape}")
    if gray.dtype != np.uint8:
        gray = np.clip(gray, 0, 255).astype(np.uint8)
    return gray


def parse_polygon(text: str) -> Polygon:
    """Parse "0.7,0 1,0 1,0.45 0.7,0.45" (x,y pairs as fractions of the frame, at least three) or raise ValueError."""
    points: list[tuple[float, float]] = []
    for part in text.replace(";", " ").split():
        pieces = part.split(",")
        if len(pieces) != 2:
            raise ValueError(f"{part!r} is not an x,y pair")
        try:
            x, y = float(pieces[0]), float(pieces[1])
        except ValueError:
            raise ValueError(f"{part!r} is not a pair of numbers") from None
        if not (math.isfinite(x) and math.isfinite(y)) or not (0.0 <= x <= 1.0 and 0.0 <= y <= 1.0):
            raise ValueError(f"{part!r} is outside the frame: x and y are fractions from 0 to 1")
        points.append((x, y))
    if len(points) < 3:
        raise ValueError("a polygon needs at least three points")
    return tuple(points)


def _pixel_points(polygon: Polygon, width: int, height: int) -> np.ndarray:
    return np.array([[round(x * (width - 1)), round(y * (height - 1))] for x, y in polygon], dtype=np.int32)


def mask_image(polygons: tuple[Polygon, ...] | list[Polygon], width: int, height: int) -> np.ndarray:
    """A uint8 image, 255 where the camera is watched and 0 inside the ignored polygons."""
    mask = np.full((height, width), 255, dtype=np.uint8)
    for polygon in polygons:
        cv2.fillPoly(mask, [_pixel_points(polygon, width, height)], 0)
    return mask


def draw_mask(frame_bgr: np.ndarray, polygons: tuple[Polygon, ...] | list[Polygon]) -> np.ndarray:
    """A copy of the frame with the ignored areas shaded and outlined and a grid every 10 %, for the snapshot."""
    out = frame_bgr.copy()
    if out.ndim == 2:
        out = cv2.cvtColor(out, cv2.COLOR_GRAY2BGR)
    elif out.shape[2] == 4:
        out = cv2.cvtColor(out, cv2.COLOR_BGRA2BGR)
    height, width = out.shape[:2]
    if polygons:
        shade = out.copy()
        for polygon in polygons:
            cv2.fillPoly(shade, [_pixel_points(polygon, width, height)], (0, 0, 255))
        out = cv2.addWeighted(shade, 0.4, out, 0.6, 0)
        for polygon in polygons:
            cv2.polylines(out, [_pixel_points(polygon, width, height)], True, (0, 0, 255), 2)
    for tenth in range(1, 10):
        x = round(tenth * (width - 1) / 10)
        y = round(tenth * (height - 1) / 10)
        cv2.line(out, (x, 0), (x, height - 1), (255, 255, 255), 1)
        cv2.line(out, (0, y), (width - 1, y), (255, 255, 255), 1)
    return out


class MotionDetector:
    """Feeds on grey frames and says how much of the watched area moved. Not thread safe; one per camera."""

    def __init__(self, settings: MotionSettings | None = None) -> None:
        settings = settings or MotionSettings()
        self.settings = settings
        self._mask = mask_image(settings.mask, settings.width, settings.height)
        self._watched = int(np.count_nonzero(self._mask))
        self._kernel = np.ones((3, 3), dtype=np.uint8)
        self.reset()

    def reset(self) -> None:
        """Forget the background and every timer, as after the camera was reopened."""
        self._background: np.ndarray | None = None
        self._prev_luma: float | None = None
        self._streak = 0
        self._light_until = -math.inf
        self._dark_since: float | None = None

    def process(self, gray: np.ndarray, at: float) -> MotionResult:
        """Process one grey (2-D uint8) frame of any size taken at time `at` (seconds, any steady clock)."""
        s = self.settings
        small = cv2.resize(to_gray(gray), (s.width, s.height), interpolation=cv2.INTER_AREA)
        small = cv2.blur(small, (3, 3))
        luma = float(cv2.mean(small, self._mask)[0]) if self._watched else float(small.mean())
        blind = self._update_blindness(luma, at)

        if self._background is None:
            self._background = small.astype(np.float32)
            self._prev_luma = luma
            return MotionResult(at, 0.0, False, False, blind, luma, s.noise_floor)

        diff = cv2.absdiff(small, cv2.convertScaleAbs(self._background))
        threshold = max(s.noise_floor, int(s.noise_factor * float(np.median(diff))))
        changed = cv2.dilate((diff > threshold).astype(np.uint8), self._kernel)
        motion = float(np.count_nonzero(changed & (self._mask > 0))) / self._watched if self._watched else 0.0

        prev_luma = self._prev_luma if self._prev_luma is not None else luma
        self._prev_luma = luma
        jumped = abs(luma - prev_luma) / max(prev_luma, 1.0) > s.light_jump
        if jumped or motion > s.light_share:
            # A light, a cloud or the camera's exposure: start again from this frame and stay quiet for a moment.
            self._background = small.astype(np.float32)
            self._light_until = at + s.settle_seconds
            self._streak = 0
            return MotionResult(at, motion, False, True, blind, luma, threshold)

        cv2.accumulateWeighted(small, self._background, s.learn_rate)
        if at < self._light_until:
            self._streak = 0
            return MotionResult(at, motion, False, True, blind, luma, threshold)
        self._streak = self._streak + 1 if motion > s.min_area else 0
        return MotionResult(at, motion, self._streak >= s.min_frames, False, blind, luma, threshold)

    def _update_blindness(self, luma: float, at: float) -> bool:
        if luma >= self.settings.dark_luma:
            self._dark_since = None
            return False
        if self._dark_since is None:
            self._dark_since = at
        return at - self._dark_since >= self.settings.dark_seconds
