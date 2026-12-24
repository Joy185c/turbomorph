"""AR manager: owns the camera-to-tabletop pose and maps drawings to tabletop placement."""
import logging
import math
from dataclasses import dataclass
from typing import Optional

import cv2
import numpy as np

import config
from calibration.aruco_tracker import ArucoTracker
from calibration.camera_calibration import CameraIntrinsics
from calibration.homography import CalibrationError, PlanePose, solve_plane_pose

log = logging.getLogger("turbo.ar")

SHEET_W_CM = 29.7      # an A4 sheet used for the 4-point calibration (landscape)
SHEET_D_CM = 21.0
MODEL_WHEELBASE_UNITS = 3.1


def default_pose(K, dist, cam_pos=(0.0, -55.0, 42.0), target=(0.0, 0.0, 0.0)):
    """A reasonable guess: camera in front of the table looking down at it.
    Used until the user calibrates (AR status shows 'Approximate')."""
    C = np.array(cam_pos, float)
    f = np.array(target, float) - C
    f /= np.linalg.norm(f)
    right = np.cross(f, [0, 0, 1.0]); right /= np.linalg.norm(right)
    up = np.cross(right, f)
    R = np.stack([right, -up, f])               # OpenCV camera: x right, y down, z forward
    t = -R @ C
    rvec, _ = cv2.Rodrigues(R)
    return PlanePose(K, dist, rvec, t)


@dataclass
class Placement:
    x: float
    y: float
    heading_deg: float
    scale_cm_per_unit: float


class ARManager:
    NOT_CALIBRATED, APPROX, MARKER, POINTS = "none", "approx", "marker", "points"

    def __init__(self, width, height):
        self.size = (width, height)
        self.intrinsics = CameraIntrinsics.load_or_estimate(width, height)
        self.pose = default_pose(self.intrinsics.K, self.intrinsics.dist)
        self.mode = self.APPROX
        self.marker = ArucoTracker()
        self.track_marker = False
        self.marker_visible = False
        self.last_error = ""
        self.pose_version = 0
        self._ema = 0.35

    # ------------------------------------------------------------------ status
    @property
    def calibrated(self):
        return self.mode in (self.MARKER, self.POINTS)

    def status_text(self):
        if self.mode == self.MARKER:
            return "Marker tracked" if self.marker_visible else "Marker lost (last pose kept)"
        if self.mode == self.POINTS:
            return "Calibrated (4 points)"
        if self.track_marker:
            return "Looking for marker"
        return "Approximate (not calibrated)"

    # ------------------------------------------------------------------ calibration
    def start_marker_mode(self):
        self.track_marker = True
        self.last_error = ""

    def update_marker(self, corners):
        """Feed ArUco corners detected in the current frame (or None)."""
        self.marker_visible = corners is not None
        if not self.track_marker or corners is None:
            return
        try:
            new = solve_plane_pose(ArucoTracker.marker_world_corners(), corners,
                                   self.intrinsics.K, self.intrinsics.dist)
        except CalibrationError as e:
            self.last_error = str(e)
            return
        if self.mode == self.MARKER:       # smooth small jitter
            a = self._ema
            rvec = (1 - a) * self.pose.rvec + a * new.rvec
            tvec = (1 - a) * self.pose.tvec + a * new.tvec
            new = PlanePose(self.intrinsics.K, self.intrinsics.dist, rvec, tvec)
        self.pose = new
        self.mode = self.MARKER
        self.pose_version += 1
        self.last_error = ""

    def calibrate_points(self, image_pts):
        """4 clicked corners (near-left, near-right, far-right, far-left) of an A4 sheet."""
        w, d = SHEET_W_CM / 2, SHEET_D_CM / 2
        world = np.array([[-w, -d, 0], [w, -d, 0], [w, d, 0], [-w, d, 0]], float)
        pose = solve_plane_pose(world, np.array(image_pts, float), self.intrinsics.K, self.intrinsics.dist)
        self.pose, self.mode, self.track_marker = pose, self.POINTS, False
        self.pose_version += 1
        self.last_error = ""
        log.info("4-point calibration OK, camera at %s", np.round(pose.camera_position(), 1))

    def reset(self):
        self.pose = default_pose(self.intrinsics.K, self.intrinsics.dist)
        self.mode, self.track_marker = self.APPROX, False
        self.pose_version += 1

    # ------------------------------------------------------------------ mapping
    def pixel_to_table(self, px, py):
        return self.pose.pixel_to_table(px, py)

    def table_to_pixel(self, x, y, z=0.0):
        return self.pose.table_to_pixel(x, y, z)

    def table_bounds(self):
        return (-config.TABLE_WIDTH_CM / 2, config.TABLE_WIDTH_CM / 2,
                -config.TABLE_DEPTH_CM / 2, config.TABLE_DEPTH_CM / 2)

    def placement_from_recognition(self, rec) -> Optional[Placement]:
        """Convert a recognized drawing (pixels) into tabletop position, heading and scale."""
        if not rec.recognized or len(rec.wheels) < 2:
            return None
        a, b = rec.wheels[0], rec.wheels[1]
        # Where the tyres touch the "ground": wheel centre + radius, straight down in the image.
        ax, ay = self.pixel_to_table(a.cx, a.cy + a.r)
        bx, by = self.pixel_to_table(b.cx, b.cy + b.r)
        mx, my = (ax + bx) / 2, (ay + by) / 2
        dx, dy = bx - ax, by - ay
        dist = math.hypot(dx, dy)
        if dist < 1e-6:
            return None
        fx, fy = rec.facing * dx / dist, rec.facing * dy / dist
        heading = math.degrees(math.atan2(-fx, fy))
        scale = float(np.clip(dist / MODEL_WHEELBASE_UNITS, 1.2, 5.0))
        return Placement(mx, my, heading, scale)
