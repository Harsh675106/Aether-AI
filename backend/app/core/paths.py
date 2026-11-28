"""Where the backend keeps its data and finds its bundled resources.

* Development (``uvicorn app.main:...`` from ``backend/``): data in
  ``backend/data``, config in ``backend/.env``.
* Packaged desktop build (PyInstaller ``aether-backend.exe``): the install
  folder is read-only, so data and config live in the user's profile —
  ``%LOCALAPPDATA%\\Aether`` on Windows — with config in ``aether.env``.

``AETHER_DATA_DIR`` overrides the data folder in either mode.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

FROZEN = bool(getattr(sys, "frozen", False))

# Source checkout: backend/ ; packaged: the PyInstaller bundle folder.
RESOURCE_DIR = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[2]))
BACKEND_DIR = Path(__file__).resolve().parents[2]


def _app_home() -> Path:
    if os.name == "nt":
        base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        return Path(base) / "Aether"
    return Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share") / "aether"


APP_HOME = _app_home()
DATA_DIR = Path(os.environ.get("AETHER_DATA_DIR") or (APP_HOME / "data" if FROZEN else BACKEND_DIR / "data"))
# Packaged builds read their configuration (DATABASE_URL, ...) from here.
USER_CONFIG_FILE = APP_HOME / "aether.env"
LOG_DIR = APP_HOME / "logs"
