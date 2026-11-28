# Docker

Docker and Compose files for the application services and local infrastructure.

## SearXNG video search

The backend sends searches to `SEARXNG_BASE_URL` (default
`http://localhost:8080`) using SearXNG's `videos` category and JSON response
format. The local configuration in `searxng/settings.yml` enables the
YouTube, Dailymotion, and Vimeo engines. Enable at least one video-category
engine in your own SearXNG instance for video results; no search credentials
are required by Aether's frontend.


## PostgreSQL (application database)

`postgres/docker-compose.yml` runs `aether-postgres` (PostgreSQL 16) for
accounts, sign-in sessions and per-account chat history.

1. Create `docker/postgres/.env` (git-ignored):

   ```
   POSTGRES_DB=aether
   POSTGRES_USER=aether
   POSTGRES_PASSWORD=<strong password>
   POSTGRES_PORT=5433
   ```

2. `docker compose -f docker/postgres/docker-compose.yml up -d`
3. Set `DATABASE_URL=postgresql+asyncpg://aether:<password>@localhost:5433/aether`
   in `backend/.env`. The backend creates and upgrades the schema on startup
   (Alembic).

The port is bound to `127.0.0.1` only. Data lives in the
`aether_aether-postgres-data` Docker volume; `docker compose ... down -v`
deletes it.
