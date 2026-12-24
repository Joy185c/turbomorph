"""Synthetic camera used ONLY by automated tests / self-test (never replaces the real webcam in
normal use). It renders a countertop-like texture with an ArUco marker lying flat on it, seen from
a known virtual camera pose, so we can verify AR alignment against known ground truth."""
import time

import cv2
import numpy as np

import config
from ar.ar_manager import default_pose
from calibration.aruco_tracker import make_marker_image
from calibration.camera_calibration import CameraIntrinsics


class SyntheticCamera:
    def __init__(self, width=1280, height=720, with_marker=True):
        self.width, self.height = width, height
        self.error = ""
        self.running = False
        self.measured_fps = 30.0
        self.intr = CameraIntrinsics.estimate(width, height)
        self.pose = default_pose(self.intr.K, self.intr.dist, cam_pos=(3.0, -48.0, 38.0))
        self.frame = self._render(with_marker)
        self._id = 0

    def _render(self, with_marker):
        rng = np.random.default_rng(1)
        h, w = self.height, self.width
        # Warm granite-like countertop plus a darker wall at the top.
        base = np.zeros((h, w, 3), np.float32)
        base[:] = (150, 165, 175)
        noise = cv2.GaussianBlur(rng.normal(0, 14, (h, w)).astype(np.float32), (0, 0), 1.5)
        speck = (rng.random((h, w)) > 0.995).astype(np.float32) * 60
        base += noise[..., None] + speck[..., None]
        base[: int(h * 0.12)] = (90, 100, 110)
        img = np.clip(base, 0, 255).astype(np.uint8)
        if with_marker:
            px, border = 400, 60
            m = make_marker_image(px=px, border_px=border)
            m = cv2.cvtColor(m, cv2.COLOR_GRAY2BGR)
            # Inner black square must be ARUCO_MARKER_SIZE_CM (10 cm); total sheet includes border.
            s = config.ARUCO_MARKER_SIZE_CM * (px + 2 * border) / px
            sz = m.shape[0]
            src = np.array([[0, 0], [sz, 0], [sz, sz], [0, sz]], np.float32)
            # marker corners in table coords: TL(-h,+h) TR(+h,+h) BR(+h,-h) BL(-h,-h)
            hh = s / 2
            dst = np.array([self.pose.table_to_pixel(-hh, hh), self.pose.table_to_pixel(hh, hh),
                            self.pose.table_to_pixel(hh, -hh), self.pose.table_to_pixel(-hh, -hh)], np.float32)
            Hm = cv2.getPerspectiveTransform(src, dst)
            warped = cv2.warpPerspective(m, Hm, (w, h), flags=cv2.INTER_LINEAR)
            mask = cv2.warpPerspective(np.full((sz, sz), 255, np.uint8), Hm, (w, h))
            img = np.where(mask[..., None] > 0, warped, img)
        return img

    def start(self):
        self.running = True
        return True

    def read(self):
        self._id += 1
        return self._id, self.frame.copy()

    def stop(self):
        self.running = False
