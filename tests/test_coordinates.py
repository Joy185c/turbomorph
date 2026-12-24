"""Coordinate mapping, surface boundary, and object placement tests."""
import numpy as np

from ar.ar_manager import default_pose
from ar.object_placement import compute_object_placement
from calibration.camera_calibration import CameraIntrinsics
from calibration.coordinate_mapper import CoordinateMapper
from calibration.surface_detector import SurfaceDetector
from recognition.vehicle_detector import VehicleResult
from recognition.wheel_detector import Wheel


def test_coordinate_mapper_world3d_and_roundtrip():
    intr = CameraIntrinsics.estimate(1280, 720)
    pose = default_pose(intr.K, intr.dist)
    mapper = CoordinateMapper(pose)
    px, py = mapper.table_to_image(12.5, -6.0, 0.0)
    wx, wy, wz = mapper.image_to_world3d(px, py)
    assert wz == 0.0
    assert abs(wx - 12.5) < 1e-5 and abs(wy + 6.0) < 1e-5


def test_surface_detector_projects_four_corners():
    intr = CameraIntrinsics.estimate(1280, 720)
    pose = default_pose(intr.K, intr.dist)
    sd = SurfaceDetector(60.0, 40.0)
    pts = sd.project_boundary(pose)
    assert pts.shape == (4, 2)
    assert np.isfinite(pts).all()


def test_object_placement_centers_between_wheel_contacts():
    intr = CameraIntrinsics.estimate(1280, 720)
    pose = default_pose(intr.K, intr.dist)
    p1 = pose.table_to_pixel(-6.0, 4.0)
    p2 = pose.table_to_pixel(6.0, 4.0)
    r = 14.0
    rec = VehicleResult(
        recognized=True,
        facing=1,
        wheels=[Wheel(p1[0], p1[1] - r, r, 0.9), Wheel(p2[0], p2[1] - r, r, 0.9)],
    )
    pl = compute_object_placement(pose, rec)
    assert pl is not None
    assert abs(pl.x - 0.0) < 0.2 and abs(pl.y - 4.0) < 0.2
    assert abs(pl.heading_deg + 90.0) < 2.0
