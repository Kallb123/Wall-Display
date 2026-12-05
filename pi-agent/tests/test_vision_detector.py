"""The person detector: letterboxing, the two output layouts (a yolov8 tensor both ways round and a raw yolox head,
decoded by hand-computed values), non-maximum suppression, cropping to the watched area and ignoring boxes in masked
ones, the shape checks and their texts, and opening a model. The back ends are tested with tiny synthetic ONNX models
that ignore their input and give a fixed output, so no real model is needed. One more test runs a real model, only when
`WALLCAL_PERSON_MODEL` names a file."""

import math
import os
import sys
from pathlib import Path
from typing import Any

import pytest

np = pytest.importorskip("numpy")
cv2 = pytest.importorskip("cv2")

from wallcal_agent.vision import detector as detector_module  # noqa: E402
from wallcal_agent.vision.detector import (  # noqa: E402
    PAD_COLOUR,
    ModelError,
    PersonDetector,
    PersonResult,
    available_runtimes,
    blank_blob,
    check_input_shape,
    check_output_shape,
    decode,
    expected_anchors,
    letterbox,
    letterbox_yolov8,
    letterbox_yolox,
    nms,
    open_backend,
    open_person_detector,
    watched_box,
)
from wallcal_agent.vision.protocol import CameraMotion, CameraPerson, CameraSettings  # noqa: E402

SIZE = 320
ANCHORS = expected_anchors(SIZE)


class FakeBackend:
    """Gives a fixed output, and notes the blobs it was given."""

    runtime = "fake"

    def __init__(self, output: Any, input_shape: tuple[int | None, ...] | None = None) -> None:
        self.output = output
        self.input_shape = input_shape
        self.blobs: list[Any] = []
        self.fail: Exception | None = None

    def run(self, blob: Any) -> Any:
        self.blobs.append(blob)
        if self.fail is not None:
            raise self.fail
        return self.output


def yolov8_output(detections: list[tuple[float, float, float, float, float]], size: int = SIZE, classes: int = 80):
    """A [1, 4 + classes, N] tensor, with a person (class 0) box of (cx, cy, w, h, score) at each of the first anchors.
    Other classes score 0.9 at the last anchor, to show that only class 0 is read."""
    n = expected_anchors(size)
    out = np.zeros((1, 4 + classes, n), dtype=np.float32)
    for index, (cx, cy, w, h, score) in enumerate(detections):
        out[0, :5, index] = (cx, cy, w, h, score)
    out[0, 5:, n - 1] = 0.9
    return out


def yolox_output(rows: dict[int, tuple[float, ...]], size: int = SIZE, classes: int = 80):
    """A raw-head [1, N, 5 + classes] tensor: each given anchor has (x, y, w, h, objectness, person score)."""
    n = expected_anchors(size)
    out = np.zeros((1, n, 5 + classes), dtype=np.float32)
    out[:, :, 2:4] = -10.0  # tiny boxes elsewhere
    for index, (x, y, w, h, objectness, person) in rows.items():
        out[0, index, :6] = (x, y, w, h, objectness, person)
    return out


def detector_for(output: Any, model_format: str = "yolov8", size: int = SIZE, mask: Any = (), conf: float = 0.45):
    backend = FakeBackend(output)
    return PersonDetector(backend, model_format, size, conf, mask), backend


# --- Sizes and shapes ---


@pytest.mark.parametrize(("size", "anchors"), [(256, 1344), (320, 2100), (416, 3549), (640, 8400)])
def test_the_expected_anchor_count_is_the_cells_of_the_three_grids(size: int, anchors: int):
    assert expected_anchors(size) == anchors


def test_check_input_shape_accepts_the_size_and_dynamic_dimensions():
    check_input_shape((1, 3, 320, 320), 320)
    check_input_shape((None, 3, None, None), 320)
    check_input_shape((None, None, None, None), 320)


