"""Expected failures: the API explains these as JSON instead of answering with a bare 500."""

from __future__ import annotations

from typing import Any, ClassVar

from fastapi.responses import JSONResponse

from app.schemas.api import ErrorBody


class StintError(RuntimeError):
    """Its text is shown to the user as is, so say what to do about it."""

    code: ClassVar[str]
    status_code: ClassVar[int]

    def __init__(self, message: str, detail: dict[str, Any] | None = None) -> None:
        self.detail = detail or {}
        super().__init__(message)


def error_response(
    status_code: int, code: str, message: str, detail: dict[str, Any] | None = None
) -> JSONResponse:
    body = ErrorBody(error=code, message=message, detail=detail or {})
    return JSONResponse(body.model_dump(), status_code=status_code)
