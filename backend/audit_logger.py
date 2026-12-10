"""Hash-chained audit log with Ed25519 AuditKey checkpoints and full integrity verification."""

from __future__ import annotations

import base64
import hashlib
import json
import sqlite3
import struct
import time
from typing import Any

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)
from cryptography.hazmat.primitives.serialization import (
    Encoding,
    NoEncryption,
    PrivateFormat,
    PublicFormat,
)

GENESIS_HASH: str = "00" * 32


def _b64u(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode("ascii")


def _unb64u(s: str) -> bytes:
    pad = "=" * ((4 - len(s) % 4) % 4)
    return base64.urlsafe_b64decode(s + pad)


def _resolve_epoch(conn: sqlite3.Connection, epoch: int | None) -> int:
    if epoch is not None:
        return int(epoch)
    try:
        row = conn.execute("SELECT value FROM meta WHERE key = 'epoch'").fetchone()
        if row is not None and row["value"] is not None:
            return int(row["value"])
    except sqlite3.OperationalError:
        pass
    row = conn.execute("SELECT epoch FROM audit_keys ORDER BY epoch DESC LIMIT 1").fetchone()
    if row is not None:
        return int(row["epoch"])
    row = conn.execute("SELECT epoch FROM audit_log ORDER BY id DESC LIMIT 1").fetchone()
    if row is not None:
        return int(row["epoch"])
    return 1


def init_epoch(conn: sqlite3.Connection, epoch: int) -> bytes:
    """Create a fresh Ed25519 AuditKey for epoch, store in audit_keys, and return 32-byte public key."""
    priv = Ed25519PrivateKey.generate()
    priv_bytes = priv.private_bytes(Encoding.Raw, PrivateFormat.Raw, NoEncryption())
    pub_bytes = priv.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
    conn.execute(
        "INSERT OR REPLACE INTO audit_keys (epoch, priv, pub) VALUES (?, ?, ?)",
        (int(epoch), _b64u(priv_bytes), _b64u(pub_bytes)),
    )
    return pub_bytes


def head(conn: sqlite3.Connection, epoch: int | None = None) -> str:
    """Return the latest audit hash hex for the active (or specified) epoch, or 32 zero bytes."""
    ep = _resolve_epoch(conn, epoch)
    row = conn.execute(
        "SELECT hash FROM audit_log WHERE epoch = ? ORDER BY id DESC LIMIT 1",
        (ep,),
    ).fetchone()
    if row is None or not row["hash"]:
        return GENESIS_HASH
    return str(row["hash"]).lower()


def append(
    conn: sqlite3.Connection,
    type: str,
    data: dict[str, Any],
    checkpoint: bool = False,
    epoch: int | None = None,
    ts: int | None = None,
) -> str:
    """Append an event to audit_log, optionally signing an AuditKey checkpoint, and return new head hex."""
    ep = _resolve_epoch(conn, epoch)
    event_ts = int(time.time()) if ts is None else int(ts)
    prev_hex = head(conn, epoch=ep)
    prev_bytes = bytes.fromhex(prev_hex)

    data_json = json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    event_bytes = json.dumps(
        {"ts": event_ts, "type": type, "data": data},
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    ).encode("utf-8")

    h_bytes = hashlib.sha256(prev_bytes + event_bytes).digest()
    h_hex = h_bytes.hex()

    ckpt_sig: str | None = None
    if checkpoint:
        krow = conn.execute(
            "SELECT priv FROM audit_keys WHERE epoch = ?",
            (ep,),
        ).fetchone()
        if krow is None:
            raise RuntimeError(f"Missing AuditKey in audit_keys for epoch {ep}")
        priv_bytes = _unb64u(krow["priv"])
        priv = Ed25519PrivateKey.from_private_bytes(priv_bytes)
        msg = b"GHOST-CKPT-V1" + struct.pack(">I", ep) + h_bytes
        ckpt_sig = _b64u(priv.sign(msg))

    conn.execute(
        "INSERT INTO audit_log (epoch, ts, type, data_json, prev_hash, hash, checkpoint_sig) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        (ep, event_ts, str(type), data_json, prev_hex, h_hex, ckpt_sig),
    )
    return h_hex


def verify(conn: sqlite3.Connection, epoch: int | None = None) -> dict[str, Any]:
    """Verify hash-chain continuity and AuditKey checkpoint signatures for the epoch."""
    ep = _resolve_epoch(conn, epoch)
    rows = conn.execute(
        "SELECT id, epoch, ts, type, data_json, prev_hash, hash, checkpoint_sig "
        "FROM audit_log WHERE epoch = ? ORDER BY id ASC",
        (ep,),
    ).fetchall()

    krow = conn.execute("SELECT pub FROM audit_keys WHERE epoch = ?", (ep,)).fetchone()
    pub_key: Ed25519PublicKey | None = None
    if krow is not None and krow["pub"]:
        try:
            pub_key = Ed25519PublicKey.from_public_bytes(_unb64u(krow["pub"]))
        except (ValueError, TypeError):
            pub_key = None

    expected_prev = GENESIS_HASH
    checkpoints = 0
    checkpoints_ok = True
    first_bad_id: int | None = None
    reason: str | None = None
    ok = True

    for row in rows:
        row_id = int(row["id"])
        row_prev = (row["prev_hash"] or "").lower()
        row_hash = (row["hash"] or "").lower()

        if row_prev != expected_prev:
            ok = False
            first_bad_id = row_id
            reason = (
                "chain break: missing or deleted prior entry"
                if expected_prev == GENESIS_HASH or row_prev != GENESIS_HASH
                else "chain break: prev_hash mismatch"
            )
            # Differentiate deletion/reorder clearly
            reason = f"prev_hash mismatch at id {row_id} (possible deletion, edit, or reorder)"
            break

        try:
            data_obj = json.loads(row["data_json"]) if row["data_json"] is not None else {}
        except json.JSONDecodeError:
            ok = False
            first_bad_id = row_id
            reason = f"corrupt data_json at id {row_id}"
            break

        event_bytes = json.dumps(
            {"ts": int(row["ts"]), "type": row["type"], "data": data_obj},
            sort_keys=True,
            separators=(",", ":"),
            ensure_ascii=False,
        ).encode("utf-8")
        recomputed = hashlib.sha256(bytes.fromhex(expected_prev) + event_bytes).hexdigest()

        if recomputed != row_hash:
            ok = False
            first_bad_id = row_id
            reason = f"hash mismatch at id {row_id} (edited or reordered entry)"
            break

        if row["checkpoint_sig"] is not None:
            checkpoints += 1
            if pub_key is None:
                ok = False
                checkpoints_ok = False
                first_bad_id = row_id
                reason = f"missing AuditKey public key for checkpoint at id {row_id}"
                break
            try:
                sig_bytes = _unb64u(row["checkpoint_sig"])
                msg = b"GHOST-CKPT-V1" + struct.pack(">I", ep) + bytes.fromhex(row_hash)
                pub_key.verify(sig_bytes, msg)
            except (InvalidSignature, ValueError, TypeError):
                ok = False
                checkpoints_ok = False
                first_bad_id = row_id
                reason = f"bad checkpoint signature at id {row_id}"
                break

        expected_prev = row_hash

    # Check if anchor chain_head exists (e.g., after EXAM_CLOSED) and detects trailing deletion
    if ok:
        try:
            arow = conn.execute(
                "SELECT chain_head FROM anchors WHERE epoch = ?", (ep,)
            ).fetchone()
            if arow is not None and arow["chain_head"]:
                published_head = str(arow["chain_head"]).lower()
                if expected_prev != published_head:
                    ok = False
                    first_bad_id = int(rows[-1]["id"]) if rows else 0
                    reason = "audit head does not match published anchor chain_head (trailing deletion)"
        except sqlite3.OperationalError:
            pass

    return {
        "ok": ok,
        "length": len(rows),
        "checkpoints": checkpoints,
        "checkpoints_ok": checkpoints_ok,
        "first_bad_id": first_bad_id,
        "reason": reason,
    }

