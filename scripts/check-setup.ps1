# Checks that this PC has everything the app needs and says what to do when something is missing.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File scripts/check-setup.ps1
$root = Split-Path -Parent $PSScriptRoot
$failed = 0

function Check($name, [scriptblock]$test, $fix, [switch]$optional) {
    $detail = $null
    try { $detail = & $test } catch { $detail = $null }
    if ($detail) {
        Write-Host ("[ok]      {0}: {1}" -f $name, $detail)
    } elseif ($optional) {
        Write-Host ("[missing] {0} (optional) -> {1}" -f $name, $fix) -ForegroundColor Yellow
    } else {
        Write-Host ("[MISSING] {0} -> {1}" -f $name, $fix) -ForegroundColor Red
        $script:failed++
    }
}

Check "Node.js 22+" { $v = (node -v).TrimStart('v'); if ([int]$v.Split('.')[0] -ge 22) { $v } } "install Node.js 22 or newer from nodejs.org"
Check "Rust" { (rustc -V) } "install Rust stable from rustup.rs"
Check "Visual Studio C++ build tools" {
    $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
    if (Test-Path $vswhere) { & $vswhere -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationVersion | Select-Object -First 1 }
} "install 'Build Tools for Visual Studio' with the 'Desktop development with C++' workload"
Check "WebView2 Runtime" {
    $keys = "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}", "HKCU:\SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
    foreach ($k in $keys) { if (Test-Path $k) { (Get-ItemProperty $k).pv; break } }
} "install the Evergreen WebView2 Runtime from Microsoft"
Check "JavaScript packages (root)" { if (Test-Path "$root\node_modules") { "installed" } } "run: npm install"
Check "JavaScript packages (frontend)" { if (Test-Path "$root\frontend\node_modules") { "installed" } } "run: npm --prefix frontend install"
Check "MPV player" { $p = "$root\src-tauri\resources\mpv\mpv.exe"; if (Test-Path $p) { $p } } "run: powershell -NoProfile -ExecutionPolicy Bypass -File scripts/fetch-mpv.ps1"
Check "Python 3 with FastAPI and uvicorn (subtitle helper)" {
    $py = if ($env:MSS_PYTHON) { $env:MSS_PYTHON } else { "python" }
    & $py -c "import fastapi, uvicorn, charset_normalizer; print('Python ' + __import__('platform').python_version() + ', FastAPI ' + fastapi.__version__)" 2>$null
} "run: python -m pip install -r backend/requirements.txt"
Check "FFmpeg" { (Get-Command ffmpeg -ErrorAction Stop).Source } "install FFmpeg and add it to PATH (thumbnails, subtitles inside movies, saved scenes)" -optional
Check "Live subtitles (Faster-Whisper)" { if (Test-Path "$root\backend\.venv\Scripts\python.exe") { "installed" } } "run: powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup-live-subtitles.ps1" -optional

Write-Host ""
if ($failed -eq 0) { Write-Host "Everything needed is installed. Start the app with: npm run dev" -ForegroundColor Green }
else { Write-Host "$failed required item(s) missing. Fix them in the order shown, then run this check again." -ForegroundColor Red }
exit $failed
