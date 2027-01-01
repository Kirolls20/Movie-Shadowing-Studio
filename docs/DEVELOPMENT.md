# Mimicut: technical notes and test log

The detailed notes behind the [README](../README.md): architecture, how MPV is embedded, database,
settings, manual test records and known limitations. Commands are run from the repository root.

A native Windows desktop app for improving English listening, speaking, pronunciation, accent and
fluency by shadowing dialogue from movies that are already on your computer. All media stays local:
no uploads, and original movie files are never copied, moved or deleted.

This repository contains **Milestone 5**: everything from Milestones 1–4, plus a dedicated,
immersive **Cinema Mode** for pure movie watching. Cinema Mode has no sidebar, dashboard or
sentence controls: MPV draws the movie and the styled subtitles over the picture, the slim top
bar holds only navigation and the Cinema/Learning switch, and playback controls live in a
discreet dock that fades out during playback and returns when the mouse moves. It includes
fullscreen, drag/click seeking with timestamp preview, volume and mute memory, subtitle and audio
track selection without restarting playback, persisted subtitle appearance settings, the
Find Subtitles panel, and MPV-native video display modes (**Original / Fit**, **Fill Screen**,
**Stretch**, **Zoom**, plus manual or optional automatic removal of black borders encoded in the
file). The MPV picture always uses the whole window or display; the controls float over it. **Learning Mode** (previous / current / next sentences, repetition and
shadowing) is kept separate and unchanged in purpose.

---

## Current status

| Area | Status | Notes |
| --- | --- | --- |
| Project scaffold (React + TypeScript + Vite + Tailwind v4, Tauri v2, Rust) | Implemented, tested | Builds |
| Frontend type check, production build, 30 unit tests | Tested | Passes (9 controller tests cover sentence playback, repeat modes, stale events, manual seek) |
| SQLite database, migrations, library, progress persistence | Implemented, tested | 11 tests pass |
| Local movie import (MP4, MKV, spaces + non-English paths, invalid paths) | Implemented, tested | 9 tests pass |
| Settings persistence (JSON in app config dir) | Implemented, tested | 5 tests pass |
| Win32 embedded video surface (create/move/show/destroy) | Implemented, tested | 1 test passes |
| MPV process + JSON IPC + playback controls | Implemented, tested | 6 tests pass (play, pause, seek, speed, volume, position, stop, EOF, missing file) |
| Subtitle track list, track picker, Off, hide/show | Implemented, tested | 6 tests pass (`tests/subtitles.rs`); picker and switching checked by hand |
| Default subtitle language applied when a movie opens | Implemented, tested | Test (English + Arabic MKV); checked by hand (Spanish setting → Spanish track) |
| External subtitle files (SRT, ASS, SSA, VTT, SUB) via native file dialog | Implemented, tested | SRT/ASS/VTT loaded into real MPV in tests; SRT loaded from the dialog by hand |
| Desktop UI (Home, My Library, Player, Practice, Vocabulary, Settings) | Implemented | Launched and checked by hand (see "Manual verification") |
| Embedded MPV picture inside the app window | Implemented, tested | Picture, pause, seek, subtitle toggle, fullscreen, progress persistence checked by hand |
| Windows release build (NSIS installer) | Built, tested | See "Windows build status" |
| Interactive sentence study panel, repeat modes, shortcuts, appearance settings, SRT backend | Implemented, tested | Python, Rust and frontend 30 tests; Learning Mode panel, sentence click and pause-at-end checked by hand |
| Subtitle discovery (OpenSubtitles), language picker, metadata search, transparent matching/ranking | Implemented up to the authentication boundary | Real official API client; requires an OpenSubtitles API key. Tested with a fake provider/transport; live API search not run without credentials |
| Secure subtitle download, archive safety, validation, managed storage, history, selection persistence | Implemented, tested | Python 44 tests, Rust DB migration test; live provider download not run without credentials |
| Cinema Mode and Learning Mode, clickable subtitles, new subtitle settings | Implemented, tested | Typecheck, 30 frontend tests, release build pass. Checked by hand: dialog and metadata, selected subtitle restore on reopen, Learning panel (previous/current/next), click sentence pauses at its end, Settings section |
| Milestone 5 immersive Cinema Mode (MPV-drawn styled subtitles, fullscreen, collapsing controls/header/dock, timeline, audio/subtitle selection, subtitle/display/audio/Appearance menus, Fit/Fill/Stretch/Zoom modes, manual black-border crop, window/volume memory) | Implemented, tested | Python 45 tests, Rust 51 tests, frontend 30 tests, typecheck and production build pass. Checked by hand with a real 2 h 28 min Inception MKV in Fit, Fill Screen and Zoom modes (see Milestone 5 manual verification) |
| Recording, pronunciation analysis, AI feedback, vocabulary | Not implemented | Later milestones |

### Manual verification (launched app, Windows 11, MPV v0.42)

Observed on the running debug build:

- Window opens with the dark UI; Home, My Library, Player, Practice, Vocabulary and Settings navigate.
- Import writes the movie to SQLite and it stays listed after restarting the app; removing a movie
  removes only the library record.
- Play from the library opens the Player page; MPV plays the movie **inside the app window**
  (header above, controls bar below, no separate MPV window), with hardware decoding (D3D11VA) for
  a 4K HEVC HDR file (played with its subtitles) and software decoding for the 1080p H.264 test.
  The video is letterboxed inside the video area; the picture stays visible while paused.
- Pause (button), Play, seek (seek bar), subtitle on/off, fullscreen on/off and resuming from a
  saved position were exercised on the app. Time and duration update while playing.
- Fullscreen: the window and MPV surface fill 1920×1080 with the surface above the controls bar
  (0, 0, 1920×985); the seek bar, buttons, speed and "Exit fullscreen" stay visible and clickable.
- Progress is saved to SQLite while playing, on pause, on close and on app exit; Home shows
  "Continue watching" with the saved position after a restart (e.g. 18:56 / 2:35:25, 12 %).
