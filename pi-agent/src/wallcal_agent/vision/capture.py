"""Opening a USB webcam through OpenCV's V4L2 back end, and reading the brightness (luma) of what it sees, and the
colour picture only when the person detector asks for it.

This is the "capture small" step of the presence camera (docs/presence-sensing-plan.md section 4.3). The motion detector
wants a small grey picture a few times a second, so this module asks the camera for the cheapest thing it can give:

1. **Raw YUYV at 320 x 240.** No JPEG to decode and no colour conversion. OpenCV is told not to convert
   (`CAP_PROP_CONVERT_RGB` 0), so it hands back the camera's own bytes as a `(height, width, 2)` array in which
   channel 0 is the luma and channel 1 is the colour. Only channel 0 is read.
2. **A bigger size** if the camera won't go as small as 320 x 240 (many give 640 x 480 at the least).
3. **MJPG** if the camera doesn't offer YUYV (some only do MJPG, and a few Pi USB ports can't carry raw 640 x 480 at
   full rate), this time with OpenCV converting each frame to BGR, which `to_gray` then makes grey.

`CAP_PROP_BUFFERSIZE` is 1 so a frame is never stale. Frames are `grab()`bed at the camera's own rate to keep the
driver's queue empty and thrown away; only the frames the detector wants are `retrieve()`d, which is where any decoding
happens.

One `retrieve()` gives a `Frame`, which holds what the camera gave. Its `luma` is free (a view of the YUYV bytes, or a
grey conversion of an MJPG frame). Its `bgr()` is worked out only when asked, because the person detector wants colour
and runs a few times a minute at most, while the motion detector wants every frame and doesn't: raw YUYV is converted
with `cv2.COLOR_YUV2BGR_YUYV`, and an MJPG frame is already BGR. `read_luma` stays for callers that want only the grey.

OpenCV's capture object sits behind the small `Capture` protocol, and opening it behind a factory, so the tests pass a
fake and never need a camera. Everything that goes wrong is a `CameraError` with a short text for the agent's log. A
frame is never kept, logged or written: `read_luma` returns it to the caller, who reduces it to a few numbers.
"""

import logging
import math
import os
from collections.abc import Callable
from typing import Any, Protocol

import cv2
import numpy as np

from .motion import to_gray

logger = logging.getLogger(__name__)

# OpenCV's own thread pool costs more than it saves on frames this small (the motion module does the same).
cv2.setNumThreads(1)

# What to ask the camera for first, and the size to ask for if it can't go that small.
SMALL_SIZE = (320, 240)
LARGE_SIZE = (640, 480)
# How many grabs to try for the first frame of a mode before deciding the camera doesn't give it. A webcam's first
# frames are often dropped while its exposure settles, so one failure isn't the end.
FIRST_FRAME_TRIES = 10


class CameraError(Exception):
    """The camera can't be used. The text is short and says why, for the agent's log."""


class Capture(Protocol):
    """The part of `cv2.VideoCapture` used here, so tests can pass a fake."""

    def set(self, prop: int, value: float, /) -> bool: ...

    def get(self, prop: int, /) -> float: ...

    def grab(self) -> bool: ...

    def retrieve(self) -> tuple[bool, Any]: ...

    def release(self) -> None: ...

    def isOpened(self) -> bool: ...


CaptureFactory = Callable[[str], Capture]


def video_capture(device: str) -> Capture:
    """The default factory: a `cv2.VideoCapture` on a V4L2 device. Raises CameraError if there is no such device or
    this user may not use it, so the text can say so rather than just "can't open"."""
    if not os.path.exists(device):
        raise CameraError(f"{device} does not exist (is the camera plugged in?)")
    if not os.access(device, os.R_OK | os.W_OK):
        raise CameraError(f"no permission to use {device} (the service needs the video group)")
    return cv2.VideoCapture(device, cv2.CAP_V4L2)  # type: ignore[return-value]


