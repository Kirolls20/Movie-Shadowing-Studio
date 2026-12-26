"""Transparent subtitle matching and ranking.

Every point in the score comes from metadata that is actually available:
provider identifiers (IMDb id, movie hash, episode number), title similarity,
release year, video duration, release/edition tags, language, format and the
provider's own quality flags. Download count is only a small tie-breaker.

The labels describe metadata compatibility. They never guarantee that a
subtitle is in sync with a specific video file.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from difflib import SequenceMatcher

from .metadata import extract_release_tags, normalize_title
from .providers.base import SubtitleResult

LABEL_EXCELLENT = "Excellent match"
LABEL_GOOD = "Good match"
LABEL_POSSIBLE = "Possible match"
LABEL_UNCERTAIN = "Uncertain match"

DISCLAIMER = (
    "Compatibility is estimated from available metadata. A matching title does not "
    "guarantee exact timing. Check sync after loading and use the offset controls if needed."
)


@dataclass
class MatchContext:
    language: str
    title: str
    year: int | None = None
    imdb_id: str | None = None
    media_type: str = "movie"
    season: int | None = None
    episode: int | None = None
    duration_ms: int | None = None
    release_tags: dict[str, list[str]] = field(default_factory=dict)
    moviehash: str | None = None
    prefer_hearing_impaired: bool = False


@dataclass
class MatchAssessment:
    score: int
    label: str
    recommended: bool
    reasons: list[str]
    warnings: list[str]
    release_score: int
    exact_identifier: bool
    comparison: str


def _int_or_none(value: object) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        return int(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None


def _imdb_digits(value: str | None) -> str | None:
    if not value:
        return None
    digits = "".join(ch for ch in value if ch.isdigit())
    return digits or None


def _title_ratio(left: str | None, right: str | None) -> float:
    a = normalize_title(left or "")
    b = normalize_title(right or "")
    if not a or not b:
        return 0.0
    if a == b:
        return 1.0
    if a in b or b in a:
        shorter, longer = (a, b) if len(a) <= len(b) else (b, a)
        if len(shorter) >= 3:
            return max(SequenceMatcher(None, a, b).ratio(), 0.86)
    return SequenceMatcher(None, a, b).ratio()


def _language_matches(requested: str, result: str) -> bool:
    a = (requested or "").strip().lower().replace("_", "-")
    b = (result or "").strip().lower().replace("_", "-")
    if not a or not b:
        return False
    return a == b or a.split("-")[0] == b.split("-")[0]


def assess_result(context: MatchContext, result: SubtitleResult) -> MatchAssessment:
    score = 0
    reasons: list[str] = []
    warnings: list[str] = []
    exact_identifier = False
    release_score = 0
    hard_conflict = False
    title_ratio = 0.0
    year_exact = False
    duration_match = False
    episode_match = False
    release_match = False
    edition_conflict = False
    imdb_mismatch = False
    episode_mismatch = False

    # 1. Exact identifiers first: IMDb id and provider movie hash.
    req_imdb = _imdb_digits(context.imdb_id)
    res_imdb = _imdb_digits(result.imdb_id)
    if req_imdb and res_imdb:
        if req_imdb == res_imdb:
            score += 40
            exact_identifier = True
            reasons.append(f"IMDb ID matches (tt{req_imdb})")
        else:
            score -= 35
            imdb_mismatch = True
            hard_conflict = True
            warnings.append(f"IMDb ID differs (result tt{res_imdb}, movie tt{req_imdb})")
    if context.moviehash and result.moviehash_match:
        score += 35
        exact_identifier = True
        reasons.append("Provider matches the exact video file hash")

    # 2. Episode identity for TV shows.
    if context.media_type == "episode" and context.season is not None and context.episode is not None:
        res_season = _int_or_none(result.season)
        res_episode = _int_or_none(result.episode)
        if res_season is not None and res_episode is not None:
            if res_season == context.season and res_episode == context.episode:
                score += 25
                episode_match = True
                reasons.append(f"Season {context.season} episode {context.episode} matches")
            else:
                score -= 30
                episode_mismatch = True
                hard_conflict = True
                warnings.append(
                    f"Different episode (result S{res_season:02d}E{res_episode:02d}, "
                    f"wanted S{context.season:02d}E{context.episode:02d})"
                )
        else:
            score -= 5
            warnings.append("Episode number is not listed in the result")

    # 3. Title similarity.
    result_title = result.feature_title or result.release_name
    title_ratio = _title_ratio(context.title, result_title)
    if title_ratio >= 0.9:
        score += 20
        reasons.append("Title matches closely")
    elif title_ratio >= 0.7:
        score += 12
        reasons.append(f"Title is a close match ({round(title_ratio * 100)}%)")
    elif title_ratio >= 0.45:
        score += 6
        reasons.append(f"Title is a partial match ({round(title_ratio * 100)}%)")
    elif context.title.strip():
        score -= 15
        warnings.append(f"Title differs (result: {result.feature_title or result.release_name})")

    # 4. Release year.
    if context.year is not None and result.year is not None:
        diff = abs(context.year - result.year)
        if diff == 0:
            score += 15
            year_exact = True
            reasons.append(f"Release year matches ({context.year})")
        elif diff == 1:
            score += 7
            reasons.append(f"Release year is close (result {result.year}, movie {context.year})")
        else:
            score -= 15
            hard_conflict = True
            warnings.append(f"Year differs (result {result.year}, movie {context.year})")

    # 5. Duration compatibility.
    if context.duration_ms and result.duration_ms and context.duration_ms > 60_000:
        delta_ratio = abs(context.duration_ms - result.duration_ms) / context.duration_ms
        if delta_ratio <= 0.02:
            score += 15
            duration_match = True
            reasons.append("Subtitle duration is compatible with the video")
        elif delta_ratio <= 0.05:
            score += 8
            duration_match = True
            reasons.append("Subtitle duration is close to the video")
        elif delta_ratio > 0.10:
            score -= 10
            warnings.append(
                f"Duration differs (result {round(result.duration_ms / 60000)} min, "
                f"video {round(context.duration_ms / 60000)} min)"
            )
    elif context.duration_ms and not result.duration_ms:
        warnings.append("Provider did not report a duration for this subtitle")

    # 6. Release and edition compatibility from tags in the names.
    video_tags = context.release_tags or extract_release_tags(context.title)
    result_tags = extract_release_tags(result.release_name, result.file_name)

    def compare_tag(kind: str, label: str, match_points: int, conflict_penalty: int, hard: bool = False) -> None:
        nonlocal score, release_score, release_match, edition_conflict, hard_conflict
        wanted = video_tags.get(kind) or []
        found = result_tags.get(kind) or []
        if not wanted or not found:
            return
        common = [tag for tag in wanted if tag in found]
        if common:
            score += match_points
            release_score += match_points
            release_match = True
            reasons.append(f"{label} matches ({', '.join(common)})")
        else:
            score -= conflict_penalty
            if hard:
                edition_conflict = True
                hard_conflict = True
            warnings.append(f"{label} differs (result: {', '.join(found)}; video: {', '.join(wanted)})")

    compare_tag("resolution", "Resolution", 6, 5)
    compare_tag("source", "Release source", 5, 4)
    compare_tag("edition", "Edition", 7, 12, hard=True)

    # 7. Language.
    if _language_matches(context.language, result.language):
        score += 10
        reasons.append("Subtitle language matches")
    else:
        score -= 20
        warnings.append(f"Subtitle language is {result.language}, not {context.language}")

    # 8. Format suitability.
    if result.format == "srt":
        score += 4
    else:
        warnings.append(f"{result.format.upper()} subtitles load in the player but are not parsed into study sentences")

    # 9. Hearing-impaired preference.
    if context.prefer_hearing_impaired:
        if result.hearing_impaired:
            score += 4
            reasons.append("Hearing-impaired subtitles, as preferred")
    # 10. Machine translation is a quality warning.
    if result.machine_translated:
        score -= 6
        warnings.append("Machine-translated subtitle")

    # 11. Download count: small tie-breaker only (never outweighs identifiers).
    if result.download_count and result.download_count > 0:
        score += min(5.0, math.log10(1 + result.download_count) * 1.5)

    # Provider score metadata (only when the provider returns a real rating).
    if result.rating is not None and 0 < result.rating <= 10:
        score += min(3.0, result.rating / 5.0)
        reasons.append(f"Provider rating {result.rating:g}/10")

    final_score = int(round(max(0, min(100, score))))

    # Labels describe metadata compatibility only.
    strong_identifier = (exact_identifier and not hard_conflict) or (
        context.media_type == "episode" and episode_match and not hard_conflict
    )
    if (
        final_score >= 78
        and not hard_conflict
        and (
            strong_identifier
            or (title_ratio >= 0.9 and year_exact and (duration_match or release_match or episode_match))
        )
    ):
        label = LABEL_EXCELLENT
    elif (
        final_score >= 55
        and not hard_conflict
        and not imdb_mismatch
        and not episode_mismatch
        and (title_ratio >= 0.7 or strong_identifier)
    ):
        label = LABEL_GOOD
    elif final_score >= 32 and not (imdb_mismatch or episode_mismatch or edition_conflict):
        label = LABEL_POSSIBLE
    else:
        label = LABEL_UNCERTAIN

    if label == LABEL_UNCERTAIN and not warnings:
        warnings.append("Not enough metadata to judge release compatibility")
    if label == LABEL_POSSIBLE and not warnings:
        warnings.append("Edition or release version compatibility is uncertain")
    if label in (LABEL_GOOD, LABEL_POSSIBLE) and not exact_identifier and not duration_match:
        warnings.append("Exact edition and timing were not confirmed by identifiers or duration")
    if label == LABEL_EXCELLENT and not (exact_identifier or duration_match):
        warnings.append("No duration or file identifier was available to confirm timing")

    comparison = "exact" if (exact_identifier and not hard_conflict) else (
        "strong" if label in (LABEL_EXCELLENT, LABEL_GOOD) else (
            "possible" if label == LABEL_POSSIBLE else "uncertain"
        )
    )
    return MatchAssessment(
        score=final_score,
        label=label,
        recommended=False,
        reasons=reasons,
        warnings=warnings,
        release_score=release_score,
        exact_identifier=exact_identifier,
        comparison=comparison,
    )


def rank_results(context: MatchContext, results: list[SubtitleResult]) -> list[dict]:
    """Scores and sorts provider results. Marks one recommended result at most."""
    enriched: list[dict] = []
    for result in results:
        assessment = assess_result(context, result)
        item = result.to_dict()
        item["languageName"] = item.get("language")
        item["match"] = {
            "label": assessment.label,
            "score": assessment.score,
            "recommended": False,
            "reasons": assessment.reasons,
            "warnings": assessment.warnings,
            "releaseScore": assessment.release_score,
            "exactIdentifier": assessment.exact_identifier,
            "comparison": assessment.comparison,
        }
        enriched.append(item)
    enriched.sort(
        key=lambda item: (
            -int(item["match"]["score"]),
            -(int(item.get("downloadCount") or 0)),
            str(item.get("releaseName") or ""),
        )
    )
    if enriched:
        top = enriched[0]
        if top["match"]["label"] in (LABEL_EXCELLENT, LABEL_GOOD) and not top["match"]["warnings"]:
            top["match"]["recommended"] = True
        elif top["match"]["label"] in (LABEL_EXCELLENT, LABEL_GOOD):
            # Recommended only when no serious warning (exact identifier or compatible release).
            serious = [
                w
                for w in top["match"]["warnings"]
                if any(word in w.lower() for word in ("differs", "different episode", "not listed", "machine"))
            ]
            if not serious:
                top["match"]["recommended"] = True
    return enriched


def sort_results(results: list[dict], sort_by: str) -> list[dict]:
    if sort_by == "language":
        return sorted(results, key=lambda item: (str(item.get("language") or ""), -int(item["match"]["score"])))
    if sort_by == "compatibility":
        return sorted(
            results,
            key=lambda item: (
                -int(item["match"]["releaseScore"]),
                -int(item["match"]["score"]),
                -(int(item.get("downloadCount") or 0)),
            ),
        )
    if sort_by == "downloads":
        return sorted(
            results,
            key=lambda item: (
                -(int(item.get("downloadCount") or 0)),
                -int(item["match"]["score"]),
            ),
        )
    return results
