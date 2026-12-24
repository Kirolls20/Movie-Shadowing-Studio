# Downloads a portable MPV build into src-tauri/resources/mpv.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File scripts/fetch-mpv.ps1
# Uses the official 7zr extractor and the shinchiro/mpv-winbuild-cmake daily build.
param(
    [string]$Release = "20261210",
    [string]$Asset = "mpv-x86_64-20261210-git-afd386480c.7z"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$dest = Join-Path $root "src-tauri\resources\mpv"
$work = Join-Path $env:TEMP "mss-mpv-download"
New-Item -ItemType Directory -Force -Path $dest, $work | Out-Null

$archive = Join-Path $work $Asset
$sevenZip = Join-Path $work "7zr.exe"
if (-not (Test-Path $sevenZip)) {
    Invoke-WebRequest -Uri "https://www.7-zip.org/a/7zr.exe" -OutFile $sevenZip
}
if (-not (Test-Path $archive)) {
    $url = "https://github.com/shinchiro/mpv-winbuild-cmake/releases/download/$Release/$Asset"
    Invoke-WebRequest -Uri $url -OutFile $archive
}
$extract = Join-Path $work "extract"
if (Test-Path $extract) { Remove-Item -Recurse -Force $extract }
& $sevenZip x "-o$extract" -y $archive | Out-Null
Copy-Item (Join-Path $extract "mpv.exe") $dest -Force
Copy-Item (Join-Path $extract "d3dcompiler_43.dll") $dest -Force
Write-Output "MPV copied to $dest"
