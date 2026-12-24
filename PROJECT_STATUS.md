# TURBO — Project Status & Testing Report

**Last Updated:** 2026-12-25
**Current Phase:** All Phases (01 – 10) Implemented & Automated Verification Passed; Ready for Owner Live Physical Walkthrough

---

## 1. Phase Completion Summary

| Phase | Name | Status | Verification |
|-------|------|--------|--------------|
| 01 | Environment Setup | Completed | Python 3.11.9 `.venv`, all packages verified, real `Integrated Camera` opened at `1280x720` |
| 02 | Real-Time Hand Tracking | Completed | MediaPipe `HandLandmarker` verified on real webcam frames; One-Euro Filter & multi-landmark gesture tests passed |
| 03 | Finger Drawing Engine | Completed | Chaikin curve smoothing, `#00A8FF` electric-blue neon glow, multi-stroke undo/redo/clear tested |
| 04 | Camera Calibration & Tabletop Tracking | Completed | ArUco (`DICT_4X4_50` ID 0) & 4-point A4 planar PnP/homography verified (`0.3 px` placement accuracy) |
| 05 | Vehicle Sketch Recognition | Completed | Side-view vehicle detector + wheel circularity/ellipse validator accepts valid trucks (`96%` confidence) and rejects scribbles/circles/boxes |
| 06 | 3D Monster Truck Creation | Completed | 15-node articulated glTF 2.0 `.glb` + PBR textures procedurally generated (`monster_truck.glb`) |
| 07 | 3D Rendering Engine | Completed | Single-window Panda3D AR compositor over live webcam background with 2048x2048 directional shadow catcher & contact shadows |
| 08 | Augmented Reality Integration | Completed | Matched `PerspectiveLens` intrinsics/extrinsics to calibrated `PlanePose`, wheel-contact tabletop placement, 2D hand-hull occlusion |
| 09 | Vehicle Animation & Physics | Completed | 4-wheel spin locked to distance, 4-corner spring-damper suspension bob/pitch/roll, smooth accel/brake/steering, dust & light glows |
| 10 | Final Application Interface | Completed | Dark graphite UI (`MainWindowUI`) with live telemetry sidebar, 10 controls, settings panel, and keyboard shortcuts |

---

## 2. Automated Test Results

- **Unit & Component Tests (`pytest tests`):** **57 / 57 PASSED**
  - `tests/test_camera.py` (4 passed)
  - `tests/test_tracking.py` (8 passed)
  - `tests/test_drawing.py` (7 passed)
  - `tests/test_recognition.py` (9 passed)
  - `tests/test_calibration.py` (11 passed)
  - `tests/test_coordinates.py` (3 passed)
  - `tests/test_vehicle.py` (15 passed)
- **End-to-End 3D AR Pipeline Self-Test (`python scripts/selftest.py`):** **12 / 12 PASSED**
  - Renderer startup, 15-part GLB truck load, camera startup, live ArUco marker pose calibration, glowing blue sketch rendering, vehicle recognition (`96%`), spark transformation fade, sub-pixel tabletop placement (`0.3 px` error), 4-wheel rotation, forward driving, suspension spring animation, and smooth braking to `TRUCK_IDLE`.
  - Rendered stage screenshots saved in `logs/selftest/` (`01_calibrated.png` through `06_stopped.png`).
- **Real Hardware Webcam + MediaPipe Smoke Test:** **PASSED**
  - Opened Windows `Integrated Camera` via DirectShow at `1280x720`, captured live frames, and executed `HandTracker.process()` without errors.

---

## 3. Hardware-Dependent Manual Verification Checklist (For Owner)

Because physical finger movement over a real kitchen countertop requires a human in front of the camera, please verify the final interactive loop manually:

- [ ] Launch `run.bat` (or `.\.venv\Scripts\python main.py`).
- [ ] Place printed 10 cm `assets/aruco_marker_0.png` (or an A4 sheet for **Calibrate 4 Points**) flat on your countertop and click **Calibrate Marker**.
- [ ] Hold up your index finger (other fingers curled) and draw a side-view truck body + two round wheels (see `assets/sample_sketch.png`).
- [ ] Pause ~2 seconds and watch the glowing sketch burst into sparks and transform into the 3D Monster Truck driving across your countertop.
- [ ] Use the **Arrow Keys** (`Up`, `Down`, `Left`, `Right`) once stopped to drive and steer the truck around the tabletop.

---

## 4. Known Limitations (Documented Transparently)

1. **Single RGB Webcam Depth & Hand Occlusion:** A standard monocular RGB webcam has no physical depth sensor. Tabletop placement relies on planar calibration (`Z = 0` plane via ArUco marker or 4-point A4 sheet). Hand-over-truck occlusion uses a 2D convex-hull hand cutout (`Settings -> Hand occludes truck`), which draws your hand in front of the truck whenever they overlap rather than true per-pixel 3D depth occlusion.
2. **Controlled Side-View Sketch Recognition:** Initial vehicle recognition is designed for a recognizable side-view vehicle sketch (elongated body aspect `1.4–4.5` with two circular wheels near the bottom), not arbitrary 3/4 perspective or top-down car drawings.
3. **Procedural GLB Without `.blend` File:** Because Blender is not installed on this machine (and `D:` had ~2.4 GB free), `scripts/generate_truck_model.py` generates the articulated glTF 2.0 `monster_truck.glb` and textures directly in Python + NumPy rather than saving a `.blend` file.
4. **Fixed Camera After 4-Point Calibration:** Live camera movement updates the 3D view only while **Marker tracked** mode sees the ArUco marker; **4-Point Calibration** assumes the webcam stays fixed.
