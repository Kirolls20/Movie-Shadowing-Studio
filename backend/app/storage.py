"""Safe local storage for application-managed subtitle files.

Downloaded files are saved under `<app data>/subtitles/movie-<id>/`. Extracted
archives are checked for path traversal and size limits. User-owned subtitle
files (imported from anywhere on disk) are never moved, changed or deleted.
"""

from __future__ import annotations

import gzip
import io
import os
import re
import tempfile
import zipfile
from pathlib import Path

from .errors import ApiError
from .srt import Cue, SrtError, decode_subtitle_bytes, parse_srt

MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024
MAX_EXTRACTED_BYTES = 20 * 1024 * 1024
MAX_ARCHIVE_MEMBERS = 200
SUPPORTED_FORMATS = {"srt", "ass", "ssa", "vtt"}

_WINDOWS_RESERVED = {
    "CON",
    "PRN",
    "AUX",
    "NUL",
    *(f"COM{i}" for i in range(1, 10)),
    *(f"LPT{i}" for i in range(1, 10)),
}


def data_dir() -> Path:
    override = os.environ.get("MSS_DATA_DIR", "").strip()
    if override:
        return Path(override)
    db_path = os.environ.get("MSS_DB_PATH", "").strip()
    if db_path:
        return Path(db_path).parent
    return Path.home() / ".movie-shadowing-studio"


def managed_root() -> Path:
    root = (data_dir() / "subtitles").resolve()
    root.mkdir(parents=True, exist_ok=True)
    return root


def sanitize_filename(name: str, fallback_stem: str = "subtitle", default_ext: str = "srt") -> str:
    base = (name or "").replace("\\", "/").rsplit("/", 1)[-1].strip().strip('"')
    base = re.sub(r"[\x00-\x1f<>:\"/\\|?*]", "_", base)
    base = base.strip(" .")
    if not base:
        base = f"{fallback_stem}.{default_ext}"
    stem, dot, ext = base.rpartition(".")
    if not dot:
        stem, ext = base, default_ext
    ext = ext.lower()
    if ext not in {"srt", "ass", "ssa", "vtt", "zip", "gz", "rar", "7z", "txt"}:
        ext = default_ext
    stem = re.sub(r"\s+", " ", stem).strip(" .") or fallback_stem
    if stem.upper() in _WINDOWS_RESERVED:
        stem = f"_{stem}"
    stem = stem[:110].strip(" .") or fallback_stem
    return f"{stem}.{ext}"


def _safe_member_name(name: str) -> str:
    normalized = name.replace("\\", "/")
    if normalized.startswith("/") or re.match(r"^[A-Za-z]:", normalized):
        raise ApiError(422, "UNSAFE_ARCHIVE", "The downloaded archive contains an unsafe file path.")
    parts = [part for part in normalized.split("/") if part not in ("", ".")]
    if any(part == ".." for part in parts):
        raise ApiError(422, "UNSAFE_ARCHIVE", "The downloaded archive contains a path traversal entry.")
    if not parts:
        raise ApiError(422, "UNSAFE_ARCHIVE", "The downloaded archive contains an empty file path.")
    return "/".join(parts)


def _format_of(name: str) -> str | None:
    base = name.replace("\\", "/").rsplit("/", 1)[-1]
    if "." not in base:
        return None
    ext = base.rsplit(".", 1)[-1].lower()
    return ext if ext in SUPPORTED_FORMATS else None


def _looks_like_srt(text: str) -> bool:
    return bool(re.search(r"\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}", text))


def validate_and_normalize_text(text: str, fmt: str) -> list[Cue] | None:
    """Validates subtitle text. Returns parsed cues for SRT, None for other formats."""
    if fmt == "srt":
        try:
            return parse_srt(text)
        except SrtError as error:
            raise ApiError(422, "INVALID_SUBTITLE", f"The downloaded subtitle is not valid SRT: {error}") from error
    stripped = text.strip()
    if len(stripped) < 10:
        raise ApiError(422, "INVALID_SUBTITLE", "The downloaded subtitle file is empty.")
    if fmt == "vtt":
        if not stripped.upper().startswith("WEBVTT") and not _looks_like_srt(stripped):
            raise ApiError(422, "INVALID_SUBTITLE", "The downloaded file is not a valid VTT subtitle.")
        return None
    # ASS / SSA
    if "[events]" not in stripped.lower() and "dialogue:" not in stripped.lower():
        raise ApiError(422, "INVALID_SUBTITLE", "The downloaded file is not a valid ASS/SSA subtitle.")
    return None


