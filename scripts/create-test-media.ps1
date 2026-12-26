# Creates small sample videos for manual testing of Movie Shadowing Studio.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File scripts/create-test-media.ps1
# Files are written to .\test-media (git-ignored). Requires ffmpeg on PATH.
param(
    [string]$OutDir = (Join-Path (Split-Path -Parent $PSScriptRoot) "test-media")
)

$ErrorActionPreference = "Stop"
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
    throw "ffmpeg was not found on PATH."
}
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

function New-Clip([string]$Name, [int]$Seconds) {
    $out = Join-Path $OutDir $Name
    & ffmpeg -y -v error `
        -f lavfi -i "testsrc=size=640x360:rate=24" `
        -f lavfi -i "sine=frequency=440:sample_rate=48000" `
        -t $Seconds `
        -c:v libx264 -preset ultrafast -pix_fmt yuv420p `
        -c:a aac -b:a 96k -shortest $out
    if ($LASTEXITCODE -ne 0) { throw "ffmpeg failed for $Name" }
    Write-Output "Created $out"
}

New-Clip "Sample Movie.mp4" 30
New-Clip "Sample Movie (MKV).mkv" 20
New-Clip "Short Practice Clip.mp4" 12

# Not a video: used to check that unsupported files are rejected.
Set-Content -Path (Join-Path $OutDir "Not a movie.txt") -Value "This is not a video file."
Write-Output "Created unsupported sample file"

# External subtitle samples (SRT and WebVTT) for testing subtitle file loading.
$srt = @"
1
00:00:01,000 --> 00:00:04,000
Sample subtitle line one.

2
00:00:05,000 --> 00:00:08,000
Sample subtitle line two.
"@
Set-Content -Path (Join-Path $OutDir "Sample Movie.en.srt") -Value $srt -Encoding ASCII
$vtt = @"
WEBVTT

00:00:01.000 --> 00:00:04.000
WebVTT subtitle line one.

00:00:05.000 --> 00:00:08.000
WebVTT subtitle line two.
"@
Set-Content -Path (Join-Path $OutDir "Sample Movie (MKV).en.vtt") -Value $vtt -Encoding ASCII
Write-Output "Created subtitle sample files"
