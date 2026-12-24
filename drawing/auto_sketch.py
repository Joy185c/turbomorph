"""Progressive AR Sketch-to-Vehicle Engine.

Implements the step-by-step interactive workflow:
  1. Draw a rough circle (C or O) -> immediately snaps into an illustrated off-road Auto-Wheel.
  2. Draw a second circle beside it -> snaps into Auto-Wheel #2.
  3. Draw a vehicle body shape over the two wheels -> snaps into a complete truck sketch (with cab,
     window, and lightning bolt) and triggers transformation into the 3D Monster Truck.
"""
import math
import time
from dataclasses import dataclass, field
from typing import List, Optional, Tuple

import cv2
import numpy as np

from drawing.drawing_engine import chaikin
from recognition.vehicle_detector import VehicleResult
from recognition.wheel_detector import Wheel


@dataclass
class SnappedWheel:
    cx: float
    cy: float
    r: float
    created_at: float = field(default_factory=time.time)

    def to_wheel(self) -> Wheel:
        return Wheel(self.cx, self.cy, self.r, 0.95)


def try_detect_circle_stroke(points, min_radius: float = 16.0, max_radius: float = 280.0,
                             require_tight_close: bool = False) -> Optional[SnappedWheel]:
    """Check if a single stroke of (x, y) points forms a circle or almost-closed 'C'/'O' loop."""
    if len(points) < 8:
        return None
    pts = np.asarray(points, dtype=np.float32)
    min_xy = pts.min(axis=0)
    max_xy = pts.max(axis=0)
    w, h = float(max_xy[0] - min_xy[0]), float(max_xy[1] - min_xy[1])
    if w < min_radius * 1.6 or h < min_radius * 1.6:
        return None
    aspect = w / max(h, 1e-3)
    if not (0.48 <= aspect <= 2.05):
        return None

    r_box = (w + h) / 4.0
    if r_box < min_radius or r_box > max_radius:
        return None

    # Path length and start-to-end closure gap
    diffs = pts[1:] - pts[:-1]
    seg_lens = np.hypot(diffs[:, 0], diffs[:, 1])
    path_len = float(seg_lens.sum())
    if path_len < 4.0 * r_box or path_len > 12.5 * r_box:
        return None

    gap = float(np.hypot(pts[-1, 0] - pts[0, 0], pts[-1, 1] - pts[0, 1]))
    max_gap = (0.52 if require_tight_close else 1.40) * r_box
    if gap > max_gap:
        return None

    # Angular sweep around the bounding-box center
    cx = float((min_xy[0] + max_xy[0]) / 2.0)
    cy = float((min_xy[1] + max_xy[1]) / 2.0)
    angles = np.unwrap(np.arctan2(pts[:, 1] - cy, pts[:, 0] - cx))
    sweep_deg = float(abs(np.degrees(angles[-1] - angles[0])))
    min_sweep = 315.0 if require_tight_close else 235.0
    if sweep_deg < min_sweep or sweep_deg > 540.0:
        return None

    # Radial consistency around center
    radii = np.hypot(pts[:, 0] - cx, pts[:, 1] - cy)
    mean_r = float(radii.mean())
    radial_cv = float(radii.std() / max(mean_r, 1.0))
    if radial_cv > 0.34:
        return None

    return SnappedWheel(cx=cx, cy=cy, r=mean_r)


def validate_body_over_wheels(wheels: List[SnappedWheel], body_strokes: List[List[Tuple[float, float]]]) -> Optional[VehicleResult]:
    """Given 2 snapped wheels and 1+ body strokes, check if the strokes form a car/truck body."""
    if len(wheels) < 2 or not body_strokes:
        return None
    w1, w2 = sorted(wheels[:2], key=lambda w: w.cx)
    dx = w2.cx - w1.cx
    dy = w2.cy - w1.cy
    sep = math.hypot(dx, dy)
    avg_r = (w1.r + w2.r) / 2.0
    if sep < 1.3 * avg_r:
        return None

    all_pts = np.vstack([np.asarray(s, dtype=np.float32) for s in body_strokes if len(s) >= 2])
    if len(all_pts) < 6:
        return None

    bx0, by0 = float(all_pts[:, 0].min()), float(all_pts[:, 1].min())
    bx1, by1 = float(all_pts[:, 0].max()), float(all_pts[:, 1].max())
    bw = bx1 - bx0
    bh = by1 - by0
    wheel_top_y = min(w1.cy, w2.cy)

    # Body must span across a good portion of the wheelbase and rise above the wheel centers
    spans_wheels = (bw >= 0.60 * sep) and (bx0 <= w1.cx + 0.5 * w1.r) and (bx1 >= w2.cx - 0.5 * w2.r)
    rises_above = (wheel_top_y - by0) >= 0.65 * avg_r
    if not (spans_wheels and rises_above):
        return None

    # Determine facing direction from where the tallest cab roof sits relative to midpoint
    mid_x = (w1.cx + w2.cx) / 2.0
    top_cut = by0 + 0.35 * max(bh, 1.0)
    roof_pts = all_pts[all_pts[:, 1] <= top_cut]
    facing = 1
    if len(roof_pts) > 0:
        hump_x = float(roof_pts[:, 0].mean())
        # Cab toward left -> hood on right -> faces right (+1); cab toward right -> faces left (-1)
        facing = -1 if (hump_x - mid_x) > 0.12 * sep else 1

    x0 = int(min(bx0, w1.cx - w1.r))
    y0 = int(min(by0, w1.cy - w1.r, w2.cy - w2.r))
    x1 = int(max(bx1, w2.cx + w2.r))
    y1 = int(max(by1, w1.cy + w1.r, w2.cy + w2.r))
    return VehicleResult(
        recognized=True,
        reason="Vehicle assembled from 2 auto-wheels + body!",
        confidence=0.96,
        bbox=(x0, y0, x1 - x0, y1 - y0),
        center=((x0 + x1) / 2.0, (y0 + y1) / 2.0),
        angle_deg=math.degrees(math.atan2(dy, dx)),
        facing=facing,
        width=float(x1 - x0),
        height=float(y1 - y0),
        wheels=[w1.to_wheel(), w2.to_wheel()],
    )