@pytest.mark.parametrize(
    "shape",
    [(1, 3, 640, 640), (1, 3, 320, 256), (1, 1, 320, 320), (1, 3, 320), (2, 3, 320, 320)],
)
def test_check_input_shape_refuses_anything_else_and_says_what_it_found_and_wants(shape: tuple[int, ...]):
    with pytest.raises(ModelError) as error:
        check_input_shape(shape, 320)
    text = str(error.value)
    assert "[" + ", ".join(str(d) for d in shape) + "]" in text
    assert "[1, 3, 320, 320]" in text
    assert "person.size" in text


def test_a_yolov8_export_at_640_is_named_for_what_it_is_when_the_size_is_320():
    with pytest.raises(ModelError) as error:
        check_output_shape(np.zeros((1, 84, 8400), dtype=np.float32), "yolov8", 320)
    text = str(error.value)
    assert "[1, 84, 8400]" in text
    assert "N = 2100" in text
    assert "yolov8" in text
    assert "640" in text


def test_the_transposed_yolov8_export_at_the_wrong_size_is_named_too():
    with pytest.raises(ModelError, match=r"\[1, 8400, 84\].*N = 2100"):
        check_output_shape(np.zeros((1, 8400, 84), dtype=np.float32), "yolov8", 320)


def test_a_count_that_belongs_to_no_size_gets_no_guess():
    with pytest.raises(ModelError) as error:
        check_output_shape(np.zeros((1, 84, 1234), dtype=np.float32), "yolov8", 320)
    assert "N = 2100, not 1234" in str(error.value)
    assert "export made at" not in str(error.value)


@pytest.mark.parametrize("shape", [(84, 2100), (2, 84, 2100), (1, 84, 2100, 1), (1, 3, 2100)])
def test_a_yolov8_output_of_the_wrong_kind_is_refused(shape: tuple[int, ...]):
    with pytest.raises(ModelError, match=r"4 \+ classes, N"):
        check_output_shape(np.zeros(shape, dtype=np.float32), "yolov8", 320)


def test_yolox_output_shapes():
    check_output_shape(np.zeros((1, ANCHORS, 85), dtype=np.float32), "yolox", SIZE)
    with pytest.raises(ModelError, match=r"\[1, 3549, 85\].*yolox model at size 320 needs N = 2100.*416"):
        check_output_shape(np.zeros((1, 3549, 85), dtype=np.float32), "yolox", SIZE)
    with pytest.raises(ModelError, match=r"5 \+ classes"):
        check_output_shape(np.zeros((1, 85, ANCHORS), dtype=np.float32), "yolox", SIZE)


def test_both_yolov8_orientations_decode_to_the_same_boxes():
    out = yolov8_output([(100, 120, 40, 80, 0.8), (200, 90, 30, 60, 0.3)])
    straight_boxes, straight_scores = decode(out, "yolov8", SIZE)
    flipped_boxes, flipped_scores = decode(out.transpose(0, 2, 1), "yolov8", SIZE)
    assert straight_boxes.shape == (ANCHORS, 4)
    assert straight_scores.shape == (ANCHORS,)
    assert np.array_equal(straight_boxes, flipped_boxes)
    assert np.array_equal(straight_scores, flipped_scores)
    assert tuple(straight_boxes[0]) == (100, 120, 40, 80)
    assert straight_scores[0] == pytest.approx(0.8)
    assert straight_scores[1] == pytest.approx(0.3)
    assert straight_scores[ANCHORS - 1] == 0  # the 0.9 there is another class


def test_yolox_raw_head_is_decoded_by_the_grid_and_stride_by_hand():
    # Stride 8 has 40 x 40 cells (anchors 0-1599), stride 16 20 x 20 (1600-1999), stride 32 10 x 10 (2000-2099), each
    # row after row. Anchor = offset + row * cells + column.
    rows = {
        2 * 40 + 3: (0.5, 0.25, math.log(2), math.log(4), 0.9, 0.8),  # stride 8, row 2, column 3
        1600 + 5 * 20 + 7: (0.0, 0.0, 0.0, math.log(3), 1.0, 0.5),  # stride 16, row 5, column 7
        2099: (0.5, -0.5, math.log(0.5), 0.0, 0.5, 0.4),  # stride 32, row 9, column 9
    }
    boxes, scores = decode(yolox_output(rows), "yolox", SIZE)
    # cx = (x + column) * stride, cy = (y + row) * stride, w = exp(w) * stride, h = exp(h) * stride
    assert boxes[83] == pytest.approx([(0.5 + 3) * 8, (0.25 + 2) * 8, 2 * 8, 4 * 8])
    assert scores[83] == pytest.approx(0.9 * 0.8)
    assert boxes[1707] == pytest.approx([7 * 16, 5 * 16, 16, 3 * 16])
    assert scores[1707] == pytest.approx(0.5)
    assert boxes[2099] == pytest.approx([(0.5 + 9) * 32, (-0.5 + 9) * 32, 16, 32])
    assert scores[2099] == pytest.approx(0.5 * 0.4)
    assert boxes[0] == pytest.approx([0, 0, math.exp(-10) * 8, math.exp(-10) * 8])


