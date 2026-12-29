"""Live subtitles: segmentation, subtitles, timeline and recovery (no model needed)."""

from __future__ import annotations

import io
import json
import threading
import time
from pathlib import Path

import pytest

np = pytest.importorskip("numpy")
av = pytest.importorskip("av")

from app.live import engine, worker  # noqa: E402
from app.live.audio import SAMPLE_RATE, AudioError, AudioReader  # noqa: E402
from app.live.cues import build_cues, complete_words  # noqa: E402
from app.live.segmenter import choose_cut  # noqa: E402
from app.live.timeline import Coverage  # noqa: E402
from app.live.transcriber import ModelError, Transcript, Word, keep_segment  # noqa: E402


def words(text: str, start: float = 0.0, step: float = 0.4) -> list[Word]:
    return [
        Word(start + i * step, start + (i + 1) * step - 0.05, " " + part)
        for i, part in enumerate(text.split())
    ]


# -- audio ------------------------------------------------------------------


def write_beeps(path: Path, seconds: int, first_pts: float = 0.0) -> None:
    """A tone during every second half-second, so positions can be recognised."""
    with av.open(str(path), "w") as container:
        stream = container.add_stream("pcm_s16le", rate=16_000, layout="mono")
        t = np.arange(seconds * 16_000) / 16_000
        data = (np.sin(2 * np.pi * 440 * t) * ((t % 1.0) >= 0.5) * 12_000).astype(np.int16)
        for at in range(0, len(data), 1600):
            frame = av.AudioFrame.from_ndarray(data[at : at + 1600].reshape(1, -1), "s16", "mono")
            frame.sample_rate = 16_000
            frame.pts = at + int(first_pts * 16_000)
            container.mux(stream.encode(frame))
        container.mux(stream.encode(None))


@pytest.mark.parametrize("first_pts", [0.0, 7.0])
def test_audio_positions_follow_the_player_timeline(tmp_path: Path, first_pts: float) -> None:
    path = tmp_path / "beeps.mkv"
    write_beeps(path, 30, first_pts)
    reader = AudioReader(str(path), None, first_pts)
    # Forwards, continuing, backwards: the tone must start at .5 every time.
    for start in (12.0, 14.0, 3.0, 25.0):
        audio, ended = reader.read(start, 1.0)
        assert not ended
        onset = int(np.argmax(np.abs(audio) > 0.1)) / SAMPLE_RATE
        assert onset == pytest.approx(0.5, abs=0.01)
    audio, ended = reader.read(29.0, 5.0)
    assert ended and len(audio) == pytest.approx(SAMPLE_RATE, abs=400)
    reader.close()


def test_damaged_timestamps_are_ignored(tmp_path: Path) -> None:
    path = tmp_path / "beeps.mkv"
    write_beeps(path, 10)
    reader = AudioReader(str(path), None)
    reader.read(0.0, 1.0)
    frames = reader._frames

    def damaged():
        for index, frame in enumerate(frames):
            if index == 3:
                frame.pts = 1 << 60
            yield frame

    reader._frames = damaged()
    audio, _ = reader.read(3.0, 1.0)
    assert int(np.argmax(np.abs(audio) > 0.1)) / SAMPLE_RATE == pytest.approx(0.5, abs=0.01)
    reader.close()


def test_unreadable_audio_is_reported(tmp_path: Path) -> None:
    path = tmp_path / "broken.mkv"
    path.write_bytes(b"not a movie")
    with pytest.raises(AudioError):
        AudioReader(str(path), None)


# -- cutting and subtitles ---------------------------------------------------


def test_cuts_in_a_pause() -> None:
    assert choose_cut([(1.0, 9.0)], 12.0, False).end == pytest.approx(9.15)
    cut = choose_cut([(1.0, 7.0), (7.4, 12.0)], 12.0, False)
    assert cut.clean and cut.end == pytest.approx(7.2) and cut.speech == [(1.0, 7.0)]
    assert not choose_cut([(0.0, 12.0)], 12.0, False).clean
    assert choose_cut([], 12.0, False).speech == []
    assert choose_cut([(0.0, 12.0)], 12.0, True).end == 12.0


def test_unfinished_sentences_wait_for_the_next_piece() -> None:
    kept = complete_words(words("I know him. He is my very best"))
    assert "".join(w.text for w in kept).strip() == "I know him."


