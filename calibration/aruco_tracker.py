"""ArUco marker generation and detection."""
import cv2
import numpy as np

import config


def get_dictionary():
    return cv2.aruco.getPredefinedDictionary(getattr(cv2.aruco, config.ARUCO_DICT))


def make_marker_image(marker_id=config.ARUCO_MARKER_ID, px=600, border_px=100):
    """White-bordered marker image, ready to print."""
    marker = cv2.aruco.generateImageMarker(get_dictionary(), marker_id, px)
    return cv2.copyMakeBorder(marker, border_px, border_px, border_px, border_px,
                              cv2.BORDER_CONSTANT, value=255)


class ArucoTracker:
    def __init__(self, marker_id=config.ARUCO_MARKER_ID):
        self.marker_id = marker_id
        params = cv2.aruco.DetectorParameters()
        params.cornerRefinementMethod = cv2.aruco.CORNER_REFINE_SUBPIX
        self.detector = cv2.aruco.ArucoDetector(get_dictionary(), params)

    def detect(self, frame):
        """Return the 4 image corners (4,2) of our marker, or None. Corner order is
        top-left, top-right, bottom-right, bottom-left as seen in the marker."""
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY) if frame.ndim == 3 else frame
        corners, ids, _ = self.detector.detectMarkers(gray)
        if ids is None:
            return None
        for c, i in zip(corners, ids.ravel()):
            if int(i) == self.marker_id:
                return c.reshape(4, 2).astype(np.float64)
        return None

    @staticmethod
    def marker_world_corners(size_cm=config.ARUCO_MARKER_SIZE_CM):
        """Marker corners in world space (cm). Marker centre = world origin,
        X right, Y up-in-marker, Z out of the table (towards the viewer)."""
        h = size_cm / 2
        return np.array([[-h, h, 0], [h, h, 0], [h, -h, 0], [-h, -h, 0]], np.float64)