def test_yolox_wild_sizes_stay_finite():
    out = yolox_output({0: (0, 0, 1000.0, 1000.0, 1.0, 1.0)})
    boxes, scores = decode(out, "yolox", SIZE)
    assert np.isfinite(boxes).all()
    assert scores[0] == 1.0


# --- Non-maximum suppression ---


def test_nms_keeps_the_best_of_overlapping_boxes_and_the_separate_ones():
    boxes = np.array([[50, 50, 40, 80], [52, 52, 40, 80], [200, 60, 40, 80], [55, 48, 40, 80]], dtype=np.float32)
    scores = np.array([0.6, 0.9, 0.7, 0.5], dtype=np.float32)
    assert nms(boxes, scores) == [1, 2]


def test_nms_threshold_is_an_overlap_share():
    boxes = np.array([[0, 0, 10, 10], [5, 0, 10, 10]], dtype=np.float32)  # IoU 1/3
    scores = np.array([0.9, 0.8], dtype=np.float32)
    assert nms(boxes, scores, iou=0.45) == [0, 1]
    assert nms(boxes, scores, iou=0.3) == [0]


def test_nms_of_nothing_and_of_zero_sized_boxes():
    assert nms(np.zeros((0, 4)), np.zeros(0)) == []
    assert nms(np.zeros((2, 4)), np.array([0.5, 0.4])) == [0, 1]


# --- Letterboxing ---


def bgr_frame(width: int, height: int, colour: tuple[int, int, int]) -> Any:
    frame = np.empty((height, width, 3), dtype=np.uint8)
    frame[:, :] = colour
    return frame


def test_yolov8_letterbox_is_centred_rgb_zero_to_one_with_grey_padding():
    blob, scale, (pad_x, pad_y) = letterbox_yolov8(bgr_frame(640, 480, (10, 20, 30)), 320)
    assert blob.shape == (1, 3, 320, 320)
    assert blob.dtype == np.float32
    assert scale == 0.5
    assert (pad_x, pad_y) == (0, 40)  # 240 tall in 320: 40 above and 40 below
    # BGR (10, 20, 30) becomes RGB (30, 20, 10), scaled to 0-1.
    assert blob[0, :, 160, 160] == pytest.approx([30 / 255, 20 / 255, 10 / 255])
    assert blob[0, :, 10, 160] == pytest.approx(PAD_COLOUR / 255)  # the top padding
    assert blob[0, :, 315, 160] == pytest.approx(PAD_COLOUR / 255)  # the bottom padding
    assert blob[0, :, 40, 0] == pytest.approx([30 / 255, 20 / 255, 10 / 255])  # the first picture row


def test_yolov8_letterbox_of_a_tall_frame_pads_the_sides():
    blob, scale, (pad_x, pad_y) = letterbox_yolov8(bgr_frame(240, 480, (0, 0, 0)), 320)
    assert scale == pytest.approx(320 / 480)
    assert (pad_x, pad_y) == (80, 0)  # 160 wide in 320
    assert blob[0, 0, 100, 10] == pytest.approx(PAD_COLOUR / 255)
    assert blob[0, 0, 100, 160] == 0


