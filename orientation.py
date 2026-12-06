"""Whole-page orientation before OCR, grading and annotation coordinates exist."""
import logging
import threading
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image

_session = None
_lock = threading.Lock()
_log = logging.getLogger("uvicorn.error")


def upright_photo(image):
    """Return a new upright RGB image; the caller still owns the input image."""
    global _session
    pixels = np.asarray(image)
    height, width = pixels.shape[:2]
    # Page edges retain headings that a fraction-only center crop can misorient.
    side = min(width, height)
    crops = []
    for position in (0, .5, 1):
        left, top = int((width-side)*position), int((height-side)*position)
        resized = cv2.resize(pixels[top:top+side, left:left+side], (256, 256), interpolation=cv2.INTER_LINEAR)
        crop = resized[16:240, 16:240].astype(np.float32) / 255
        crop = (crop - np.array([.485, .456, .406], np.float32)) / np.array([.229, .224, .225], np.float32)
        crops.append(crop.transpose(2, 0, 1))
    batch = np.ascontiguousarray(crops)
    with _lock:
        if _session is None:
            options = ort.SessionOptions()
            options.intra_op_num_threads = 1
            options.inter_op_num_threads = 1
            options.log_severity_level = 3
            _session = ort.InferenceSession(str(Path(__file__).parent / "models/doc_orientation.onnx"),
                                           options, providers=["CPUExecutionProvider"])
        predictions = _session.run(None, {_session.get_inputs()[0].name: batch})[0]
    scores = predictions.mean(axis=0)
    index = int(np.argmax(scores))
    confidence = float(scores[index])
    agreement = np.count_nonzero(predictions.argmax(axis=1) == index)
    angle = index * 90 if confidence >= .6 and agreement >= 2 else 0
    _log.info("Photo orientation: predicted=%s score=%.4f applied=%s", index*90, confidence, angle)
    # shortcut: uncertain pages keep their EXIF-corrected direction; calibrate on more homework photos.
    rotation = {90: Image.Transpose.ROTATE_90, 180: Image.Transpose.ROTATE_180, 270: Image.Transpose.ROTATE_270}
    return image.transpose(rotation[angle]) if angle else image.copy()
