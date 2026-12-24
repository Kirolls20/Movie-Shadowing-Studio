// Movie import through the native Windows file picker.

import type { LibraryMovie } from "../types";
import { databaseService } from "./databaseService";
import { nativeApi } from "./native";

export const mediaService = {
  /** Opens the Windows file picker. Returns null when the user cancels. */
  pickFile: (): Promise<string | null> => nativeApi.pickMovieFile(),

  /** Imports a known local path into the library. */
  importMovie: (path: string): Promise<LibraryMovie> => databaseService.importMovie(path),

  /** File picker + import. Returns null when the user cancels. */
  async importWithDialog(): Promise<LibraryMovie | null> {
    const path = await nativeApi.pickMovieFile();
    if (!path) {
      return null;
    }
    return databaseService.importMovie(path);
  },
};