# --------------------------------------------------------------------------- Visual Sketch Renderer
INK_DARK = (24, 26, 30)       # Bold marker ink BGR
INK_HALO = (242, 246, 250)    # Subtle contrast halo so dark ink pops on dark tables too


def _ink_line(img, p1, p2, thickness: int):
    cv2.line(img, p1, p2, INK_HALO, thickness + 3, cv2.LINE_AA)
    cv2.line(img, p1, p2, INK_DARK, thickness, cv2.LINE_AA)


def _ink_poly(img, pts, closed: bool, thickness: int):
    arr = np.asarray(pts, dtype=np.int32).reshape(-1, 1, 2)
    cv2.polylines(img, [arr], closed, INK_HALO, thickness + 3, cv2.LINE_AA)
    cv2.polylines(img, [arr], closed, INK_DARK, thickness, cv2.LINE_AA)


def _ink_circle(img, center, radius: int, thickness: int):
    cv2.circle(img, center, radius, INK_HALO, thickness + 3, cv2.LINE_AA)
    cv2.circle(img, center, radius, INK_DARK, thickness, cv2.LINE_AA)


def draw_snapped_wheel(img: np.ndarray, wheel: SnappedWheel, now: Optional[float] = None, fade: float = 1.0):
    """Draw the illustrated off-road Monster Truck wheel (outer tire, tread ticks, rim, 5 spokes)."""
    if fade <= 0.02:
        return
    now = time.time() if now is None else now
    age = max(0.0, now - wheel.created_at)
    # Pop-in elastic spring bounce over the first 0.24s
    bounce = 1.0 + (0.24 * math.exp(-13.0 * age) * math.cos(24.0 * age) if age < 0.35 else 0.0)
    r = max(10, int(round(wheel.r * bounce)))
    cx, cy = int(round(wheel.cx)), int(round(wheel.cy))
    t = max(2, min(6, int(round(r * 0.095))))
    t_thin = max(2, t - 1)

    target = img if fade >= 0.99 else img.copy()
    _ink_circle(target, (cx, cy), r, t)
    r_rim = max(6, int(round(r * 0.62)))
    r_hub = max(3, int(round(r * 0.17)))
    _ink_circle(target, (cx, cy), r_rim, t_thin)
    _ink_circle(target, (cx, cy), r_hub, t_thin)

    # 10 chunky tire tread notches around outer tire
    for k in range(10):
        ang = 2.0 * math.pi * k / 10.0 + 0.15
        ca, sa = math.cos(ang), math.sin(ang)
        p_out = (int(round(cx + r * 0.97 * ca)), int(round(cy + r * 0.97 * sa)))
        p_in = (int(round(cx + r * 0.81 * ca)), int(round(cy + r * 0.81 * sa)))
        cv2.line(target, p_out, p_in, INK_DARK, t_thin, cv2.LINE_AA)

    # 5 wheel spokes
    rot0 = -math.pi / 2.0 + (0.35 * math.exp(-10.0 * age) if age < 0.35 else 0.0)
    for k in range(5):
        ang = rot0 + 2.0 * math.pi * k / 5.0
        ca, sa = math.cos(ang), math.sin(ang)
        p0 = (int(round(cx + r_hub * ca)), int(round(cy + r_hub * sa)))
        p1 = (int(round(cx + r_rim * ca)), int(round(cy + r_rim * sa)))
        cv2.line(target, p0, p1, INK_DARK, t_thin, cv2.LINE_AA)

    if fade < 0.99:
        cv2.addWeighted(target, fade, img, 1.0 - fade, 0.0, dst=img)


