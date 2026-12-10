"""Authentication routes for GHOST PAPER."""

from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel

from backend import auth

try:
    from shared import schemas as _schemas  # type: ignore[import-not-found]
except ImportError:
    _schemas = None


class _LoginFallback(BaseModel):
    username: str
    password: str


LoginBody = getattr(_schemas, "LoginRequest", None) or getattr(_schemas, "LoginBody", _LoginFallback)

router = APIRouter()


@router.post("/auth/login")
def login(body: LoginBody) -> dict:
    """Authenticate admin or analyst and return bearer token."""
    return auth.authenticate_user(body.username, body.password)
