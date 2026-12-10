"""Time-lock flag and P2 drand quicknet bridge."""

from __future__ import annotations

import json
import math
import subprocess
from pathlib import Path
from typing import Any

from backend import database as db

QUICKNET_GENESIS = 1692803367
QUICKNET_PERIOD = 3
QUICKNET_CHAIN_HASH = "52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971"

_TLOCK_SCRIPT = Path(__file__).resolve().parent.parent / "tools" / "tlock" / "tlock.mjs"


class TimelockError(RuntimeError):
    """Base error for P2 drand time-lock operations."""


class BadBeaconError(TimelockError):
    """Raised when a beacon fails formatting or BLS verification."""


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


def _ensure_bridge() -> None:
    if not _TLOCK_SCRIPT.exists():
        raise TimelockError("tools/tlock/tlock.mjs is not installed (P2 feature)")


def _run_node(
    args: list[str],
    *,
    stdin_text: str | None = None,
    timeout: int = 20,
) -> subprocess.CompletedProcess[str]:
    _ensure_bridge()
    return subprocess.run(
        ["node", str(_TLOCK_SCRIPT), *args],
        input=stdin_text,
        capture_output=True,
        text=True,
        timeout=timeout,
    )


def chain_info(*, live: bool = False) -> dict[str, Any]:
    """Return pinned quicknet chain info (and optionally check live relay /info)."""
    args = ["info", "--live"] if live else ["info"]
    proc = _run_node(args, timeout=15)
    if proc.returncode != 0:
        raise TimelockError(proc.stderr.strip() or proc.stdout.strip() or "Failed to load chain info")
    return json.loads(proc.stdout)


def encrypt(secret: bytes, round_num: int) -> str:
    """Time-lock encrypt secret for round_num using Node tlock-js bridge (P2)."""
    if not is_enabled():
        raise TimelockError("TIMELOCK is off; drand time-lock is disabled")
    if not isinstance(secret, (bytes, bytearray)) or not secret:
        raise TimelockError("secret must be non-empty bytes")
    if int(round_num) < 1:
        raise TimelockError(f"round_num must be >= 1, got {round_num}")
    try:
        proc = _run_node(["encrypt", str(int(round_num)), bytes(secret).hex()], timeout=20)
    except subprocess.TimeoutExpired as exc:
        raise TimelockError("tlock encrypt timed out") from exc
    if proc.returncode != 0:
        raise TimelockError(proc.stderr.strip() or "tlock encrypt failed")
    return proc.stdout.strip()


def verify_beacon(round_num: int, signature_hex: str) -> dict[str, Any]:
    """Verify BLS12-381 quicknet beacon signature for round_num before any decryption."""
    if int(round_num) < 1:
        raise BadBeaconError(f"Invalid beacon round: {round_num}")
    if not isinstance(signature_hex, str) or not signature_hex.strip():
        raise BadBeaconError("Beacon signature must be non-empty hex")
    payload = json.dumps({"round": int(round_num), "signature": signature_hex.strip()})
    try:
        proc = _run_node(["verify-beacon"], stdin_text=payload, timeout=20)
    except subprocess.TimeoutExpired as exc:
        raise BadBeaconError("Beacon BLS verification timed out") from exc

    parsed: dict[str, Any] | None = None
    if proc.stdout.strip():
        try:
            parsed = json.loads(proc.stdout.strip().splitlines()[-1])
        except json.JSONDecodeError:
            parsed = None

    if proc.returncode != 0 or not parsed or not parsed.get("ok"):
        msg = (
            (parsed or {}).get("message")
            or proc.stderr.strip()
            or "Beacon failed BLS signature verification"
        )
        raise BadBeaconError(msg)
    return parsed


def fetch_beacon(round_num: int) -> dict[str, Any]:
    """Fetch and BLS-verify beacon for round_num from quicknet relays."""
    if int(round_num) < 1 or not _TLOCK_SCRIPT.exists():
        return {
            "ok": False,
            "relay_has_beacon": False,
            "round": int(round_num),
            "error": "tlock bridge unavailable or invalid round",
        }
    try:
        proc = _run_node(["fetch-beacon", str(int(round_num))], timeout=12)
    except subprocess.TimeoutExpired:
        return {
            "ok": False,
            "relay_has_beacon": False,
            "round": int(round_num),
            "error": "Relay request timed out",
        }
    if proc.returncode != 0 or not proc.stdout.strip():
        return {
            "ok": False,
            "relay_has_beacon": False,
            "round": int(round_num),
            "error": proc.stderr.strip() or "Relay fetch failed",
        }
    try:
        return json.loads(proc.stdout.strip().splitlines()[-1])
    except json.JSONDecodeError:
        return {
            "ok": False,
            "relay_has_beacon": False,
            "round": int(round_num),
            "error": "Malformed bridge JSON",
        }


def decrypt(ct_t: str, round_num: int, beacon_sig: str | None = None) -> bytes:
    """Time-lock decrypt ct_t with a BLS-verified beacon signature (P2)."""
    if not is_enabled():
        raise TimelockError("TIMELOCK is off; drand time-lock is disabled")
    if int(round_num) < 1:
        raise TimelockError(f"round_num must be >= 1, got {round_num}")
    req: dict[str, Any] = {"ct": ct_t, "round": int(round_num)}
    if beacon_sig is not None:
        req["signature"] = beacon_sig.strip()
    try:
        proc = _run_node(["decrypt"], stdin_text=json.dumps(req), timeout=25)
    except subprocess.TimeoutExpired as exc:
        raise TimelockError("tlock decrypt timed out") from exc
    if proc.returncode != 0:
        err_msg = proc.stderr.strip() or proc.stdout.strip() or "tlock decrypt failed"
        if "beacon" in err_msg.lower() or "signature" in err_msg.lower() or "point" in err_msg.lower():
            raise BadBeaconError(err_msg)
        raise TimelockError(err_msg)
    out_hex = proc.stdout.strip().splitlines()[-1]
    try:
        return bytes.fromhex(out_hex)
    except ValueError as exc:
        raise TimelockError(f"Malformed decrypted hex output: {exc}") from exc
