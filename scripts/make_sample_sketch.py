"""The reference vehicle sketch: a side-view truck body with two round wheels.

Used (1) as a printable/on-screen guide for users, (2) as test input for recognition and
(3) to drive the automated end-to-end self-test.   Usage: python scripts/make_sample_sketch.py
"""
import math
import sys
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))


def sample_strokes(facing_right=True, offset=(0, 0), scale=1.0):
    """Return a list of strokes; each stroke is a list of (x, y) points (640x360 design space)."""
    body = [(110, 250), (110, 185), (170, 180), (210, 110), (320, 110), (350, 180), (530, 190), (530, 250)]
    bottom1 = [(110, 250), (150, 250)]
    bottom2 = [(230, 250), (410, 250)]
    bottom3 = [(490, 250), (530, 250)]

    def circle(cx, cy, r):
        return [(cx + r * math.cos(a), cy + r * math.sin(a))
                for a in np.linspace(0, 2 * math.pi + 0.15, 40)]
    strokes = [body, bottom1, bottom2, bottom3, circle(190, 255, 42), circle(450, 255, 42)]
    out = []
    for s in strokes:
        pts = []
        for x, y in s:
            if not facing_right:
                x = 640 - x
            pts.append((x * scale + offset[0], y * scale + offset[1]))
        out.append(pts)
    return out


def sample_sketch(w=640, h=360, facing_right=True):
    """Binary stroke mask of the sample sketch."""
    m = np.zeros((h, w), np.uint8)
    for s in sample_strokes(facing_right):
        cv2.polylines(m, [np.array(s, np.int32).reshape(-1, 1, 2)], False, 255, 5, cv2.LINE_AA)
    return m


if __name__ == "__main__":
    out = Path(__file__).resolve().parent.parent / "assets" / "sample_sketch.png"
    cv2.imwrite(str(out), 255 - sample_sketch())
    print("Wrote", out)
