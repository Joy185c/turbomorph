"""Camera configuration dataclass and helper presets."""
from dataclasses import dataclass

import config


@dataclass
class CameraSettings:
    index: int = config.CAMERA_INDEX
    width: int = config.CAMERA_WIDTH
    height: int = config.CAMERA_HEIGHT
    fps: int = config.CAMERA_FPS
    mirror: bool = config.MIRROR_VIEW

    @property
    def resolution(self):
        return (self.width, self.height)

    @property
    def aspect_ratio(self) -> float:
        return self.width / max(self.height, 1)
