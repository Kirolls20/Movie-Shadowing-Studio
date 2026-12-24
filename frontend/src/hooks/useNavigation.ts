import { useContext } from "react";
import { NavigationContext, type NavigationValue } from "../stores/NavigationContext";

export function useNavigation(): NavigationValue {
  const value = useContext(NavigationContext);
  if (!value) {
    throw new Error("useNavigation must be used inside NavigationProvider.");
  }
  return value;
}
