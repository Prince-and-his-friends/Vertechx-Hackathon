"""Authentication routes for GHOST PAPER."""

from __future__ import annotations

from fastapi import APIRouter

from backend import auth
from shared.schemas import LoginRequest, LoginResponse

router = APIRouter()


@router.post("/auth/login", response_model=LoginResponse)
def login(body: LoginRequest) -> dict:
    """Authenticate admin or analyst and return bearer token."""
    return auth.authenticate_user(body.username, body.password)
