"""Gesture detection from 21 hand landmarks (MediaPipe numbering).

We use several landmark relationships (not one noisy comparison) and then a
temporal vote over the last few frames so a single bad frame cannot flip the gesture.
"""
from collections import deque
from enum import Enum

import numpy as np

WRIST = 0
THUMB_TIP = 4
INDEX_MCP, INDEX_PIP, INDEX_DIP, INDEX_TIP = 5, 6, 7, 8
MIDDLE_MCP, MIDDLE_PIP, MIDDLE_TIP = 9, 10, 12
RING_MCP, RING_PIP, RING_TIP = 13, 14, 16
PINKY_MCP, PINKY_PIP, PINKY_TIP = 17, 18, 20


class Gesture(Enum):
    NONE = "none"
    POINT = "index_extended"   # only index finger up -> drawing gesture
    OPEN = "hand_open"         # all fingers up -> stop / clear gesture
    FIST = "fist"
    OTHER = "other"


def _dist(a, b):
    return float(np.linalg.norm(a - b))


def finger_extended(lm, mcp, pip, tip):
    """A finger is extended when its tip is farther from the wrist than its PIP joint
    AND the finger is roughly straight (tip far from MCP compared to segment lengths)."""
    wrist = lm[WRIST]
    farther = _dist(lm[tip], wrist) > _dist(lm[pip], wrist) * 1.05
    seg = _dist(lm[mcp], lm[pip]) + _dist(lm[pip], lm[tip])
    straight = _dist(lm[mcp], lm[tip]) > 0.80 * seg
    return farther and straight


def classify_raw(lm_xy):
    """lm_xy: (21, 2) array of normalized or pixel coordinates -> Gesture for one frame."""
    lm = np.asarray(lm_xy, dtype=float)
    idx = finger_extended(lm, INDEX_MCP, INDEX_PIP, INDEX_TIP)
    mid = finger_extended(lm, MIDDLE_MCP, MIDDLE_PIP, MIDDLE_TIP)
    rng = finger_extended(lm, RING_MCP, RING_PIP, RING_TIP)
    pnk = finger_extended(lm, PINKY_MCP, PINKY_PIP, PINKY_TIP)
    n_up = sum([idx, mid, rng, pnk])
    if idx and not mid and not rng and not pnk:
        return Gesture.POINT
    if n_up == 4:
        return Gesture.OPEN
    if n_up == 0:
        return Gesture.FIST
    return Gesture.OTHER


class GestureDetector:
    """Majority vote over the last N frames. Hysteresis keeps drawing from flickering."""

    def __init__(self, window=5):
        self.history = deque(maxlen=window)
        self.current = Gesture.NONE
        self._open_frames = 0

    def reset(self):
        self.history.clear()
        self.current = Gesture.NONE
        self._open_frames = 0

    def update(self, lm_xy):
        """Call once per frame with landmarks, or None when no hand is visible."""
        if lm_xy is None:
            self.history.clear()
            self.current = Gesture.NONE
            self._open_frames = 0
            return self.current
        self.history.append(classify_raw(lm_xy))
        votes = {}
        for g in self.history:
            votes[g] = votes.get(g, 0) + 1
        best = max(votes, key=votes.get)
        # Need a clear majority (>=60 %) to change gesture.
        if votes[best] / len(self.history) >= 0.6 or self.current == Gesture.NONE:
            self.current = best
        self._open_frames = self._open_frames + 1 if self.current == Gesture.OPEN else 0
        return self.current

    @property
    def clear_requested(self):
        """True after the open hand has been held ~1 second at ~30 fps."""
        return self._open_frames >= 30

    def acknowledge_clear(self):
        self._open_frames = 0

    @property
    def is_drawing(self):
        return self.current == Gesture.POINT


class GestureRCController:
    """Translates hand gestures + hand tilt/position into remote-control vehicle commands.

    Gestures while a 3D truck is active:
      - Open palm (3-4 fingers extended): Drive forward; tilt or move hand left/right to steer.
      - Closed fist (0 fingers extended): Brake / Stop immediately.
      - Two fingers (index + middle extended): Reverse backward.
    """

    def __init__(self, window: int = 4):
        self._modes = deque(maxlen=window)
        self._steer_smooth = 0.0

    def reset(self) -> None:
        self._modes.clear()
        self._steer_smooth = 0.0

    def update(self, landmarks_norm) -> dict:
        """landmarks_norm: (21, 3) normalized [0..1] array, or None when no hand is visible."""
        if landmarks_norm is None:
            self._modes.clear()
            self._steer_smooth *= 0.7
            return {"active": False, "mode": "none", "throttle": 0.0, "steer": 0.0, "label": "No hand"}

        lm = np.asarray(landmarks_norm, dtype=float)[:, :2]
        idx = finger_extended(lm, INDEX_MCP, INDEX_PIP, INDEX_TIP)
        mid = finger_extended(lm, MIDDLE_MCP, MIDDLE_PIP, MIDDLE_TIP)
        rng = finger_extended(lm, RING_MCP, RING_PIP, RING_TIP)
        pnk = finger_extended(lm, PINKY_MCP, PINKY_PIP, PINKY_TIP)
        n_up = sum([idx, mid, rng, pnk])

        if n_up == 0:
            raw_mode = "stop"
        elif idx and mid and not rng and not pnk:
            raw_mode = "reverse"
        elif n_up >= 3:
            raw_mode = "drive"
        else:
            raw_mode = "neutral"

        self._modes.append(raw_mode)
        votes = {}
        for m in self._modes:
            votes[m] = votes.get(m, 0) + 1
        mode = max(votes, key=votes.get)

        # Steering combines hand tilt (wrist -> middle MCP) and horizontal screen position.
        palm_x = float(np.mean(lm[[WRIST, INDEX_MCP, MIDDLE_MCP, RING_MCP, PINKY_MCP], 0]))
        dx_tilt = float(lm[MIDDLE_MCP, 0] - lm[WRIST, 0])
        dy_tilt = max(0.05, float(lm[WRIST, 1] - lm[MIDDLE_MCP, 1]))
        tilt_norm = np.clip(-dx_tilt / (dy_tilt * 0.55), -1.0, 1.0)
        pos_norm = np.clip((0.5 - palm_x) / 0.28, -1.0, 1.0)
        raw_steer = float(np.clip(0.6 * tilt_norm + 0.4 * pos_norm, -1.0, 1.0))
        if abs(raw_steer) < 0.16:
            raw_steer = 0.0
        self._steer_smooth = 0.65 * self._steer_smooth + 0.35 * raw_steer
        steer = round(self._steer_smooth, 2)

        if mode == "stop":
            return {"active": True, "mode": "stop", "throttle": 0.0, "steer": 0.0, "label": "Fist: Brake"}
        if mode == "drive":
            turn = " + Left" if steer > 0.22 else (" + Right" if steer < -0.22 else "")
            return {"active": True, "mode": "drive", "throttle": 1.0, "steer": steer, "label": f"Palm: Drive{turn}"}
        if mode == "reverse":
            return {"active": True, "mode": "reverse", "throttle": -0.65, "steer": steer, "label": "2-Finger: Reverse"}
        return {"active": False, "mode": "neutral", "throttle": 0.0, "steer": 0.0, "label": "Hand idle"}
