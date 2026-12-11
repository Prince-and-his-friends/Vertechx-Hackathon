"""Public paper integrity routes: /fairness, /anchor, and /merkle/proof/{c}/{v}."""

from __future__ import annotations

import base64
import datetime as _dt
import hashlib
import importlib
import json
from typing import Any

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException

from backend import analytics, auth

try:
    from backend import merkle_ledger
except ImportError:  # pragma: no cover
    import merkle_ledger  # type: ignore[import-not-found]

router = APIRouter(tags=["papers"])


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


def _unb64u(s: str) -> bytes:
    pad = "=" * ((4 - len(s) % 4) % 4)
    return base64.urlsafe_b64decode(s + pad)


def _fingerprint(data: bytes) -> str:
    h = hashlib.sha256(data).hexdigest()[:16].upper()
    return "-".join(h[i : i + 4] for i in range(0, 16, 4))


def _active_epoch(conn) -> int:
    row = conn.execute("SELECT value FROM meta WHERE key = 'epoch'").fetchone()
    if row is not None and row["value"] is not None:
        return int(row["value"])
    row = conn.execute("SELECT epoch FROM anchors ORDER BY epoch DESC LIMIT 1").fetchone()
    if row is not None:
        return int(row["epoch"])
    raise HTTPException(
        status_code=404,
        detail={"error": "NOT_FOUND", "message": "No active epoch found"},
    )


@router.get("/fairness")
def get_fairness() -> dict[str, Any]:
    """Return the fairness report (and sensitivity if available) for the current epoch."""
    conn = _get_conn()
    try:
        row_ep = conn.execute("SELECT value FROM meta WHERE key = 'epoch'").fetchone()
        if row_ep is not None and row_ep["value"] is not None:
            epoch = int(row_ep["value"])
            row = conn.execute(
                "SELECT json FROM reports WHERE epoch = ? AND kind = 'fairness' LIMIT 1",
                (epoch,),
            ).fetchone()
        else:
            row = conn.execute(
                "SELECT epoch, json FROM reports WHERE kind = 'fairness' ORDER BY epoch DESC LIMIT 1"
            ).fetchone()
            epoch = int(row["epoch"]) if row is not None else 0

        if row is None:
            raise HTTPException(
                status_code=404,
                detail={"error": "NOT_FOUND", "message": "Fairness report not found"},
            )

        report = json.loads(row["json"])
        if report.get("sensitivity") is None:
            sens_row = conn.execute(
                "SELECT json FROM reports WHERE epoch = ? AND kind = 'sensitivity' LIMIT 1",
                (epoch,),
            ).fetchone()
            if sens_row is not None:
                report["sensitivity"] = json.loads(sens_row["json"])
        return report
    finally:
        conn.close()


