// Frontend facade for movie records stored in SQLite.

import type { LibraryMovie } from "../types";
import { nativeApi } from "./native";

export const databaseService = {
  listMovies: (): Promise<LibraryMovie[]> => nativeApi.listMovies(),
  importMovie: (path: string): Promise<LibraryMovie> => nativeApi.importMovie(path),
  removeMovie: (id: number): Promise<void> => nativeApi.removeMovie(id),
};
