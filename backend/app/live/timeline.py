"""Remembers which parts of the movie are already transcribed."""

from __future__ import annotations


class Coverage:
    def __init__(self) -> None:
        self._parts: list[tuple[float, float]] = []

    def add(self, start: float, end: float) -> None:
        merged = []
        for part in self._parts:
            if part[1] < start - 0.05 or part[0] > end + 0.05:
                merged.append(part)
            else:
                start, end = min(start, part[0]), max(end, part[1])
        self._parts = sorted([*merged, (start, end)])

    def end_at(self, position: float, tolerance: float = 0.0) -> float | None:
        """End of the transcribed part around `position`, if there is one."""
        for start, end in self._parts:
            if start - 0.05 <= position <= end + tolerance:
                return end
        return None

    def next_start(self, position: float) -> float | None:
        return next((start for start, _ in self._parts if start > position + 0.05), None)