@router.get("/anchor")
def get_anchor() -> dict[str, Any]:
    """Return the published Merkle anchor metadata, key fingerprints, and audit head."""
    conn = _get_conn()
    try:
        epoch = _active_epoch(conn)
        arow = conn.execute(
            "SELECT epoch, root, root_sig, external_ref, r0, anchor_json "
            "FROM anchors WHERE epoch = ?",
            (epoch,),
        ).fetchone()
        if arow is None:
            raise HTTPException(
                status_code=404,
                detail={"error": "NOT_FOUND", "message": f"Anchor for epoch {epoch} not found"},
            )

        meta_rows = {
            r["key"]: r["value"]
            for r in conn.execute("SELECT key, value FROM meta").fetchall()
        }
        ext = merkle_ledger.load_external_anchor(epoch) or {}
        if not ext and arow["anchor_json"]:
            try:
                ext = json.loads(arow["anchor_json"])
            except json.JSONDecodeError:
                ext = {}

        sign_pub = meta_rows.get("sign_pub") or ext.get("sign_pub", "")
        audit_pub = meta_rows.get("audit_pub") or ext.get("audit_pub", "")
        if not audit_pub:
            ak = conn.execute("SELECT pub FROM audit_keys WHERE epoch = ?", (epoch,)).fetchone()
            if ak is not None:
                audit_pub = ak["pub"]

        sign_fpr = ext.get("sign_fpr") or (_fingerprint(_unb64u(sign_pub)) if sign_pub else "")
        audit_fpr = ext.get("audit_fpr") or (_fingerprint(_unb64u(audit_pub)) if audit_pub else "")

        # Latest audit head
        audit_row = conn.execute(
            "SELECT hash FROM audit_log WHERE epoch = ? ORDER BY id DESC LIMIT 1",
            (epoch,),
        ).fetchone()
        chain_head = audit_row["hash"] if audit_row is not None else ("00" * 32)

        r0_val = arow["r0"] if arow["r0"] is not None else ext.get("r0")
        if r0_val is None and meta_rows.get("r0") not in (None, ""):
            r0_val = int(meta_rows["r0"])

        return {
            "epoch": epoch,
            "root": arow["root"],
            "root_sig": arow["root_sig"],
            "sign_pub": sign_pub,
            "sign_fpr": sign_fpr,
            "audit_pub": audit_pub,
            "audit_fpr": audit_fpr,
            "r0": r0_val,
            "chain_head": chain_head,
            "external_ref": arow["external_ref"],
        }
    finally:
        conn.close()


@router.get("/merkle/proof/{c}/{v}")
def get_merkle_proof(c: int, v: int) -> dict[str, Any]:
    """Return and verify the 10-hash Merkle inclusion proof for center c, version v."""
    if not (1 <= c <= 500) or v not in (1, 2):
        raise HTTPException(
            status_code=404,
            detail={"error": "NOT_FOUND", "message": "Invalid center or version"},
        )

    conn = _get_conn()
    try:
        epoch = _active_epoch(conn)
        prow = conn.execute(
            "SELECT epoch, ct_blob, ct_hash, comp_hash, leaf_index, proof_json "
            "FROM papers WHERE center = ? AND version = ? AND epoch = ?",
            (c, v, epoch),
        ).fetchone()
        if prow is None:
            raise HTTPException(
                status_code=404,
                detail={"error": "NOT_FOUND", "message": f"Paper ({c}, {v}) not found"},
            )

        arow = conn.execute("SELECT root FROM anchors WHERE epoch = ?", (epoch,)).fetchone()
        root_hex = arow["root"] if arow is not None else ""
        if not root_hex:
            mrow = conn.execute("SELECT value FROM meta WHERE key = 'root'").fetchone()
            root_hex = mrow["value"] if mrow is not None else ""

        ct_blob = merkle_ledger._to_blob(prow["ct_blob"])
        ct_sha = hashlib.sha256(ct_blob).digest()
        comp_bytes = bytes.fromhex(merkle_ledger._to_hex(prow["comp_hash"]))
        leaf_bytes = merkle_ledger.leaf(epoch, c, v, comp_bytes, ct_sha)
        leaf_hex = leaf_bytes.hex()

        proof_hex = json.loads(prow["proof_json"]) if prow["proof_json"] else []
        idx = int(prow["leaf_index"])
        ok = bool(root_hex) and merkle_ledger.verify_proof(leaf_bytes, idx, proof_hex, root_hex)

        return {
            "center": c,
            "version": v,
            "index": idx,
            "leaf": leaf_hex,
            "proof": proof_hex,
            "root": root_hex,
            "ok": ok,
        }
    finally:
        conn.close()


def _load_report(conn, epoch: int, kind: str) -> dict[str, Any] | None:
    row = conn.execute(
        "SELECT json FROM reports WHERE epoch = ? AND kind = ? LIMIT 1",
        (epoch, kind),
    ).fetchone()
    if row is None:
        return None
    try:
        return json.loads(row["json"])
    except (TypeError, json.JSONDecodeError):
        return None


