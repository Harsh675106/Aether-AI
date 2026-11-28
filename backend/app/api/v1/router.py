from fastapi import APIRouter, Depends

from app.api.v1.routes import auth, browser, chat, health, images, memory, monitoring, screenshots, system, videos
from app.auth.dependencies import get_current_user
from app.voice.routes import router as voice_router

# Every route that touches user data or controls the machine requires a
# signed-in user. Public: health checks and sign-up / sign-in. The monitoring
# WebSocket and the voice router check the session themselves (a WebSocket
# cannot use the HTTP dependency, and /voice/health stays public).
signed_in = [Depends(get_current_user)]

api_router = APIRouter()
api_router.include_router(health.router, tags=["health"])
api_router.include_router(auth.router, tags=["auth"])
api_router.include_router(system.router, prefix="/system", tags=["system"], dependencies=signed_in)
api_router.include_router(chat.router, tags=["chat"], dependencies=signed_in)
api_router.include_router(images.router, tags=["images"], dependencies=signed_in)
api_router.include_router(videos.router, tags=["videos"], dependencies=signed_in)
api_router.include_router(memory.router, tags=["memory"], dependencies=signed_in)
api_router.include_router(screenshots.router, tags=["screenshots"], dependencies=signed_in)
api_router.include_router(browser.router, tags=["browser"], dependencies=signed_in)
api_router.include_router(monitoring.router, tags=["monitoring"])
api_router.include_router(voice_router, tags=["voice"])