def test_yolox_letterbox_is_top_left_bgr_zero_to_255_unnormalised():
    blob, scale, pad = letterbox_yolox(bgr_frame(640, 480, (10, 20, 30)), 320)
    assert blob.shape == (1, 3, 320, 320)
    assert blob.dtype == np.float32
    assert scale == 0.5
    assert pad == (0, 0)
    assert blob[0, :, 0, 0] == pytest.approx([10, 20, 30])  # BGR as it is, not RGB, and not divided by 255
    assert blob[0, :, 239, 319] == pytest.approx([10, 20, 30])  # the last picture row and column
    assert blob[0, :, 240, 0] == pytest.approx([PAD_COLOUR] * 3)  # padding is below, not above
    assert blob[0, :, 0, 0].max() > 1.0


def test_letterbox_picks_the_format_and_accepts_a_grey_frame():
    grey = np.full((240, 320), 100, dtype=np.uint8)
    assert letterbox(grey, 320, "yolov8")[2] == (0, 40)
    assert letterbox(grey, 320, "yolox")[2] == (0, 0)


def test_the_blank_blob_is_grey_in_the_formats_own_scale():
    assert blank_blob("yolov8", 128).shape == (1, 3, 128, 128)
    assert blank_blob("yolov8", 128).max() == pytest.approx(PAD_COLOUR / 255)
    assert blank_blob("yolox", 128).max() == PAD_COLOUR


# --- Watching, cropping and ignoring ---

RIGHT_HALF = ((0.5, 0.0), (1.0, 0.0), (1.0, 1.0), (0.5, 1.0))


def test_the_watched_box_is_the_bounding_box_of_what_is_not_ignored():
    assert watched_box((), 320, 240) == (0, 0, 320, 240)
    x0, y0, x1, y1 = watched_box((RIGHT_HALF,), 320, 240)
    assert (x0, y0, y1) == (0, 0, 240)
    assert 158 <= x1 <= 162
    # A corner polygon leaves the bounding box the whole frame.
    corner = ((0.0, 0.0), (0.3, 0.0), (0.0, 0.3))
    assert watched_box((corner,), 320, 240) == (0, 0, 320, 240)
    # Everything ignored: the whole frame (and every box is then dropped by its centre).
    everything = ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0))
    assert watched_box((everything,), 320, 240) == (0, 0, 320, 240)


def test_a_person_box_is_mapped_back_to_frame_pixels_for_the_largest_box():
    # 320 x 240 frame in a 320 model: scale 1, padded 40 above. A box 100 tall centred in the frame.
    out = yolov8_output([(160, 40 + 120, 50, 100, 0.8)])
    detector, backend = detector_for(out)
    result = detector.detect(np.zeros((240, 320, 3), dtype=np.uint8))
    assert result == PersonResult(1, pytest.approx(0.8), pytest.approx(100 / 240))
    assert backend.blobs[0].shape == (1, 3, 320, 320)


def test_a_bigger_frame_scales_the_box_back_up():
    # 640 x 480 into 320: scale 0.5, so a box 100 tall in model pixels is 200 tall in the frame, 200/480 of it.
    out = yolov8_output([(160, 40 + 120, 50, 100, 0.8)])
    detector, _ = detector_for(out)
    result = detector.detect(np.zeros((480, 640, 3), dtype=np.uint8))
    assert result.largest_box == pytest.approx(200 / 480)


def test_the_count_confidence_and_tallest_box_of_a_run():
    out = yolov8_output(
        [
            (80, 120, 40, 80, 0.60),  # a person
            (84, 122, 40, 80, 0.50),  # the same person, found again: suppressed
            (240, 140, 60, 140, 0.90),  # another, taller
            (160, 200, 20, 30, 0.44),  # just under the threshold
        ]
    )
    detector, _ = detector_for(out)
    result = detector.detect(np.zeros((240, 320, 3), dtype=np.uint8))
    assert result.people == 2
    assert result.confidence == pytest.approx(0.90)
    assert result.largest_box == pytest.approx(140 / 240)


def test_nobody_over_the_threshold_still_reports_the_best_score_and_no_box():
    detector, _ = detector_for(yolov8_output([(160, 160, 40, 80, 0.30), (100, 100, 40, 80, 0.2)]))
    assert detector.detect(np.zeros((240, 320, 3), dtype=np.uint8)) == PersonResult(0, pytest.approx(0.30), None)


