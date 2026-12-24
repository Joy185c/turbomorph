"""Tracking tests: One Euro filter and gesture detection on synthetic hand landmarks."""
import numpy as np

from tracking.coordinate_smoother import OneEuroFilter, PointSmoother
from tracking.gesture_detector import Gesture, GestureDetector, classify_raw

# direction of each finger's base (MCP) positions in a normalized hand: x offsets
_FINGERS = {"index": (5, -0.06), "middle": (9, -0.02), "ring": (13, 0.02), "pinky": (17, 0.06)}


def make_hand(extended):
    """Build 21 landmarks (x right, y down). `extended` = set of finger names that are straight."""
    lm = np.zeros((21, 2))
    lm[0] = (0.5, 0.9)                                  # wrist
    lm[1:5] = [(0.44, 0.84), (0.41, 0.78), (0.39, 0.73), (0.37, 0.69)]   # thumb
    for name, (base, dx) in _FINGERS.items():
        x0 = 0.5 + dx
        mcp = np.array([x0, 0.72])
        if name in extended:
            seg = np.array([0, -0.08])
            lm[base] = mcp; lm[base + 1] = mcp + seg; lm[base + 2] = mcp + 2 * seg; lm[base + 3] = mcp + 3 * seg
        else:   # curled: tip folds back down towards the palm
            lm[base] = mcp
            lm[base + 1] = mcp + (0, -0.06)
            lm[base + 2] = mcp + (0, -0.03)
            lm[base + 3] = mcp + (0, 0.02)
    return lm


def test_pointing_gesture():
    assert classify_raw(make_hand({"index"})) == Gesture.POINT


def test_open_hand_and_fist():
    assert classify_raw(make_hand({"index", "middle", "ring", "pinky"})) == Gesture.OPEN
    assert classify_raw(make_hand(set())) == Gesture.FIST


def test_two_fingers_not_drawing():
    assert classify_raw(make_hand({"index", "middle"})) == Gesture.OTHER


def test_temporal_vote_ignores_single_bad_frame():
    det = GestureDetector(window=5)
    for _ in range(5):
        det.update(make_hand({"index"}))
    det.update(make_hand({"index", "middle", "ring", "pinky"}))    # one noisy frame
    assert det.is_drawing


def test_hand_loss_resets():
    det = GestureDetector()
    for _ in range(5):
        det.update(make_hand({"index"}))
    det.update(None)
    assert det.current == Gesture.NONE and not det.is_drawing


def test_clear_gesture_requires_hold():
    det = GestureDetector()
    open_hand = make_hand({"index", "middle", "ring", "pinky"})
    for _ in range(10):
        det.update(open_hand)
    assert not det.clear_requested
    for _ in range(40):
        det.update(open_hand)
    assert det.clear_requested


def test_one_euro_filter_reduces_jitter():
    rng = np.random.default_rng(0)
    f = OneEuroFilter(min_cutoff=1.0, beta=0.0)
    raw = 100 + rng.normal(0, 3, 200)
    out = np.array([f(v, i / 30) for i, v in enumerate(raw)])
    assert out[30:].std() < raw[30:].std() * 0.6


def test_one_euro_follows_fast_motion():
    s = PointSmoother(1.5, 0.05)
    last = 0
    for i in range(60):
        last = s(i * 10.0, 0, i / 30)[0]
    assert abs(last - 590) < 40            # small lag while moving fast


def test_gesture_rc_commands_drive_stop_reverse():
    from tracking.gesture_detector import GestureRCController

    rc = GestureRCController(window=3)
    # Open palm -> Drive forward
    palm = np.column_stack([make_hand({"index", "middle", "ring", "pinky"}), np.zeros(21)])
    for _ in range(3):
        cmd = rc.update(palm)
    assert cmd["mode"] == "drive" and cmd["throttle"] > 0

    # Closed fist -> Stop / Brake
    fist = np.column_stack([make_hand(set()), np.zeros(21)])
    for _ in range(3):
        cmd = rc.update(fist)
    assert cmd["mode"] == "stop" and cmd["throttle"] == 0.0

    # Two fingers -> Reverse
    two = np.column_stack([make_hand({"index", "middle"}), np.zeros(21)])
    for _ in range(3):
        cmd = rc.update(two)
    assert cmd["mode"] == "reverse" and cmd["throttle"] < 0
