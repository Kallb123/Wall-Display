import pytest

np = pytest.importorskip("numpy")
pytest.importorskip("cv2")

from hw_probe import detector  # noqa: E402
from hw_probe.detector import (  # noqa: E402
    ModelInfo,
    RuntimeMissing,
    available_runtimes,
    best_person_yolov8,
    letterbox,
    model_info,
    nms,
    open_detector,
)


def test_letterbox_wide_frame():
    frame = np.zeros((480, 640, 3), dtype=np.uint8)
    frame[:, :, 0] = 255  # blue in BGR
    blob, scale, (pad_x, pad_y) = letterbox(frame, 320)
    assert blob.shape == (1, 3, 320, 320)
    assert blob.dtype == np.float32
    assert scale == pytest.approx(0.5)
    assert (pad_x, pad_y) == (0, 40)
    assert blob[0, 2, 160, 160] == pytest.approx(1.0)  # blue is the last RGB channel
    assert blob[0, 0, 160, 160] == 0.0
    assert blob[0, 0, 10, 10] == pytest.approx(114 / 255)  # padding


def test_letterbox_tall_frame():
    blob, scale, (pad_x, pad_y) = letterbox(np.zeros((640, 320, 3), dtype=np.uint8), 256)
    assert blob.shape == (1, 3, 256, 256)
    assert scale == pytest.approx(0.4)
    assert (pad_x, pad_y) == (64, 0)
    assert blob[0, 0, 100, 5] == pytest.approx(114 / 255)
    assert blob[0, 0, 100, 128] == 0.0


def test_letterbox_square_and_upscale():
    blob, scale, pad = letterbox(np.zeros((100, 100, 3), dtype=np.uint8), 320)
    assert scale == pytest.approx(3.2)
    assert pad == (0, 0)
    assert blob.shape == (1, 3, 320, 320)


def test_nms_merges_overlaps_and_keeps_best():
    boxes = np.array([[50, 50, 40, 40], [52, 50, 40, 40], [200, 200, 40, 40]], dtype=np.float32)
    assert nms(boxes, np.array([0.6, 0.9, 0.7])) == [1, 2]
    assert nms(boxes, np.array([0.6, 0.9, 0.7]), iou=0.99) == [1, 2, 0]
    assert nms(np.zeros((0, 4)), np.zeros(0)) == []


def yolo_tensor(detections: list[tuple[float, float, float, float, list[float]]], anchors: int = 10) -> np.ndarray:
    """A [1, 4+C, N] output with C=2 classes (person, other) from (cx, cy, w, h, scores)."""
    out = np.zeros((1, 6, anchors), dtype=np.float32)
    for i, (cx, cy, w, h, scores) in enumerate(detections):
        out[0, :4, i] = (cx, cy, w, h)
        out[0, 4:, i] = scores
    return out


def test_best_person_merges_overlapping_boxes_and_counts_separate_people():
    out = yolo_tensor(
        [
            (100, 100, 60, 120, [0.8, 0.1]),
            (104, 102, 60, 120, [0.7, 0.1]),  # same person
            (250, 100, 50, 110, [0.6, 0.0]),  # another person
            (180, 200, 50, 50, [0.2, 0.0]),  # too weak
        ]
    )
    assert best_person_yolov8(out) == (2, pytest.approx(0.8))


def test_best_person_ignores_other_classes():
    out = yolo_tensor([(100, 100, 60, 120, [0.1, 0.95])])
    count, best = best_person_yolov8(out)
    assert count == 0
    assert best == pytest.approx(0.1)


def test_best_person_transposed_layout_matches():
    out = yolo_tensor([(100, 100, 60, 120, [0.8, 0.1]), (250, 100, 50, 110, [0.6, 0.0])], anchors=2100)
    assert best_person_yolov8(out) == best_person_yolov8(out.transpose(0, 2, 1))
    assert best_person_yolov8(out.transpose(0, 2, 1))[0] == 2


def test_best_person_nothing_and_bad_shapes():
    assert best_person_yolov8(yolo_tensor([])) == (0, 0.0)
    with pytest.raises(ValueError):
        best_person_yolov8(np.zeros((1, 3, 3), dtype=np.float32))
    with pytest.raises(ValueError):
        best_person_yolov8(np.zeros(5, dtype=np.float32))


def test_available_runtimes_lists_known_names_only():
    found = available_runtimes()
    assert set(found) <= {"onnxruntime", "opencv"}
    assert "opencv" in found  # cv2 imported above


def test_available_runtimes_without_either(monkeypatch):
    monkeypatch.setattr(detector.importlib.util, "find_spec", lambda name: None)
    assert available_runtimes() == []


def test_open_detector_unknown_runtime():
    with pytest.raises(RuntimeMissing, match="unknown runtime"):
        open_detector("ncnn", "model.onnx", 320)


def test_open_detector_onnxruntime_missing(monkeypatch):
    monkeypatch.setitem(__import__("sys").modules, "onnxruntime", None)  # makes the import raise ImportError
    with pytest.raises(RuntimeMissing, match="pip install onnxruntime"):
        open_detector("onnxruntime", "model.onnx", 320)


def test_model_info_without_onnxruntime(monkeypatch):
    monkeypatch.setitem(__import__("sys").modules, "onnxruntime", None)
    info = model_info("model.onnx")
    assert info == ModelInfo("model.onnx", "", (None, None, None, None), (None, None, None), None)


def tiny_model(path, dynamic: bool = False) -> str:
    onnx = pytest.importorskip("onnx")
    from onnx import TensorProto, helper

    shape = ["n", 3, "h", "w"] if dynamic else [1, 3, 32, 32]
    node = helper.make_node("Identity", ["images"], ["output0"])
    graph = helper.make_graph(
        [node],
        "tiny",
        [helper.make_tensor_value_info("images", TensorProto.FLOAT, shape)],
        [helper.make_tensor_value_info("output0", TensorProto.FLOAT, shape)],
    )
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 13)])
    model.ir_version = 8
    onnx.save(model, str(path))
    return str(path)


def test_model_info_fixed_and_dynamic(tmp_path):
    pytest.importorskip("onnxruntime")
    fixed = model_info(tiny_model(tmp_path / "fixed.onnx"))
    assert fixed.input_name == "images"
    assert fixed.input_shape == (1, 3, 32, 32)
    assert fixed.fixed_size == 32
    dynamic = model_info(tiny_model(tmp_path / "dyn.onnx", dynamic=True))
    assert dynamic.input_shape == (None, 3, None, None)
    assert dynamic.fixed_size is None


def test_onnxruntime_detector_runs_a_tiny_model(tmp_path):
    pytest.importorskip("onnxruntime")
    path = tiny_model(tmp_path / "fixed.onnx")
    det = open_detector("onnxruntime", path, 32, threads=1)
    assert (det.runtime, det.size) == ("onnxruntime", 32)
    blob, _, _ = letterbox(np.full((24, 48, 3), 50, dtype=np.uint8), 32)
    assert det.run(blob).shape == (1, 3, 32, 32)


def test_opencv_detector_runs_a_tiny_model(tmp_path):
    path = tiny_model(tmp_path / "fixed.onnx")
    try:
        det = open_detector("opencv", path, 32)
    except Exception as error:  # OpenCV builds differ in which operators and IR versions they read
        pytest.skip(f"this OpenCV cannot read the tiny model: {error}")
    blob, _, _ = letterbox(np.full((24, 48, 3), 50, dtype=np.uint8), 32)
    assert det.run(blob).shape == (1, 3, 32, 32)
