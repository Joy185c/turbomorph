"""Central configuration for TURBO. Change values here instead of hunting through code."""
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ASSETS = ROOT / "assets"
MODEL_DIR = ASSETS / "models" / "monster_truck"
MODEL_GLB = MODEL_DIR / "monster_truck.glb"
HAND_MODEL = ASSETS / "models" / "hand_landmarker.task"
LOG_DIR = ROOT / "logs"
CALIBRATION_FILE = ROOT / "calibration_data.json"

# ---- Camera ----
CAMERA_INDEX = 0
CAMERA_WIDTH = 1280
CAMERA_HEIGHT = 720
CAMERA_FPS = 30
MIRROR_VIEW = True          # flip image so it behaves like a mirror

# ---- Tracking ----
SMOOTHING_MIN_CUTOFF = 1.5  # One Euro filter: lower = smoother when still
SMOOTHING_BETA = 0.02       # higher = less lag when moving fast
DRAW_PINCH_MODE = False     # False: index-finger-extended draws. True: pinch draws.

# ---- Drawing ----
DRAW_COLOR_BGR = (255, 168, 0)   # electric blue #00A8FF in BGR
DRAW_THICKNESS = 5
MIN_POINT_DISTANCE = 3           # px, ignore jitter smaller than this

# ---- ArUco / AR ----
ARUCO_DICT = "DICT_4X4_50"
ARUCO_MARKER_ID = 0
ARUCO_MARKER_SIZE_CM = 10.0
TABLE_WIDTH_CM = 60.0            # size of the usable tabletop rectangle (world units)
TABLE_DEPTH_CM = 40.0

# ---- Truck ----
TRUCK_LENGTH_CM = 12.0           # real-world length of the AR truck
