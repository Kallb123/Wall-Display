"""Opening the camera: raw YUYV luma, the bigger size when the camera can't go small, the MJPG fallback and every way
it can fail, all against a fake `cv2.VideoCapture` that stands in for the camera."""

import os
from typing import Any

import pytest

np = pytest.importorskip("numpy")
cv2 = pytest.importorskip("cv2")

from wallcal_agent.vision.capture import (  # noqa: E402
    FIRST_FRAME_TRIES,
    Camera,
    CameraError,
    Frame,
    bgr_of,
    luma_of,
    open_camera,
    video_capture,
)


def fourcc(text: str) -> int:
    return int(cv2.VideoWriter_fourcc(*text))


class FakeCapture:
    """A camera that offers some formats and gives frames in them. `snap` maps a size asked for to the size given."""

    def __init__(
        self,
        formats: tuple[str, ...] = ("YUYV", "MJPG"),
        snap: dict[tuple[int, int], tuple[int, int]] | None = None,
        opened: bool = True,
        bad_first_frames: int = 0,
        never_frames: bool = False,
        flat: bool = False,
    ) -> None:
        self.formats = formats
        self.snap = snap or {}
        self.opened = opened
        self.bad_first_frames = bad_first_frames
        self.never_frames = never_frames
        self.flat = flat
        self.sets: list[tuple[int, float]] = []
        self.released = 0
        self.format = formats[0] if formats else "    "
        self.size = (640, 480)
        self.convert = 1.0
        self.grabs = 0
        # What the camera says of its exposure and gain: 0 for a control it doesn't have, as OpenCV gives it.
        self.exposure = 0.0
        self.gain = 0.0

    def set(self, prop: int, value: float) -> bool:
        self.sets.append((prop, value))
        if prop == cv2.CAP_PROP_FOURCC:
            text = "".join(chr((int(value) >> (8 * i)) & 0xFF) for i in range(4))
            if text in self.formats:
                self.format = text
        elif prop == cv2.CAP_PROP_FRAME_WIDTH:
            self.asked_width = int(value)
        elif prop == cv2.CAP_PROP_FRAME_HEIGHT:
            self.size = self.snap.get((self.asked_width, int(value)), (self.asked_width, int(value)))
        elif prop == cv2.CAP_PROP_CONVERT_RGB:
            self.convert = value
        return True

    def get(self, prop: int) -> float:
        if prop == cv2.CAP_PROP_FOURCC:
            return float(fourcc(self.format))
        if prop == cv2.CAP_PROP_FRAME_WIDTH:
            return float(self.size[0])
        if prop == cv2.CAP_PROP_FRAME_HEIGHT:
            return float(self.size[1])
        if prop == cv2.CAP_PROP_EXPOSURE:
            return self.exposure
        if prop == cv2.CAP_PROP_GAIN:
            return self.gain
        return 0.0

    def grab(self) -> bool:
        self.grabs += 1
        return not self.never_frames and self.grabs > self.bad_first_frames

    def retrieve(self) -> tuple[bool, Any]:
        width, height = self.size
        if self.format == "YUYV":
            frame = np.empty((height, width, 2), dtype=np.uint8)
            frame[:, :, 0] = 100  # luma
            frame[:, :, 1] = 200  # colour, which must never be read
            return True, frame.reshape(1, -1) if self.flat else frame
        frame = np.zeros((height, width, 3), dtype=np.uint8)
        frame[:, :] = (60, 60, 60)
        return True, frame

    def release(self) -> None:
        self.released += 1

    def isOpened(self) -> bool:
        return self.opened


def opener(*captures: FakeCapture):
    """A factory that hands out the given fakes in turn, and records the devices it was asked for."""
    queue = list(captures)
    asked: list[str] = []

    def factory(device: str) -> FakeCapture:
        asked.append(device)
        return queue.pop(0)

    factory.asked = asked  # type: ignore[attr-defined]
    return factory


def test_yuyv_at_320x240_reads_only_the_luma_channel():
    capture = FakeCapture()
    camera = open_camera("/dev/video0", opener(capture))
    assert camera.describe() == "YUYV 320x240"
    assert capture.format == "YUYV"
    assert capture.convert == 0.0  # raw: no colour conversion
    assert (cv2.CAP_PROP_BUFFERSIZE, 1) in capture.sets
    assert (cv2.CAP_PROP_FRAME_WIDTH, 320) in capture.sets
    gray = camera.read_luma()
    assert gray is not None
    assert gray.shape == (240, 320)
    assert gray.dtype == np.uint8
    assert (gray == 100).all()


def test_grab_and_read_luma_keep_working_and_close_releases_once():
    capture = FakeCapture()
    camera = open_camera("/dev/video0", opener(capture))
    assert camera.grab()
    assert camera.read_luma() is not None
    camera.close()
    camera.close()
    assert capture.released == 1
    assert not camera.grab()
    assert camera.read_luma() is None


