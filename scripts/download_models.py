"""Download the MediaPipe hand model (one time, ~8 MB)."""
import sys
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import config

URL = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task"

if __name__ == "__main__":
    config.HAND_MODEL.parent.mkdir(parents=True, exist_ok=True)
    if config.HAND_MODEL.exists() and config.HAND_MODEL.stat().st_size > 1_000_000:
        print("Already downloaded:", config.HAND_MODEL)
    else:
        urllib.request.urlretrieve(URL, config.HAND_MODEL)
        print("Downloaded", config.HAND_MODEL)
