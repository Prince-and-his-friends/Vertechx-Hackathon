"""Setup ceremony pipeline (CONTRACT §9) for GHOST PAPER."""

from __future__ import annotations

import gc
import hashlib
import json
import secrets
import time
from pathlib import Path
from typing import Any

import qrcode

from backend import auth
from backend import analytics
from backend import crypto_core as cc
from backend import database as db
from backend import session_state as ss
from backend import timelock as tl

try:
    from backend import audit_logger, forensics, merkle_ledger, paper_engine  # type: ignore[import-not-found]
except ImportError:  # C0 stubs not merged yet
    audit_logger = forensics = merkle_ledger = paper_engine = None  # type: ignore[assignment]

QR_DEMO_CENTERS = {1, 7, 123, 401}
TOTAL_LEAVES = 1000
MAX_BANK_ATTEMPTS = 8


class ConstraintFailedError(RuntimeError):
    """Raised when paper generation violates a hard constraint."""

    def __init__(self, diagnostics: Any) -> None:
        super().__init__(f"Hard constraint failed: {diagnostics}")
        self.diagnostics = diagnostics


def _require_prince_modules() -> None:
    missing = [
        name
        for name, mod in (
            ("paper_engine", paper_engine),
            ("merkle_ledger", merkle_ledger),
            ("audit_logger", audit_logger),
            ("forensics", forensics),
        )
        if mod is None
    ]
    if missing:
        raise RuntimeError(
            f"Missing teammate modules ({', '.join(missing)}); merge C0/Prince branch first."
        )


def _pad_leaf() -> bytes:
    return hashlib.sha256(b"\x02" + b"EMPTY").digest()


def _write_qr_png(payload_str: str, path: Path) -> None:
    img = qrcode.make(payload_str)
    img.save(path)


