"""TIMELOCK flag; P2: drand bridge via tools/tlock.

C0 STUB. Owner: Zaahid. Only Zaahid edits this file (shared/CONTRACT.md §3).
Signatures follow shared/CONTRACT.md §7. Replace the bodies; keep the names.
"""

from backend.config import settings


def enabled() -> bool:
    return settings().timelock


def encrypt(T: bytes, round_: int) -> bytes:
    raise NotImplementedError("owner: Zaahid")


def decrypt(ct_T: bytes) -> bytes:
    raise NotImplementedError("owner: Zaahid")
