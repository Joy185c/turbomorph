"""Create a printable ArUco marker (PNG). Print it at 10 cm wide and place it flat on the countertop."""
import sys
from pathlib import Path

import cv2

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from calibration.aruco_tracker import make_marker_image

if __name__ == "__main__":
    out = Path(__file__).resolve().parent.parent / "assets" / "aruco_marker_0.png"
    out.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(out), make_marker_image())
    print("Wrote", out)
