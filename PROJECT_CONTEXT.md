# PROJECT_CONTEXT.md

Central knowledge base for AI coding agents working on **Movie Shadowing Studio**.
**Read this file first.** Treat the source code as the final authority when this
document and the code disagree. This file describes the repository as of commit
`fc80d51` (2026-12-28, branch `main`, clean working tree).

> Verified vs. assumed: facts below come from reading the code and files listed
> in Section 11. Items that were not run in this documentation pass are marked
> **(not run here)**. Test totals come from counting test definitions; full test
> suites were not run here.

---

## 1. Project Overview

**What it is:** A native Windows desktop app for learning English by shadowing
dialogue from movies already stored on the user's computer. All media stays
local. Original movie files are never copied, moved, renamed or deleted.

**Main problems it solves:**
- Watch local movies with a real video engine (MPV) inside one app window.
- Study dialogue sentence by sentence (rewind, repeat, slow down, loop).
- Find, download and manage subtitles (OpenSubtitles) and parse SRT files into
  study sentences.
- Provide a distraction-free **Cinema Mode** for pure watching, with MPV-drawn
  styled subtitles and video display controls.

**Target users:** English learners on Windows 10/11 who own movie files and want
listening/speaking/pronunciation practice with exact script alignment.

**Core functionality (current):**
- Import MP4/MKV/AVI/MOV into a local SQLite library with thumbnails and
  durations (via FFmpeg/FFprobe when present). Remove from library only removes
  the record and app-generated thumbnail.
- Play movies inside the app via a managed `mpv.exe` child process (embedded
  Win32 child window, JSON IPC over a named pipe).
- Resume from saved position; save progress while playing and on pause/close/exit.
- Subtitle track listing/selection (embedded + external SRT/ASS/SSA/VTT/SUB),
  default-language selection, hide/show.
- **Cinema Mode** (default): immersive layout, MPV-drawn styled subtitles,
  auto-hiding controls, fullscreen, timeline seeking, audio/subtitle selection,
  Find Subtitles, display modes (Fit/Fill/Stretch/Zoom), manual crop of encoded
  black borders, volume/window memory.
- **Learning Mode**: Previous/Current/Next sentence cards, repetition modes
  (single, repeat, repeat count, continuous), offset controls, keyboard shortcuts.
- Subtitle discovery via OpenSubtitles official REST API (needs user API key),
  transparent match scoring/ranking, safe downloads, managed storage, selection
  history, re-download, preferences.
- SRT parsing into stable sentence segments (`subtitle_segments`) with offsets.
- Settings JSON store, diagnostics, theme, window size/maximized restore.
- Practice/Vocabulary pages are placeholders; recording, pronunciation analysis,
  AI feedback and vocabulary are not implemented.

**Milestone history (from README and build-history files):**
- Milestone 1 (`898c035`): scaffold, library, SQLite, MPV playback, embedded
  surface, controls, progress, release build.
- Milestone 2: subtitle tracks, external files, default language.
- Milestone 3: sentence study panel, repetition, SRT backend.
- Milestone 4: subtitle discovery/downloads/storage, modes, subtitle settings.
- Milestone 5: immersive Cinema Mode, MPV subtitle drawing, display modes,
  manual crop, fullscreen, timeline, audio selection, window/volume memory.
- Latest commit (`fc80d51`) added real-MPV regression tests for Cinema display
  modes on 4:3, 21:9 and encoded-bar clips plus README notes.

---

## 2. Technology Stack

| Layer | Technology | Notes |
| --- | --- | --- |
| Desktop shell | Tauri 2 (`tauri`, `tauri-plugin-dialog`), Rust edition 2021, MSRV 1.94 | Windows-focused; single window `main`, `transparent: true`, 1280x800 default, min 1024x660, NSIS bundle target |
| Frontend | React 19, TypeScript 5.9 (strict), Vite 8, Tailwind CSS 4, lucide-react | Vite dev server on `127.0.0.1:1420` (`strictPort`); `React.StrictMode` intentionally not used (`frontend/src/main.tsx`) |
| State management | React Context + hooks + `useReducer` | No Redux/Zustand/React Query |
| Video engine | Portable MPV (v0.42 in this repo) as child process, JSON IPC named pipe, `--wid` embedding | `mpv.exe` + `d3dcompiler_43.dll` fetched by `scripts/fetch-mpv.ps1` into `src-tauri/resources/mpv/` (git-ignored, ~123 MB) |
| Database | SQLite via `rusqlite` 0.44 (`bundled`), WAL mode, `PRAGMA foreign_keys = ON` | Rust owns connection/migrations; Python sidecar opens the same DB file directly |
| Rust crates | `tauri`, `tauri-plugin-dialog`, `serde`, `serde_json`, `rusqlite`, `uuid` (v4), `base64`, `windows-sys` 0.101 (Windows-only), `tempfile` (dev) | See `src-tauri/Cargo.toml` |
| Python sidecar | FastAPI + uvicorn, Pydantic models, `charset-normalizer` | `backend/requirements.txt`; started on demand by Rust on a random loopback port; test deps include `pytest`, `httpx` (via FastAPI `TestClient`) |
| Media metadata | FFmpeg / FFprobe on `PATH` (optional) | Missing FFmpeg/FFprobe only skips thumbnails/early duration; MPV supplies duration after load |
| External integration | OpenSubtitles REST API v1 (`https://api.opensubtitles.com/api/v1`) | Requires user API key; username/password optional for downloads; credentials encrypted with Windows DPAPI (`credentials.bin`) |
| Infrastructure / deploy | Local Windows build; `npm run build` → Vite + Cargo release (LTO, panic=abort, opt-level=s, strip) → NSIS installer | No backend server, no cloud, no telemetry; all services are local |
| Scripts | `scripts/fetch-mpv.ps1`, `scripts/create-test-media.ps1`, `scripts/generate-icon.ps1` | PowerShell |
| Existing docs | `README.md` (large, detailed), `Project-Build-History.txt` (Milestones 1–2 narrative), `Milestone-2-Subtitles-Steps.txt` | Narrative docs; may lag behind latest code in places (see Section 7) |

**Environment variables read by the app/sidecar:**
- `MSS_DB_PATH` (set by Rust for the Python sidecar; also read directly by Python).
- `MSS_DATA_DIR` (override subtitle data dir; defaults to DB parent folder).
- `MSS_CREDENTIALS_PATH` (override `credentials.bin` path).
- `MSS_PYTHON` (Python interpreter override for the sidecar).
- `MSS_BACKEND_DIR` (override backend folder location).
- `MSS_OPENSUBTITLES_BASE_URL` (override API base URL; used by tests/fakes).
- `CARGO_BUILD_JOBS=1`, `CARGO_INCREMENTAL=0`, `CARGO_PROFILE_DEV_DEBUG=0`,
  `RUSTFLAGS="-C codegen-units=1"` (README low-memory build workaround).

**Version strings (inconsistent in repo):** Cargo `0.3.0`, `tauri.conf.json`
`0.3.0`, root `package.json` `0.2.0`, `frontend/package.json` `0.2.0`, backend
`APP_VERSION = "0.4.0"`, OpenSubtitles User-Agent `Movie Shadowing Studio
v0.3.0`, Sidebar footer text `Milestone 2 · v0.2.0`. README calls current scope
Milestone 5. Do not assume one unified version.

---

## 3. Project Architecture

### 3.1 High-level diagram

```
React UI (frontend/src: pages, components, hooks, stores)
   │  typed services only (services/*.ts) — pages never call invoke()/fetch() directly
   ├──────────────► Tauri commands (src-tauri/src/commands) ──► Rust services
   │                     │                                         │
   │                     │  on_main() for Win32 GUI thread         ├─ db.rs (SQLite)
   │                     │  blocking() for worker threads          ├─ media.rs/library.rs (ffprobe/ffmpeg)
   │                     │                                         ├─ mpv.rs (mpv.exe + JSON IPC over named pipe)
   │                     │                                         ├─ embed.rs (Win32 child window container)
   │                     │                                         ├─ subtitles.rs (tracks/language/file validation)
   │                     │                                         ├─ settings.rs (settings.json)
   │                     │                                         └─ pybackend.rs (spawns Python FastAPI sidecar)
   │                     ◄── Tauri event "player:event" ── AppState::handle_mpv_event (state/mod.rs)
   │                     ◄── Tauri event "cinema:activity" ── commands/cinema.rs cursor watcher
   └──────────────► Python FastAPI sidecar over HTTP (127.0.0.1:<random port>)
                         backend/app: SRT parse, segments, discovery, download, storage
                         shares the same SQLite DB file (MSS_DB_PATH)
```

**Three processes at runtime:** Tauri app (Rust + WebView2 + React), `mpv.exe`
child, Python/uvicorn sidecar (started lazily on first subtitle-backend call).

**State flow:**
- Commands flow down: page → hook/context or service → `native.ts` or
  `subtitleService.ts` → Tauri command or sidecar HTTP → Rust/Python → MPV/SQLite.
- Events flow up: MPV observed properties → MPV IPC reader thread → `PlayerEvent`
  → `state::handle_mpv_event` (updates SQLite progress/volume, shows/hides native
  surface, emits `player:event`) → `PlayerContext` reducer → UI.
- Blocking work runs on worker threads via `commands::blocking` (`spawn_blocking`);
  Win32 window calls run on the Tauri main/GUI thread via `commands::on_main`.

### 3.2 Directory structure

