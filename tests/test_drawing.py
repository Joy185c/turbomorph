"""Drawing engine tests."""
import numpy as np

from drawing.drawing_engine import DrawingEngine, chaikin


def stroke(e, pts):
    e.begin()
    for p in pts:
        e.add_point(*p)
    e.end()


def test_stroke_recorded_and_jitter_ignored():
    e = DrawingEngine(min_distance=5)
    e.begin()
    assert e.add_point(10, 10)
    assert not e.add_point(11, 11)          # < 5 px away -> ignored
    assert e.add_point(30, 30)
    e.end()
    assert len(e.strokes) == 1 and len(e.strokes[0]) == 2


def test_single_point_stroke_discarded():
    e = DrawingEngine()
    e.begin(); e.add_point(5, 5); e.end()
    assert e.is_empty


def test_multiple_strokes_undo_redo_clear():
    e = DrawingEngine()
    stroke(e, [(0, 0), (50, 0), (100, 0)])
    stroke(e, [(0, 50), (50, 50), (100, 50)])
    assert len(e.strokes) == 2
    assert e.undo() and len(e.strokes) == 1
    assert e.redo() and len(e.strokes) == 2
    e.clear()
    assert e.is_empty and not e.undo()


def test_points_ignored_when_not_drawing():
    e = DrawingEngine()
    assert not e.add_point(1, 1)


def test_chaikin_smooths_and_keeps_endpoints():
    pts = [(0, 0), (10, 10), (20, 0)]
    out = chaikin(pts, 2)
    assert len(out) > len(pts)
    assert tuple(out[0]) == (0, 0) and tuple(out[-1]) == (20, 0)


def test_render_mask_and_glow():
    e = DrawingEngine()
    stroke(e, [(50, 100), (150, 100), (250, 120)])
    mask = e.render_mask((200, 300))
    assert mask.shape == (200, 300) and mask.sum() > 0
    frame = np.full((200, 300, 3), 90, np.uint8)
    out = e.draw_on(frame.copy())
    # Electric blue = BGR (255, 168, 0): blue channel must dominate along the stroke.
    px = out[100, 150]
    assert px[0] > px[2] + 40
    assert (out != frame).any()
    # Far from the stroke the image is unchanged by more than the soft glow.
    assert np.abs(out[10, 10].astype(int) - 90).max() <= 2


def test_color_change():
    e = DrawingEngine()
    e.set_color((0, 255, 0))
    stroke(e, [(10, 50), (200, 50)])
    out = e.draw_on(np.zeros((100, 220, 3), np.uint8))
    assert out[50, 100, 1] > 150


def test_circle_autosnaps_to_wheel_and_body_completes_vehicle():
    import math
    from drawing.auto_sketch import AutoSketchSession

    e = DrawingEngine()
    sess = AutoSketchSession()

    # 1. Draw an almost-closed 'C' circle (280 degrees) -> auto-creates Wheel 1
    c1 = [(220 + 42 * math.cos(a), 320 + 42 * math.sin(a)) for a in np.linspace(0.0, math.radians(285), 28)]
    stroke(e, c1)
    kind1, w1 = sess.on_stroke_finished(e)
    assert kind1 == "wheel_snapped" and len(sess.wheels) == 1
    assert e.is_empty  # raw circle stroke replaced by SnappedWheel

    # 2. Draw second circle beside it -> auto-creates Wheel 2
    c2 = [(440 + 44 * math.cos(a), 322 + 44 * math.sin(a)) for a in np.linspace(0.0, math.radians(340), 30)]
    stroke(e, c2)
    kind2, w2 = sess.on_stroke_finished(e)
    assert kind2 == "wheel_snapped" and len(sess.wheels) == 2

    # 3. Draw truck body arch above the 2 wheels -> completes vehicle!
    body = [(160, 290), (160, 230), (240, 225), (260, 155), (370, 155), (400, 225), (500, 235), (500, 290)]
    stroke(e, body)
    kind3, veh = sess.on_stroke_finished(e)
    assert kind3 == "vehicle_ready" and veh.recognized and len(veh.wheels) == 2

    # Render overlay produces valid non-black ink & wheel graphics
    canvas = np.full((480, 640, 3), 210, dtype=np.uint8)
    sess.render_overlay(canvas, e, fade=1.0)
    assert (canvas != 210).any()