def test_subtitles_are_short_balanced_and_never_overlap() -> None:
    text = (
        "Before I describe the job I have to know you can do it. Why? It is not strictly speaking "
        "legal but nobody will ever find out about it as long as we stay very quiet about everything"
    )
    cues = build_cues(words(text))
    assert " ".join(c.text.replace("\n", " ") for c in cues) == text
    for cue in cues:
        lines = cue.text.split("\n")
        assert len(lines) <= 2 and all(len(line) <= 46 for line in lines)
        assert cue.end - cue.start <= 6.6
    assert all(a.end <= b.start for a, b in zip(cues, cues[1:]))
    assert cues[0].text == "Before I describe the job\nI have to know you can do it."


def test_invented_and_unsure_text_is_dropped() -> None:
    assert keep_segment(" Hello there.", 0.1, -0.3, 1.2)
    assert not keep_segment(" Thanks for watching!", 0.5, -0.5, 1.0)
    assert keep_segment(" Thanks for watching!", 0.01, -0.2, 1.0)
    assert not keep_segment(" ♪♪", 0.1, -0.2, 1.0)
    assert not keep_segment(" la la la la la", 0.1, -0.3, 3.1)
    assert not keep_segment(" something", 0.8, -0.9, 1.0)


def test_coverage_joins_parts() -> None:
    coverage = Coverage()
    coverage.add(10, 20)
    coverage.add(40, 50)
    assert coverage.end_at(15) == 20 and coverage.end_at(30) is None
    assert coverage.next_start(20) == 40
    coverage.add(20, 40)
    assert coverage.end_at(10) == 50


# -- session ------------------------------------------------------------------


class FakeReader:
    def __init__(self, length: float = 600.0) -> None:
        self.length = length

    def read(self, start: float, seconds: float):
        end = min(self.length, start + seconds)
        return np.zeros(max(0, int((end - start) * SAMPLE_RATE)), dtype=np.float32), end >= self.length


class FakeModel:
    def __init__(self, delay: float = 0.0, language: str = "en", probability: float = 0.95) -> None:
        self.delay, self.language, self.probability = delay, language, probability
        self.languages: list[str | None] = []

    def transcribe(self, audio, language, context) -> Transcript:
        time.sleep(self.delay)
        self.languages.append(language)
        count = max(1, int(len(audio) / SAMPLE_RATE / 0.4))
        return Transcript(words(" ".join(["word"] * count)), self.language, self.probability)


def speech_with_pauses(audio):
    length = len(audio) / SAMPLE_RATE
    return [(t, min(t + 2.5, length)) for t in np.arange(0, length, 3.0).tolist()]


class Running:
    def __init__(self, position=0.0, speed=1.0, reader=None, model=None, language="en",
                 detector=speech_with_pauses) -> None:
        self.events: list[tuple[str, dict]] = []
        self.model = model or FakeModel()
        self.session = engine.LiveSession(
            reader or FakeReader(),
            self.model,
            language,
            self.record,
            engine.Playback(position, speed),
            detector,
        )
        self.thread = threading.Thread(target=self.session.run)
        self.thread.start()

    def record(self, event: str, **data) -> None:
        json.dumps(data)  # The worker sends every event as JSON.
        self.events.append((event, data))

    def pieces(self) -> list[dict]:
        return [data for event, data in self.events if event == "cues"]

    def settle(self) -> None:
        count = -1
        while count != len(self.events):
            count = len(self.events)
            time.sleep(0.15 + self.model.delay)

    def close(self) -> None:
        self.session.stop()
        self.thread.join(5)
        assert not self.thread.is_alive()


def test_works_ahead_then_rests_and_continues_without_gaps() -> None:
    run = Running(position=100.0)
    run.settle()
    first = run.pieces()
    assert first[0]["start"] == pytest.approx(99.2)
    assert engine.LOOKAHEAD + 100 <= first[-1]["end"] < 100 + engine.LOOKAHEAD + engine.LONG_PIECE
    run.session.update(105.0, 1.0)  # Enough is left: nothing to do.
    run.settle()
    assert len(run.pieces()) == len(first)
    run.session.update(first[-1]["end"] - 10, 1.0)
    run.settle()
    pieces = run.pieces()
    assert len(pieces) > len(first)
    for before, after in zip(pieces, pieces[1:]):
        assert after["start"] == pytest.approx(before["end"])
    run.close()


