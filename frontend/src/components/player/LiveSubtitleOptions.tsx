import { usePlayer } from "../../hooks/usePlayer";
import { useSettings } from "../../hooks/useSettings";
import { cn } from "../../utils/cn";
import { isLiveOn, LIVE_LANGUAGES, liveStatusText } from "../../utils/liveSubtitles";

/** Status, language and quality of live subtitles, for both player modes. */
export function LiveSubtitleOptions({ variant }: { variant: "cinema" | "app" }) {
  const { state, setLiveSubtitles } = usePlayer();
  const { settings, updateSettings } = useSettings();
  if (!settings) return null;
  const { live } = state;

  // Changed options apply from the current position; playback continues.
  const change = async (patch: Parameters<typeof updateSettings>[0]) => {
    await updateSettings(patch);
    if (isLiveOn(live)) await setLiveSubtitles(true);
  };

  const cinema = variant === "cinema";
  const selectClass = cn(
    "h-8 rounded-lg border px-2 text-xs outline-none",
    cinema
      ? "w-full border-white/12 bg-white/[0.04] text-white focus:border-white/30"
      : "border-border bg-panel-2 text-text focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent",
  );
  const optionClass = cinema ? "bg-[#14171d] text-white" : undefined;
  const labelClass = cn("text-[11px]", cinema ? "mb-1.5 block text-white/65" : "text-muted");
  const failed = live.state === "error";

  return (
    <div className={cinema ? "space-y-3" : "flex flex-wrap items-center gap-x-4 gap-y-2"}>
      <p
        role={failed ? "alert" : "status"}
        className={cn(
          "text-[11px]",
          cinema
            ? failed
              ? "rounded-lg border border-red-400/25 bg-red-400/10 px-2.5 py-1.5 text-red-200/90"
              : "px-1 text-white/55"
            : cn("min-w-0 flex-1", failed ? "text-danger" : "text-muted"),
        )}
      >
        {liveStatusText(live, settings.liveSubtitleQuality)}
      </p>
      <div className={cinema ? "grid gap-3 md:grid-cols-2" : "flex items-center gap-4"}>
        <label className={cinema ? "block" : "flex items-center gap-1.5"}>
          <span className={labelClass}>Language spoken in the movie</span>
          <select
            value={settings.liveSubtitleLanguage}
            onChange={(event) => void change({ liveSubtitleLanguage: event.target.value })}
            className={selectClass}
          >
            <option value="auto" className={optionClass}>
              Detect automatically
            </option>
            {LIVE_LANGUAGES.map(({ code, name }) => (
              <option key={code} value={code} className={optionClass}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className={cinema ? "block" : "flex items-center gap-1.5"}>
          <span className={labelClass}>Quality</span>
          <select
            value={settings.liveSubtitleQuality}
            onChange={(event) =>
              void change({ liveSubtitleQuality: event.target.value as "accurate" | "fast" })
            }
            className={selectClass}
          >
            <option value="accurate" className={optionClass}>
              Accurate
            </option>
            <option value="fast" className={optionClass}>
              Fast, uses less memory
            </option>
          </select>
        </label>
      </div>
    </div>
  );
}
