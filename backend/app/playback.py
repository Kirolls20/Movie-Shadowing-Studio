"""Subtitle playback integration hints.

Real-time playback stays in MPV (Rust) and the TypeScript sentence controller.
Python only prepares the metadata the frontend needs to load a file into MPV:
the managed file path and the subtitle delay in seconds.
"""

from __future__ import annotations

from .models import PlaybackInfo, SubtitleFileDetail


class SubtitlePlaybackIntegration:
    def prepare(self, detail: SubtitleFileDetail) -> PlaybackInfo:
        return PlaybackInfo(
            filePath=detail.filePath,
            offsetMs=detail.offsetMs,
            subDelaySeconds=detail.offsetMs / 1000.0,
            language=detail.language,
            format=detail.format,
            playable=bool(detail.fileExists),
            segmentsAvailable=len(detail.segments) > 0,
        )