```
Movie-Shadowing-Studio/
├── PROJECT_CONTEXT.md            ← this file
├── README.md                     ← detailed feature/manual-verification reference
├── Project-Build-History.txt     ← Milestone 1–2 narrative
├── Milestone-2-Subtitles-Steps.txt
├── package.json                  ← root scripts (tauri dev/build, frontend wrappers)
├── assets/icon.png
├── scripts/                      ← fetch-mpv.ps1, create-test-media.ps1, generate-icon.ps1
├── database/migrations/          ← 0001_initial_schema.sql, 0002_subtitles.sql, 0003_subtitle_discovery.sql
├── backend/
│   ├── requirements.txt
│   ├── app/                      ← FastAPI sidecar (main.py, srt.py, repository.py, ...)
│   └── tests/                    ← pytest tests (conftest.py, test_api.py, test_discovery.py, test_srt.py)
├── frontend/
│   ├── package.json, vite.config.ts, tsconfig.json, index.html
│   └── src/
│       ├── App.tsx, main.tsx, index.css
│       ├── pages/                ← HomePage, LibraryPage, PlayerPage, SettingsPage, PracticePage, VocabularyPage
│       ├── components/layout/    ← AppShell, Sidebar
│       ├── components/player/    ← CinemaPlayer, CinemaControls, CinemaSettingsPanel, CinemaTimeline,
│       │                           CinemaSubtitleBar (unused), PlayerControls, SeekBar, VolumeControl,
│       │                           SubtitleStudyPanel, FindSubtitlesDialog
│       ├── components/common/    ← Button, IconButton, MovieCard, EmptyState, ErrorNote, PageHeader, ProgressBar, Spinner
│       ├── hooks/                ← usePlayer, useLibrary, useSettings, useNavigation, useVideoBounds,
│       │                           usePlayerHotkeys, useSubtitleStudy
│       ├── stores/               ← PlayerContext, SettingsContext, LibraryContext, NavigationContext
│       ├── services/             ← native, videoPlayerService, subtitleService, subtitlePlaybackController,
│       │                           databaseService, mediaService, settingsService (+ controller test)
│       ├── types/index.ts        ← shared TS entities/events/settings
│       └── utils/                ← format, library, subtitles, color, errors, cn (+ tests)
├── src-tauri/
│   ├── Cargo.toml, build.rs, tauri.conf.json, capabilities/default.json, icons/
│   ├── resources/mpv/            ← mpv.exe, d3dcompiler_43.dll (git-ignored, present locally)
│   ├── src/
│   │   ├── main.rs, lib.rs, error.rs
│   │   ├── commands/             ← mod.rs, movies.rs, player.rs, cinema.rs, subtitles.rs, settings.rs
│   │   ├── services/             ← db.rs, media.rs, library.rs, mpv.rs, embed.rs, subtitles.rs,
│   │   │                           settings.rs, pybackend.rs, mod.rs
│   │   └── state/mod.rs          ← AppState, PlayerSlot, PlayerStateDto, event handling, shutdown
│   └── tests/                    ← database, library, settings, embed_window, mpv_playback,
│                                   sentence_playback, subtitles, subtitle_backend, common/mod.rs
└── test-media/                   ← generated samples (git-ignored)
```

### 3.3 Module responsibilities

**Rust (`src-tauri/src`)**
- `lib.rs`: Tauri builder setup, dirs (`app_data_dir`, `app_config_dir`,
  `thumbnails`, `logs`), opens DB/settings, manages `AppState`, restores window
  size/maximized, registers all commands, pauses on minimize if enabled, handles
  exit (`save_window_preferences`, `state::shutdown`).
- `commands/mod.rs`: `on_main` (runs closure on GUI thread with 5 s timeout),
  `blocking` (worker thread wrapper).
- `commands/movies.rs`: `pick_movie_file`, `import_movie`, `movies_list`,
  `remove_movie`.
- `commands/player.rs`: all player commands and Cinema style/display application,
  surface bounds/visibility, fullscreen, sub file picker, pause gate, delay,
  reload/remove subtitle.
- `commands/cinema.rs`: `cinema_mouse_watch` toggles a Windows cursor/click
  watcher thread (polls ~70 ms) that emits `cinema:activity` `"move"` or
  `"doubleClick"` only when cursor is inside the current video bounds; uses
  generation counters to stop stale threads.
- `commands/subtitles.rs`: `subtitle_backend_info` starts/returns Python base URL.
- `commands/settings.rs`: `settings_get`, `settings_update`, `app_diagnostics`.
- `services/db.rs`: migrations (embed SQL at compile time via `include_str!`),
  movie upsert/list/remove, progress upsert/get, recent/continue-watching queries,
  selected subtitle lookup, duration update.
- `services/media.rs`: supported extensions, path cleaning/validation, PATH
  lookup, ffprobe duration, ffmpeg thumbnail, `hide_console`.
- `services/library.rs`: import orchestration and `MovieDto` with inlined base64
  thumbnail (`data:image/jpeg;base64,...`, capped ~4 MB).
- `services/mpv.rs` (1751 lines, core): `PlayerCore` (state/event handling),
  `Ipc` (JSON requests/responses with request ids), `Pipe` transport (Windows
  overlapped I/O; non-Windows stub), `MpvPlayer` public API, `PlayerEvent`,
  `MpvSnapshot`, `CinemaDisplay`, `CinemaSubtitleStyle`, `locate_mpv`.
- `services/embed.rs`: Win32 `STATIC` child container window (`WS_CHILD`,
  `HWND_TOP`, hidden initially); `set_bounds`, `set_visible`, `destroy`; stub on
  non-Windows.
- `services/subtitles.rs`: `SubtitleTrack`, `AudioTrack`, `parse_track_list`
  (dedupes auto-loaded vs app-added external files), `parse_audio_tracks`,
  `canonical_language`, `language_matches`, `pick_preferred_subtitle`,
  `validate_subtitle_file`.
- `services/settings.rs`: `AppSettings` (camelCase JSON, serde defaults),
  `normalized()` clamping/sanitizing, `SettingsStore` load/save (atomic temp +
  rename).
- `services/pybackend.rs`: starts Python sidecar (`python -m uvicorn app.main:app
  --host 127.0.0.1 --port <free>`), waits for TCP connect (30 s), passes
  `MSS_DB_PATH`, logs to `logs/subtitle-backend.log`, stops on app exit.
- `state/mod.rs`: `AppState`, `PlayerSlot`, `PlayerStateDto`, `lock_player`/
  `lock_settings`, `handle_mpv_event` (persist progress every 2 s and on pause/
  end; persist volume throttled 600 ms, only when > 0.5 so mute is not saved;
  surface visibility management; emit `player:event`), `set_surface_suppressed`,
  `save_window_preferences`, `shutdown` (save progress, dispose MPV, destroy
  container, stop cursor watcher, stop Python backend).
- `error.rs`: `AppError { code, message }` serialized to frontend; codes like
  `FILE_NOT_FOUND`, `INVALID_PATH`, `UNSUPPORTED_FORMAT`, `MOVIE_NOT_FOUND`,
  `DATABASE_ERROR`, `MPV_NOT_FOUND`, `MPV_START_FAILED`, `PLAYER_NOT_READY`,
  `INVALID_ARGUMENT`, `INTERNAL_ERROR`, `SUBTITLE_BACKEND_FAILED`.

**Python sidecar (`backend/app`)**
- `main.py`: FastAPI `create_app()`, CORS `*` (loopback only), exception handlers
  (`ApiError`, `ProviderError` → `{detail: {code, message}}`), all routes.
- `srt.py`: `decode_subtitle_bytes` (UTF-8/BOM, UTF-16, charset-normalizer for
  files ≥ 1 KB, cp1252 fallback), strict `parse_srt` with line-numbered errors,
  5 MB limit.
- `repository.py`: SQLite access for `subtitle_files`, `subtitle_segments`,
  `subtitle_downloads`, `subtitle_preferences`; import/upsert SRT, segment
  replacement, selection, clear selection, offset (±60 s limit), reload, delete
  (only managed downloads removed from disk), save downloaded file, log failed
  download, preferences.
- `storage.py`: managed folder `<data_dir>/subtitles/movie-<id>/`, filename
  sanitizing, ZIP/GZIP safe extraction (path traversal/size/member limits; RAR/7z
  rejected), encoding normalization to UTF-8, content validation (SRT/ASS/SSA/
  VTT), atomic writes, managed-path checks.
- `downloads.py`: `SubtitleDownloadService.download/redownload`, validates HTTPS
  link, streams with size limit, detects HTML error pages, logs failures, dedupes
  existing download.
- `search.py`: `SubtitleSearchService` in-memory cache (30 min TTL, max 40
  entries) keyed by `searchId`; `search`, `get`, `get_entry`.
- `matching.py`: transparent scoring/ranking, labels (`Excellent match`,
  `Good match`, `Possible match`, `Uncertain match`), reasons/warnings, sorts.
- `metadata.py`: title/year/season/episode/IMDb/release tag extraction from file
  names, cleaned suggested title, OpenSubtitles movie hash.
- `providers/base.py`: `SubtitleProvider` ABC, `ProviderSearchParams`,
  `SubtitleResult`, `DownloadInstruction`, `ProviderError`.
- `providers/opensubtitles.py`: real API client; `Api-Key` + `User-Agent`,
  login token caching/retry, search parsing, download link request.
- `providers/__init__.py`: registry (`opensubtitles` only) and `get_provider`.
- `credentials.py`: Windows DPAPI encrypt/decrypt via ctypes, atomic write,
  `PLAIN:` base64 fallback only on non-Windows dev.
- `languages.py`: static language list with native names and `common` flag.
- `errors.py`: `ApiError(status_code, code, message)`.
- `playback.py`: unused helper (`SubtitlePlaybackIntegration`); not imported by
  `main.py` (verified via grep).

**Frontend (`frontend/src`)**
- `App.tsx`: provider nesting `SettingsProvider → LibraryProvider →
  PlayerProvider → NavigationProvider → AppShell`.
- `components/layout/AppShell.tsx`: hides Sidebar in fullscreen or Cinema player;
  removes opaque backdrop when MPV video is revealed (`state.videoReady &&
  status !== "idle"`); renders current page.
- `pages/PlayerPage.tsx`: opens/closes movie on mount/unmount, chooses
  `CinemaPlayer` or `LearningPlayer` from `settings.subtitleMode`, renders
  `FindSubtitlesDialog`; `LearningPlayer` contains sidebar layout, study shortcuts
  (capture phase; Left/Right/Enter/R/Esc override player hotkeys), opening/error/
  ended overlays, `SubtitleStudyPanel`, `PlayerControls`.
- `components/player/CinemaPlayer.tsx`: Cinema layout, top bar, video hole
  (`useVideoBounds`), dock with height 80 px (376 px when settings open,
  `DOCK_HEIGHT*` constants; 2600 ms auto-hide), chrome collapse when controls
  hidden and no menu/dialog, applies subtitle style + display from settings,
  hotkeys, double-click fullscreen via `cinema:activity`, seeks enum, self-managed
  ending/error/loading overlays, keyboard handling for Escape/menu, etc.
- `CinemaControls.tsx`: dock UI (timeline, play/pause, ±seek, mute/volume, speed,
  subtitles toggle, display button, settings/audio button, fullscreen), embeds
  `CinemaSettingsPanel` when open.
- `CinemaSettingsPanel.tsx`: tabs `subtitles`, `display`, `audio`, `appearance`;
  subtitle track list + Off + saved external files + Find/Import; display mode
  buttons (Fit/Fill Screen/Stretch/Zoom) with labels/defaults, zoom slider,
  pan sliders, crop top/bottom sliders + Reset crop + Reset display; audio tracks
  from MPV; appearance controls + Reset to defaults.
- `CinemaTimeline.tsx`: pointer drag preview, click seek, keyboard seek
  (5 s / Shift 30 s, Home/End).
- `CinemaSubtitleBar.tsx`: legacy HTML subtitle strip, **unused** (verified: no
  imports).
- `PlayerControls.tsx`: Learning Mode bottom bar (seek, ±5 s, play/pause, volume,
  speed, subtitle track picker, load file, captions toggle, fullscreen).
