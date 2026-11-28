# Aether AI — production build and deployment

This guide builds the installable Windows desktop app and explains what a
target computer needs to run it. For running from source, see [Start.md](Start.md).

## How the production app works

```
Aether AI_<version>_x64-setup.exe        (NSIS installer, ~145 MB, per-user, no admin rights)
└─ installs to %LOCALAPPDATA%\Aether AI\
   ├─ aether-ai.exe                       desktop app (Tauri + WebView2)
   └─ backend\aether-backend.exe          bundled FastAPI backend (PyInstaller folder)
```

Note the two folders: the program installs to `%LOCALAPPDATA%\Aether AI\`, while
user data and configuration live in `%LOCALAPPDATA%\Aether\` (kept when the app
is uninstalled or updated).

1. When **Aether AI** starts, it launches `backend\aether-backend.exe` hidden on
   `127.0.0.1:8001` and shows *Starting Aether…* until the backend answers.
2. When the app closes, it stops the backend it started.
3. If something already answers on port 8001 (for example a backend you started
   yourself), the app uses it and does not start a second one.

The backend connects to these services **on the same computer** (`localhost`):

| Service | Required | Without it | Provided by |
| --- | --- | --- | --- |
| Ollama + `qwen2.5:7b-instruct` (AI answers) | **Yes** | No AI answers | Ollama for Windows |
| PostgreSQL 16 (accounts, sessions, chat history) | Recommended | Falls back to a local SQLite file | Docker: `docker/postgres` |
| SearXNG (web, image and video search) | Recommended | Web/image/video search unavailable | Docker: `docker/searxng` |
| Microsoft Edge WebView2 Runtime | Yes | — (preinstalled on Windows 11; the installer offers it if missing) | Windows |

Per-user data and settings are kept outside the install folder:

| Path | Contents |
| --- | --- |
| `%LOCALAPPDATA%\Aether\aether.env` | Backend configuration (`DATABASE_URL`, …) |
| `%LOCALAPPDATA%\Aether\data\` | Long-term memories, saved videos, image history (ChromaDB), screenshots |
| `%LOCALAPPDATA%\Aether\logs\backend.log` | Backend output from the last run |
| Docker volume `aether_aether-postgres-data` | PostgreSQL data |

---

## Part 1 — Build the installer (build machine)

### Prerequisites

Everything from [Start.md](Start.md#prerequisites) (Python 3.13+, Node 22+,
Rust + C++ Build Tools), with the project dependencies installed:

```powershell
.\.venv\Scripts\python.exe -m pip install -e "./backend[dev,build]"
```

```powershell
cd frontend
npm install
cd ..
```

The `build` extra installs PyInstaller. The first desktop build downloads the
NSIS installer tool automatically.

### Step 1 — Set the version

Use the same version in all three files before a release:

- `frontend/src-tauri/tauri.conf.json` → `"version"`
- `frontend/package.json` → `"version"`
- `backend/pyproject.toml` → `version`

### Step 2 — Build the backend executable

```powershell
powershell -ExecutionPolicy Bypass -File backend\scripts\build-backend.ps1
```

Output: `backend\dist\aether-backend\` (folder, 480 MB) containing
`aether-backend.exe`. The recipe is `backend/aether-backend.spec`; it bundles
the database migrations and the native libraries for ChromaDB, Faster-Whisper
and Playwright. Build time: 5–6 minutes.

Optional smoke test (stop any backend already running on port 8001 first):

```powershell
.\backend\dist\aether-backend\aether-backend.exe --host 127.0.0.1 --port 8001
```

Then in another terminal: `Invoke-RestMethod http://127.0.0.1:8001/api/v1/health`.
Press `Ctrl+C` to stop it.

### Step 3 — Build the desktop installer

```powershell
cd frontend
npm run tauri:build
```

