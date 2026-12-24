import { useContext } from "react";
import { PlayerContext, type PlayerContextValue } from "../stores/PlayerContext";

export function usePlayer(): PlayerContextValue {
  const value = useContext(PlayerContext);
  if (!value) {
    throw new Error("usePlayer must be used inside PlayerProvider.");
  }
  return value;
}