- `SubtitleStudyPanel.tsx`: Learning Mode panel with file picker, offset
  ±0.25 s/reset, Find/Import/Reload/Hide, Prev/Play/Next/Replay, modes +
  Repeat count, Exit practice, Previous/Current/Next cards, optional all-sentences
  list, auto-scroll.
- `FindSubtitlesDialog.tsx`: modal over player; hides MPV surface while open
  (`videoPlayerService.setSurfaceVisible(false/true)`), loads languages,
  metadata, setup, preferences; credential form; search form/sort/results with
  match details; download selected; "Your subtitles for this movie" list with
  Use/Remove/Re-download; Escape closes.
- `hooks/useSubtitleStudy.ts`: main subtitle state orchestration (file list,
  selected file, segments, controller, MPV loading, auto-import of selected
  external track, selection persistence, download load, offset, reload, remove).
- `services/subtitlePlaybackController.ts`: framework-free sentence state machine
  with session ids, gate tokens, serialized native calls.
- `services/subtitleService.ts`: HTTP client for the sidecar; starts it via
  `nativeApi.subtitleBackendInfo()`, caches base URL, retries once on fetch
  failure, parses `{detail:{code,message}}` errors into `SubtitleServiceError`.
- `services/native.ts`: single typed wrapper for every Tauri command/event.
- `services/videoPlayerService.ts`: typed player API, event subscription fan-out,
  serialized mouse-watch calls, surface controls.
- `services/databaseService.ts`, `mediaService.ts`, `settingsService.ts`:
  wrappers for library, import dialog, settings/diagnostics.
- `stores/PlayerContext.tsx`: reducer (`applyPlayerEvent`), snapshot, actions,
  mute memory (`lastAudibleVolume`), subtitle errors kept non-fatal.
- `stores/SettingsContext.tsx`: loads settings, optimistic update + rollback on
  error, applies `document.documentElement.dataset.theme`.
- `stores/LibraryContext.tsx`: movie list, import dialog, remove.
- `stores/NavigationContext.tsx`: simple in-memory page state
  (`home|library|player|practice|vocabulary|settings`) and `activeMovieId`.
- `hooks/useVideoBounds.ts`: reports element rect in physical pixels to
  `player_set_bounds` via `ResizeObserver` + `requestAnimationFrame`.
- `hooks/usePlayerHotkeys.ts`: Space/K, arrows, M, C, F, Escape.
- `utils/format.ts`, `utils/library.ts`, `utils/subtitles.ts`, `utils/color.ts`,
  `utils/errors.ts`, `utils/cn.ts`: pure helpers with Vitest coverage for the
  first three.

### 3.4 Architectural patterns worth preserving

1. **MPV is the source of truth** for tracks (`track-list`, `sid`, `aid`), time,
   pause, speed, volume, EOF; UI re-reads from events/snapshots.
2. **Native surface above WebView2** (see Section 8): HTML overlays only show
   while the surface is hidden or outside the video rectangle.
3. **Rust owns the SQLite schema**; Python only reads/writes existing tables.
   Python never starts migrations.
4. **Thin commands, services own logic**; commands handle threading (`blocking`,
   `on_main`) and DTO conversion.
5. **Typed native boundary**: every Tauri command/event is declared in
   `native.ts`; components use hooks/services.
6. **Event-driven MPV** with request-id IPC (no sleeps for responses except pipe
   connect retry).
7. **Framework-free sentence controller** with stale-event protection and
   serialized async calls.
8. **Settings normalization in Rust** (`AppSettings::normalized`) protects MPV/UI
   from bad values; frontend also clamps some sliders.
9. **All user media is read-only**: import never copies/moves/deletes originals;
   crop is a playback-view setting only; removing only deletes DB rows and
   thumbnails.

---

## 4. Database and Data Models

**Location:** `%APPDATA%\com.movieshadowing.studio\movie_shadowing_studio.db`
(Tauri app data dir). WAL mode, foreign keys on. Same file shared by Rust
(`rusqlite`) and Python (`sqlite3`) with `busy_timeout = 5000`.

**Migrations** are embedded SQL files from `database/migrations/` in Rust
`db::MIGRATIONS`, applied in order inside transactions and recorded in
`schema_migrations(version, name, applied_at)`. To change the schema: add a new
numbered SQL file, add a `Migration` entry in `db.rs`, keep `0001–0003`
unchanged. Python's `repository.py` tolerates older DBs via column checks
(`_has_column`, `_row_value`) but full schema is created by Rust.

### Tables and relationships

| Table | Key fields / constraints | Responsibility |
| --- | --- | --- |
| `movies` | `id` PK, `title`, `file_path` UNIQUE, `duration_ms`, `file_size`, `thumbnail_path`, `created_at`, `updated_at` | Library records; `file_path` is the natural key for upsert (re-import never duplicates) |
| `playback_progress` | `id` PK, `movie_id` UNIQUE FK → `movies.id ON DELETE CASCADE`, `position_ms >= 0`, `updated_at` | One progress row per movie; saved during playback and on pause/close/exit |
| `subtitle_files` | `id` PK, `movie_id` FK → `movies.id ON DELETE CASCADE`, `file_path`, `format` (default `srt`), `language`, `offset_ms`, `source` (`imported`/`downloaded`), `selected` (0/1), `provider`, `external_id`, `release_name`, `downloaded_at`, `metadata_json`, `file_size`, timestamps; UNIQUE `(movie_id, file_path)`; partial UNIQUE `(movie_id, provider, external_id)` where provider/external_id not null | Imported/downloaded subtitle metadata; selection flag; offset |
| `subtitle_segments` | `id` PK, `file_id` FK → `subtitle_files.id ON DELETE CASCADE`, `sequence >= 0`, `start_ms >= 0`, `end_ms > start_ms`, `text`; UNIQUE `(file_id, sequence)` | Parsed SRT cues (sentences) for study mode; stable IDs built in Python as `file-<fileId>#<sequence>` |
| `subtitle_downloads` | `id` PK, `movie_id` FK → `movies.id ON DELETE CASCADE`, `subtitle_file_id` FK → `subtitle_files.id ON DELETE SET NULL`, `provider`, `external_id`, `language`, `release_name`, `file_name`, `status` CHECK `completed|failed`, `error`, timestamps | Download history and failure log |
| `subtitle_preferences` | `key` PK, `value`, `updated_at` | Key/value prefs: `search_language`, `prefer_hearing_impaired` |

**Important rules/constraints:**
- Removing a movie relies on `ON DELETE CASCADE` to delete progress, subtitle
  files, segments, downloads; the movie file itself is untouched.
- `subtitle_files.selected` is intended to have at most one selected row per
  movie, enforced in Python (`select_file` clears others, `clear_selection`
  clears all, `delete_file` promotes another row if the selected one is deleted).
- Only `source='downloaded'` files inside the managed folder
  (`<data_dir>/subtitles/movie-<id>/`) are deleted from disk on record removal.
  Imported user files stay on disk.
- `offset_ms` bounded to ±60 s in Python; segment times returned already include
  the offset (`sourceStartMs/sourceEndMs` keep raw values).
- `duration_ms` can be filled later by MPV (`Database::set_duration`).
- `thumbnail_path` points to app-generated JPEG in `thumbnails/`; base64-inlined
  for the UI on list (not stored as data URL).
- No multi-tenancy; all data is local to the Windows user's profile.

**App data layout (`%APPDATA%\com.movieshadowing.studio`):**
`movie_shadowing_studio.db` (+ WAL/SHM), `thumbnails/`, `subtitles/movie-<id>/`,
`logs/mpv.log`, `logs/subtitle-backend.log`, `credentials.bin`, and
`settings.json` (config dir; on Windows the same Roaming folder in practice).

---

## 5. Core Business Logic and Workflows

### 5.1 Import a movie
- **Trigger:** "Import Movie" in Home/Library (`mediaService.importWithDialog`).
- **Flow:** `nativeApi.pickMovieFile` → `commands::movies::pick_movie_file`
  (dialog filter mp4/mkv/avi/mov) → `mediaService.importMovie(path)` →
  `commands::movies::import_movie` → `library::import_movie`:
  `validate_media_file` (cleans quotes/spaces, exists, file, supported ext) →
  `probe_metadata` (title = file stem or "Untitled", size, ffprobe duration if
  available) → existing record by path? keep valid thumbnail → else
  `extract_thumbnail` (ffmpeg frame at ~5 s/25%/0.5 s, retry at 0, `scale=480:-2`,
  JPEG in `thumbnails/thumb-<uuid>.jpg`) → `db.upsert_movie` (conflict on
  `file_path`) → delete replaced app-generated thumbnail → `entry_to_dto` with
  base64 thumbnail.
- **Validations:** codes `INVALID_PATH`, `FILE_NOT_FOUND`, `NOT_A_FILE`,
  `UNSUPPORTED_FORMAT`. Re-import returns the same record.
- **No external dependency required:** FFmpeg optional.

### 5.2 Remove a movie
- **Trigger:** Remove in Library (`MovieCard` → `LibraryContext.removeMovie`).
- **Flow:** `remove_movie` reads existing movie and thumbnail, `db.remove_movie`
  (cascades), deletes only app-generated thumbnail, stops playback/hides surface
  if this movie is open, clears `last_opened_movie_id` if it matches. Original
  movie file is never touched.

### 5.3 Open a movie and play (shared by Cinema and Learning)
- **Trigger:** `openPlayer(movieId)` → `PlayerPage` mounts → `PlayerContext.openMovie`
  → `videoPlayerService.openMovie` → `player_open(movieId)`.
- **Rust flow (`commands/player.rs::player_open`):**
  1. Load movie row; verify file exists (`MOVIE_NOT_FOUND` / `FILE_NOT_FOUND`).
  2. `ensure_container`: create hidden Win32 child container on GUI thread if
     needed, apply pending bounds.
  3. Reuse alive `MpvPlayer` or spawn new `mpv.exe` (args in Section 8; embedded
     HWND, log file `logs/mpv.log`), read `mpv-version`, store in `PlayerSlot`.
  4. Resume position from `playback_progress`; if within 2 s of known duration
     (finished), start at 0.
  5. Set `PlayerSlot` movie/title/path/position/duration, clear error; save
     `last_opened_movie_id`.
  6. Apply `default_playback_speed`, `volume`, cinema subtitle style (computed
     from settings + pending bounds), cinema display (crop reapplied on load
     once source size is known), default subtitle language, and pending
     selected subtitle from DB (`db.get_selected_subtitle`) with its offset.
  7. `player.open(path, start_ms)` → MPV `loadfile` with `start` option.
  8. Return `player_state()` snapshot.
