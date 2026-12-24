"""Vehicle physics, wheel rotation, model file, and state machine tests."""
import json
import math
import struct

import pytest

from app.state_manager import State, StateManager
from vehicle.truck_controller import SpringState, TruckController


def run(c, seconds, dt=1 / 60):
    for _ in range(int(seconds / dt)):
        c.update(dt)


def test_accelerates_smoothly_and_caps_speed():
    c = TruckController(max_speed=10, accel=5)
    c.drive()
    c.update(1 / 60)
    assert 0 < c.speed < 0.2                       # smooth start, no jump
    run(c, 5)
    assert c.speed == pytest.approx(10)


def test_brakes_smoothly_to_stop():
    c = TruckController(max_speed=10, accel=10, brake=5)
    c.drive(); run(c, 2)
    c.stop(); c.update(1 / 60)
    assert 0 < c.speed < 10
    run(c, 4)
    assert c.speed == 0


def test_moves_along_heading():
    c = TruckController(heading_deg=-90, max_speed=10, accel=100)    # faces +X
    c.drive(); run(c, 1)
    assert c.x > 5 and abs(c.y) < 0.01


def test_wheel_rotation_matches_distance():
    c = TruckController(scale_cm_per_unit=2.0, max_speed=10, accel=100)
    c.drive(); run(c, 2)
    radius = TruckController.WHEEL_RADIUS_UNITS * 2.0
    assert c.wheel_angle[0] * radius == pytest.approx(c.distance, rel=0.02)
    assert all(a == pytest.approx(c.wheel_angle[0]) for a in c.wheel_angle)


def test_wheels_stop_when_truck_stops():
    c = TruckController(accel=100, brake=100); c.drive(); run(c, 1); c.stop(); run(c, 1)
    a = c.wheel_angle[0]; run(c, 1)
    assert c.wheel_angle[0] == a


def test_stops_at_table_edge():
    c = TruckController(heading_deg=-90, bounds=(-10, 10, -10, 10), max_speed=20, accel=100)
    c.drive(); run(c, 3)
    assert c.x <= 10 and c.hit_edge is False or c.speed == 0
    assert c.x == pytest.approx(10, abs=0.01) and c.speed == 0


def test_steering_changes_heading_only_when_moving():
    c = TruckController(); c.steer = 1.0
    run(c, 1)
    assert c.heading == 0
    c.drive(); run(c, 2)
    assert c.heading > 1


def test_large_dt_is_clamped():
    c = TruckController(accel=100); c.drive(); c.update(5.0)
    assert c.speed <= 100 * 0.05 + 1e-9


def test_spring_settles():
    s = SpringState(pos=0.2)
    for _ in range(600):
        s.step(1 / 60, 0)
    assert abs(s.pos) < 1e-3


def test_suspension_responds_while_driving_and_stays_bounded():
    c = TruckController(max_speed=10, accel=100); c.drive()
    peak = 0.0
    for _ in range(300):
        c.update(1 / 60); peak = max(peak, abs(c.body_bob), abs(c.body_pitch_deg) / 100)
    assert peak > 0.001                              # visible motion
    assert all(abs(s.pos) < 0.5 for s in c.springs)  # but stable
    assert all(0.5 < L < 1.6 for L in c.spring_lengths())


def test_state_machine_blocks_invalid_transitions():
    sm = StateManager()
    assert not sm.go(State.TRUCK_SPAWNED)            # cannot jump from INITIALIZING
    assert sm.go(State.CAMERA_READY)
    assert not sm.go(State.TRANSFORMING)
    assert sm.state == State.CAMERA_READY


def test_state_machine_full_flow():
    sm = StateManager()
    for s in (State.CAMERA_READY, State.HAND_DETECTED, State.DRAWING, State.DRAWING_COMPLETE,
              State.RECOGNIZING, State.VEHICLE_RECOGNIZED, State.TRANSFORMING, State.TRUCK_SPAWNED,
              State.TRUCK_MOVING, State.TRUCK_IDLE):
        assert sm.go(s), s
    assert sm.truck_active and not sm.can_draw


def test_no_duplicate_spawn():
    sm = StateManager()
    sm.force(State.TRUCK_MOVING)
    assert not sm.go(State.TRANSFORMING)
    assert not sm.go(State.VEHICLE_RECOGNIZED)


def test_recognition_failed_recoverable():
    sm = StateManager()
    sm.force(State.RECOGNIZING)
    assert sm.go(State.RECOGNITION_FAILED)
    assert sm.go(State.DRAWING)


def test_reverse_gear_moves_backward_and_brakes():
    c = TruckController(heading_deg=-90, max_speed=10, accel=50, brake=50)
    c.reverse()
    run(c, 1.0)
    assert c.speed < -5.0 and c.x < -3.0 and c.wheel_angle[0] < 0
    c.stop()
    run(c, 1.0)
    assert c.speed == 0.0


