"""Person detection for the vision service: the "now and then" half of the presence camera (see
docs/presence-sensing-plan.md sections 4.4 to 4.6). The motion detector says something moved; this says whether it was a
person, and how many.

Lifted from the `hw-probe camera` probe (`tools/hw-probe/hw_probe/detector.py`, which keeps its own copy). Only
`wallcal-vision` imports it. numpy and OpenCV are imported at the top because every function needs them; onnxruntime
only inside its back end, so a Pi without it still gets motion, and `person_error` says why. No model is shipped: the
user supplies an ONNX file (the README's "Getting a model") and tells the service which layout it has.

**Two layouts.** `yolov8` (also YOLO11) takes a 1 x 3 x S x S float image, RGB, scaled 0 to 1, with the frame fitted
*centred* in grey 114. Its output is [1, 4 + C, N] (or transposed, [1, N, 4 + C]): per anchor the box centre and size
in model pixels, then one score per class, with no separate objectness. `yolox` (the official YOLOX-Nano export without
`--decode_in_inference`) takes BGR, 0 to 255, *not* normalised, padded at the *top left* with grey 114, and gives the
raw head [1, N, 5 + C]: offsets from a grid and log sizes, which are decoded here as YOLOX's own `demo_postprocess`
does, and a score that is objectness times the class score. Person is class 0 in both. N, the number of anchors, is
fixed by the size: one for each cell of the grids at strides 8, 16 and 32, so 2100 at 320 and 8400 at 640. A model
exported at a different size than `person.size` is caught at load by that count, not by a crash or by silently seeing
nothing.

**What one run does.** The frame is cropped to the bounding box of the watched area (the whole frame when nothing is
masked), fitted to the model's square, run, decoded, thresholded and run through non-maximum suppression. Boxes are
mapped back to frame pixels, and a box whose centre is in an ignored (masked) area is dropped, so a TV showing people
or a poster of a person doesn't count. The answer is a `PersonResult`: how many people, the best person score (even
below the threshold, so a near miss shows), and the height of the tallest one as a share of the frame.

**Failing.** Everything that can go wrong when loading is a `ModelError` whose text is short and suits the report's
`person_error` (no file, no runtime, a model that won't load, an input or output that doesn't fit the format and size),
and so is a run that raises. The back end sits behind the small `Backend` protocol, so tests can pass a fake or a tiny
synthetic ONNX model. A frame is never kept, logged or written: it is reduced to a few numbers and forgotten.
"""

import importlib.util
import math
import os
from dataclasses import dataclass
from functools import lru_cache
from typing import Any, Protocol

import cv2
import numpy as np

from .motion import mask_image
from .protocol import PERSON_FORMATS, PERSON_RUNTIMES, CameraSettings, Polygon

PERSON_CLASS = 0
# Non-maximum suppression: boxes that overlap a better one by more than this are the same person.
NMS_IOU = 0.45
# The grey YOLO models are trained with, around the picture.
PAD_COLOUR = 114
STRIDES = (8, 16, 32)
# The runtimes' thread counts: the service gets a capped share of the CPU, and these keep it off the other cores.
INTRA_OP_THREADS = 2
INTER_OP_THREADS = 1
# The longest piece of a runtime's own error text kept in a message.
MAX_DETAIL = 100


class ModelError(Exception):
    """Person detection can't work, or a run failed. The text is short, for the report's `person_error`."""


@dataclass(frozen=True)
class PersonResult:
    """What one run saw."""

    # The person boxes at or above the minimum confidence, after non-maximum suppression, outside ignored areas.
    people: int
    # The best person score in the run, 0 to 1, even when it is below the minimum. 0 when nothing scored.
    confidence: float
    # The tallest kept box's height as a share of the frame's, 0 to 1. None when `people` is 0.
    largest_box: float | None


# --- Shapes ---


