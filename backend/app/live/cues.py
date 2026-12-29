"""Turns timed words into subtitles of one or two balanced lines."""

from __future__ import annotations

from dataclasses import dataclass

from .transcriber import Word

_SENTENCE_END = tuple(".?!…。？！")
_CLAUSE_END = tuple(",;:，、；：")
# A line should not end with one of these: "… the job I / have to" reads badly.
_WEAK_ENDINGS = {"i", "a", "an", "the", "and", "but", "or", "of", "to", "in", "on", "at", "my", "we"}
_MAX_SECONDS = 6.0
_MIN_SECONDS = 1.0
_PAUSE = 0.7


@dataclass(frozen=True)
class Cue:
    start: float
    end: float
    text: str


def _width(text: str) -> int:
    """Chinese, Japanese and Korean characters are twice as wide."""
    return sum(2 if "\u2e80" <= char <= "\u9fff" or "\uac00" <= char <= "\uffef" else 1 for char in text)


def _text(words: list[Word]) -> str:
    return "".join(word.text for word in words).strip()


def _lines(words: list[Word], line_width: int) -> str:
    text = _text(words)
    if _width(text) <= line_width:
        return text
    options = [(_text(words[:i]), _text(words[i:])) for i in range(1, len(words))]
    if not options:
        return text

    def imbalance(pair: tuple[str, str]) -> float:
        score = abs(_width(pair[0]) - _width(pair[1]))
        if pair[0].endswith(_SENTENCE_END + _CLAUSE_END):
            score -= 6
        elif pair[0].split()[-1].lower() in _WEAK_ENDINGS:
            score += 6
        return score

    return "\n".join(min(options, key=imbalance))


def complete_words(words: list[Word]) -> list[Word]:
    """Words that are safe to show when the audio was cut inside speech.

    Later words may belong to a sentence that continues, so they are left for
    the next piece instead of being shown now and corrected afterwards.
    """
    earliest = len(words) // 3
    for ends in (_SENTENCE_END, _CLAUSE_END):
        for index in range(len(words) - 2, earliest - 1, -1):
            if words[index].text.rstrip().endswith(ends):
                return words[: index + 1]
    if len(words) < 3:
        return []
    split = max(range(earliest + 1, len(words)), key=lambda i: words[i].start - words[i - 1].end)
    return words[:split]


def build_cues(words: list[Word], line_width: int = 42) -> list[Cue]:
    groups: list[list[Word]] = []
    group: list[Word] = []
    for word in words:
        if group:
            text = _text(group)
            new_sentence = text.endswith(_SENTENCE_END) and (
                _width(text) >= 12 or word.start - group[-1].end > 0.3
            )
            if (
                new_sentence
                or word.start - group[-1].end >= _PAUSE
                or word.end - group[0].start > _MAX_SECONDS
                or _width(_text([*group, word])) > line_width * 2 - 4
            ):
                groups.append(group)
                group = []
        group.append(word)
    if group:
        groups.append(group)

    cues = []
    for index, item in enumerate(groups):
        text = _lines(item, line_width)
        # Long enough to read, but never into the next subtitle.
        end = max(item[-1].end + 0.15, item[0].start + _MIN_SECONDS, item[0].start + _width(text) / 20)
        if index + 1 < len(groups):
            end = min(end, groups[index + 1][0].start)
        cues.append(Cue(item[0].start, max(end, item[0].start + 0.1), text))
    return cues
