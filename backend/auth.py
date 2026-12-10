"""Authentication, scrypt password hashing, bearer tokens, and Ed25519 signed requests."""

from __future__ import annotations

import hashlib
import hmac
import secrets
import time

from fastapi import Header, HTTPException, Request

from backend import crypto_core as cc
from backend import database as db
from backend import session_state as ss

BEARER_TTL_S = 8 * 3600
_TOKEN_SECRET = secrets.token_bytes(32)


def _auth_error(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status, detail={"error": code, "message": message})


def hash_password(password: str, *, salt: bytes | None = None) -> str:
    """Hash password with scrypt (n=2^14, r=8, p=1, 16 B salt)."""
    salt_bytes = secrets.token_bytes(16) if salt is None else salt
    dk = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt_bytes,
        n=2**14,
        r=8,
        p=1,
        dklen=32,
    )
    return f"{salt_bytes.hex()}:{dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    """Verify password against stored 'salt_hex:dk_hex' scrypt hash."""
    try:
        salt_hex, dk_hex = stored_hash.split(":", 1)
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(dk_hex)
    except ValueError:
        return False
    actual = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=2**14,
        r=8,
        p=1,
        dklen=len(expected),
    )
    return hmac.compare_digest(actual, expected)


def ensure_users() -> None:
    """Seed admin and analyst accounts on first run if absent in DB."""
    with db.write() as conn:
        for username, role, env_key in (
            ("admin", "admin", "ADMIN_PASSWORD"),
            ("analyst", "analyst", "ANALYST_PASSWORD"),
        ):
            row = conn.execute(
                "SELECT username FROM users WHERE username = ?", (username,)
            ).fetchone()
            if row is None:
                pw = db.get_setting(env_key)
                if not pw:
                    pw = secrets.token_urlsafe(16)
                    print(f"[GHOST PAPER] Generated initial {username} password: {pw}")
                conn.execute(
                    "INSERT INTO users (username, role, scrypt_hash) VALUES (?, ?, ?)",
                    (username, role, hash_password(pw)),
                )


def create_bearer_token(
    username: str, role: str, *, ttl_s: int = BEARER_TTL_S
) -> tuple[str, int]:
    """Create an HMAC-SHA256 bearer token and its expiration timestamp."""
    expires = int(time.time()) + ttl_s
    payload = f"{role}|{username}|{expires}".encode("utf-8")
    mac = hmac.new(_TOKEN_SECRET, payload, hashlib.sha256).digest()
    return f"{cc.b64u(payload)}.{cc.b64u(mac)}", expires


def authenticate_user(username: str, password: str) -> dict:
    """Validate credentials and issue an 8-hour HMAC-SHA256 bearer token."""
    ensure_users()
    conn = db.get_conn()
    try:
        row = conn.execute(
            "SELECT username, role, scrypt_hash FROM users WHERE username = ?",
            (username,),
        ).fetchone()
    finally:
        conn.close()

    if row is None:
        # Burn the same scrypt cost for unknown usernames so timing does not reveal valid accounts.
        verify_password(password, _dummy_hash())
        raise _auth_error(401, "NOT_AUTHENTICATED", "Invalid username or password")
    if not verify_password(password, row["scrypt_hash"]):
        raise _auth_error(401, "NOT_AUTHENTICATED", "Invalid username or password")

    token, expires = create_bearer_token(row["username"], row["role"])
    return {"token": token, "role": row["role"], "expires": expires}


def verify_bearer(token: str) -> dict:
    """Verify a raw HMAC-SHA256 bearer token string and return user claims."""
    token = token.strip()
    if "." not in token:
        raise _auth_error(401, "NOT_AUTHENTICATED", "Malformed bearer token")
    payload_b64, mac_b64 = token.split(".", 1)
    try:
        payload = cc.unb64u(payload_b64)
        mac = cc.unb64u(mac_b64)
    except ValueError as exc:
        raise _auth_error(401, "NOT_AUTHENTICATED", "Malformed bearer token") from exc

    expected_mac = hmac.new(_TOKEN_SECRET, payload, hashlib.sha256).digest()
    if not hmac.compare_digest(mac, expected_mac):
        raise _auth_error(401, "NOT_AUTHENTICATED", "Invalid bearer token")

    try:
        role, username, exp_str = payload.decode("utf-8").split("|", 2)
        expires = int(exp_str)
    except ValueError as exc:
        raise _auth_error(401, "NOT_AUTHENTICATED", "Corrupt bearer token") from exc

    if expires <= int(time.time()):
        raise _auth_error(401, "NOT_AUTHENTICATED", "Bearer token expired")
    return {"username": username, "role": role, "expires": expires}


def decode_bearer_token(authorization: str | None) -> dict:
    """Parse and verify Authorization: Bearer <token> header."""
    if not authorization:
        raise _auth_error(401, "NOT_AUTHENTICATED", "Missing Authorization header")
    parts = authorization.split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        raise _auth_error(401, "NOT_AUTHENTICATED", "Invalid Authorization scheme")
    return verify_bearer(parts[1])


def require_analyst(authorization: str | None = Header(default=None)) -> dict:
    """FastAPI dependency allowing analyst or admin."""
    claims = decode_bearer_token(authorization)
    if claims["role"] not in ("analyst", "admin"):
        raise _auth_error(403, "FORBIDDEN", "Analyst or admin role required")
    return claims


def require_admin(authorization: str | None = Header(default=None)) -> dict:
    """FastAPI dependency requiring admin role."""
    claims = decode_bearer_token(authorization)
    if claims["role"] != "admin":
        raise _auth_error(403, "FORBIDDEN", "Admin role required")
    return claims


def _parse_ghost_id(ghost_id: str, expected_prefix: str) -> int:
    if ":" not in ghost_id:
        raise _auth_error(401, "BAD_SIGNATURE", "Malformed X-Ghost-Id header")
    kind, raw_id = ghost_id.split(":", 1)
    if kind != expected_prefix:
        raise _auth_error(401, "BAD_SIGNATURE", f"Expected {expected_prefix} identity")
    try:
        return int(raw_id)
    except ValueError as exc:
        raise _auth_error(401, "BAD_SIGNATURE", "Invalid numeric identity") from exc


async def _verify_signed_request(
    request: Request,
    expected_prefix: str,
    x_ghost_id: str | None,
    x_ghost_nonce: str | None,
    x_ghost_sig: str | None,
    expected_entity_id: int | None = None,
) -> int:
    if not x_ghost_id or not x_ghost_nonce or not x_ghost_sig:
        raise _auth_error(401, "NOT_AUTHENTICATED", "Missing signed request headers")

    entity_id = _parse_ghost_id(x_ghost_id, expected_prefix)
    if expected_entity_id is not None and entity_id != expected_entity_id:
        raise _auth_error(401, "BAD_SIGNATURE", "Identity does not match target path")

    conn = db.get_conn()
    try:
        if expected_prefix == "center":
            row = conn.execute(
                "SELECT auth_pub AS pub FROM centers WHERE id = ?", (entity_id,)
            ).fetchone()
            if row is None:
                raise _auth_error(404, "NOT_FOUND", f"Unknown center {entity_id}")
        else:
            row = conn.execute(
                "SELECT trustee_pub AS pub FROM trustees WHERE id = ?", (entity_id,)
            ).fetchone()
            if row is None:
                raise _auth_error(401, "BAD_SIGNATURE", f"Unknown trustee {entity_id}")
        pub_b64 = row["pub"]
    finally:
        conn.close()

    if not ss.consume_challenge(x_ghost_nonce):
        raise _auth_error(401, "NONCE_INVALID", "Unknown, used, or expired challenge")

    try:
        pub_bytes = cc.unb64u(pub_b64)
    except ValueError as exc:
        raise _auth_error(401, "BAD_SIGNATURE", "Stored public key invalid") from exc

    raw_body = await request.body()
    path = request.url.path
    if not cc.verify_request_sig(
        pub_bytes, request.method, path, x_ghost_nonce, raw_body, x_ghost_sig
    ):
        raise _auth_error(401, "BAD_SIGNATURE", "Request signature verification failed")
    return entity_id


def require_center(c: int | None = None):
    """Return a FastAPI dependency that verifies a center's signed request."""

    async def _dep(
        request: Request,
        x_ghost_id: str | None = Header(default=None, alias="X-Ghost-Id"),
        x_ghost_nonce: str | None = Header(default=None, alias="X-Ghost-Nonce"),
        x_ghost_sig: str | None = Header(default=None, alias="X-Ghost-Sig"),
    ) -> int:
        return await _verify_signed_request(
            request,
            "center",
            x_ghost_id,
            x_ghost_nonce,
            x_ghost_sig,
            expected_entity_id=c,
        )

    return _dep


