/** Error with a stable code, matching the Rust `AppError` shape. */
export class AppError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "AppError";
    this.code = code;
  }
}

export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) {
    return error;
  }
  if (typeof error === "object" && error !== null) {
    const candidate = error as { code?: unknown; message?: unknown };
    if (typeof candidate.message === "string") {
      return new AppError(
        typeof candidate.code === "string" ? candidate.code : "UNKNOWN_ERROR",
        candidate.message,
      );
    }
  }
  if (typeof error === "string") {
    return new AppError("UNKNOWN_ERROR", error);
  }
  return new AppError("UNKNOWN_ERROR", "An unexpected error occurred.");
}

export function errorMessage(error: unknown): string {
  return toAppError(error).message;
}