def test_nothing_at_all_is_zero_people_zero_confidence():
    detector, _ = detector_for(yolov8_output([]))
    assert detector.detect(np.zeros((240, 320, 3), dtype=np.uint8)) == PersonResult(0, 0.0, None)


def test_the_threshold_is_the_minimum_confidence_and_a_score_equal_to_it_counts():
    detector, _ = detector_for(yolov8_output([(160, 160, 40, 80, 0.5)]), conf=0.5)
    assert detector.detect(np.zeros((240, 320, 3), dtype=np.uint8)).people == 1


def test_yolox_end_to_end_with_top_left_padding():
    # 320 x 240 frame, scale 1, no padding offset: the box centre in the model is the frame's.
    # Anchor at stride 8, row 12, column 20: cell centre (20 * 8, 12 * 8) = (160, 96); size 8 * exp(log 10) = 80 x 160.
    index = 12 * 40 + 20
    out = yolox_output({index: (0.0, 0.0, math.log(10), math.log(20), 0.9, 0.9)})
    detector, backend = detector_for(out, "yolox")
    result = detector.detect(bgr_frame(320, 240, (1, 2, 3)))
    assert result.people == 1
    assert result.confidence == pytest.approx(0.81)
    assert result.largest_box == pytest.approx(160 / 240)
    assert backend.blobs[0][0, :, 0, 0].tolist() == [1, 2, 3]


def test_a_box_whose_centre_is_in_an_ignored_area_is_dropped_and_its_score_does_not_count():
    frame = np.zeros((240, 320, 3), dtype=np.uint8)
    # Without a mask both people count (centres at frame x 80 and x 240, y 120).
    out = yolov8_output([(80, 160, 40, 80, 0.6), (240, 160, 40, 80, 0.95)])
    unmasked, _ = detector_for(out)
    assert unmasked.detect(frame).people == 2
    # With the right half ignored the frame is cropped to the left half first, so the model sees a different
    # geometry. Work out where the two centres land in that geometry from the letterbox itself.
    crop = frame[:, :160]
    _, scale, (pad_x, pad_y) = letterbox(crop, SIZE, "yolov8")
    left = (80 * scale + pad_x, 120 * scale + pad_y)
    right = (240 * scale + pad_x, 120 * scale + pad_y)
    out = yolov8_output([(*left, 40, 80, 0.6), (*right, 40, 80, 0.95)])
    masked, _ = detector_for(out, mask=(RIGHT_HALF,))
    result = masked.detect(frame)
    assert result.people == 1
    assert result.confidence == pytest.approx(0.6)  # the 0.95 was in the ignored area
    assert result.largest_box is not None


def test_the_blob_is_made_from_the_crop_of_the_watched_area():
    frame = np.zeros((240, 320, 3), dtype=np.uint8)
    frame[:, :160] = (200, 200, 200)  # the watched half is light, the ignored half is black
    detector, backend = detector_for(yolov8_output([]), mask=(RIGHT_HALF,))
    detector.detect(frame)
    blob = backend.blobs[0]
    # The crop is 160 x 240, fitted tall: padded at the sides, light inside, and no black from the ignored half.
    pad_x = letterbox(frame[:, :160], SIZE, "yolov8")[2][0]
    assert pad_x > 0
    assert blob[0, 0, 160, pad_x + 10] == pytest.approx(200 / 255)
    assert blob[0, 0, 160, SIZE - pad_x - 1 - 5] == pytest.approx(200 / 255)
    assert blob[0, 0, 160, 5] == pytest.approx(PAD_COLOUR / 255)


def test_boxes_centred_in_the_padding_are_not_people():
    # A box centred at model y = 10 is in the top padding of a 320 x 240 frame: nothing is there to see.
    detector, _ = detector_for(yolov8_output([(160, 10, 40, 80, 0.9)]))
    assert detector.detect(np.zeros((240, 320, 3), dtype=np.uint8)) == PersonResult(0, 0.0, None)


