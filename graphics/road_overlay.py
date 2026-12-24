"""Perspective-projected 3D AR Driving Road & Smart Detour Path Overlay.

Draws a dynamic driving lane directly onto the real countertop plane (Z = 0) ahead of the 3D
Monster Truck. When an obstacle is detected ahead, draws a stop line and automatically projects
a curved green bypass road around the clearer side (left or right) plus a reverse guide behind.
"""
import math
import time
from typing import List, Tuple

import cv2
import numpy as np


def _sample_curve_world(x0: float, y0: float, heading_deg: float, steer_norm: float,
                        scale: float, n_steps: int = 12, step_u: float = 0.85,
                        start_offset_u: float = 2.1, lateral_shift_u: float = 0.0) -> List[Tuple[float, float, float]]:
    """Generate tabletop (wx, wy, heading_rad) centerline points along a curved trajectory."""
    wheelbase = 3.1 * scale
    steer_rad = math.radians(24.0) * max(-1.0, min(1.0, steer_norm))
    h_rad = math.radians(heading_deg)
    fx0, fy0 = -math.sin(h_rad), math.cos(h_rad)
    wx = x0 + fx0 * (start_offset_u * scale)
    wy = y0 + fy0 * (start_offset_u * scale)

    pts = []
    step_cm = step_u * scale
    for i in range(n_steps + 1):
        t = i / max(n_steps, 1)
        # Smooth S-curve lateral shift when drawing an automatic obstacle bypass detour
        shift = lateral_shift_u * scale * (t * t * (3.0 - 2.0 * t))
        rx, ry = math.cos(h_rad), math.sin(h_rad)
        pts.append((wx + rx * shift, wy + ry * shift, h_rad))
        if abs(wheelbase) > 1e-4:
            h_rad += (step_cm / wheelbase) * math.tan(steer_rad)
        wx += -math.sin(h_rad) * step_cm
        wy += math.cos(h_rad) * step_cm
    return pts


def _draw_lane_ribbon(frame: np.ndarray, ar, centerline: List[Tuple[float, float, float]],
                      half_width_cm: float, edge_bgr: Tuple[int, int, int],
                      fill_bgr: Tuple[int, int, int], phase: float, reverse_arrows: bool = False):
    h, w = frame.shape[:2]
    left_px = []
    right_px = []
    center_px = []
    for wx, wy, h_rad in centerline:
        rx, ry = math.cos(h_rad), math.sin(h_rad)
        lx, ly = ar.table_to_pixel(wx - rx * half_width_cm, wy - ry * half_width_cm, 0.02)
        gx, gy = ar.table_to_pixel(wx + rx * half_width_cm, wy + ry * half_width_cm, 0.02)
        cx, cy = ar.table_to_pixel(wx, wy, 0.02)
        if not (-w < lx < 2 * w and -h < ly < 2 * h):
            break
        left_px.append((int(round(lx)), int(round(ly))))
        right_px.append((int(round(gx)), int(round(gy))))
        center_px.append((cx, cy, wx, wy, h_rad))

    if len(left_px) < 3:
        return

    overlay = frame.copy()
    poly = np.array(left_px + right_px[::-1], dtype=np.int32).reshape(-1, 1, 2)
    cv2.fillPoly(overlay, [poly], fill_bgr, cv2.LINE_AA)
    cv2.addWeighted(overlay, 0.24, frame, 0.76, 0.0, dst=frame)

    # Crisp lane border lines
    l_arr = np.array(left_px, dtype=np.int32).reshape(-1, 1, 2)
    r_arr = np.array(right_px, dtype=np.int32).reshape(-1, 1, 2)
    cv2.polylines(frame, [l_arr], False, edge_bgr, 2, cv2.LINE_AA)
    cv2.polylines(frame, [r_arr], False, edge_bgr, 2, cv2.LINE_AA)

    # Animated directional chevrons along the tabletop road
    hw_chev = half_width_cm * 0.44
    n_c = len(center_px)
    for idx in range(1, n_c - 1, 2):
        # Subtle phase animation along road
        _, _, wx, wy, h_rad = center_px[idx]
        fx, fy = -math.sin(h_rad), math.cos(h_rad)
        rx, ry = math.cos(h_rad), math.sin(h_rad)
        sgn = -1.0 if reverse_arrows else 1.0
        slide = ((phase % 1.0) - 0.5) * 0.55 * half_width_cm * sgn
        bx, by = wx + fx * slide, wy + fy * slide
        tip = ar.table_to_pixel(bx + fx * (hw_chev * 0.75 * sgn), by + fy * (hw_chev * 0.75 * sgn), 0.03)
        wl = ar.table_to_pixel(bx - rx * hw_chev - fx * (hw_chev * 0.35 * sgn),
                               by - ry * hw_chev - fy * (hw_chev * 0.35 * sgn), 0.03)
        wr = ar.table_to_pixel(bx + rx * hw_chev - fx * (hw_chev * 0.35 * sgn),
                               by + ry * hw_chev - fy * (hw_chev * 0.35 * sgn), 0.03)
        chev = np.array([[int(wl[0]), int(wl[1])], [int(tip[0]), int(tip[1])], [int(wr[0]), int(wr[1])]], np.int32)
        cv2.polylines(frame, [chev.reshape(-1, 1, 2)], False, edge_bgr, 2, cv2.LINE_AA)


