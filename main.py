"""TURBO entry point.  Run:  python main.py"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))


def main():
    from app.application import build_app, setup_logging
    setup_logging()
    import logging
    log = logging.getLogger("turbo")
    try:
        app = build_app()
    except Exception as e:                                   # renderer / dependency problems
        log.exception("Failed to start")
        print(f"\nTURBO could not start: {e}\nSee logs/turbo.log for details.")
        input("Press Enter to close...")
        return 1
    try:
        app.run()
    finally:
        app.cleanup()
    return 0


if __name__ == "__main__":
    sys.exit(main())
