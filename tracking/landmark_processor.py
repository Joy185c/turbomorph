"""Landmark processing helpers: normalize, convert to pixels, and extract fingertip positions."""
import numpy as np

INDEX_TIP = 8
THUMB_TIP = 4
WRIST = 0


def landmarks_to_arrays(hand_landmarks, width: int, height: int):
    """Convert a list of 21 MediaPipe landmarks into normalized (21,3) and pixel (21,2) float32 arrays."""
    norm = np.array([[p.x, p.y, p.z] for p in hand_landmarks], dtype=np.float32)
    px = norm[:, :2] * np.array([width, height], dtype=np.float32)
    return norm, px


def get_index_fingertip(px_landmarks: np.ndarray) -> tuple[float, float]:
    return float(px_landmarks[INDEX_TIP, 0]), float(px_landmarks[INDEX_TIP, 1])


def hand_bounding_box(px_landmarks: np.ndarray, pad: int = 12, bounds=None):
    xs, ys = px_landmarks[:, 0], px_landmarks[:, 1]
    x0, y0 = int(xs.min()) - pad, int(ys.min()) - pad
    x1, y1 = int(xs.max()) + pad, int(ys.max()) + pad
    if bounds is not None:
        w, h = bounds
        x0, y0 = max(0, x0), max(0, y0)
        x1, y1 = min(w, x1), min(h, y1)
    return x0, y0, max(0, x1 - x0), max(0, y1 - y0)
