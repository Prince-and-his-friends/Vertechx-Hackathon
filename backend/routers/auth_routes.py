"""Authentication routes for GHOST PAPER."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request

from backend import auth
from shared.schemas import LoginRequest, LoginResponse

router = APIRouter()


def _client_ip(request: Request) -> str:
    # Behind the Cloudflare tunnel every request arrives from cloudflared on localhost;
    # Cloudflare sets CF-Connecting-IP to the real client (and overwrites spoofed values).
    cf = request.headers.get("cf-connecting-ip", "").strip()
    if cf:
        return cf[:64]
    return request.client.host if request.client else "unknown"


@router.post("/auth/login", response_model=LoginResponse)
def login(body: LoginRequest, request: Request) -> dict:
    """Authenticate admin or analyst and return bearer token (brute-force throttled)."""
    key = auth.login_throttle_key(_client_ip(request), body.username)
    auth.login_throttle_check(key)
    try:
        result = auth.authenticate_user(body.username, body.password)
    except HTTPException as exc:
        if exc.status_code == 401:
            auth.login_throttle_fail(key)
        raise
    auth.login_throttle_success(key)
    return result
