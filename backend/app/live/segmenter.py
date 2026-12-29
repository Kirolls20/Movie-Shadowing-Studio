"""Finds speech and decides where a piece of audio can be cut."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .audio import SAMPLE_RATE

_MIN_PAUSE = 0.3
# More sensitive than the usual 0.5: films have quiet lines under music.
SPEECH_THRESHOLD = 0.25


@dataclass(frozen=True)
class Cut:
    """`end` is where the piece ends (seconds). `clean` means inside a pause."""

    end: float
    clean: bool
    speech: list[tuple[float, float]]


def detect_speech(audio: np.ndarray) -> list[tuple[float, float]]:
    from faster_whisper.vad import VadOptions, get_speech_timestamps

    options = VadOptions(
        threshold=SPEECH_THRESHOLD, min_silence_duration_ms=250, speech_pad_ms=120
    )
    return [
        (item["start"] / SAMPLE_RATE, item["end"] / SAMPLE_RATE)
        for item in get_speech_timestamps(audio, options)
    ]


def choose_cut(speech: list[tuple[float, float]], length: float, complete: bool) -> Cut:
    """Prefers the last pause in the second half, so sentences stay together.

    `complete` means nothing follows this audio (end of the movie, or the next
    part was transcribed earlier), so it needs no cut.
    """
    if not speech:
        # Keep a short tail: a word may start right at the edge.
        return Cut(length if complete else max(length - 0.3, 0.3), True, [])
    if complete:
        return Cut(length, True, speech)
    if length - speech[-1][1] >= _MIN_PAUSE:
        return Cut(speech[-1][1] + _MIN_PAUSE / 2, True, speech)
    for index in range(len(speech) - 1, 0, -1):
        before, after = speech[index - 1][1], speech[index][0]
        if before < length * 0.4:
            break
        if after - before >= _MIN_PAUSE - 0.24:  # Both sides are padded by 0.12 s.
            return Cut((before + after) / 2, True, speech[:index])
    return Cut(length, False, speech)