def test_a_run_that_raises_or_a_wrong_shaped_output_is_a_model_error():
    detector, backend = detector_for(yolov8_output([]))
    backend.fail = RuntimeError("out of memory")
    with pytest.raises(ModelError, match="the model failed to run: out of memory"):
        detector.detect(np.zeros((240, 320, 3), dtype=np.uint8))
    backend.fail = None
    backend.output = np.zeros((1, 84, 8400), dtype=np.float32)
    with pytest.raises(ModelError, match="N = 2100"):
        detector.detect(np.zeros((240, 320, 3), dtype=np.uint8))


def test_an_unknown_format_is_a_model_error():
    with pytest.raises(ModelError, match="unknown model format"):
        PersonDetector(FakeBackend(None), "darknet", SIZE, 0.45)


def test_available_runtimes_lists_opencv_here():
    assert "opencv" in available_runtimes()


# --- Opening a detector ---


def settings_for(model: Any, **person: Any) -> CameraSettings:
    return CameraSettings(person=CameraPerson(model=str(model), **person))


def test_a_missing_model_file_says_where_to_look(tmp_path: Path):
    path = tmp_path / "person.onnx"
    with pytest.raises(ModelError) as error:
        open_person_detector(settings_for(path))
    assert str(error.value) == f"no model at {path}; see 'Getting a model' in the pi-agent README"


def test_a_directory_is_not_a_model(tmp_path: Path):
    with pytest.raises(ModelError, match="no model at"):
        open_person_detector(settings_for(tmp_path))


@pytest.mark.skipif(os.geteuid() == 0, reason="root can read any file")
def test_a_model_that_cannot_be_read_is_named(tmp_path: Path):
    path = tmp_path / "person.onnx"
    path.write_bytes(b"x")
    path.chmod(0)
    with pytest.raises(ModelError, match="no permission to read the model"):
        open_person_detector(settings_for(path))


def test_an_unknown_runtime_is_a_model_error(tmp_path: Path):
    path = tmp_path / "person.onnx"
    path.write_bytes(b"x")
    with pytest.raises(ModelError, match="unknown runtime 'tensorrt': use one of onnxruntime, opencv"):
        open_person_detector(settings_for(path, runtime="tensorrt"))
    with pytest.raises(ModelError, match="unknown runtime"):
        open_backend("", str(path))


def test_a_runtime_that_is_not_installed_says_so_and_how_to_get_it(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    path = tmp_path / "person.onnx"
    path.write_bytes(b"x")
    monkeypatch.setitem(sys.modules, "onnxruntime", None)  # makes `import onnxruntime` fail
    with pytest.raises(ModelError, match=r"onnxruntime is not installed \(install.sh --vision installs it\)"):
        open_person_detector(settings_for(path, runtime="onnxruntime"))


def test_open_person_detector_checks_the_input_then_warms_up_and_checks_the_output(tmp_path: Path):
    path = tmp_path / "person.onnx"
    path.write_bytes(b"x")
    opened: list[tuple[str, str]] = []

    def opener(runtime: str, model: str) -> FakeBackend:
        opened.append((runtime, model))
        return FakeBackend(yolov8_output([]), (1, 3, SIZE, SIZE))

    mask = (RIGHT_HALF,)
    settings = CameraSettings(motion=CameraMotion(mask=mask), person=CameraPerson(model=str(path), min_confidence=0.6))
    detector = open_person_detector(settings, opener)
    assert opened == [("onnxruntime", str(path))]
    assert isinstance(detector, PersonDetector)
    assert detector.min_confidence == 0.6
    assert detector._mask == mask
    assert len(detector._backend.blobs) == 1  # the warm-up, on a blank grey blob  # type: ignore[attr-defined]
    assert detector._backend.blobs[0].max() == pytest.approx(PAD_COLOUR / 255)  # type: ignore[attr-defined]

    with pytest.raises(ModelError, match=r"input is \[1, 3, 640, 640\] but person.size 320"):
        open_person_detector(settings, lambda r, m: FakeBackend(yolov8_output([]), (1, 3, 640, 640)))
    with pytest.raises(ModelError, match=r"N = 2100"):
        open_person_detector(settings, lambda r, m: FakeBackend(np.zeros((1, 84, 8400), np.float32), None))
    broken = FakeBackend(yolov8_output([]), None)
    broken.fail = RuntimeError("bad node")
    with pytest.raises(ModelError, match="the model failed to run: bad node"):
        open_person_detector(settings, lambda r, m: broken)


# --- Synthetic ONNX models, through the real back ends ---

onnx = pytest.importorskip("onnx")


def make_model(path: Path, input_shape: list[Any], output: Any) -> Path:
    """An ONNX model that ignores its input and gives `output`: enough to test loading and the shape checks."""
    from onnx import TensorProto, helper, numpy_helper

    constant = helper.make_node("Constant", [], ["output0"], value=numpy_helper.from_array(output, "value"))
    graph = helper.make_graph(
        [constant],
        "synthetic",
        [helper.make_tensor_value_info("images", TensorProto.FLOAT, input_shape)],
        [helper.make_tensor_value_info("output0", TensorProto.FLOAT, list(output.shape))],
    )
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 13)])
    model.ir_version = 8
    path.write_bytes(model.SerializeToString())
    return path


