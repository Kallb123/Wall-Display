import time

import pytest

np = pytest.importorskip("numpy")
cv2 = pytest.importorskip("cv2")

from hw_probe.motion import (  # noqa: E402
    MotionDetector,
    MotionSettings,
    draw_mask,
    mask_image,
    parse_polygon,
    to_gray,
)

W, H = 160, 120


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
    half = (parse_polygon("0,0 0.5,0 0.5,1 0,1"),)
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


def test_parse_polygon():
    assert parse_polygon("0.7,0 1,0 1,0.45 0.7,0.45") == ((0.7, 0.0), (1.0, 0.0), (1.0, 0.45), (0.7, 0.45))


@pytest.mark.parametrize(
    "text",
    ["", "0,0 1,1", "0,0 1,1 abc", "0,0 1 1,1", "0,0 1,2 1,1", "0,0 -0.1,0 1,1", "0,0 1,1,1 1,0", "0,0 nan,0 1,1"],
)
def test_parse_polygon_rejects_bad_input(text):
    with pytest.raises(ValueError):
        parse_polygon(text)


def test_mask_image_shape_and_values():
    mask = mask_image((parse_polygon("0,0 0.5,0 0.5,1 0,1"),), 160, 120)
    assert mask.shape == (120, 160)
    assert mask.dtype == np.uint8
    assert set(np.unique(mask)) == {0, 255}
    assert mask[60, 10] == 0
    assert mask[60, 150] == 255
    assert (mask_image((), 20, 10) == 255).all()


def test_draw_mask_copies_and_marks():
    frame = np.full((120, 160, 3), 100, dtype=np.uint8)
    before = frame.copy()
    out = draw_mask(frame, (parse_polygon("0,0 0.5,0 0.5,1 0,1"),))
    assert out.shape == frame.shape
    assert (frame == before).all()
    assert not (out == before).all()
    assert out[65, 12, 2] > out[65, 12, 0]  # shaded red
    assert draw_mask(np.zeros((10, 10), dtype=np.uint8), ()).shape == (10, 10, 3)
