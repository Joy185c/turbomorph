# Changelog

## [1.6.0] - 2026-12-25

### Added
- **Decoupled 4-Wheel Independent Off-Road Physics Engine (`web/crawler_physics.js`, `turbo-ar-v16`):**
  - Independent `FL`/`FR`/`RL`/`RR` ground contact sampling, spring-damper compression/rebound forces, anti-roll sway bar, traction scaling by grounded wheels, and per-wheel visual offset/spin.
  - Physically driven **sequential stair climbing** (front axle contacts & climbs Step 1 → natural nose-up pitch → rear axle climbs → stabilizes flat on top landing) verified by standalone unit tests.
  - **Obstacle Traversal Intelligence (`classifyObstacle`):** Classifies obstacles into `climb_over`, `slow_down`, `drive_around` (left/right), `stop`, or `reverse` against real wheel clearance limits.
  - **Impact Collision & Optional Visual Damage:** Speed/direction recoil, pitch shock, rear wheel lift, chassis vibration, cumulative `damage` (scuff darkening & headlight flicker past `55%`), and sparks.
  - **Optional `Test Stairs & Rocks` Toggle (`#togTerrain`, Off by default):** Spawns matching 3D 4-step staircase, uneven rock bumps, and tall impassable wall right in front of the truck on demand while preserving the pure real-camera floor by default.
  - **5 Standalone Unit Tests (`tests/test_crawler_physics.mjs`):** All 5/5 passed (independent wheel articulation, sequential stair climb, traversal AI, wall collision/damage, rollover/recovery).

## [1.4.0] - 2026-12-25

### Added
- **Incremental ROOM RACER / TURBO AR Enhancement (`web/`, `turbo-ar-v14`, preserving `4b5af33` UI & real-floor AR concept):**
  - **Tracking Confidence & Stabilization (`spotAnchor` v2):** Added confidence scoring (`locked` / `degraded` / `lost`), speed damping during temporary loss (prevents teleport/sliding), and auto re-seed when camera settles across doorways.
  - **Room-to-Room Continuous Coordinates:** Replaced cramped box walls with smooth viewport-margin camera glide, shadow-plane/light tracking beneath the truck, and room-centered coin spawning.
  - **Realistic Vehicle Physics v2:** Decomposed world velocity `(vx, vz)` into longitudinal/lateral axes for slip-angle tire grip, high-speed oversteer loss of control, Center-of-Mass lateral load transfer (`aLat = vFwd * yawRate`), **physics-driven rollover** past `±60°` with roof-slide sparks/smoke, and one-tap **`Flip Car`** / `F` recovery.
  - **Pooled Tire Skid Marks (`web/physics_fx.js`):** 160 fading rubber tracks stamped under rear wheels driven strictly by real `slipIntensity`.
  - **Physics-Driven Audio:** Modulated tire squeal proportional to `slipIntensity`, plus metallic rollover scrape and recovery spring SFX.
  - **Optional Obstacle Impact Recoil:** Directional speed-dependent bumper recoil, suspension dive, and sparks when `Obstacle Alert` is enabled (remains Off by default).
  - Updated `web/TRACKING_LIMITATIONS.md` with honest monocular browser limits and native WebXR / ARCore / ARKit upgrade path.

## [1.2.0] - 2026-12-25

### Added
- **Per-Vehicle Tuned Physics Profiles (`web/vehicles.js`, `turbo-ar-v10`):** Distinct `maxSpeed`, `accel`, `brake`, `wheelRadius`, `wheelbase`, `suspensionK/C`, `jumpImpulse`, `gravity`, `steerMaxDeg`, `driftSlip`, and `rollScale` for all 5 vehicles (`Monster`, `GT Coupe`, `Jeep 4x4`, `Cyber Truck`, `Buggy`), shown inside Garage cards.
- **Interactive 3D World Props (`web/world_props.js`):**
  - **3D Jump Ramps** with real sloped deck height & pitch alignment and auto-launch off the lip.
  - **3D Speed Boost Pads** triggering turbo velocity surges, cyan/gold sparks, and boost synth SFX.
  - **Physics Traffic Cones** with impulse knockback, gravity, tumble, and floor bounce (never freezing the vehicle).
- **Persistent Pooled Tire Skid Marks (`SkidMarkPool`):** Ring buffer of 220 fading rubber tracks stamped under rear wheels during drifting, hard braking, high-torque launches, and hard landings.

## [1.1.0] - 2026-12-25

### Added
- **Browser AR Racing App (`web/`, Cloudflare Pages, `turbo-ar-v9`):**
  - Dynamic third-person follow camera (`FollowCameraController`) and persistent `Y = 0` world-space vehicle coordinates with velocity look-ahead and comfort-zone framing (`web/world_system.js`).
  - Dynamic non-overlapping 3D segmented road (`DynamicWorldRoad`) extending ahead as the vehicle drives and recycling old tiles behind.
  - Confidence-gated monocular floor anchor (`SpatialAnchorTracker`) preserving last reliable transform on temporary tracking loss and smoothly reconciling on recovery.
  - 5-vehicle 3D garage (`Monster`, `GT Coupe`, `Jeep 4x4`, `Cyber Truck`, `Buggy`) with 8 metallic paint finishes persisted to `localStorage` (`web/vehicles.js`).
  - Translucent cyan outlined racing UI (`web/index.html`, `web/styles.css`) with steering arrows, cross-browser SVG-clipped RPM/speed arc gauge, racing pedals (`TURBO`, `BRAKE`, `GAS`), Ramp Jump physics, 3D floating `+10` coins, and procedural Web Audio SFX.
  - Documented monocular tracking limitations in `web/TRACKING_LIMITATIONS.md`.

### Fixed
- Eliminated duplicate overlapping 3D road tiles in `DynamicWorldRoad.update()` by checking spacing against existing segments before spawning.
- Switched semicircular RPM arc progress fill from CSS `clip-path: inset()` to an SVG `<clipPath><rect>` spanning `x=16..204` for consistent linear rendering on iOS Safari, Android Chrome, and Desktop.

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
