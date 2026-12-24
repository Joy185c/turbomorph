# Changelog

## [1.0.0] - 2026-12-25

### Added
- **Phase 01 (Environment & Foundation):** Configured Python 3.11 virtual environment, `config.py`, rotating file logger (`logs/turbo.log`), `run.bat`, and threaded DirectShow 720p `Webcam` module.
- **Phase 02 (Hand Tracking):** Integrated MediaPipe `HandLandmarker` (21 landmarks), `OneEuroFilter` fingertip smoothing, multi-landmark `GestureDetector` with temporal majority voting, and live skeleton/fingertip overlay.
- **Phase 03 (Finger Drawing Engine):** Built multi-stroke `DrawingEngine` with Chaikin curve smoothing, minimum-distance jitter filtering, undo/redo/clear history, colour presets, sensitivity control, and multi-layer electric-blue neon glow compositing.
- **Phase 04 (Camera Calibration & Tabletop Tracking):** Added `CameraIntrinsics` (FOV estimation + chessboard calibration loader/saver), printable ArUco marker generator/detector (`DICT_4X4_50`), 4-point A4 sheet planar calibration, and homography/PnP `PlanePose` pixel-to-tabletop mapper.
- **Phase 05 (Vehicle Sketch Recognition):** Implemented contour cleaning, hole/blob circularity & ellipse wheel detection, side-view body validation, cab-hump facing direction heuristic, confidence scoring, and transformation particle sparks.
- **Phase 06 (3D Monster Truck Model):** Created deterministic procedural glTF 2.0 `.glb` generator (`vehicle/truck_model.py`) producing a 15-node articulated red-and-black Monster Truck with treaded tires, 6-spoke rims, hubs, yellow coil springs, solid axles, suspension links, chassis, glass, chrome grille, and emissive headlights/taillights/roof lights.
- **Phase 07 (3D Rendering Engine):** Built single-window Panda3D `Compositor` and `SceneManager` rendering the 3D Monster Truck over the live webcam feed with directional 2048x2048 shadow mapping, multiplicative ground shadow catcher, contact shadow blob, dust particles, and light glows.
- **Phase 08 (Augmented Reality Integration):** Matched Panda3D `PerspectiveLens` intrinsics and camera extrinsics to `PlanePose`, mapped recognized wheel ground-contact points to 3D tabletop coordinates/heading/scale, and added optional 2D hand-hull occlusion layer.
- **Phase 09 (Vehicle Animation & Physics):** Implemented `TruckController` with delta-time acceleration/braking, bicycle-model arrow-key steering, distance-locked 4-wheel spin, 4-corner spring-damper suspension bob/pitch/roll, micro-bump ground response, and tabletop boundary stopping.
- **Phase 10 (Desktop Interface & Documentation):** Built dark graphite UI (`MainWindowUI`) with live telemetry sidebar, technology badges, 10 interactive controls, settings popover, keyboard shortcuts, 57 unit tests, end-to-end AR `selftest.py`, `README.md`, `USER_GUIDE.md`, and `PROJECT_STATUS.md`.
