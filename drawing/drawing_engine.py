"""Drawing engine: stores strokes from the fingertip and renders a glowing neon line.

Strokes are lists of (x, y) points in camera-pixel coordinates.
Undo/clear are kept in a simple history so they are always reversible in tests.
"""
import cv2
import numpy as np

import config


def chaikin(points, iterations=2):
    """Corner-cutting smoothing: turns a jagged polyline into a smooth curve."""
    pts = np.asarray(points, dtype=np.float32)
    for _ in range(iterations):
        if len(pts) < 3:
            break
        q = 0.75 * pts[:-1] + 0.25 * pts[1:]
        r = 0.25 * pts[:-1] + 0.75 * pts[1:]
        new = np.empty((len(q) * 2, 2), dtype=np.float32)
        new[0::2], new[1::2] = q, r
        pts = np.vstack([pts[:1], new, pts[-1:]])
    return pts


class DrawingEngine:
    def __init__(self, color_bgr=config.DRAW_COLOR_BGR, thickness=config.DRAW_THICKNESS,
                 min_distance=config.MIN_POINT_DISTANCE):
        self.color = tuple(int(c) for c in color_bgr)
        self.thickness = thickness
        self.min_distance = min_distance          # "sensitivity": larger = smoother but coarser
        self.strokes = []                         # finished strokes
        self.current = []                         # stroke being drawn
        self._undone = []                         # for redo (not exposed in UI yet)
        self.drawing = False

    # ---- stroke control ----
    def begin(self):
        if not self.drawing:
            self.drawing = True
            self.current = []

    def add_point(self, x, y):
        """Add a fingertip point to the active stroke. Ignores tiny jitter."""
        if not self.drawing:
            return False
        if self.current:
            lx, ly = self.current[-1]
            if (x - lx) ** 2 + (y - ly) ** 2 < self.min_distance ** 2:
                return False
        self.current.append((float(x), float(y)))
        return True

    def end(self):
        """Finish the current stroke. Strokes with <2 points are discarded."""
        if self.drawing and len(self.current) >= 2:
            self.strokes.append(self.current)
            self._undone.clear()
        self.current = []
        self.drawing = False

    def undo(self):
        if self.drawing:
            self.end()
        if self.strokes:
            self._undone.append(self.strokes.pop())
            return True
        return False

    def redo(self):
        if self._undone:
            self.strokes.append(self._undone.pop())
            return True
        return False

    def clear(self):
        self.strokes.clear()
        self.current = []
        self._undone.clear()
        self.drawing = False

    @property
    def all_strokes(self):
        return self.strokes + ([self.current] if len(self.current) >= 2 else [])

    @property
    def is_empty(self):
        return not self.all_strokes

    def set_color(self, bgr):
        self.color = tuple(int(c) for c in bgr)

    # ---- rendering ----
    def render_mask(self, shape_hw, thickness=None):
        """Return a clean binary mask (uint8 0/255) of all strokes, used by recognition."""
        h, w = shape_hw
        mask = np.zeros((h, w), np.uint8)
        t = thickness or max(self.thickness, 3)
        for s in self.all_strokes:
            pts = chaikin(s).astype(np.int32).reshape(-1, 1, 2)
            cv2.polylines(mask, [pts], False, 255, t, cv2.LINE_AA)
        return mask

    def render_layer(self, shape_hw, fade=1.0):
        """Return (bgr_glow_layer, alpha) float arrays for compositing. fade 0..1."""
        from drawing.neon_effect import make_glow
        mask = self.render_mask(shape_hw)
        return make_glow(mask, self.color, fade)

    def draw_on(self, frame, fade=1.0):
        """Blend the glowing drawing onto a BGR frame (modifies and returns it)."""
        if self.is_empty or fade <= 0:
            return frame
        from drawing.neon_effect import composite
        return composite(frame, self.render_mask(frame.shape[:2]), self.color, fade)