def run(
    epoch: int,
    timelock: bool | None = None,
    *,
    rng_seed: int | None = None,
) -> dict[str, Any]:
    """Execute full setup ceremony for a new epoch and best-effort wipe all secrets."""
    _require_prince_modules()
    t_start = time.perf_counter()

    use_timelock = tl.is_enabled() if timelock is None else bool(timelock)
    artifacts_dir = Path(db.get_setting("ARTIFACTS_DIR", "artifacts") or "artifacts")
    cards_dir = artifacts_dir / "cards"
    presets_dir = artifacts_dir / "presets"
    artifacts_dir.mkdir(parents=True, exist_ok=True)
    cards_dir.mkdir(parents=True, exist_ok=True)
    presets_dir.mkdir(parents=True, exist_ok=True)

    # Clear RAM-only state and ensure admin/analyst users exist before setup transaction.
    ss.reset_all()
    auth.ensure_users()

    seed_val = secrets.randbits(64) if rng_seed is None else rng_seed

    wk_buf: bytearray | None = None
    S_buf: bytearray | None = None
    A_buf: bytearray | None = None
    T_buf: bytearray | None = None
    center_Fs: dict[int, bytearray] = {}
    trustee_seeds: list[bytearray] = []
    bank: list[dict[str, Any]] | None = None
    bank_by_id: dict[int, dict[str, Any]] | None = None
    papers: dict[tuple[int, int], list[tuple[int, int]]] | None = None
    archive_obj: dict[str, Any] | None = None
    s_shares: list[bytes] | None = None
    a_shares: list[bytes] | None = None
    leaves_by_index: list[bytes] | None = None
    answer_keys: dict[tuple[int, int], list[int]] | None = None
    salts: dict[tuple[int, int], bytes] | None = None

    try:
        with db.write() as conn:
            # Clear prior tamper demo state and operational rows from prior epochs.
            if forensics is not None and hasattr(forensics, "reset_results"):
                forensics.reset_results(conn)
            for tbl in (
                "papers",
                "centers",
                "trustees",
                "tokens",
                "quorum_events",
                "compromise_events",
                "receipts",
                "forensic_results",
            ):
                conn.execute(f"DELETE FROM {tbl}")
            conn.execute("DELETE FROM archive WHERE epoch = ?", (epoch,))
            conn.execute("DELETE FROM anchors WHERE epoch = ?", (epoch,))
            conn.execute("DELETE FROM reports WHERE epoch = ?", (epoch,))
            conn.execute("DELETE FROM audit_keys WHERE epoch = ?", (epoch,))
            conn.execute("DELETE FROM audit_log WHERE epoch = ?", (epoch,))

            # Step 0: AuditKey first, state INIT.
            audit_pub_raw = audit_logger.init_epoch(conn, epoch)
            audit_pub_b64 = cc.b64u(audit_pub_raw)
            audit_fpr = cc.fingerprint(audit_pub_raw)

            db.set_meta(conn, "epoch", str(epoch))
            db.set_meta(conn, "state", "INIT")
            db.set_meta(conn, "timelock", "on" if use_timelock else "off")
            db.set_meta(conn, "active_version", "1")
            db.set_meta(conn, "audit_pub", audit_pub_b64)
            db.set_meta(conn, "t0", None)
            db.set_meta(conn, "r0", None)
            db.set_meta(conn, "sign_pub", None)
            db.set_meta(conn, "root", None)
            db.set_meta(conn, "root_sig", None)

            # Step 1: Question bank & centers (retry distinctness rejections cleanly).
            last_bank_err: Exception | None = None
            for attempt in range(MAX_BANK_ATTEMPTS):
                attempt_seed = (
                    (seed_val + attempt) & ((1 << 64) - 1)
                    if rng_seed is not None
                    else (secrets.randbits(64) if attempt > 0 else seed_val)
                )
                try:
                    bank = paper_engine.generate_bank(attempt_seed)
                    break
                except ValueError as exc:
                    last_bank_err = exc
            else:
                raise ConstraintFailedError(
                    {"stage": "generate_bank", "error": str(last_bank_err)}
                ) from last_bank_err
            centers = paper_engine.generate_centers()
            bank_by_id = {int(q["id"]): q for q in bank}

            # Step 2: Watermark key + 1,000 papers + fairness validation.
            wk_buf = bytearray(secrets.token_bytes(32))
            try:
                papers, fairness = paper_engine.generate_papers(
                    bank, epoch, bytes(wk_buf)
                )
            except ConstraintFailedError:
                raise
            except Exception as exc:
                raise ConstraintFailedError(
                    getattr(exc, "diagnostics", None) or str(exc)
                ) from exc

            conn.execute(
                "INSERT OR REPLACE INTO reports (epoch, kind, json) VALUES (?, ?, ?)",
                (epoch, "fairness", json.dumps(fairness, separators=(",", ":"))),
            )
            analytics.persist_and_compute_all(conn, epoch, bank, papers)
            db.set_meta(conn, "state", "BANK_LOCKED")
            audit_logger.append(
                conn,
                "BANK_LOCKED",
                {"epoch": epoch, "papers": len(papers), "centers": len(centers)},
                checkpoint=True,
            )

            # Step 3: Release secret S, Archive secret A, optional timelock T & R0.
            S_buf = bytearray(secrets.token_bytes(32))
            A_buf = bytearray(secrets.token_bytes(32))
            delay_s = int(db.get_setting("T0_DELAY_S", "180") or "180")

            if use_timelock:
                t0: int = int(time.time()) + delay_s
                r0: int | None = tl.compute_r0(t0)
                T_buf = bytearray(secrets.token_bytes(32))
                ct_t: str | None = tl.encrypt(bytes(T_buf), r0)
            else:
                t0 = 0  # Computed after heavy setup IO so full T0_DELAY_S remains.
                r0 = None
                T_buf = None
                ct_t = None

            # Step 4: Per-center secret F and AuthPub.
            for ctr in centers:
                cid = int(ctr["id"])
                mode = str(ctr["mode"])
                f_buf = bytearray(secrets.token_bytes(32))
                center_Fs[cid] = f_buf
                auth_priv = cc.auth_key_from_F(bytes(f_buf))
                auth_pub_b64 = cc.b64u(cc.ed25519_pub_bytes(auth_priv))
                conn.execute(
                    "INSERT INTO centers (id, mode, auth_pub, active_version) VALUES (?, ?, ?, 1)",
                    (cid, mode, auth_pub_b64),
                )

            # Step 5: Encrypt all (center, version) papers and compute leaves.
            pad = _pad_leaf()
            leaves_by_index = [pad] * TOTAL_LEAVES
            salts = {}
            answer_keys = {}
            sealed_rows: list[tuple[int, int, bytes, str, str, bytes, int]] = []

            for (c, v), items in sorted(papers.items()):
                plain = paper_engine.render_paper_json(bank_by_id, epoch, c, v, items)
                s1 = cc.seed(bytes(S_buf), epoch, c, v)
                s2 = cc.seed2(s1, bytes(T_buf) if T_buf is not None else None)
                ct_blob, wdek = cc.seal_paper(plain, center_Fs[c], s2, epoch, c, v)
                ct_hash_bytes = hashlib.sha256(ct_blob).digest()
                salt16 = secrets.token_bytes(16)
                comp = merkle_ledger.comp_hash(salt16, items)
                leaf_bytes = merkle_ledger.leaf(epoch, c, v, comp, ct_hash_bytes)
                leaf_idx = (v - 1) * 500 + (c - 1)
                if not (0 <= leaf_idx < TOTAL_LEAVES):
                    raise ValueError(f"leaf_index out of bounds for ({c}, {v}): {leaf_idx}")

                leaves_by_index[leaf_idx] = leaf_bytes
                salts[(c, v)] = salt16
                answer_keys[(c, v)] = paper_engine.answer_key(bank_by_id, items)
                sealed_rows.append(
                    (c, v, ct_blob, ct_hash_bytes.hex(), comp.hex(), wdek, leaf_idx)
                )
                del plain, s1, s2

            db.set_meta(conn, "state", "PAPERS_SEALED")
            audit_logger.append(
                conn,
                "PAPERS_SEALED",
                {"epoch": epoch, "sealed": len(sealed_rows)},
                checkpoint=True,
            )

            # Step 6: Build Merkle tree, sign root, store papers.
            root, proofs = merkle_ledger.build_tree(leaves_by_index)
            sign_key = cc.sign_key_from_S(bytes(S_buf))
            sign_pub_bytes = cc.ed25519_pub_bytes(sign_key)
            sign_pub_b64 = cc.b64u(sign_pub_bytes)
            sign_fpr = cc.fingerprint(sign_pub_bytes)
            root_sig = cc.sign_root(sign_key, epoch, root)
            root_sig_b64 = cc.b64u(root_sig)
            root_hex = root.hex()
            root_fpr = cc.fingerprint(root)

            for c, v, ct_blob, ct_hash_hex, comp_hex, wdek, leaf_idx in sealed_rows:
                proof_hex = [p.hex() for p in proofs[leaf_idx]]
                conn.execute(
                    """
                    INSERT INTO papers (
                        center, version, epoch, ct_blob, ct_hash,
                        comp_hash, wrapped_dek, leaf_index, proof_json
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        c,
                        v,
                        epoch,
                        ct_blob,
                        ct_hash_hex,
                        comp_hex,
                        wdek,
                        leaf_idx,
                        json.dumps(proof_hex, separators=(",", ":")),
                    ),
                )

            db.set_meta(conn, "r0", None if r0 is None else str(r0))
            db.set_meta(conn, "sign_pub", sign_pub_b64)
            db.set_meta(conn, "root", root_hex)
            db.set_meta(conn, "root_sig", root_sig_b64)

            # Step 7: Seal archive under A.
            archive_obj = {
                "questions": bank,
                "paper_questions": {
                    f"{c}-{v}": items for (c, v), items in sorted(papers.items())
                },
                "salts": {f"{c}-{v}": salts[(c, v)].hex() for (c, v) in sorted(salts)},
                "answer_keys": {
                    f"{c}-{v}": answer_keys[(c, v)]
                    for (c, v) in sorted(answer_keys)
                },
                "watermark_key": bytes(wk_buf).hex(),
            }
            archive_blob = cc.seal_archive(bytes(A_buf), epoch, archive_obj)
            conn.execute(
                "INSERT INTO archive (epoch, blob) VALUES (?, ?)",
                (epoch, archive_blob),
            )

            # Step 8: Generate forensic presets BEFORE the wipe.
            forensics.make_presets(bank, papers, epoch, str(presets_dir))

            # Step 9: Shamir 3-of-5 split of S and A + TrusteeKeys + cards & QR PNGs.
            s_shares = cc.shamir_split(bytes(S_buf), n=5, k=3)
            a_shares = cc.shamir_split(bytes(A_buf), n=5, k=3)

            for i in range(1, 6):
                tk_seed = bytearray(secrets.token_bytes(32))
                trustee_seeds.append(tk_seed)
                tk_pub = cc.ed25519_pub_bytes(cc.ed25519_from_seed(bytes(tk_seed)))
                conn.execute(
                    "INSERT INTO trustees (id, trustee_pub) VALUES (?, ?)",
                    (i, cc.b64u(tk_pub)),
                )
                t_card = {
                    "t": "trustee",
                    "e": epoch,
                    "i": i,
                    "k": cc.b64u(bytes(tk_seed)),
                    "rs": cc.b64u(s_shares[i - 1]),
                    "as": cc.b64u(a_shares[i - 1]),
                }
                t_card_str = json.dumps(t_card, separators=(",", ":"))
                (cards_dir / f"trustee_{i}.json").write_text(
                    t_card_str, encoding="utf-8"
                )
                _write_qr_png(t_card_str, cards_dir / f"trustee_{i}.png")

            for cid, f_buf in sorted(center_Fs.items()):
                c_card = {
                    "t": "center",
                    "e": epoch,
                    "c": cid,
                    "f": cc.b64u(bytes(f_buf)),
                }
                c_card_str = json.dumps(c_card, separators=(",", ":"))
                (cards_dir / f"center_{cid}.json").write_text(
                    c_card_str, encoding="utf-8"
                )
                if cid in QR_DEMO_CENTERS:
                    _write_qr_png(c_card_str, cards_dir / f"center_{cid}.png")

            # Finalize T0 (when TIMELOCK=off), write anchor row + anchor JSON, and transition to MERKLE_ANCHORED.
            if not use_timelock:
                t0 = int(time.time()) + delay_s
            anchor_obj = {
                "epoch": epoch,
                "root": root_hex,
                "root_fpr": root_fpr,
                "root_sig": root_sig_b64,
                "sign_pub": sign_pub_b64,
                "sign_fpr": sign_fpr,
                "audit_pub": audit_pub_b64,
                "audit_fpr": audit_fpr,
                "r0": r0,
                "t0": t0,
                "timelock": use_timelock,
            }
            anchor_json_str = json.dumps(anchor_obj, indent=2) + "\n"
            conn.execute(
                """
                INSERT INTO anchors (
                    epoch, root, root_sig, external_ref, r0, ct_t, beacon, anchor_json
                ) VALUES (?, ?, ?, NULL, ?, ?, NULL, ?)
                """,
                (epoch, root_hex, root_sig_b64, r0, ct_t, anchor_json_str),
            )
            (artifacts_dir / f"anchor_{epoch}.json").write_text(
                anchor_json_str, encoding="utf-8"
            )
            db.set_meta(conn, "t0", str(t0))

            # Step 11: Final state MERKLE_ANCHORED checkpoint.
            db.set_meta(conn, "state", "MERKLE_ANCHORED")
            audit_logger.append(
                conn,
                "MERKLE_ANCHORED",
                {"epoch": epoch, "root": root_hex},
                checkpoint=True,
            )

        elapsed_s = round(time.perf_counter() - t_start, 3)
        return {
            "epoch": epoch,
            "state": "MERKLE_ANCHORED",
            "t0": t0,
            "r0": r0,
            "root": root_hex,
            "elapsed_s": elapsed_s,
        }
    finally:
        # Step 10: Best-effort memory wipe.
        cc.zero_bytes(wk_buf)
        cc.zero_bytes(S_buf)
        cc.zero_bytes(A_buf)
        cc.zero_bytes(T_buf)
        for f_buf in center_Fs.values():
            cc.zero_bytes(f_buf)
        for tk_buf in trustee_seeds:
            cc.zero_bytes(tk_buf)
        center_Fs.clear()
        trustee_seeds.clear()
        del bank, bank_by_id, papers, archive_obj, s_shares, a_shares
        del leaves_by_index, answer_keys, salts
        gc.collect()