`tauri:build` uses `src-tauri/tauri.prod.conf.json`, which turns on the
installer and packs `backend\dist\aether-backend\` into it. Always run Step 2
first: the build fails if the backend folder is missing.

Outputs (in `frontend\src-tauri\target\release\`):

| File | Use |
| --- | --- |
| `bundle\nsis\Aether AI_0.1.0_x64-setup.exe` | **The installer to distribute** (~145 MB) |
| `aether-ai.exe` + `backend\` | Unpacked app, handy for testing on the build machine |

Build time: ~10 minutes for the first full release build (later builds are faster).

### Step 4 (recommended) — Sign the installer

Unsigned installers trigger a Windows SmartScreen warning. With a code-signing
certificate:

```powershell
signtool sign /fd SHA256 /tr http://timestamp.digicert.com /td SHA256 /a "frontend\src-tauri\target\release\bundle\nsis\Aether AI_0.1.0_x64-setup.exe"
```

(`signtool` ships with the Windows SDK. Tauri can also sign automatically — see
`bundle.windows.certificateThumbprint` in the Tauri configuration docs.)

---

## Part 2 — Set up a computer to run Aether (target machine)

### Giving Aether to someone else

- Send **only the installer** (`Aether AI_<version>_x64-setup.exe`), not the bare
  `aether-ai.exe` — the backend is inside the installer.
- Each installed copy runs entirely on that person's computer, with its own
  Ollama, database and data. It does not connect to the build machine.
- **Minimum** on their computer: install Aether, then install Ollama and run
  `ollama pull qwen2.5:7b-instruct`. Docker is optional: without it accounts and
  chats are stored in SQLite, and web/image/video search is unavailable.
- For the full setup (PostgreSQL + SearXNG), follow the steps below.

### Step 1 — Install the services

1. **Docker Desktop** — in *Settings → General*, enable *Start Docker Desktop when you sign in*.
2. **Ollama for Windows** — it starts with Windows by default. Then:

```powershell
ollama pull qwen2.5:7b-instruct
```

3. Copy the project's `docker\` folder to the computer (for example to
   `C:\Aether\docker\`).

### Step 2 — Start PostgreSQL and SearXNG

Create `docker\postgres\.env` with a strong password:

```text
POSTGRES_DB=aether
POSTGRES_USER=aether
POSTGRES_PASSWORD=<strong password>
POSTGRES_PORT=5433
```

```powershell
docker compose -f C:\Aether\docker\postgres\docker-compose.yml up -d
docker compose -f C:\Aether\docker\searxng\docker-compose.yml up -d
```

Both containers use `restart: unless-stopped`, so they come back automatically
whenever Docker Desktop starts. PostgreSQL listens on `127.0.0.1:5433` only and
is not reachable from the network.

### Step 3 — Configure the backend

Create `%LOCALAPPDATA%\Aether\aether.env` (same password as above):

```powershell
New-Item -ItemType Directory -Force "$env:LOCALAPPDATA\Aether" | Out-Null
notepad "$env:LOCALAPPDATA\Aether\aether.env"
```

```text
AETHER_ENV=production
AETHER_LOG_LEVEL=INFO
DATABASE_URL=postgresql+asyncpg://aether:<strong password>@localhost:5433/aether
# Optional — defaults shown:
# OLLAMA_BASE_URL=http://localhost:11434
# AETHER_LLM_MODEL=qwen2.5:7b-instruct
# SEARXNG_BASE_URL=http://localhost:8080
# AETHER_AUTH_SESSION_DAYS=30
```

Without `DATABASE_URL` the backend falls back to a local SQLite file in
`%LOCALAPPDATA%\Aether\data\` (fine for a quick try; use PostgreSQL in production).

### Step 4 — Install and launch

Run `Aether AI_<version>_x64-setup.exe`. It installs for the current user (no
administrator rights) into `%LOCALAPPDATA%\Aether AI\` and adds a Start menu
shortcut; the last installer page offers a desktop shortcut. Open
**Aether AI**:

1. *Starting Aether…* is shown while the bundled backend starts. On the very first
   start it creates the database tables and downloads the local speech model,
   which can take a minute.
2. Create an account on the sign-in screen.

### Daily start order (automatic after setup)

1. Windows sign-in → Docker Desktop starts → `aether-postgres` and `searxng` start.
2. Ollama starts from the tray.
3. Open **Aether AI** → it starts its backend → sign in.

---

## Running only the backend as a server

`aether-backend.exe` can run on its own (for example to keep it running
between app sessions). The desktop app reuses it automatically:

```powershell
& "$env:LOCALAPPDATA\Aether AI\backend\aether-backend.exe" --host 127.0.0.1 --port 8001
```

To start it at sign-in without a window, register a scheduled task:

```powershell
$exe = "$env:LOCALAPPDATA\Aether AI\backend\aether-backend.exe"
$action = New-ScheduledTaskAction -Execute $exe -Argument "--host 127.0.0.1 --port 8001" -WorkingDirectory (Split-Path $exe)
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
Register-ScheduledTask -TaskName "Aether Backend" -Action $action -Trigger $trigger -Description "Aether AI backend"
```

Remove it with `Unregister-ScheduledTask -TaskName "Aether Backend" -Confirm:$false`.

Keep `--host 127.0.0.1`: the API can control this computer (open apps, drive the
browser), so it must not be exposed to the network.

---

## Updating

1. Bump the version (Part 1, Step 1), rebuild the backend and the installer.
2. Run the new installer over the old one. User data in `%LOCALAPPDATA%\Aether`
   and the PostgreSQL volume are kept.
3. Database schema changes are applied automatically when the new backend starts
   (Alembic migrations in `backend/alembic/versions`). Create a migration during
   development with:

```powershell
cd backend
..\.venv\Scripts\alembic.exe revision --autogenerate -m "describe the change"
```

## Backup and restore

```powershell
# Database
docker exec aether-postgres pg_dump -U aether -d aether -Fc -f /tmp/aether.dump
docker cp aether-postgres:/tmp/aether.dump .\aether-db.dump

