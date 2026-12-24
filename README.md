# Movie Shadowing Studio

A native Windows desktop app for improving English listening, speaking, pronunciation, accent and
fluency by shadowing dialogue from movies that are already on your computer. All media stays local:
no uploads, and original movie files are never copied, moved or deleted.

This repository contains **Milestone 1 (work in progress)**: desktop foundation, local movie import,
SQLite library, settings and the MPV playback proof of concept.

---

## Current status

| Area | Status | Notes |
| --- | --- | --- |
| Project scaffold (React + TypeScript + Vite + Tailwind v4, Tauri v2, Rust) | Implemented | Builds |
| Rust backend compiles (`cargo check`, `cargo test --no-run`) | Tested | Passes |
| Frontend type check, production build, 16 unit tests | Tested | Passes |
| SQLite database, migrations, library, progress persistence | Implemented, tested | 11 tests pass |
| Local movie import (MP4, MKV, spaces + non-English paths, invalid paths) | Implemented, tested | 9 tests pass |
| Settings persistence (JSON in app config dir) | Implemented, tested | 5 tests pass |
| Win32 embedded video surface (create/move/show/destroy) | Implemented, tested | 1 test passes |
| MPV process + JSON IPC + playback controls | Implemented, not passing automated tests yet | See "Known issues" |
| Desktop UI (Home, My Library, Player, Practice, Vocabulary, Settings) | Implemented, not yet launched/verified visually | — |
| Windows release build (NSIS installer) | Not done yet | — |
| Shadowing, subtitles sync, AI feedback, vocabulary, Python/Faster-Whisper | Not implemented | Later milestones |

---

## Technology stack

- **Frontend:** React 19, TypeScript 5.9, Vite 8, Tailwind CSS 4, lucide-react icons
- **Desktop shell:** Tauri 2 (2.13), Rust 2021 edition
- **Video engine:** MPV (portable 64-bit build) as a managed child process
- **Database:** SQLite through `rusqlite` (bundled SQLite, WAL mode)
- **Media metadata:** FFmpeg / FFprobe (optional; when missing, MPV reports duration during playback)
- **Future integrations (not in this milestone):** Python, Faster-Whisper, FFmpeg pipelines

---

## Architecture

```
React UI (pages / components / hooks)
        │  typed services only (services/*.ts) — no raw invoke() in pages
        ▼
Tauri commands (src-tauri/src/commands)         Tauri events ("player:event")
        │                                             ▲
        ▼                                             │
Rust services                                    AppState event handler
  db.rs        SQLite + migrations + progress        │
  media.rs     validation, ffprobe, ffmpeg thumbs    │
  library.rs   import orchestration                  │
  mpv.rs       MpvPlayer: child process + JSON IPC ──┘
  embed.rs     Win32 child window hosting MPV video
  settings.rs  JSON settings store
```

### State flow

- **Commands flow down:** page → typed service → Tauri command → Rust service → MPV / SQLite.
- **Events flow up:** MPV property changes → Rust reader thread → `AppState` (updates progress in
  SQLite, throttled to one write every 2 s and on pause/stop/end) → `player:event` Tauri event →
  `PlayerContext` reducer → UI.
- Blocking work (SQLite, FFmpeg, MPV IPC) runs on worker threads (`spawn_blocking`) so the UI stays
  responsive.

### Frontend structure (`frontend/src`)

```
components/layout/   AppShell, Sidebar
components/player/   PlayerControls, SeekBar, VolumeControl
components/common/   Button, IconButton, EmptyState, MovieCard, ProgressBar, ErrorNote, Spinner…
pages/               HomePage, LibraryPage, PlayerPage, PracticePage, VocabularyPage, SettingsPage
stores/              NavigationContext, SettingsContext, LibraryContext, PlayerContext
hooks/               usePlayer, useLibrary, useSettings, useNavigation, useVideoBounds, usePlayerHotkeys
services/            native.ts (central native API layer), videoPlayerService, mediaService,
                     databaseService, settingsService
types/               shared TypeScript entity and event types
utils/               formatting, library rules (with Vitest tests), errors
```