def test_exposure_reads_the_cameras_exposure_and_gain():
    capture = FakeCapture()
    camera = open_camera("/dev/video0", opener(capture))
    capture.exposure, capture.gain = 333.0, 64.0
    assert camera.exposure() == (333.0, 64.0)
    capture.gain = 0.0  # no gain is a gain of 0, which is a value
    assert camera.exposure() == (333.0, 0.0)


def test_exposure_is_none_when_the_camera_wont_say_or_is_closed():
    capture = FakeCapture()
    camera = open_camera("/dev/video0", opener(capture))
    capture.exposure, capture.gain = 0.0, -1.0
    assert camera.exposure() == (None, None)
    capture.exposure = float("nan")
    assert camera.exposure() == (None, None)
    capture.exposure = 100.0
    camera.close()
    assert camera.exposure() == (None, None)


def test_a_camera_that_cannot_go_small_is_asked_for_640x480():
    capture = FakeCapture(snap={(320, 240): (160, 120)})
    camera = open_camera("/dev/video0", opener(capture))
    assert camera.describe() == "YUYV 640x480"
    assert (cv2.CAP_PROP_FRAME_WIDTH, 640) in capture.sets
    assert camera.read_luma().shape == (480, 640)  # type: ignore[union-attr]


def test_a_camera_that_gives_a_bigger_size_than_asked_is_kept_as_it_is():
    camera = open_camera("/dev/video0", opener(FakeCapture(snap={(320, 240): (352, 288)})))
    assert camera.describe() == "YUYV 352x288"


def test_a_raw_buffer_handed_back_flat_is_reshaped():
    camera = open_camera("/dev/video0", opener(FakeCapture(flat=True)))
    gray = camera.read_luma()
    assert gray is not None
    assert gray.shape == (240, 320)
    assert (gray == 100).all()


def test_the_first_dropped_frames_are_tolerated():
    capture = FakeCapture(bad_first_frames=FIRST_FRAME_TRIES - 1)
    assert open_camera("/dev/video0", opener(capture)).describe() == "YUYV 320x240"


def test_without_yuyv_it_falls_back_to_mjpg_with_conversion_on():
    first = FakeCapture(formats=("MJPG",))
    second = FakeCapture(formats=("MJPG",))
    factory = opener(first, second)
    camera = open_camera("/dev/video0", factory)
    assert camera.describe() == "MJPG 320x240"
    assert first.released == 1  # the YUYV attempt was let go before MJPG was tried
    assert second.convert == 1.0
    assert factory.asked == ["/dev/video0", "/dev/video0"]  # type: ignore[attr-defined]
    gray = camera.read_luma()
    assert gray is not None
    assert gray.ndim == 2
    assert (gray == 60).all()


def test_yuyv_that_gives_no_frames_falls_back_to_mjpg():
    first = FakeCapture(never_frames=True)
    second = FakeCapture(formats=("MJPG",))
    camera = open_camera("/dev/video0", opener(first, second))
    assert camera.describe() == "MJPG 320x240"
    assert first.grabs == FIRST_FRAME_TRIES
    assert first.released == 1


def test_no_frames_in_either_format_is_an_error_and_releases_everything():
    first, second = FakeCapture(never_frames=True), FakeCapture(never_frames=True)
    with pytest.raises(CameraError, match="opened but gave no frames"):
        open_camera("/dev/video0", opener(first, second))
    assert first.released == 1
    assert second.released == 1


def test_a_device_that_will_not_open_is_an_error():
    capture = FakeCapture(opened=False)
    with pytest.raises(CameraError, match="cannot open /dev/video0"):
        open_camera("/dev/video0", opener(capture))
    assert capture.released == 1


def test_an_opencv_error_while_configuring_becomes_a_camera_error_and_releases():
    class Exploding(FakeCapture):
        def set(self, prop: int, value: float) -> bool:
            raise cv2.error("boom")

    capture = Exploding()
    with pytest.raises(CameraError, match="cannot open /dev/video0: "):
        open_camera("/dev/video0", opener(capture))
    assert capture.released == 1


def test_a_missing_device_is_named(tmp_path):
    missing = str(tmp_path / "video9")
    with pytest.raises(CameraError, match="does not exist"):
        video_capture(missing)


@pytest.mark.skipif(os.geteuid() == 0, reason="root can use any file")
def test_a_device_without_permission_is_named(tmp_path):
    device = tmp_path / "video0"
    device.write_bytes(b"")
    device.chmod(0)
    with pytest.raises(CameraError, match="no permission"):
        video_capture(str(device))


def test_a_failing_grab_or_retrieve_is_reported_not_raised():
    class Flaky(FakeCapture):
        broken = False

        def grab(self) -> bool:
            if self.broken:
                raise cv2.error("gone")
            return super().grab()

        def retrieve(self) -> tuple[bool, Any]:
            if self.broken:
                return False, None
            return super().retrieve()

    capture = Flaky()
    camera = open_camera("/dev/video0", opener(capture))
    capture.broken = True
    assert not camera.grab()
    assert camera.read_luma() is None


