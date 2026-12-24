"""MediaPipe Hand Landmarker wrapper. Returns the index fingertip and all 21 landmarks."""
import logging
import time
from dataclasses import dataclass
from typing import Optional

import cv2
import numpy as np

import config
from tracking.coordinate_smoother import PointSmoother
from tracking.gesture_detector import Gesture, GestureDetector

log = logging.getLogger("turbo.tracking")

INDEX_TIP = 8
HAND_CONNECTIONS = [(0, 1), (1, 2), (2, 3), (3, 4), (0, 5), (5, 6), (6, 7), (7, 8), (5, 9), (9, 10),
                    (10, 11), (11, 12), (9, 13), (13, 14), (14, 15), (15, 16), (13, 17), (17, 18),
                    (18, 19), (19, 20), (0, 17)]


@dataclass
class TrackingResult:
    hand_found: bool = False
    num_hands: int = 0
    landmarks_px: Optional[np.ndarray] = None       # (21, 2) pixels
    landmarks_norm: Optional[np.ndarray] = None     # (21, 3) normalized x, y, z
    fingertip_raw: Optional[tuple] = None           # (x, y) pixels, unsmoothed
    fingertip: Optional[tuple] = None               # (x, y) pixels, smoothed
    fingertip_z: float = 0.0
    gesture: Gesture = Gesture.NONE
    drawing: bool = False
    clear_requested: bool = False


class HandTracker:
    def __init__(self, model_path=config.HAND_MODEL):
        import mediapipe as mp
        from mediapipe.tasks import python as mp_python
        from mediapipe.tasks.python import vision

        self._mp = mp
        if not model_path.exists():
            raise FileNotFoundError(f"Hand model missing: {model_path}. Run scripts/download_models.py")
        opts = vision.HandLandmarkerOptions(
            base_options=mp_python.BaseOptions(model_asset_path=str(model_path)),
            running_mode=vision.RunningMode.VIDEO, num_hands=2,
            min_hand_detection_confidence=0.5, min_hand_presence_confidence=0.5,
            min_tracking_confidence=0.5)
        self._landmarker = vision.HandLandmarker.create_from_options(opts)
        self._t0 = time.monotonic()
        self._last_ts = -1
        self.smoother = PointSmoother(config.SMOOTHING_MIN_CUTOFF, config.SMOOTHING_BETA)
        self.gestures = GestureDetector()
        self._lost_frames = 0

    def process(self, bgr_frame) -> TrackingResult:
        h, w = bgr_frame.shape[:2]
        # Downscale large frames before RGB conversion -> 4x faster CPU bandwidth, identical [0..1] landmarks
        if w > 640:
            scale = 640.0 / w
            small = cv2.resize(bgr_frame, (640, max(2, int(h * scale))), interpolation=cv2.INTER_AREA)
            rgb = cv2.cvtColor(small, cv2.COLOR_BGR2RGB)
        else:
            rgb = cv2.cvtColor(bgr_frame, cv2.COLOR_BGR2RGB)
        img = self._mp.Image(image_format=self._mp.ImageFormat.SRGB, data=rgb)
        ts = int((time.monotonic() - self._t0) * 1000)
        ts = max(ts, self._last_ts + 1)                # timestamps must strictly increase
        self._last_ts = ts
        out = self._landmarker.detect_for_video(img, ts)

        res = TrackingResult(num_hands=len(out.hand_landmarks))
        if not out.hand_landmarks:
            self._lost_frames += 1
            if self._lost_frames > 3:                  # tolerate brief dropouts
                self.smoother.reset()
                self.gestures.update(None)
            return res
        self._lost_frames = 0

        # With several hands, track the first one (highest confidence in MediaPipe's order).
        lms = out.hand_landmarks[0]
        norm = np.array([[p.x, p.y, p.z] for p in lms], dtype=np.float32)
        px = norm[:, :2] * np.array([w, h], dtype=np.float32)
        res.hand_found = True
        res.landmarks_norm, res.landmarks_px = norm, px
        res.fingertip_raw = (float(px[INDEX_TIP, 0]), float(px[INDEX_TIP, 1]))
        res.fingertip_z = float(norm[INDEX_TIP, 2])
        sx, sy = self.smoother(*res.fingertip_raw, time.monotonic())
        res.fingertip = (sx, sy)
        res.gesture = self.gestures.update(px)
        res.drawing = self.gestures.is_drawing
        if self.gestures.clear_requested:
            res.clear_requested = True
            self.gestures.acknowledge_clear()
        return res

    def close(self):
        self._landmarker.close()


def draw_hand(frame, res: TrackingResult):
    """Draw skeleton and highlight the index fingertip (subtle, thin lines)."""
    if not res.hand_found:
        return frame
    pts = res.landmarks_px.astype(int)
    for a, b in HAND_CONNECTIONS:
        cv2.line(frame, tuple(pts[a]), tuple(pts[b]), (235, 235, 235), 1, cv2.LINE_AA)
    for p in pts:
        cv2.circle(frame, tuple(p), 3, (60, 60, 60), -1, cv2.LINE_AA)
    if res.fingertip:
        c = (int(res.fingertip[0]), int(res.fingertip[1]))
        col = (255, 168, 0) if res.drawing else (255, 255, 255)
        cv2.circle(frame, c, 11, col, 2, cv2.LINE_AA)
        cv2.circle(frame, c, 3, col, -1, cv2.LINE_AA)
    return frame
