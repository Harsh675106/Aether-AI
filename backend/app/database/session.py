from collections.abc import AsyncIterator

from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine

from app.core.logging import get_logger
from app.core.paths import RESOURCE_DIR
from app.core.settings import Settings

logger = get_logger(__name__)


def create_engine(settings: Settings) -> AsyncEngine:
    url = getattr(settings, "database_url", "") or settings.postgres_dsn
    if url.startswith("postgresql"):
        return create_async_engine(url, pool_pre_ping=True, pool_size=5, max_overflow=10, pool_recycle=1800)
    return create_async_engine(url, pool_pre_ping=True)


def create_session_factory(engine: AsyncEngine) -> async_sessionmaker[AsyncSession]:
    return async_sessionmaker(engine, expire_on_commit=False)


async def session_scope(factory: async_sessionmaker[AsyncSession]) -> AsyncIterator[AsyncSession]:
    async with factory() as session:
        yield session


def _import_models() -> None:
    from app.models import audit_event, conversation, user  # noqa: F401


async def init_db(engine: AsyncEngine) -> None:
    """Create any missing tables directly (SQLite dev/test databases)."""
    from app.database.base import Base

    _import_models()
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)


def run_migrations(database_url: str) -> None:
    """Upgrade the database to the latest Alembic revision (blocking)."""
    import logging

    # Keep startup logs readable (set before importing alembic, which logs
    # its plugin setup at import time); failures are still reported.
    logging.getLogger("alembic").setLevel(logging.WARNING)

    from alembic import command
    from alembic.config import Config

    # alembic.ini + alembic/ sit in backend/ (source) or the PyInstaller bundle.
    config = Config(str(RESOURCE_DIR / "alembic.ini"))
    config.attributes["database_url"] = database_url
    config.attributes["configure_logger"] = False
    command.upgrade(config, "head")


async def prepare_database(settings: Settings, engine: AsyncEngine) -> None:
    """Bring the schema up to date on startup.

    PostgreSQL is managed by Alembic migrations; SQLite (local dev and tests)
    uses create_all. A failure here stops startup instead of serving errors.
    """
    import asyncio

    if settings.uses_postgres and settings.db_auto_migrate:
        # env.py runs its own event loop, so migrate in a worker thread.
        await asyncio.to_thread(run_migrations, settings.database_url)
        logger.info("database_migrated")
    elif not settings.uses_postgres:
        await init_db(engine)
