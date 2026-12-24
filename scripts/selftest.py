"""End-to-end self-test of the full pipeline without a person in front of the camera.

It uses a SYNTHETIC camera (a rendered countertop with an ArUco marker) and injects a drawn
sketch directly into the drawing engine. Everything after that is the real code path:
recognition -> placement -> transformation -> 3D rendering -> driving.

Hand tracking and the real webcam are NOT exercised here (they need manual verification).
Usage: python scripts/selftest.py   (saves screenshots to logs/selftest/)
"""
import math
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import config
from scripts.make_sample_sketch import sample_strokes

OUT = config.LOG_DIR / "selftest"


def step(app, n=1):
    for _ in range(n):
        app.taskMgr.step()


def shot(app, name):
    from panda3d.core import Filename, PNMImage

    OUT.mkdir(parents=True, exist_ok=True)
    app.graphicsEngine.renderFrame()
    app.graphicsEngine.renderFrame()
    pnm = PNMImage()
    target = Filename.fromOsSpecific(str(OUT / f"{name}.png"))
    if app.win.getScreenshot(pnm):
        pnm.write(target)


def main():
    from app.application import build_app, setup_logging
    from app.state_manager import State
    from camera.synthetic_camera import SyntheticCamera

    setup_logging()
    results = []

    def check(name, ok, detail=""):
        results.append((name, ok))
        print(f"[{'PASS' if ok else 'FAIL'}] {name} {detail}")

    app = build_app(test_mode=True, offscreen=True, size=(1400, 820))
    seen = set()
    app.sm.listeners.append(lambda _old, new: seen.add(new))

    check("renderer started", app.win is not None)
    check("truck model loaded", not app.model_error, app.model_error)
    app.ar = None
    cam = SyntheticCamera()
    check("camera source started", app.start_camera(cam))
    app.on_action("calib_marker")
    t0 = time.time()
    while time.time() - t0 < 6 and not (app.ar and app.ar.mode == app.ar.MARKER):
        time.sleep(0.015)
        step(app)
    check("marker calibration", app.ar.mode == app.ar.MARKER, app.ar.status_text())
    shot(app, "01_calibrated")

    # Draw the sample sketch, placed left of the marker on the table.
    ox, oy = 340, 330
    for s in sample_strokes(True, offset=(ox, oy), scale=0.5):
        app.engine.begin()
        for p in s:
            app.engine.add_point(*p)
        app.engine.end()
    app.last_stroke_end = time.time()
    app.sm.force(State.HAND_DETECTED)
    step(app, 4)
    shot(app, "02_drawing")

    # Trigger auto-recognition by aging last_stroke_end past the 1.8 s idle pause.
    app.last_stroke_end = time.time() - 5.0
    captured_transform = False
    for _ in range(300):
        if app.sm.state == State.TRUCK_MOVING:
            break
        time.sleep(0.012)
        step(app)
        if app.sm.state == State.TRANSFORMING and app.transform_t > 0.75 and not captured_transform:
            shot(app, "03_transforming")
            captured_transform = True

    check("vehicle recognized", app.recog_result is not None and app.recog_result.recognized,
          getattr(app.recog_result, "reason", ""))
    check("transformation happened", State.TRANSFORMING in seen)
    check("truck spawned and moving", app.sm.state == State.TRUCK_MOVING, app.sm.state.name)

    # Truck must be placed at the drawing: compare projected ground point with sketch wheel midpoint.
    rec = app.recog_result
    mid = ((rec.wheels[0].cx + rec.wheels[1].cx) / 2, (rec.wheels[0].cy + rec.wheels[1].cy) / 2 + rec.wheels[0].r)
    c0 = (app.ctrl.x, app.ctrl.y)
    px, py = app.ar.table_to_pixel(*c0)
    err = math.hypot(px - mid[0], py - mid[1])
    check("truck spawns at drawing location (<60 px)", err < 60, f"error {err:.1f}px")
    shot(app, "04_spawned")

    wa = list(app.ctrl.wheel_angle)
    for _ in range(90):
        time.sleep(0.012)
        step(app)
    shot(app, "05_driving")
    check("wheels rotate", app.ctrl.wheel_angle[0] > wa[0] + 0.5)
    check("truck moved forward", math.hypot(app.ctrl.x - c0[0], app.ctrl.y - c0[1]) > 2.0)
    check("suspension animates", max(abs(s.pos) for s in app.ctrl.springs) > 1e-4)

    t0 = time.time()
    while time.time() - t0 < 14 and app.sm.state != State.TRUCK_IDLE:
        time.sleep(0.008)
        step(app)
    check("truck stops smoothly (idle)", app.sm.state == State.TRUCK_IDLE, app.sm.state.name)
    shot(app, "06_stopped")

    n_ok = sum(1 for _, ok in results if ok)
    print(f"\n{n_ok}/{len(results)} checks passed. Screenshots in {OUT}")
    app.cleanup()
    return 0 if n_ok == len(results) else 1


if __name__ == "__main__":
    sys.exit(main())
