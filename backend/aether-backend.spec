# -*- mode: python ; coding: utf-8 -*-
# PyInstaller recipe for the packaged backend: dist/aether-backend/aether-backend.exe
# Build with:  powershell -ExecutionPolicy Bypass -File scripts/build-backend.ps1
#
# One-folder (not one-file) build: it starts quickly (nothing to unpack on each
# launch) and the desktop installer ships the folder as a resource.
from PyInstaller.utils.hooks import collect_all, collect_submodules

datas = [
    ("alembic.ini", "."),  # database migrations, applied on startup
    ("alembic", "alembic"),
]
binaries = []
hiddenimports = (
    collect_submodules("app")
    + collect_submodules("uvicorn")
    + collect_submodules("alembic")
    + [
        "sqlalchemy.dialects.postgresql.asyncpg",
        "sqlalchemy.dialects.sqlite.aiosqlite",
        "asyncpg",
        "aiosqlite",
        "python_multipart",
    ]
)

# Packages that load data files, native libraries or plugins at runtime.
for package in ("chromadb", "faster_whisper", "ctranslate2", "onnxruntime", "tokenizers", "playwright"):
    package_datas, package_binaries, package_hidden = collect_all(package)
    datas += package_datas
    binaries += package_binaries
    hiddenimports += package_hidden

a = Analysis(
    ["run_backend.py"],
    pathex=["."],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    excludes=["tkinter", "matplotlib", "IPython", "pytest", "black", "mypy", "ruff", "torch", "tensorflow"],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="aether-backend",
    console=True,  # the desktop app hides the window and writes output to a log file
    icon="../frontend/src-tauri/icons/icon.ico",
    upx=False,
)
coll = COLLECT(exe, a.binaries, a.datas, name="aether-backend", upx=False)