def runtime_param(name: str):
    marks = (
        []
        if name == "opencv"
        else [pytest.mark.skipif("onnxruntime" not in available_runtimes(), reason="no onnxruntime")]
    )
    return pytest.param(name, marks=marks)


RUNTIMES = [runtime_param("onnxruntime"), runtime_param("opencv")]


@pytest.mark.parametrize("runtime", RUNTIMES)
def test_a_synthetic_yolov8_model_loads_and_finds_the_person_it_always_outputs(tmp_path: Path, runtime: str):
    model = make_model(tmp_path / "person.onnx", [1, 3, SIZE, SIZE], yolov8_output([(160, 160, 50, 100, 0.8)]))
    detector = open_person_detector(settings_for(model, runtime=runtime))
    result = detector.detect(np.zeros((240, 320, 3), dtype=np.uint8))
    assert result.people == 1
    assert result.confidence == pytest.approx(0.8)
    assert result.largest_box == pytest.approx(100 / 240)


@pytest.mark.parametrize("runtime", RUNTIMES)
def test_a_synthetic_transposed_yolov8_model_loads(tmp_path: Path, runtime: str):
    output = np.ascontiguousarray(yolov8_output([(160, 160, 50, 100, 0.8)]).transpose(0, 2, 1))
    detector = open_person_detector(
        settings_for(make_model(tmp_path / "p.onnx", [1, 3, SIZE, SIZE], output), runtime=runtime)
    )
    assert detector.detect(np.zeros((240, 320, 3), dtype=np.uint8)).people == 1


@pytest.mark.parametrize("runtime", RUNTIMES)
def test_a_synthetic_yolox_model_loads_and_decodes_its_raw_head(tmp_path: Path, runtime: str):
    output = yolox_output({12 * 40 + 20: (0.0, 0.0, math.log(10), math.log(20), 0.9, 0.9)})
    model = make_model(tmp_path / "p.onnx", [1, 3, SIZE, SIZE], output)
    detector = open_person_detector(settings_for(model, runtime=runtime, model_format="yolox"))
    result = detector.detect(np.zeros((240, 320, 3), dtype=np.uint8))
    assert result.people == 1
    assert result.largest_box == pytest.approx(160 / 240)


@pytest.mark.parametrize("runtime", RUNTIMES)
def test_a_model_exported_at_640_is_refused_at_load_at_size_320(tmp_path: Path, runtime: str):
    model = make_model(tmp_path / "p.onnx", [1, 3, SIZE, SIZE], np.zeros((1, 84, 8400), dtype=np.float32))
    with pytest.raises(ModelError, match=r"\[1, 84, 8400\].*N = 2100"):
        open_person_detector(settings_for(model, runtime=runtime))