class PreparedSubtitle:
    def __init__(self, data: bytes, filename: str, format: str, cues: list[Cue] | None) -> None:
        self.data = data
        self.filename = filename
        self.format = format
        self.cues = cues


def prepare_downloaded_bytes(raw: bytes, original_name: str, language: str | None) -> PreparedSubtitle:
    """Unpacks archives safely, checks encoding and validates subtitle content.

    The returned bytes are UTF-8 so MPV and the study parser both read the file
    the same way. The original movie file is never involved.
    """
    if not raw:
        raise ApiError(422, "INVALID_SUBTITLE", "The provider returned an empty file.")
    if len(raw) > MAX_DOWNLOAD_BYTES:
        raise ApiError(413, "SUBTITLE_TOO_LARGE", "The downloaded subtitle is larger than the 20 MB limit.")

    safe_name = sanitize_filename(original_name, "subtitle")
    ext = _format_of(safe_name)
    member_name = safe_name
    content = raw

    if zipfile.is_zipfile(io.BytesIO(raw)):
        try:
            with zipfile.ZipFile(io.BytesIO(raw)) as archive:
                infos = archive.infolist()
                if len(infos) > MAX_ARCHIVE_MEMBERS:
                    raise ApiError(422, "UNSAFE_ARCHIVE", "The downloaded archive has too many files.")
                total_size = 0
                candidates: list[tuple[int, zipfile.ZipInfo, str]] = []
                for info in infos:
                    member = _safe_member_name(info.filename)
                    if info.is_dir():
                        continue
                    total_size += max(0, info.file_size)
                    if total_size > MAX_EXTRACTED_BYTES or info.file_size > MAX_EXTRACTED_BYTES:
                        raise ApiError(413, "SUBTITLE_TOO_LARGE", "The downloaded archive is too large after extraction.")
                    if member.lower().startswith("__macosx/") or "/._" in member or member.startswith("._"):
                        continue
                    fmt = _format_of(member)
                    if fmt is None:
                        continue
                    score = 0
                    if fmt == "srt":
                        score += 5
                    if language and language.split("-")[0].lower() in member.lower():
                        score += 2
                    candidates.append((-score, info, member))
                if not candidates:
                    raise ApiError(422, "UNSUPPORTED_SUBTITLE_FORMAT", "The archive does not contain an SRT, ASS, SSA or VTT subtitle.")
                candidates.sort(key=lambda entry: entry[0])
                _, chosen, member = candidates[0]
                if chosen.file_size > MAX_EXTRACTED_BYTES:
                    raise ApiError(413, "SUBTITLE_TOO_LARGE", "The subtitle inside the archive is too large.")
                content = archive.read(chosen)
                member_name = sanitize_filename(member, "subtitle")
                ext = _format_of(member_name)
            if len(content) > MAX_EXTRACTED_BYTES:
                raise ApiError(413, "SUBTITLE_TOO_LARGE", "The subtitle inside the archive is too large.")
        except zipfile.BadZipFile as error:
            raise ApiError(422, "INVALID_ARCHIVE", "The downloaded archive is damaged.") from error
    elif safe_name.lower().endswith(".gz") or raw[:2] == b"\x1f\x8b":
        try:
            with gzip.GzipFile(fileobj=io.BytesIO(raw)) as handle:
                content = handle.read(MAX_EXTRACTED_BYTES + 1)
        except (OSError, EOFError) as error:
            raise ApiError(422, "INVALID_ARCHIVE", "The compressed subtitle is damaged.") from error
        if len(content) > MAX_EXTRACTED_BYTES:
            raise ApiError(413, "SUBTITLE_TOO_LARGE", "The compressed subtitle is too large after extraction.")
        inner_name = safe_name[:-3] if safe_name.lower().endswith(".gz") else "subtitle.srt"
        member_name = sanitize_filename(inner_name, "subtitle")
        ext = _format_of(member_name)
    elif safe_name.lower().endswith((".rar", ".7z")):
        raise ApiError(422, "UNSUPPORTED_ARCHIVE", "RAR and 7z archives are not supported. Choose an SRT result or unpack the archive manually.")

    if raw[:2] == b"PK" or raw[:2] == b"\x1f\x8b":
        pass  # archive already handled above
    elif ext is None:
        # Sniff SRT content when the provider gave an odd file name.
        text_probe = decode_subtitle_bytes(content[:65536])
        if _looks_like_srt(text_probe):
            ext = "srt"
            member_name = sanitize_filename(original_name, "subtitle", "srt")
            if not member_name.lower().endswith(".srt"):
                member_name = f"{os.path.splitext(member_name)[0]}.srt"
        else:
            raise ApiError(
                422,
                "UNSUPPORTED_SUBTITLE_FORMAT",
                "The downloaded file is not a supported subtitle format. SRT, ASS, SSA and VTT are accepted.",
            )

    if len(content) > MAX_EXTRACTED_BYTES:
        raise ApiError(413, "SUBTITLE_TOO_LARGE", "The subtitle is larger than the 20 MB limit.")
    if b"\x00" in content[:4096] and not (content[:2] in (b"\xff\xfe", b"\xfe\xff")):
        raise ApiError(422, "INVALID_SUBTITLE", "The downloaded file is binary data, not a subtitle.")

    text = decode_subtitle_bytes(content)
    if "\x00" in text:
        text = text.replace("\x00", "")
    # Decode with cp1252 fallback when UTF-8 fails; ensure UTF-8 output.
    normalized_text = text.replace("\r\n", "\n").replace("\r", "\n")
    cues = validate_and_normalize_text(normalized_text, ext)
    normalized_bytes = normalized_text.encode("utf-8")
    return PreparedSubtitle(data=normalized_bytes, filename=member_name, format=ext, cues=cues)


