"""Secure storage for subtitle provider credentials.

On Windows the credentials JSON is encrypted with DPAPI
(CryptProtectData, current-user scope) before it is written to disk, so it can
only be read by the same Windows user on the same computer. The file lives in
the app data folder next to the database. Other platforms (used only for
development tests) fall back to restricted-permission local storage.
"""

from __future__ import annotations

import base64
import ctypes
import json
import os
import tempfile
import threading
from pathlib import Path

from .errors import ApiError

_LOCK = threading.Lock()


def credentials_path() -> Path:
    override = os.environ.get("MSS_CREDENTIALS_PATH", "").strip()
    if override:
        return Path(override)
    db_path = os.environ.get("MSS_DB_PATH", "").strip()
    base = Path(db_path).parent if db_path else Path.home() / ".movie-shadowing-studio"
    return base / "credentials.bin"


class _DataBlob(ctypes.Structure):
    _fields_ = [("cbData", ctypes.c_uint32), ("pbData", ctypes.POINTER(ctypes.c_char))]


def _dpapi_available() -> bool:
    return os.name == "nt"


def _protect(data: bytes) -> bytes:
    if not _dpapi_available():
        return b"PLAIN:" + base64.b64encode(data)
    crypt32 = ctypes.windll.crypt32  # type: ignore[attr-defined]
    kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
    buffer = ctypes.create_string_buffer(data, len(data))
    blob_in = _DataBlob(len(data), ctypes.cast(buffer, ctypes.POINTER(ctypes.c_char)))
    blob_out = _DataBlob()
    ok = crypt32.CryptProtectData(
        ctypes.byref(blob_in),
        "Movie Shadowing Studio credentials",
        None,
        None,
        None,
        0,
        ctypes.byref(blob_out),
    )
    if not ok:
        raise ApiError(500, "CREDENTIAL_STORAGE_ERROR", "Windows could not encrypt the credentials.")
    try:
        return ctypes.string_at(blob_out.pbData, blob_out.cbData)
    finally:
        kernel32.LocalFree(blob_out.pbData)


def _unprotect(data: bytes) -> bytes:
    if data.startswith(b"PLAIN:"):
        return base64.b64decode(data[6:])
    if not _dpapi_available():
        raise ValueError("Unsupported credential file format on this platform.")
    crypt32 = ctypes.windll.crypt32  # type: ignore[attr-defined]
    kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
    buffer = ctypes.create_string_buffer(data, len(data))
    blob_in = _DataBlob(len(data), ctypes.cast(buffer, ctypes.POINTER(ctypes.c_char)))
    blob_out = _DataBlob()
    ok = crypt32.CryptUnprotectData(
        ctypes.byref(blob_in), None, None, None, None, 0, ctypes.byref(blob_out)
    )
    if not ok:
        raise ValueError("Could not decrypt the stored credentials.")
    try:
        return ctypes.string_at(blob_out.pbData, blob_out.cbData)
    finally:
        kernel32.LocalFree(blob_out.pbData)


def load_credentials() -> dict[str, str]:
    """Returns stored provider credentials. Missing or unreadable files give {}."""
    path = credentials_path()
    with _LOCK:
        if not path.is_file():
            return {}
        try:
            raw = path.read_bytes()
            decrypted = _unprotect(raw)
            parsed = json.loads(decrypted.decode("utf-8"))
            if not isinstance(parsed, dict):
                return {}
            return {str(k): str(v) for k, v in parsed.items() if isinstance(v, str) and v.strip()}
        except Exception:
            return {}


def save_credentials(values: dict[str, str]) -> None:
    cleaned = {str(k): str(v).strip() for k, v in values.items() if str(v).strip()}
    path = credentials_path()
    with _LOCK:
        path.parent.mkdir(parents=True, exist_ok=True)
        encrypted = _protect(json.dumps(cleaned).encode("utf-8"))
        fd, tmp_name = tempfile.mkstemp(prefix="credentials-", dir=str(path.parent))
        try:
            with os.fdopen(fd, "wb") as handle:
                handle.write(encrypted)
            os.replace(tmp_name, path)
        finally:
            if os.path.exists(tmp_name):
                try:
                    os.remove(tmp_name)
                except OSError:
                    pass


def clear_credentials() -> None:
    path = credentials_path()
    with _LOCK:
        try:
            path.unlink(missing_ok=True)
        except OSError as error:
            raise ApiError(
                500, "CREDENTIAL_STORAGE_ERROR", f"Could not remove the stored credentials: {error}"
            ) from error
