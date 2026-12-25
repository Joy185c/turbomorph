# ROOM RACER / TURBO AR — Web AR Architecture & Tracking Limitations

This browser application runs client-side on a **standard monocular RGB smartphone camera** (`getUserMedia`) so it works across Android & iPhone with zero native app install or paid APIs.

## What Works Today in Browser (`turbo-ar-v14`)
- **Floor Contact & Lighting:** `Y = 0` raycast placement, FOV matched to smartphone lenses (`~58°` portrait / `46°` landscape), dynamic shadow plane + directional light tracking beneath the vehicle, soft AO contact shadow.
- **Stabilization & Tracking Confidence:** 160×90 optical floor patch anchor (`spotAnchor`) with texture variance gate (`tStd > 9`), confidence state (`locked` / `degraded` / `lost`), speed damping during temporary loss (prevents teleport/slide), and auto re-seed when settled across a doorway.
- **Continuous Room Coordinates:** Vehicle uses world `(x, z)` velocity without hard box walls, smoothly shifting the virtual view near viewport margins while preserving the projected AR `ROAD` guide ribbon and `Spot` room re-anchoring.
- **Physics-Driven Vehicle Dynamics (`crawler_physics.js`):** Strictly decoupled 4-wheel independent suspension solver (per-wheel ground contact height, compression/rebound forces, anti-roll sway bar, slip-angle tire grip curve, sequential stair climbing, CoM rollover past `±60°`, wall recoil/damage, vibration, and `Flip Car` / `F` recovery).
- **Obstacle Traversal Intelligence (`classifyObstacle`):** Multi-ray clearance estimator recommending `climb_over`, `slow_down`, `drive_around`, `stop`, or `reverse` based on actual wheel climbing capability (`0.78 × wheelRadius`). Optional **Test Stairs & Rocks** toggle in Settings spawns matching 3D geometry (Off by default for clean real-floor AR).
- **Physics Visuals & Audio:** Per-wheel visual articulation inside fenders, pooled tire **skid marks** (`physics_fx.js`), visual chassis scuff darkening on heavy impacts, headlight flicker past `damage > 0.55`, dynamic tire smoke, modulated tire squeal, engine RPM synth, rollover scrape, recovery spring, and crash recoil SFX.

## Hardware & Browser Limitations (Honest Scope)
1. **No Native 6DoF Room-Scale SLAM / Multi-Room Stitching:** A plain browser `getUserMedia` camera has no ARCore/ARKit visual-inertial odometry (VIO). Moving physically between two rooms across a doorway can lose the 2D optical patch anchor; the app recovers gracefully via confidence damping and auto re-seed / `Spot` tap, rather than building a metric 3D house map.
2. **No Physical 3D Furniture Collision Mesh:** Sofas, tables, chairs, cupboards, and walls cannot be accurately reconstructed in 3D from a single RGB video stream. Optional **Obstacle Alert** uses color/variance difference against the floor baseline and applies directional recoil when enabled (**Off** by default to avoid false triggers on patterned tiles).
3. **No True Depth-Based Occlusion:** Without a hardware depth buffer (LiDAR / ARCore Depth API), a real sofa cannot automatically hide the 3D truck driving behind it on a standard browser feed.

## Upgrade Path for Full Native Room-to-Room AR
To achieve true multi-room SLAM persistence, 3D sofa/wall mesh collision, and pixel-accurate behind-furniture occlusion, port the scene/physics logic to a native AR stack:
- **WebXR (`immersive-ar` + `hit-test` + `depth-sensing`)** for supported Android Chrome devices, or
- **Unity + AR Foundation (ARCore / ARKit)** with LiDAR Scene Mesh / Depth Occlusion.
