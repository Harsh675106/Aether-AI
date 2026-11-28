# Builds the packaged backend: backend\dist\aether-backend\aether-backend.exe
# Usage (from anywhere):  powershell -ExecutionPolicy Bypass -File backend\scripts\build-backend.ps1
$ErrorActionPreference = 'Stop'
$backend = Split-Path -Parent $PSScriptRoot
$python = Join-Path (Split-Path -Parent $backend) '.venv\Scripts\python.exe'
if (-not (Test-Path $python)) { throw "Python virtualenv not found at $python. Create it first (see Start.md)." }

Push-Location $backend
try {
    & $python -m PyInstaller --version | Out-Null
    if ($LASTEXITCODE -ne 0) { & $python -m pip install -e '.[build]'; if ($LASTEXITCODE -ne 0) { throw 'Installing PyInstaller failed.' } }

    & $python -m PyInstaller aether-backend.spec --noconfirm --clean
    if ($LASTEXITCODE -ne 0) { throw 'PyInstaller build failed.' }

    $exe = Join-Path $backend 'dist\aether-backend\aether-backend.exe'
    if (-not (Test-Path $exe)) { throw "Build finished but $exe is missing." }
    $size = (Get-ChildItem (Split-Path $exe) -Recurse | Measure-Object Length -Sum).Sum / 1MB
    Write-Host ("Built {0} ({1:N0} MB folder)" -f $exe, $size)
}
finally {
    Pop-Location
}