# Memories, saved videos, screenshots (close Aether first)
Compress-Archive "$env:LOCALAPPDATA\Aether\data" .\aether-data.zip
```

Restore the database into an empty `aether` database:

```powershell
docker cp .\aether-db.dump aether-postgres:/tmp/aether.dump
docker exec aether-postgres pg_restore -U aether -d aether --clean --if-exists /tmp/aether.dump
```

## Uninstall

1. *Settings → Apps → Aether AI → Uninstall*.
2. Optional, to delete all data: remove `%LOCALAPPDATA%\Aether`, and run
   `docker compose -f C:\Aether\docker\postgres\docker-compose.yml down -v`.

## Security checklist

- Use a strong, unique `POSTGRES_PASSWORD`; keep `docker\postgres\.env` and
  `aether.env` private (they are git-ignored in the repository).
- PostgreSQL is bound to `127.0.0.1`; the backend binds to `127.0.0.1`. Do not
  change either to `0.0.0.0`.
- Passwords are stored as bcrypt hashes; sessions are random tokens stored only
  as SHA-256 hashes, expire after 30 days and are revoked on sign-out. Repeated
  failed sign-ins are throttled.
- The desktop app enables a WebView2 remote-debugging port (`9222`, localhost
  only) so the backend can automate the floating browser. Any program running
  as the same Windows user could also connect to it; only install Aether on
  computers you trust.
- Sign the installer (Part 1, Step 4) so users can verify where it came from.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Stuck on *Starting Aether…* for more than a minute, then a sign-in error | Open `%LOCALAPPDATA%\Aether\logs\backend.log`. Usually PostgreSQL is not running or `DATABASE_URL` has the wrong password. |
| `backend.log` shows `connection refused` on port 5433 | Start Docker Desktop; `docker ps` should list `aether-postgres`. |
| Answers say the AI model is unreachable | Ollama is not running, or the model is not pulled. |
| Search returns nothing | `searxng` container not running; open `http://127.0.0.1:8080`. |
| Port 8001 already in use | Another program uses the port. The app reuses anything answering there; stop the other program. |
| `npm run tauri:build` fails with a missing resource | Build the backend first (Part 1, Step 2). |
| SmartScreen warns about an unknown publisher | The installer is unsigned (Part 1, Step 4). |
