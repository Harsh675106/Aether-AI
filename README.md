# Aether AI

Aether AI is a production-oriented foundation for an autonomous desktop AI system agent. This project establishes the architecture and local UI/API surfaces, including chat, browser integration, and local Faster-Whisper voice transcription.

## Architecture

- `frontend/` - Tauri 2 desktop shell (Rust, `src-tauri/`) with React, TypeScript, Vite, TailwindCSS, Zustand, React Router, React Query and Framer Motion.
- `backend/` - Python 3.13, FastAPI, Pydantic v2, SQLAlchemy (async) + Alembic on PostgreSQL, ChromaDB memory, Faster-Whisper voice, local accounts.
- `docker/` - Docker Compose files for PostgreSQL (`docker/postgres`) and SearXNG (`docker/searxng`).

## Quick Start

- **Run from source (development):** follow [Start.md](Start.md) — Docker (PostgreSQL + SearXNG), Ollama, the backend and `npm run tauri:dev`.
- **Build the Windows installer / deploy:** follow [production.md](production.md) — `aether-backend.exe` (PyInstaller) bundled into the Tauri NSIS installer, which starts the backend automatically.

On first launch Aether asks you to create an account; memories, chat history and saved videos are private to each account.

## Using Aether

### Voice

- Click the mic, tap the 3D core, or press **Ctrl + Space** (or **Alt + V**) to start voice mode.
- Just talk. Aether sends your request on its own about a second after you stop speaking, so you don't need to press anything. Tap the mic to send early.
- While Aether is speaking, tap the mic or the core to interrupt it and speak again.
- Say "stop listening" or "go to sleep" to end voice mode.
- Long answers are read as a short summary; the full answer stays in the chat.

### Floating browser commands (voice or text)

| Say or type | What happens |
| --- | --- |
| `open youtube`, `launch gmail`, `go to github.com` | Opens the site in the floating browser |
| `search lofi beats on youtube`, `find earbuds on amazon` | Opens that site's search results |
| `play believer on youtube`, `play shape of you song` | Searches YouTube and plays the first result |
| `open the second result`, `play the first video` | Opens result #n on YouTube/Google/Bing/Amazon/etc. |
| `scroll down`, `go to the top`, `click sign in`, `type hello and search` | Acts inside the current page |
| `pause`, `resume`, `mute`, `skip 30 seconds`, `set speed to 1.5x`, `next video` | Controls the page's video/audio |
| `new tab`, `open github in a new tab`, `close tab`, `next tab`, `zoom in` | Tabs and zoom |
| `summarize this page`, `what is this video about` | Reads the open page and answers from it |
| `minimize browser`, `move browser to the right`, `mini browser` | Window layout |

### Answers: local model vs. live web

Questions about current events, prices, weather, scores, office holders, releases, or anything after the model's training cutoff go through SearXNG. Every answer shows a **Live web** or **Local model** badge so you can see which source it used. When it's unclear, a short local Ollama call decides. If SearXNG is down, Aether answers from local knowledge and says so instead of refusing.

### Useful settings (`backend/.env`)

| Variable | Default | Purpose |
| --- | --- | --- |
| `AETHER_VOICE_MODEL_SIZE` | `base` | Whisper model (`base.en`/`small.en` = faster/more accurate English) |
| `AETHER_VOICE_BEAM_SIZE` | `2` | Lower = faster transcription |
| `AETHER_LLM_KEEP_ALIVE` | `30m` | Keeps the Ollama model loaded between requests |
| `AETHER_SEARCH_ROUTER_LLM` | `true` | Uses the local model to decide unclear search-vs-local cases |
| `AETHER_SEARCH_ROUTER_TIMEOUT` | `4.0` | Seconds before that decision falls back to local |
| `DATABASE_URL` | local SQLite | Accounts, sessions and chat history (use the PostgreSQL URL above) |
| `AETHER_AUTH_SESSION_DAYS` | `30` | How long a sign-in stays valid on a device |
| `AETHER_DB_AUTO_MIGRATE` | `true` | Apply Alembic migrations on startup (PostgreSQL) |
| `AETHER_SEARCH_REGION` | `IN` | Region for news results (`IN` = India, so "Punjab" means Indian Punjab) |
| `TAVILY_API_KEY` / `BRAVE_SEARCH_API_KEY` | unset | Optional search APIs; used first when set, for the most accurate web answers |

### Accounts, memory and data

- **Sign-in:** local accounts (email + password). Passwords are hashed with bcrypt; sessions are random tokens stored only as SHA-256 hashes and can be revoked by signing out.
- **Short-term memory:** each app session (and each *New chat*) is its own conversation, stored in PostgreSQL per account.
- **Long-term memory:** durable facts you share ("my name is…", "I prefer short answers") are stored in ChromaDB per account and replace older contradicting facts. Remove anything wrong from the Memory panel.
- **Runtime data:** `backend/data/` (vector store, screenshots) is git-ignored. Run the backend tests with `..\.venv\Scripts\python -m pytest` from `backend/`; they use throwaway storage and never touch real data.
- **Web search:** every search combines SearXNG with Google News (current events) and Wikipedia, which keep working when search engines block SearXNG with CAPTCHAs. Off-topic, adult and stale results are filtered out, and answers about current facts only use those sources. For the best accuracy add a free `TAVILY_API_KEY` or `BRAVE_SEARCH_API_KEY`.
- **Schema changes:** add an Alembic revision (`cd backend; alembic revision --autogenerate -m "..."`); it is applied automatically on the next backend start.

## Current Scope

Implemented:

- Enterprise-grade project structure.
- First FastAPI health, status, and dashboard endpoints.
- First Tauri/React dashboard experience with routing, stores, services, and reusable UI.
- Provider, agent, tool, memory, workflow, RAG, vision, voice, plugin, security, and logging interfaces.
- Docker Compose for PostgreSQL and SearXNG; a Windows installer that bundles the backend (see production.md).
- A new chat foundation with FastAPI SSE streaming, conversation-oriented schemas, a reusable prompt builder, a modular orchestrator, and an Ollama-ready LLM provider for a self-hosted Qwen 2.5 7B workflow.
- Local ChromaDB-backed semantic memory persistence with conversation memory ingestion and semantic recall.
- PostgreSQL-backed, per-account conversation history (SQLite for local tests) with Alembic migrations.
- Local accounts with sign-up / sign-in; memories, chats and saved videos are private to each account.
- A modular web retrieval layer for SearXNG queries, HTML cleanup, and content extraction.

Still evolving:

- Real desktop automation.
- Real browser automation.
- Real long-term memory and vector ingestion.
- Vision pipeline.
- Real plugin execution.
- Provider-specific LLM calls.
