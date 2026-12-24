# TURBO — Finger Drawing to a Real-Time 3D Monster Truck (AR)

Draw a side-view vehicle in the air with your index finger in front of a webcam. TURBO tracks your
finger, shows a glowing blue line, recognises the vehicle sketch, and then spawns a 3D Monster Truck
on your real countertop that drives across it — rendered live over your webcam image.

Written in Python with OpenCV, NumPy, MediaPipe and Panda3D.

## Features

| Area | What it does |
|------|--------------|
| Camera | Threaded webcam capture (720p default, MJPG), live FPS, clear error messages |
| Hand tracking | MediaPipe Hand Landmarker (21 landmarks), One-Euro smoothing, multi-landmark gestures with temporal voting |
| Drawing | Glowing electric-blue neon line, multiple strokes, undo/redo, clear, sensitivity, colours |
| Calibration | ArUco marker pose (live) or 4-point calibration on a sheet of A4 paper; homography pixel ↔ tabletop |
| Recognition | OpenCV contour + wheel (circle) analysis; only a body + two wheels is accepted |
| 3D truck | Procedurally generated model (red/black body, 4 large tyres, rims, hubs, coil springs, axles, lights) exported as GLB |
| AR rendering | Panda3D scene composited over the live webcam, virtual camera matched to the calibrated table, real shadows + contact shadow, dust, headlight glow |
| Animation | Acceleration, steering, wheel spin tied to distance, spring-damper suspension, table-edge collision |
| Interface | Dark single-window UI: status panel, controls, settings |

## Install (Windows 10/11)

```powershell
cd D:\Turbo
py -3.11 -m venv .venv
.\.venv\Scripts\python -m pip install -r requirements.txt
.\.venv\Scripts\python scripts\download_models.py      # hand model (once)
.\.venv\Scripts\python scripts\generate_truck_model.py # 3D model (once; already included)
```

Python 3.11 is used because every dependency has verified wheels for it.

## Run

```powershell
.\.venv\Scripts\python main.py
```

Or double-click `run.bat`.

## Camera setup and calibration

1. Mount or lean the webcam so it looks at the countertop from the front and slightly above.
2. Print `assets/aruco_marker_0.png` at **10 cm wide** (the marker itself, not the border) and lay it flat on
   the counter where the truck should drive. (Regenerate with `python scripts\generate_aruco_marker.py`.)
3. Click **Calibrate Marker**. The AR panel changes to *Marker tracked*. The 3D scene now matches your table.
   - No printer? Click **Calibrate 4 Points** and click the 4 corners of a sheet of A4 paper lying on the table
     (near-left, near-right, far-right, far-left).
4. Without calibration TURBO uses an *approximate* default view — the truck will not line up exactly.

## Using it

See [USER_GUIDE.md](USER_GUIDE.md). Short version: point with only your index finger to draw, lower your
hand / curl the finger to stop, draw a truck (body + two wheels, side view), wait about 2 seconds.
`assets/sample_sketch.png` shows what works well.

## Tests

```powershell
.\.venv\Scripts\python -m pytest tests -q
.\.venv\Scripts\python scripts\selftest.py     # full pipeline with a synthetic camera, saves screenshots
```

## Troubleshooting

| Problem | Fix |
|---------|-----|
| "Cannot open the webcam" | Close other apps using the camera; Windows Settings → Privacy → Camera → allow desktop apps |
| No hand detected | Better light, hand 30–80 cm from camera, background not skin-coloured |
| Drawing is shaky | Settings → drag the sensitivity slider toward *Smooth* |
| "Found 1 wheel(s)" | Close each wheel into a full circle; keep both wheels about the same size |
| Truck is the wrong size / place | Re-calibrate; make sure the marker is printed 10 cm wide |
| Black window / renderer error | Update the graphics driver; details are in `logs/turbo.log` |

## Project layout

See the folder tree in `DEVELOPMENT_LOG.md`. Status and limitations: `PROJECT_STATUS.md`.
