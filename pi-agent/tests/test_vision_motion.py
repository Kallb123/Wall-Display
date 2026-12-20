"""The vision service's motion detector with synthetic numpy frames: a moving block, sensor noise, a light switched on,
a dark frame and a mask. No camera is needed."""

import time

import pytest

np = pytest.importorskip("numpy")
cv2 = pytest.importorskip("cv2")

from wallcal_agent.vision.motion import (  # noqa: E402
    MotionDetector,
    MotionSettings,
    mask_image,
    motion_settings,
    to_gray,
)
from wallcal_agent.vision.protocol import CameraMotion, CameraSettings  # noqa: E402

W, H = 160, 120
LEFT_HALF = ((0.0, 0.0), (0.5, 0.0), (0.5, 1.0), (0.0, 1.0))


def scene(level: int = 100, rng: np.random.Generator | None = None, noise: float = 2.0) -> np.ndarray:
    frame = np.full((H, W), level, dtype=np.float32)
    if rng is not None:
        frame += rng.normal(0, noise, frame.shape)
    return np.clip(frame, 0, 255).astype(np.uint8)


def with_block(frame: np.ndarray, x: int, y: int = 40, size: int = 30, value: int = 220) -> np.ndarray:
    out = frame.copy()
    out[y : y + size, x : x + size] = value
    return out


def warmed(detector: MotionDetector, rng: np.random.Generator, level: int = 100, frames: int = 10) -> float:
    at = 0.0
    for _ in range(frames):
        detector.process(scene(level, rng), at)
        at += 0.2
    return at


def test_static_noise_never_moves():
    rng = np.random.default_rng(1)
    detector = MotionDetector()
    for i in range(60):
        result = detector.process(scene(100, rng, noise=4.0), i * 0.2)
        assert not result.moving
        assert not result.light_guard
    assert result.motion < 0.005


def test_first_frame_is_quiet():
    result = MotionDetector().process(with_block(scene(), 10), 0.0)
    assert result.motion == 0.0
    assert not result.moving


def test_moving_block_triggers_after_min_frames():
    rng = np.random.default_rng(2)
    detector = MotionDetector()
    at = warmed(detector, rng)
    results = []
    for step in range(6):
        results.append(detector.process(with_block(scene(100, rng), 10 + step * 15), at))
        at += 0.2
    assert results[0].motion > 0.005
    assert not results[0].moving  # one frame is not enough
    assert results[1].moving
    assert all(not r.light_guard for r in results)


def test_motion_stops_when_block_leaves():
    rng = np.random.default_rng(3)
    detector = MotionDetector()
    at = warmed(detector, rng)
    for step in range(4):
        detector.process(with_block(scene(100, rng), 10 + step * 15), at)
        at += 0.2
    for _ in range(8):
        result = detector.process(scene(100, rng), at)
        at += 0.2
    assert not result.moving


def test_block_inside_mask_is_ignored():
    rng = np.random.default_rng(4)
    half = (LEFT_HALF,)
    detector = MotionDetector(MotionSettings(mask=half))
    at = warmed(detector, rng)
    for step in range(4):
        result = detector.process(with_block(scene(100, rng), 5 + step * 5), at)  # all within the left half
        at += 0.2
    assert result.motion == 0.0
    assert not result.moving
    unmasked = MotionDetector(MotionSettings())
    at = warmed(unmasked, rng)
    for step in range(4):
        result = unmasked.process(with_block(scene(100, rng), 5 + step * 5), at)
        at += 0.2
    assert result.moving