def draw_ar_road(frame: np.ndarray, ar, ctrl, obs_status, show_road: bool = True) -> np.ndarray:
    """Project the live AR driving road (and automatic obstacle bypass road) onto `frame`."""
    if not show_road or ar is None or ctrl is None:
        return frame

    s = ctrl.scale
    half_w = 1.45 * s
    now = time.time()
    phase = now * (1.8 if abs(ctrl.speed) > 0.4 else 0.7)

    if obs_status is not None and obs_status.blocked:
        # 1. Red/Amber Stop Bar directly ahead of the front bumper
        h_rad = math.radians(ctrl.heading)
        fx, fy = -math.sin(h_rad), math.cos(h_rad)
        rx, ry = math.cos(h_rad), math.sin(h_rad)
        stop_d = 2.45 * s
        sx, sy = ctrl.x + fx * stop_d, ctrl.y + fy * stop_d
        p1 = ar.table_to_pixel(sx - rx * (half_w * 1.15), sy - ry * (half_w * 1.15), 0.03)
        p2 = ar.table_to_pixel(sx + rx * (half_w * 1.15), sy + ry * (half_w * 1.15), 0.03)
        cv2.line(frame, (int(p1[0]), int(p1[1])), (int(p2[0]), int(p2[1])), (76, 100, 236), 4, cv2.LINE_AA)

        # 2. Automatic Green Safe Bypass Road curving around the open side!
        side = getattr(obs_status, "suggest_side", "right")
        lat_shift = 3.2 if side == "right" else -3.2
        steer_hint = -0.35 if side == "right" else 0.35
        detour_pts = _sample_curve_world(
            ctrl.x, ctrl.y, ctrl.heading, steer_hint, s,
            n_steps=11, step_u=0.85, start_offset_u=1.2, lateral_shift_u=lat_shift,
        )
        _draw_lane_ribbon(frame, ar, detour_pts, half_w * 0.92,
                          edge_bgr=(140, 215, 92), fill_bgr=(90, 175, 65), phase=now * 1.6)

        # 3. Short Reverse guide behind rear bumper so user sees they can back up first
        rev_pts = _sample_curve_world(
            ctrl.x, ctrl.y, ctrl.heading + 180.0, 0.0, s,
            n_steps=4, step_u=0.75, start_offset_u=2.2, lateral_shift_u=0.0,
        )
        _draw_lane_ribbon(frame, ar, rev_pts, half_w * 0.78,
                          edge_bgr=(76, 185, 240), fill_bgr=(50, 130, 180), phase=now * 1.3)
        return frame

    # Normal Clear Path: project smooth curved AR driving road matching current steering & gear
    reversing = ctrl.speed < -0.25 or ctrl.target_speed < -0.1
    if reversing:
        rev_curve = _sample_curve_world(
            ctrl.x, ctrl.y, ctrl.heading + 180.0, -ctrl.steer, s,
            n_steps=8, step_u=0.8, start_offset_u=2.2,
        )
        _draw_lane_ribbon(frame, ar, rev_curve, half_w * 0.88,
                          edge_bgr=(76, 185, 240), fill_bgr=(45, 115, 165), phase=phase)
    else:
        fwd_curve = _sample_curve_world(
            ctrl.x, ctrl.y, ctrl.heading, ctrl.steer, s,
            n_steps=11, step_u=0.85, start_offset_u=2.2,
        )
        _draw_lane_ribbon(frame, ar, fwd_curve, half_w,
                          edge_bgr=(255, 178, 20), fill_bgr=(175, 115, 15), phase=phase)
    return frame
