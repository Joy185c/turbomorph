"""Wheel detection: finds roughly circular shapes in the drawing mask."""
from dataclasses import dataclass

import cv2
import numpy as np

from recognition.contour_detector import circularity, find_contours


@dataclass
class Wheel:
    cx: float
    cy: float
    r: float
    score: float          # 0..1 how circle-like

    @property
    def center(self):
        return (self.cx, self.cy)


def detect_wheels(mask, min_radius=8, min_circularity=0.62):
    """Circular holes (wheels drawn as rings) and circular filled blobs (scribbled wheels)."""
    contours, hier = find_contours(mask)
    cands = []
    for i, c in enumerate(contours):
        if len(c) < 5 or cv2.contourArea(c) < 3.14 * min_radius ** 2:
            continue
        has_child = any(h[3] == i for h in hier)
        is_hole = hier[i][3] >= 0
        if not is_hole and has_child:
            continue    # outer edge of a ring; its hole will be handled separately
        circ = circularity(c)
        (cx, cy), r = cv2.minEnclosingCircle(c)
        _, (w, h), _ = cv2.fitEllipse(c)
        aspect = min(w, h) / max(w, h) if max(w, h) > 0 else 0
        if circ >= min_circularity and aspect >= 0.7 and r >= min_radius:
            score = float(np.clip(0.6 * min(circ, 1.0) + 0.4 * aspect, 0, 1))
            # A hole is slightly smaller than the stroke's centreline; compensate a little.
            cands.append(Wheel(cx, cy, r + (2.0 if is_hole else 0.0), score))
    # Remove duplicates (same centre).
    cands.sort(key=lambda w: -w.score)
    out = []
    for w in cands:
        if all((w.cx - o.cx) ** 2 + (w.cy - o.cy) ** 2 > (0.6 * max(w.r, o.r)) ** 2 for o in out):
            out.append(w)
    return out
