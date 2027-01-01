<div align="center">

<img src="assets/icon.png" alt="Mimicut logo" width="96" height="96">

# Mimicut

**Learn English by shadowing the movies you already own.**
Watch, repeat each line aloud, save the words you want, and review them before you forget.

![Windows 10/11](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4?logo=windows&logoColor=white)
![Tauri 2](https://img.shields.io/badge/Tauri-2-24C8D8?logo=tauri&logoColor=white)
![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![Rust](https://img.shields.io/badge/Rust-stable-DEA584?logo=rust&logoColor=black)

</div>

Mimicut is a Windows desktop app that plays your own movie files with [MPV](https://mpv.io) and turns
every subtitle line into a small speaking exercise. Everything runs on your PC: your movies are never
copied, uploaded or changed.

## What you can do

**Watch** in *Cinema Mode*: a clean full-screen player with styled subtitles, audio and subtitle
track choice, fit / fill / zoom modes and black-border removal.

**Practise** in *Learning Mode*: the current line sits next to the picture.
- **Shadowing:** listen to a line, the movie waits while you say it, then it repeats and moves on.
  You choose how many repeats and how long the pause is.
- **Record yourself** and play it back, or compare it with the movie. Recordings stay in memory only.
- **Hide the text** to train your ears, or replay, loop and step through lines.

**Get subtitles** from a file you import, from the tracks inside the movie, by searching OpenSubtitles,
or **generated live from the movie's audio** by an offline speech model.

**Build vocabulary:** click a word (or a first and last word for a phrase) to save it with its line,
a picture and the sound of that moment, and the same line from a second subtitle file if you have one.
The **Practice** page then quizzes you on a spaced schedule: 1, 3, 7, 14, 30, 60 and 120 days.

## Quick start

You need Windows 10/11, [Node.js](https://nodejs.org) 22+, [Rust](https://rustup.rs) with the Visual
Studio C++ build tools, and Python 3. [FFmpeg](https://ffmpeg.org) on PATH is optional but recommended.

```powershell
git clone https://github.com/Kirolls20/Movie-Shadowing-Studio.git
cd Movie-Shadowing-Studio

npm install
npm --prefix frontend install
python -m pip install -r backend/requirements.txt                              # subtitle helper
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/fetch-mpv.ps1      # video player

npm run dev
```

The first start compiles the Rust side and takes a few minutes. If something does not start, run
`scripts/check-setup.ps1`: it lists what is missing and how to fix it.

Live subtitles are optional and need a one-time download of about 710 MB:
`powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup-live-subtitles.ps1`

Then choose **Import Movie** and pick an MP4, MKV, AVI or MOV file.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `Space` | Play or pause (pause or play the line while practising) |
| `←` `→` | Previous or next line in Learning Mode; seek in Cinema Mode |
| `Enter` / `R` | Replay the line / repeat it |
| `S` | Start or stop shadowing |
| `V` | Save the whole line to your vocabulary |
| `H` | Hide or show the text |
| `P` | Compare the movie with your recording |
| `F` `M` `C` | Fullscreen, mute, subtitles on or off |
| `Esc` | Leave practice or fullscreen |

## Built with

| | |
| --- | --- |
| Interface | React 19, TypeScript, Vite, Tailwind CSS 4 |
| Desktop app | Tauri 2 and Rust |
| Video | MPV as a managed child process, embedded in the window |
| Data | SQLite (movies, progress, subtitles, vocabulary) |
| Subtitles | Python (FastAPI) helper; Faster-Whisper for live subtitles |

## Good to know

- **Windows only.** The video surface uses Win32.
- **Your data stays on each PC** in `%APPDATA%`. Moving to another PC means importing your movies again.
- **OpenSubtitles search needs your own API key.** Importing files and reading the movie's own
  subtitle tracks work without one.
- **Live subtitles make mistakes**, mostly in quiet or overlapping speech, and need a few seconds to
  appear. Picture-based subtitles (PGS, VobSub) cannot be practised; use a text version.

## Tests

```powershell
npm --prefix frontend run typecheck ; npm --prefix frontend run test
cargo test --manifest-path src-tauri/Cargo.toml -- --test-threads=1
python -m pytest backend/tests --ignore=backend/tests/test_live.py
```

The Rust tests start a real MPV and need FFmpeg on PATH.

## More

- [Technical notes and test log](docs/DEVELOPMENT.md): architecture, MPV embedding, database, settings,
  manual verification and the full list of known limitations
- [Project build history](Project-Build-History.txt)

The app was formerly called Movie Shadowing Studio. Its app ID, data folder and code names still use
that name, so existing libraries and settings keep working.
