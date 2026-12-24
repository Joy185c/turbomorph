"""Vehicle detection from a controlled side-view sketch:
a long body shape plus two circular wheels low on the body.

Reference sketch (see scripts/make_sample_sketch.py):
      ____
   __/    \\____
  |              |
  |__O______O____|
"""
import math
from dataclasses import dataclass, field
from typing import List, Optional, Tuple

import cv2
import numpy as np

from recognition.contour_detector import clean_mask, drawing_bbox
from recognition.wheel_detector import Wheel, detect_wheels


@dataclass
class VehicleResult:
    recognized: bool = False
    reason: str = ""                      # why it failed (shown to user)
    confidence: float = 0.0
    bbox: Optional[Tuple[int, int, int, int]] = None      # x, y, w, h
    center: Optional[Tuple[float, float]] = None
    angle_deg: float = 0.0                # body tilt: angle of the wheel axis
    facing: int = 1                       # +1 faces right on screen, -1 faces left
    width: float = 0.0
    height: float = 0.0
    wheels: List[Wheel] = field(default_factory=list)


MIN_INK_AREA = 800


def detect_vehicle(raw_mask) -> VehicleResult:
    mask = clean_mask(raw_mask)
    bbox = drawing_bbox(mask)
    if bbox is None or cv2.countNonZero(mask) < MIN_INK_AREA:
        return VehicleResult(reason="Drawing is too small or empty.")
    x, y, w, h = bbox
    res = VehicleResult(bbox=bbox, center=(x + w / 2, y + h / 2), width=w, height=h)

    if w < 100:
        res.reason = "Drawing is too small. Draw a bigger vehicle."
        return res
    aspect = w / h
    if not (1.4 <= aspect <= 4.5):
        res.reason = f"Body shape should be long and low (width/height was {aspect:.1f})."
        return res

    wheels = detect_wheels(mask, min_radius=max(8, int(0.05 * w)))
    # keep wheels that are not absurdly large compared with the drawing
    wheels = [wl for wl in wheels if 2 * wl.r < 0.5 * w]
    res.wheels = wheels
    if len(wheels) < 2:
        res.reason = f"Found {len(wheels)} wheel(s); draw two clear round wheels."
        return res

    # Pick the best pair: similar radius, roughly level, clearly separated, low in the drawing.
    best, best_score = None, 0.0
    for i in range(len(wheels)):
        for j in range(i + 1, len(wheels)):
            a, b = wheels[i], wheels[j]
            if a.cx > b.cx:
                a, b = b, a
            rr = min(a.r, b.r) / max(a.r, b.r)
            dx, dy = b.cx - a.cx, b.cy - a.cy
            sep = math.hypot(dx, dy)
            tilt = abs(math.degrees(math.atan2(dy, dx)))
            low = ((a.cy + b.cy) / 2 - y) / h          # 0 = top, 1 = bottom
            if rr < 0.6 or sep < 2.2 * max(a.r, b.r) or tilt > 35 or low < 0.5:
                continue
            span = sep / w                            # wheels should span much of the body
            s = 0.3 * rr + 0.25 * (a.score + b.score) / 2 + 0.2 * min(span / 0.55, 1) \
                + 0.15 * (1 - tilt / 35) + 0.1 * min(low, 1)
            if s > best_score:
                best, best_score = (a, b), s
    if best is None:
        res.reason = "Wheels should be similar in size, side by side, near the bottom."
        return res
    a, b = best

    # Body check: ink left after erasing the wheels must be a wide shape above the wheel line.
    body = mask.copy()
    for wl in (a, b):
        cv2.circle(body, (int(wl.cx), int(wl.cy)), int(wl.r * 1.25), 0, -1)
    body_bbox = drawing_bbox(body)
    if body_bbox is None or body_bbox[2] < 1.3 * (b.cx - a.cx) * 0.8:
        res.reason = "No vehicle body found; draw a body shape connecting the wheels."
        return res
    bx, by, bw, bh = body_bbox
    if bh < 0.9 * (a.r + b.r) / 2:
        res.reason = "Vehicle body is too flat."
        return res

    # Facing: the cab (tallest hump) is behind the hood, so the truck faces away from the
    # side where the body reaches highest. This is a heuristic and is documented as such.
    upper = body[: int(min(a.cy, b.cy)), :]
    ys, xs = np.nonzero(upper)
    facing = 1
    if len(xs) > 0:
        top_cut = np.percentile(ys, 30)               # highest 30 % of the ink
        hump_x = xs[ys <= top_cut].mean()
        # hump on the right => cab on the right => truck faces LEFT (-1), else RIGHT (+1)
        facing = -1 if hump_x > (bx + bw / 2) else 1

    res.wheels = [a, b]
    res.angle_deg = math.degrees(math.atan2(b.cy - a.cy, b.cx - a.cx))
    res.facing = facing
    res.confidence = float(np.clip(best_score, 0, 1))
    res.recognized = res.confidence >= 0.55
    res.reason = "Vehicle recognized." if res.recognized else "Low confidence; redraw more clearly."
    return res
