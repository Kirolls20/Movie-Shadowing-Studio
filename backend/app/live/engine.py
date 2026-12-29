"""Keeps finished subtitles slightly ahead of the playback position."""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass, replace
from typing import Callable, Protocol

import numpy as np

from .audio import SAMPLE_RATE, AudioReader
from .cues import Cue, build_cues, complete_words
from .segmenter import Cut, choose_cut, detect_speech
from .timeline import Coverage
from .transcriber import Transcript, Word

# The first piece is short so that text appears quickly. Longer pieces give
# better text for less work, so they grow once there is time to spare.
FIRST_PIECE = 6.0
PIECE = 12.0
LONG_PIECE = 24.0
_COMFORTABLE = 10.0
# Work ahead of playback in bursts, then rest until this much is left.
LOOKAHEAD = 40.0
REFILL_BELOW = 24.0
_CONTEXT_CHARS = 180


class SpeechModel(Protocol):
    def transcribe(self, audio: np.ndarray, language: str | None, context: str) -> Transcript: ...


@dataclass(frozen=True)
class Playback:
    position: float = 0.0
    speed: float = 1.0


class LiveSession:
    """One movie and audio track. `run` works on the calling thread."""

    def __init__(
        self,
        reader: AudioReader,
        model: SpeechModel,
        language: str | None,
        emit: Callable[..., None],
        playback: Playback,
        speech_detector: Callable[[np.ndarray], list[tuple[float, float]]] = detect_speech,
    ) -> None:
        self._reader = reader
        self._model = model
        self._language = language
        self._votes: dict[str, float] = {}  # Seconds of speech, weighted by certainty.
        self._emit = emit
        self._detect = speech_detector
        self._coverage = Coverage()
        self._changed = threading.Condition()
        self._playback = playback
        self._stopped = False
        self._filling = True
        self._context: tuple[float, str] = (-1.0, "")
        self._spent = 1.0  # Seconds of work for a typical piece.
        self._late_pieces = 0
        self._behind = False

    def update(self, position: float, speed: float) -> None:
        with self._changed:
            self._playback = Playback(max(0.0, position), max(0.1, speed))
            self._changed.notify()

    def stop(self) -> None:
        with self._changed:
            self._stopped = True
            self._changed.notify()

    def run(self) -> None:
        while True:
            with self._changed:
                if self._stopped:
                    return
                playback = self._playback
            cursor = self._next_start(playback)
            if cursor is None:
                with self._changed:
                    if self._playback == playback and not self._stopped:
                        self._changed.wait()
                continue
            self._process(cursor, playback)

    def _next_start(self, playback: Playback) -> float | None:
        """Where to transcribe next, or None while there is enough."""
        # Continue a part that playback has only just overtaken.
        end = self._coverage.end_at(playback.position, tolerance=2.0)
        if end is None:
            self._filling = True
            # A little earlier, so the first word is complete. When this PC is
            # too slow, start later instead: old text would come too late.
            shift = self._spent * playback.speed if self._behind else -0.8
            start = max(0.0, playback.position + shift)
            return self._coverage.end_at(start) or start
        ahead = (end - playback.position) / playback.speed
        if ahead < REFILL_BELOW:
            self._filling = True
        elif ahead >= LOOKAHEAD:
            self._filling = False
        return end if self._filling else None

    def _process(self, start: float, playback: Playback) -> None:
        began = time.perf_counter()
        ahead = (start - playback.position) / playback.speed
        length = FIRST_PIECE if ahead < 2.0 else PIECE if ahead < _COMFORTABLE else LONG_PIECE
        audio, cut, ended = self._read_piece(start, length)
        if length == FIRST_PIECE and not cut.clean:
            # A sentence continues after the short piece. Take it completely
            # when playback has not reached it yet.
            with self._changed:
                now = self._playback
            if (start + cut.speech[0][0] - now.position) / now.speed > 1.0:
                audio, cut, ended = self._read_piece(start, PIECE)
        seconds = len(audio) / SAMPLE_RATE
        if ended and seconds < 0.1:
            self._coverage.add(start, float("inf"))
            return

        cues: list[Cue] = []
        end = start + cut.end
        if cut.speech:
            piece = audio[: int(cut.end * SAMPLE_RATE)]
            context = self._context[1] if abs(self._context[0] - start) < 4.0 else ""
            words = self._transcribe(piece, context, cut.speech)
            if words and not cut.clean:
                kept = complete_words(words)
                if kept:
                    words = kept
                    end = start + min(cut.end, kept[-1].end + 0.02)
            cues = build_cues(words)
            text = "".join(word.text for word in words).strip()
            self._context = (end, text[-_CONTEXT_CHARS:])
        elif end - start < 0.1:
            end = start + seconds

        spent = time.perf_counter() - began
        if cut.speech:
            self._spent = 0.6 * self._spent + 0.4 * spent
        self._coverage.add(start, float("inf") if ended else end)
        with self._changed:
            now = self._playback
        # Playback passed the whole piece while it was being transcribed. Once can
        # be a seek or a busy moment; again means this PC is too slow.
        late = playback.position <= now.position and end < now.position
        if late:
            self._late_pieces += 1
        elif end - now.position > 5.0 * now.speed:
            self._late_pieces = 0  # Comfortably ahead again.
        self._behind = behind = self._late_pieces >= 2
        self._emit(
            "cues",
            start=start,
            end=end,
            took=round(spent, 3),
            behind=behind,
            cues=[replace(cue, start=cue.start + start, end=cue.end + start).__dict__ for cue in cues],
        )

    def _read_piece(self, start: float, length: float) -> tuple[np.ndarray, Cut, bool]:
        limit = self._coverage.next_start(start)
        joins = limit is not None and limit - start <= length
        audio, ended = self._reader.read(start, limit - start if joins else length)
        speech = self._detect(audio) if len(audio) else []
        return audio, choose_cut(speech, len(audio) / SAMPLE_RATE, ended or joins), ended

    def _transcribe(
        self, audio: np.ndarray, context: str, speech: list[tuple[float, float]]
    ) -> list[Word]:
        transcript = self._model.transcribe(audio, self._language, context)
        if self._language is not None:
            return transcript.words
        # A short sound can look like any language, so all speech so far decides.
        votes = self._votes
        if transcript.probability >= 0.5:
            spoken = sum(end - start for start, end in speech)
            weight = spoken * transcript.probability
            votes[transcript.language] = votes.get(transcript.language, 0.0) + weight
        if not votes:
            return []  # Music or noise: the language is only a guess.
        likely = max(votes, key=lambda language: votes[language])
        if votes[likely] >= 2.0 and votes[likely] >= 0.6 * sum(votes.values()):
            self._language = likely
            self._emit("language", language=likely)
        if transcript.language != likely:
            return self._model.transcribe(audio, likely, context).words
        return transcript.words