- **MPV startup args (observed in `mpv.rs::spawn`):** `--idle=yes --no-config
  --input-ipc-server=\\.\pipe\MovieShadowingStudio-<pid>-<uuid>
  --input-default-bindings=no --input-builtin-bindings=no --osc=no --osd-level=0
  --hwdec=auto-safe --keep-open=yes --keep-open-pause=yes --force-window=no
  --resume-playback=no --save-position-on-quit=no --ytdl=no --load-scripts=no
  --audio-client-name=Movie Shadowing Studio --title=... --cursor-autohide=1500
  --cursor-autohide-fs-only=no --wid=<hwnd> --msg-level=all=v --log-file=...`.
- **MPV embedding:** container child window kept at top of z-order; MPV creates
  its own window inside `--wid`. Surface shown only when `vo-configured`/video
  ready and not ended/error/suppressed; hidden for loading/error/ended overlays.
- **Events:** MPV properties observed (`pause`, `time-pos`, `duration`, `volume`,
  `speed`, `sub-visibility`, `track-list`, `sid`, `aid`, `vo-configured`,
  `eof-reached`, `path`, `start-file`, `file-loaded`, `end-file`, etc.) →
  `PlayerEvent` (`Loading`, `Loaded`, `Duration`, `Time`, `Paused`, `Volume`,
  `Speed`, `SubtitleVisibility`, `SubtitleTracks`, `AudioTracks`,
  `PauseAtReached`, `VideoReady`, `EndFile`, `MpvExited`, `Error`) → emit
  `player:event` → `PlayerContext` reducer.
- **Time:** time events throttled to 100 ms while playing; seeks/pauses emitted
  immediately. EOF: MPV with `--keep-open` sets `eof-reached` and pauses instead
  of `end-file`; the player emits `EndFile { reason: "eof" }` from that.
- **Progress persistence:** `state::handle_mpv_event` saves position at most
  every 2 s while playing, immediately on pause, on close and on app shutdown;
  at EOF stores final position so the movie is not offered as "continue
  watching". `continue_watching` query requires `position_ms >= 3000` and
  `position_ms < duration - 5000` (or unknown duration).
- **Watch again:** EOF leaves last frame; seeking to 0/playing resumes; surface
  shown again on unpause if `surface_should_show`.

### 5.4 Close player / exit app
- `player_close`: clears slot fields, hides surface, saves progress, persists
  volume, stops MPV (`stop`), MPV stays alive idle for fast reopening.
- App exit (`RunEvent::Exit`): `save_window_preferences` then `shutdown`
  (save progress, dispose MPV child, destroy container, stop cursor watcher,
  stop Python sidecar).

### 5.5 Subtitle tracks and default language (MPV tracks)
- **Listing:** `track-list` is parsed by `parse_track_list` (only `type=="sub"`,
  `selected` from `main-selection == 0`, external file dedupe keeping selected
  one) into snapshot/event; `sid` change triggers a re-read.
- **Selection:** `select_subtitle(track_id)` → `set_property sid <id>` +
  `sub-visibility true`; `None` → `sid=no`. Invalid ids rejected before MPV.
- **Default language:** `player_open` calls
  `set_preferred_subtitle_language(settings.subtitle_language)`; on
  `file-loaded`, player picks best match via `pick_preferred_subtitle` (regular
  over forced, then `default` flag, then file order; ISO 639-1 ↔ 639-2/T/B and
  region tags via `canonical_language`; `und`/unknown never match) and selects
  it before emitting `Loaded`.
- **Selected external subtitle restore:** `player_open` reads latest
  `subtitle_files.selected=1` row (file_path + offset) via
  `get_selected_subtitle`, passes as pending subtitle; applied on load
  (`sub-add ... select` + `sub-delay offset/1000`).
- **External file load:** caption icon/"Load subtitle file…" → `pick_subtitle_file`
  (dialog srt/ass/ssa/vtt/sub, starts in movie folder) → `player_add_subtitle` →
  `validate_subtitle_file` + `sub-add <path> select` + `sub-visibility true`.
  Subtitle failures are non-fatal and shown in `subtitleError`.
- **Subtitle offset/reload/remove:** `player_set_subtitle_delay` sets MPV
  `sub-delay` clamped ±60 s; `player_reload_subtitle` (`sub-reload`);
  `player_remove_subtitle` (external tracks). Learning panel offset buttons also
  update the DB offset and MPV delay.
- **Hide/show:** `player_set_subtitle_visibility` sets `sub-visibility`.
- **Audio tracks:** `parse_audio_tracks` (`aid`, title, lang, codec, channels,
  default, selected, external); selecting calls `set_property aid <id>` without
  pausing/seeking.

### 5.6 Study subtitles (Python sidecar + DB segments)
- **Startup:** first `subtitleService` call → `nativeApi.subtitleBackendInfo` →
  `commands::subtitles::subtitle_backend_info` → `PythonBackend::ensure_started`
  spawns uvicorn with random loopback port and `MSS_DB_PATH`, waits for TCP.
- **Import SRT as study file:**
  - From Learning panel `Import`: file picker → `POST /api/movies/{id}/subtitle-files`
    `{path, language}`. Python validates `.srt` only
    (`UNSUPPORTED_STUDY_FORMAT` otherwise), reads bytes, decodes, strict-parses
    cues (`INVALID_SRT` on failure), upserts `subtitle_files`, replaces
    `subtitle_segments`, selects it if the movie has no selected file; returns
    detail with segments. Then frontend best-effort loads into MPV, sets delay,
    marks selected (`selectFile`).
  - Automatic: when user selects an external subtitle track in MPV,
    `useSubtitleStudy` finds/imports that path as a study file, selects it and
    applies its delay. If user picks an embedded track or Off, it clears stale
    external selection (`DELETE /api/movies/{id}/subtitles/select`) unless
    still opening.
  - Cinema panel / Find Subtitles "Use" can switch files, download, etc.
- **Segments model:** returned segment IDs are `file-<fileId>#<sequence>` with
  `startMs/endMs` offset-applied and `sourceStartMs/sourceEndMs` raw.
- **Offset:** `PATCH /api/subtitle-files/{id}/offset` with `offsetMs` or
  `deltaMs`; limit ±60 000 ms; frontend also sets MPV `sub-delay` to
  `offsetMs / 1000`.
- **Reload:** `POST .../reload` re-reads file and replaces segments (keeps
  offset); frontend calls `player_reload_subtitle`.
- **Remove:** `DELETE /api/subtitles/{id}` deletes record (cascades segments),
  promotes another selected row, deletes managed download from disk only;
  frontend selects replacement if any and loads it.
- **Persistence:** selected file is stored per movie (`selected=1`) and restored
  on reopen both in Rust (`player_open` pending subtitle) and in
  `useSubtitleStudy` (`listFiles` → get selected detail).

### 5.7 Sentence-by-sentence playback (Learning Mode, also click sentence)
- **Trigger:** click a sentence card/row; Prev/Next/Play/Replay buttons; keys
  Left/Right/Space/Enter/R/Esc.
- **Controller:** `SubtitlePlaybackController` owns state; it arms the MPV
  pause boundary via `videoPlayerService.setPauseAt(endMs)` (Rust
  `player_set_pause_at` returns gate token), then seeks to `segment.startMs`,
  then plays. MPV itself pauses when position reaches the boundary and Rust
  emits `PauseAtReached { token, positionMs }`; controller validates token and
  session id, then applies mode:
  - `single`: stop at sentence end (`isPausedAtSegmentEnd` true).
  - `repeat`: replay the same sentence indefinitely.
  - `repeatCount` (2–10): replay until completed count reaches repeat count.
  - `continuous`: boundary is end of the last sentence; highlight follows
    playing sentence; stops at last sentence end.
- **Manual seek** (jump > 2 s in `time` events or external call) cancels
  repetition but keeps selection (`onManualSeek` clears pause gate).
- **MPV pause gate (Rust):** `PlayerCore` stores `PauseGate { target_ms, token,
  epoch }`; on `Time` crossing boundary calls `set_property pause yes` and emits
  `PauseAtReached`; clearing/replacing invalidates old tokens. Tested in
  `tests/sentence_playback.rs`.
- **Settings defaults:** `defaultSubtitlePlaybackMode`, `defaultRepeatCount`
  applied when movie/settings default changes.

### 5.8 Cinema Mode (immersive watching)
- **Entry:** Settings `subtitleMode == "cinema"` (default). `PlayerPage` renders
  `CinemaPlayer`; `AppShell` hides Sidebar.
- **Layout:** slim top bar (back, title, Cinema/Learning switch), video hole with
  native surface, reserved dock below (80 px; 376 px with settings panel open).
  Controls auto-hide after 2600 ms of no mouse activity while playing **or
  paused**; when hidden, header/dock collapse (`chromeCollapsed`) and surface
  expands. Loading/ended/error/open menu/Find dialog keep chrome visible.
  Mouse activity over the MPV picture arrives through the Rust cursor watcher
  event `cinema:activity`; double-click toggles fullscreen; Escape closes the
  settings menu first, then exits fullscreen.
- **Hotkeys:** same `usePlayerHotkeys` (Space/K, Left/Right seek by
  `seekStepSeconds`, Up/Down volume ±5, M mute, C subtitles, F fullscreen,
  Escape fullscreen). Feedback pill in dock for seek/volume/mute/play-pause.
- **MPV-drawn subtitles (Cinema):** `CinemaPlayer` builds `CinemaSubtitleStyle`
  from `cinemaSubtitle*` settings and calls
  `player_set_cinema_subtitle_style`; Rust computes horizontal margin from video
  bounds and max width, then sets MPV properties: `sub-font`, `sub-font-size`,
  `sub-color` (`#FFRRGGBB`), `sub-border-style` (`background-box` if opacity >
  0.05 else `outline-and-shadow`), `sub-back-color` (`#AARRGGBB` with alpha =
  opacity*255), `sub-outline-size`, `sub-outline-color`, `sub-shadow-offset`,
  `sub-pos` (100 − verticalPosition), `sub-margin-x` (scaled to 720p reference),
  `sub-use-margins=true`, `sub-ass-override=force`, `sub-ass-force-margins=true`.
  Style is applied on open and on appearance changes.
- **Display modes (`apply_cinema_display`):** uses MPV `video-params` source
  size; manual crop top/bottom percent (0–30 each) → `video-crop="WxH+0+Y"` on
  original source size (never modifies file); crop removed with `video-crop=""`.
  Mode mapping:
  - `fit`: `keepaspect=true`, `panscan=0`, `video-zoom=0`, pan 0.
  - `fill`: `keepaspect=true`, `panscan=1.0`, `video-zoom=0`, pan 0.
  - `stretch`: `keepaspect=false`, `panscan=0`, `video-zoom=0`, pan 0.
  - `zoom`: `keepaspect=true`, `panscan=0`, `video-zoom=log2(zoomPercent/100)`,
    pan converted from -100..100% and capped to actual overflow of zoomed
    picture over MPV OSD area (`osd-width`/`osd-height`), so picture cannot be
    pushed off-screen; pan recomputed after layout settles
    (`useLayoutSettleTick` 320–360 ms).
  Also always sets `video-align-x=0`, `video-align-y=0`. Applied on open (crop
  re-applied on file load) and when display settings change. Playback is not
  paused/seeked. No automatic black-border detection by design.
