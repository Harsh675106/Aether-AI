"""Test isolation: every test run uses throwaway storage, never backend/data.

The environment is set at import time, before any test imports the app, so
``Settings()`` / ``get_settings()`` resolve to a temporary SQLite database,
Chroma directory and screenshot store. Environment variables take priority
over backend/.env, so a configured PostgreSQL is never touched either.
"""
from __future__ import annotations

import atexit
import os
import shutil
import tempfile
from pathlib import Path

_TEST_DATA = Path(tempfile.mkdtemp(prefix="aether-tests-"))
atexit.register(shutil.rmtree, _TEST_DATA, ignore_errors=True)

os.environ.update(
    {
        "AETHER_ENV": "testing",
        "DATABASE_URL": f"sqlite+aiosqlite:///{(_TEST_DATA / 'aether.sqlite3').as_posix()}",
        "CONVERSATION_HISTORY_DB": str(_TEST_DATA / "conversations.sqlite3"),
        "CHROMA_PERSIST_DIRECTORY": str(_TEST_DATA / "chroma"),
        "AETHER_SCREENSHOT_DB": str(_TEST_DATA / "screenshots.sqlite3"),
        "AETHER_BROWSER_SCREENSHOT_DIR": str(_TEST_DATA / "screenshots"),
        "AETHER_BROWSER_DOWNLOAD_DIR": str(_TEST_DATA / "downloads"),
        "AETHER_BROWSER_USER_DATA_DIR": str(_TEST_DATA / "browser-profiles"),
    }
)

from app.core.settings import get_settings  # noqa: E402

get_settings.cache_clear()


def signed_in_user():
    """A stand-in signed-in user for route tests that don't exercise auth itself."""
    from datetime import UTC, datetime

    from app.auth.service import CurrentUser

    now = datetime.now(UTC)
    return CurrentUser(
        id="test-user",
        email="tester@example.com",
        name="Tester",
        created_at=now,
        session_id="test-session",
        session_started_at=now,
    )


def sign_in_as_test_user(app) -> None:
    from app.auth.dependencies import get_current_user

    app.dependency_overrides[get_current_user] = signed_in_user
