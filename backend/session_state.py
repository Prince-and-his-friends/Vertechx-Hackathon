"""RAM-only ephemeral cryptographic state, pending quorum shares, and challenges."""

from __future__ import annotations

import secrets
import threading
import time
from typing import Any

from backend.crypto_core import zero_bytes

_LOCK = threading.RLock()

_S: bytearray | None = None
_A: bytearray | None = None
_T: bytearray | None = None
_OPEN_ARCHIVE: dict[str, Any] | None = None

_PENDING_SHARES: dict[str, dict[int, bytearray]] = {
    "release": {},
    "archive": {},
}
_ARMED_RELEASE_TRUSTEES: set[int] = set()
_ARMED_ARCHIVE_TRUSTEES: set[int] = set()
_SWITCH_VOTES: dict[int, dict[str, Any]] = {}
_CHALLENGES: dict[str, float] = {}


def lock() -> threading.RLock:
    """Expose module re-entrant lock for atomic release/quorum transitions."""
    return _LOCK


def set_S(secret: bytes) -> None:
    global _S
    with _LOCK:
        zero_bytes(_S)
        _S = bytearray(secret)


def get_S() -> bytes | None:
    with _LOCK:
        return None if _S is None else bytes(_S)


def wipe_S() -> None:
    global _S
    with _LOCK:
        zero_bytes(_S)
        _S = None


def set_A(secret: bytes) -> None:
    global _A
    with _LOCK:
        zero_bytes(_A)
        _A = bytearray(secret)


def get_A() -> bytes | None:
    with _LOCK:
        return None if _A is None else bytes(_A)


def wipe_A() -> None:
    global _A
    with _LOCK:
        zero_bytes(_A)
        _A = None


def set_T(secret: bytes) -> None:
    global _T
    with _LOCK:
        zero_bytes(_T)
        _T = bytearray(secret)


def get_T() -> bytes | None:
    with _LOCK:
        return None if _T is None else bytes(_T)


def wipe_T() -> None:
    global _T
    with _LOCK:
        zero_bytes(_T)
        _T = None


def wipe_secrets() -> None:
    """Best-effort wipe of S, A, T from RAM."""
    with _LOCK:
        wipe_S()
        wipe_A()
        wipe_T()


def set_open_archive(archive_obj: dict[str, Any] | None) -> None:
    global _OPEN_ARCHIVE
    with _LOCK:
        _OPEN_ARCHIVE = archive_obj


def get_open_archive() -> dict[str, Any] | None:
    """Return the opened archive dict from RAM, or None if closed."""
    with _LOCK:
        return _OPEN_ARCHIVE


def archive_is_open() -> bool:
    """Return True iff the sealed archive is currently opened in RAM."""
    with _LOCK:
        return _OPEN_ARCHIVE is not None


def close_archive() -> None:
    """Wipe archive secret A, clear pending archive shares, and close archive."""
    global _OPEN_ARCHIVE
    with _LOCK:
        wipe_A()
        _OPEN_ARCHIVE = None
        clear_shares("archive")
        _ARMED_ARCHIVE_TRUSTEES.clear()


def add_share(kind: str, trustee_id: int, share: bytes) -> dict[int, bytes]:
    """Record a trustee's share in RAM; raises ValueError('DUPLICATE') on repeat."""
    if kind not in _PENDING_SHARES:
        raise ValueError(f"Unsupported quorum share kind: {kind}")
    with _LOCK:
        bucket = _PENDING_SHARES[kind]
        already_armed = (
            (kind == "release" and trustee_id in _ARMED_RELEASE_TRUSTEES)
            or (kind == "archive" and trustee_id in _ARMED_ARCHIVE_TRUSTEES)
        )
        if trustee_id in bucket or already_armed:
            raise ValueError("DUPLICATE")
        bucket[trustee_id] = bytearray(share)
        return {tid: bytes(buf) for tid, buf in bucket.items()}


def get_shares(kind: str) -> dict[int, bytes]:
    if kind not in _PENDING_SHARES:
        raise ValueError(f"Unsupported quorum share kind: {kind}")
    with _LOCK:
        return {tid: bytes(buf) for tid, buf in _PENDING_SHARES[kind].items()}