- Closing the app exits cleanly (exit code 0), stops `mpv.exe` and saves the position.
- The release executable (`target/release`) was launched, resumed the movie from the saved position
  and played it with the bundled `mpv.exe` from `target/release/mpv/`.

Not verified by hand: the playback-speed dropdown (MPV speed is covered by the automated playback
test); the end-of-file "Finished / Watch again" screen and the error card in the video area (the
MPV side of EOF and of a missing file is covered by automated tests); the installed app from the
NSIS installer (the installer was built but not run).

### Milestone 2 subtitles: manual verification (debug build, Dune 4K HEVC MKV)

- The controls bar shows a **Subtitle track** picker, a **Load subtitle file…** button and the
  Captions toggle. For Dune the picker lists `Off`, `English · Embedded`,
  `English · English [SDH] · Embedded`, `Spanish · Embedded`, `Spanish · Spanish [SDH] · Embedded`
  and the sibling `.srt` that MPV auto-loads next to the movie (shown by its file name).
- With the default subtitle language on English, English is selected after load and the English
  subtitles are drawn by MPV on the picture.
- Choosing another track in the picker sets MPV `sid` (verified in the MPV log, `Set property:
  sid=2`) and the picker shows the new track.
- **Load subtitle file…** opens the native dialog filtered to subtitle files, starting in the
  movie's folder. Picking `test-media/Sample Movie.en.srt` adds it as an external track
  (`sub-add … select` in the MPV log), selects it and shows `English · Sample Movie.en.srt` in the
  picker (MPV derives `en` from the `.en.srt` file name).
- Setting **Default subtitle language** to Spanish and reopening the movie selects the Spanish
  embedded track at load (`Set property: sid=3` in the MPV log; picker shows `Spanish · Embedded`).
  The setting was set back to English afterwards.
- While opening, the picker shows `Off` and is disabled together with the load and Captions
  buttons.

Not verified by hand: loading ASS/VTT files through the dialog and the "Off" picker entry (both are
covered by `tests/subtitles.rs` against real MPV); the non-fatal error line for a bad subtitle file
(the error codes are covered by tests, but no failing load was triggered in the UI).

### Milestone 4 subtitle discovery and display: manual verification

Observed by hand on the running debug build with a real Inception MKV and its imported cp1256
Arabic SRT (no OpenSubtitles credentials were configured):

- **Find Subtitles** opens over the player with the movie details loaded (clean title `Inception`,
  year 2010, 720p, duration, file hash, editable fields, language chosen before search). The MPV
  surface is hidden while the dialog is open and comes back when it closes.
- The provider panel shows **Not configured** with setup instructions; search stays real and no
  results are faked. Credential storage is shown as Windows DPAPI.
- The existing imported subtitle is listed in **Your subtitles for this movie** with source,
  format, offset and 1029 sentences; **Use** loads it into MPV, marks it selected and reloads it
  automatically after closing and reopening the movie.
- **Cinema** shows only the current subtitle in the strip below the picture, with no timestamps;
  clicking it seeks to the segment start and plays. **Learning** shows compact Previous / Current /
  Next cards; clicking the current card played the sentence from its start and paused at its end
  with **CURRENT · SELECTED** kept and **Replay / Exit practice** enabled.
- A legacy Windows-1256 Arabic SRT is decoded correctly (charset detection in the SRT parser);
  previously it appeared garbled.
- **Settings → Subtitle display & practice** is present with mode, panel, font, colours, opacity,
  position, width, auto-scroll and repetition defaults.

Not verified by hand: live OpenSubtitles search, login, download and re-download (need an API key
and account); ASS/SSA/VTT loading from a download; repeat count / continuous repetition in the
new panel (covered by controller unit tests and Rust sentence-playback tests).

### Milestone 4 subtitle discovery and display: manual verification steps