---

## MPV integration

### Chosen approach: managed MPV child process + JSON IPC + `--wid` embedded child window

1. **Process:** The app starts `mpv.exe` once, lazily on the first movie, with:
   `--idle=yes --no-config --input-ipc-server=\\.\pipe\<unique name> --input-default-bindings=no
   --input-builtin-bindings=no --osc=no --keep-open=yes --keep-open-pause=yes --force-window=no
   --resume-playback=no --hwdec=auto-safe --wid=<container HWND>`.
2. **Control:** JSON IPC over a Windows named pipe. Every request carries a unique `request_id` and
   waits on an `mpsc` channel for the matching response (no sleep-based synchronization). The pipe
   is opened with a bounded retry until MPV creates it, then a `get_property mpv-version` handshake
   proves the link is live.
3. **Events:** A reader thread routes responses by `request_id` and turns MPV events/observed
   properties (`pause`, `time-pos`, `duration`, `volume`, `speed`, `sub-visibility`,
   `vo-configured`, `path`, `start-file`, `file-loaded`, `end-file`) into typed `PlayerEvent`s.
   Time events are throttled to 100 ms while playing; seeks/pauses emit immediately.
4. **Embedding:** Rust creates a Win32 child window inside the Tauri main window and keeps it at the
   bottom of the z-order, below WebView2. The WebView is transparent, and the player page leaves a
   transparent rectangle over the video area, so MPV's rendered picture shows through while all
   controls and overlays are HTML on top. The rectangle is reported from the UI with
   `ResizeObserver` + `requestAnimationFrame` (physical pixels) to `player_set_bounds`.
   `PlayerPage` covers the area with an opaque backdrop until MPV reports `vo-configured=true`, so
   the desktop never shows through.
5. **Lifecycle:** `--keep-open=yes` keeps the last frame at end of file; "Watch again" seeks to 0.
   `player_close` stops playback, hides the surface and keeps MPV idle for fast reopening. On app
   exit, progress is saved, MPV receives `quit`, the process is waited for and killed if needed, and
   the surface window is destroyed. `Drop` on the player kills the child as a safety net.
6. **Executable resolution order:** explicit path in Settings → bundled `resources/mpv/mpv.exe`
   (release) → `src-tauri/resources/mpv/mpv.exe` (debug) → `mpv.exe` on `PATH`.

### Alternatives considered

| Approach | Windows | Tauri | Verdict |
| --- | --- | --- | --- |
| Separate unmanaged MPV window | Good | Poor (lifecycle/focus) | Rejected |
| `libmpv` via Rust bindings / plugin | Works, but needs `libmpv-2.dll`, build tooling, runtime loading | Possible | Higher build/packaging complexity |
| **MPV process + JSON IPC + `--wid`** | Proven, used by other Tauri players | Good | **Selected** |
| WebView `<video>` | Codec-limited | Simple | Does not use MPV |

The selected approach keeps MPV's own decoding and subtitle rendering, needs no custom decode code,
and isolates crashes in the child process.

### Packaging for Windows

