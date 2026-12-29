# Installs what live subtitles need: Faster-Whisper in backend\.venv and two
# speech models in backend\models (about 710 MB together, git-ignored).
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup-live-subtitles.ps1
# Requires Python 3 on PATH. Sources: PyPI and huggingface.co/Systran.
$ErrorActionPreference = "Stop"
$backend = Join-Path (Split-Path -Parent $PSScriptRoot) "backend"
$python = Join-Path $backend ".venv\Scripts\python.exe"

if (-not (Test-Path $python)) {
    & python -m venv --system-site-packages (Join-Path $backend ".venv")
    if ($LASTEXITCODE -ne 0) { throw "Could not create the Python environment." }
}
& $python -m pip install --quiet --only-binary :all: -r (Join-Path $backend "requirements-live.txt")
if ($LASTEXITCODE -ne 0) { throw "Could not install Faster-Whisper." }

$download = "import sys; from huggingface_hub import snapshot_download as get; get(sys.argv[1], local_dir=sys.argv[2])"
foreach ($model in "base", "small") {
    & $python -c $download "Systran/faster-whisper-$model" (Join-Path $backend "models\$model")
    if ($LASTEXITCODE -ne 0) { throw "Could not download the $model model." }
}
Write-Output "Live subtitles are ready."
