"""Quick webcam check: shows the live feed. Press Q to quit."""
import sys
import time
from pathlib import Path

import cv2

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from camera.webcam import Webcam

if __name__ == "__main__":
    cam = Webcam()
    if not cam.start():
        print("ERROR:", cam.error)
        sys.exit(1)
    print(f"Camera OK: {cam.width}x{cam.height}")
    last = 0
    while True:
        fid, frame = cam.read()
        if frame is not None and fid != last:
            last = fid
            view = frame.copy()
            cv2.putText(view, f"{cam.measured_fps:.0f} FPS  (Q to quit)", (20, 40),
                        cv2.FONT_HERSHEY_SIMPLEX, 1, (255, 255, 255), 2, cv2.LINE_AA)
            cv2.imshow("TURBO camera test", view)
        if cv2.waitKey(10) & 0xFF in (ord("q"), 27):
            break
    cam.stop()
    cv2.destroyAllWindows()