def remove_share(kind: str, trustee_id: int) -> None:
    """Zero and remove a single pending share without clearing other trustees."""
    if kind not in _PENDING_SHARES:
        raise ValueError(f"Unsupported quorum share kind: {kind}")
    with _LOCK:
        buf = _PENDING_SHARES[kind].pop(trustee_id, None)
        zero_bytes(buf)


def clear_shares(kind: str) -> None:
    """Zero and clear pending share buffers for a quorum kind."""
    if kind not in _PENDING_SHARES:
        raise ValueError(f"Unsupported quorum share kind: {kind}")
    with _LOCK:
        bucket = _PENDING_SHARES[kind]
        for buf in bucket.values():
            zero_bytes(buf)
        bucket.clear()
        if kind == "release":
            _ARMED_RELEASE_TRUSTEES.clear()
        elif kind == "archive":
            _ARMED_ARCHIVE_TRUSTEES.clear()


def mark_release_armed(trustee_ids: set[int] | list[int]) -> None:
    with _LOCK:
        _ARMED_RELEASE_TRUSTEES.update(trustee_ids)


def wipe_release_shares_keep_count() -> None:
    """Zero raw release share bytes while retaining the count of participating trustees."""
    with _LOCK:
        bucket = _PENDING_SHARES["release"]
        _ARMED_RELEASE_TRUSTEES.update(bucket.keys())
        for buf in bucket.values():
            zero_bytes(buf)
        bucket.clear()


def mark_archive_open(trustee_ids: set[int] | list[int]) -> None:
    """Zero raw archive share bytes once A is verified and keep trustee count."""
    with _LOCK:
        bucket = _PENDING_SHARES["archive"]
        _ARMED_ARCHIVE_TRUSTEES.update(trustee_ids)
        _ARMED_ARCHIVE_TRUSTEES.update(bucket.keys())
        for buf in bucket.values():
            zero_bytes(buf)
        bucket.clear()


def add_switch_vote(
    trustee_id: int,
    epoch: int,
    revoke_v: int,
    new_v: int,
    sig: str,
    ts: int,
) -> list[dict[str, Any]]:
    """Record a signed compromise v2 switch approval; raises ValueError('DUPLICATE') on repeat."""
    with _LOCK:
        if trustee_id in _SWITCH_VOTES:
            raise ValueError("DUPLICATE")
        _SWITCH_VOTES[trustee_id] = {
            "trustee": trustee_id,
            "epoch": epoch,
            "revoke": revoke_v,
            "new": new_v,
            "sig": sig,
            "ts": ts,
        }
        return list(_SWITCH_VOTES.values())


def clear_switch_votes() -> None:
    with _LOCK:
        _SWITCH_VOTES.clear()


def quorum_counts() -> dict[str, int]:
    """Return distinct trustee counts currently recorded in RAM per quorum kind."""
    with _LOCK:
        rel_ids = set(_PENDING_SHARES["release"].keys()) | _ARMED_RELEASE_TRUSTEES
        arc_ids = set(_PENDING_SHARES["archive"].keys()) | _ARMED_ARCHIVE_TRUSTEES
        return {
            "release": len(rel_ids),
            "archive": len(arc_ids),
            "switch": len(_SWITCH_VOTES),
        }


def issue_challenge(ttl_s: int = 120) -> str:
    """Generate a 32-byte hex one-time challenge valid for ttl_s seconds."""
    now = time.monotonic()
    nonce = secrets.token_hex(32)
    with _LOCK:
        expired = [k for k, exp in _CHALLENGES.items() if exp <= now]
        for k in expired:
            del _CHALLENGES[k]
        _CHALLENGES[nonce] = now + ttl_s
    return nonce


def consume_challenge(nonce: str) -> bool:
    """Atomically verify and consume a one-time challenge nonce."""
    if not nonce:
        return False
    now = time.monotonic()
    with _LOCK:
        exp = _CHALLENGES.pop(nonce, None)
        if exp is None:
            return False
        return exp > now


def reset_all(*, clear_challenges: bool = False) -> None:
    """Clear all ephemeral secrets, quorum buffers, and opened archive from RAM."""
    with _LOCK:
        wipe_secrets()
        close_archive()
        clear_shares("release")
        clear_shares("archive")
        clear_switch_votes()
        if clear_challenges:
            _CHALLENGES.clear()