def test_luma_of_variants():
    yuyv = np.zeros((4, 6, 2), dtype=np.uint8)
    yuyv[:, :, 0] = 7
    yuyv[:, :, 1] = 250
    assert (luma_of(yuyv, 6, 4, raw_yuyv=True) == 7).all()
    bgr = np.full((4, 6, 3), 90, dtype=np.uint8)
    assert luma_of(bgr, 6, 4, raw_yuyv=False).shape == (4, 6)
    with pytest.raises(ValueError):
        luma_of(yuyv, 6, 4, raw_yuyv=False)


def test_camera_class_is_constructible_directly():
    capture = FakeCapture()
    camera = Camera(capture, "YUYV", 320, 240, raw_yuyv=True)
    assert camera.describe() == "YUYV 320x240"


# --- One retrieve, luma and colour ---


def test_read_frame_gives_the_luma_and_a_colour_picture_from_the_same_retrieve():
    capture = FakeCapture()
    retrieves = []
    real = capture.retrieve

    def counting() -> tuple[bool, Any]:
        retrieves.append(1)
        return real()

    capture.retrieve = counting  # type: ignore[method-assign]
    camera = open_camera("/dev/video0", opener(capture))
    retrieves.clear()
    frame = camera.read_frame()
    assert frame is not None
    assert (frame.luma == 100).all()
    bgr = frame.bgr()
    assert bgr.shape == (240, 320, 3)
    assert bgr.dtype == np.uint8
    assert frame.bgr() is bgr  # worked out once
    assert len(retrieves) == 1


def test_the_colour_picture_is_not_made_until_asked_for(monkeypatch: pytest.MonkeyPatch):
    calls = []
    monkeypatch.setattr(cv2, "cvtColor", lambda *args: calls.append(args))
    yuyv = np.zeros((4, 6, 2), dtype=np.uint8)
    frame = Frame(yuyv, 6, 4, raw_yuyv=True)
    assert frame.luma.shape == (4, 6)
    assert calls == []


def test_raw_yuyv_is_converted_with_the_yuyv_code_so_grey_stays_grey_and_colour_is_not_swapped():
    yuyv = np.zeros((4, 6, 2), dtype=np.uint8)
    yuyv[:, :, 0] = 100
    yuyv[:, :, 1] = 128  # no colour
    bgr = bgr_of(yuyv, 6, 4, raw_yuyv=True)
    assert bgr.shape == (4, 6, 3)
    assert np.abs(bgr.astype(int) - 100).max() <= 3  # OpenCV treats Y as limited range, so a shade darker
    # A red-ish pixel pair: high V (the second chroma byte of each pair) and low U makes red the largest channel.
    yuyv[:, 0::2, 1] = 90  # U
    yuyv[:, 1::2, 1] = 240  # V
    red = bgr_of(yuyv, 6, 4, raw_yuyv=True)
    assert (red[:, :, 2] > red[:, :, 1]).all()
    assert (red[:, :, 2] > red[:, :, 0]).all()


def test_a_raw_buffer_handed_back_flat_gives_a_colour_picture_too():
    camera = open_camera("/dev/video0", opener(FakeCapture(flat=True)))
    frame = camera.read_frame()
    assert frame is not None
    assert frame.bgr().shape == (240, 320, 3)


def test_an_mjpg_frame_is_already_bgr_and_is_passed_through():
    camera = open_camera("/dev/video0", opener(FakeCapture(formats=("MJPG",)), FakeCapture(formats=("MJPG",))))
    frame = camera.read_frame()
    assert frame is not None
    bgr = frame.bgr()
    assert bgr.shape == (240, 320, 3)
    assert (bgr == 60).all()


def test_bgr_of_variants():
    grey = np.full((4, 6), 90, dtype=np.uint8)
    assert bgr_of(grey, 6, 4, raw_yuyv=False).shape == (4, 6, 3)
    assert bgr_of(grey[:, :, None], 6, 4, raw_yuyv=False).shape == (4, 6, 3)
    bgra = np.full((4, 6, 4), 90, dtype=np.uint8)
    assert bgr_of(bgra, 6, 4, raw_yuyv=False).shape == (4, 6, 3)
    with pytest.raises(ValueError):
        bgr_of(np.zeros((4, 6, 5), dtype=np.uint8), 6, 4, raw_yuyv=False)
    with pytest.raises(ValueError):
        bgr_of(np.zeros((3, 3), dtype=np.uint8), 6, 4, raw_yuyv=True)


def test_a_frame_that_is_not_a_picture_is_refused_at_once():
    with pytest.raises(ValueError):
        Frame(np.zeros((4, 6, 5), dtype=np.uint8), 6, 4, raw_yuyv=False)


def test_read_frame_is_none_when_closed_or_unreadable():
    capture = FakeCapture()
    camera = open_camera("/dev/video0", opener(capture))
    camera.close()
    assert camera.read_frame() is None
    broken = Camera(FakeCapture(), "MJPG", 320, 240, raw_yuyv=False)
    broken._capture.retrieve = lambda: (True, np.zeros((2, 2, 5), dtype=np.uint8))  # type: ignore[union-attr, method-assign]
    assert broken.read_frame() is None
    assert broken.read_luma() is None
