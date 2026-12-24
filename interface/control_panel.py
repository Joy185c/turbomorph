"""Control bar button specifications for the main window."""


def build_control_specs(model) -> list[tuple[str, str, str, bool, bool]]:
    return [
        ("camera", "Stop Camera" if model.camera_running else "Start Camera",
         "stop" if model.camera_running else "play", True, model.camera_running),
        ("calib_marker", "Calibrate Marker", "target", False, False),
        ("calib_points", "Calibrate 4 Points", "grid", False, model.calibrating_points >= 0),
        ("draw", "Stop Drawing" if model.drawing_enabled else "Start Drawing",
         "pause" if model.drawing_enabled else "pen", False, model.drawing_enabled),
        ("settings", "Settings", "gear", False, model.settings_open),
        ("clear", "Clear Drawing", "trash", False, False),
        ("undo", "Undo", "undo", False, False),
        ("reset", "Reset Scene", "reset", False, False),
        ("spawn", "Spawn Test Truck", "truck", False, False),
        ("anim", "Animation On" if model.animation_on else "Animation Off",
         "play" if model.animation_on else "pause", False, model.animation_on),
    ]
