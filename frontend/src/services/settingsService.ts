import type { AppSettings, Diagnostics } from "../types";
import { nativeApi } from "./native";

export const settingsService = {
  get: (): Promise<AppSettings> => nativeApi.settingsGet(),
  update: (settings: AppSettings): Promise<AppSettings> => nativeApi.settingsUpdate(settings),
  diagnostics: (): Promise<Diagnostics> => nativeApi.appDiagnostics(),
};
