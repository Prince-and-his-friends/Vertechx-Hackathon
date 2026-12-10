"""Release, challenge, center sync, quorum, compromise, codes, receipts, and archive routes."""

from __future__ import annotations

import hashlib
import json
import time
from typing import Any, Literal

from cryptography.exceptions import InvalidTag
from fastapi import APIRouter, Depends, Header, HTTPException

from backend import auth
from backend import crypto_core as cc
from backend import database as db
from backend import session_state as ss
from backend import timelock as tl
from shared.schemas import (
    ArchiveCloseResponse,
    BeaconRequest,
    BeaconResponse,
    ChallengeResponse,
    CodesResponse,
    CompromiseRequest,
    CompromiseResponse,
    ReceiptsRequest,
    ReceiptsResponse,
    ReleaseResponse,
    ShareRequest,
    ShareResponse,
    StatusResponse,
    SyncResponse,
    TimelockDemoRequest,
    TimelockDemoResponse,
    TimelockDemoStatus,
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
_DEMO_ITEMS: dict[str, dict[str, Any]] = {}
_BEACON_CACHE: dict[int, str] = {}
_BEACON_NEG_TS: dict[int, float] = {}


def _err(status: int, code: str, message: str, **extra: Any) -> HTTPException:
    detail: dict[str, Any] = {"error": code, "message": message}
    detail.update(extra)
    return HTTPException(status_code=status, detail=detail)


def _append_audit(conn, event_type: str, data: dict[str, Any], checkpoint: bool = False) -> None:
    if audit_logger is not None:
        audit_logger.append(conn, event_type, data, checkpoint=checkpoint)


def _current_meta_snapshot(conn=None) -> dict[str, Any]:
    own = conn is None
    c = db.get_conn() if own else conn
    try:
        rows = c.execute("SELECT key, value FROM meta").fetchall()
        m = {row["key"]: row["value"] for row in rows}
    finally:
        if own:
            c.close()

    epoch = int(m["epoch"]) if m.get("epoch") else 0
    state = m.get("state") or "INIT"
    active_version = int(m["active_version"]) if m.get("active_version") else 1
    t0 = int(m["t0"]) if m.get("t0") else 0
    r0 = int(m["r0"]) if m.get("r0") else None
    timelock_flag = (m.get("timelock") or ("on" if tl.is_enabled() else "off")) == "on"
    return {
        "epoch": epoch,
        "state": state,
        "active_version": active_version,
        "t0": t0,
        "r0": r0,
        "timelock": timelock_flag,
        "sign_pub": m.get("sign_pub"),
        "audit_pub": m.get("audit_pub"),
        "root": m.get("root"),
        "root_sig": m.get("root_sig"),
    }


def _resolve_timelock_secret(epoch: int, r0: int | None, now: int) -> bytes | None:
    """Resolve time-locked secret T from RAM, persisted beacon, or live quicknet relay."""
    cached_t = ss.get_T()
    if cached_t is not None:
        return cached_t

    conn = db.get_conn()
    try:
        row = conn.execute(
            "SELECT r0, ct_t, beacon FROM anchors WHERE epoch = ?",
            (epoch,),
        ).fetchone()
    finally:
        conn.close()

    if row is None or not row["ct_t"]:
        return None
    target_r0 = int(row["r0"]) if row["r0"] is not None else r0
    if target_r0 is None:
        return None

    ct_t = str(row["ct_t"])
    db_beacon = row["beacon"]
    beacon_sig = db_beacon or _BEACON_CACHE.get(target_r0)
    from_cache_only = db_beacon is None and beacon_sig is not None

    if beacon_sig is None:
        if now < tl.round_unlock_time(target_r0):
            return None
        last_try = _BEACON_NEG_TS.get(target_r0, 0.0)
        if time.monotonic() - last_try < 2.0:
            return None
        fetched = tl.fetch_beacon(target_r0)
        if not (fetched.get("ok") and fetched.get("signature")):
            _BEACON_NEG_TS[target_r0] = time.monotonic()
            return None
        beacon_sig = str(fetched["signature"])
        _BEACON_CACHE[target_r0] = beacon_sig
        from_cache_only = True

    try:
        T = tl.decrypt(ct_t, target_r0, str(beacon_sig))
    except tl.TimelockError:
        return None

    if from_cache_only:
        with db.write() as conn:
            conn.execute(
                "UPDATE anchors SET beacon = ? WHERE epoch = ? AND beacon IS NULL",
                (str(beacon_sig), epoch),
            )
            _append_audit(
                conn,
                "BEACON_FETCHED",
                {"epoch": epoch, "round": target_r0},
                checkpoint=False,
            )

    ss.set_T(T)
    return T


def maybe_release() -> bool:
    """Release tokens automatically on the first request at or after T0 while QUORUM_ARMED."""
    with ss.lock():
        snap = _current_meta_snapshot()
        if snap["state"] != "QUORUM_ARMED":
            return False
        now = int(time.time())
        if now < snap["t0"]:
            return False
        S = ss.get_S()
        if S is None:
            return False

        if snap["timelock"]:
            T = _resolve_timelock_secret(snap["epoch"], snap["r0"], now)
            if T is None:
                return False
        else:
            T = None

        epoch = snap["epoch"]
        active_v = snap["active_version"]
        sign_key = cc.sign_key_from_S(S)
        deadline = snap["t0"] + 180 * 60

        with db.write() as conn:
            # Re-check under write lock to prevent concurrent double release.
            state_now = db.get_meta("state", conn)
            if state_now != "QUORUM_ARMED":
                return False
            rows = conn.execute(
                "SELECT center, ct_hash FROM papers WHERE epoch = ? AND version = ?",
                (epoch, active_v),
            ).fetchall()
            for row in rows:
                c = int(row["center"])
                ct_hash_bytes = bytes.fromhex(row["ct_hash"])
                s1 = cc.seed(S, epoch, c, active_v)
                s2 = cc.seed2(s1, T)
                tok_raw = cc.build_token(
                    sign_key,
                    epoch,
                    c,
                    active_v,
                    now,
                    deadline,
                    s2,
                    ct_hash_bytes[:12],
                )
                tok_b64 = cc.b64u(tok_raw)
                vcode = cc.voice_encode(c, active_v, s2)
                conn.execute(
                    """
                    INSERT OR REPLACE INTO tokens (
                        center, version, token_b64, voice_code, issued_ts
                    ) VALUES (?, ?, ?, ?, ?)
                    """,
                    (c, active_v, tok_b64, vcode, now),
                )
            db.set_meta(conn, "state", "RELEASE_OPEN")
            _append_audit(
                conn,
                "RELEASE_OPEN",
                {"epoch": epoch, "version": active_v, "tokens": len(rows)},
                checkpoint=True,
            )

        ss.wipe_release_shares_keep_count()
        ss.wipe_S()
        ss.wipe_T()
        return True


@router.get("/challenge", response_model=ChallengeResponse)
def get_challenge() -> dict:
    """Issue a one-time 32-byte hex challenge nonce valid for 120 seconds."""
    return {"nonce": ss.issue_challenge(120), "expires_in": 120}


@router.get("/status", response_model=StatusResponse)
def get_status() -> dict:
    """Return current election/ceremony state, triggering release if T0 has passed."""
    maybe_release()
    conn = db.get_conn()
    try:
        snap = _current_meta_snapshot(conn)
        tok_row = conn.execute("SELECT COUNT(*) AS cnt FROM tokens").fetchone()
        tokens_count = int(tok_row["cnt"]) if tok_row is not None else 0
    finally:
        conn.close()

    tamper = forensics.tamper_mode() if forensics is not None else "off"
    return {
        "epoch": snap["epoch"],
        "state": snap["state"],
        "active_version": snap["active_version"],
        "timelock": snap["timelock"],
        "t0": snap["t0"],
        "r0": snap["r0"],
        "server_time": int(time.time()),
        "threshold": 3,
        "quorum": ss.quorum_counts(),
        "tokens_ready": snap["state"] in ("RELEASE_OPEN", "EXAM_CLOSED", "AUDIT_DONE")
        or tokens_count > 0,
        "archive_open": ss.archive_is_open(),
        "tamper": tamper,
    }


@router.get("/centers/{c}/sync", response_model=SyncResponse)
def center_sync(
    c: int,
    verified_c: int = Depends(auth.require_center_path),
) -> dict:
    """Return pinned verification metadata and both encrypted paper packages for center c."""
    del verified_c
    conn = db.get_conn()
    try:
        snap = _current_meta_snapshot(conn)
        if snap["state"] not in POST_ANCHOR_STATES:
            raise _err(
                409,
                "WRONG_STATE",
                "Center sync is available only after MERKLE_ANCHORED",
                state=snap["state"],
            )
        center_row = conn.execute(
            "SELECT id, mode FROM centers WHERE id = ?", (c,)
        ).fetchone()
        if center_row is None:
            raise _err(404, "NOT_FOUND", f"Unknown center {c}")

        pkg_rows = conn.execute(
            """
            SELECT version, ct_blob, wrapped_dek, comp_hash, leaf_index, proof_json
            FROM papers
            WHERE center = ? AND epoch = ?
            ORDER BY version ASC
            """,
            (c, snap["epoch"]),
        ).fetchall()
        if not pkg_rows:
            raise _err(404, "NOT_FOUND", f"No packages found for center {c}")
    finally:
        conn.close()

    sign_pub_b64 = snap["sign_pub"] or ""
    audit_pub_b64 = snap["audit_pub"] or ""
    sign_fpr = cc.fingerprint(cc.unb64u(sign_pub_b64)) if sign_pub_b64 else ""
    audit_fpr = cc.fingerprint(cc.unb64u(audit_pub_b64)) if audit_pub_b64 else ""

    packages = [
        {
            "version": int(row["version"]),
            "ct_blob": cc.b64u(bytes(row["ct_blob"])),
            "wrapped_dek": cc.b64u(bytes(row["wrapped_dek"])),
            "comp_hash": row["comp_hash"],
            "leaf_index": int(row["leaf_index"]),
            "proof": json.loads(row["proof_json"]),
        }
        for row in pkg_rows
    ]
    return {
        "epoch": snap["epoch"],
        "center": c,
        "mode": center_row["mode"],
        "pins": {
            "epoch": snap["epoch"],
            "root": snap["root"],
            "root_sig": snap["root_sig"],
            "sign_pub": sign_pub_b64,
            "sign_fpr": sign_fpr,
            "audit_pub": audit_pub_b64,
            "audit_fpr": audit_fpr,
            "t0": snap["t0"],
            "r0": snap["r0"],
            "timelock": snap["timelock"],
        },
        "packages": packages,
    }


@router.post("/quorum/{epoch}/shares", response_model=ShareResponse)
def submit_quorum_share(
    epoch: int,
    body: ShareRequest,
    trustee_id: int = Depends(auth.require_trustee),
    x_ghost_sig: str = Header(..., alias="X-Ghost-Sig"),
) -> dict:
    """Accept a signed trustee Shamir share for release or archive quorum."""
    maybe_release()

    try:
        share_bytes = cc.unb64u(body.share)
    except ValueError as exc:
        raise _err(422, "BAD_INPUT", f"Invalid Base64URL share: {exc}") from exc
    if len(share_bytes) != cc.SHAMIR_SHARE_LEN:
        raise _err(
            422,
            "BAD_INPUT",
            f"Share must decode to {cc.SHAMIR_SHARE_LEN} bytes",
        )
    if share_bytes[0] != trustee_id:
        raise _err(
            422,
            "BAD_SHARE",
            "Share x-coordinate does not match trustee identity",
            trustees=[trustee_id],
        )

    now = int(time.time())
    with ss.lock():
        snap = _current_meta_snapshot()
        if epoch != snap["epoch"]:
            raise _err(
                409,
                "WRONG_STATE",
                f"Active epoch is {snap['epoch']}, not {epoch}",
                state=snap["state"],
            )

        if body.kind == "release":
            if snap["state"] not in ("MERKLE_ANCHORED", "QUORUM_ARMED"):
                raise _err(
                    409,
                    "WRONG_STATE",
                    f"Release quorum not accepted in state {snap['state']}",
                    state=snap["state"],
                )
            try:
                pending = ss.add_share("release", trustee_id, share_bytes)
            except ValueError as exc:
                raise _err(
                    409,
                    "DUPLICATE",
                    f"Trustee {trustee_id} already submitted a release share",
                ) from exc

            with db.write() as conn:
                conn.execute(
                    """
                    INSERT INTO quorum_events (epoch, trustee, kind, sig, ts)
                    VALUES (?, ?, 'release', ?, ?)
                    """,
                    (epoch, trustee_id, x_ghost_sig, now),
                )

            count = ss.quorum_counts()["release"]
            if count < 3:
                return {
                    "kind": "release",
                    "count": count,
                    "threshold": 3,
                    "state": snap["state"],
                    "result": "pending",
                }

            pinned_pub = cc.unb64u(snap["sign_pub"] or "")
            trustee_list = sorted(pending.keys())
            try:
                recovered_S = cc.shamir_combine(list(pending.values())[:3])
                derived_pub = cc.ed25519_pub_bytes(cc.sign_key_from_S(recovered_S))
                if derived_pub != pinned_pub:
                    raise ValueError("SignKey public key mismatch")
                if len(pending) > 3:
                    # Also verify additional shares (4th/5th) stay consistent with S.
                    test_subset = [pending[trustee_list[0]], pending[trustee_list[1]], share_bytes]
                    extra_S = cc.shamir_combine(test_subset)
                    if extra_S != recovered_S:
                        raise ValueError("Extra share inconsistent with armed S")
            except ValueError as exc:
                if ss.get_S() is None:
                    ss.clear_shares("release")
                else:
                    ss.remove_share("release", trustee_id)
                with db.write() as conn:
                    _append_audit(
                        conn,
                        "QUORUM_BAD_SHARE",
                        {"epoch": epoch, "kind": "release", "trustees": trustee_list},
                        checkpoint=False,
                    )
                raise _err(
                    422,
                    "BAD_SHARE",
                    f"Release shares failed SignKey verification: {exc}",
                    trustees=trustee_list,
                ) from exc

            if ss.get_S() is None:
                ss.set_S(recovered_S)
            ss.mark_release_armed(trustee_list)
            if snap["state"] == "MERKLE_ANCHORED":
                with db.write() as conn:
                    db.set_meta(conn, "state", "QUORUM_ARMED")
                    _append_audit(
                        conn,
                        "QUORUM_ARMED",
                        {"epoch": epoch, "trustees": trustee_list},
                        checkpoint=True,
                    )

            released = maybe_release()
            new_state = "RELEASE_OPEN" if released else "QUORUM_ARMED"
            return {
                "kind": "release",
                "count": ss.quorum_counts()["release"],
                "threshold": 3,
                "state": new_state,
                "result": "released" if released else "armed",
            }

        # body.kind == "archive"
        if snap["state"] not in POST_ANCHOR_STATES:
            raise _err(
                409,
                "WRONG_STATE",
                f"Archive quorum not allowed in state {snap['state']}",
                state=snap["state"],
            )
        if ss.archive_is_open():
            raise _err(
                409,
                "WRONG_STATE",
                "Archive is already open",
                state=snap["state"],
            )

        try:
            pending = ss.add_share("archive", trustee_id, share_bytes)
        except ValueError as exc:
            raise _err(
                409,
                "DUPLICATE",
                f"Trustee {trustee_id} already submitted an archive share",
            ) from exc

        with db.write() as conn:
            conn.execute(
                """
                INSERT INTO quorum_events (epoch, trustee, kind, sig, ts)
                VALUES (?, ?, 'archive', ?, ?)
                """,
                (epoch, trustee_id, x_ghost_sig, now),
            )

        count = len(pending)
        if count < 3:
            return {
                "kind": "archive",
                "count": count,
                "threshold": 3,
                "state": snap["state"],
                "result": "pending",
            }

        trustee_list = sorted(pending.keys())
        conn = db.get_conn()
        try:
            row = conn.execute(
                "SELECT blob FROM archive WHERE epoch = ?", (epoch,)
            ).fetchone()
        finally:
            conn.close()
        if row is None:
            raise _err(404, "NOT_FOUND", f"No sealed archive for epoch {epoch}")

        try:
            recovered_A = cc.shamir_combine(list(pending.values()))
            archive_obj = cc.open_archive(recovered_A, epoch, bytes(row["blob"]))
        except (ValueError, InvalidTag) as exc:
            ss.clear_shares("archive")
            with db.write() as conn:
                _append_audit(
                    conn,
                    "QUORUM_BAD_SHARE",
                    {"epoch": epoch, "kind": "archive", "trustees": trustee_list},
                    checkpoint=False,
                )
            raise _err(
                422,
                "BAD_SHARE",
                f"Archive shares failed decryption verification: {exc}",
                trustees=trustee_list,
            ) from exc

        ss.set_A(recovered_A)
        ss.set_open_archive(archive_obj)
        ss.mark_archive_open(trustee_list)
        with db.write() as conn:
            _append_audit(
                conn,
                "ARCHIVE_OPEN",
                {"epoch": epoch, "trustees": trustee_list},
                checkpoint=False,
            )
        return {
            "kind": "archive",
            "count": len(trustee_list),
            "threshold": 3,
            "state": snap["state"],
            "result": "archive_open",
        }


@router.post("/compromise", response_model=CompromiseResponse)
def submit_compromise_switch(
    body: CompromiseRequest,
    trustee_id: int = Depends(auth.require_trustee),
    x_ghost_sig: str = Header(..., alias="X-Ghost-Sig"),
) -> dict:
    """Collect 3 signed trustee approvals to switch active paper version from 1 to 2."""
    maybe_release()
    if body.revoke != 1 or body.new != 2:
        raise _err(422, "BAD_INPUT", "Only switch from version 1 to 2 is supported")

    now = int(time.time())
    with ss.lock():
        snap = _current_meta_snapshot()
        if body.epoch != snap["epoch"]:
            raise _err(
                409,
                "WRONG_STATE",
                f"Active epoch is {snap['epoch']}, not {body.epoch}",
                state=snap["state"],
            )
        if snap["state"] not in ("MERKLE_ANCHORED", "QUORUM_ARMED"):
            raise _err(
                409,
                "WRONG_STATE",
                f"Version switch refused in state {snap['state']}",
                state=snap["state"],
            )
        if snap["active_version"] == 2:
            raise _err(
                409,
                "WRONG_STATE",
                "Active version is already 2",
                state=snap["state"],
            )

        try:
            votes = ss.add_switch_vote(
                trustee_id, body.epoch, body.revoke, body.new, x_ghost_sig, now
            )
        except ValueError as exc:
            raise _err(
                409,
                "DUPLICATE",
                f"Trustee {trustee_id} already approved version switch",
            ) from exc

        with db.write() as conn:
            conn.execute(
                """
                INSERT INTO quorum_events (epoch, trustee, kind, sig, ts)
                VALUES (?, ?, 'switch', ?, ?)
                """,
                (body.epoch, trustee_id, x_ghost_sig, now),
            )

            count = len(votes)
            if count < 3:
                return {
                    "count": count,
                    "threshold": 3,
                    "switched": False,
                    "active_version": 1,
                }

            signers = sorted(v["trustee"] for v in votes)
            conn.execute("UPDATE centers SET active_version = 2")
            db.set_meta(conn, "active_version", "2")
            conn.execute(
                """
                INSERT INTO compromise_events (scope, revoked_v, new_v, signers, ts)
                VALUES ('global', 1, 2, ?, ?)
                """,
                (json.dumps(signers), now),
            )
            _append_audit(
                conn,
                "VERSION_SWITCH",
                {"epoch": body.epoch, "revoked": 1, "new": 2, "signers": signers},
                checkpoint=True,
            )
            return {
                "count": count,
                "threshold": 3,
                "switched": True,
                "active_version": 2,
            }


def _fetch_release_row(epoch: int, c: int) -> tuple[dict[str, Any], Any]:
    maybe_release()
    conn = db.get_conn()
    try:
        snap = _current_meta_snapshot(conn)
        if snap["epoch"] == 0 or epoch != snap["epoch"]:
            raise _err(404, "NOT_FOUND", f"Unknown epoch {epoch}")

        center_row = conn.execute("SELECT id FROM centers WHERE id = ?", (c,)).fetchone()
        if center_row is None:
            raise _err(404, "NOT_FOUND", f"Unknown center {c}")

        now = int(time.time())
        if snap["state"] == "QUORUM_ARMED" and now < snap["t0"]:
            raise _err(
                409,
                "RELEASE_NOT_BEFORE_T0",
                "Quorum armed, but release is blocked until T0",
                t0=snap["t0"],
                server_time=now,
            )
        if snap["state"] not in ("RELEASE_OPEN", "EXAM_CLOSED", "AUDIT_DONE"):
            raise _err(
                409,
                "NOT_RELEASED",
                f"Release tokens not available in state {snap['state']}",
            )

        tok_row = conn.execute(
            "SELECT token_b64, voice_code, version FROM tokens WHERE center = ? AND version = ?",
            (c, snap["active_version"]),
        ).fetchone()
        if tok_row is None:
            raise _err(409, "NOT_RELEASED", "Token has not been generated yet")
        return snap, tok_row
    finally:
        conn.close()


@router.get("/release/{epoch}/{c}", response_model=ReleaseResponse)
def get_center_release_token(
    epoch: int,
    c: int,
    verified_c: int = Depends(auth.require_center_path),
) -> dict:
    """Return signed 116-byte Base64URL release token for authenticated center c."""
    del verified_c
    _, tok_row = _fetch_release_row(epoch, c)
    tok_b64 = tok_row["token_b64"]
    return {
        "token": tok_b64,
        "bytes": cc.TOKEN_LEN,
        "chars": len(tok_b64),
        "version": int(tok_row["version"]),
    }


@router.get("/release/{epoch}/{c}/codes", response_model=CodesResponse)
def get_admin_release_codes(
    epoch: int,
    c: int,
    _admin: dict = Depends(auth.require_admin),
) -> dict:
    """Admin view returning QR token, SMS form, and Crockford voice code for center c."""
    _, tok_row = _fetch_release_row(epoch, c)
    tok_b64 = tok_row["token_b64"]
    voice_code = tok_row["voice_code"]
    return {
        "center": c,
        "version": int(tok_row["version"]),
        "token": tok_b64,
        "sms": f"GP1 {tok_b64}",
        "voice": voice_code,
        "bytes": cc.TOKEN_LEN,
        "chars": len(tok_b64),
        "voice_chars": len(voice_code.replace("-", "")),
    }


@router.post("/receipts", response_model=ReceiptsResponse)
def post_receipts(
    body: ReceiptsRequest,
    center_id: int = Depends(auth.require_center_self),
) -> dict:
    """Store center unlock and reopen receipts."""
    now = int(time.time())
    with db.write() as conn:
        snap = _current_meta_snapshot(conn)
        if snap["state"] not in ("RELEASE_OPEN", "EXAM_CLOSED", "AUDIT_DONE"):
            raise _err(
                409,
                "WRONG_STATE",
                f"Receipts not accepted in state {snap['state']}",
                state=snap["state"],
            )
        for item in body.receipts:
            reopens_json = json.dumps(
                [r.model_dump() for r in item.reopens], separators=(",", ":")
            )
            conn.execute(
                """
                INSERT INTO receipts (
                    center, nonce, unlock_ts, code_type, reopens_json, received_ts
                ) VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(center, nonce) DO UPDATE SET
                    reopens_json = excluded.reopens_json,
                    received_ts = excluded.received_ts
                """,
                (
                    center_id,
                    item.nonce,
                    item.unlock_ts,
                    item.code_type,
                    reopens_json,
                    now,
                ),
            )
        _append_audit(
            conn,
            "RECEIPT",
            {"center": center_id, "count": len(body.receipts)},
            checkpoint=False,
        )
    return {"stored": len(body.receipts)}


@router.post("/archive/close", response_model=ArchiveCloseResponse)
def close_archive_endpoint(_admin: dict = Depends(auth.require_admin)) -> dict:
    """Wipe A and opened archive from RAM."""
    ss.close_archive()
    with db.write() as conn:
        epoch = int(db.get_meta("epoch", conn) or 0)
        if epoch > 0:
            _append_audit(conn, "ARCHIVE_CLOSE", {"epoch": epoch}, checkpoint=False)
    return {"archive_open": False}


# --- P2 only endpoints (404 while TIMELOCK=off) ---


@router.post("/timelock/demo", response_model=TimelockDemoResponse)
def create_timelock_demo(
    body: TimelockDemoRequest,
    _admin: dict = Depends(auth.require_admin),
) -> dict:
    if not tl.is_enabled():
        raise _err(404, "NOT_FOUND", "Time-lock demo is disabled when TIMELOCK=off")
    if not body.text:
        raise _err(422, "BAD_INPUT", "text must not be empty")
    demo_delay_s = int(db.get_setting("TIMELOCK_DEMO_DELAY_S", "60") or "60")
    target_ts = int(time.time()) + demo_delay_s
    target_round = tl.compute_r0(target_ts)
    unlock_at = tl.round_unlock_time(target_round)
    ct_t = tl.encrypt(body.text.encode("utf-8"), target_round)
    demo_id = hashlib.sha256(f"{unlock_at}:{target_round}:{ct_t}".encode("utf-8")).hexdigest()[:16]
    while len(_DEMO_ITEMS) >= 200:
        _DEMO_ITEMS.pop(next(iter(_DEMO_ITEMS)))
    _DEMO_ITEMS[demo_id] = {
        "round": target_round,
        "unlock_at": unlock_at,
        "ct_t": ct_t,
        "text": None,
        "relay_has_beacon": False,
    }
    return {"id": demo_id, "round": target_round, "unlock_at": unlock_at}


@router.get("/timelock/demo/{demo_id}", response_model=TimelockDemoStatus)
def get_timelock_demo(
    demo_id: str,
    _admin: dict = Depends(auth.require_admin),
) -> dict:
    if not tl.is_enabled():
        raise _err(404, "NOT_FOUND", "Time-lock demo is disabled when TIMELOCK=off")
    item = _DEMO_ITEMS.get(demo_id)
    if item is None:
        raise _err(404, "NOT_FOUND", f"Unknown demo id {demo_id}")

    if item["text"] is not None:
        return {
            "status": "open",
            "relay_has_beacon": True,
            "seconds_left": 0,
            "text": item["text"],
        }

    target_round = int(item["round"])
    beacon_sig = _BEACON_CACHE.get(target_round)
    if beacon_sig is None:
        fetched = tl.fetch_beacon(target_round)
        if fetched.get("ok") and fetched.get("signature"):
            beacon_sig = str(fetched["signature"])
            _BEACON_CACHE[target_round] = beacon_sig
            item["relay_has_beacon"] = True

    if beacon_sig is not None:
        try:
            plain_bytes = tl.decrypt(item["ct_t"], target_round, beacon_sig)
            item["text"] = plain_bytes.decode("utf-8")
            item["relay_has_beacon"] = True
            return {
                "status": "open",
                "relay_has_beacon": True,
                "seconds_left": 0,
                "text": item["text"],
            }
        except tl.TimelockError:
            pass

    seconds_left = max(0, int(item["unlock_at"] - time.time()))
    return {
        "status": "locked",
        "relay_has_beacon": bool(item["relay_has_beacon"]),
        "seconds_left": seconds_left,
        "text": None,
    }


@router.post("/beacon", response_model=BeaconResponse)
def post_beacon(
    body: BeaconRequest,
    _admin: dict = Depends(auth.require_admin),
) -> dict:
    if not tl.is_enabled():
        raise _err(404, "NOT_FOUND", "Beacon endpoint disabled when TIMELOCK=off")

    try:
        verified = tl.verify_beacon(body.round, body.signature)
    except tl.BadBeaconError as exc:
        raise _err(422, "BAD_BEACON", str(exc)) from exc

    verified_round = int(verified["round"])
    sig_hex = str(verified["signature"])
    _BEACON_CACHE[verified_round] = sig_hex

    for item in _DEMO_ITEMS.values():
        if int(item["round"]) == verified_round and item["text"] is None:
            item["relay_has_beacon"] = True
            try:
                plain_bytes = tl.decrypt(item["ct_t"], verified_round, sig_hex)
                item["text"] = plain_bytes.decode("utf-8")
            except tl.TimelockError:
                pass

    with ss.lock():
        snap = _current_meta_snapshot()
        epoch = snap["epoch"]
        if epoch > 0:
            conn = db.get_conn()
            try:
                row = conn.execute(
                    "SELECT r0, ct_t FROM anchors WHERE epoch = ?",
                    (epoch,),
                ).fetchone()
            finally:
                conn.close()
            if row is not None and row["r0"] == verified_round and row["ct_t"]:
                try:
                    T = tl.decrypt(str(row["ct_t"]), verified_round, sig_hex)
                except tl.BadBeaconError as exc:
                    raise _err(422, "BAD_BEACON", str(exc)) from exc
                except tl.TimelockError as exc:
                    raise _err(409, "WRONG_STATE", str(exc), state=snap["state"]) from exc
                with db.write() as conn:
                    conn.execute(
                        "UPDATE anchors SET beacon = ? WHERE epoch = ?",
                        (sig_hex, epoch),
                    )
                    _append_audit(
                        conn,
                        "BEACON_ACCEPTED",
                        {"epoch": epoch, "round": verified_round},
                        checkpoint=False,
                    )
                ss.set_T(T)
                maybe_release()

    return {"ok": True}
