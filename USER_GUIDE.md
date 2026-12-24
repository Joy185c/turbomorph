# TURBO User Guide (for beginners)

## 1. First-time setup (5 minutes)

1. Print `assets/aruco_marker_0.png` so the black square is **10 cm** wide. Cut it out with the white border.
2. Put the marker flat on your kitchen counter. Point the webcam at the counter from the front,
   a little above it, so the marker and some free counter space are both visible.
3. Double-click **run.bat**. Windows may ask for camera permission — choose Allow.

## 2. The screen

- **Large centre area** – your live camera with the drawing and the truck.
- **Right panel** – real status values: camera, tracking, fingertip position, gesture, recognition, AR
  calibration, truck, and frame rates.
- **Bottom buttons** – Start/Stop Camera, Calibrate Marker, Calibrate 4 Points, Start/Stop Drawing,
  Settings, Clear Drawing, Undo, Reset Scene, Spawn Test Truck, Animation On/Off.

## 3. Calibrate

Click **Calibrate Marker**. When the right panel shows *AR: Marker tracked*, the app knows where your
counter is. Keep the marker visible (or at least do not move the camera afterwards).

No marker? Put a sheet of A4 paper on the counter, click **Calibrate 4 Points**, then click its corners:
near-left, near-right, far-right, far-left (as seen on screen). The first click goes on the corner closest
to the camera on the left.

## 4. Draw a truck

1. Hold your hand up with **only the index finger straight** (other fingers curled). A blue ring follows your
   fingertip and the blue line appears as you move.
2. Draw a **side view**: a long body (cab bump at the back, hood in front) and **two round wheels** low on
   the body. Close each wheel circle. Look at `assets/sample_sketch.png`.
3. To stop a stroke, curl your finger or open your hand. You can draw several strokes.
4. Hold your **open hand** for about one second to clear the drawing (or press **C**).
5. Stop drawing and wait ~2 seconds. If it is a vehicle, the line bursts into sparks and the 3D truck appears
   on the table, drives forward and stops. If not, a message says what to fix (for example "draw two clear
   round wheels") and you can keep adding strokes or press **Undo**.

The truck drives in the direction the sketch faces. The cab (the tall bump) is the back; the long low hood is the front.

## 5. Keyboard shortcuts

| Key | Action |
|-----|--------|
| C | Clear drawing |
| Z | Undo last stroke |
| Space | Spawn test truck (no drawing needed) |
| R | Reset scene |
| D | Toggle drawing on/off |
| Arrow keys | Drive the truck after it stopped (up = go, down = brake, left/right = steer) |
| Esc | Quit |

## 6. Settings

- **Drawing sensitivity** – left = smoother line, right = more precise.
- **Line colour** – five colours; the default is electric blue.
- **Hand occludes truck** – your real hand is drawn in front of the truck when it overlaps (approximation).
- **Truck lights** – headlight glow on/off.

## 7. If something goes wrong

Messages appear at the top of the camera view. Technical details are saved in `logs/turbo.log`
(send this file when asking for help).