def draw_snapped_truck_outline(img: np.ndarray, wheels: List[SnappedWheel], facing: int = 1, fade: float = 1.0):
    """Draw the crisp completed Monster Truck line-art over the 2 wheels (cab, window, lightning bolt)."""
    if len(wheels) < 2 or fade <= 0.02:
        return
    w1, w2 = sorted(wheels[:2], key=lambda w: w.cx)
    sep = max(40.0, math.hypot(w2.cx - w1.cx, w2.cy - w1.cy))
    r = (w1.r + w2.r) / 2.0
    mid_x = (w1.cx + w2.cx) / 2.0
    base_y = (w1.cy + w2.cy) / 2.0 - 0.82 * r
    t = max(3, min(6, int(round(r * 0.095))))

    def pt(nx: float, ny: float) -> Tuple[int, int]:
        # nx in units of wheelbase around mid_x (flipped if facing left); ny upward from base_y
        sx = nx * facing
        return (int(round(mid_x + sx * sep)), int(round(base_y - ny * sep)))

    target = img if fade >= 0.99 else img.copy()

    # Main pickup silhouette (rear bed -> cab roof -> windshield -> front hood -> grille -> sill)
    body_poly = [
        pt(-0.68, -0.05),
        pt(-0.68, 0.24),
        pt(-0.36, 0.26),
        pt(-0.32, 0.68),
        pt(0.12, 0.68),
        pt(0.28, 0.30),
        pt(0.66, 0.26),
        pt(0.68, 0.06),
        pt(0.66, -0.04),
        pt(-0.68, -0.05),
    ]
    _ink_poly(target, body_poly, True, t)

    # Cab window frame + vertical pillar
    win_poly = [pt(-0.25, 0.32), pt(-0.23, 0.60), pt(0.08, 0.60), pt(0.20, 0.33)]
    _ink_poly(target, win_poly, True, max(2, t - 1))
    _ink_line(target, pt(-0.08, 0.325), pt(-0.08, 0.60), max(2, t - 1))

    # Door lightning bolt emblem
    bolt = [pt(-0.10, 0.07), pt(0.04, 0.20), pt(-0.01, 0.20), pt(0.08, 0.27)]
    _ink_poly(target, bolt, False, max(2, t - 1))

    if fade < 0.99:
        cv2.addWeighted(target, fade, img, 1.0 - fade, 0.0, dst=img)


def draw_fingertip_spark(img: np.ndarray, xy: Tuple[float, float], drawing: bool = True):
    """Warm golden spark fingertip indicator matching the reference tabletop drawing look."""
    cx, cy = int(round(xy[0])), int(round(xy[1]))
    h, w = img.shape[:2]
    if not (0 <= cx < w and 0 <= cy < h):
        return
    r_glow = 18 if drawing else 12
    x0, y0 = max(0, cx - r_glow), max(0, cy - r_glow)
    x1, y1 = min(w, cx + r_glow + 1), min(h, cy + r_glow + 1)
    roi = img[y0:y1, x0:x1].astype(np.float32)
    yy, xx = np.mgrid[y0:y1, x0:x1].astype(np.float32)
    dist = np.hypot(xx - cx, yy - cy) / max(r_glow, 1)
    falloff = np.clip(1.0 - dist, 0.0, 1.0) ** 2.1
    gold_bgr = np.array([70.0, 195.0, 255.0], dtype=np.float32)
    roi += falloff[..., None] * gold_bgr * (0.95 if drawing else 0.55)
    img[y0:y1, x0:x1] = np.clip(roi, 0, 255).astype(np.uint8)
    cv2.circle(img, (cx, cy), 4 if drawing else 3, (230, 250, 255), -1, cv2.LINE_AA)


