import { useContext } from "react";
import { SettingsContext, type SettingsValue } from "../stores/SettingsContext";

export function useSettings(): SettingsValue {
  const value = useContext(SettingsContext);
  if (!value) {
    throw new Error("useSettings must be used inside SettingsProvider.");
  }
  return value;
}