- **Settings panel tabs:** Subtitles (Off/tracks/saved files/Find/Import),
  Display (modes, zoom/pan, crop, reset), Audio (real MPV metadata only),
  Appearance (Cinema subtitle font/size/color/box/position/width/reset).
- **Find Subtitles in Cinema:** dialog hides the native surface while open;
  closing restores surface at same playback position.
- **Fullscreen:** `set_fullscreen` wraps Tauri window fullscreen; AppShell hides
  sidebar/top bar; layout reports new bounds to surface.

### 5.9 Settings persistence
- **Trigger:** Settings page or player setting changes → `SettingsContext.updateSettings`
  → `nativeApi.settingsUpdate` → `commands::settings::settings_update` →
  `SettingsStore::save` (normalize → pretty JSON → write `.json.tmp` → rename)
  → update in-memory `AppState.settings`.
- **Load:** on startup `SettingsStore::load`; missing/broken JSON → defaults;
  `#[serde(default)]` allows older files to load.
- **Normalized ranges (security/UX):** theme `dark|light`; speed 0.25–4.0;
  language lowercase alnum/`-`/`_` max 16 else `en`; panel height 140–600; panel
  position `right|bottom`; study font size 11–30; hex colors normalized; opacity
  0–1; modes validated; font family sanitized (letters, digits, space, `-`, `_`,
  `,`, `'`, max 80); max width 40–100; repeat count 2–10; volume 0–100; seek step
  1–60 s; pause-on-minimize bool; cinema subtitle font size 24–90, vertical
  position 0–40, max width 40–100; display mode `fit|fill|stretch|zoom`; zoom
  100–300; pan ±100; crop 0–30; window size 1024–7680 × 660–4320.
