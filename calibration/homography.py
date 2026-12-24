"""Plane pose + homography + coordinate mapping.

World frame (cm): X right, Y away from camera (along the table), Z up from the table.
A `PlanePose` stores how the camera sees that world, and can convert
pixel <-> tabletop coordinates (a homography of the Z=0 plane).
"""
import cv2
import numpy as np


class PlanePose:
    def __init__(self, K, dist, rvec, tvec):
        self.K = K
        self.dist = dist
        self.rvec = np.asarray(rvec, np.float64).reshape(3, 1)
        self.tvec = np.asarray(tvec, np.float64).reshape(3, 1)
        self.R, _ = cv2.Rodrigues(self.rvec)
        # Homography world(X,Y,1) -> pixel
        self.H_world_to_img = K @ np.column_stack([self.R[:, 0], self.R[:, 1], self.tvec.ravel()])
        self.H_img_to_world = np.linalg.inv(self.H_world_to_img)

    # ---- coordinate mapping ----
    def pixel_to_table(self, px, py):
        """Pixel -> (X, Y) on the tabletop in cm. Undistorts first if needed."""
        p = np.array([[[px, py]]], np.float64)
        if not np.allclose(self.dist, 0):
            p = cv2.undistortPoints(p, self.K, self.dist, P=self.K)
        v = self.H_img_to_world @ np.array([p[0, 0, 0], p[0, 0, 1], 1.0])
        return float(v[0] / v[2]), float(v[1] / v[2])

    def table_to_pixel(self, x, y, z=0.0):
        pts, _ = cv2.projectPoints(np.array([[x, y, z]], np.float64), self.rvec, self.tvec,
                                   self.K, self.dist)
        return float(pts[0, 0, 0]), float(pts[0, 0, 1])

    def camera_position(self):
        return (-self.R.T @ self.tvec).ravel()

    def camera_axes(self):
        """World-space (right, forward, up) unit vectors of the camera (Panda3D convention)."""
        right = self.R[0, :]
        forward = self.R[2, :]
        up = -self.R[1, :]
        return right, forward, up

    def reprojection_error(self, world_pts, image_pts):
        proj, _ = cv2.projectPoints(np.asarray(world_pts, np.float64), self.rvec, self.tvec,
                                    self.K, self.dist)
        return float(np.mean(np.linalg.norm(proj.reshape(-1, 2) - np.asarray(image_pts), axis=1)))


class CalibrationError(Exception):
    """Raised with a beginner-friendly message when calibration fails."""


def solve_plane_pose(world_pts, image_pts, K, dist):
    """Compute camera pose from >=4 coplanar (Z=0) correspondences."""
    world_pts = np.asarray(world_pts, np.float64)
    image_pts = np.asarray(image_pts, np.float64)
    if len(world_pts) < 4 or len(world_pts) != len(image_pts):
        raise CalibrationError("Need 4 matching points to calibrate.")
    flag = cv2.SOLVEPNP_IPPE_SQUARE if len(world_pts) == 4 and _is_square(world_pts) \
        else cv2.SOLVEPNP_IPPE      # IPPE is made for flat (planar) targets
    ok, rvec, tvec = cv2.solvePnP(world_pts, image_pts, K, dist, flags=flag)
    if not ok:
        raise CalibrationError("Could not compute the table position from those points.")
    pose = PlanePose(K, dist, rvec, tvec)
    if pose.tvec[2, 0] <= 0 or pose.camera_position()[2] <= 0:
        raise CalibrationError("Calibration points are in a bad order. Click them in the "
                               "requested order (near-left, near-right, far-right, far-left).")
    err = pose.reprojection_error(world_pts, image_pts)
    if err > 8.0:
        raise CalibrationError(f"Calibration is inaccurate (error {err:.1f}px). Try again.")
    return pose


def _is_square(w):
    """True only for the exact ArUco layout IPPE_SQUARE requires:
    centred square, corners TL, TR, BR, BL."""
    h = w[1, 0]
    ref = np.array([[-h, h, 0], [h, h, 0], [h, -h, 0], [-h, -h, 0]], np.float64)
    return h > 0 and np.allclose(w, ref)
