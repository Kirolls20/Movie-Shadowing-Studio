"""SRT parsing and validation.

The parser is strict about timestamps and cue structure so a broken file is
reported with a clear message and a line number, instead of producing
subtitles that are out of sync with the movie.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

MAX_SRT_BYTES = 5 * 1024 * 1024

# HH:MM:SS,mmm --> HH:MM:SS,mmm  (hours optional, ',' or '.' for milliseconds,
# optional position information after the end time).
_TIMING = re.compile(
    r"^\s*(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})\s*-->\s*"
    r"(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})(?:\s.*)?$"
)

TIMESTAMP_EXAMPLE = "00:00:01,000 --> 00:00:02,000"


class SrtError(ValueError):
    """Raised when a subtitle file is not valid SRT."""


@dataclass(frozen=True)
class Cue:
    start_ms: int
    end_ms: int
    text: str


def decode_subtitle_bytes(data: bytes) -> str:
    """Decodes subtitle bytes from UTF-8 (with or without BOM), UTF-16, or a
    legacy single-byte encoding such as Windows-1252 or Windows-1256.

    Legacy files are detected with charset-normalizer so non-Latin subtitles
    (for example Arabic, Cyrillic or Greek) do not turn into garbled text.
    """
    if data.startswith(b"\xef\xbb\xbf"):
        return data[3:].decode("utf-8", errors="replace")
    if data.startswith(b"\xff\xfe") or data.startswith(b"\xfe\xff"):
        return data.decode("utf-16", errors="replace")
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        pass
    # Short one-line samples are too ambiguous for statistical detection
    # (cp1252 text is often reported as cp1250 and the reverse), so use the
    # detector only for files with enough text to make a reliable guess.
    if len(data) >= 1024:
        try:
            from charset_normalizer import from_bytes

            best = from_bytes(data).best()
            if best is not None and best.encoding:
                return str(best)
        except Exception:
            pass
    return data.decode("cp1252", errors="replace")


def _to_ms(hours: str | None, minutes: str, seconds: str, fraction: str) -> int:
    h = int(hours) if hours else 0
    m = int(minutes)
    s = int(seconds)
    ms = int(fraction.ljust(3, "0"))
    return ((h * 60 + m) * 60 + s) * 1000 + ms


def _parse_timing(line: str) -> tuple[int, int] | None:
    match = _TIMING.match(line)
    if not match:
        return None
    groups = match.groups()
    if (
        int(groups[1]) >= 60
        or int(groups[2]) >= 60
        or int(groups[5]) >= 60
        or int(groups[6]) >= 60
    ):
        return None
    start = _to_ms(groups[0], groups[1], groups[2], groups[3])
    end = _to_ms(groups[4], groups[5], groups[6], groups[7])
    return start, end


def parse_srt(text: str) -> list[Cue]:
    """Parses SRT text into cues ordered by start time.

    Raises SrtError when the text has no cues or a cue is malformed.
    """
    normalized = text.replace("\r\n", "\n").replace("\r", "\n")
    lines = normalized.split("\n")
    cues: list[Cue] = []
    index = 0
    while index < len(lines):
        while index < len(lines) and not lines[index].strip():
            index += 1
        if index >= len(lines):
            break
        block_start = index + 1  # 1-based line number for messages
        block: list[str] = []
        while index < len(lines) and lines[index].strip():
            block.append(lines[index])
            index += 1

        position = 0
        if block[0].strip().isdigit():
            position = 1
        if len(block) <= position:
            raise SrtError(
                f"Line {block_start}: this block has no timestamp line. "
                f"Expected something like {TIMESTAMP_EXAMPLE}."
            )
        timing = _parse_timing(block[position])
        if timing is None:
            raise SrtError(
                f"Line {block_start + position}: invalid or missing timestamp line. "
                f"Expected something like {TIMESTAMP_EXAMPLE}."
            )
        start_ms, end_ms = timing
        if end_ms <= start_ms:
            raise SrtError(
                f"Line {block_start + position}: the end time must be after the start time."
            )
        text_lines = [line.rstrip() for line in block[position + 1 :]]
        while text_lines and not text_lines[0].strip():
            text_lines.pop(0)
        while text_lines and not text_lines[-1].strip():
            text_lines.pop()
        cue_text = "\n".join(text_lines).strip()
        if not cue_text:
            raise SrtError(f"Line {block_start}: this subtitle has no text.")
        cues.append(Cue(start_ms=start_ms, end_ms=end_ms, text=cue_text))

    if not cues:
        raise SrtError("The file has no subtitles.")

    # Stable order: by start time, then by order in the file.
    return [cue for _, cue in sorted(enumerate(cues), key=lambda pair: (pair[1].start_ms, pair[0]))]


def parse_srt_bytes(data: bytes) -> list[Cue]:
    """Validates and parses raw SRT file bytes."""
    if len(data) > MAX_SRT_BYTES:
        raise SrtError("The subtitle file is too large. The limit is 5 MB.")
    return parse_srt(decode_subtitle_bytes(data))
