import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.v1.router import api_router
from app.core.container import ApplicationContainer
from app.core.logging import configure_logging, get_logger
from app.core.settings import get_settings
from app.database.session import prepare_database
from app.middleware.exception_handler import register_exception_handlers
from app.middleware.request_id import RequestIdMiddleware

logger = get_logger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings = get_settings()
    configure_logging(settings)
    container = ApplicationContainer(settings=settings)
    app.state.container = container

    # Bring the database schema up to date (Alembic on PostgreSQL).
    await prepare_database(settings, container.database_engine())

    # Pre-compute the bcrypt hash used to time failed sign-ins evenly, so the
    # first sign-in attempt is not slower than the rest.
    from app.auth.passwords import dummy_hash

    app.state.auth_warmup_task = asyncio.create_task(asyncio.to_thread(dummy_hash))

    voice_service = container.voice_service()
    app.state.voice_model_task = asyncio.create_task(_load_voice_model(voice_service))

    logger.info("application_started", environment=settings.environment)
    yield
    await app.state.voice_model_task
    voice_service.shutdown()
    if hasattr(container, "_browser_service"):
        await container.browser_service().close()
    await container.dispose()
    logger.info("application_shutdown")


async def _load_voice_model(voice_service: Any) -> None:
    try:
        await voice_service.load_model()
    except Exception:
        logger.exception("voice_model_startup_failed")


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title="Aether AI API",
        version="0.1.0",
        description="Backend foundation for the Aether AI desktop system agent.",
        lifespan=lifespan,
    )
    app.state.container = ApplicationContainer(settings=settings)

    register_exception_handlers(app)
    app.add_middleware(RequestIdMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.include_router(api_router, prefix="/api/v1")
    return app


app = create_app()