def _fourcc_text(value: float) -> str:
    code = int(value)
    return "".join(chr((code >> (8 * i)) & 0xFF) for i in range(4))


def _fourcc_code(text: str) -> int:
    return int(cv2.VideoWriter_fourcc(*text))


class Camera:
    """An open camera: `grab()` every frame it gives, `read_luma()` for the ones to look at. One thread only."""

    def __init__(self, capture: Capture, fourcc: str, width: int, height: int, raw_yuyv: bool) -> None:
        self._capture: Capture | None = capture
        self.fourcc = fourcc
        self.width = width
        self.height = height
        # True when frames arrive as raw YUYV (two bytes a pixel) and the luma is every other byte.
        self._raw_yuyv = raw_yuyv

    def describe(self) -> str:
        """For the log, such as "YUYV 320x240"."""
        return f"{self.fourcc} {self.width}x{self.height}"

    def grab(self) -> bool:
        """Takes the next frame off the camera without decoding it. False if the camera gave none."""
        if self._capture is None:
            return False
        try:
            return bool(self._capture.grab())
        except cv2.error:
            return False

    def read_frame(self) -> "Frame | None":
        """The frame last grabbed, or None if it can't be read. One retrieve gives both the luma and, if asked, the
        colour picture."""
        if self._capture is None:
            return None
        try:
            ok, frame = self._capture.retrieve()
        except cv2.error:
            return None
        if not ok or frame is None:
            return None
        try:
            return Frame(frame, self.width, self.height, self._raw_yuyv)
        except ValueError:
            return None

    def read_luma(self) -> np.ndarray | None:
        """The frame last grabbed as a 2-D uint8 grey image, or None if it can't be read."""
        frame = self.read_frame()
        return None if frame is None else frame.luma

    def exposure(self) -> tuple[float | None, float | None]:
        """The exposure time (V4L2's units of 100 microseconds) and the raw gain the camera is using now, for the
        room's light (issue 214). Each is None when the camera won't say: OpenCV gives 0 or less for a control the
        camera doesn't have, and a gain below 0. Under auto exposure most UVC webcams report the value they chose."""
        capture = self._capture
        if capture is None:
            return None, None
        try:
            exposure = float(capture.get(cv2.CAP_PROP_EXPOSURE))
            gain = float(capture.get(cv2.CAP_PROP_GAIN))
        except (cv2.error, TypeError, ValueError):
            return None, None
        return (
            exposure if math.isfinite(exposure) and exposure > 0 else None,
            gain if math.isfinite(gain) and gain >= 0 else None,
        )

    def close(self) -> None:
        """Releases the device, so a webcam with an activity light shows it is off. Safe to call twice."""
        capture, self._capture = self._capture, None
        if capture is not None:
            capture.release()


def luma_of(frame: np.ndarray, width: int, height: int, raw_yuyv: bool) -> np.ndarray:
    """The brightness of a frame from the capture as a 2-D uint8 image. Raises ValueError if it isn't a picture."""
    if raw_yuyv:
        if frame.ndim == 3 and frame.shape[2] == 2:
            return frame[:, :, 0]
        if frame.size == width * height * 2:
            # Some OpenCV builds hand back the raw buffer flat instead of as a picture.
            return frame.reshape(height, width, 2)[:, :, 0]
    return to_gray(frame)


def bgr_of(frame: np.ndarray, width: int, height: int, raw_yuyv: bool) -> np.ndarray:
    """A frame from the capture as a 3-channel uint8 BGR image. Raises ValueError if it isn't a picture."""
    if raw_yuyv:
        if frame.ndim != 3 or frame.shape[2] != 2:
            if frame.size != width * height * 2:
                raise ValueError(f"cannot make a colour image from an array of shape {frame.shape}")
            frame = frame.reshape(height, width, 2)
        return cv2.cvtColor(frame, cv2.COLOR_YUV2BGR_YUYV)
    if frame.ndim == 3 and frame.shape[2] == 1:
        frame = frame[:, :, 0]
    if frame.ndim == 2:
        return cv2.cvtColor(frame, cv2.COLOR_GRAY2BGR)
    if frame.ndim == 3 and frame.shape[2] == 3:
        return frame
    if frame.ndim == 3 and frame.shape[2] == 4:
        return cv2.cvtColor(frame, cv2.COLOR_BGRA2BGR)
    raise ValueError(f"cannot make a colour image from an array of shape {frame.shape}")


