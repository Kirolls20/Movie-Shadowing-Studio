import { Volume1, Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, type CSSProperties } from "react";
import { IconButton } from "../common/IconButton";

interface VolumeControlProps {
  volume: number;
  disabled?: boolean;
  onVolume: (volume: number) => void;
}

export function VolumeControl({ volume, disabled, onVolume }: VolumeControlProps) {
  const lastAudible = useRef(80);
  useEffect(() => {
    if (volume > 0) {
      lastAudible.current = volume;
    }
  }, [volume]);

  const muted = volume <= 0;
  const Icon = muted ? VolumeX : volume < 50 ? Volume1 : Volume2;
  const rounded = Math.round(volume);

  return (
    <div className="flex items-center gap-0.5">
      <IconButton
        label={muted ? "Unmute" : "Mute"}
        onClick={() => onVolume(muted ? lastAudible.current || 80 : 0)}
        disabled={disabled}
      >
        <Icon size={18} />
      </IconButton>
      <input
        type="range"
        aria-label="Volume"
        className="mss-slider w-20"
        min={0}
        max={100}
        step={1}
        value={rounded}
        disabled={disabled}
        style={
          {
            "--slider-track": `linear-gradient(to right, var(--accent) ${rounded}%, var(--border-strong) ${rounded}%)`,
          } as CSSProperties
        }
        onChange={(event) => onVolume(Number(event.target.value))}
      />
    </div>
  );
}