@pytest.mark.skipif("onnxruntime" not in available_runtimes(), reason="no onnxruntime")
def test_onnxruntime_reads_the_input_shape_and_refuses_the_wrong_size(tmp_path: Path):
    model = make_model(tmp_path / "p.onnx", [1, 3, 640, 640], yolov8_output([]))
    with pytest.raises(ModelError, match=r"input is \[1, 3, 640, 640\] but person.size 320 needs \[1, 3, 320, 320\]"):
        open_person_detector(settings_for(model, runtime="onnxruntime"))
    # The same model is right for size 640 as far as its input goes (its output is then the one that is wrong).
    with pytest.raises(ModelError, match="N = 8400"):
        open_person_detector(settings_for(model, runtime="onnxruntime", size=640))


@pytest.mark.skipif("onnxruntime" not in available_runtimes(), reason="no onnxruntime")
def test_a_dynamic_input_is_accepted_by_onnxruntime(tmp_path: Path):
    model = make_model(tmp_path / "p.onnx", ["batch", 3, "height", "width"], yolov8_output([(160, 160, 50, 100, 0.8)]))
    backend = open_backend("onnxruntime", str(model))
    assert backend.input_shape == (None, 3, None, None)
    assert open_person_detector(settings_for(model)).detect(np.zeros((240, 320, 3), np.uint8)).people == 1


@pytest.mark.skipif("onnxruntime" not in available_runtimes(), reason="no onnxruntime")
def test_onnxruntime_session_options_are_two_intra_op_threads_one_inter_op_and_the_cpu(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    import onnxruntime as ort

    seen: dict[str, Any] = {}
    real = ort.InferenceSession

    def spy(path: str, options: Any, providers: list[str]) -> Any:
        seen.update(intra=options.intra_op_num_threads, inter=options.inter_op_num_threads, providers=providers)
        return real(path, options, providers=providers)

    monkeypatch.setattr(ort, "InferenceSession", spy)
    model = make_model(tmp_path / "p.onnx", [1, 3, SIZE, SIZE], yolov8_output([]))
    open_backend("onnxruntime", str(model))
    assert seen == {"intra": 2, "inter": 1, "providers": ["CPUExecutionProvider"]}


@pytest.mark.parametrize("runtime", RUNTIMES)
def test_a_file_that_is_not_a_model_says_which_runtime_could_not_load_it(tmp_path: Path, runtime: str):
    path = tmp_path / "person.onnx"
    path.write_bytes(b"this is not an onnx file")
    name = "onnxruntime" if runtime == "onnxruntime" else "OpenCV"
    with pytest.raises(ModelError, match=f"{name} cannot load the model: "):
        open_person_detector(settings_for(path, runtime=runtime))


def test_opencv_back_end_leaves_the_thread_count_as_it_found_it(tmp_path: Path):
    model = make_model(tmp_path / "p.onnx", [1, 3, SIZE, SIZE], yolov8_output([]))
    backend = open_backend("opencv", str(model))
    assert backend.input_shape is None
    backend.run(blank_blob("yolov8", SIZE))
    assert cv2.getNumThreads() == 1


# --- A real model, when one is supplied ---


@pytest.mark.skipif(not os.environ.get("WALLCAL_PERSON_MODEL"), reason="WALLCAL_PERSON_MODEL names no model file")
def test_a_real_model_loads_and_gives_a_sane_result_for_a_grey_frame():
    settings = settings_for(
        os.environ["WALLCAL_PERSON_MODEL"],
        model_format=os.environ.get("WALLCAL_PERSON_MODEL_FORMAT", "yolov8"),
        size=int(os.environ.get("WALLCAL_PERSON_MODEL_SIZE", "320")),
        runtime="onnxruntime" if "onnxruntime" in available_runtimes() else "opencv",
    )
    detector = open_person_detector(settings)
    result = detector.detect(np.full((240, 320, 3), 128, dtype=np.uint8))
    assert isinstance(result, PersonResult)
    assert 0 <= result.people <= 100
    assert 0.0 <= result.confidence <= 1.0
    assert (result.largest_box is None) == (result.people == 0)
    assert result.largest_box is None or 0.0 <= result.largest_box <= 1.0


def test_the_module_has_no_import_of_onnxruntime_at_the_top():
    source = Path(detector_module.__file__).read_text()
    top_level = [line for line in source.splitlines() if line.startswith(("import ", "from "))]
    assert not any("onnxruntime" in line for line in top_level)
