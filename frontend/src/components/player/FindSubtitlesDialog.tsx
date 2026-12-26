import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Download,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SubtitleStudyApi } from "../../hooks/useSubtitleStudy";
import { subtitleService } from "../../services/subtitleService";
import { videoPlayerService } from "../../services/videoPlayerService";
import type {
  MovieMetadata,
  SubtitleLanguage,
  SubtitleSearchResponse,
  SubtitleSearchResult,
  SubtitleSetup,
  SubtitleSort,
} from "../../types";
import { cn } from "../../utils/cn";
import { formatTime } from "../../utils/format";

function errorText(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}

function matchBadgeClass(label: string): string {
  if (label.startsWith("Excellent")) return "border-success/30 bg-success/15 text-success";
  if (label.startsWith("Good")) return "border-accent/30 bg-accent-soft text-accent";
  if (label.startsWith("Possible")) return "border-amber-400/30 bg-amber-400/10 text-amber-300";
  return "border-danger/30 bg-danger/10 text-danger";
}

function formatCount(value: number | null): string {
  if (value == null) return "—";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(value);
}

function sortResults(results: SubtitleSearchResult[], sortBy: SubtitleSort): SubtitleSearchResult[] {
  const copy = [...results];
  switch (sortBy) {
    case "language":
      copy.sort(
        (a, b) =>
          (a.languageName ?? a.language).localeCompare(b.languageName ?? b.language) ||
          b.match.score - a.match.score,
      );
      break;
    case "compatibility":
      copy.sort(
        (a, b) =>
          b.match.releaseScore - a.match.releaseScore ||
          b.match.score - a.match.score ||
          (b.downloadCount ?? 0) - (a.downloadCount ?? 0),
      );
      break;
    case "downloads":
      copy.sort(
        (a, b) => (b.downloadCount ?? 0) - (a.downloadCount ?? 0) || b.match.score - a.match.score,
      );
      break;
    default:
      break;
  }
  return copy;
}

function LanguagePicker({
  languages,
  value,
  onChange,
  disabled,
}: {
  languages: SubtitleLanguage[];
  value: string;
  onChange: (code: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  const selected = languages.find((item) => item.code === value) ?? null;
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return languages;
    return languages.filter(
      (item) =>
        item.code.toLowerCase().includes(needle) ||
        item.name.toLowerCase().includes(needle) ||
        item.nativeName.toLowerCase().includes(needle),
    );
  }, [languages, query]);
  const common = filtered.filter((item) => item.common);
  const others = filtered.filter((item) => !item.common);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label="Subtitle language"
        className="flex h-9 min-w-[210px] items-center justify-between gap-2 rounded-lg border border-border bg-panel-2 px-3 text-sm text-text outline-none hover:border-border-strong focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
      >
        <span className="truncate">
          {selected ? (
            <>
              <span className="font-medium">{selected.nativeName}</span>
              <span className="ml-1.5 text-xs text-muted">
                {selected.name !== selected.nativeName ? `${selected.name} · ` : ""}
                {selected.code}
              </span>
            </>
          ) : (
            <span className="text-muted">Choose a language</span>
          )}
        </span>
        <ChevronDown size={15} className="shrink-0 text-muted" />
      </button>
      {open && (
        <div className="absolute left-0 top-full z-30 mt-1 w-[320px] rounded-xl border border-border bg-panel p-2 shadow-2xl">
          <div className="flex items-center gap-1.5 rounded-lg border border-border bg-panel-2 px-2">
            <Search size={13} className="shrink-0 text-muted" />
            <input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search languages (English, Español, 日本語…)"
              className="h-8 min-w-0 flex-1 bg-transparent text-xs text-text outline-none placeholder:text-faint"
              aria-label="Search languages"
            />
          </div>
          <div className="mt-1.5 max-h-64 overflow-y-auto">
            {filtered.length === 0 && (
              <p className="px-2 py-3 text-xs text-muted">No language matches.</p>
            )}
            {!query.trim() && common.length > 0 && (
              <p className="px-2 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-wide text-faint">
                Common languages
              </p>
            )}
            {(query.trim() ? filtered : common).map((item) => {
              const active = item.code === value;
              return (
                <button
                  key={item.code}
                  type="button"
                  onClick={() => {
                    onChange(item.code);
                    setOpen(false);
                    setQuery("");
                  }}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs",
                    active ? "bg-accent-soft text-accent" : "text-text hover:bg-panel-2",
                  )}
                >
                  <span className="min-w-0 truncate">
                    <span className="font-medium">{item.nativeName}</span>
                    {item.name !== item.nativeName && (
                      <span className="ml-1.5 text-muted">{item.name}</span>
                    )}
                  </span>
                  <span className="flex shrink-0 items-center gap-1 text-[10px] text-faint">
                    {item.code}
                    {active && <Check size={12} />}
                  </span>
                </button>
              );
            })}
            {!query.trim() && others.length > 0 && (
              <p className="px-2 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wide text-faint">
                All languages
              </p>
            )}
            {!query.trim() &&
              others.map((item) => {
                const active = item.code === value;
                return (
                  <button
                    key={item.code}
                    type="button"
                    onClick={() => {
                      onChange(item.code);
                      setOpen(false);
                      setQuery("");
                    }}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs",
                      active ? "bg-accent-soft text-accent" : "text-text hover:bg-panel-2",
                    )}
                  >
                    <span className="min-w-0 truncate">
                      <span className="font-medium">{item.nativeName}</span>
                      {item.name !== item.nativeName && (
                        <span className="ml-1.5 text-muted">{item.name}</span>
                      )}
                    </span>
                    <span className="flex shrink-0 items-center gap-1 text-[10px] text-faint">
                      {item.code}
                      {active && <Check size={12} />}
                    </span>
                  </button>
                );
              })}
          </div>
        </div>
      )}
    </div>
  );
}

