"""Administrative lifecycle routes for GHOST PAPER."""

from __future__ import annotations

from typing import Any
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, HTTPException, Query

from backend import auth
from backend import database as db
from backend import session_state as ss
from backend import setup_ceremony
from backend.routers import release_routes
from shared.schemas import (
    AnchorRefRequest,
    AnchorRefResponse,
    AuditDoneResponse,
    CloseExamResponse,
    ResetResponse,
)

try:
    from backend import audit_logger, forensics  # type: ignore[import-not-found]
except ImportError:  # C0 stubs not merged yet
    audit_logger = forensics = None  # type: ignore[assignment]

router = APIRouter()

POST_ANCHOR_STATES = (
    "MERKLE_ANCHORED",
    "QUORUM_ARMED",
    "RELEASE_OPEN",
    "EXAM_CLOSED",
    "AUDIT_DONE",
)


def _err(status: int, code: str, message: str, **extra: Any) -> HTTPException:
    detail: dict[str, Any] = {"error": code, "message": message}
    detail.update(extra)
    return HTTPException(status_code=status, detail=detail)


@router.post("/admin/reset", response_model=ResetResponse)
def admin_reset(
    mode: str = Query("soft"),
    _admin: dict = Depends(auth.require_admin),
) -> dict:
    """Perform soft reset (returns to MERKLE_ANCHORED) or hard reset (new epoch setup)."""
    if mode not in ("soft", "hard"):
        raise _err(422, "BAD_INPUT", f"Unsupported reset mode: {mode!r}")

    if mode == "soft":
        with ss.lock():
            with db.write() as conn:
                state = db.get_meta("state", conn) or "INIT"
                if state not in POST_ANCHOR_STATES:
                    raise _err(
                        409,
                        "WRONG_STATE",
                        f"Soft reset not allowed in state {state}",
                        state=state,
                    )
                epoch = int(db.get_meta("epoch", conn) or 0)
                t0 = int(db.get_meta("t0", conn) or 0)

                conn.execute("DELETE FROM quorum_events")
                conn.execute("DELETE FROM tokens")
                conn.execute("DELETE FROM compromise_events")
                conn.execute("DELETE FROM receipts")
                conn.execute("DELETE FROM forensic_results")
                conn.execute("UPDATE centers SET active_version = 1")
                db.set_meta(conn, "active_version", "1")
                db.set_meta(conn, "state", "MERKLE_ANCHORED")

                if forensics is not None:
                    forensics.reset_results(conn)
                if audit_logger is not None:
                    audit_logger.append(
                        conn, "SOFT_RESET", {"epoch": epoch}, checkpoint=True
                    )

            ss.reset_all()
        return {"state": "MERKLE_ANCHORED", "epoch": epoch, "t0": t0}

    # mode == "hard"
    conn = db.get_conn()
    try:
        old_epoch = int(db.get_meta("epoch", conn) or 0)
    finally:
        conn.close()
    new_epoch = old_epoch + 1
    try:
        res = setup_ceremony.run(new_epoch)
    except setup_ceremony.ConstraintFailedError as exc:
        raise _err(
            500,
            "CONSTRAINT_FAILED",
            "Setup could not meet hard constraints",
            diagnostics=exc.diagnostics,
        ) from exc
    return {"state": res["state"], "epoch": res["epoch"], "t0": res["t0"]}


@router.post("/admin/close-exam", response_model=CloseExamResponse)
def admin_close_exam(_admin: dict = Depends(auth.require_admin)) -> dict:
    """Transition state from RELEASE_OPEN to EXAM_CLOSED with audit checkpoint."""
    release_routes.maybe_release()
    with db.write() as conn:
        state = db.get_meta("state", conn) or "INIT"
        if state != "RELEASE_OPEN":
            raise _err(
                409,
                "WRONG_STATE",
                f"Cannot close exam from state {state}",
                state=state,
            )
        epoch = int(db.get_meta("epoch", conn) or 0)
        db.set_meta(conn, "state", "EXAM_CLOSED")
        chain_head = ""
        if audit_logger is not None:
            chain_head = audit_logger.append(
                conn, "EXAM_CLOSED", {"epoch": epoch}, checkpoint=True
            )
    return {"state": "EXAM_CLOSED", "chain_head": chain_head}


@router.post("/admin/audit-done", response_model=AuditDoneResponse)
def admin_audit_done(_admin: dict = Depends(auth.require_admin)) -> dict:
    """Transition state from EXAM_CLOSED to AUDIT_DONE with audit checkpoint."""
    with db.write() as conn:
        state = db.get_meta("state", conn) or "INIT"
        if state != "EXAM_CLOSED":
            raise _err(
                409,
                "WRONG_STATE",
                f"Cannot finish audit from state {state}",
                state=state,
            )
        epoch = int(db.get_meta("epoch", conn) or 0)
        db.set_meta(conn, "state", "AUDIT_DONE")
        if audit_logger is not None:
            audit_logger.append(
                conn, "AUDIT_DONE", {"epoch": epoch}, checkpoint=True
            )
    return {"state": "AUDIT_DONE"}


@router.post("/admin/anchor-ref", response_model=AnchorRefResponse)
def admin_anchor_ref(
    body: AnchorRefRequest,
    _admin: dict = Depends(auth.require_admin),
) -> dict:
    """Persist external anchor reference (public Gist URL) for current epoch."""
    url = body.url.strip()
    if not url:
        raise _err(422, "BAD_INPUT", "Anchor URL must not be empty")
    parsed = urlparse(url)
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc:
        raise _err(
            422,
            "BAD_INPUT",
            "Anchor URL must be a valid http(s) URL",
        )
    with db.write() as conn:
        state = db.get_meta("state", conn) or "INIT"
        if state not in POST_ANCHOR_STATES:
            raise _err(
                409,
                "WRONG_STATE",
                f"Anchor ref not allowed in state {state}",
                state=state,
            )
        epoch = int(db.get_meta("epoch", conn) or 0)
        cur = conn.execute(
            "UPDATE anchors SET external_ref = ? WHERE epoch = ?",
            (url, epoch),
        )
        if cur.rowcount == 0:
            raise _err(404, "NOT_FOUND", f"No anchor row for epoch {epoch}")
        if audit_logger is not None:
            audit_logger.append(
                conn,
                "ANCHOR_REF",
                {"epoch": epoch, "external_ref": url},
                checkpoint=False,
            )
    return {"external_ref": url}
