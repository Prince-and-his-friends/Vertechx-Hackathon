"""Audit log routes: /audit and /audit/verify."""

from __future__ import annotations

import importlib
import json
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query

try:
    from backend import audit_logger
    from backend.routers.forensics_routes import require_analyst
except ImportError:  # pragma: no cover
    import audit_logger  # type: ignore[import-not-found]
    from routers.forensics_routes import require_analyst  # type: ignore[import-not-found]

router = APIRouter(tags=["audit"])


def _import_backend(name: str):
    for mod_name in (f"backend.{name}", name):
        try:
            return importlib.import_module(mod_name)
        except ImportError:
            continue
    return None


def _get_conn():
    db = _import_backend("database")
    if db is None or not hasattr(db, "get_conn"):
        raise HTTPException(
            status_code=500,
            detail={"error": "INTERNAL_ERROR", "message": "database module unavailable"},
        )
    return db.get_conn()


@router.get("/audit")
def get_audit(
    limit: int = Query(default=200, ge=1, le=2000),
    _user: dict[str, Any] = Depends(require_analyst),
) -> dict[str, Any]:
    """Return latest audit log entries and current chain head for the active epoch."""
    conn = _get_conn()
    try:
        epoch = audit_logger._resolve_epoch(conn, None)
        rows = conn.execute(
            "SELECT id, ts, type, data_json, hash, checkpoint_sig "
            "FROM audit_log WHERE epoch = ? ORDER BY id DESC LIMIT ?",
            (epoch, limit),
        ).fetchall()
        rows = list(reversed(rows))
        entries = [
            {
                "id": int(r["id"]),
                "ts": int(r["ts"]),
                "type": r["type"],
                "data": json.loads(r["data_json"]) if r["data_json"] else {},
                "hash": r["hash"],
                "checkpoint": r["checkpoint_sig"] is not None,
            }
            for r in rows
        ]
        head_hex = audit_logger.head(conn, epoch=epoch)
        return {
            "epoch": epoch,
            "head": head_hex,
            "entries": entries,
        }
    finally:
        conn.close()


@router.post("/audit/verify")
def verify_audit(_user: dict[str, Any] = Depends(require_analyst)) -> dict[str, Any]:
    """Verify hash-chain continuity and AuditKey checkpoint signatures."""
    conn = _get_conn()
    try:
        return audit_logger.verify(conn)
    finally:
        conn.close()