class Frame:
    """One frame from the camera, as it came. `luma` is ready; `bgr()` converts the first time it is asked for and
    keeps the answer. The service uses a frame for one step and drops it: it is never stored, logged or sent."""

    def __init__(self, raw: np.ndarray, width: int, height: int, raw_yuyv: bool) -> None:
        self._raw = raw
        self._width = width
        self._height = height
        self._raw_yuyv = raw_yuyv
        self._bgr: np.ndarray | None = None
        # Raises ValueError here, not later, when the frame isn't a picture at all.
        self.luma: np.ndarray = luma_of(raw, width, height, raw_yuyv)

    def bgr(self) -> np.ndarray:
        """The frame as a BGR image. Raises ValueError if it isn't a picture."""
        if self._bgr is None:
            self._bgr = bgr_of(self._raw, self._width, self._height, self._raw_yuyv)
        return self._bgr


def _configure(capture: Capture, fourcc: str, size: tuple[int, int], convert: bool) -> None:
    capture.set(cv2.CAP_PROP_FOURCC, _fourcc_code(fourcc))
    capture.set(cv2.CAP_PROP_FRAME_WIDTH, size[0])
    capture.set(cv2.CAP_PROP_FRAME_HEIGHT, size[1])
    capture.set(cv2.CAP_PROP_CONVERT_RGB, 1 if convert else 0)
    capture.set(cv2.CAP_PROP_BUFFERSIZE, 1)


def _size(capture: Capture) -> tuple[int, int]:
    return int(capture.get(cv2.CAP_PROP_FRAME_WIDTH)), int(capture.get(cv2.CAP_PROP_FRAME_HEIGHT))


def _try_mode(device: str, factory: CaptureFactory, fourcc: str) -> Camera | None:
    """Opens the device in one format and returns the camera if it gives frames in it, else None."""
    capture = factory(device)
    if not capture.isOpened():
        capture.release()
        raise CameraError(f"cannot open {device} (in use by something else?)")
    try:
        convert = fourcc != "YUYV"
        _configure(capture, fourcc, SMALL_SIZE, convert)
        width, height = _size(capture)
        if width < SMALL_SIZE[0] or height < SMALL_SIZE[1]:
            _configure(capture, fourcc, LARGE_SIZE, convert)
            width, height = _size(capture)
        if fourcc == "YUYV" and _fourcc_text(capture.get(cv2.CAP_PROP_FOURCC)) != "YUYV":
            logger.debug("Camera %s did not accept YUYV", device)
            capture.release()
            return None
        camera = Camera(capture, fourcc, width, height, raw_yuyv=not convert)
        for _ in range(FIRST_FRAME_TRIES):
            if camera.grab() and camera.read_luma() is not None:
                return camera
        logger.debug("Camera %s gave no frame in %s", device, fourcc)
        camera.close()
        return None
    except BaseException:
        capture.release()
        raise


def open_camera(device: str, factory: CaptureFactory = video_capture) -> Camera:
    """Opens the camera at its smallest useful size, preferring raw YUYV and falling back to MJPG.

    Raises CameraError, with a short text, if the device is missing, can't be opened or gives no frames in either
    format. The camera has already given one good frame when this returns."""
    for fourcc in ("YUYV", "MJPG"):
        try:
            camera = _try_mode(device, factory, fourcc)
        except cv2.error as error:
            raise CameraError(f"cannot open {device}: {error}") from None
        if camera is not None:
            return camera
    raise CameraError(f"{device} opened but gave no frames")
