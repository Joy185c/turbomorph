"""Camera intrinsics: load a saved chessboard calibration, or estimate from a field of view.

A real chessboard calibration is more accurate; the FOV estimate is a reasonable
default for typical laptop webcams (~65 degrees horizontal).
"""
import json
import logging
from pathlib import Path

import cv2
import numpy as np

import config

log = logging.getLogger("turbo.calibration")


class CameraIntrinsics:
    def __init__(self, K, dist, size, source):
        self.K = np.asarray(K, dtype=np.float64)
        self.dist = np.asarray(dist, dtype=np.float64).reshape(-1, 1)
        self.size = tuple(size)        # (width, height)
        self.source = source           # "chessboard" or "estimated"

    @property
    def vfov_deg(self):
        return float(np.degrees(2 * np.arctan(self.size[1] / (2 * self.K[1, 1]))))

    @classmethod
    def estimate(cls, width, height, hfov_deg=65.0):
        f = width / (2 * np.tan(np.radians(hfov_deg) / 2))
        K = [[f, 0, width / 2], [0, f, height / 2], [0, 0, 1]]
        return cls(K, np.zeros(5), (width, height), "estimated")

    def save(self, path=config.CALIBRATION_FILE):
        data = {"K": self.K.tolist(), "dist": self.dist.ravel().tolist(),
                "size": list(self.size), "source": self.source}
        data.update(_read(path))
        Path(path).write_text(json.dumps(data, indent=2))

    @classmethod
    def load_or_estimate(cls, width, height, path=config.CALIBRATION_FILE):
        d = _read(path)
        if "K" in d and tuple(d.get("size", ())) == (width, height):
            return cls(d["K"], d["dist"], d["size"], d.get("source", "chessboard"))
        return cls.estimate(width, height)

    def undistort(self, frame):
        if np.allclose(self.dist, 0):
            return frame
        return cv2.undistort(frame, self.K, self.dist)


def _read(path):
    try:
        return json.loads(Path(path).read_text())
    except Exception:
        return {}


def calibrate_from_chessboard(images, board=(9, 6), square_cm=2.5):
    """images: list of BGR frames showing a (cols, rows) inner-corner chessboard.
    Returns CameraIntrinsics, or raises ValueError with a clear message."""
    objp = np.zeros((board[0] * board[1], 3), np.float32)
    objp[:, :2] = np.mgrid[0:board[0], 0:board[1]].T.reshape(-1, 2) * square_cm
    obj_pts, img_pts, size = [], [], None
    for img in images:
        gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        size = gray.shape[::-1]
        ok, corners = cv2.findChessboardCorners(gray, board)
        if ok:
            corners = cv2.cornerSubPix(gray, corners, (11, 11), (-1, -1),
                                       (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 30, 0.001))
            obj_pts.append(objp)
            img_pts.append(corners)
    if len(obj_pts) < 5:
        raise ValueError(f"Only {len(obj_pts)} usable chessboard images; need at least 5.")
    rms, K, dist, _, _ = cv2.calibrateCamera(obj_pts, img_pts, size, None, None)
    log.info("Chessboard calibration RMS error %.3f px", rms)
    return CameraIntrinsics(K, dist, size, "chessboard")
