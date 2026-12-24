"""Geometric validation rules for side-view vehicle sketches."""
import math
from typing import Tuple

from recognition.wheel_detector import Wheel


def is_valid_body_aspect(width: float, height: float, min_ratio: float = 1.4, max_ratio: float = 4.5) -> bool:
    if height <= 0 or width < 100:
        return False
    ratio = width / height
    return min_ratio <= ratio <= max_ratio


def validate_wheel_pair(a: Wheel, b: Wheel, bbox: Tuple[int, int, int, int]) -> tuple[bool, float]:
    """Validate whether two detected circles form plausible front/rear side-view wheels."""
    x, y, w, h = bbox
    if a.cx > b.cx:
        a, b = b, a
    rr = min(a.r, b.r) / max(a.r, b.r)
    dx, dy = b.cx - a.cx, b.cy - a.cy
    sep = math.hypot(dx, dy)
    tilt = abs(math.degrees(math.atan2(dy, dx)))
    low = ((a.cy + b.cy) / 2 - y) / max(h, 1)
    if rr < 0.6 or sep < 2.2 * max(a.r, b.r) or tilt > 35 or low < 0.5:
        return False, 0.0
    span = sep / max(w, 1)
    score = (
        0.30 * rr
        + 0.25 * (a.score + b.score) / 2
        + 0.20 * min(span / 0.55, 1.0)
        + 0.15 * (1.0 - tilt / 35.0)
        + 0.10 * min(low, 1.0)
    )
    return True, float(score)