def expected_anchors(size: int) -> int:
    """The number of boxes a YOLO model of this square input size outputs: the cells of its three grids."""
    return sum((size // stride) ** 2 for stride in STRIDES)


def _shape_text(shape: Any) -> str:
    return "[" + ", ".join("?" if dim is None else str(dim) for dim in shape) + "]"


def _size_hint(anchors: int) -> str:
    """For a wrong count of anchors: the input size it belongs to, if there is one."""
    for size in range(32, 1281, 32):
        if expected_anchors(size) == anchors:
            return f", which is what an export made at {size} gives"
    return ""


def _check_anchors(anchors: int, shape: Any, model_format: str, size: int) -> None:
    expected = expected_anchors(size)
    if anchors != expected:
        raise ModelError(
            f"the model's output is {_shape_text(shape)} but a {model_format} model at size {size} needs "
            f"N = {expected}, not {anchors}{_size_hint(anchors)}: export it at {size} or set person.size to match"
        )


def check_input_shape(shape: Any, size: int) -> None:
    """Raises ModelError unless a model's input is [1, 3, size, size]. Dimensions the runtime calls dynamic (None) are
    not checked, since the blob decides them."""
    dims = tuple(shape)
    wanted = (1, 3, size, size)
    fits = len(dims) == 4 and all(dim is None or dim == want for dim, want in zip(dims, wanted, strict=True))
    if not fits:
        raise ModelError(
            f"the model's input is {_shape_text(dims)} but person.size {size} needs [1, 3, {size}, {size}]: "
            f"export it at {size} or set person.size to match"
        )


def _yolov8_rows(output: Any, model_format: str, size: int) -> np.ndarray:
    """A yolov8 output as (4 + C, N), whichever way round it came. Raises ModelError if it doesn't fit."""
    data = np.asarray(output)
    shape = tuple(data.shape)
    if data.ndim != 3 or shape[0] != 1:
        raise ModelError(f"the model's output is {_shape_text(shape)}, not the [1, 4 + classes, N] of a yolov8 model")
    expected = expected_anchors(size)
    if shape[2] == expected and shape[1] >= 5:
        return data[0]
    if shape[1] == expected and shape[2] >= 5:
        return data[0].T
    _check_anchors(shape[2] if shape[1] <= shape[2] else shape[1], shape, model_format, size)
    raise ModelError(f"the model's output is {_shape_text(shape)}, not the [1, 4 + classes, N] of a yolov8 model")


def _yolox_rows(output: Any, size: int) -> np.ndarray:
    data = np.asarray(output)
    shape = tuple(data.shape)
    if data.ndim != 3 or shape[0] != 1 or shape[2] < 6 or shape[2] == expected_anchors(size):
        raise ModelError(f"the model's output is {_shape_text(shape)}, not the [1, N, 5 + classes] of a yolox model")
    _check_anchors(shape[1], shape, "yolox", size)
    return data[0]


def check_output_shape(output: Any, model_format: str, size: int) -> None:
    """Raises ModelError unless a model's output fits the format at this size: the first N anchors rule."""
    decode(output, model_format, size)


# --- Preparing the frame ---


def _fit(frame_bgr: np.ndarray, size: int, rounding: Any) -> tuple[np.ndarray, float]:
    if frame_bgr.ndim == 2:
        frame_bgr = cv2.cvtColor(frame_bgr, cv2.COLOR_GRAY2BGR)
    height, width = frame_bgr.shape[:2]
    scale = min(size / height, size / width)
    new_w = max(1, min(size, rounding(width * scale)))
    new_h = max(1, min(size, rounding(height * scale)))
    return cv2.resize(frame_bgr, (new_w, new_h), interpolation=cv2.INTER_LINEAR), scale


def letterbox_yolov8(frame_bgr: np.ndarray, size: int) -> tuple[np.ndarray, float, tuple[int, int]]:
    """Fits a BGR frame into a size x size square without changing its shape, centred, padded with grey.

    Returns an NCHW float32 RGB blob scaled to 0-1, the scale applied to the frame, and the (pad_x, pad_y) left and top
    padding in pixels, so a point in model pixels is `((x - pad_x) / scale, (y - pad_y) / scale)` in the frame."""
    resized, scale = _fit(frame_bgr, size, round)
    new_h, new_w = resized.shape[:2]
    pad_x = (size - new_w) // 2
    pad_y = (size - new_h) // 2
    canvas = np.full((size, size, 3), PAD_COLOUR, dtype=np.uint8)
    canvas[pad_y : pad_y + new_h, pad_x : pad_x + new_w] = resized
    rgb = canvas[:, :, ::-1]
    blob = np.ascontiguousarray(rgb.transpose(2, 0, 1)[None], dtype=np.float32) / 255.0
    return blob, scale, (pad_x, pad_y)


def letterbox_yolox(frame_bgr: np.ndarray, size: int) -> tuple[np.ndarray, float, tuple[int, int]]:
    """As YOLOX's own `preproc`: the frame at the top left of a grey square, BGR, 0-255 as it is (not normalised).

    Returns an NCHW float32 blob, the scale, and the padding, which is always (0, 0)."""
    resized, scale = _fit(frame_bgr, size, int)
    new_h, new_w = resized.shape[:2]
    canvas = np.full((size, size, 3), PAD_COLOUR, dtype=np.uint8)
    canvas[:new_h, :new_w] = resized
    blob = np.ascontiguousarray(canvas.transpose(2, 0, 1)[None], dtype=np.float32)
    return blob, scale, (0, 0)


def letterbox(frame_bgr: np.ndarray, size: int, model_format: str) -> tuple[np.ndarray, float, tuple[int, int]]:
    """The model's input blob for a frame, the scale and the padding (see the two functions above)."""
    if model_format == "yolox":
        return letterbox_yolox(frame_bgr, size)
    return letterbox_yolov8(frame_bgr, size)


def blank_blob(model_format: str, size: int) -> np.ndarray:
    """A grey blob in the format's own scale, for the warm-up run that checks the output's shape."""
    level = PAD_COLOUR if model_format == "yolox" else PAD_COLOUR / 255.0
    return np.full((1, 3, size, size), level, dtype=np.float32)


# --- Reading the output ---


@lru_cache(maxsize=8)
def _grid(size: int) -> tuple[np.ndarray, np.ndarray]:
    """For YOLOX's raw head: each anchor's grid cell (x, y) and its stride, rows then columns, strides 8, 16, 32."""
    cells: list[np.ndarray] = []
    strides: list[np.ndarray] = []
    for stride in STRIDES:
        count = size // stride
        xv, yv = np.meshgrid(np.arange(count), np.arange(count))
        cells.append(np.stack((xv, yv), 2).reshape(-1, 2))
        strides.append(np.full((count * count, 1), stride))
    return np.concatenate(cells).astype(np.float32), np.concatenate(strides).astype(np.float32)


def decode(output: Any, model_format: str, size: int) -> tuple[np.ndarray, np.ndarray]:
    """Every anchor's person box as (cx, cy, w, h) in model pixels, shape (N, 4), and its person score, shape (N,).

    Raises ModelError if the output doesn't fit the format at this size."""
    if model_format == "yolox":
        data = _yolox_rows(output, size).astype(np.float32)
        cells, strides = _grid(size)
        centre = (data[:, 0:2] + cells) * strides
        # exp of a wild value is infinite; no box is that big, and the clip keeps it a number.
        extent = np.exp(np.clip(data[:, 2:4], -20.0, 10.0)) * strides
        scores = data[:, 4] * data[:, 5 + PERSON_CLASS]
        return np.concatenate((centre, extent), axis=1), scores
    rows = _yolov8_rows(output, model_format, size).astype(np.float32)
    return rows[:4].T, rows[4 + PERSON_CLASS]


def nms(boxes_xywh: np.ndarray, scores: np.ndarray, iou: float = NMS_IOU) -> list[int]:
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


# --- The watched area ---


def watched_box(mask: tuple[Polygon, ...], width: int, height: int) -> tuple[int, int, int, int]:
    """The bounding box (x0, y0, x1, y1), x1 and y1 exclusive, of everything that isn't inside an ignored polygon, in
    pixels of a width x height frame. The whole frame when nothing is masked, and also when everything is."""
    if not mask:
        return 0, 0, width, height
    watched = mask_image(mask, width, height) > 0
    columns = np.nonzero(watched.any(axis=0))[0]
    rows = np.nonzero(watched.any(axis=1))[0]
    if not len(columns) or not len(rows):
        return 0, 0, width, height
    return int(columns[0]), int(rows[0]), int(columns[-1]) + 1, int(rows[-1]) + 1


# --- Back ends ---


class Backend(Protocol):
    """What runs the model: a name, the model's input shape if the runtime says (None if it doesn't), and `run`."""

    runtime: str
    input_shape: tuple[int | None, ...] | None

    def run(self, blob: np.ndarray) -> np.ndarray: ...


def _detail(error: BaseException) -> str:
    text = " ".join(str(error).split()) or type(error).__name__
    return text if len(text) <= MAX_DETAIL else text[: MAX_DETAIL - 3] + "..."


def _dim(value: object) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


class OnnxRuntimeBackend:
    """onnxruntime on the CPU: two threads inside an operator, one across operators."""

    runtime = "onnxruntime"

    def __init__(self, model_path: str) -> None:
        try:
            import onnxruntime as ort
        except ImportError:
            raise ModelError("onnxruntime is not installed (install.sh --vision installs it)") from None
        options = ort.SessionOptions()
        options.intra_op_num_threads = INTRA_OP_THREADS
        options.inter_op_num_threads = INTER_OP_THREADS
        try:
            self._session = ort.InferenceSession(model_path, options, providers=["CPUExecutionProvider"])
            first = self._session.get_inputs()[0]
        except Exception as error:
            raise ModelError(f"onnxruntime cannot load the model: {_detail(error)}") from None
        self._input = first.name
        self.input_shape: tuple[int | None, ...] | None = tuple(_dim(d) for d in first.shape)

    def run(self, blob: np.ndarray) -> np.ndarray:
        return self._session.run(None, {self._input: blob})[0]


class OpenCvBackend:
    """OpenCV's own `cv2.dnn`: no extra package, but slower and fussier about which models it reads."""

    runtime = "opencv"
    input_shape: tuple[int | None, ...] | None = None  # cv2.dnn doesn't say

    def __init__(self, model_path: str) -> None:
        try:
            self._net = cv2.dnn.readNetFromONNX(model_path)
            self._net.setPreferableBackend(cv2.dnn.DNN_BACKEND_OPENCV)
        except cv2.error as error:
            raise ModelError(f"OpenCV cannot load the model: {_detail(error)}") from None

    def run(self, blob: np.ndarray) -> np.ndarray:
        # OpenCV's thread count is global and the motion detector wants one, so it is raised only for this call.
        cv2.setNumThreads(INTRA_OP_THREADS)
        try:
            self._net.setInput(blob)
            return self._net.forward()
        finally:
            cv2.setNumThreads(1)


def open_backend(runtime: str, model_path: str) -> Backend:
    """Opens a model with "onnxruntime" or "opencv". Raises ModelError if the runtime is unknown or not installed, or
    the model won't load."""
    if runtime == "onnxruntime":
        return OnnxRuntimeBackend(model_path)
    if runtime == "opencv":
        return OpenCvBackend(model_path)
    raise ModelError(f"unknown runtime {runtime!r}: use one of {', '.join(PERSON_RUNTIMES)}")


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


# --- The detector ---


class PersonDetector:
    """Looks for people in BGR frames. Not thread safe; one per camera, and `detect` takes about as long as the model
    does (tenths of a second on a Pi), so the caller decides how often."""

    def __init__(
        self,
        backend: Backend,
        model_format: str,
        size: int,
        min_confidence: float,
        mask: tuple[Polygon, ...] = (),
    ) -> None:
        if model_format not in PERSON_FORMATS:
            raise ModelError(f"unknown model format {model_format!r}: use one of {', '.join(PERSON_FORMATS)}")
        self._backend = backend
        self.model_format = model_format
        self.size = size
        self.min_confidence = min_confidence
        self._mask = mask
        self._geometry: dict[tuple[int, int], tuple[tuple[int, int, int, int], np.ndarray | None]] = {}

    def _frame_geometry(self, width: int, height: int) -> tuple[tuple[int, int, int, int], np.ndarray | None]:
        """The crop and the ignored-area image for a frame size, worked out once."""
        known = self._geometry.get((width, height))
        if known is None:
            image = mask_image(self._mask, width, height) if self._mask else None
            known = (watched_box(self._mask, width, height), image)
            self._geometry[(width, height)] = known
        return known

    def warm_up(self) -> None:
        """One run on a blank grey blob, to load the model's weights and check its output fits. Raises ModelError."""
        output = self._run(blank_blob(self.model_format, self.size))
        decode(output, self.model_format, self.size)

    def _run(self, blob: np.ndarray) -> np.ndarray:
        try:
            return self._backend.run(blob)
        except ModelError:
            raise
        except Exception as error:
            raise ModelError(f"the model failed to run: {_detail(error)}") from None

    def detect(self, frame_bgr: np.ndarray) -> PersonResult:
        """The people in a BGR (or grey) frame. Raises ModelError if the model fails or its output doesn't fit."""
        height, width = frame_bgr.shape[:2]
        (x0, y0, x1, y1), ignored = self._frame_geometry(width, height)
        crop = frame_bgr[y0:y1, x0:x1]
        blob, scale, (pad_x, pad_y) = letterbox(crop, self.size, self.model_format)
        boxes, scores = decode(self._run(blob), self.model_format, self.size)
        # Back to frame pixels: undo the padding and the scale, then the crop's offset.
        centre_x = (boxes[:, 0] - pad_x) / scale + x0
        centre_y = (boxes[:, 1] - pad_y) / scale + y0
        inside = (centre_x >= 0) & (centre_x < width) & (centre_y >= 0) & (centre_y < height)
        if ignored is not None:
            column = np.clip(centre_x, 0, width - 1).astype(np.intp)
            row = np.clip(centre_y, 0, height - 1).astype(np.intp)
            inside &= ignored[row, column] > 0
        # The padding and the ignored areas are not part of the room: nothing found there counts, not even as the
        # best score.
        scores = np.where(inside & np.isfinite(scores), scores, 0.0)
        best = float(scores.max()) if len(scores) else 0.0
        chosen = np.nonzero(scores >= self.min_confidence)[0]
        if not len(chosen):
            return PersonResult(0, min(max(best, 0.0), 1.0), None)
        kept = nms(boxes[chosen], scores[chosen])
        tallest = float(boxes[chosen][kept, 3].max()) / scale
        largest = min(max(tallest / height, 0.0), 1.0) if math.isfinite(tallest) else 0.0
        return PersonResult(len(kept), min(max(best, 0.0), 1.0), largest)


def open_person_detector(settings: CameraSettings, open_backend_function: Any = open_backend) -> PersonDetector:
    """Opens the person detector for a camera's settings, and checks that the model fits them.

    Checks, in order, that the file is there and readable, that the runtime is installed and loads it, that the input
    is [1, 3, size, size] (where the runtime says), and then does one warm-up run and checks the output's shape against
    the format and size. Raises ModelError, whose text suits `person_error`, at the first that fails."""
    person = settings.person
    path = person.model
    if not os.path.isfile(path):
        raise ModelError(f"no model at {path}; see 'Getting a model' in the pi-agent README")
    if not os.access(path, os.R_OK):
        raise ModelError(f"no permission to read the model at {path} (wallcal-vision must be able to read it)")
    backend = open_backend_function(person.runtime, path)
    if backend.input_shape is not None:
        check_input_shape(backend.input_shape, person.size)
    detector = PersonDetector(backend, person.model_format, person.size, person.min_confidence, settings.motion.mask)
    detector.warm_up()
    return detector
