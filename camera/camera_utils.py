"""Image conversion and frame geometry utilities for camera frames."""
import cv2
import numpy as np


def bgr_to_rgb(frame: np.ndarray) -> np.ndarray:
    return cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)


def normalized_to_pixel(nx: float, ny: float, width: int, height: int) -> tuple[float, float]:
    """Convert normalized [0..1] MediaPipe coordinates to image pixel coordinates."""
    return float(nx * width), float(ny * height)


def pixel_to_normalized(px: float, py: float, width: int, height: int) -> tuple[float, float]:
    """Convert image pixel coordinates to normalized [0..1] coordinates."""
    return float(px / max(width, 1)), float(py / max(height, 1))


def resize_keep_aspect(frame: np.ndarray, max_width: int, max_height: int) -> np.ndarray:
    h, w = frame.shape[:2]
    scale = min(max_width / max(w, 1), max_height / max(h, 1))
    if abs(scale - 1.0) < 1e-3:
        return frame
    return cv2.resize(frame, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
