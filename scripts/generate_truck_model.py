"""Generate the Monster Truck 3D model (GLB) and its textures.  Usage: python scripts/generate_truck_model.py"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import config
from vehicle.truck_model import generate

if __name__ == "__main__":
    print("Wrote", generate(config.MODEL_DIR))