def test_obstacle_detector_stops_on_object_and_clears():
    import cv2
    import numpy as np
    from ar.ar_manager import ARManager
    from camera.synthetic_camera import SyntheticCamera
    from physics.obstacle_detector import ObstacleDetector

    cam = SyntheticCamera(with_marker=False)
    _, clean_frame = cam.read()
    ar = ARManager(cam.width, cam.height)
    ar.pose = cam.pose
    ctrl = TruckController(x=-10.0, y=0.0, heading_deg=-90.0, scale_cm_per_unit=2.5)

    det = ObstacleDetector(confirm_frames=3, clear_frames=3)
    det.calibrate_from_frame(clean_frame, ar, ctrl)

    # Bare countertop -> path clear
    for _ in range(4):
        st = det.update(clean_frame, ar, ctrl)
    assert not st.blocked and st.roi_px is not None

    # Place a bright dark-blue mug/box directly in the bumper look-ahead ROI
    blocked_frame = clean_frame.copy()
    x0, y0, x1, y1 = st.roi_px
    cv2.rectangle(blocked_frame, (x0, y0), (x1, y1), (180, 30, 20), -1)
    cv2.rectangle(blocked_frame, (x0 + 4, y0 + 4), (x1 - 4, y1 - 4), (240, 220, 40), 3)
    for _ in range(3):
        st = det.update(blocked_frame, ar, ctrl)
    assert st.blocked

    # Remove the object -> clears smoothly
    for _ in range(4):
        st = det.update(clean_frame, ar, ctrl)
    assert not st.blocked


def test_speed_gears_and_smooth_steering():
    c = TruckController(max_speed=10, accel=50, brake=50)
    assert c.speed_level == 2
    assert c.adjust_speed_level(-5) == 1
    assert c.gear_multiplier == pytest.approx(0.60)
    c.drive()
    run(c, 1.0)
    assert c.speed == pytest.approx(6.0, abs=0.1)

    assert c.adjust_speed_level(+10) == 4
    c.drive()
    run(c, 1.0)
    assert c.speed == pytest.approx(20.0, abs=0.2)

    # Steering ramps smoothly instead of snapping instantly
    c.steer = 1.0
    c.update(1 / 60)
    assert 0.0 < c._steer_smooth < 0.5


def test_obstacle_advisor_and_ar_road_overlay():
    import cv2
    from ar.ar_manager import ARManager
    from camera.synthetic_camera import SyntheticCamera
    from graphics.road_overlay import draw_ar_road
    from physics.obstacle_detector import ObstacleDetector

    cam = SyntheticCamera(with_marker=False)
    _, clean_frame = cam.read()
    ar = ARManager(cam.width, cam.height)
    ar.pose = cam.pose
    ctrl = TruckController(x=-6.0, y=0.0, heading_deg=-90.0, scale_cm_per_unit=2.5)

    det = ObstacleDetector(confirm_frames=2, clear_frames=2)
    det.calibrate_from_frame(clean_frame, ar, ctrl)

    # Clear path road renders on top of frame
    clear_st = det.update(clean_frame, ar, ctrl)
    out_clear = draw_ar_road(clean_frame.copy(), ar, ctrl, clear_st, show_road=True)
    assert (out_clear != clean_frame).any()

    # Block bumper ROI and block left flank so advisor prefers right side
    blocked = clean_frame.copy()
    x0, y0, x1, y1 = clear_st.roi_px
    cv2.rectangle(blocked, (x0, y0), (x1, y1), (200, 30, 20), -1)
    lr = det._zone_roi(blocked.shape, ar, ctrl, (2.0, 4.8), (-3.2, -1.2))
    if lr is not None:
        cv2.rectangle(blocked, (lr[0], lr[1]), (lr[2], lr[3]), (20, 20, 210), -1)
    for _ in range(2):
        st = det.update(blocked, ar, ctrl)
    assert st.blocked
    assert st.suggest_side in ("left", "right")
    assert st.suggestion_text

    out_detour = draw_ar_road(blocked.copy(), ar, ctrl, st, show_road=True)
    assert (out_detour != blocked).any()


def test_generated_model_has_required_parts(tmp_path):
    from vehicle.truck_model import generate
    glb = generate(tmp_path / "models" / "monster_truck")
    data = glb.read_bytes()
    magic, version, length = struct.unpack("<III", data[:12])
    assert magic == 0x46546C67 and version == 2 and length == len(data)
    jlen = struct.unpack("<I", data[12:16])[0]
    doc = json.loads(data[20:20 + jlen])
    names = {n["name"] for n in doc["nodes"]}
    for need in ["wheel_FL", "wheel_FR", "wheel_RL", "wheel_RR", "spring_FL", "spring_RR", "body_group",
                 "axle_front", "axle_rear", "body_red", "glass", "headlights", "taillights",
                 "roof_lights", "chassis", "chrome", "tire_FL", "rim_FL", "hub_FL"]:
        assert need in names, need
    assert len(doc["materials"]) >= 10