async def require_center_path(
    request: Request,
    c: int,
    x_ghost_id: str | None = Header(default=None, alias="X-Ghost-Id"),
    x_ghost_nonce: str | None = Header(default=None, alias="X-Ghost-Nonce"),
    x_ghost_sig: str | None = Header(default=None, alias="X-Ghost-Sig"),
) -> int:
    """FastAPI dependency verifying center:c matches path parameter {c}."""
    return await _verify_signed_request(
        request,
        "center",
        x_ghost_id,
        x_ghost_nonce,
        x_ghost_sig,
        expected_entity_id=c,
    )


async def require_center_self(
    request: Request,
    x_ghost_id: str | None = Header(default=None, alias="X-Ghost-Id"),
    x_ghost_nonce: str | None = Header(default=None, alias="X-Ghost-Nonce"),
    x_ghost_sig: str | None = Header(default=None, alias="X-Ghost-Sig"),
) -> int:
    """FastAPI dependency verifying any valid center:c signed request."""
    return await _verify_signed_request(
        request,
        "center",
        x_ghost_id,
        x_ghost_nonce,
        x_ghost_sig,
        expected_entity_id=None,
    )


async def require_trustee(
    request: Request,
    x_ghost_id: str | None = Header(default=None, alias="X-Ghost-Id"),
    x_ghost_nonce: str | None = Header(default=None, alias="X-Ghost-Nonce"),
    x_ghost_sig: str | None = Header(default=None, alias="X-Ghost-Sig"),
) -> int:
    """FastAPI dependency verifying a trustee:i signed request."""
    return await _verify_signed_request(
        request,
        "trustee",
        x_ghost_id,
        x_ghost_nonce,
        x_ghost_sig,
        expected_entity_id=None,
    )


