"""Live subtitle process, controlled by the Rust side with JSON lines.

Commands (stdin):  start, update, stop.   Events (stdout): see `_emit` calls.
The process ends when stdin closes, so it can never outlive the app.
"""

from __future__ import annotations

import ctypes
import json
import os
import sys
import threading
import traceback

from .audio import AudioError, AudioReader
from .engine import LiveSession, Playback
from .transcriber import ModelError, Transcriber

# Free memory (MB) needed before a model is loaded.
_REQUIRED_MB = {"accurate": 800, "fast": 400}
_MODEL_DIRS = {"accurate": "small", "fast": "base"}


def available_memory_mb() -> int:
    if os.name != "nt":
        return 1 << 20

    class Status(ctypes.Structure):
        _fields_ = [("length", ctypes.c_ulong), ("load", ctypes.c_ulong)] + [
            (name, ctypes.c_ulonglong)
            for name in ("total", "free", "commit_total", "commit_free", "v1", "v2", "v3")
        ]

    status = Status(length=ctypes.sizeof(Status))
    ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status))
    return int(min(status.free, status.commit_free) // (1 << 20))


def choose_quality(wanted: str, models_dir: str, free_mb: int) -> str:
    """Uses the smaller model when memory is short."""
    qualities = ["accurate", "fast"] if wanted == "accurate" else ["fast"]
    installed = [
        q for q in qualities if os.path.isfile(os.path.join(models_dir, _MODEL_DIRS[q], "model.bin"))
    ]
    if not installed:
        raise ModelError("The speech model is not installed. Run scripts/setup-live-subtitles.ps1.")
    for quality in installed:
        if free_mb >= _REQUIRED_MB[quality]:
            return quality
    raise ModelError("There is not enough free memory for live subtitles. Close other programs.")


class Worker:
    def __init__(self, models_dir: str, output) -> None:
        self._models_dir = models_dir
        self._output = output
        self._write_lock = threading.Lock()
        self._wake = threading.Condition()
        self._request: dict | None = None
        self._session: LiveSession | None = None
        self._playback = Playback()
        self._closing = False
        self._model: tuple[str, Transcriber] | None = None

    def _emit(self, event: str, session: int, **data) -> None:
        line = json.dumps({"event": event, "session": session, **data}, ensure_ascii=False)
        with self._write_lock:
            self._output.write(line.encode("utf-8") + b"\n")
            self._output.flush()

    def read_commands(self, stream) -> None:
        for line in stream:
            try:
                message = json.loads(line)
            except ValueError:
                continue
            self._handle(message)
        with self._wake:
            self._closing = True
            if self._session:
                self._session.stop()
            self._wake.notify()

    def _handle(self, message: dict) -> None:
        command = message.get("command")
        with self._wake:
            if command in ("start", "update"):
                self._playback = Playback(float(message["position"]), float(message["speed"]))
            if command == "update":
                if self._session:
                    self._session.update(self._playback.position, self._playback.speed)
                return
            # start or stop: the current session ends after its current piece.
            self._request = message if command == "start" else None
            if self._session:
                self._session.stop()
            self._wake.notify()

    def run(self) -> None:
        while True:
            with self._wake:
                while self._request is None and not self._closing:
                    self._wake.wait()
                if self._closing:
                    return
                request, self._request = self._request, None
            session_id = int(request["session"])
            try:
                self._run_session(session_id, request)
            except (AudioError, ModelError) as error:
                self._emit("error", session_id, message=str(error))
            except MemoryError:
                self._model = None
                self._emit("error", session_id, message="Live subtitles ran out of memory.")
            except Exception:  # The process must survive any single failure.
                traceback.print_exc()
                self._emit(
                    "error", session_id, message="Live subtitles stopped because of an internal error."
                )

    def _run_session(self, session_id: int, request: dict) -> None:
        reader = AudioReader(request["path"], request.get("stream"), request.get("offset", 0.0))
        try:
            model = self._load_model(session_id, request.get("quality", "accurate"))
            with self._wake:
                if self._request is not None or self._closing:
                    return
                session = LiveSession(
                    reader,
                    model,
                    request.get("language"),
                    lambda event, **data: self._emit(event, session_id, **data),
                    self._playback,
                )
                self._session = session
            session.run()
        finally:
            with self._wake:
                self._session = None
            reader.close()

    def _load_model(self, session_id: int, wanted: str) -> Transcriber:
        if self._model and self._model[0] == wanted:
            quality = wanted
        else:
            self._model = None  # Never keep two models in memory.
            quality = choose_quality(wanted, self._models_dir, available_memory_mb())
            directory = os.path.join(self._models_dir, _MODEL_DIRS[quality])
            self._model = (quality, Transcriber(directory))
        self._emit("ready", session_id, quality=quality, device=self._model[1].device)
        return self._model[1]


def main() -> None:
    output = sys.stdout.buffer
    sys.stdout = sys.stderr  # Library messages must not mix with events.
    worker = Worker(sys.argv[1], output)
    threading.Thread(target=worker.read_commands, args=(sys.stdin.buffer,), daemon=True).start()
    worker.run()


if __name__ == "__main__":
    main()