def test_seeking_starts_there_and_replaying_costs_nothing() -> None:
    run = Running(position=100.0)
    run.settle()
    count = len(run.pieces())
    run.session.update(110.0, 1.0)
    run.settle()
    assert len(run.pieces()) == count
    run.session.update(400.0, 1.0)
    run.settle()
    assert run.pieces()[count]["start"] == pytest.approx(399.2)
    # Backwards to just before a finished part: only the gap is filled.
    count = len(run.pieces())
    run.session.update(90.0, 1.0)
    run.settle()
    filled = run.pieces()[count:]
    assert filled[0]["start"] == pytest.approx(89.2)
    assert max(p["end"] for p in filled if p["start"] < 99) == pytest.approx(99.2)
    run.close()


def test_slow_transcription_skips_ahead_instead_of_falling_behind() -> None:
    run = Running(position=0.0, model=FakeModel(delay=0.4))
    # Playback at an extreme speed: about 40 s of movie for every piece.
    for step in range(12):
        run.session.update(step * 20.0, 100.0)
        time.sleep(0.2)
    last = run.pieces()[-1]
    assert last["behind"]
    assert last["end"] > 150, "the delay must not accumulate"
    run.close()


def test_a_sentence_is_not_split_when_there_is_time() -> None:
    def one_sentence(audio):  # Speech from 5 s to 8 s after the start.
        length = len(audio) / SAMPLE_RATE
        return [(5.0, min(8.0, length))] if length > 5 else []

    run = Running(position=0.8, detector=one_sentence)
    run.settle()
    assert run.pieces()[0]["end"] == pytest.approx(8.15)
    run.close()


def test_language_is_fixed_once_it_is_certain() -> None:
    run = Running(language=None, model=FakeModel(language="fr"))
    run.settle()
    assert ("language", {"language": "fr"}) in run.events
    assert run.model.languages[0] is None and set(run.model.languages[1:]) == {"fr"}
    run.close()
    unsure = Running(language=None, model=FakeModel(probability=0.3))
    unsure.settle()
    assert all(not piece["cues"] for piece in unsure.pieces())
    unsure.close()


def test_one_odd_sound_does_not_change_the_language() -> None:
    class Mixed(FakeModel):
        def transcribe(self, audio, language, context):
            self.language = language or ("en" if len(self.languages) != 1 else "ar")
            return super().transcribe(audio, language, context)

    def little_speech(audio):
        return [(1.0, 2.0)]

    model = Mixed(probability=0.8)
    run = Running(language=None, model=model, detector=little_speech)
    run.settle()
    # The second piece sounded Arabic and was done again in English.
    assert model.languages[:3] == [None, None, "en"]
    assert ("language", {"language": "en"}) in run.events
    run.close()


def test_stops_at_the_end_of_the_movie() -> None:
    run = Running(position=5.0, reader=FakeReader(20.0))
    run.settle()
    count = len(run.pieces())
    run.session.update(19.9, 1.0)
    run.settle()
    assert len(run.pieces()) == count
    run.close()


# -- process -------------------------------------------------------------------


def test_uses_the_small_model_when_memory_is_short(tmp_path: Path) -> None:
    with pytest.raises(ModelError, match="not installed"):
        worker.choose_quality("accurate", str(tmp_path), 9000)
    for name in ("small", "base"):
        (tmp_path / name).mkdir()
        (tmp_path / name / "model.bin").write_bytes(b"")
    assert worker.choose_quality("accurate", str(tmp_path), 9000) == "accurate"
    assert worker.choose_quality("accurate", str(tmp_path), 600) == "fast"
    with pytest.raises(ModelError, match="memory"):
        worker.choose_quality("accurate", str(tmp_path), 100)


def test_worker_reports_errors_and_ends_with_its_input(tmp_path: Path) -> None:
    output = io.BytesIO()
    process = worker.Worker(str(tmp_path), output)
    thread = threading.Thread(target=process.run)
    thread.start()
    start = {"command": "start", "session": 4, "path": "missing.mkv", "position": 0, "speed": 1}
    process.read_commands(io.BytesIO(b"garbage\n" + json.dumps(start).encode() + b"\n"))
    thread.join(5)
    assert not thread.is_alive()
    for line in output.getvalue().splitlines():
        assert json.loads(line)["event"] == "error"
