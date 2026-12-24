"""Real-time visual obstacle detector for the AR Monster Truck.

Projects a look-ahead zone directly in front of the truck's front bumper onto the raw camera frame
and compares its CIE-LAB colour and edge structure against the surrounding tabletop surface.
"""
import math
from dataclasses import dataclass
from typing import Optional, Tuple

import cv2
import numpy as np


@dataclass
class ObstacleStatus:
    blocked: bool = False
    score: float = 0.0
    roi_px: Optional[Tuple[int, int, int, int]] = None  # (x0, y0, x1, y1)
    suggest_side: str = "right"                         # "left" or "right" clearer detour side
    suggestion_text: str = ""                           # User-facing driving advice


class ObstacleDetector:
    def __init__(self, confirm_frames: int = 3, clear_frames: int = 5):
        self.confirm_frames = confirm_frames
        self.clear_frames = clear_frames
        self.enabled = True
        self._ref_lab: Optional[np.ndarray] = None
        self._ref_grad: float = 10.0
        self._hit_streak = 0
        self._clear_streak = 0
        self.status = ObstacleStatus()

    def reset(self) -> None:
        self._ref_lab = None
        self._ref_grad = 10.0
        self._hit_streak = 0
        self._clear_streak = 0
        self.status = ObstacleStatus()

    @staticmethod
    def _patch_features(bgr_patch: np.ndarray, valid_mask: Optional[np.ndarray] = None):
        lab = cv2.cvtColor(bgr_patch, cv2.COLOR_BGR2LAB).astype(np.float32)
        gray = cv2.cvtColor(bgr_patch, cv2.COLOR_BGR2GRAY)
        gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
        gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
        grad = cv2.magnitude(gx, gy)
        if valid_mask is not None:
            pts = valid_mask > 0
            if np.count_nonzero(pts) < 40:
                return None, None, None
            med_lab = np.median(lab[pts], axis=0)
            std_l = float(np.std(lab[pts, 0]))
            mean_grad = float(np.mean(grad[pts]))
            return med_lab, std_l, mean_grad
        med_lab = np.median(lab.reshape(-1, 3), axis=0)
        std_l = float(np.std(lab[..., 0]))
        mean_grad = float(np.mean(grad))
        return med_lab, std_l, mean_grad

    def calibrate_from_frame(self, raw_frame: np.ndarray, ar, ctrl) -> None:
        """Sample clean tabletop texture around the spawned truck as the surface baseline."""
        if raw_frame is None or ar is None or ctrl is None:
            return
        h, w = raw_frame.shape[:2]
        samples_lab = []
        samples_grad = []
        s = ctrl.scale
        for ang_deg in range(0, 360, 45):
            r = math.radians(ang_deg)
            wx = ctrl.x + math.cos(r) * (3.8 * s)
            wy = ctrl.y + math.sin(r) * (3.8 * s)
            px, py = ar.table_to_pixel(wx, wy, 0.0)
            ix, iy = int(px), int(py)
            pad = 22
            if pad <= ix < w - pad and pad <= iy < h - pad:
                patch = raw_frame[iy - pad : iy + pad, ix - pad : ix + pad]
                med_lab, std_l, mgrad = self._patch_features(patch)
                # Skip high-contrast ArUco marker patches when learning tabletop colour
                if std_l is not None and std_l < 42.0:
                    samples_lab.append(med_lab)
                    samples_grad.append(mgrad)
        if samples_lab:
            self._ref_lab = np.median(np.stack(samples_lab, axis=0), axis=0)
            self._ref_grad = float(np.median(samples_grad))

    def _zone_roi(self, frame_shape, ar, ctrl, dist_range=(2.55, 4.75),
                  lat_range=(-1.15, 1.15)) -> Optional[Tuple[int, int, int, int]]:
        h, w = frame_shape[:2]
        rad = math.radians(ctrl.heading)
        fx, fy = -math.sin(rad), math.cos(rad)
        rx, ry = math.cos(rad), math.sin(rad)
        s = ctrl.scale
        pts = []
        for dist_u in dist_range:
            for lat_u in lat_range:
                for z_u in (0.0, 1.1):
                    wx = ctrl.x + fx * (dist_u * s) + rx * (lat_u * s)
                    wy = ctrl.y + fy * (dist_u * s) + ry * (lat_u * s)
                    pts.append(ar.table_to_pixel(wx, wy, z_u * s))
        xs = [p[0] for p in pts]
        ys = [p[1] for p in pts]
        x0, x1 = max(0, int(min(xs))), min(w, int(max(xs)))
        y0, y1 = max(0, int(min(ys))), min(h, int(max(ys)))
        if (x1 - x0) < 14 or (y1 - y0) < 14:
            return None
        return (x0, y0, x1, y1)

    def _bumper_roi(self, frame_shape, ar, ctrl, direction: int = 1) -> Optional[Tuple[int, int, int, int]]:
        return self._zone_roi(frame_shape, ar, ctrl, (2.55, 4.75), (-1.15, 1.15))

    def _flank_score(self, raw_frame: np.ndarray, ar, ctrl, lat_range) -> float:
        if self._ref_lab is None:
            return 0.0
        r = self._zone_roi(raw_frame.shape, ar, ctrl, (2.0, 4.8), lat_range)
        if r is None:
            return 0.5
        med_lab, std_l, mgrad = self._patch_features(raw_frame[r[1]:r[3], r[0]:r[2]])
        if med_lab is None:
            return 0.5
        delta_e = float(np.linalg.norm(med_lab - self._ref_lab))
        edge_excess = max(0.0, mgrad - self._ref_grad)
        return 0.65 * (delta_e / 24.0) + 0.35 * (edge_excess / 20.0)

    def update(self, raw_frame: np.ndarray, ar, ctrl, hand_landmarks_px=None,
               ignore_hand: bool = False) -> ObstacleStatus:
        if not self.enabled or raw_frame is None or ar is None or ctrl is None:
            self.status = ObstacleStatus(False, 0.0, None)
            return self.status

        if self._ref_lab is None:
            self.calibrate_from_frame(raw_frame, ar, ctrl)

        roi_rect = self._bumper_roi(raw_frame.shape, ar, ctrl, direction=1)
        if roi_rect is None:
            self.status = ObstacleStatus(False, 0.0, None)
            return self.status

        x0, y0, x1, y1 = roi_rect
        patch = raw_frame[y0:y1, x0:x1]

        valid_mask = None
        hand_overlaps_roi = False
        if hand_landmarks_px is not None:
            hull = cv2.convexHull(hand_landmarks_px.astype(np.int32))
            full_hand = np.zeros(raw_frame.shape[:2], dtype=np.uint8)
            cv2.fillConvexPoly(full_hand, hull, 255)
            full_hand = cv2.dilate(full_hand, np.ones((15, 15), np.uint8))
            roi_hand = full_hand[y0:y1, x0:x1]
            overlap_frac = float(np.count_nonzero(roi_hand)) / max(roi_hand.size, 1)
            if ignore_hand:
                valid_mask = cv2.bitwise_not(roi_hand)
            elif overlap_frac > 0.15:
                hand_overlaps_roi = True

        if hand_overlaps_roi:
            score = 1.5
        elif self._ref_lab is not None:
            med_lab, std_l, mgrad = self._patch_features(patch, valid_mask)
            if med_lab is None:
                score = 0.0
            else:
                delta_e = float(np.linalg.norm(med_lab - self._ref_lab))
                edge_excess = max(0.0, mgrad - self._ref_grad)
                score = 0.62 * (delta_e / 24.0) + 0.25 * (edge_excess / 20.0) + 0.13 * (std_l / 28.0)
        else:
            score = 0.0

        if score >= 1.0:
            self._hit_streak += 1
            self._clear_streak = 0
        elif score < 0.78:
            self._clear_streak += 1
            self._hit_streak = 0

        blocked = self.status.blocked
        if not blocked and self._hit_streak >= self.confirm_frames:
            blocked = True
        elif blocked and self._clear_streak >= self.clear_frames:
            blocked = False

        side = self.status.suggest_side
        advice = ""
        if blocked:
            left_s = self._flank_score(raw_frame, ar, ctrl, (-3.2, -1.2))
            right_s = self._flank_score(raw_frame, ar, ctrl, (1.2, 3.2))
            side = "left" if left_s + 0.08 < right_s else "right"
            side_bn = "বাম পাশ (Left)" if side == "left" else "ডান পাশ (Right)"
            advice = f"সামনে বাধা! গাড়ি একটু পিছনে (REVERSE) নিয়ে {side_bn} এর সবুজ রাস্তা দিয়ে চালান।"

        self.status = ObstacleStatus(
            blocked=blocked,
            score=round(score, 2),
            roi_px=roi_rect,
            suggest_side=side,
            suggestion_text=advice,
        )
        return self.status


def draw_obstacle_indicator(frame: np.ndarray, status: ObstacleStatus) -> np.ndarray:
    """Draw a clean corner bracket around a detected obstacle (no flashy neon/glow)."""
    if not status.blocked or status.roi_px is None:
        return frame
    x0, y0, x1, y1 = status.roi_px
    col = (76, 178, 232)  # BGR warm amber
    arm = max(8, min(20, (x1 - x0) // 4, (y1 - y0) // 4))
    for cx, cy, dx, dy in ((x0, y0, 1, 1), (x1, y0, -1, 1), (x0, y1, 1, -1), (x1, y1, -1, -1)):
        cv2.line(frame, (cx, cy), (cx + dx * arm, cy), col, 2, cv2.LINE_AA)
        cv2.line(frame, (cx, cy), (cx, cy + dy * arm), col, 2, cv2.LINE_AA)
    return frame
