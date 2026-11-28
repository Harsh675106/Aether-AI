"""Entry point for the packaged backend (``aether-backend.exe``).

The desktop app starts this on launch. It can also be run directly:

    python run_backend.py --host 127.0.0.1 --port 8001

Development keeps using ``uvicorn app.main:create_app --factory ...``.
"""
from __future__ import annotations

import argparse
import multiprocessing
import sys


def main() -> None:
    # Required for multiprocessing inside a frozen (PyInstaller) executable.
    multiprocessing.freeze_support()

    parser = argparse.ArgumentParser(description="Aether AI backend server")
    # Loopback only by default: the API controls this computer.
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8001)
    args = parser.parse_args()

    import uvicorn

    from app.core.paths import APP_HOME, DATA_DIR, USER_CONFIG_FILE
    from app.main import app

    print(f"Aether backend | data: {DATA_DIR} | config: {USER_CONFIG_FILE}", flush=True)
    APP_HOME.mkdir(parents=True, exist_ok=True)
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    uvicorn.run(app, host=args.host, port=args.port, log_level="info")


if __name__ == "__main__":
    sys.exit(main())