# ---------------------------------------------------------------------------
# Brute-force protection for /api/auth/login (in-memory, single worker).
# Key = client IP + username. After LOGIN_MAX_FAILS consecutive failures the key
# is locked for 30 s, doubling per further failure up to 5 min. A success resets it.
# Short locks keep a hostile client from locking the real admin out for long.
# ---------------------------------------------------------------------------
import threading as _threading
import time as _time

LOGIN_MAX_FAILS = 5
_LOCK_BASE_S = 30
_LOCK_MAX_S = 300
_WINDOW_S = 900
_throttle: dict[str, dict] = {}
_throttle_mx = _threading.Lock()
_DUMMY_HASH: str | None = None


def _dummy_hash() -> str:
    global _DUMMY_HASH
    if _DUMMY_HASH is None:
        _DUMMY_HASH = hash_password(secrets.token_urlsafe(16))
    return _DUMMY_HASH


def login_throttle_key(client_ip: str, username: str) -> str:
    return f"{client_ip}|{(username or '').strip().lower()[:64]}"


def login_throttle_check(key: str) -> None:
    """Raise 429 RATE_LIMITED while the key is locked."""
    now = _time.time()
    with _throttle_mx:
        st = _throttle.get(key)
        if st and st.get("until", 0) > now:
            wait = int(st["until"] - now) + 1
            raise HTTPException(
                status_code=429,
                detail={
                    "error": "RATE_LIMITED",
                    "message": f"Too many failed sign-in attempts. Try again in {wait} s.",
                    "retry_after": wait,
                },
                headers={"Retry-After": str(wait)},
            )


def login_throttle_fail(key: str) -> None:
    now = _time.time()
    with _throttle_mx:
        st = _throttle.get(key)
        if not st or now - st.get("first", now) > _WINDOW_S:
            st = {"fails": 0, "first": now, "until": 0}
        st["fails"] += 1
        over = st["fails"] - LOGIN_MAX_FAILS
        if over >= 0:
            st["until"] = now + min(_LOCK_MAX_S, _LOCK_BASE_S * (2 ** over))
        _throttle[key] = st
        if len(_throttle) > 5000:  # bound memory under a spray attack
            for k in sorted(_throttle, key=lambda k: _throttle[k].get("first", 0))[:1000]:
                _throttle.pop(k, None)


def login_throttle_success(key: str) -> None:
    with _throttle_mx:
        _throttle.pop(key, None)
