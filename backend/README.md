# Backend

FastAPI backend foundation for Aether AI using Python 3.13, Pydantic v2, SQLAlchemy async, Alembic, structured logging, and clean architecture boundaries.

## Structure

- `app/api/` - Versioned HTTP routes (`/api/v1`).
- `app/auth/` - Local accounts: bcrypt passwords, session tokens, the signed-in-user dependency.
- `app/chat/` - Intent routing, orchestration, prompt building, long-term memory recall.
- `app/memory/` - Chat history store (PostgreSQL) and ChromaDB memories, fact extraction rules.
- `app/browser/`, `app/youtube/`, `app/videos/`, `app/images/`, `app/web/` - Floating-browser automation, media and web search.
- `app/voice/` - Local Faster-Whisper transcription and voice commands.
- `app/models/` - SQLAlchemy models; migrations live in `alembic/`.
- `app/core/` - Settings, data paths, logging, dependency container.
- `app/monitoring/`, `app/middleware/` - Live activity events and request handling.
- `app/agents/`, `app/tools/`, `app/llm/` - Browser planner, tool registry, Ollama provider.
- `app/plugins/`, `app/rag/`, `app/workflow/`, `app/security/` - Extension points (placeholders).
- `run_backend.py`, `aether-backend.spec`, `scripts/build-backend.ps1` - Packaged backend (see ../production.md).

## Local voice engine

The frontend records audio and uploads it to `/api/v1/voice/transcribe`.
Faster-Whisper runs locally with the `base` model, CPU INT8, automatic language
detection, and Faster-Whisper's Silero VAD filter. The model loads once during
backend startup. The first run downloads the model; subsequent speech
recognition is local and does not use a browser speech service. Configure
`AETHER_VOICE_MODEL_SIZE`, `AETHER_VOICE_DEVICE`, `AETHER_VOICE_COMPUTE_TYPE`,
and `AETHER_VOICE_CPU_THREADS` to change the model settings.

## Video discovery

Video searches use `SEARXNG_BASE_URL` (default `http://localhost:8080`) and the
SearXNG `videos` category. The local SearXNG settings enable the YouTube,
Dailymotion, and Vimeo engines; external instances must enable at least one
video-category engine and JSON output. Saved video metadata is stored in the
separate `aether_saved_videos` ChromaDB collection under
`CHROMA_PERSIST_DIRECTORY`.

The versioned API exposes `POST /api/v1/videos/search`,
`GET /api/v1/videos/saved`, `GET /api/v1/videos/saved/search`,
`POST /api/v1/videos/save`, and `DELETE /api/v1/videos/saved/{video_id}`.

From the repository root on Windows:

```powershell
python -m pip install -e ".\backend[dev]"
cd backend
..\.venv\Scripts\python.exe -m uvicorn app.main:create_app --factory --host 127.0.0.1 --port 8001
```