def test_scene_luma_is_the_whole_frame_mask_or_no_mask():
    # A bright window in the masked left half: not watched for motion, but still light in the room.
    frame = np.full((H, W), 40, dtype=np.uint8)
    frame[:, : W // 2] = 200
    result = MotionDetector(MotionSettings(mask=(LEFT_HALF,))).process(frame, 0.0)
    assert result.luma == pytest.approx(40, abs=3)
    assert result.scene_luma == pytest.approx(120, abs=3)
    unmasked = MotionDetector(MotionSettings()).process(frame, 0.0)
    assert unmasked.scene_luma == pytest.approx(unmasked.luma)


def test_brightness_step_is_a_light_change_not_motion():
    rng = np.random.default_rng(5)
    detector = MotionDetector()
    at = warmed(detector, rng, level=100)
    step = detector.process(scene(160, rng), at)
    assert step.light_guard
    assert not step.moving
    # Still within the settle time: quiet, even with something moving.
    at += 0.4
    during = detector.process(with_block(scene(160, rng), 20, value=250), at)
    assert during.light_guard
    assert not during.moving
    # After it settles, motion works again against the new background.
    at += 2.0
    for _ in range(3):
        detector.process(scene(160, rng), at)
        at += 0.2
    for i in range(3):
        result = detector.process(with_block(scene(160, rng), 10 + i * 20, value=20), at)
        at += 0.2
    assert not result.light_guard
    assert result.moving


def test_small_drift_does_not_trigger_the_guard():
    rng = np.random.default_rng(6)
    detector = MotionDetector()
    at = warmed(detector, rng, level=100)
    for level in (101, 102, 103, 104):
        result = detector.process(scene(level, rng), at)
        at += 0.2
        assert not result.light_guard


def test_dark_frames_become_blind_after_dark_seconds():
    rng = np.random.default_rng(7)
    detector = MotionDetector()
    at = warmed(detector, rng, level=100)
    results = []
    for _ in range(25):
        results.append(detector.process(scene(5, rng, noise=1), at))
        at += 0.2
    assert not results[0].blind
    assert not results[10].blind  # 2 s in
    assert results[-1].blind
    assert results[-1].luma < 25
    # Light again: not blind at once.
    assert not detector.process(scene(100, rng), at).blind


def test_reset_forgets_the_background():
    rng = np.random.default_rng(8)
    detector = MotionDetector()
    at = warmed(detector, rng)
    detector.reset()
    assert detector.process(with_block(scene(100, rng), 10), at).motion == 0.0


def test_accepts_any_size_and_colour():
    detector = MotionDetector()
    colour = np.full((480, 640, 3), 90, dtype=np.uint8)
    assert detector.process(colour, 0.0).luma == pytest.approx(90, abs=1)
    assert detector.process(colour[:, :, 0], 0.2).motion == 0.0
    assert detector.process(np.dstack([colour, colour[:, :, :1]]), 0.4).motion == 0.0


def test_process_is_cheap_on_a_640x480_frame():
    rng = np.random.default_rng(9)
    detector = MotionDetector()
    frame = rng.integers(0, 255, (480, 640), dtype=np.uint8)
    detector.process(frame, 0.0)
    start = time.perf_counter()
    for i in range(20):
        detector.process(frame, 0.2 + i * 0.2)
    per_frame = (time.perf_counter() - start) / 20
    assert per_frame < 0.05  # very loose: the point is "not tens of ms", on any CI machine


def test_to_gray_variants():
    bgr = np.zeros((4, 6, 3), dtype=np.uint8)
    bgr[:, :, 1] = 200
    assert to_gray(bgr).shape == (4, 6)
    assert to_gray(np.dstack([bgr, bgr[:, :, :1]])).dtype == np.uint8
    gray = np.full((4, 6), 7, dtype=np.uint8)
    assert to_gray(gray) is gray
    assert to_gray(gray[:, :, None]).shape == (4, 6)
    with pytest.raises(ValueError):
        to_gray(np.zeros((4, 6, 2), dtype=np.uint8))


def test_mask_image_shape_and_values():
    mask = mask_image((LEFT_HALF,), 160, 120)
    assert mask.shape == (120, 160)
    assert mask.dtype == np.uint8
    assert set(np.unique(mask)) == {0, 255}
    assert mask[60, 10] == 0
    assert mask[60, 150] == 255
    assert (mask_image((), 20, 10) == 255).all()


def test_motion_settings_come_from_the_cameras_config():
    camera = CameraSettings(
        dark_luma=40.0,
        motion=CameraMotion(
            fps=3.0, idle_fps=1.0, learn_rate=0.2, min_area=0.02, min_frames=4, light_jump=0.5, mask=(LEFT_HALF,)
        ),
    )
    settings = motion_settings(camera)
    assert settings.learn_rate == 0.2
    assert settings.min_area == 0.02
    assert settings.min_frames == 4
    assert settings.light_jump == 0.5
    assert settings.dark_luma == 40.0
    assert settings.mask == (LEFT_HALF,)
    # What the config doesn't expose keeps the detector's own defaults.
    assert (settings.width, settings.height) == (160, 120)
    assert settings.settle_seconds == MotionSettings().settle_seconds
    assert motion_settings(CameraSettings()) == MotionSettings()


def test_a_light_switched_on_keeps_motion_quiet_for_the_settle_time_and_then_ends():
    rng = np.random.default_rng(10)
    detector = MotionDetector(motion_settings(CameraSettings()))
    at = warmed(detector, rng, level=60)
    assert detector.process(scene(150, rng), at).light_guard
    seen = []
    for _ in range(4):  # 0.2 s apart: inside the 1 s settle time
        at += 0.2
        seen.append(detector.process(with_block(scene(150, rng), 30, value=250), at))
    assert all(r.light_guard and not r.moving for r in seen)
    at += 2.0
    assert not detector.process(scene(150, rng), at).light_guard


def test_a_dark_frame_is_blind_only_after_dark_seconds():
    rng = np.random.default_rng(11)
    detector = MotionDetector(MotionSettings(dark_luma=25.0, dark_seconds=3.0))
    at = warmed(detector, rng, level=100)
    assert not detector.process(scene(4, rng, noise=1), at).blind
    assert not detector.process(scene(4, rng, noise=1), at + 2.9).blind
    assert detector.process(scene(4, rng, noise=1), at + 3.0).blind
