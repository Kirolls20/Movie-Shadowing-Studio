"""Unit tests for the SRT parser."""

from __future__ import annotations

import sys
import pathlib

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

import pytest  # noqa: E402

from app.srt import SrtError, parse_srt, parse_srt_bytes  # noqa: E402

SIMPLE = """1
00:00:01,000 --> 00:00:02,500
Hello there.

2
00:01:02,250 --> 00:01:04,000
Second line.
"""


def test_parses_basic_srt_with_comma_and_dot_milliseconds():
    cues = parse_srt(SIMPLE)
    assert [(c.start_ms, c.end_ms, c.text) for c in cues] == [
        (1000, 2500, "Hello there."),
        (62250, 64000, "Second line."),
    ]

    dot = parse_srt("1\n00:00:00.500 --> 00:00:01.999\nDot style.\n")
    assert (dot[0].start_ms, dot[0].end_ms) == (500, 1999)


def test_handles_crlf_bom_missing_index_and_multiline_text():
    raw = (
        "\ufeff00:00:00,500 --> 00:00:02,000 X1:100 X2:200\r\n"
        "First line of the cue\r\n"
        "second line of the cue\r\n\r\n"
        "7\r\n"
        "00:00:03,000 --> 00:00:04,000\r\n"
        "Another cue.\r\n"
    ).encode("utf-8")
    cues = parse_srt_bytes(raw)
    assert len(cues) == 2
    assert cues[0].text == "First line of the cue\nsecond line of the cue"
    assert cues[0].start_ms == 500
    assert cues[1].text == "Another cue."


def test_special_characters_survive_unchanged():
    text = "1\n00:00:01,000 --> 00:00:02,000\nCafé — “quoted” & <i>styled</i> — 中文 العربية 😀\n"
    cues = parse_srt(text)
    assert cues[0].text == "Café — “quoted” & <i>styled</i> — 中文 العربية 😀"


def test_reads_utf16_and_cp1252_files():
    utf16 = "1\n00:00:01,000 --> 00:00:02,000\nGrüße\n".encode("utf-16")
    assert parse_srt_bytes(utf16)[0].text == "Grüße"

    cp1252 = "1\n00:00:01,000 --> 00:00:02,000\nCafé\n".encode("cp1252")
    assert parse_srt_bytes(cp1252)[0].text == "Café"


def test_sorts_cues_by_start_time_keeping_file_order_for_ties():
    text = (
        "1\n00:00:05,000 --> 00:00:06,000\nThird\n\n"
        "2\n00:00:01,000 --> 00:00:02,000\nFirst\n\n"
        "3\n00:00:01,000 --> 00:00:03,000\nFirst again\n"
    )
    cues = parse_srt(text)
    assert [(c.start_ms, c.text) for c in cues] == [
        (1000, "First"),
        (1000, "First again"),
        (5000, "Third"),
    ]


@pytest.mark.parametrize(
    ("text", "fragment"),
    [
        ("", "no subtitles"),
        ("\n\n  \n", "no subtitles"),
        ("not a subtitle file", "missing timestamp"),
        ("1\n00:00:99,000 --> 00:01:02,000\nBad time\n", "invalid or missing timestamp"),
        ("1\n00:00:05,000 --> 00:00:02,000\nEnd before start\n", "end time must be after"),
        ("1\n00:00:01,000 --> 00:00:02,000\n\n\n2\n00:00:03,000 --> 00:00:04,000\nGood\n", "no text"),
        ("1\n00:00:01,000 --> 00:00:02,000\nNo trailing newline", None),
    ],
)
def test_valid_or_invalid_inputs(text, fragment):
    if fragment is None:
        assert len(parse_srt(text)) in (1, 2)
        return
    with pytest.raises(SrtError) as error:
        parse_srt(text)
    assert fragment in str(error.value).lower()


def test_error_messages_report_line_numbers():
    with pytest.raises(SrtError) as error:
        parse_srt("1\n00:00:01,000 --> 00:00:02,000\nFine\n\n2\nbroken line\nText\n")
    assert "Line 6" in str(error.value)


def test_decodes_legacy_single_byte_encodings():
    arabic = "مرحبا بالعالم، هذه ترجمة عربية طويلة لاختبار الترميز الصحيح. " * 20
    text = f"1\n00:00:01,000 --> 00:00:02,000\n{arabic}\n"
    cues = parse_srt_bytes(text.encode("cp1256"))
    assert cues[0].text.startswith("مرحبا بالعالم")
    latin = "1\n00:00:01,000 --> 00:00:02,000\nCafé — déjà vu\n".encode("cp1252")
    assert parse_srt_bytes(latin)[0].text.startswith("Caf")