`mpv.exe` and `d3dcompiler_43.dll` are placed in `src-tauri/resources/mpv/` and mapped in
`tauri.conf.json` (`bundle.resources`) to `mpv/mpv.exe` inside the installed resources directory.
Because `mpv.exe` is about 123 MB (above GitHub's 100 MB file limit), it is **not committed**.
Download it with:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/fetch-mpv.ps1
```

The script downloads the official 7-Zip standalone extractor and the shinchiro MPV build
(`mpv-x86_64-20261210-git-afd386480c.7z`, MPV v0.42) into `src-tauri/resources/mpv/`.

---

## Database

- File: `movie-shadowing-studio.db` in the Tauri app data directory
  (`%APPDATA%\com.movieshadowing.studio\`), WAL mode, `PRAGMA foreign_keys = ON`.
- Migrations: SQL files in `database/migrations/`, embedded at compile time and tracked in
  `schema_migrations(version, name, applied_at)`. `0001_initial_schema.sql` creates:
  - `movies(id PK, title, file_path UNIQUE, duration_ms, file_size, thumbnail_path, created_at, updated_at)`
  - `playback_progress(id PK, movie_id UNIQUE FK → movies.id ON DELETE CASCADE, position_ms CHECK ≥ 0, updated_at)`
  - Indexes on `movies.created_at` and `playback_progress.updated_at`.
- Video files are never stored in SQLite. Removing a movie deletes only its record, progress and the
  app-generated thumbnail; the original file stays on disk.
- App data layout: `thumbnails/` (JPEG thumbnails made with FFmpeg) and `logs/mpv.log` (MPV log).

---

## Settings

Stored in `settings.json` in the app config directory: `theme` (dark/light), `defaultPlaybackSpeed`
(applied on open, clamped 0.25–4.0), `lastOpenedMovieId`, `mpvPath` (optional explicit `mpv.exe`),
`subtitleLanguage`. Values are normalized in Rust before saving.

---

## Requirements

- Windows 10/11 x64 with WebView2 Runtime
- Node.js 22+ and npm 10+
- Rust stable (1.94+; MSRV raised by `tauri-plugin-dialog` 2.9) and Visual Studio 2022 C++ build tools
- FFmpeg on PATH (optional: thumbnails and early duration detection)
- MPV portable (run `scripts/fetch-mpv.ps1`)

## Installation and commands

```bash
# 1. MPV (once)
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/fetch-mpv.ps1

# 2. JavaScript dependencies
npm install
npm --prefix frontend install

# 3. Run the app in development (starts Vite on 127.0.0.1:1420 + Tauri)
npm run dev

# Frontend checks
npm --prefix frontend run typecheck
npm --prefix frontend run test
npm --prefix frontend run build

# Rust tests (needs ffmpeg on PATH and MPV in src-tauri/resources/mpv)
cargo test --manifest-path src-tauri/Cargo.toml

# Windows release installer (not yet verified)
npm run build
```

Sample videos for manual testing (written to `test-media/`, git-ignored):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/create-test-media.ps1
```

---

## Known issues and limitations

- **MPV automated playback tests currently fail:** the MPV process starts and answers the first IPC
  request (`mpv-version`), then the pipe closes; the next request fails with
  "The pipe is being closed" and tests time out. MPV IPC itself works with the same arguments from a
  Python client, so the cause is in the Rust named-pipe client (`services/mpv.rs`) and needs
  investigation. Because of this, live playback through the UI has not been verified yet.
- The application window has not yet been launched and visually checked; fullscreen and the
  transparent-video-hole layering need visual verification.
- Windows release build/installer has not been produced yet.
- The file picker opens the native dialog; after selecting a file the import runs on a worker
  thread. There is no drag-and-drop import.
- Subtitle visibility toggle works only when the file has embedded/external subtitles; subtitle
  loading UI and synchronization are planned for a later milestone.
- Thumbnails/durations need FFmpeg/FFprobe; without them duration appears after MPV loads the movie.
- Practice statistics are empty placeholders; no fake data is generated.
- MPV is bundled as a portable binary (no installer, no system PATH changes).

## Next steps (Milestone 2 candidates)

1. Fix the Rust MPV IPC pipe disconnect and get the playback tests green; launch the app and verify
   the embedded video surface visually (including fullscreen and DPI scaling).
2. Produce and test the NSIS installer with bundled MPV.
3. Subtitle loading (SRT/ASS/VTT), subtitle track selection and language preference usage.
4. Sentence list UI, sentence replay/loop and A–B repeat.
5. Python sidecar (Faster-Whisper / audio analysis) for pronunciation feedback, kept offline.
