import { useContext } from "react";
import { LibraryContext, type LibraryValue } from "../stores/LibraryContext";

export function useLibrary(): LibraryValue {
  const value = useContext(LibraryContext);
  if (!value) {
    throw new Error("useLibrary must be used inside LibraryProvider.");
  }
  return value;
}
