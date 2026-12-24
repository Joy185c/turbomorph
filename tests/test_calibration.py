"""Calibration + coordinate mapping tests, using known ground-truth poses."""
import cv2
import numpy as np
import pytest

from ar.ar_manager import ARManager, Placement, default_pose
from calibration.aruco_tracker import ArucoTracker, make_marker_image
from calibration.camera_calibration import CameraIntrinsics
from calibration.homography import CalibrationError, solve_plane_pose
from camera.synthetic_camera import SyntheticCamera
from recognition.vehicle_detector import VehicleResult
from recognition.wheel_detector import Wheel

K = CameraIntrinsics.estimate(1280, 720)


def test_intrinsics_estimate_reasonable():
    assert 38 < K.vfov_deg < 42
    assert abs(K.K[0, 2] - 640) < 1e-6


def test_pixel_table_roundtrip():
    pose = default_pose(K.K, K.dist)
    for x, y in [(0, 0), (10, 5), (-12, 8), (20, -3)]:
        px, py = pose.table_to_pixel(x, y)
        rx, ry = pose.pixel_to_table(px, py)
        assert abs(rx - x) < 1e-6 and abs(ry - y) < 1e-6


def test_table_origin_in_image_centre_for_default_pose():
    px, py = default_pose(K.K, K.dist).table_to_pixel(0, 0)
    assert abs(px - 640) < 1 and abs(py - 360) < 1


def test_far_points_appear_higher_in_image():
    pose = default_pose(K.K, K.dist)
    assert pose.table_to_pixel(0, 20)[1] < pose.table_to_pixel(0, -20)[1]


def test_solve_pose_recovers_known_pose_from_4_points():
    truth = default_pose(K.K, K.dist, cam_pos=(5, -50, 40))
    w, d = 14.85, 10.5
    world = np.array([[-w, -d, 0], [w, -d, 0], [w, d, 0], [-w, d, 0]], float)
    img = np.array([truth.table_to_pixel(*p[:2]) for p in world])
    est = solve_plane_pose(world, img, K.K, K.dist)
    assert np.allclose(est.camera_position(), truth.camera_position(), atol=0.05)


def test_wrong_click_order_raises_clear_error():
    truth = default_pose(K.K, K.dist)
    w, d = 14.85, 10.5
    world = np.array([[-w, -d, 0], [w, -d, 0], [w, d, 0], [-w, d, 0]], float)
    img = np.array([truth.table_to_pixel(*p[:2]) for p in world])
    bad = img[[1, 0, 2, 3]]                           # swap two clicks
    with pytest.raises(CalibrationError):
        solve_plane_pose(world, bad, K.K, K.dist)


def test_too_few_points_raises():
    with pytest.raises(CalibrationError):
        solve_plane_pose(np.zeros((3, 3)), np.zeros((3, 2)), K.K, K.dist)


def test_aruco_marker_detection_and_pose_from_synthetic_scene():
    cam = SyntheticCamera()
    _, frame = cam.read()
    corners = ArucoTracker().detect(frame)
    assert corners is not None
    ar = ARManager(1280, 720)
    ar.start_marker_mode()
    ar.update_marker(corners)
    assert ar.mode == ar.MARKER
    # Recovered camera position must match the virtual camera that rendered the picture.
    assert np.allclose(ar.pose.camera_position(), cam.pose.camera_position(), atol=1.0)
    # The marker centre (table origin) must project where it was drawn.
    ref = cam.pose.table_to_pixel(0, 0)
    got = ar.table_to_pixel(0, 0)
    assert np.hypot(ref[0] - got[0], ref[1] - got[1]) < 2.0


def test_no_marker_leaves_pose_unchanged():
    ar = ARManager(1280, 720)
    before = ar.pose.camera_position().copy()
    ar.start_marker_mode()
    ar.update_marker(None)
    assert ar.mode == ar.APPROX and np.allclose(before, ar.pose.camera_position())


def test_placement_from_recognition():
    ar = ARManager(1280, 720)
    px_l, py = ar.table_to_pixel(-4, 0)
    px_r, _ = ar.table_to_pixel(4, 0)
    rec = VehicleResult(recognized=True, facing=1,
                        wheels=[Wheel(px_l, py - 10, 10, 1), Wheel(px_r, py - 10, 10, 1)])
    p = ar.placement_from_recognition(rec)
    assert isinstance(p, Placement)
    assert abs(p.heading_deg + 90) < 3          # faces image-right = table +X = heading -90
    assert 1.2 <= p.scale_cm_per_unit <= 5.0
    rec.facing = -1
    assert abs(ar.placement_from_recognition(rec).heading_deg - 90) < 3


def test_unrecognized_gives_no_placement():
    assert ARManager(1280, 720).placement_from_recognition(VehicleResult()) is None
