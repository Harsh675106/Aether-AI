from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

Environment = Literal["development", "testing", "production"]

from app.core.paths import BACKEND_DIR, DATA_DIR, USER_CONFIG_FILE  # noqa: E402,F401


class Settings(BaseSettings):
    # Later files win: backend/.env in development, %LOCALAPPDATA%/Aether/aether.env
    # for the packaged desktop backend. Real environment variables beat both.
    model_config = SettingsConfigDict(
        env_file=(".env", "backend/.env", str(USER_CONFIG_FILE)),
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    environment: Environment = Field(default="development", alias="AETHER_ENV")
    log_level: str = Field(default="INFO", alias="AETHER_LOG_LEVEL")
    api_host: str = Field(default="0.0.0.0", alias="AETHER_API_HOST")
    api_port: int = Field(default=8000, alias="AETHER_API_PORT")
    cors_origins_raw: str = Field(
        default="http://localhost:5173,http://127.0.0.1:5173,http://tauri.localhost,https://tauri.localhost,tauri://localhost",
        alias="AETHER_CORS_ORIGINS",
    )
    secret_key: SecretStr = Field(default=SecretStr("change-me"), alias="AETHER_SECRET_KEY")
    postgres_dsn: str = Field(
        default="postgresql+asyncpg://aether:aether@localhost:5432/aether",
        alias="POSTGRES_DSN",
    )
    database_url: str = Field(
        default=f"sqlite+aiosqlite:///{(DATA_DIR / 'aether.sqlite3').as_posix()}",
        alias="DATABASE_URL",
    )
    redis_url: str = Field(default="redis://localhost:6379/0", alias="REDIS_URL")
    chroma_host: str = Field(default="localhost", alias="CHROMA_HOST")
    chroma_port: int = Field(default=8001, alias="CHROMA_PORT")
    chroma_persist_directory: str = Field(
        default=str(DATA_DIR / "chroma"), alias="CHROMA_PERSIST_DIRECTORY"
    )
    chroma_collection_name: str = Field(default="aether_memories", alias="CHROMA_COLLECTION_NAME")
    chroma_mode: Literal["local", "http"] = Field(default="local", alias="CHROMA_MODE")
    searxng_base_url: str = Field(default="http://localhost:8080", alias="SEARXNG_BASE_URL")
    # Search: region/language bias for news ("IN" = India, so "Punjab" means Indian Punjab),
    # and optional search APIs used before the free sources when a key is set.
    search_region: str = Field(default="IN", alias="AETHER_SEARCH_REGION")
    search_language: str = Field(default="en", alias="AETHER_SEARCH_LANGUAGE")
    tavily_api_key: SecretStr | None = Field(default=None, alias="TAVILY_API_KEY")
    brave_search_api_key: SecretStr | None = Field(default=None, alias="BRAVE_SEARCH_API_KEY")
    conversation_history_db: str = Field(
        default=str(DATA_DIR / "conversations.sqlite3"),
        alias="CONVERSATION_HISTORY_DB",
    )
    ollama_base_url: str = Field(default="http://localhost:11434", alias="OLLAMA_BASE_URL")
    llm_model: str = Field(default="qwen2.5:7b-instruct", alias="AETHER_LLM_MODEL")
    temperature: float = Field(default=0.2, alias="AETHER_TEMPERATURE")
    top_p: float = Field(default=0.9, alias="AETHER_TOP_P")
    max_tokens: int = Field(default=2048, alias="AETHER_MAX_TOKENS")
    llm_timeout: int = Field(default=120, alias="AETHER_LLM_TIMEOUT")
    # How long Ollama keeps the model loaded between requests ("30m", "1h", "-1" = forever).
    llm_keep_alive: str = Field(default="30m", alias="AETHER_LLM_KEEP_ALIVE")
    # Ask the local model to break ties when a question may or may not need live web data.
    search_router_llm: bool = Field(default=True, alias="AETHER_SEARCH_ROUTER_LLM")
    search_router_timeout: float = Field(default=4.0, alias="AETHER_SEARCH_ROUTER_TIMEOUT")

    browser_headless: bool = Field(default=True, alias="AETHER_BROWSER_HEADLESS")
    browser_channel: Literal["auto", "chrome", "msedge", "chromium"] = Field(
        default="auto", alias="AETHER_BROWSER_CHANNEL"
    )
    browser_timeout: int = Field(default=30000, alias="AETHER_BROWSER_TIMEOUT")
    browser_download_dir: str = Field(
        default=str(DATA_DIR / "downloads"), alias="AETHER_BROWSER_DOWNLOAD_DIR"
    )
    browser_screenshot_dir: str = Field(
        default=str(DATA_DIR / "screenshots"), alias="AETHER_BROWSER_SCREENSHOT_DIR"
    )
    screenshot_db_path: str = Field(
        default=str(DATA_DIR / "screenshots.sqlite3"), alias="AETHER_SCREENSHOT_DB"
    )
    browser_user_data_dir: str = Field(
        default=str(DATA_DIR / "browser" / "profiles"),
        alias="AETHER_BROWSER_USER_DATA_DIR",
    )
    browser_user_agent: str = Field(
        default="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        alias="AETHER_BROWSER_USER_AGENT",
    )
    browser_viewport_width: int = Field(default=1280, alias="AETHER_BROWSER_VIEWPORT_WIDTH")
    browser_viewport_height: int = Field(default=800, alias="AETHER_BROWSER_VIEWPORT_HEIGHT")

    # Local Speech-to-Text configuration (Faster-Whisper)
    # AETHER_VOICE_MODEL_SIZE: "base" (multilingual, default), "base.en" / "small.en"
    # (English-only, faster and more accurate for English), "small" / "medium" (slower).
    voice_model_size: str = Field(default="base", alias="AETHER_VOICE_MODEL_SIZE")
    voice_device: str = Field(default="cpu", alias="AETHER_VOICE_DEVICE")
    voice_compute_type: str = Field(default="int8", alias="AETHER_VOICE_COMPUTE_TYPE")
    voice_cpu_threads: int = Field(default=4, alias="AETHER_VOICE_CPU_THREADS")
    # Beam size for final transcriptions (partial/live transcriptions always use greedy=1).
    voice_beam_size: int = Field(default=2, alias="AETHER_VOICE_BEAM_SIZE")
    # Short vocabulary hint that biases Whisper toward assistant command words.
    voice_initial_prompt: str = Field(
        default=(
            "Aether, open YouTube, Google, search, play, pause, browser, weather, news, "
            "scroll down, go back."
        ),
        alias="AETHER_VOICE_INITIAL_PROMPT",
    )
    browser_retry_count: int = Field(default=3, alias="AETHER_BROWSER_RETRY_COUNT")

    # Accounts: how long a sign-in stays valid on a device.
    auth_session_days: int = Field(default=30, ge=1, le=365, alias="AETHER_AUTH_SESSION_DAYS")
    # Apply Alembic migrations on startup (PostgreSQL). SQLite dev/test DBs use create_all.
    db_auto_migrate: bool = Field(default=True, alias="AETHER_DB_AUTO_MIGRATE")

    @property
    def uses_postgres(self) -> bool:
        return self.database_url.startswith("postgresql")

    @property
    def cors_origins(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins_raw.split(",") if origin.strip()]


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
