"""Time-lock flag and P2 drand quicknet bridge."""

from __future__ import annotations

import json
import math
import subprocess
from pathlib import Path

from backend import database as db

QUICKNET_GENESIS = 1692803367
QUICKNET_PERIOD = 3
QUICKNET_CHAIN_HASH = "52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971"

_TLOCK_SCRIPT = Path(__file__).resolve().parent.parent / "tools" / "tlock" / "tlock.mjs"


def is_enabled() -> bool:
    """Return True iff TIMELOCK is explicitly enabled."""
    val = (db.get_setting("TIMELOCK", "off") or "off").strip().lower()
    return val in ("on", "true", "1", "yes")


enabled = is_enabled


def compute_r0(t0: int) -> int:
    """Compute drand quicknet target round R0 = ceil((T0 - genesis) / 3) + 1."""
    return math.ceil((t0 - QUICKNET_GENESIS) / QUICKNET_PERIOD) + 1


def round_unlock_time(round_num: int) -> int:
    """Compute Unix unlock timestamp for a quicknet round."""
    return QUICKNET_GENESIS + (round_num - 1) * QUICKNET_PERIOD


def encrypt(secret: bytes, round_num: int) -> str:
    """Time-lock encrypt secret for round_num using Node tlock-js bridge (P2)."""
    if not is_enabled():
        raise RuntimeError("TIMELOCK is off; drand time-lock is disabled")
    if not _TLOCK_SCRIPT.exists():
        raise RuntimeError("tools/tlock/tlock.mjs is not installed (P2 feature)")
    proc = subprocess.run(
        ["node", str(_TLOCK_SCRIPT), "encrypt", str(round_num), secret.hex()],
        capture_output=True,
        text=True,
        check=True,
        timeout=30,
    )
    return proc.stdout.strip()


def decrypt(ct_t: str, round_num: int, beacon_sig: str) -> bytes:
    """Time-lock decrypt ct_t with a BLS-verified beacon signature (P2)."""
    if not is_enabled():
        raise RuntimeError("TIMELOCK is off; drand time-lock is disabled")
    if not _TLOCK_SCRIPT.exists():
        raise RuntimeError("tools/tlock/tlock.mjs is not installed (P2 feature)")
    payload = json.dumps({"ct": ct_t, "round": round_num, "signature": beacon_sig})
    proc = subprocess.run(
        ["node", str(_TLOCK_SCRIPT), "decrypt"],
        input=payload,
        capture_output=True,
        text=True,
        check=True,
        timeout=30,
    )
    return bytes.fromhex(proc.stdout.strip())
