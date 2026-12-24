"""Recognition tests: valid vehicle sketches pass, invalid shapes are rejected."""
import cv2
import numpy as np
import pytest

from recognition.vehicle_detector import detect_vehicle
from scripts.make_sample_sketch import sample_sketch

H, W = 360, 640


def blank():
    return np.zeros((H, W), np.uint8)


def test_sample_sketch_recognized():
    r = detect_vehicle(sample_sketch())
    assert r.recognized, r.reason
    assert len(r.wheels) == 2 and r.confidence > 0.55
    assert r.facing == 1 and abs(r.angle_deg) < 5
    assert 350 < r.width < 450


def test_mirrored_sketch_faces_left():
    r = detect_vehicle(sample_sketch(facing_right=False))
    assert r.recognized, r.reason
    assert r.facing == -1


def test_empty_drawing_rejected():
    r = detect_vehicle(blank())
    assert not r.recognized and r.reason


def test_single_circle_rejected():
    m = blank(); cv2.circle(m, (320, 180), 80, 255, 5)
    assert not detect_vehicle(m).recognized


def test_rectangle_without_wheels_rejected():
    m = blank(); cv2.rectangle(m, (100, 120), (540, 250), 255, 5)
    r = detect_vehicle(m)
    assert not r.recognized and "wheel" in r.reason.lower()


def test_one_wheel_rejected():
    m = sample_sketch()
    cv2.circle(m, (450, 255), 50, 0, -1)         # erase second wheel
    cv2.line(m, (410, 250), (490, 250), 255, 5)
    assert not detect_vehicle(m).recognized


def test_scribble_rejected():
    rng = np.random.default_rng(2)
    m = blank()
    pts = rng.integers(50, 300, (30, 2)).astype(np.int32) * np.array([2, 1])
    cv2.polylines(m, [pts.reshape(-1, 1, 2)], False, 255, 4)
    assert not detect_vehicle(m).recognized


def test_tall_shape_rejected():
    m = blank()
    cv2.rectangle(m, (250, 30), (350, 330), 255, 5)
    cv2.circle(m, (260, 300), 25, 255, 4); cv2.circle(m, (340, 300), 25, 255, 4)
    assert not detect_vehicle(m).recognized


def test_wheels_too_different_in_size_rejected():
    m = blank()
    cv2.polylines(m, [np.array([[110, 250], [110, 150], [530, 150], [530, 250]], np.int32)], False, 255, 5)
    cv2.circle(m, (190, 255), 55, 255, 5)
    cv2.circle(m, (450, 255), 18, 255, 5)
    assert not detect_vehicle(m).recognized