class AutoSketchSession:
    """Manages progressive auto-wheels + body strokes before 3D transformation."""

    def __init__(self):
        self.wheels: List[SnappedWheel] = []
        self.history_stack: List[str] = []  # "wheel" or "stroke" for clean Undo
        self.snapped_preview: Optional[VehicleResult] = None
        self.snapped_until: float = 0.0
        self.cooldown_until: float = 0.0
        self._still_since: Optional[float] = None
        self._still_anchor: Optional[Tuple[float, float]] = None

    def clear(self):
        self.wheels.clear()
        self.history_stack.clear()
        self.snapped_preview = None
        self.snapped_until = 0.0
        self._still_since = None
        self._still_anchor = None

    def undo(self, engine) -> bool:
        if self.history_stack:
            last = self.history_stack.pop()
            if last == "wheel" and self.wheels:
                self.wheels.pop()
                return True
            if last == "stroke":
                return engine.undo()
        if self.wheels:
            self.wheels.pop()
            return True
        return engine.undo()

    @property
    def step_hint(self) -> str:
        n = len(self.wheels)
        if n == 0:
            return "Step 1/3: Draw a circle on the table to create Wheel 1"
        if n == 1:
            return "Step 2/3: Wheel 1 ready! Draw a 2nd circle beside it"
        return "Step 3/3: 2 Wheels locked! Draw a car body above them"

    def check_live_stroke_autosnap(self, current_stroke: List[Tuple[float, float]], now: Optional[float] = None) -> bool:
        """While air-drawing with an index finger, auto-finish a circle when closed or paused 0.4s."""
        now = time.time() if now is None else now
        if len(self.wheels) >= 2 or len(current_stroke) < 12:
            if len(self.wheels) >= 2 and len(current_stroke) >= 12:
                # For the body stroke in air-drawing: if fingertip holds still for 0.55s, finish stroke!
                pt = current_stroke[-1]
                if self._still_anchor is None or math.hypot(pt[0] - self._still_anchor[0], pt[1] - self._still_anchor[1]) > 10.0:
                    self._still_anchor = pt
                    self._still_since = now
                elif self._still_since is not None and (now - self._still_since) >= 0.55:
                    self._still_since = None
                    return True
            return False

        # Tight loop closure -> instant snap into wheel!
        cand = try_detect_circle_stroke(current_stroke, require_tight_close=True)
        if cand is not None and self._non_overlapping(cand):
            self._still_since = None
            return True

        # Or user paused finger for 0.42s after drawing a 'C' circle
        pt = current_stroke[-1]
        if self._still_anchor is None or math.hypot(pt[0] - self._still_anchor[0], pt[1] - self._still_anchor[1]) > 10.0:
            self._still_anchor = pt
            self._still_since = now
        elif self._still_since is not None and (now - self._still_since) >= 0.42:
            cand2 = try_detect_circle_stroke(current_stroke, require_tight_close=False)
            if cand2 is not None and self._non_overlapping(cand2):
                self._still_since = None
                return True
        return False

    def _non_overlapping(self, w: SnappedWheel) -> bool:
        for other in self.wheels:
            if math.hypot(w.cx - other.cx, w.cy - other.cy) < 1.15 * max(w.r, other.r):
                return False
            if min(w.r, other.r) / max(w.r, other.r) < 0.42:
                return False
        return True

    def on_stroke_finished(self, engine, now: Optional[float] = None) -> Tuple[str, Optional[object]]:
        """Inspect the latest finished stroke in `engine.strokes`.

        Returns:
          ("wheel_snapped", SnappedWheel)
          ("vehicle_ready", VehicleResult)
          ("stroke_kept", None)
        """
        now = time.time() if now is None else now
        self._still_since = None
        self._still_anchor = None
        if not engine.strokes:
            return ("stroke_kept", None)

        latest = engine.strokes[-1]
        if len(self.wheels) < 2:
            cand = try_detect_circle_stroke(latest, require_tight_close=False)
            if cand is not None and self._non_overlapping(cand):
                engine.strokes.pop()  # Replace rough circle stroke with crisp SnappedWheel!
                cand.created_at = now
                self.wheels.append(cand)
                self.history_stack.append("wheel")
                self.cooldown_until = now + 0.38
                return ("wheel_snapped", cand)

        self.history_stack.append("stroke")
        if len(self.wheels) >= 2:
            veh = validate_body_over_wheels(self.wheels, engine.strokes)
            if veh is not None:
                self.snapped_preview = veh
                self.snapped_until = now + 0.55
                self.cooldown_until = now + 1.0
                return ("vehicle_ready", veh)

        return ("stroke_kept", None)

    def render_overlay(self, frame: np.ndarray, engine, fade: float = 1.0) -> np.ndarray:
        """Render active ink strokes, snapped Auto-Wheels, or the snapped full truck outline."""
        if fade <= 0.02:
            return frame
        now = time.time()

        # If we just locked the full vehicle, draw the crisp complete truck line-art!
        if self.snapped_preview is not None:
            draw_snapped_truck_outline(frame, self.wheels, facing=self.snapped_preview.facing, fade=fade)
            for w in self.wheels:
                draw_snapped_wheel(frame, w, now=now, fade=fade)
            return frame

        # Draw raw in-progress / body strokes in bold marker ink (+ electric blue or selected tint)
        for s in engine.all_strokes:
            if len(s) >= 2:
                pts = chaikin(s, 2)
                _ink_poly(frame, pts, False, max(3, engine.thickness))

        # Draw all locked Auto-Wheels
        for w in self.wheels:
            draw_snapped_wheel(frame, w, now=now, fade=fade)
        return frame
