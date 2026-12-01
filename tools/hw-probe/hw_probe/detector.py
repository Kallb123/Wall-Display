"""Person-detector helpers for the camera probe, written to be lifted into the Pi agent.

PR P.9 lifts this into `wallcal_agent/vision/`, so it imports nothing from `hw_probe`: numpy and OpenCV at the top,
onnxruntime only inside the functions that need it (it is not an apt package, and the probe works without it).

What is here: letterboxing a frame to the model's square input, reading a YOLOv8-style output (the person class only,
with a simple non-maximum suppression), a small `Detector` interface with an onnxruntime and an OpenCV DNN back end, and
a look at a model's input and output shapes. No model is shipped or downloaded; see docs/presence-sensing-plan.md
section 4.5 for the choices and their licences.
"""

from __future__ import annotations

import importlib.util
from dataclasses import dataclass
from typing import Protocol

import cv2
import numpy as np

RUNTIMES = ("onnxruntime", "opencv")
PERSON_CLASS = 0
PERSON_THRESHOLD = 0.45
PAD_COLOUR = 114  # the grey YOLO exports are trained with

ONNXRUNTIME_HINT = (
    "onnxruntime is not installed. On a Raspberry Pi: python3 -m venv --system-site-packages ~/hwp-venv && "
    "~/hwp-venv/bin/pip install onnxruntime, then run hw-probe with ~/hwp-venv/bin/python."
)
OPENCV_HINT = "OpenCV is not installed: sudo apt install python3-opencv python3-numpy"


class RuntimeMissing(Exception):
    """The runtime asked for is not installed (or not known). The message says how to get it."""


@dataclass(frozen=True)
class ModelInfo:
    path: str
    input_name: str
    input_shape: tuple[int | None, ...]  # None for dynamic dims
    output_shape: tuple[int | None, ...]
    fixed_size: int | None  # square side when the H/W dims are fixed and equal, else None


class Detector(Protocol):
    runtime: str
    size: int

    def run(self, blob: np.ndarray) -> np.ndarray: ...


def letterbox(frame_bgr: np.ndarray, size: int) -> tuple[np.ndarray, float, tuple[int, int]]:
    """Fit a BGR frame into a size x size square without changing its shape, padding with grey.

    Returns an NCHW float32 RGB blob scaled to 0-1, the scale applied to the frame, and the (pad_x, pad_y) left and top
    padding in pixels, so a box in model pixels is `((x - pad_x) / scale, (y - pad_y) / scale)` in the frame.
    """
    if frame_bgr.ndim == 2:
        frame_bgr = cv2.cvtColor(frame_bgr, cv2.COLOR_GRAY2BGR)
    height, width = frame_bgr.shape[:2]
    scale = min(size / height, size / width)
    new_w = max(1, min(size, round(width * scale)))
    new_h = max(1, min(size, round(height * scale)))
    resized = cv2.resize(frame_bgr, (new_w, new_h), interpolation=cv2.INTER_LINEAR)
    pad_x = (size - new_w) // 2
    pad_y = (size - new_h) // 2
    canvas = np.full((size, size, 3), PAD_COLOUR, dtype=np.uint8)
    canvas[pad_y : pad_y + new_h, pad_x : pad_x + new_w] = resized
    rgb = canvas[:, :, ::-1]
    blob = np.ascontiguousarray(rgb.transpose(2, 0, 1)[None], dtype=np.float32) / 255.0
    return blob, scale, (pad_x, pad_y)


def nms(boxes_xywh: np.ndarray, scores: np.ndarray, iou: float = 0.45) -> list[int]:
    """Greedy non-maximum suppression over centre-format boxes. Returns the indices kept, best score first."""
    boxes = np.asarray(boxes_xywh, dtype=np.float32).reshape(-1, 4)
    scores = np.asarray(scores, dtype=np.float32).reshape(-1)
    if len(scores) == 0:
        return []
    x1 = boxes[:, 0] - boxes[:, 2] / 2
    y1 = boxes[:, 1] - boxes[:, 3] / 2
    x2 = boxes[:, 0] + boxes[:, 2] / 2
    y2 = boxes[:, 1] + boxes[:, 3] / 2
    areas = np.maximum(boxes[:, 2], 0) * np.maximum(boxes[:, 3], 0)
    order = np.argsort(-scores, kind="stable")
    keep: list[int] = []
    while len(order):
        best = int(order[0])
        keep.append(best)
        rest = order[1:]
        if not len(rest):
            break
        inter_w = np.maximum(0.0, np.minimum(x2[best], x2[rest]) - np.maximum(x1[best], x1[rest]))
        inter_h = np.maximum(0.0, np.minimum(y2[best], y2[rest]) - np.maximum(y1[best], y1[rest]))
        inter = inter_w * inter_h
        union = areas[best] + areas[rest] - inter
        overlap = np.where(union > 0, inter / np.maximum(union, 1e-9), 0.0)
        order = rest[overlap <= iou]
    return keep