class SubtitleStorageService:
    """Stores downloaded subtitles in the app-managed folder by movie."""

    def __init__(self, root: Path | None = None) -> None:
        self._explicit_root = root

    @property
    def root(self) -> Path:
        # Resolved lazily so tests and restarts can change MSS_DATA_DIR.
        if self._explicit_root is not None:
            return self._explicit_root.resolve()
        return managed_root()

    def movie_dir(self, movie_id: int) -> Path:
        root = self.root
        folder = (root / f"movie-{int(movie_id)}").resolve()
        if os.path.commonpath([str(folder), str(root)]) != str(root):
            raise ApiError(400, "INVALID_PATH", "Invalid subtitle storage folder.")
        folder.mkdir(parents=True, exist_ok=True)
        return folder

    def is_managed_path(self, path: str) -> bool:
        try:
            resolved = Path(path).resolve()
            return os.path.commonpath([str(resolved), str(self.root)]) == str(self.root)
        except (OSError, ValueError):
            return False

    def managed_path(self, movie_id: int, filename: str, external_id: str | None = None) -> Path:
        safe = sanitize_filename(filename, "subtitle")
        if external_id:
            prefix = re.sub(r"[^A-Za-z0-9_-]", "_", str(external_id))[:32]
            if prefix:
                safe = f"{prefix}_{safe}"
        folder = self.movie_dir(movie_id)
        target = (folder / safe).resolve()
        if os.path.commonpath([str(target), str(folder)]) != str(folder):
            raise ApiError(400, "INVALID_PATH", "Invalid subtitle file name.")
        return target

    def save_atomic(self, target: Path, data: bytes) -> None:
        target.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(prefix=".subtitle-", dir=str(target.parent))
        try:
            with os.fdopen(fd, "wb") as handle:
                handle.write(data)
            os.replace(tmp_name, target)
        except OSError as error:
            try:
                os.remove(tmp_name)
            except OSError:
                pass
            raise ApiError(500, "SUBTITLE_WRITE_FAILED", f"Could not save the subtitle file: {error}") from error

    def delete_managed(self, path: str) -> bool:
        """Deletes only files inside the managed folder. Returns True when deleted."""
        if not self.is_managed_path(path):
            return False
        try:
            target = Path(path)
            if target.is_file():
                target.unlink()
            parent = target.parent
            if parent != self.root and parent.is_dir() and not any(parent.iterdir()):
                parent.rmdir()
            return True
        except OSError:
            return False
