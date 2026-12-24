# TURBOMORPH Web AR — Tracking Limitations

This browser application runs entirely client-side using a **standard monocular RGB webcam** (`getUserMedia`). It does not require a native app install, LiDAR sensor, ARCore, or ARKit. Because of this hardware/browser boundary, keep the following technical limitations in mind:

## 1. No Native 6DoF SLAM or Physical Depth Map
- Mobile browsers do not expose full metric 6DoF visual-inertial odometry (VIO) or hardware depth buffers to standard WebGL/JavaScript pages without experimental WebXR device support.
- The vehicle's **permanent world position** `(x, y, z, heading)` lives in a consistent 3D ground-plane coordinate system (`Y = 0`) independent of screen pixels, driven by the **Dynamic Follow Camera** (`FollowCameraController`) and **Dynamic 3D Road** (`DynamicWorldRoad`).

## 2. Monocular Floor Anchor Scope (`SpatialAnchorTracker`)
- The optional floor anchor tracks a 160×90 grayscale template patch from the live camera feed to stabilize subtle camera panning.
- **Flat / untextured surfaces** (solid white tiles, bare glossy tables) have low texture variance (`tStd <= 9`), so the tracker intentionally gates off updates instead of drifting randomly.
- **Fast whip-pans, motion blur, or occlusion** cause temporary tracking loss. During loss, the tracker preserves the last reliable world transform and smoothly decays the anchor offset to prevent teleportation.
- On recovery, camera offsets interpolate smoothly back (`reconcileRate`) rather than snapping.

## 3. Refresh Rate vs. Camera Sensor Rate
- The WebGL render and physics loop runs at your display's native `requestAnimationFrame` rate (up to **120 Hz / 144 Hz** on supported screens).
- Most phone camera sensors capture video at **30–60 FPS**, and optional MediaPipe hand tracking runs asynchronously at ~30 Hz to keep the 3D scene fluid.

## 4. Physical Occlusion & Collisions
- Real-world objects (like a coffee mug or a hand passing directly in front of the car) are not depth-occluded behind the 3D mesh on a single RGB webcam feed, and room furniture has no 3D collision mesh.
- **Virtual 3D world props** (Jump Ramps, Boost Pads, and knockable Traffic Cones) **do** have real-time slope/height physics, impulse knockback, gravity bounce, and tire skid marks on the `Y = 0` plane.
- Optional **Obstacle Alert** uses color/variance difference against the floor baseline and is kept **off by default** so it never interrupts normal driving.

## Best Results
- Use a textured countertop, wooden desk, or patterned floor under even indoor lighting.
- Tap the **Pin Floor Spot** button if you want to relocate the car to a fresh spot in view.
- Hold the phone steady for the best optical anchor lock, or play in **Landscape** mode for the widest open-world racing view.
