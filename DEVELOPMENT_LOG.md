# TURBO Development Log

## 1. Environment & Dependency Decisions

- **Operating System & Hardware:** Windows 11 (Build 26300), ~7.8 GB RAM, Intel UHD Integrated Graphics, built-in `Integrated Camera`, ~2.4 GB free disk space on `D:`.
- **Python Version Selection:** The machine had Python 3.14 (default) and Python 3.11.9 installed. Because `mediapipe`, `panda3d`, and `panda3d-gltf` provide verified binary wheels for Python 3.11 (and not yet for 3.14), the virtual environment `D:\Turbo\.venv` was created using `py -3.11`.
- **OpenCV Package:** Installed `opencv-contrib-python` (5.1.0.95) to ensure `cv2.aruco` (`ArucoDetector`, `DICT_4X4_50`, subpixel corner refinement) is included alongside standard OpenCV vision routines.
- **Integrated Panda3D Interface vs. PySide6:** Following Section 3 of the specification (*"Alternatively, use a well-structured Panda3D application interface if that results in a more reliable integrated application"*), the UI was built directly inside the single Panda3D window using a Pillow RGBA overlay DisplayRegion (`graphics/renderer.py` + `interface/main_window.py`). This avoids dual event-loop / OpenGL context sharing fragility on Intel integrated GPUs, saves ~300 MB of disk space on a 2.4 GB drive, and guarantees 100% single-window AR compositing.
- **Procedural 3D Monster Truck Generation:** Blender was not installed on the system (`where.exe blender` and `C:\Program Files\Blender Foundation` were absent) and disk space was tight. Rather than blocking on an external install or using a placeholder primitive, `vehicle/truck_model.py` procedurally builds a 15-node hierarchical glTF 2.0 binary (`assets/models/monster_truck/monster_truck.glb`) with PBR textures (`tire.png`, `body_paint.png`) and 12 PBR materials:
  - Separate articulated wheel assemblies (`wheel_FL`, `wheel_FR`, `wheel_RL`, `wheel_RR`), each with lathed tires, 28 tread lugs + staggered shoulder lugs, 6-spoke metallic rims, and red hubs with 6 lug nuts.
  - Separate coil spring meshes (`spring_FL` .. `spring_RR`) that compress/extend dynamically with suspension travel.
  - Front and rear solid axles with differentials and upper/lower suspension links (`axle_front`, `axle_rear`).
  - `body_group` containing red pickup bodywork + wheel-arch flares, black roof/bumpers/hood scoop/side steps/light bar, chrome grille bars, semi-transparent windshield & side glass, steel ladder chassis, and emissive headlights, taillights, and roof lights.
  - *Note:* Because Blender is not installed locally, no `.blend` source file is generated; `scripts/generate_truck_model.py` deterministically regenerates the `.glb` and textures from Python.

## 2. Architecture & Real-Time Pipeline

- **Threaded Camera & Vision Separation (`camera/webcam.py`, `app/pipeline.py`):**
  - `Webcam` runs a daemon thread using DirectShow (`cv2.CAP_DSHOW`) and MJPG at 1280x720 so frame reads never block rendering.
  - `VisionWorker` runs MediaPipe `HandLandmarker` (VIDEO mode) and `ArucoTracker` asynchronously on the latest frame ID so 3D rendering and vehicle physics stay responsive even when CPU hand inference takes 20–35 ms.
- **Smoothing & Gesture Stability (`tracking/coordinate_smoother.py`, `tracking/gesture_detector.py`):**
  - Fingertip pixel coordinates pass through a 2D **One-Euro Filter**, reducing stationary jitter while adding minimal lag during fast drawing strokes.
  - Gestures check both wrist-distance ratios (`tip` vs `PIP`) and finger straightness (`|MCP - tip|` vs segment sum) across all four fingers, followed by a 5-frame majority vote (60% hysteresis). Holding an open palm for ~30 frames (~1 s) triggers canvas clear.
- **Neon Glow Rendering (`drawing/drawing_engine.py`, `drawing/neon_effect.py`):**
  - Strokes are smoothed with Chaikin corner-cutting and rendered with a three-layer glow: half-resolution dual-Gaussian outer bloom (`#00A8FF` electric blue), full-resolution coloured stroke body, and eroded white-hot inner core.
- **AR Calibration & Perspective Matching (`calibration/`, `ar/`):**
  - Supports both **live ArUco marker pose tracking** (`cv2.SOLVEPNP_IPPE_SQUARE` on a 10 cm `DICT_4X4_50` ID-0 marker with EMA pose smoothing) and **4-point tabletop calibration** (`cv2.SOLVEPNP_IPPE` on an A4 sheet).
  - `SceneManager.set_camera` configures Panda3D's `PerspectiveLens` focal length, film size, principal-point film offset, and 4x4 camera extrinsic matrix directly from `PlanePose`, achieving sub-pixel alignment (`0.3 px` error in automated verification).
- **Compositing, Ground Contact & Hand Occlusion (`graphics/renderer.py`, `graphics/scene_manager.py`):**
  - Four ordered Panda3D DisplayRegions stack: `sort=-10` live webcam background, `sort=0` 3D truck + multiplicative shadow catcher plane + soft ambient-occlusion contact shadow + billboard dust particles + additive headlight/roof-light glows, `sort=5` optional 2D convex-hull hand occlusion cutout, and `sort=10` dark graphite UI overlay.
- **Debugging Discoveries Fixed During Testing:**
  1. Fixed synthetic camera marker border scaling so inner ArUco square matches `ARUCO_MARKER_SIZE_CM` (10.0 cm).
  2. Tightened `StateManager.can_draw` so drawing is locked while a 3D truck is active (`TRUCK_IDLE`), preventing drawing and vehicle animation from interfering.
  3. Renamed `TurboApp.shutdown()` to `TurboApp.cleanup()` to avoid overriding Panda3D `ShowBase.shutdown()`.
  4. Guarded `self.mouseWatcherNode` when running in Panda3D offscreen buffer mode and clamped frame `dt` to `0.05 s` so screenshot I/O pauses never skip transformation frames.