function ResultCard({
  result,
  selected,
  onSelect,
  languageNames,
}: {
  result: SubtitleSearchResult;
  selected: boolean;
  onSelect: () => void;
  languageNames: Map<string, string>;
}) {
  const native = languageNames.get(result.language) ?? result.languageName ?? result.language;
  const recommended = result.match.recommended;
  const recommendationReason =
    result.match.reasons.length > 0
      ? result.match.reasons.slice(0, 2).join("; ")
      : result.match.label;
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect();
        }
      }}
      className={cn(
        "cursor-pointer rounded-xl border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
        selected ? "border-accent bg-accent-soft/50" : "border-border bg-panel-2/40 hover:border-border-strong hover:bg-panel-2/70",
      )}
    >
      <div className="flex items-start gap-2.5">
        <span
          className={cn(
            "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border",
            selected ? "border-accent bg-accent text-app" : "border-border-strong",
          )}
          aria-hidden="true"
        >
          {selected && <Check size={11} />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="break-all text-sm font-medium text-text">{result.releaseName}</span>
            {recommended && (
              <span className="rounded-full border border-success/40 bg-success/15 px-2 py-0.5 text-[10px] font-semibold text-success">
                Recommended
              </span>
            )}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className={cn("rounded border px-1.5 py-0.5 font-medium", matchBadgeClass(result.match.label))}>
              {result.match.label} · {result.match.score}/100
            </span>
            <span className="rounded border border-border bg-panel px-1.5 py-0.5 text-muted">
              {native} ({result.language})
            </span>
            <span className="rounded border border-border bg-panel px-1.5 py-0.5 text-muted">
              {result.provider}
            </span>
            <span className="rounded border border-border bg-panel px-1.5 py-0.5 uppercase text-muted">
              {result.format}
            </span>
            {result.hearingImpaired && (
              <span className="rounded border border-border bg-panel px-1.5 py-0.5 text-muted">
                Hearing impaired
              </span>
            )}
            {result.machineTranslated && (
              <span className="rounded border border-amber-400/30 bg-amber-400/10 px-1.5 py-0.5 text-amber-300">
                Machine translated
              </span>
            )}
            {result.moviehashMatch && (
              <span className="rounded border border-success/30 bg-success/10 px-1.5 py-0.5 text-success">
                File hash matches
              </span>
            )}
            {result.year != null && (
              <span className="rounded border border-border bg-panel px-1.5 py-0.5 text-muted">
                {result.year}
              </span>
            )}
            {result.season != null && result.episode != null && (
              <span className="rounded border border-border bg-panel px-1.5 py-0.5 text-muted">
                S{String(result.season).padStart(2, "0")}E{String(result.episode).padStart(2, "0")}
              </span>
            )}
            {result.imdbId && (
              <span className="rounded border border-border bg-panel px-1.5 py-0.5 font-mono text-muted">
                {result.imdbId}
              </span>
            )}
          </div>
          <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-muted">
            <span>Downloads: {formatCount(result.downloadCount)}</span>
            {result.rating != null && <span>Rating: {result.rating}/10</span>}
            {result.featureTitle && <span>Title: {result.featureTitle}</span>}
            {result.episodeTitle && <span>Episode: {result.episodeTitle}</span>}
            {result.durationMs != null && <span>Duration: {formatTime(result.durationMs)}</span>}
            {result.uploadDate && <span>Uploaded: {result.uploadDate.slice(0, 10)}</span>}
          </div>
          {recommended && (
            <p className="mt-2 rounded-md border border-success/25 bg-success/10 px-2 py-1 text-[11px] text-success">
              Recommended because: {recommendationReason}. This is a metadata match, not a guarantee of
              exact timing.
            </p>
          )}
          {result.match.reasons.length > 0 && (
            <ul className="mt-2 space-y-0.5">
              {result.match.reasons.map((reason) => (
                <li key={reason} className="flex items-start gap-1.5 text-[11px] text-text/90">
                  <CheckCircle2 size={12} className="mt-0.5 shrink-0 text-success" />
                  <span>{reason}</span>
                </li>
              ))}
            </ul>
          )}
          {result.match.warnings.length > 0 && (
            <ul className="mt-1.5 space-y-0.5">
              {result.match.warnings.map((warning) => (
                <li key={warning} className="flex items-start gap-1.5 text-[11px] text-amber-300/90">
                  <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                  <span>{warning}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

export function FindSubtitlesDialog({
  open,
  movieId,
  study,
  onClose,
}: {
  open: boolean;
  movieId: number | null;
  study: SubtitleStudyApi;
  onClose: () => void;
}) {
  const [languages, setLanguages] = useState<SubtitleLanguage[]>([]);
  const [languagesError, setLanguagesError] = useState<string | null>(null);
  const [metadata, setMetadata] = useState<MovieMetadata | null>(null);
  const [setup, setSetup] = useState<SubtitleSetup | null>(null);
  const [selectedLanguage, setSelectedLanguage] = useState("en");
  const [queryTitle, setQueryTitle] = useState("");
  const [queryYear, setQueryYear] = useState("");
  const [queryImdb, setQueryImdb] = useState("");
  const [mediaType, setMediaType] = useState<"movie" | "episode">("movie");
  const [querySeason, setQuerySeason] = useState("");
  const [queryEpisode, setQueryEpisode] = useState("");
  const [queryEdition, setQueryEdition] = useState("");
  const [preferHI, setPreferHI] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [response, setResponse] = useState<SubtitleSearchResponse | null>(null);
  const [selectedResultId, setSelectedResultId] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<SubtitleSort>("best");
  const [downloading, setDownloading] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [historyBusyId, setHistoryBusyId] = useState<number | null>(null);

  // Credential setup form (secrets are never prefilled or shown again).
  const [showSetup, setShowSetup] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [usernameInput, setUsernameInput] = useState("");
  const [passwordInput, setPasswordInput] = useState("");
  const [savingSetup, setSavingSetup] = useState(false);
  const [setupMessage, setSetupMessage] = useState<string | null>(null);
  const [setupError, setSetupError] = useState<string | null>(null);

  const loadInitial = useCallback(async () => {
    if (movieId == null) return;
    setLanguagesError(null);
    setSearchError(null);
    setActionError(null);
    setActionMessage(null);
    setResponse(null);
    setSelectedResultId(null);
    try {
      const [langs, meta, setupInfo, prefs] = await Promise.all([
        subtitleService.listLanguages(),
        subtitleService.movieMetadata(movieId),
        subtitleService.setup(),
        subtitleService.getPreferences(),
      ]);
      setLanguages(langs);
      setMetadata(meta);
      setQueryTitle(meta.suggestedTitle || meta.title || "");
      setQueryYear(meta.year != null ? String(meta.year) : "");
      setQueryImdb(meta.imdbId ?? "");
      setMediaType(meta.mediaType === "episode" ? "episode" : "movie");
      setQuerySeason(meta.season != null ? String(meta.season) : "");
      setQueryEpisode(meta.episode != null ? String(meta.episode) : "");
      setQueryEdition(meta.editionTags.join(" "));
      setSetup(setupInfo);
      setSelectedLanguage(prefs.searchLanguage || "en");
      setPreferHI(prefs.preferHearingImpaired);
      const provider = setupInfo.providers.find((p) => p.provider === setupInfo.defaultProvider);
      setShowSetup(!provider?.configured);
    } catch (caught) {
      setLanguagesError(errorText(caught));
    }
  }, [movieId]);

  useEffect(() => {
    if (!open) return;
    setApiKeyInput("");
    setUsernameInput("");
    setPasswordInput("");
    setSetupMessage(null);
    setSetupError(null);
    void loadInitial();
  }, [open, loadInitial]);

  // The MPV surface is a native window above the WebView, so it must be
  // hidden while this dialog covers the video area.
  useEffect(() => {
    if (!open) return;
    void videoPlayerService.setSurfaceVisible(false).catch(() => undefined);
    return () => {
      void videoPlayerService.setSurfaceVisible(true).catch(() => undefined);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  const languageNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of languages) map.set(item.code.toLowerCase(), item.nativeName);
    return map;
  }, [languages]);

  const providerStatus = useMemo(() => {
    if (!setup) return null;
    return setup.providers.find((p) => p.provider === setup.defaultProvider) ?? setup.providers[0] ?? null;
  }, [setup]);

  const sortedResults = useMemo(
    () => (response ? sortResults(response.results, sortBy) : []),
    [response, sortBy],
  );
  const selectedResult = useMemo(
    () => response?.results.find((item) => item.id === selectedResultId) ?? null,
    [response, selectedResultId],
  );

  const changeLanguage = async (code: string) => {
    setSelectedLanguage(code);
    const next = { searchLanguage: code, preferHearingImpaired: preferHI };
    try {
      await subtitleService.savePreferences(next);
    } catch {
      // Remembering the language is best-effort; the choice still applies now.
    }
  };

  const togglePreferHI = async (checked: boolean) => {
    setPreferHI(checked);
    const next = { searchLanguage: selectedLanguage, preferHearingImpaired: checked };
    try {
      await subtitleService.savePreferences(next);
    } catch {
      // Best-effort persistence.
    }
  };

  const saveSetup = async () => {
    setSavingSetup(true);
    setSetupError(null);
    setSetupMessage(null);
    try {
      const payload: {
        opensubtitlesApiKey?: string;
        opensubtitlesUsername?: string;
        opensubtitlesPassword?: string;
      } = {};
      if (apiKeyInput.trim()) payload.opensubtitlesApiKey = apiKeyInput.trim();
      if (usernameInput.trim()) payload.opensubtitlesUsername = usernameInput.trim();
      if (passwordInput) payload.opensubtitlesPassword = passwordInput;
      if (Object.keys(payload).length === 0) {
        setSetupError("Enter an API key (and optionally your username and password) to save.");
        return;
      }
      const updated = await subtitleService.saveCredentials(payload);
      setSetup(updated);
      setApiKeyInput("");
      setUsernameInput("");
      setPasswordInput("");
      setSetupMessage(
        updated.providers[0]?.configured
          ? "OpenSubtitles settings saved securely for this Windows user."
          : "No API key is saved yet.",
      );
    } catch (caught) {
      setSetupError(errorText(caught));
    } finally {
      setSavingSetup(false);
    }
  };

  const clearSetup = async () => {
    if (!window.confirm("Remove the saved OpenSubtitles API key and account credentials from this computer?")) {
      return;
    }
    setSavingSetup(true);
    setSetupError(null);
    setSetupMessage(null);
    try {
      const updated = await subtitleService.clearCredentials();
      setSetup(updated);
      setSetupMessage("Saved provider credentials were removed.");
    } catch (caught) {
      setSetupError(errorText(caught));
    } finally {
      setSavingSetup(false);
    }
  };

  const runSearch = async () => {
    if (movieId == null) return;
    if (!selectedLanguage) {
      setSearchError("Choose a subtitle language before searching.");
      return;
    }
    if (providerStatus && !providerStatus.configured) {
      setSearchError(
        "OpenSubtitles is not configured. Add your API key in the setup panel first. No search was sent.",
      );
      setShowSetup(true);
      return;
    }
    setSearching(true);
    setSearchError(null);
    setActionError(null);
    setActionMessage(null);
    setResponse(null);
    setSelectedResultId(null);
    try {
      await subtitleService
        .savePreferences({ searchLanguage: selectedLanguage, preferHearingImpaired: preferHI })
        .catch(() => undefined);
      const yearValue = queryYear.trim() ? Number(queryYear.trim()) : null;
      const result = await subtitleService.searchSubtitles({
        movieId,
        language: selectedLanguage,
        title: queryTitle.trim() || undefined,
        year: yearValue != null && Number.isFinite(yearValue) ? yearValue : null,
        imdbId: queryImdb.trim() || undefined,
        mediaType,
        season: mediaType === "episode" && querySeason.trim() ? Number(querySeason.trim()) : null,
        episode: mediaType === "episode" && queryEpisode.trim() ? Number(queryEpisode.trim()) : null,
        edition: queryEdition.trim() || undefined,
        durationMs: metadata?.durationMs ?? null,
        preferHearingImpaired: preferHI,
        sortBy: "best",
      });
      setResponse(result);
      setSortBy("best");
      if (result.results.length === 0) {
        setSearchError(
          `No ${result.languageName} subtitles were found for this title. Try another language or edit the title.`,
        );
      }
    } catch (caught) {
      setSearchError(errorText(caught));
    } finally {
      setSearching(false);
    }
  };

  const downloadSelected = async () => {
    if (!response || !selectedResult) return;
    setDownloading(true);
    setActionError(null);
    setActionMessage(null);
    try {
      setActionMessage("Downloading and validating the subtitle…");
      const payload = await subtitleService.downloadSubtitle(response.searchId, selectedResult.id);
      setActionMessage("Loading the subtitle into the player…");
      await study.loadDownloadedFile(payload.file, payload);
      setActionMessage(
        payload.alreadyDownloaded
          ? "This subtitle was already downloaded. It is now loaded in the player."
          : "Subtitle downloaded, validated and loaded into the player.",
      );
    } catch (caught) {
      setActionError(errorText(caught));
      setActionMessage(null);
    } finally {
      setDownloading(false);
    }
  };

  const useHistoryFile = async (fileId: number) => {
    setHistoryBusyId(fileId);
    setActionError(null);
    setActionMessage(null);
    try {
      await study.selectFile(fileId);
      setActionMessage("Subtitle loaded in the player.");
    } catch (caught) {
      setActionError(errorText(caught));
    } finally {
      setHistoryBusyId(null);
    }
  };

  const redownloadFile = async (fileId: number) => {
    setHistoryBusyId(fileId);
    setActionError(null);
    setActionMessage(null);
    try {
      await study.redownload(fileId);
      setActionMessage("Subtitle downloaded again, validated and loaded in the player.");
    } catch (caught) {
      setActionError(errorText(caught));
    } finally {
      setHistoryBusyId(null);
    }
  };

  const removeHistoryFile = async (fileId: number, name: string, source: string) => {
    const detail =
      source === "downloaded"
        ? "The app-managed downloaded copy will be deleted. The movie file is never changed."
        : "The entry is removed from the app. Your subtitle file stays on your computer.";
    if (!window.confirm(`Remove "${name}"?\n\n${detail}`)) return;
    setHistoryBusyId(fileId);
    setActionError(null);
    setActionMessage(null);
    try {
      await study.remove(fileId);
      setActionMessage("Subtitle entry removed.");
    } catch (caught) {
      setActionError(errorText(caught));
    } finally {
      setHistoryBusyId(null);
    }
  };

  if (!open || movieId == null) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Find Subtitles"
        className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-border bg-panel shadow-2xl"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-5 py-3.5">
          <div className="min-w-0 flex-1">
            <h2 className="text-sm font-semibold text-text">Find Subtitles</h2>
            <p className="truncate text-xs text-muted">
              {metadata ? `${metadata.fileName}${metadata.durationMs ? ` · ${formatTime(metadata.durationMs)}` : ""}` : "Loading movie details…"}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-muted hover:bg-panel-2 hover:text-text"
            aria-label="Close Find Subtitles"
          >
            <X size={17} />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {languagesError && (
            <div className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
              {languagesError}
            </div>
          )}

          {/* Provider setup */}
          <section className="rounded-xl border border-border bg-panel-2/40 p-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <ShieldCheck size={15} className={providerStatus?.configured ? "text-success" : "text-muted"} />
              <span className="text-xs font-semibold text-text">
                {providerStatus?.displayName ?? "OpenSubtitles"} provider
              </span>
              <span
                className={cn(
                  "rounded-full border px-2 py-0.5 text-[10px] font-medium",
                  providerStatus?.configured
                    ? "border-success/30 bg-success/10 text-success"
                    : "border-amber-400/30 bg-amber-400/10 text-amber-300",
                )}
              >
                {providerStatus?.configured
                  ? providerStatus.hasAccount
                    ? `Configured · signed in as ${providerStatus.username ?? "account"}`
                    : "Configured · no account saved"
                  : "Not configured"}
              </span>
              <div className="flex-1" />
              <button
                type="button"
                onClick={() => setShowSetup((value) => !value)}
                className="rounded-md border border-border px-2 py-1 text-[11px] text-muted hover:bg-panel-2 hover:text-text"
              >
                {showSetup ? "Hide setup" : "Provider setup"}
              </button>
            </div>
            {!providerStatus?.configured && !showSetup && (
              <p className="mt-2 text-xs text-amber-300/90">
                Add an OpenSubtitles API key before searching. Real search and download need this key.
              </p>
            )}
            {showSetup && (
              <div className="mt-3 space-y-2.5 border-t border-border pt-3">
                <p className="text-[11px] leading-relaxed text-muted">
                  {providerStatus?.requirements ??
                    "Create a free API consumer key at opensubtitles.com/en/consumers and enter it here."}{" "}
                  The API key and account are encrypted on this computer with Windows DPAPI and are
                  never sent to the app UI again.
                </p>
                <p className="text-[11px] text-muted">
                  Consumer keys:{" "}
                  <span className="select-all font-mono text-text">https://www.opensubtitles.com/en/consumers</span>
                </p>
                <div className="grid gap-2 sm:grid-cols-3">
                  <input
                    type="password"
                    autoComplete="off"
                    value={apiKeyInput}
                    onChange={(event) => setApiKeyInput(event.target.value)}
                    placeholder={providerStatus?.apiKeySet ? "API key saved — enter to replace" : "API key"}
                    className="h-8 rounded-md border border-border bg-panel px-2.5 text-xs text-text outline-none placeholder:text-faint focus-visible:border-accent"
                    aria-label="OpenSubtitles API key"
                  />
                  <input
                    type="text"
                    autoComplete="off"
                    value={usernameInput}
                    onChange={(event) => setUsernameInput(event.target.value)}
                    placeholder={providerStatus?.username ? `Username saved (${providerStatus.username})` : "Username (recommended)"}
                    className="h-8 rounded-md border border-border bg-panel px-2.5 text-xs text-text outline-none placeholder:text-faint focus-visible:border-accent"
                    aria-label="OpenSubtitles username"
                  />
                  <input
                    type="password"
                    autoComplete="off"
                    value={passwordInput}
                    onChange={(event) => setPasswordInput(event.target.value)}
                    placeholder={providerStatus?.hasAccount ? "Password saved — enter to replace" : "Password (recommended)"}
                    className="h-8 rounded-md border border-border bg-panel px-2.5 text-xs text-text outline-none placeholder:text-faint focus-visible:border-accent"
                    aria-label="OpenSubtitles password"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={savingSetup}
                    onClick={() => void saveSetup()}
                    className="rounded-md bg-accent px-2.5 py-1.5 text-xs font-medium text-app hover:bg-accent-hover disabled:opacity-50"
                  >
                    {savingSetup ? "Saving…" : "Save credentials"}
                  </button>
                  {providerStatus?.configured && (
                    <button
                      type="button"
                      disabled={savingSetup}
                      onClick={() => void clearSetup()}
                      className="rounded-md border border-border px-2.5 py-1.5 text-xs text-muted hover:bg-panel-2 hover:text-text disabled:opacity-50"
                    >
                      Remove saved credentials
                    </button>
                  )}
                  {setupMessage && <span className="text-[11px] text-success">{setupMessage}</span>}
                  {setupError && <span className="text-[11px] text-danger">{setupError}</span>}
                </div>
                {setup && (
                  <p className="text-[10px] text-faint">Credential storage: {setup.credentialStorage}</p>
                )}
              </div>
            )}
          </section>

          {/* Language + search metadata */}
          <section className="rounded-xl border border-border p-3.5">
            <div className="flex flex-wrap items-start gap-3">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-muted">
                  Subtitle language (chosen before search)
                </label>
                <LanguagePicker
                  languages={languages}
                  value={selectedLanguage}
                  onChange={(code) => void changeLanguage(code)}
                  disabled={searching}
                />
              </div>
              <div className="min-w-[240px] flex-1 space-y-1">
                <label className="block text-[11px] font-medium text-muted">
                  Search title (edit if metadata is uncertain)
                </label>
                <input
                  value={queryTitle}
                  onChange={(event) => setQueryTitle(event.target.value)}
                  className="h-9 w-full rounded-lg border border-border bg-panel-2 px-2.5 text-sm text-text outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent"
                  placeholder="Movie or series title"
                />
              </div>
            </div>

            {metadata && (
              <div className="mt-2.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted">
                <span>File: {metadata.fileName}</span>
                {metadata.durationMs != null && <span>Duration: {formatTime(metadata.durationMs)}</span>}
                {metadata.year != null && <span>Year: {metadata.year}</span>}
                {metadata.imdbId && <span>IMDb: {metadata.imdbId}</span>}
                {metadata.moviehash && <span>File hash: {metadata.moviehash}</span>}
                {Object.entries(metadata.releaseTags ?? {}).map(([kind, values]) =>
                  values && values.length > 0 ? (
                    <span key={kind}>
                      {kind}: {values.join(", ")}
                    </span>
                  ) : null,
                )}
                {metadata.editionTags.length > 0 && (
                  <span>Edition: {metadata.editionTags.join(", ")}</span>
                )}
              </div>
            )}

            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-6">
              <label className="col-span-1 block text-[11px] text-muted">
                Type
                <select
                  value={mediaType}
                  onChange={(event) => setMediaType(event.target.value as "movie" | "episode")}
                  className="mt-1 h-8 w-full rounded-md border border-border bg-panel-2 px-2 text-xs text-text"
                >
                  <option value="movie">Movie</option>
                  <option value="episode">TV episode</option>
                </select>
              </label>
              <label className="col-span-1 block text-[11px] text-muted">
                Year
                <input
                  inputMode="numeric"
                  value={queryYear}
                  onChange={(event) => setQueryYear(event.target.value.replace(/[^0-9]/g, "").slice(0, 4))}
                  className="mt-1 h-8 w-full rounded-md border border-border bg-panel-2 px-2 text-xs text-text"
                  placeholder="2020"
                />
              </label>
              <label className="col-span-2 block text-[11px] text-muted sm:col-span-1">
                IMDb ID
                <input
                  value={queryImdb}
                  onChange={(event) => setQueryImdb(event.target.value)}
                  className="mt-1 h-8 w-full rounded-md border border-border bg-panel-2 px-2 text-xs text-text"
                  placeholder="tt1234567"
                />
              </label>
              <label className="col-span-1 block text-[11px] text-muted">
                Season
                <input
                  inputMode="numeric"
                  disabled={mediaType !== "episode"}
                  value={querySeason}
                  onChange={(event) => setQuerySeason(event.target.value.replace(/[^0-9]/g, "").slice(0, 3))}
                  className="mt-1 h-8 w-full rounded-md border border-border bg-panel-2 px-2 text-xs text-text disabled:opacity-40"
                  placeholder="1"
                />
              </label>
              <label className="col-span-1 block text-[11px] text-muted">
                Episode
                <input
                  inputMode="numeric"
                  disabled={mediaType !== "episode"}
                  value={queryEpisode}
                  onChange={(event) => setQueryEpisode(event.target.value.replace(/[^0-9]/g, "").slice(0, 4))}
                  className="mt-1 h-8 w-full rounded-md border border-border bg-panel-2 px-2 text-xs text-text disabled:opacity-40"
                  placeholder="2"
                />
              </label>
              <label className="col-span-2 block text-[11px] text-muted sm:col-span-1">
                Edition
                <input
                  value={queryEdition}
                  onChange={(event) => setQueryEdition(event.target.value)}
                  className="mt-1 h-8 w-full rounded-md border border-border bg-panel-2 px-2 text-xs text-text"
                  placeholder="Extended, etc."
                />
              </label>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={searching}
                onClick={() => void runSearch()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-sm font-medium text-app hover:bg-accent-hover disabled:opacity-50"
              >
                {searching ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />}
                {searching ? "Searching…" : "Search subtitles"}
              </button>
              <label className="inline-flex items-center gap-1.5 text-xs text-muted">
                <input
                  type="checkbox"
                  checked={preferHI}
                  onChange={(event) => void togglePreferHI(event.target.checked)}
                  className="h-3.5 w-3.5 accent-[var(--accent)]"
                />
                Prefer hearing-impaired subtitles
              </label>
              <span className="text-[11px] text-muted">
                Selected language: <span className="font-medium text-text">{selectedLanguage}</span>
              </span>
            </div>
            {searchError && (
              <p className="mt-2 rounded-md border border-danger/35 bg-danger/10 px-2.5 py-1.5 text-xs text-danger">
                {searchError}
              </p>
            )}
          </section>

          {/* Results */}
          {response && (
            <section className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-xs font-semibold text-text">
                  Results ({response.totalCount}) · {response.languageName}
                </h3>
                <div className="flex-1" />
                <label className="flex items-center gap-1.5 text-[11px] text-muted">
                  Sort by
                  <select
                    value={sortBy}
                    onChange={(event) => setSortBy(event.target.value as SubtitleSort)}
                    className="h-8 rounded-md border border-border bg-panel-2 px-2 text-xs text-text"
                    aria-label="Sort search results"
                  >
                    <option value="best">Best match</option>
                    <option value="language">Language</option>
                    <option value="compatibility">Release compatibility</option>
                    <option value="downloads">Download count</option>
                  </select>
                </label>
              </div>
              <p className="rounded-md border border-border bg-panel-2/40 px-2.5 py-1.5 text-[11px] leading-relaxed text-muted">
                {response.disclaimer}
              </p>
              {sortedResults.length > 0 && (
                <div className="space-y-2">
                  {sortedResults.map((result) => (
                    <ResultCard
                      key={result.id}
                      result={result}
                      selected={result.id === selectedResultId}
                      onSelect={() => setSelectedResultId(result.id)}
                      languageNames={languageNames}
                    />
                  ))}
                </div>
              )}
              {sortedResults.length > 0 && (
                <div className="sticky bottom-0 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-panel/95 px-3 py-2.5 shadow-lg">
                  <div className="min-w-0 flex-1 text-xs text-muted">
                    {selectedResult ? (
                      <>
                        Selected:{" "}
                        <span className="font-medium text-text">{selectedResult.releaseName}</span>{" "}
                        <span className="text-faint">({selectedResult.match.label})</span>
                      </>
                    ) : (
                      "Choose a result above, then download it."
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={!selectedResult || downloading}
                    onClick={() => void downloadSelected()}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-sm font-medium text-app hover:bg-accent-hover disabled:opacity-40"
                  >
                    {downloading ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />}
                    {downloading ? "Downloading…" : "Download & load selected"}
                  </button>
                </div>
              )}
            </section>
          )}

          {(actionMessage || actionError) && (
            <div
              className={cn(
                "rounded-lg border px-3 py-2 text-xs",
                actionError
                  ? "border-danger/40 bg-danger/10 text-danger"
                  : "border-success/35 bg-success/10 text-success",
              )}
            >
              {actionError ?? actionMessage}
            </div>
          )}

          {/* Downloaded / imported subtitles for this movie */}
          <section className="space-y-2 rounded-xl border border-border p-3.5">
            <div className="flex items-center gap-2">
              <h3 className="text-xs font-semibold text-text">Your subtitles for this movie</h3>
              <span className="text-[11px] text-muted">{study.files.length} saved</span>
            </div>
            {study.files.length === 0 && (
              <p className="text-xs text-muted">
                No external subtitle files are saved for this movie yet. Embedded tracks are managed by
                the player's subtitle selector; downloaded or imported files appear here.
              </p>
            )}
            <div className="space-y-2">
              {study.files.map((file) => {
                const busy = historyBusyId === file.id;
                return (
                  <div
                    key={file.id}
                    className={cn(
                      "rounded-lg border p-2.5",
                      file.selected ? "border-accent/50 bg-accent-soft/30" : "border-border bg-panel-2/30",
                    )}
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-medium text-text">
                        {file.language ? `${file.language.toUpperCase()} · ` : ""}
                        {file.releaseName ?? file.fileName}
                      </span>
                      {file.selected && (
                        <span className="rounded-full border border-accent/40 bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium text-accent">
                          Selected
                        </span>
                      )}
                      <span className="rounded border border-border bg-panel px-1.5 py-0.5 text-[10px] text-muted">
                        {file.source === "downloaded" ? "Downloaded" : "Imported"}
                      </span>
                      {file.provider && (
                        <span className="rounded border border-border bg-panel px-1.5 py-0.5 text-[10px] text-muted">
                          {file.provider}
                        </span>
                      )}
                      <span className="rounded border border-border bg-panel px-1.5 py-0.5 text-[10px] uppercase text-muted">
                        {file.format}
                      </span>
                      {!file.fileExists && (
                        <span className="rounded border border-danger/40 bg-danger/10 px-1.5 py-0.5 text-[10px] text-danger">
                          File missing
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted">
                      {file.downloadedAt && (
                        <span>Downloaded {new Date(file.downloadedAt).toLocaleDateString()}</span>
                      )}
                      <span>Offset {(file.offsetMs / 1000).toFixed(2)}s</span>
                      <span className="max-w-full truncate font-mono text-[10px]" title={file.filePath}>
                        {file.filePath}
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        disabled={busy || file.selected || !file.fileExists}
                        onClick={() => void useHistoryFile(file.id)}
                        className="rounded-md border border-border px-2 py-1 text-[11px] text-text hover:bg-panel-2 disabled:opacity-40"
                        title={!file.fileExists ? "The file is missing from disk" : "Load this subtitle in the player"}
                      >
                        Use
                      </button>
                      {file.source === "downloaded" && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void redownloadFile(file.id)}
                          className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] text-text hover:bg-panel-2 disabled:opacity-40"
                        >
                          {busy ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />}
                          {file.fileExists ? "Download again" : "Re-download missing"}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void removeHistoryFile(file.id, file.releaseName ?? file.fileName, file.source)}
                        className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] text-muted hover:border-danger/40 hover:text-danger disabled:opacity-40"
                      >
                        <Trash2 size={11} />
                        Remove
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-border px-3 py-1.5 text-xs text-text hover:bg-panel-2"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