- **Volume/window state:** volume saved throttled while playing and on
  pause/close/exit (values ≤ 0.5 ignored so mute isn't persisted); window size +
  maximized saved on exit; position is not saved.

### 5.10 Subtitle discovery and download (Python sidecar)
- **Trigger:** Find Subtitles dialog in player.
- **Setup/credentials:** `GET /api/subtitles/setup` returns provider status
  without secrets; `PUT/DELETE /api/subtitles/setup/credentials` store
  `opensubtitlesApiKey/Username/Password` via `save_credentials` (DPAPI on
  Windows, atomic `credentials.bin`), invalidates provider login cache.
- **Metadata:** `GET /api/movies/{id}/metadata` → `metadata_from_db` builds
  title/year/season/episode/IMDb/suggested title/release tags/moviehash from DB
  row + file name (and previous download metadata if present).
- **Preferences:** `GET/PUT /api/subtitles/preferences` stored in
  `subtitle_preferences`; language validated against static language list.
- **Search:** Dialog loads languages/metadata/setup/preferences, pre-fills form
  (editable title/year/IMDb/media type/season/episode/edition), language picker
  (native names, common first). `POST /api/subtitles/search` → `search_service.search`:
  validate language, get provider, build `MatchContext` from request overrides
  or metadata, call `OpenSubtitlesProvider.search` (requires API key; sends
  `languages`, `query`, `page`, optional year/imdb/type/season/episode/moviehash),
  parse results, `rank_results` (score 0–100 from IMDb/hash matches, episode
  identity, title similarity, year, duration, resolution/source/edition tags,
  language, SRT preference, hearing-impaired preference, machine-translation
  penalty, download count/rating tie-breakers; labels Excellent/Good/Possible/
  Uncertain; reasons/warnings; at most one `recommended`), sort by
  best/language/compatibility/downloads, cache response in memory 30 min keyed
  by `searchId`.
- **Download:** user selects result → `POST /api/subtitles/download {searchId,
  resultId}` → `download_service.download`: find cached search entry, reset if
  existing downloaded file still on disk (`alreadyDownloaded`), require int
  `fileId`, call `provider.download_link` (POST `/download` with login token if
  account configured; retry once after re-login on auth failure), fetch HTTPS
  URL with 20 MB limit and HTML detection, `prepare_downloaded_bytes` (archive
  extraction with traversal/size checks, format detection/content validation,
  decode + normalize to UTF-8), save under managed folder, upsert
  `subtitle_files` with `source='downloaded'`, dedupe by
  `(movie_id, provider, external_id)`, replace segments for SRT, insert
  `subtitle_downloads` completed row, log failures; returns file detail,
  remaining downloads/reset time, playback info (`filePath`, `offsetMs`,
  `subDelaySeconds`, `format`, `playable`, `segmentsAvailable`). Existing
  selected subtitle is **not changed** by download; frontend loads the file into
  MPV (`addSubtitleFile` + delay) and only then calls `selectFile` (if MPV fails,
  previous selection stays).
- **Redownload:** `POST /api/movies/{id}/subtitles/redownload {fileId}` requires
  source downloaded with provider/externalId and stored `providerFileId` in
  metadata; downloads again to same managed path, updates metadata.
- **Use / Remove / Select:** `POST /api/movies/{id}/subtitles/select {fileId}`
  sets selected flag; `DELETE /api/movies/{id}/subtitles/select` clears;
  `DELETE /api/subtitles/{id}` removes record + managed file.
- **Providers:** registry supports adding a new `SubtitleProvider` in
  `backend/app/providers/__init__.py`; OpenSubtitles is the only one.

### 5.11 Cinema cursor watcher
- `CinemaPlayer` calls `videoPlayerService.setCinemaMouseWatch(active)` when
  mounted/unmounted (serialized queue). Rust `commands::cinema::cinema_mouse_watch`
  starts a thread when active, increments generation; loop polls cursor (70 ms),
  checks cursor inside `PlayerSlot.pending_bounds` (unless suppressed), emits
  `cinema:activity` `"move"` on movement; detects two left-button presses within
  450 ms as `"doubleClick"`. Stored thread handle replaced; `stop_mouse_watch` on
  app exit. Non-Windows fallback loop sleeps 200 ms.

---

## 6. API and Frontend Architecture

### 6.1 Tauri commands (registered in `src-tauri/src/lib.rs`)

All return `AppResult<T>` → serialized error `{code, message}`; DTOs use
camelCase (`#[serde(rename_all = "camelCase")]`).

| Area | Commands |
| --- | --- |
| Library | `pick_movie_file() -> Option<String>`, `import_movie(path) -> MovieDto`, `movies_list() -> Vec<MovieDto>`, `remove_movie(id)` |
| Settings | `settings_get() -> AppSettings`, `settings_update(settings) -> AppSettings`, `app_diagnostics() -> DiagnosticsDto` |
| Player session | `player_state() -> PlayerStateDto`, `player_open(movieId) -> PlayerStateDto`, `player_close()`, `player_play()`, `player_pause()`, `player_toggle_pause() -> bool`, `player_seek(positionMs)`, `player_set_speed(speed)`, `player_set_volume(volume)` |
| Tracks/subtitles | `player_set_subtitle_visibility(visible)`, `player_select_subtitle(trackId: Option<i64>)`, `player_select_audio(trackId)`, `player_add_subtitle(path)`, `pick_subtitle_file() -> Option<String>`, `player_set_subtitle_delay(seconds)`, `player_reload_subtitle()`, `player_remove_subtitle(trackId)`, `player_set_cinema_subtitle_style(style)` |
| Sentence gate | `player_set_pause_at(targetMs: Option<i64>) -> u64` (gate token) |
| Cinema display | `player_set_cinema_display(display: CinemaDisplay)`, `cinema_mouse_watch(active)` |
| Surface/window | `player_set_bounds(x,y,width,height)` (physical px relative to client area), `player_set_surface_visible(visible)` (sets `surface_suppressed = !visible`), `set_fullscreen(enabled) -> bool` |
| Subtitles sidecar | `subtitle_backend_info() -> { baseUrl }` |

**Events emitted to frontend:** `player:event` (payload `PlayerEvent`, tagged by
`type` in camelCase), `cinema:activity` (`"move" | "doubleClick"`).

**Event names/types in TS:** see `frontend/src/types/index.ts` (`PlayerEvent`,
`PlayerState`, `Consumer` types for subtitle discovery, settings, etc.).
`SubtitleTrack` includes `externalFilename` (used to match external MPV tracks
with DB files); `AudioTrack` includes codec/channels.

### 6.2 Python HTTP API (sidecar, loopback only)

Base URL given by `subtitle_backend_info`; JSON camelCase; errors
`{detail:{code,message}}` with HTTP status. CORS allows all (local only).

| Method & path | Purpose |
| --- | --- |
| `GET /health` | `{status:"ok", version}` |
| `GET /api/movies/{movie_id}/subtitle-files` | List study subtitle summaries |
| `POST /api/movies/{movie_id}/subtitle-files` | Import SRT (`{path, language?}`) → detail with segments |
| `GET /api/subtitle-files/{file_id}` | Detail with segments |
| `PATCH /api/subtitle-files/{file_id}/offset` | `{offsetMs}` or `{deltaMs}` (±60 s) |
| `POST /api/subtitle-files/{file_id}/reload` | Re-read SRT, replace segments |
| `DELETE /api/subtitle-files/{file_id}` | Delete record + segments (managed file only) |
| `GET /api/movies/{movie_id}/subtitles` | Alias of list (discovery flow) |
| `POST /api/movies/{movie_id}/subtitles/select` | `{fileId}` mark selected |
| `DELETE /api/movies/{movie_id}/subtitles/select` | Clear selection |
| `DELETE /api/subtitles/{subtitle_id}` | Remove subtitle (managed copy only) |
| `PATCH /api/subtitles/{subtitle_id}/offset` | Offset alias |
| `GET /api/subtitles/languages` | Static language list |
| `GET /api/movies/{movie_id}/metadata` | Metadata + moviehash for search |
| `GET /api/subtitles/setup` | Provider statuses + credential storage note |
| `PUT /api/subtitles/setup/credentials` | Save/clear `opensubtitlesApiKey`, `Username`, `Password` |
| `DELETE /api/subtitles/setup/credentials` | Clear credentials |
| `GET/PUT /api/subtitles/preferences` | `{searchLanguage, preferHearingImpaired}` |
| `POST /api/subtitles/search` | Search + ranked results (cached by `searchId`) |
| `GET /api/subtitles/search/{search_id}` | Retrieve cached search |
| `POST /api/subtitles/download` | `{searchId, resultId}` download/validate/save |
| `POST /api/movies/{movie_id}/subtitles/redownload` | `{fileId}` re-download managed file |

### 6.3 Authentication / authorization
- No user accounts or login for the app itself. Single local Windows user; data
  in that user's `%APPDATA%`. Tauri capability `default.json` grants
  `core:default` only to window `main`. CSP in `tauri.conf.json` allows self,
  data images, inline styles, IPC and `http://127.0.0.1:*`.
- OpenSubtitles credentials are user-supplied and stored encrypted with Windows
  DPAPI (current-user scope) by the Python sidecar; tokens live only in Python
  memory; credentials never sent to frontend or returned in setup status (only
  booleans/username).
- Sidecar listens on `127.0.0.1` random port and allows any origin for local UI.

### 6.4 Frontend state management and components
- Four contexts (`Settings`, `Library`, `Player`, `Navigation`) with hooks;
  player reducer maps `PlayerEvent`s; subtitle study state lives in
  `useSubtitleStudy` hook (one instance in PlayerPage) and is passed to
  Cinema/Learning components; `SubtitlePlaybackController` is instantiated in
  `useSubtitleStudy` and is framework-free.
- Native service boundary: components/hooks use `videoPlayerService`,
  `databaseService`, `mediaService`, `settingsService`, `subtitleService`;
  `native.ts` is the only place calling Tauri `invoke`/`listen`.
- Reusable UI components in `components/common`; player UI split by mode; Cinema
  components in `components/player/Cinema*.tsx`.

---

## 7. Implementation Status

> Classification verified against code/README. "Completed" means code exists
> and README reports manual/automated verification; full suites were not re-run
> in this documentation pass.

### Completed
- Foundation: Tauri v2 + React/TS/Vite/Tailwind scaffold; build scripts; NSIS
  release build (v0.1.0 installer built in Milestone 1; not rebuilt later per
  README). Window state restore, theme, diagnostics.
- Library: import MP4/MKV/AVI/MOV with validation, ffprobe duration, ffmpeg
  thumbnail, SQLite upsert, list, remove (media untouched), Home "Continue
  watching"/"Recently watched", progress persistence.
- MPV playback: managed process, overlapped named-pipe IPC with request ids,
  embedded Win32 container, play/pause/seek/speed/volume/mute, EOF/error/
  missing-file handling, fullscreen, surface bounds and hide/show, progress and
  volume persistence, clean shutdown.
- Subtitles: MPV track list (embedded/external), language matching and default
  language on load, picker/Off/visibility, external file picker and validation,
  external track dedupe, audio track listing/switching without restart.
- Study: Python sidecar auto-start, SRT decode/parse/segments, import/select/
  clear/reload/remove, offsets and MPV delay, persistent selected subtitle,
  sentence panel Previous/Current/Next, modes single/repeat/repeatCount/
  continuous, keyboard shortcuts, auto-pause gate (`player_set_pause_at`).
- Discovery: OpenSubtitles provider client, metadata/hash/tag extraction,
  matching/ranking with reasons/warnings/labels, language list, preferences,
  credential setup with DPAPI, search cache, safe download (ZIP/GZIP, validation,
  UTF-8 normalization, managed storage, dedupe, history, failure logging),
  redownload, selection, Find Subtitles dialog.
- Cinema Mode: immersive layout/hiding sidebar, MPV-drawn cinema subtitle style
  and persistence, display modes Fit/Fill/Stretch/Zoom with pan limits, manual
  top/bottom crop via `video-crop` without modifying files, timeline seek/hover/
  drag, auto-hide controls+dock with cursor watcher, double-click fullscreen,
  Escape handling, top bar mode switch, settings panel tabs, Find Subtitles
  surface suppression, audio track selection, window/volume/seek-step settings.
- Tests present: Rust integration tests in `src-tauri/tests/` — **52 `#[test]`
  functions** counted by grep: `database.rs` 11, `embed_window.rs` 1,
  `library.rs` 9, `mpv_playback.rs` 6, `sentence_playback.rs` 4,
  `settings.rs` 8, `subtitle_backend.rs` 1, `subtitles.rs` 12. Python pytest in
  `backend/tests/` — 39 `def test_` functions (README reports 45 passing cases
  because `test_valid_or_invalid_inputs` is parametrized). Frontend Vitest — 30
  `it()` cases in 4 files (`subtitlePlaybackController.test.ts` 9,
  `format.test.ts` 10, `library.test.ts` 6, `subtitles.test.ts` 5). README
  states last runs: Rust 52, Python 45, frontend 30, typecheck/build pass
  **(not run here)**. Use the test commands in Section 9 for authoritative
  results.

### In Progress
- No partially implemented feature was found in code marked as in progress.
  Latest work (commit `fc80d51`) is Cinema display-mode regression tests and
  README verification notes. README lists manual-verification gaps (live
  OpenSubtitles with real key, 4K HDR in Cinema, multi-monitor window position,
  visual Stretch, etc.) — these are unverified areas, not necessarily in-progress
  code.

### Not Started / Placeholders
- Practice page: placeholder ("not available yet") — recording, voice
  comparison, practice statistics.
- Vocabulary page: placeholder — saving expressions, review sessions.
- Home "Practice statistics" tiles show "—" (no fake data).
- Pronunciation analysis, AI feedback, vocabulary persistence, Faster-Whisper /
  audio pipelines (README mentions Python sidecar future; Python currently only
  does subtitles).
- Automatic black-border detection (intentionally left out; manual crop exists).
- Sentence segmentation of multi-sentence cues preserving timing metadata;
  non-SRT formats (ASS/SSA/VTT) are not parsed into study sentences.
- RAR/7z subtitle archive extraction (clear error) and automatic online metadata
  lookup (metadata only from DB/file name, editable in dialog).
- Live OpenSubtitles search/download verification with a real API key (tests
  use fake provider/transport); second subtitle provider.
- Practice/recordings, vocabulary DB migrations (none exist).
- Window position persistence (only size/maximized stored).
- Rebuild of NSIS installer for Milestones 2–5 (README: installer is from
  Milestone 1, v0.1.0).

### Known Issues / Limitations / Technical Debt
- **Outdated README statements** (code is newer): README "Known issues" still
  says Cinema subtitles are drawn in an HTML strip beside the video (now MPV
  draws them; `CinemaSubtitleBar.tsx` is unused), and that double-click
  fullscreen is not available (now `commands/cinema.rs` detects double-click via
  cursor watcher). README "Cinema Mode and Learning Mode" row and "Cinema Mode
  subtitles are drawn in an HTML strip" sentence should be read with care.
  README status row also says "Rust 51 tests" while later text/count says 52.
- **Version inconsistencies** (Section 2): package.json 0.2.0 vs Cargo/tauri
  0.3.0 vs backend 0.4.0 vs Sidebar "Milestone 2 · v0.2.0".
- **Native surface covers WebView in video rectangle**: HTML overlays (loading,
  error, finished, Find Subtitles dialog) require hiding the MPV surface
  (`player_set_surface_visible`); nothing HTML can overlay the moving picture.
  Clicks on video go to MPV, not React; control via cursor watcher.
  Zoom/crop/pan geometry requires layout settling and source `video-params`;
  crop/pan are skipped before file load and reapplied on load.
- **Subtitle rendering with margins**: with `sub-use-margins`/
  `sub-ass-force-margins`, subtitles can render in bottom letterbox bar when
  present; not clipped, but placement follows MPV margins. Bitmap/embedded
  subtitle tracks cannot be parsed into study sentences (no file path).
- **Learning Mode embedded tracks**: no file path, so study panel shows empty
  state; external subtitle import only supports SRT for study.
- **OpenSubtitles**: needs API key; live API not verified in repo; free plan
  limits; RAR/7z unsupported; response cached in memory only (lost on sidecar
  restart; restart loses `searchId`).
- **Python sidecar is a dev/runtime dependency**: requires Python 3 with
  FastAPI/uvicorn on PATH (or `MSS_PYTHON`); packaging of the Python backend
  into the installed app is not configured in `tauri.conf.json` resources
  (only `mpv.exe` resource is mapped; debug resolves
  `CARGO_MANIFEST_DIR/../backend`, release looks next to exe in `backend/` or
  `resources/backend/`). Release install may not include backend unless added.
- **No click-on-video play/pause**; double-click fullscreen only via cursor
  watcher; HiDPI/multi-monitor layouts not verified; window position not saved;
  4K HDR in Cinema not verified; 4K HEVC HDR reached ~1 GB RAM in MPV (MPV
  buffering only).
- **Tests/side effects**: Rust MPV tests need `ffmpeg` on PATH and `mpv.exe` in
  `src-tauri/resources/mpv` (or PATH); Python tests need FastAPI/uvicorn/httpx;
  test media script writes `test-media/` (git-ignored). Full suites can be slow
  and use real MPV/Python sidecar.
- **Minor code smells/duplication**: `CinemaSubtitleBar.tsx` unused; backend
  `playback.py` unused; `downloads.py::playback_info` duplicates the
  `PlaybackInfo` construction in `playback.py::SubtitlePlaybackIntegration.prepare`;
  `player_open` and `player_set_cinema_subtitle_style`
  duplicate margin calculation; `stored_metadata` is read from latest
  `subtitle_files.metadata_json` for metadata overrides; no structured logging
  besides MPV/uvicorn log files.
- `state::handle_mpv_event`/`set_surface_visible` must not be called while
  holding player lock (comment); `on_main` has 5 s timeout and must not be
  called from main thread.
- React `StrictMode` is disabled on purpose (player mount effects would double
  start/stop MPV).

---

## 8. Important Technical Decisions

1. **MPV as managed child process + JSON IPC + `--wid`, not libmpv or WebView
   `<video>`.** Chosen for Windows/Tauri fit, MPV's decoding/subtitle rendering,
   crash isolation, no custom decode code; libmpv was rejected for extra DLL/
   build/packaging complexity; separate MPV window rejected for lifecycle/focus;
   WebView video rejected for codec limits. Implications: IPC protocol, surface
   z-order/overlay constraints, MPV binary bundling (~123 MB, fetched by script,
   not committed), tests launch real MPV.
2. **Windows named-pipe client uses overlapped I/O.** Synchronous pipe handles
   deadlocked MPV (a pending read and write on one synchronous handle cannot
   coexist; pipe closed after first request). `CreateFileW` with
   `FILE_FLAG_OVERLAPPED` + overlapped `ReadFile`/`WriteFile` + event in
   `mpv.rs::transport`; one reader thread frames line-delimited JSON and routes
   responses by `request_id`/events. Do not "simplify" back to blocking I/O.
3. **App-owned Win32 container window topped above WebView2.** WebView2 in
   windowed mode composites via DWM against top-level window, so transparent
   WebView shows desktop, not a sibling child window below; container must be
   `HWND_TOP` and sized exactly to the UI video rectangle; surfaced via
   `useVideoBounds` → `player_set_bounds`. HTML overlays only visible when
   surface hidden (show/hide driven by `VideoReady`, pause/resume, EOF, errors,
   `player_close`, `surface_suppressed`).
4. **MPV `track-list`/`sid`/`aid` are the single source of truth for tracks.**
   No separate track cache; `sid` changes re-read `track-list`; default subtitle
   selection applied before emitting `Loaded` to avoid wrong-track flash.
   External auto-loaded vs app-added duplicates are deduped by normalized path
   preferring selected.
5. **Rust owns SQLite schema/migrations; Python shares the DB file.** Python
   sidecar receives `MSS_DB_PATH`, opens the same SQLite DB (WAL,
   foreign_keys ON, busy_timeout); Rust runs migrations at startup. SRT parsing
   and discovery logic live in Python to keep Rust playback lean and enable rich
   text/HTTP handling; real-time playback stays in MPV + Rust + TS.
6. **Python FastAPI sidecar on random loopback port, started on demand.** Chosen
   to avoid bundling Python logic into Rust/native build or fixed port conflict;
   Rust waits for TCP connect and logs stdout/stderr to
   `logs/subtitle-backend.log`; frontend gets base URL via Tauri command and
   talks HTTP directly. Implication: Python runtime dependency and packaging
   gap for release (see Section 7).
7. **OpenSubtitles official API + transparent local match scoring.** No
   scraping; API key required; credentials encrypted with Windows DPAPI
   (ctypes `CryptProtectData`) rather than plain config; scores/labels are
   metadata compatibility only (disclaimer shown), never "guaranteed sync";
   download is safe (HTTPS link check, size limits, archive traversal checks,
   UTF-8 normalization, managed storage only for downloads) and never changes
   the selected subtitle until MPV loads the new file.
8. **SRT is the study format; other formats only display.** Strict parser with
   line-numbered errors; charset detection (UTF-8/UTF-16/legacy via
   charset-normalizer) so Arabic/legacy files work. Segments keep raw source
   times and stable IDs for future recording work. ASS/SSA/VTT load in MPV but
   produce no study segments.
9. **Sentence playback via MPV pause gate + TS controller with tokens/sessions.**
   MPV is the clock: Rust arms `PauseGate` internally on observed `time-pos` and
   pauses itself; TS controller uses `playbackSessionId` + gate token to ignore
   stale events, serializes native calls, and detects manual seeks (> 2 s jump).
   Alternative (TS polling position) rejected for precision/race issues.
10. **Cinema display modes are MPV-native properties, no file modification.**
    Fit/Fill/Stretch/Zoom via `keepaspect`, `panscan`, `video-zoom`,
    `video-pan-x/y`, `video-align-x/y`; manual crop via `video-crop` computed
    from `video-params` original size; no auto crop because wrong auto-crop can
    remove real picture. Zoom pan clamped to actual overflow using OSD size so
    image cannot be pushed off-screen; layout-settle tick recomputes margins/pan.
11. **Cinema subtitles drawn by MPV, not HTML**, using `sub-*` properties,
    `sub-use-margins`/`sub-ass-force-margins`/`sub-ass-override=force`,
    `#AARRGGBB` colors, margin scaled from video bounds assuming 720p reference.
    Legacy `CinemaSubtitleBar` is leftover unused.
12. **Settings as JSON in config dir, normalized in Rust, atomic save.**
    Chosen over DB for simple flat user prefs; older files load via serde
    defaults; good for tests (temp settings file). Discovery search
    language/HI preference intentionally live in SQLite `subtitle_preferences`
    (shared with Python).
13. **Cursor watcher thread because native MPV window swallows WebView mouse
    events.** Polls `GetCursorPos`/`GetAsyncKeyState(VK_LBUTTON)` every 70 ms
    only in Cinema Mode, generation counter prevents stale threads, emits
    lightweight `cinema:activity`. Trade-off: loss of direct clicks on video.
14. **No uploads/telemetry; originals read-only.** Thumbnails generated in app
    data; library removal only DB + app thumbnail; downloaded subtitles in
    managed folder; imported subtitles in place and never deleted by app.
15. **MPV process kept alive idle across movies (`--idle=yes`), lazy first
    start.** Fast reopening; `Drop` kills child as safety; app exit disposes
    properly.
16. **Low-memory build workaround documented** (single Cargo job, no debug info,
    one codegen unit) for machines with limited commit memory.

---

## 9. Development Guidelines

**Before changing code:**
- Read this file and the relevant files in Section 11 only; do not re-read the
  whole repo for routine work.
- Check `git status`/`git log`; repository history has only a few commits
  (`898c035`, `9e98c19`, `fc80d51`); latest Cinema display code is in
  `9e98c19`, tests/README in `fc80d51`.

**Code style / conventions:**
- Rust: edition 2021, `AppResult<T>`/`AppError` with stable codes; commands are
  thin async wrappers using `blocking()` and `on_main()` as needed; DTOs
  `#[serde(rename_all = "camelCase")]`; services hold logic; comments explain
  non-obvious Windows/MPV behavior (keep these comments); use `Mutex` +
  poison-recovery pattern (`unwrap_or_else(|p| p.into_inner())`); regex/string
  rules centralized in services (e.g., `subtitles.rs`, `settings.rs`).
- Frontend: React function components + hooks; strict TypeScript (`noUnused*`,
  `noFallthroughCasesInSwitch`); no raw `invoke`/`listen` outside `native.ts`;
  pages call hooks/services; components under `components/{layout,player,common}`;
  pure helpers in `utils` with Vitest tests; Tailwind CSS v4 utility classes
  with theme tokens (`bg-app`, `panel`, `text`, `muted`, `accent`, etc. defined
  in `index.css`); imports relative; `cn()` for conditional classes; icons from
  `lucide-react`.
- Python: FastAPI/Pydantic camelCase models, `ApiError`/`ProviderError` with
  stable codes, `with closing(_connect(...))`, parameterized SQL, comments
  explaining safety rules; tests use fixtures in `conftest.py` and fake provider
  for network.
- Naming: snake_case Rust/Python, camelCase JSON/TS, `PlayerEvent` variants
  serialized `type` camelCase; subtitles files `snake_case`, React components
  PascalCase, hooks `useX`.

**Where new functionality goes:**
- New library/DB logic: `src-tauri/src/services/db.rs` + new Tauri command in
  `commands/movies.rs` + wrapper in `native.ts`/`databaseService.ts` + context.
- New player control: `MpvPlayer` method in `mpv.rs`, command in
  `commands/player.rs`, register in `lib.rs`, `native.ts`, `videoPlayerService.ts`,
  `PlayerContext`, then UI. Track new MPV properties in `PlayerCore` and add
  `PlayerEvent`/snapshot field/types/reducer case.
- New subtitle study/discovery endpoint: add Pydantic model in `models.py`,
  route in `main.py`, logic in `repository.py`/`search.py`/`downloads.py`/
  `storage.py`, client method in `subtitleService.ts`, types in `types/index.ts`.
- New subtitle provider: implement `SubtitleProvider` in
  `backend/app/providers/`, register in `providers/__init__.py`; UI already reads
  provider list from `/api/subtitles/setup`.
- New Cinema display/appearance control: settings field in Rust
  `AppSettings` + normalization + TS `AppSettings` + `CinemaSettingsPanel` +
  apply through `apply_cinema_display`/`apply_cinema_subtitle_style` (MPV
  properties), never modify media files.
- New settings: add to `AppSettings` (Rust default + normalize), TS type,
  `SettingsPage` section; keep camelCase field names; update tests in
  `tests/settings.rs` if clamping changes.

**Error handling:**
- Return `AppError` codes/messages from Rust; Python returns `ApiError` →
  `{detail:{code,message}}`; frontend `SubtitleServiceError` and
  `errorMessage()` normalize display. Subtitle failures are non-fatal for
  playback (use `subtitleError`). Never expose credentials or secrets in errors/
  DTOs. Validate all paths/extensions/sizes on both sides as existing code does.

**Database migrations:**
- Never edit applied migration files (`0001–0003`). Add a new
  `database/migrations/000N_name.sql`, register in `db.rs::MIGRATIONS`, test in
  `src-tauri/tests/database.rs`; Python must tolerate column absence if it runs
  against older DBs (existing `_has_column` pattern) or rely on Rust migrations
  having run first (app always opens DB via Rust before sidecar starts).

**Testing expectations:**
- Rust: integration tests in `src-tauri/tests/` use real SQLite/tempdir, real
  MPV (`common::mpv_exe`, `wait_for_event`, `wait_until`), real ffmpeg-generated
  clips (`common::generate_clip`, `require_ffmpeg`), `--test-threads=1`:
  `cargo test --manifest-path src-tauri/Cargo.toml -- --test-threads=1`.
  MPV tests should use `--vo=null --ao=null` via `SpawnOptions::extra_args`
  where headless; assert real MPV properties (`get_property`) and events rather
  than sleeps.
- Frontend: Vitest tests for pure utils/controllers; run
  `npm --prefix frontend run test` and `typecheck`; production build
  `npm --prefix frontend run build`.
- Python: `pytest backend/tests` (fixtures create temp DB with migrations; fake
  provider injected via monkeypatch; no live network). Add tests for new
  endpoints/safety rules.
- Do not weaken assertions or hide errors to pass; fix causes. Run the smallest
  check that covers the change; full suites are optional unless required by
  risk/task.

**Patterns not to change without strong reason:**
overlapped pipe transport; surface top-of-z-order and hide/show logic; MPV as
track/time source; Rust-owned schema + shared DB path; sidecar start flow;
sentence pause gate/token protocol; settings normalization; manual-only crop;
Cinema subtitle MPV property approach; single-process MPV kept idle; originals
never modified.

---

## 10. Current Development Status and Next Steps

**Today (last commit `fc80d51`, branch `main`, clean tree, not pushed):**
- Cinema display code (Milestone 5: Fit/Fill/Stretch/Zoom, manual crop,
  subtitles drawn by MPV, chrome collapse, cursor watcher, timeline, audio/
  subtitle selection) was already committed in `9e98c19`.
- `fc80d51` added real-MPV regression test
  `cinema_display_modes_keep_aspect_crop_and_subtitles_for_4_3_21_9_and_encoded_bars`
  in `src-tauri/tests/subtitles.rs` (plus helpers `cinema_test_subtitle_style`,
  `assert_cinema_subtitles_visible`, `generate_cinema_aspect_movie`) and README
  manual-verification notes; that single test was run and passed (README says
  `cargo test` total 52; full suite not re-run).
- Test artifacts and in-app test media were cleaned; app settings restored in
  `%APPDATA%\com.movieshadowing.studio\settings.json` (display fit/100/crop 0,
  custom subtitle appearance was restored to pre-test values); test MKVs and DB
  rows removed.

**Current focus:** none active; next work is new feature work from remaining
milestones.

**Immediate next tasks (from README "Next steps" and known gaps):**
1. Test live OpenSubtitles search/download with a real API key and refine
   rate-limit handling (`backend/app/providers/opensubtitles.py`,
   `search.py`, `downloads.py`).
2. Add more subtitle providers through `SubtitleProvider` registry.
3. Add sentence-level segmentation for multi-sentence cues while preserving raw
   timing metadata (`subtitle_segments` / `srt.py` / repository).
4. Python sidecar (Faster-Whisper/audio analysis) for pronunciation feedback,
   kept offline.
5. Learning Mode practice features (recording, compare with original, practice
   statistics; PracticePage/VocabularyPage currently placeholders).
6. Automatic online movie metadata lookup (optional) and non-SRT study parsing
   are explicitly not implemented; decide before adding.
7. Package Python backend into the Windows installer resources if release
   builds must include subtitle features (currently only `mpv.exe` mapped in
   `tauri.conf.json`); rebuild NSIS installer (currently old v0.1.0 per README).
8. Align version strings and update stale README known-issues section (if
   requested; do not break tests).

**Dependencies between upcoming tasks:**
- Provider expansion depends on provider registry + credential storage +
  existing search/download pipeline (no DB change needed unless provider fields
  change; `(movie_id, provider, external_id)` dedupe already supports multiple
  providers).
- Pronunciation/recording work should keep stable `SubtitleSegment` IDs
  (`movieId`, `subtitleTrackId`, `segmentId`, sequence, start/end, text) and
  will need new migrations (none exist for recordings/vocabulary) and likely new
  pages replacing placeholders.
- Sidecar packaging depends on build/bundle changes; tests for sidecar already
  exist (`src-tauri/tests/subtitle_backend.rs`).

**Open decisions:** auto black-bar detection (deliberately off), whether
embedded/ASS/VTT subtitles get sentence parsing, whether Python is bundled or
required on the user's machine, provider strategy, how window position should be
restored, single vs multi version policy.

---

## 11. Critical Files Reference

| File/Directory | Responsibility | When to Read |
| --- | --- | --- |
| `PROJECT_CONTEXT.md` | This knowledge base | First, every task |
| `README.md` | Detailed features, manual verification, known issues/limitations, setup commands | When need user-facing details or manual steps (watch for stale sections noted in §7) |
| `package.json`, `frontend/package.json` | Scripts: `dev`, `build`, `tauri`, frontend typecheck/test/build | Running/building project |
| `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `capabilities/default.json` | Rust deps, app/bundle config, CSP, resources | Build/packaging/window/permission changes |
| `src-tauri/src/lib.rs` | App setup, managed state, command registry, window minimize/exit hooks | Adding commands/startup behavior |
| `src-tauri/src/state/mod.rs` | `AppState`, `PlayerSlot`, event handling, progress/volume/surface, shutdown | Player events, persistence, surface visibility |
| `src-tauri/src/commands/player.rs` | Player commands, `player_open` orchestration, cinema style/display helpers | Any playback/cinema command change |
| `src-tauri/src/commands/cinema.rs` | Cursor watcher thread and `cinema:activity` | Cinema mouse/double-click behavior |
| `src-tauri/src/commands/movies.rs`, `services/library.rs`, `services/media.rs` | Import/remove validation, metadata, thumbnails | Library/import changes |
| `src-tauri/src/services/db.rs`, `database/migrations/*.sql` | Schema, migrations, queries, progress | DB/data model changes |
| `src-tauri/src/services/mpv.rs` | Everything MPV: IPC transport, events, snapshot, commands, display/subtitle properties, pause gate | Playback, MPV property, IPC, display changes |
| `src-tauri/src/services/embed.rs` | Win32 container window | Surface geometry/show/hide |
| `src-tauri/src/services/subtitles.rs` | Track parsing, language matching, file validation | Subtitle track/language fixes |
| `src-tauri/src/services/settings.rs` | `AppSettings`, normalization, JSON store | Settings fields/validation |
| `src-tauri/src/services/pybackend.rs` | Python sidecar lifecycle (spawn/stop/port/logs) | Sidecar startup/packaging |
| `src-tauri/src/error.rs` | Error codes/messages | Adding/returning errors |
| `backend/app/main.py` | FastAPI routes and exception handlers | Adding/changing sidecar endpoints |
| `backend/app/srt.py` | SRT decode/strict parse | Subtitle parsing/encoding fixes |
| `backend/app/repository.py` | SQLite access for subtitles/segments/preferences | Study subtitle/selection/offset changes |
| `backend/app/storage.py` | Safe managed storage, archives, validation | Download file handling/security |
| `backend/app/downloads.py` | Download/redownload pipeline | Provider download behavior |
| `backend/app/search.py`, `matching.py`, `metadata.py` | Search flow, metadata extraction, scoring/ranking | Discovery search/matching changes |
| `backend/app/providers/*.py`, `credentials.py`, `languages.py`, `models.py` | Provider abstraction/OpenSubtitles, DPAPI, languages, Pydantic models | Provider/credential/model changes |
| `frontend/src/types/index.ts` | Shared TS types (settings, entities, events, DTOs) | Any API/DTO/type change |
| `frontend/src/services/native.ts` | Tauri command/event wrappers | Adding native calls/events |
| `frontend/src/services/videoPlayerService.ts` | Typed player API, event fan-out | Player calls/subscriptions |
| `frontend/src/services/subtitleService.ts` | Sidecar HTTP client and error parsing | Sidecar endpoint calls |
| `frontend/src/services/subtitlePlaybackController.ts` | Sentence playback state machine (+ `.test.ts`) | Sentence modes/gate logic |
| `frontend/src/hooks/useSubtitleStudy.ts` | Study subtitle state orchestration | Subtitle selection/import/MPV sync changes |
| `frontend/src/stores/PlayerContext.tsx`, `SettingsContext.tsx`, `LibraryContext.tsx`, `NavigationContext.tsx` | App state/reducers | UI state/event handling changes |
| `frontend/src/pages/PlayerPage.tsx` | Player entry, mode switch, Learning layout | Player page/mode changes |
| `frontend/src/components/player/CinemaPlayer.tsx`, `CinemaControls.tsx`, `CinemaSettingsPanel.tsx`, `CinemaTimeline.tsx` | Cinema Mode UI, dock, settings tabs, timeline | Cinema feature/UI changes |
| `frontend/src/components/player/PlayerControls.tsx`, `SubtitleStudyPanel.tsx`, `FindSubtitlesDialog.tsx` | Learning controls, study panel, discovery dialog | Learning/discovery UI changes |
| `frontend/src/pages/SettingsPage.tsx` | All settings sections (appearance, playback, study, cinema, shortcuts, MPV, storage) | Settings UI changes |
| `frontend/src/utils/format.ts`, `library.ts`, `subtitles.ts` (+ tests) | Pure helpers and tests | Utility behavior |
| `src-tauri/tests/*.rs`, `tests/common/mod.rs` | Rust integration tests and helpers (`mpv_exe`, `generate_clip`, waits) | Writing/running Rust tests |
| `backend/tests/*.py` | Python API/discovery/SRT tests + fixtures/fake provider | Writing/running Python tests |
| `scripts/fetch-mpv.ps1`, `create-test-media.ps1`, `generate-icon.ps1` | MPV download, sample media, icon generation | Setup/test media/icon |
| `Project-Build-History.txt`, `Milestone-2-Subtitles-Steps.txt` | Historical narrative of Milestones 1–2 | Understanding history only (may be stale after M2) |

---

## 12. Instructions for Future AI Agents

1. **Read this document before exploring the codebase.** Use Section 11 to open
   only the files relevant to the task. Do not re-investigate documented
   architecture unless the task requires it or you have reason to think the
   implementation changed (e.g., `git log` shows newer commits than this file's
   `fc80d51` baseline).
2. **Treat the actual source code as final authority.** If this document or
   README conflicts with code, follow the code and update this document. Known
   stale README statements are listed in Section 7.
3. **Before modifying a feature**, inspect only its implementation and direct
   dependencies (service + command + TS service/context + relevant tests).
4. **Follow existing architectural patterns** in Section 3.4/8/9: typed native
   boundary, Rust-owned schema, MPV as source of truth, no modifications to
   user media, `blocking`/`on_main` threading rules, Rust settings normalization,
   sidecar for subtitle study/discovery.
5. **Do not introduce unnecessary abstractions or dependencies** (no new state
   library, HTTP client, ORM, UI kit, etc. without a clear need). Use libraries
   already used by the project.
6. **Do not rewrite working functionality without justification.** Preserve
   business rules (read-only media, safe managed subtitle storage, DPAPI
   credentials, selected file only changes after MPV load, no auto crop, manual
   crop only affects playback view, sentence controller stale-event token rules,
   overlapped pipe I/O, surface top-of-z-order).
7. **When adding code:** update all layers consistently (Rust/Python endpoint →
   native/subtitleService → types → context/hook → UI; or migration → db.rs →
   command → native → UI), keep camelCase JSON, stable error codes, and
   non-fatal subtitle error behavior. Add/adjust focused tests where the project
   already has them (Rust tests for MPV/DB, pytest for sidecar, Vitest for pure
   TS logic). Run only the smallest check that covers your change.
8. **Database changes:** new migration file + `db.rs` entry, never edit old
   migrations; Python must handle shared DB safely.
9. **Windows/GUI constraints:** Win32 window calls must use `commands::on_main`
   and never hold the player mutex while waiting for the main thread; HTML cannot
   overlay the MPV surface; do not assume mouse events reach React over video.
10. **Secrets/safety:** never log or return credentials; keep DPAPI/atomic
    writes; validate paths, extensions, archive paths, sizes on both sides; keep
    original media untouched and clean temp test files you create.
11. **Verification:** do not claim a check passed unless you ran it; report
    exactly what you ran, what passed/failed, and what remains unverified (UI
    changes not viewed by you are unverified). Do not run broad suites/audits
    unless asked or needed.
12. **Update this document whenever significant architectural decisions,
    features, workflows, schema, commands/routes, settings fields, or
    implementation status change.** Update the baseline commit line and remove
    outdated statements. Keep it concise and token-efficient — do not paste
    source code here.

---

### Document maintenance notes
- Baseline: commit `fc80d51` on `main` (2026-12-28), clean working tree.
- When changing code, update the relevant section and add a one-line note here
  if a documented decision or limitation is resolved.
- Areas with less certainty (verify in code before relying): exact test totals
  and pass state (run the relevant suite); live OpenSubtitles behavior; release
  packaging of the Python backend; manual-verification claims in README that
  date from earlier milestones.
