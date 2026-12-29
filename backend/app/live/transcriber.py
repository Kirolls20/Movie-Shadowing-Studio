"""Faster-Whisper wrapper: one model, tuned for short pieces of movie audio."""

from __future__ import annotations

import os
from dataclasses import dataclass

import numpy as np

from .segmenter import SPEECH_THRESHOLD

# Frequent inventions of Whisper over music and noise. They are removed only
# when the model itself is unsure that there was speech.
_INVENTED = (
    "thank you for watching",
    "thanks for watching",
    "please subscribe",
    "subtitles by",
    "amara.org",
)


@dataclass(frozen=True)
class Word:
    start: float
    end: float
    text: str


@dataclass(frozen=True)
class Transcript:
    words: list[Word]
    language: str
    probability: float


class ModelError(Exception):
    """The speech model cannot be loaded."""


def keep_segment(
    text: str, no_speech: float, confidence: float, compression: float
) -> bool:
    lowered = text.strip().lower()
    if not any(char.isalnum() for char in lowered):
        return False
    if compression > 2.4 or confidence < -1.2:
        return False
    if no_speech > 0.6 and confidence < -0.7:
        return False
    return not (no_speech > 0.2 and any(phrase in lowered for phrase in _INVENTED))


class Transcriber:
    def __init__(self, model_dir: str) -> None:
        import ctranslate2
        from faster_whisper import WhisperModel

        # One per physical core at most; more is not faster. The process runs at low
        # priority, so playback always comes first.
        threads = max(2, min(6, (os.cpu_count() or 4) // 2))
        attempts = [("cpu", "int8")]
        if ctranslate2.get_cuda_device_count() > 0:
            attempts.insert(0, ("cuda", "int8_float16"))
        failure: Exception | None = None
        for device, compute_type in attempts:
            try:
                model = WhisperModel(
                    model_dir, device=device, compute_type=compute_type, cpu_threads=threads
                )
                if device == "cuda":
                    # Missing CUDA libraries and full video memory show up here.
                    list(model.transcribe(np.zeros(16_000, dtype=np.float32), language="en")[0])
                self._model, self.device = model, device
                return
            except (RuntimeError, ValueError, OSError) as error:
                failure = error
        raise ModelError(f"The speech model could not be loaded: {failure}")

    def transcribe(self, audio: np.ndarray, language: str | None, context: str) -> Transcript:
        segments, info = self._model.transcribe(
            audio,
            language=language,
            beam_size=5,
            temperature=[0.0, 0.4],
            vad_filter=True,
            vad_parameters={
                "threshold": SPEECH_THRESHOLD,
                "min_silence_duration_ms": 400,
                "speech_pad_ms": 200,
            },
            word_timestamps=True,
            condition_on_previous_text=False,
            initial_prompt=context or None,
        )
        words = [
            Word(float(word.start), float(word.end), word.word)
            for segment in segments
            if keep_segment(
                segment.text,
                segment.no_speech_prob,
                segment.avg_logprob,
                segment.compression_ratio,
            )
            for word in segment.words or []
        ]
        return Transcript(words, info.language, info.language_probability)
