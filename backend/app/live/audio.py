"""Reads the audio track of a movie as 16 kHz mono with movie timestamps."""

from __future__ import annotations

import av
import numpy as np

SAMPLE_RATE = 16_000
# Differences between timestamps and the sample count above this are real gaps.
_GAP_SECONDS = 0.05
# A larger jump means a damaged timestamp, which is ignored.
_MAX_JUMP_SECONDS = 600.0


class AudioError(Exception):
    """The audio track cannot be opened or decoded."""


class AudioReader:
    """Random access to decoded audio.

    Every position is a time on MPV's timeline: MPV starts a movie at zero even
    when the timestamps in the file do not, so `time_offset` (MPV's
    `demuxer-start-time`) is subtracted from the timestamps in the file.
    """

    def __init__(self, path: str, stream_index: int | None, time_offset: float = 0.0) -> None:
        self._offset = time_offset
        self._buffer = np.zeros(0, dtype=np.float32)
        self._start = 0.0
        self._frames = None
        self._ended = False
        try:
            self._container = av.open(path)
            streams = self._container.streams.audio
            if not streams:
                raise AudioError("This movie has no audio track.")
            self._stream = next((s for s in streams if s.index == stream_index), streams[0])
        except (av.FFmpegError, OSError) as error:
            raise AudioError(f"The audio of this movie cannot be read: {error}") from error

    def close(self) -> None:
        self._container.close()

    @property
    def _end(self) -> float:
        return self._start + len(self._buffer) / SAMPLE_RATE

    def read(self, start: float, seconds: float) -> tuple[np.ndarray, bool]:
        """Returns audio from `start` and whether the movie ends inside it."""
        if self._frames is None or start < self._start - 0.001 or start > self._end + 5.0:
            self._seek(start)
        try:
            while self._end < start + seconds and not self._ended:
                self._decode_next()
        except av.FFmpegError as error:
            raise AudioError(f"The audio of this movie cannot be decoded: {error}") from error
        skip = max(0, round((start - self._start) * SAMPLE_RATE))
        if skip:
            self._buffer = self._buffer[skip:]
            self._start = start
        count = int(seconds * SAMPLE_RATE)
        return self._buffer[:count], self._ended and len(self._buffer) <= count

    def _seek(self, start: float) -> None:
        target = max(0.0, start + self._offset - 0.2)
        try:
            self._container.seek(int(target * av.time_base))
        except av.FFmpegError as error:
            raise AudioError(f"The movie cannot be searched: {error}") from error
        self._frames = self._container.decode(self._stream)
        self._resampler = av.AudioResampler("flt", "mono", SAMPLE_RATE)
        self._buffer = np.zeros(0, dtype=np.float32)
        self._start = start
        self._ended = False

    def _decode_next(self) -> None:
        try:
            frame = next(self._frames)
        except (StopIteration, av.EOFError):
            self._ended = True
            return
        except av.InvalidDataError:
            return  # One damaged packet: the gap is filled from the next timestamp.
        samples = np.concatenate(
            [part.to_ndarray().reshape(-1) for part in self._resampler.resample(frame)]
            or [np.zeros(0, dtype=np.float32)]
        )
        if frame.time is not None:
            # Timestamps decide, not the number of samples decoded so far.
            drift = frame.time - self._offset - self._end
            if abs(drift) > _MAX_JUMP_SECONDS:
                pass
            elif drift > _GAP_SECONDS:
                silence = np.zeros(int(drift * SAMPLE_RATE), dtype=np.float32)
                samples = np.concatenate([silence, samples])
            elif drift < -_GAP_SECONDS:
                samples = samples[int(-drift * SAMPLE_RATE) :]
        self._buffer = np.concatenate([self._buffer, samples])