@router.get("/analytics/dashboard")
def get_analytics_dashboard() -> dict[str, Any]:
    """Return cached Model 1..4 analytics payload for the active epoch."""
    conn = _get_conn()
    try:
        epoch = _active_epoch(conn)
        fairness = _load_report(conn, epoch, "fairness")
        difficulty = _load_report(conn, epoch, "difficulty_analytics")
        similarity = _load_report(conn, epoch, "pairwise_similarity")

        # Auto-hydrate from persisted non-secret SQL tables if missing in cache
        if (difficulty is None or similarity is None):
            has_tbl = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='question_stats'"
            ).fetchone()
            if has_tbl is not None:
                q_cnt = conn.execute("SELECT COUNT(*) FROM question_stats WHERE epoch = ?", (epoch,)).fetchone()[0]
                p_cnt = conn.execute("SELECT COUNT(*) FROM paper_qids WHERE epoch = ?", (epoch,)).fetchone()[0]
                if q_cnt > 0 and p_cnt > 0:
                    conn.close()
                    res = analytics.recompute_from_db(epoch=epoch)
                    difficulty = res.get("difficulty")
                    similarity = res.get("similarity")
                    conn = _get_conn()

        return {
            "epoch": epoch,
            "fairness": fairness,
            "difficulty": difficulty or {"epoch": epoch, "available": False, "reason": "Difficulty analytics unavailable."},
            "similarity": similarity or {"epoch": epoch, "available": False, "reason": "Pairwise similarity unavailable."},
            "progress": analytics.get_progress(),
        }
    finally:
        conn.close()


@router.get("/analytics/difficulty")
def get_analytics_difficulty() -> dict[str, Any]:
    """Return Model 3: Teacher-assigned vs computational difficulty analytics."""
    conn = _get_conn()
    try:
        epoch = _active_epoch(conn)
        rep = _load_report(conn, epoch, "difficulty_analytics")
        if rep is None:
            return {"epoch": epoch, "available": False, "reason": "Difficulty analytics not computed yet."}
        return rep
    finally:
        conn.close()


@router.get("/analytics/similarity")
def get_analytics_similarity() -> dict[str, Any]:
    """Return Model 4: Complete 499,500-pair similarity analytics."""
    conn = _get_conn()
    try:
        epoch = _active_epoch(conn)
        rep = _load_report(conn, epoch, "pairwise_similarity")
        if rep is None:
            return {"epoch": epoch, "available": False, "reason": "Pairwise similarity not computed yet."}
        return rep
    finally:
        conn.close()


@router.get("/analytics/similarity/paper/{c}/{v}")
def get_single_paper_similarity(c: int, v: int) -> dict[str, Any]:
    """Return exact 999 peer similarity measurements for paper (c, v)."""
    if not (1 <= c <= 500) or v not in (1, 2):
        raise HTTPException(
            status_code=404,
            detail={"error": "NOT_FOUND", "message": "Center must be 1..500 and version 1 or 2"},
        )
    conn = _get_conn()
    try:
        epoch = _active_epoch(conn)
        return analytics.compute_single_paper_similarity(conn, epoch, c, v)
    finally:
        conn.close()


@router.get("/analytics/progress")
def get_analytics_progress() -> dict[str, Any]:
    """Return live batch computation progress for pairwise paper similarity."""
    return analytics.get_progress()


@router.post("/analytics/recompute")
def recompute_analytics(
    background_tasks: BackgroundTasks,
    _admin: dict = Depends(auth.require_admin),
) -> dict[str, Any]:
    """Trigger background recomputation of Model 3 and Model 4 analytics from SQL tables."""
    conn = _get_conn()
    try:
        epoch = _active_epoch(conn)
    finally:
        conn.close()

    analytics._set_progress(epoch=epoch, status="QUEUED", processed=0, total=499500, batches=[])
    background_tasks.add_task(analytics.recompute_from_db, epoch)
    return {"status": "QUEUED", "epoch": epoch}