def best_person_yolov8(output: np.ndarray) -> tuple[int, float]:
    """Read a YOLOv8 output of [1, 4+C, N] (or transposed [1, N, 4+C]): (people above 0.45 after NMS, best score).

    Rows are cx, cy, w, h then one score per class, with no separate objectness. The person is class 0. The best score
    is the highest person score in the output, even when it is below the threshold, so a near miss shows in the report.
    """
    data = np.asarray(output)
    if data.ndim == 3:
        data = data[0]
    if data.ndim != 2 or min(data.shape) < 5:
        raise ValueError(f"not a YOLOv8-style output: shape {tuple(np.asarray(output).shape)}")
    if data.shape[0] > data.shape[1]:  # [N, 4+C]
        data = data.T
    if data.shape[1] == 0:
        return 0, 0.0
    scores = data[4 + PERSON_CLASS].astype(np.float32)
    best = float(scores.max())
    chosen = np.nonzero(scores >= PERSON_THRESHOLD)[0]
    if not len(chosen):
        return 0, best
    boxes = data[:4, chosen].T
    return len(nms(boxes, scores[chosen])), best


def available_runtimes() -> list[str]:
    """Which of the runtimes can be imported here, in the order onnxruntime, opencv."""
    found = []
    for runtime, module in (("onnxruntime", "onnxruntime"), ("opencv", "cv2")):
        try:
            if importlib.util.find_spec(module) is not None:
                found.append(runtime)
        except (ImportError, ValueError):
            pass
    return found


class OnnxRuntimeDetector:
    runtime = "onnxruntime"

    def __init__(self, model_path: str, size: int, threads: int = 2) -> None:
        try:
            import onnxruntime as ort
        except ImportError as error:
            raise RuntimeMissing(ONNXRUNTIME_HINT) from error
        options = ort.SessionOptions()
        options.intra_op_num_threads = threads
        options.inter_op_num_threads = 1
        self.size = size
        self._session = ort.InferenceSession(model_path, options, providers=["CPUExecutionProvider"])
        self._input = self._session.get_inputs()[0].name

    def run(self, blob: np.ndarray) -> np.ndarray:
        return self._session.run(None, {self._input: blob})[0]


class OpenCvDetector:
    runtime = "opencv"

    def __init__(self, model_path: str, size: int, threads: int = 2) -> None:
        self.size = size
        self._net = cv2.dnn.readNetFromONNX(model_path)
        self._net.setPreferableBackend(cv2.dnn.DNN_BACKEND_OPENCV)
        # This is OpenCV's global thread count, not this detector's: it also affects the motion detector's calls.
        cv2.setNumThreads(threads)

    def run(self, blob: np.ndarray) -> np.ndarray:
        self._net.setInput(blob)
        return self._net.forward()


def open_detector(runtime: str, model_path: str, size: int, threads: int = 2) -> Detector:
    """Open a model with "onnxruntime" or "opencv". Raises RuntimeMissing if the runtime is unknown or not installed."""
    if runtime == "onnxruntime":
        return OnnxRuntimeDetector(model_path, size, threads)
    if runtime == "opencv":
        return OpenCvDetector(model_path, size, threads)
    raise RuntimeMissing(f"unknown runtime {runtime!r}: use one of {', '.join(RUNTIMES)}")


def _dim(value: object) -> int | None:
    return value if isinstance(value, int) and value > 0 else None


def model_info(model_path: str) -> ModelInfo:
    """The model's input name and shapes, read with onnxruntime if it is installed, else all unknown (None)."""
    try:
        import onnxruntime as ort
    except ImportError:
        return ModelInfo(model_path, "", (None, None, None, None), (None, None, None), None)
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    session = ort.InferenceSession(model_path, options, providers=["CPUExecutionProvider"])
    first = session.get_inputs()[0]
    input_shape = tuple(_dim(d) for d in first.shape)
    output_shape = tuple(_dim(d) for d in session.get_outputs()[0].shape)
    fixed = None
    if len(input_shape) == 4 and input_shape[2] is not None and input_shape[2] == input_shape[3]:
        fixed = input_shape[2]
    return ModelInfo(model_path, first.name, input_shape, output_shape, fixed)
