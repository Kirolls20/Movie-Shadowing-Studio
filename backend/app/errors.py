"""Error type shared by the subtitle backend."""


class ApiError(Exception):
    """An error with a stable code and a message the UI can show."""

    def __init__(self, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
