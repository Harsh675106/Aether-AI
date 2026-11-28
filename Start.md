
## 1. One-time setup

### Python and Node dependencies

From the project root (`AetherAI/`):

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -e "./backend[dev]"
```

```powershell
cd frontend
npm install
cd ..
```

### AI model

```powershell
ollama pull qwen2.5:7b-instruct
```


## 2. Start everything (every day)

Use one terminal per long-running service.

### Terminal 1 — Docker services

```powershell
docker compose -f docker/postgres/docker-compose.yml up -d
docker compose -f docker/searxng/docker-compose.yml up -d
```

Both containers restart automatically with Docker Desktop, so after the first
time you usually only need Docker Desktop running. Check them with:

```powershell
docker ps --filter name=aether-postgres --filter name=searxng
```

### Terminal 2 — Ollama

Skip this if Ollama is already running in the system tray.

```powershell
Get-Process "ollama app", ollama -ErrorAction SilentlyContinue | Stop-Process -Force
ollama serve
```

### Terminal 3 — Backend

```powershell
cd backend
..\.venv\Scripts\uvicorn.exe app.main:create_app --factory --host 127.0.0.1 --port 8001
```


### Terminal 4 — Desktop app

```powershell
cd frontend
npm run tauri:dev
```

This starts the Vite dev server and opens the Aether desktop window with hot
reload. (`npm run dev` alone opens a browser preview at `http://localhost:5173`,
but desktop-only features such as the floating browser need `tauri:dev`.)


## 4. Stop

- Desktop app and backend: `Ctrl+C` in their terminals.
- Docker services (optional — they are light and keep your data):

```powershell
docker compose -f docker/postgres/docker-compose.yml stop
docker compose -f docker/searxng/docker-compose.yml stop
```


- **Delete everything and start fresh:**

```powershell
docker compose -f docker/postgres/docker-compose.yml down -v
Remove-Item -Recurse -Force backend\data
```