1. Open a movie in the Player and click **Find Subtitles**. In the provider setup panel, enter your
   OpenSubtitles **API key** (get one at https://www.opensubtitles.com/en/consumers) and,
   recommended for downloads, your OpenSubtitles username and password. Click **Save credentials**.
   The credentials are encrypted with Windows DPAPI and are not shown again.
2. Choose a language in the searchable dropdown (English is first; common languages are listed at
   the top with native names). The choice is remembered for the next search.
3. Check or edit the search title, year, IMDb ID, type (movie / TV episode), season, episode and
   edition. Click **Search subtitles**. If the key is missing or the network fails, the app shows a
   clear message and no fake results.
4. Review the results: language, release name, provider, format, flags (hearing impaired, machine
   translated, file hash match), download count, match label and score, reasons and warnings. Sort
   with Best match / Language / Release compatibility / Download count. Nothing is downloaded until
   you select a result and click **Download & load selected**.
5. After the download, the file is validated, saved under the app data `subtitles/movie-<id>/`
   folder, loaded into MPV and added to **Your subtitles for this movie**. The previous subtitle
   stays selected until the new file loads successfully.
6. Close and reopen the movie (or restart the app): the selected subtitle and its offset come back.
7. Switch to **Cinema** in the player header: only the current subtitle is shown in a clean strip
   beside the picture (top or bottom per Settings). Click it to seek, play the sentence and pause at
   its end; hover shows a subtle replay hint. Normal playback does not pause at every subtitle.
8. Switch to **Learning** and click **Prev / Play / Next**, the sentence cards, or use Left/Right,
   Space, Enter, R and Esc. Clicking the displayed subtitle in either mode uses the same segment ID
   and the same sentence playback controller. Collapse the panel with **Hide** in the panel or the
   header button.
9. In **Your subtitles for this movie**, switch files (**Use**), remove an entry (**Remove** removes
   the app-managed downloaded copy, never the movie; imported user files stay on disk) and
   re-download a missing downloaded file. Offset controls in the Learning Mode panel shift both the
   sentences and MPV's subtitle delay.
10. In **Settings → Subtitle display & practice**, change mode, learning panel visibility, font
    family, font size, colors, opacity, subtitle position, maximum width, auto-scroll, default
    repetition behavior and default repeat count. Restart the app to confirm they persist.

Known limitations: the cinema subtitle strip sits directly below or above the MPV picture instead
of on top of the moving picture (the native MPV surface cannot be covered by HTML). ASS/SSA/VTT
downloads load in MPV but are not parsed into study sentences; SRT is the study format. OpenSubtitles
requires your own API key; if the key or account is missing the integration stops at the
authentication boundary with a clear setup message.

### Cinema Mode rendering: how the picture reaches the screen

- The native MPV surface always covers the whole Cinema area. The top bar, control dock and settings
  panel float over the picture: they carry `data-video-cutout`, `useVideoBounds` reports their
  rectangles, and `embed.rs` cuts matching rounded holes in the surface window (`SetWindowRgn`).
  Showing controls therefore never resizes or rescales the video.
- `services/display.rs` holds the geometry rules, `mpv.rs` applies them and re-applies them when MPV
  reports a new window or video size, and `videoDisplayController.ts` holds the user's choices.
- Subtitles are drawn by MPV and move above the floating controls while these are visible.
- The display mode and the automatic border option are general settings. Zoom, position and crop are
  saved per movie (table `movie_display`), so they never carry over to another movie.
- **Detect black bars** samples ten points of the movie with FFmpeg `cropdetect` in separate
  low-priority MPV processes, then stops. It crops only when several scenes agree and the borders are
  symmetric; movies that change format or are too dark give no crop. **Remove them automatically when
  a movie opens** is off by default and never overrides a crop set by hand.

The next section is the original Milestone 5 record. Where it describes a reserved dock, collapsing
chrome or a picture that changes size with the controls, the section above replaces it.

### Milestone 5 Cinema Mode: manual verification (debug build, real Inception MKV)

Observed on the running debug build (2 h 28 min 720p MKV, embedded English track and imported
Arabic SRT):

- **Cinema Mode is pure watching**: no sidebar, no transcript panel, no previous/next sentences,
  no learning indicators. Windowed mode shows only a slim top bar (back, movie title,
  Cinema/Learning switch) and a dark reserved control dock below the picture. Fullscreen hides
  the top bar and window chrome and fills the 1920×1080 display.
- **Black bar investigation**: the test movie is 1280×536 (2.39:1) with the whole frame coded
  (ffprobe reports 1280×536, display aspect 160:67; ffmpeg cropdetect reports `crop=1280:536:0:0`,
  so there are no encoded black borders).
  The top/bottom bars came from (1) fitting a 2.39:1 picture inside a 16:9/16:10 surface and
  (2) application space: the 48 px top bar in windowed mode and the 80 px dock that stayed
  reserved even when controls were hidden (fullscreen MPV was 1920×1000, not 1920×1080).
- **Video display modes (MPV-native)**: Fit, Fill Screen, Stretch and Zoom live in the Display tab
  and apply through MPV properties (`keepaspect`, `panscan=1.0`, `video-zoom`, `video-pan-x/y`,
  `video-align-x/y`) without pausing or seeking. Fill Screen filled the full 1920×1080 picture
  area in fullscreen (MPV log `Window size: 1920x1080`) and removed the letterbox bars by
  cropping the 2.39:1 sides. Fit preserved the complete frame (pillarbox bars in a very wide
  panel-open area, letterbox bars at 16:9). Zoom 115% magnified with the original proportions;
  panning is limited to the real zoomed overflow so the picture cannot be pushed off-screen;
  Reset zoom/Reset display returned to the centered 100% frame. Stretch sets `keepaspect=false`
  and shows a visible warning that it may distort the image. Manual crop top/bottom (0–30%)
  uses MPV `video-crop` on the original source size (never modifies the file); a live crop was
  also observed in the MPV log and reset cleanly.
- **Display modes on 4:3, 21:9 and encoded-bar movies**: generated test MKVs with embedded
  subtitles (960×720 4:3, 1680×720 21:9, and 1280×720 with a 1280×576 picture plus 72 px encoded
  black bars top/bottom) were checked in the debug build. 4:3 Fit pillarboxed the complete
  frame, Fill cropped the top/bottom edges with proportions kept, and Zoom 115% magnified with
  proportions kept. 21:9 Fit letterboxed the complete frame, Fill cropped the sides, and Zoom
  115% magnified with proportions kept. Two-line subtitles stayed visible in all captured mode
  screenshots. On the encoded-bar movie, Fit showed the full frame with the encoded bars, and
  manual Crop top / Crop bottom at 15% applied `video-crop="1280x504+0+108"` (the slider commit
  changed the draft 10% to 15%); the cropped picture was shown in Fit and full-bleed in Fill
  Screen with the bars removed, with subtitles still visible, and Reset crop cleared
  `video-crop` back to the full frame. The source MKV SHA-256 hashes were identical before and
  after the checks.
- **Chrome collapses when idle**: while playing or paused, 2.6 s after the last mouse activity
  the controls fade out while the reserved dock and windowed top bar collapse (300 ms). The MPV
  surface grew from 1920×1000 to 1920×1080 in fullscreen (`Window size: 1920x1080` in the MPV
  log) and to the full client area in windowed mode. Moving the mouse over the picture restores
  the controls and chrome at the same playback position.
- **Subtitles stay correctly placed**: with MPV `sub-use-margins` and `sub-ass-force-margins`,
  two-line Arabic subtitles stayed inside the fitted picture (not in the pillarbox bars),
  remained readable at the bottom above the dock in Fill/Zoom modes, and are drawn as an OSD
  layer so zoom, pan, stretch and crop never cut them off.
- **Appearance live update and persistence**: font, color, background opacity, vertical
  position and max width changes applied to MPV immediately and were written to `settings.json`
  (`sub-font`, `sub-font-size`, `sub-color`, `sub-back-color`, `sub-pos`, `sub-margin-x` in the
  MPV log). The default style (Segoe UI 42, warm white `#f4f1ea`, 45% box, 8% from bottom, 80%
  max width) was used on first launch.
- **Controls auto-hide and return**: during playback the dock and cursor fade away after about
  2.6 s of no mouse movement (MPV cursor-autohide 1.5 s). Moving the pointer over the MPV picture
  emits a `cinema:activity` event from the Rust cursor watcher and brings the dock back. Paused
  playback auto-hides the controls too, so the picture can use the whole display while paused;
  loading, ended, error, an open menu and Find Subtitles keep them visible. A hidden dock does
  not capture clicks (`pointer-events: none`).
- **Timeline**: click-to-seek and drag-to-seek both worked while paused (drag showed a preview
  timestamp pill and committed on release; click showed a temporary “1:33:31” feedback pill).
  The timeline uses MPV's time events directly (no Python in the playback loop).
- **Keyboard**: Space play/pause, Left/Right seek by the configured interval (+5 s observed),
  Up/Down volume, M mute/unmute (slider returned to the remembered volume), F fullscreen,
  Escape closes the settings menu first and exits fullscreen second. Temporary feedback pills
  appear in the dock for seek, volume, mute and play/pause.
- **Settings menu**: Subtitles tab (Off / embedded / external tracks, saved files with Imported /
  Downloaded badge, Find subtitles…, Import subtitle file…), Audio tab (real MPV metadata only:
  AAC, DEFAULT, track title “Inception - YIFY”, 2 ch) and Appearance tab worked. Opening the menu
  expands the dock and shrinks the picture while the movie keeps playing and keeps its position.
- **Find Subtitles**: opens from the Subtitles tab, hides the native video surface behind the
  dialog, shows the real movie metadata and saved files without sentence counts, and Escape returns
  to the movie at the same position (52:17 continued to 52:29 while the dialog was open).
- **Modes stay separate**: switching to Learning Mode restored the sidebar, header, sentence study
  panel and old controls at the same position; switching back returned to the Cinema layout.
  Background was cleared when switching to an embedded track and restored when selecting the
  imported file again without adding a duplicate external MPV track.
- **Automated tests**: Rust covers audio track parsing, real MPV audio-track switching without
  pause/seek reset, cinema subtitle style properties, real MPV display properties for Fit/Fill/
  Stretch/Zoom/pan/crop/reset without interrupting playback, Fit/Fill/Zoom with manual crop and
  subtitle visibility on 4:3, 21:9 and encoded-bar clips, deduplication of auto-loaded and
  app-added external subtitles, and settings clamping/persistence. Python covers the new
  clear-selection endpoint. `cargo test` reports 52 passing tests, `pytest backend/tests` 45,
  frontend 30, and `tsc --noEmit` + `vite build` pass.

Not verified by hand: live OpenSubtitles search/download (still needs credentials); a movie with
multiple embedded audio tracks in the running app (real MPV two-audio-track remux switching is
covered by the Rust test `lists_and_switches_audio_tracks_without_restarting_playback`; the Audio
menu was checked with Inception's single real AAC track); 4K HDR playback in Cinema Mode; a full
2.5-hour viewing session for memory/CPU measurements; pause-on-minimize in the UI (wired in
`lib.rs` and configurable in Settings); the error/ended cards in Cinema Mode (covered by existing
player event tests and shared logic); restore of a moved/multi-monitor window position (size and
maximized state are restored; position is left to Windows); the visual output of Stretch in the
app and monitor aspect ratios other than 16:9 (Stretch property changes are covered by the
real-MPV Rust test; Fit, Fill Screen, Zoom, pan, crop reset and fullscreen sizing were checked on
the 2.39:1 Inception file, and generated 4:3, 21:9 and encoded-bar test movies covered Fit/Fill/
Zoom, manual crop and subtitle visibility; Fill and Zoom on the encoded-bar movie and the final
4:3 Zoom frame are covered by the real-MPV test and MPV property logs rather than a screenshot).

Known Cinema Mode design limitations:
- MPV renders into a native child window above the WebView. Controls are visible only through holes
  in that window, so they are opaque and cannot be translucent over the moving picture.
- A double-click on the video is detected by the Rust cursor watcher (Windows pointer polling),
  because clicks on the MPV window never reach React. The watcher runs only while Cinema Mode is
  open and polls every 70 ms.
- If a real-time subtitle search takes long, it depends on the provider/network; the dialog shows
  a spinner and never blocks playback.
- Window position is not stored; size and maximized flag are restored on startup.
- Border detection can miss bars in very dark movies or bars that contain subtitles or logos. Use the
  four crop sliders in that case.
- Zoom pan sliders are limited to the actual overflow of the zoomed picture over the current MPV
  area; if the picture does not overflow on an axis, that pan slider has no visible effect until
  the zoom level is increased. This prevents pushing the picture off-screen. The limit is
  recalculated when the window size changes.

### Milestone 5 Cinema Mode: manual testing steps

1. Open a movie in the library and stay in **Cinema Mode**. Confirm there is no sidebar, no
   learning panel and no previous/next sentence UI. Resize the window; the picture keeps its
   aspect ratio and fills the available area.
2. Press Play. Wait ~3 seconds without moving the mouse: the controls and cursor fade out.
   Move the mouse over the video: controls return. Move the mouse away again while playing: they
   hide again.
3. Press Space, Left/Right, Up/Down, M, C, F and Escape; check the feedback pill and the changed
   state. Open the settings menu (sliders/audio icon) and press Escape: the menu closes first,
   then a second Escape exits fullscreen.
4. In fullscreen, confirm the top bar and window chrome disappear and the picture fills the
   display. Double-click the picture: fullscreen toggles. Exit with Escape and confirm the window
   returns to its previous size.
5. Click and drag on the timeline; hover for the timestamp preview; release to seek. Pause first
   and drag: the position changes while paused. Check that the preview and feedback timestamps
   match the movie duration for a long movie.
6. Open **Display** (or the monitor button in the dock): try **Original / Fit**, **Fill Screen**,
   **Stretch** and **Zoom**. In Zoom set 150% and move the horizontal/vertical sliders; use Reset
   zoom. For a movie with black bars inside the video file, raise **Crop top** / **Crop bottom**
   and use Reset crop. Confirm playback keeps running at the same position and the choice is
   still selected after reopening the movie or restarting the app. Use **Reset display** to return
   to Original / Fit at 100%.
7. Open the settings menu → **Subtitles**: switch Off, choose an embedded track, choose a saved
   imported/downloaded file, then **Find subtitles…**. Close the dialog and confirm the movie is
   still at the same position (playing or paused as before).
8. Open **Audio**: confirm each track shows only real MPV data (language if reported, title,
   format/channels, Default badge). Click another track: playback continues without seeking.
9. Open **Appearance**: change font size, family, color, background opacity, distance from bottom
   and max width. Subtitles update while the movie is open; close and reopen the movie or restart
   the app and confirm the values persist. Click **Reset to defaults**.
10. In **Settings → Cinema Mode / Cinema playback & window**, change seek interval and
    pause-on-minimize; minimize the window and check the chosen behavior. Resize the window, close
    the app from the window close button, reopen it and confirm the last size/maximized state and
    the last audible volume are restored.
11. In **Settings → Study subtitles** and the Cinema settings → Audio tab, confirm Learning Mode
    still shows the previous/current/next panel and study shortcuts, and that switching modes
    keeps the movie position and playing state.

### Milestone 3 sentence study: manual verification steps

1. Open a movie in the player and click **Import** in the Study subtitles panel (or select an
external SRT subtitle track; it is parsed automatically). The sentences appear in the panel.
2. Click a sentence: the video seeks to its start, plays it, and pauses at its end. The selected
sentence stays highlighted.
3. Press **Enter** or **Replay** to hear it again. Try **Repeat** (R), **Repeat N** (3x) and
**Continuous** modes.
4. Use **Left/Right** or the Prev/Next buttons to move between sentences. Use **Space** to pause or
resume a sentence halfway. Use **Esc** to exit sentence repetition.
5. Change speed or drag the seek bar during a sentence; the session cancels cleanly and the
highlight follows the new position.
6. In **Settings → Study subtitles**, change font size, colors, panel opacity, panel height,
position (bottom/right) and auto-scroll. Reopen Settings after a restart to confirm they persist.
7. Use the offset buttons (-0.25 s / +0.25 s / Reset) and confirm the sentence timing moves with
the video.
8. The selected sentence exposes stable IDs (`movieId`, `subtitleTrackId`, `segmentId`, sequence,
start/end, text) in the `SubtitleSegment` model for future recording work.

Known limitation: embedded subtitle tracks have no file path, so the panel shows an empty state
asking for an external SRT file. Bitmap subtitle tracks cannot be parsed into text.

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
  subtitles.rs track parsing, language matching, file validation
  settings.rs  JSON settings store
```

### State flow

- **Commands flow down:** page → typed service → Tauri command → Rust service → MPV / SQLite.
- **Events flow up:** MPV property changes → Rust reader thread → `AppState` (updates progress in
  SQLite, throttled to one write every 2 s and on pause/stop/end; shows/hides the native video
  surface) → `player:event` Tauri event → `PlayerContext` reducer → UI.
- Blocking work (SQLite, FFmpeg, MPV IPC) runs on worker threads (`spawn_blocking`) so the UI stays
  responsive. All Win32 window calls for the video surface run on the Tauri main (GUI) thread
  through `commands::on_main`.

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
utils/               formatting, library rules, subtitle labels (with Vitest tests), errors
```

---

## MPV integration

### Chosen approach: managed MPV child process + JSON IPC + `--wid` embedded child window

1. **Process:** The app starts `mpv.exe` once, lazily on the first movie, with:
   `--idle=yes --no-config --input-ipc-server=\\.\pipe\<unique name> --input-default-bindings=no
   --input-builtin-bindings=no --osc=no --osd-level=0 --keep-open=yes --keep-open-pause=yes
   --force-window=no --resume-playback=no --hwdec=auto-safe --wid=<container HWND>`.
2. **Control:** JSON IPC over a Windows named pipe. Every request carries a unique `request_id` and
   waits on an `mpsc` channel for the matching response (no sleep-based synchronization). The pipe
   is opened with a bounded retry until MPV creates it, then a `get_property mpv-version` handshake
   proves the link is live.
   **The pipe client uses overlapped I/O** (`CreateFileW` with `FILE_FLAG_OVERLAPPED` plus overlapped
   `ReadFile`/`WriteFile` and an event). A synchronous handle deadlocked MPV: a blocking read and a
   write on the same handle cannot be pending at once, which closed the pipe after the first
   request. One dedicated reader thread frames the line-delimited JSON and routes responses and
   events.
3. **Events:** The reader thread turns MPV events and observed properties (`pause`, `time-pos`,
   `duration`, `volume`, `speed`, `sub-visibility`, `track-list`, `sid`, `vo-configured`,
   `eof-reached`, `path`, `start-file`, `file-loaded`, `end-file`) into typed `PlayerEvent`s. Time
   events are throttled to 100 ms while playing; seeks/pauses emit immediately. `track-list` is
   parsed into subtitle tracks (`id`, `title`, `lang`, `external`, `forced`, `default`, `selected`,
   `fileName`, `codec`; `selected` is derived from `main-selection == 0`, i.e. the `sid` track).
   **End of file:** with `--keep-open=yes --keep-open-pause=yes`, MPV v0.42 does not emit `end-file`
   at EOF; it sets `eof-reached` to true and pauses. The player therefore observes `eof-reached` and
   emits `EndFile { reason: "eof" }` from that.
4. **Embedding:** Rust creates a Win32 child window (the *container*) inside the Tauri main window
   and passes its handle to MPV as `--wid`; MPV creates its own rendering window inside it.
   **The container is kept at the top of the z-order, above WebView2.** WebView2 in windowed mode
   composites through DWM against the top-level window, so a transparent WebView area shows the
   desktop behind the window, not a sibling child window placed below it — a surface below WebView2
   is invisible (this was observed on this machine and matches reports from other Tauri players).
   The container is therefore sized to exactly the video rectangle reported by the player page
   (`useVideoBounds`: `ResizeObserver` + `requestAnimationFrame`, physical pixels →
   `player_set_bounds`), so the picture appears inside the layout while every HTML control (header,
   seek bar, buttons) stays outside that rectangle and remains visible and clickable.
   Because the native surface covers the WebView inside the video rectangle, HTML overlays in that
   area are shown by hiding the surface: `state::handle_mpv_event` shows the container when MPV
   reports `vo-configured = true` and hides it on end of file, errors, a stopped MPV process and
   `player_close`; on resume/“Watch again” the surface is shown again. So the "Opening…" backdrop,
   the error card and the "Finished / Watch again" card are HTML while the surface is hidden.
5. **Lifecycle:** `--keep-open=yes` keeps the last frame at end of file; "Watch again" seeks to 0.
   `player_close` stops playback, hides the surface and keeps MPV idle for fast reopening. On app
   exit, progress is saved, MPV receives `quit`, the process is waited for and killed if needed, and
   the surface window is destroyed. `Drop` on the player kills the child as a safety net.
6. **Executable resolution order:** explicit path in Settings → bundled `resources/mpv/mpv.exe`
   (release) → `src-tauri/resources/mpv/mpv.exe` (debug) → `mpv.exe` on `PATH`.

### Subtitles

- **Track list:** MPV's `track-list` property is the single source of truth. Embedded tracks come
  from the container; external tracks include files loaded with `sub-add` and files MPV auto-loads
  from the movie's folder. `sid` changes are re-read from MPV, so the picker always shows MPV's
  real selection.
- **Selecting a track:** the picker calls `player_select_subtitle(track_id)` → `set_property sid
  <id>` and `sub-visibility true`; `Off` sends `sid=no`. Invalid ids are rejected before reaching
  MPV.
- **External files:** the **Load subtitle file…** button opens the Tauri file dialog (filter `srt`,
  `ass`, `ssa`, `vtt`, `sub`, start folder = the open movie's folder, when it exists). The chosen
  path is validated in Rust (`INVALID_PATH`, `FILE_NOT_FOUND`, `NOT_A_FILE`, `UNSUPPORTED_FORMAT`)
  and sent as `sub-add <path> select` plus `sub-visibility true`. The original files are never
  changed. Subtitle failures are shown as a short line in the controls bar; playback continues.
- **Default subtitle language:** before a file is opened, `player_open` passes the
  `subtitleLanguage` setting to the player. When MPV reports `file-loaded`, the player reads the
  track list and selects the best matching subtitle track (see below) before it emits `Loaded`, so
  the UI never shows the wrong track as selected. The choice is not stored per movie: each open
  applies the setting again, and the user can pick another track in the player.
- **Language matching:** ISO 639-1 codes are matched against ISO 639-2/T, 639-2/B and region/script
  tags (`en` matches `eng`, `en-US`, `en_GB`; `zh` matches `zho`/`chi`; `ar` matches `ara`;
  `he`/`iw`, `fr`/`fre`, `de`/`ger`, …). Among matching tracks a non-forced track wins, then a
  track with the `default` flag, then file order. Tracks without a language (`und`) never match,
  and when nothing matches MPV's own selection is kept.
- **Picker labels:** `English · Embedded`, `English · English [SDH] · Embedded`,
  `Arabic (forced) · Embedded`; external tracks show the language and file name
  (`English · Sample Movie.en.srt`), or just the file name when MPV reports no language.

### Live subtitles (AI)

Text made from the movie's own sound while it plays, for movies without a subtitle file. Choose
**Live (AI)** in Cinema settings → Subtitles, or **Live subtitles (AI)** in the subtitle list of
Learning Mode. Everything runs on this PC; no audio leaves it.

- **Ahead of playback, not behind it.** The app does not record the speakers. It reads the audio
  track of the file from the playback position and works up to about 40 seconds ahead, so a line is
  ready before it is spoken. Times come from the file, so pause, seek and speed cannot shift them.
- **Parts:** `backend/app/live/` has `audio.py` (decoding), `segmenter.py` (speech, cuts in pauses),
  `transcriber.py` (Faster-Whisper), `cues.py` (one or two balanced lines), `timeline.py` and
  `engine.py` (what to do next), `worker.py` (own low-priority process, JSON lines on stdin/stdout).
  `src-tauri/src/services/live_subtitles.rs` runs the process and gives finished lines to MPV as a
  normal subtitle track. They therefore use the Cinema appearance settings in both modes.
- **Only finished text is shown.** Unfinished sentences wait for the next piece, so shown text never
  changes afterwards.
- **After a seek** old work is dropped and work starts at the new position; finished parts are kept.
  When the PC is too slow, it skips ahead instead of falling behind, and the player says so.
- **Language** is detected, or can be chosen. It is the language *spoken* in the movie; live
  subtitles do not translate.
- **Quality:** *Accurate* (Whisper Small) or *Fast* (Whisper Base). Only one model is loaded; Fast is
  used automatically when memory is low. The model is unloaded a minute after switching off.
- **Switching** between Off, a track or file, and Live does not interrupt playback. The selected
  file, its offset and its study sentences are kept while live subtitles are on.
- An NVIDIA card is used when present; other cards are not supported by the speech library.

### Shadowing practice (Learning Mode)

**Start shadowing** (S) plays a sentence, pauses for the learner's turn, repeats this for the chosen
number of times and goes to the next sentence. The turn is 100-300 % of the sentence length and at
least 1.8 s. The rules live in `subtitlePlaybackController.ts`.

- **Record me** records each turn. **Hear yourself** and **Compare** (P: the movie, then you) play it
  back. Recordings stay in memory (the last 30) and are lost when the player closes.
- **Hide text** (H) blurs the sentences and hides the subtitle in the picture.
- **Practise with these subtitles** copies a text track out of the movie with FFmpeg into
  `subtitles/movie-<id>/` in the app data folder. The movie is only read. Picture subtitles
  (PGS, VobSub) have no text and cannot be used.
- Sentences play 150 ms earlier and 250 ms longer than their subtitle, but never into a neighbour.
- Sound descriptions such as `[DOOR CREAKS]` are not practice sentences.

### Vocabulary and review

- **Save:** in Learning Mode, click a word in the current sentence, or the first and last word of a
  phrase; **V** takes the whole line. The movie pauses. A meaning is optional; Enter saves. Saved words
  are underlined in later sentences.
- **Kept with each word** (`vocabulary` table, migration 0005): the line, its movie and time, the same
  moment from a subtitle file in another language when the movie has one, and a small picture and sound
  clip in `vocabulary/` in the app data folder (needs FFmpeg). Reviews therefore work without the movie,
  and words stay when a movie is removed from the library.
- **Review** (Practice page): type the missing words, hear the line, say it, then choose Again, Good or
  Easy. Good moves through 1, 3, 7, 14, 30, 60 and 120 days; Easy skips a step; Again starts over. The
  rules are in `services/vocabulary.rs`.
- The app has no dictionary: meanings are written by the learner or come from the second subtitle.

`MSS_DATA_DIR` moves all app data to another folder, which keeps tests away from real data.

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

`mpv.exe` and `d3dcompiler_43.dll` are placed in `src-tauri/resources/mpv/`. `tauri.conf.json` maps
`resources/mpv/mpv.exe` to `mpv/mpv.exe` in the installed resources directory (the bundled exe is
resolved from Tauri's resource directory at runtime). Because `mpv.exe` is about 123 MB (above
GitHub's 100 MB file limit), it is **not committed**. Download it with:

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
- `0002_subtitles.sql` creates `subtitle_files` (imported/downloaded SRT metadata, offset) and
  `subtitle_segments` (stable sentence rows per file).
- `0003_subtitle_discovery.sql` extends `subtitle_files` with `provider`, `external_id`,
  `release_name`, `source` (`imported` / `downloaded`), `selected`, `downloaded_at`, `metadata_json`
  and `file_size`, adds a unique index on `(movie_id, provider, external_id)` to avoid duplicate
  downloads, and creates `subtitle_downloads` (download history, success/failure) and
  `subtitle_preferences` (remembered search language and hearing-impaired preference).
- `0004_movie_display.sql` creates `movie_display` (zoom, position and crop per movie).
- Video files and large subtitle contents are never stored in SQLite. Subtitle files stay on disk:
  app-managed downloads in `<app data>/subtitles/movie-<id>/`, imported user files in place.
  Removing a movie deletes only its records, progress, history and the app-generated thumbnail;
  the original movie file stays on disk.
- App data layout: `thumbnails/`, `subtitles/`, `logs/mpv.log`, `logs/subtitle-backend.log`,
  `credentials.bin` (DPAPI-encrypted provider credentials) and the SQLite database.

---

## Settings

Stored in `settings.json` in the app config directory: `theme` (dark/light), `defaultPlaybackSpeed`
(applied on open, clamped 0.25–4.0), `lastOpenedMovieId`, `mpvPath` (optional explicit `mpv.exe`),
`subtitleLanguage` (default `en`), and the subtitle display fields: `subtitleMode` (`cinema` /
`learning`), `subtitlePanelVisible`, `subtitleFontFamily`, `subtitleFontSize`,
`subtitleTextColor`, `subtitleHighlightColor`, `subtitleBackgroundOpacity`, `subtitlePosition`
(`bottom` / `top`), `subtitleMaxWidth` (40–100 %), `subtitlePanelHeight`, `subtitlePanelPosition`
(`bottom` / `right`), `subtitleAutoScroll`, `defaultSubtitlePlaybackMode` (`single` / `repeat` /
`repeatCount` / `continuous` / `shadow`), `defaultRepeatCount` (2–10), `shadowPausePercent`,
`shadowAutoNext` and `shadowRecord`. Values are normalized in Rust before
saving; older settings files load with sensible defaults. The discovery search language and
hearing-impaired preference are stored in SQLite (`subtitle_preferences`).

---

## Requirements

- Windows 10/11 x64 with WebView2 Runtime
- Node.js 22+ and npm 10+
- Rust stable (1.94+; MSRV raised by `tauri-plugin-dialog` 2.9) and Visual Studio C++ build tools
  with the Windows SDK (tested with Rust 1.101.0 and VS 2019 Build Tools / MSVC 14.29)
- FFmpeg on PATH (optional: thumbnails and early duration detection)
- MPV portable (run `scripts/fetch-mpv.ps1`)
- Python 3 on PATH with `backend/requirements.txt` installed (the subtitle helper)

The database, settings, saved words and your movie library live in `%APPDATA%` on each PC. Git carries
only the code, so movies are imported again on a new PC.

## Installation and commands

```bash
# 0. Check what this PC is missing (Node, Rust, MPV, Python...) and how to fix it
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/check-setup.ps1

# 1. MPV (once)
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/fetch-mpv.ps1

# Subtitle helper (once): the app starts it with Python. Without this, subtitles do not load.
python -m pip install -r backend/requirements.txt

# Optional: live subtitles (once; needs Python 3, downloads about 710 MB)
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup-live-subtitles.ps1

# 2. JavaScript dependencies
npm install
npm --prefix frontend install

# 3. Run the app in development (starts Vite on 127.0.0.1:1420 + Tauri)
npm run dev

# Frontend checks
npm --prefix frontend run typecheck
npm --prefix frontend run test
npm --prefix frontend run build

# Rust tests (need ffmpeg on PATH and MPV in src-tauri/resources/mpv)
cargo test --manifest-path src-tauri/Cargo.toml -- --test-threads=1

# Windows release installer (NSIS, bundles mpv.exe and the built frontend)
npm run build
```

Sample videos plus an SRT and a WebVTT subtitle sample for manual testing (written to
`test-media/`, git-ignored):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/create-test-media.ps1
```

### Low-memory machines

On a machine with little free commit memory (no page file), a plain `cargo build` of the `windows`
crate can fail with `memory allocation of N bytes failed`. Building one job at a time with a single
codegen unit without debug info kept the peak under about 2.1 GB and worked here:

```bash
export PATH="$HOME/.cargo/bin:$PATH" CARGO_BUILD_JOBS=1 CARGO_INCREMENTAL=0 \
  CARGO_PROFILE_DEV_DEBUG=0 RUSTFLAGS="-C codegen-units=1"   # Git Bash (Windows)
```

In PowerShell, set the same values with `$env:CARGO_BUILD_JOBS = "1"` and so on before
`cargo build`. The release profile uses `lto = true`, `codegen-units = 1`; it needs more free
memory than the debug profile.

---

## Windows build status

The release installer below was built for **Milestone 1 (v0.1.0)** and has not been rebuilt for
Milestone 2 yet; run `npm run build` to produce the v0.2.0 installer (the debug build and all tests
were run for Milestone 2).

`npm run build` (Tauri CLI → Vite production build → `cargo build --release` with LTO → NSIS)
succeeded on 2026-12-25 in 6m 08s on this machine (Windows 11 Pro, Rust 1.101.0, VS 2019 build
tools), with `CARGO_BUILD_JOBS=1 CARGO_INCREMENTAL=0` to keep memory in check:

- Executable: `src-tauri/target/release/movie-shadowing-studio.exe` (4.8 MB), frontend embedded.
- Installer: `src-tauri/target/release/bundle/nsis/Movie Shadowing Studio_0.1.0_x64-setup.exe`
  (35.41 MiB, per-user NSIS setup, downloads the WebView2 bootstrapper if needed).
- MPV: copied to `src-tauri/target/release/mpv/mpv.exe` and bundled inside the installer through
  `bundle.resources`.
- No compiler warnings. NSIS and `nsis_tauri_utils` were downloaded by the Tauri CLI during the build.
- The release executable was launched from `target/release` and played a movie with the bundled
  MPV (see "Manual verification"). The installer itself was **not** executed, so the installed
  layout (`mpv/mpv.exe` in the install directory) is untested by hand.

---

## Known issues and limitations

- **Live subtitles:** mistakes are normal, mostly in quiet, overlapping or shouted lines. Text needs
  a few seconds to appear after switching on or jumping to a new place. Speakers are not named, and
  live lines are not added to the sentence list. The installer does not include the Python parts.
- **No click-on-video playback toggle:** the MPV surface is a native window placed over the video
  rectangle, so clicks there go to MPV, not to the WebView. Play/Pause is available from the button,
  the Space key and `←`/`→` seek. Double-click-to-fullscreen is not available; use the fullscreen
  button or `F`.
- **HTML overlays inside the video rectangle are only visible while the surface is hidden.** The
  loading backdrop, error card and finished card are shown by hiding the MPV surface; nothing HTML
  can be drawn on top of the moving picture in this milestone.
- Fullscreen mode and end-of-file flow were checked on a 1920×1080 100 % DPI display only; HiDPI
  scaling and multi-monitor moves are untested. The end-of-file "Finished / Watch again" screen has
  not been seen by hand yet.
- A 4K HEVC HDR file raised the MPV process to about 1 GB of RAM while playing (hardware decoding
  active). This is MPV's own buffering; nothing is cached by the app.
- The file picker opens the native dialog; after selecting a file the import runs on a worker
  thread. There is no drag-and-drop import.
- **Subtitle discovery needs an OpenSubtitles API key** and, for downloads on free plans, an
  OpenSubtitles account. Without credentials the search button shows a setup message and no request
  is sent. Live OpenSubtitles search/download was not run in this environment because no real key
  was available; the API client, matching, safe storage, validation and failure paths are covered by
  tests with a fake provider/transport.
- Selected downloaded/imported subtitles persist per movie and are restored on open. Embedded
  subtitle tracks are still selected by language in the player; text tracks become study sentences
  after **Practise with these subtitles**, which needs FFmpeg.
- Cinema Mode subtitles are drawn in an HTML strip beside the MPV picture (below or above it), not
  on top of the video, because the MPV surface is a native child window that HTML cannot cover.
  Learning Mode keeps MPV's own subtitle drawing (C toggles it).
- The `.sub` extension is accepted by the file filter and validation, but only SRT, ASS, SSA and
  VTT were loaded into MPV in tests. Only SRT is parsed into study sentences; downloaded ASS/VTT
  files load in MPV but show no study sentences.
- OpenSubtitles RAR/7z archives are not extracted (clear error); ZIP and GZIP are extracted safely
  with path-traversal and size checks. Subtitle timing for non-SRT formats and automatic movie
  metadata lookup from an online database are not implemented; metadata is extracted from the
  library record and file name and can be edited in the search dialog.
- Thumbnails/durations need FFmpeg/FFprobe; without them duration appears after MPV loads the movie.
- Practice statistics are empty placeholders; no fake data is generated.
- MPV is bundled as a portable binary (no installer for MPV, no system PATH changes).
- The window is created with `transparent: true` because the player needs a see-through window
  underneath MPV. Every page paints an opaque background except the player's video area while the
  surface is hidden.

## Next steps (Milestone 5 candidates)

1. Test live OpenSubtitles search/download with a real API key and refine provider rate-limit handling.
2. Add more subtitle providers through the existing provider abstraction.
3. Add sentence-level segmentation for multi-sentence cues while preserving original timing metadata.
4. Python sidecar (Faster-Whisper / audio analysis) for pronunciation feedback, kept offline.
