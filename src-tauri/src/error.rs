use serde::Serialize;
use std::fmt;

/// Structured application error. It is serialized to the frontend as
/// `{ code, message }` so the UI can show clean messages and tests can assert
/// on stable error codes.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct AppError {
    pub code: String,
    pub message: String,
}

impl AppError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
        }
    }

    pub fn file_not_found(message: impl Into<String>) -> Self {
        Self::new("FILE_NOT_FOUND", message)
    }

    pub fn invalid_path(message: impl Into<String>) -> Self {
        Self::new("INVALID_PATH", message)
    }

    pub fn not_a_file(message: impl Into<String>) -> Self {
        Self::new("NOT_A_FILE", message)
    }

    pub fn unsupported_format(message: impl Into<String>) -> Self {
        Self::new("UNSUPPORTED_FORMAT", message)
    }

    pub fn movie_not_found(id: i64) -> Self {
        Self::new("MOVIE_NOT_FOUND", format!("Movie {id} is not in the library."))
    }

    pub fn database(message: impl Into<String>) -> Self {
        Self::new("DATABASE_ERROR", message)
    }

    pub fn settings(message: impl Into<String>) -> Self {
        Self::new("SETTINGS_ERROR", message)
    }

    pub fn mpv_not_found(message: impl Into<String>) -> Self {
        Self::new("MPV_NOT_FOUND", message)
    }

    pub fn mpv_start_failed(message: impl Into<String>) -> Self {
        Self::new("MPV_START_FAILED", message)
    }

    pub fn mpv_command_failed(message: impl Into<String>) -> Self {
        Self::new("MPV_COMMAND_FAILED", message)
    }

    pub fn player_not_ready(message: impl Into<String>) -> Self {
        Self::new("PLAYER_NOT_READY", message)
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new("INTERNAL_ERROR", message)
    }

    pub fn invalid_argument(message: impl Into<String>) -> Self {
        Self::new("INVALID_ARGUMENT", message)
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for AppError {}

impl From<rusqlite::Error> for AppError {
    fn from(error: rusqlite::Error) -> Self {
        AppError::database(error.to_string())
    }
}

impl From<serde_json::Error> for AppError {
    fn from(error: serde_json::Error) -> Self {
        AppError::settings(error.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;
