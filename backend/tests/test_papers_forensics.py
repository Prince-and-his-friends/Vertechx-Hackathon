"""Comprehensive test suite for Prince's modules: seeder, paper_engine, merkle_ledger, audit_logger, forensics, and routers."""

from __future__ import annotations

import base64
import hashlib
import json
import os
import sqlite3
import struct
import sys
import types
from collections import Counter
from contextlib import contextmanager
from pathlib import Path

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import audit_logger, forensics, merkle_ledger, paper_engine, seeder
from backend.routers import audit_routes, forensics_routes, paper_routes


def _b64u(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode("ascii")


def _create_temp_db(db_path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE IF NOT EXISTS centers (id INTEGER PRIMARY KEY, mode TEXT, auth_pub TEXT, active_version INTEGER);
        CREATE TABLE IF NOT EXISTS papers (
            center INTEGER, version INTEGER, epoch INTEGER,
            ct_blob BLOB, ct_hash TEXT, comp_hash TEXT,
            wrapped_dek BLOB, leaf_index INTEGER, proof_json TEXT,
            PRIMARY KEY (center, version)
        );
        CREATE TABLE IF NOT EXISTS anchors (
            epoch INTEGER PRIMARY KEY, root TEXT, root_sig TEXT,
            external_ref TEXT, r0 INTEGER, ct_t BLOB, beacon TEXT,
            anchor_json TEXT, chain_head TEXT
        );
        CREATE TABLE IF NOT EXISTS reports (epoch INTEGER, kind TEXT, json TEXT);
        CREATE TABLE IF NOT EXISTS audit_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT, epoch INTEGER, ts INTEGER,
            type TEXT, data_json TEXT, prev_hash TEXT, hash TEXT, checkpoint_sig TEXT
        );
        CREATE TABLE IF NOT EXISTS audit_keys (epoch INTEGER PRIMARY KEY, priv TEXT, pub TEXT);
        CREATE TABLE IF NOT EXISTS forensic_results (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, json TEXT);
        """
    )
    conn.commit()
    return conn


@pytest.fixture(scope="module")
def generated_bundle():
    bank = paper_engine.generate_bank(2026)
    centers = paper_engine.generate_centers()
    wk = hashlib.sha256(b"test-watermark-key").digest()
    epoch = 1
    papers, fairness = paper_engine.generate_papers(bank, epoch, wk)
    return {
        "bank": bank,
        "bank_by_id": {q["id"]: q for q in bank},
        "centers": centers,
        "wk": wk,
        "epoch": epoch,
        "papers": papers,
        "fairness": fairness,
    }


def _populate_merkle_and_archive(conn: sqlite3.Connection, bundle: dict, artifacts_dir: Path) -> tuple[dict, bytes, str]:
    bank = bundle["bank"]
    bank_by_id = bundle["bank_by_id"]
    epoch = bundle["epoch"]
    papers = bundle["papers"]
    wk = bundle["wk"]

    sign_priv = Ed25519PrivateKey.generate()
    sign_pub_b = sign_priv.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
    sign_pub_b64 = _b64u(sign_pub_b)

    audit_pub_b = audit_logger.init_epoch(conn, epoch)
    audit_pub_b64 = _b64u(audit_pub_b)

    leaves = [b""] * 1000
    paper_meta: dict[tuple[int, int], tuple[bytes, bytes, bytes, int]] = {}
    paper_questions_arch: dict[str, list[list[int]]] = {}
    salts_arch: dict[str, str] = {}
    answer_keys_arch: dict[str, list[int]] = {}

    for v in (1, 2):
        for c in range(1, 501):
            items = papers[(c, v)]
            plain = paper_engine.render_paper_json(bank_by_id, epoch, c, v, items)
            # Deterministic synthetic ciphertext bytes for test fixture
            ct_blob = hashlib.sha256(plain).digest() + plain[:64]
            ct_sha = hashlib.sha256(ct_blob).digest()
            salt16 = hashlib.sha256(f"salt-{epoch}-{c}-{v}".encode()).digest()[:16]
            ch = merkle_ledger.comp_hash(salt16, items)
            idx = merkle_ledger.leaf_index(c, v)
            lf = merkle_ledger.leaf(epoch, c, v, ch, ct_sha)
            leaves[idx] = lf
            paper_meta[(c, v)] = (ct_blob, ct_sha, ch, idx)

            key = f"{c}-{v}"
            paper_questions_arch[key] = [[qid, perm] for qid, perm in items]
            salts_arch[key] = salt16.hex()
            answer_keys_arch[key] = paper_engine.answer_key(bank_by_id, items)

    root, proofs = merkle_ledger.build_tree(leaves)
    root_hex = root.hex()
    root_sig = _b64u(sign_priv.sign(b"GHOST-ROOT-V1" + struct.pack(">I", epoch) + root))

    for (c, v), (ct_blob, ct_sha, ch, idx) in paper_meta.items():
        conn.execute(
            "INSERT INTO papers (center, version, epoch, ct_blob, ct_hash, comp_hash, wrapped_dek, leaf_index, proof_json) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                c,
                v,
                epoch,
                ct_blob,
                ct_sha.hex(),
                ch.hex(),
                b"0" * 60,
                idx,
                json.dumps([p.hex() for p in proofs[idx]]),
            ),
        )

    anchor_obj = {
        "epoch": epoch,
        "root": root_hex,
        "root_sig": root_sig,
        "sign_pub": sign_pub_b64,
        "sign_fpr": paper_routes._fingerprint(sign_pub_b),
        "audit_pub": audit_pub_b64,
        "audit_fpr": paper_routes._fingerprint(audit_pub_b),
        "r0": None,
        "t0": 9999999999,
    }
    artifacts_dir.mkdir(parents=True, exist_ok=True)
    (artifacts_dir / f"anchor_{epoch}.json").write_text(json.dumps(anchor_obj), encoding="utf-8")

    conn.execute(
        "INSERT INTO anchors (epoch, root, root_sig, external_ref, r0, anchor_json) VALUES (?, ?, ?, ?, ?, ?)",
        (epoch, root_hex, root_sig, None, None, json.dumps(anchor_obj)),
    )
    conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('epoch', ?)", (str(epoch),))
    conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('sign_pub', ?)", (sign_pub_b64,))
    conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('audit_pub', ?)", (audit_pub_b64,))
    conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('root', ?)", (root_hex,))
    conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('root_sig', ?)", (root_sig,))
    conn.execute(
        "INSERT INTO reports (epoch, kind, json) VALUES (?, 'fairness', ?)",
        (epoch, json.dumps(bundle["fairness"])),
    )
    audit_logger.append(conn, "MERKLE_ANCHORED", {"root": root_hex}, checkpoint=True, epoch=epoch)
    conn.commit()

    archive = {
        "questions": bank,
        "paper_questions": paper_questions_arch,
        "salts": salts_arch,
        "answer_keys": answer_keys_arch,
        "watermark_key": wk.hex(),
    }
    return archive, root, root_hex


# ---------------------------------------------------------------------------
# 1. Bank & paper engine tests
# ---------------------------------------------------------------------------

def test_bank_and_centers_constraints(generated_bundle):
    bank = generated_bundle["bank"]
    centers = generated_bundle["centers"]

    assert len(centers) == 500
    assert sum(1 for c in centers if c["mode"] == "online") == 400
    assert sum(1 for c in centers if c["mode"] == "offline") == 100
    assert all(c["mode"] == "online" for c in centers if c["id"] <= 400)
    assert all(c["mode"] == "offline" for c in centers if c["id"] >= 401)

    assert len(bank) == 3000
    topic_counts = Counter(q["topic"] for q in bank)
    assert len(topic_counts) == 10
    assert all(cnt == 300 for cnt in topic_counts.values())

    setter_counts = Counter(q["setter"] for q in bank)
    assert len(setter_counts) == 40
    assert all(cnt == 75 for cnt in setter_counts.values())

    for q in bank:
        assert len(q["options"]) == 4
        assert q["options"] == sorted(q["options"])
        assert 0 <= q["correct_idx"] <= 3
        if q["setter"] <= 20:
            assert q["group"] == "A"
        else:
            assert q["group"] == "B"

    # Each (group, topic) has 50 easy, 67 medium, 33 hard
    for grp in ("A", "B"):
        for topic in seeder.TOPICS:
            bc = Counter(q["bucket"] for q in bank if q["group"] == grp and q["topic"] == topic)
            assert bc == {"easy": 50, "medium": 67, "hard": 33}

    # Distinctness < 80
    max_ratio = seeder.validate_bank_distinctness(bank, threshold=80.0)
    assert max_ratio < 80.0


def test_papers_constraints_irt_and_watermark(generated_bundle):
    bank = generated_bundle["bank"]
    bank_by_id = generated_bundle["bank_by_id"]
    papers = generated_bundle["papers"]
    fairness = generated_bundle["fairness"]
    epoch = generated_bundle["epoch"]
    wk = generated_bundle["wk"]

    # Independent validator passes
    paper_engine.validate_all(bank, papers, epoch, wk)

    # IRT spread <= 0.5 at -1, 0, +1 for both versions + sensitivity shape
    for v_str in ("1", "2"):
        for theta_str in ("-1", "0", "1"):
            assert fairness["versions"][v_str]["theta"][theta_str]["spread"] <= 0.5
    assert fairness["sensitivity"] is not None
    assert fairness["sensitivity"]["runs"] == 20
    assert set(fairness["sensitivity"]["worst"].keys()) == {"-1", "0", "1"}

    # Watermark determinism & non-canonical invariant
    for (c, v), items in papers.items():
        for qid, perm_idx in items:
            q = bank_by_id[qid]
            if q["permutable"]:
                assert 1 <= perm_idx <= 23
            else:
                assert perm_idx == 0

    # Render JSON has no answers; answer_key matches remapped option text
    sample_items = papers[(7, 1)]
    raw_json = paper_engine.render_paper_json(bank_by_id, epoch, 7, 1, sample_items)
    parsed = json.loads(raw_json.decode("utf-8"))
    assert parsed["epoch"] == epoch
    assert parsed["center"] == 7
    assert parsed["version"] == 1
    assert len(parsed["questions"]) == 90
    assert "correct_idx" not in raw_json.decode("utf-8")

    ak = paper_engine.answer_key(bank_by_id, sample_items)
    assert len(ak) == 90
    for q_obj, (qid, _), ans_i in zip(parsed["questions"], sample_items, ak):
        canonical_correct = bank_by_id[qid]["options"][bank_by_id[qid]["correct_idx"]]
        assert q_obj["options"][ans_i] == canonical_correct


# ---------------------------------------------------------------------------
# 2. Merkle tests
# ---------------------------------------------------------------------------

def test_merkle_tree_proofs_and_tamper_detection(tmp_path: Path, generated_bundle):
    db_path = tmp_path / "merkle.db"
    artifacts_dir = tmp_path / "artifacts"
    conn = _create_temp_db(db_path)
    try:
        archive, root, root_hex = _populate_merkle_and_archive(conn, generated_bundle, artifacts_dir)
        epoch = generated_bundle["epoch"]

        # Verify external anchor signature
        ext = merkle_ledger.load_external_anchor(epoch, artifacts_dir=artifacts_dir)
        assert ext is not None
        assert merkle_ledger.verify_anchor_signature(ext)

        # Verify every 10-hash proof in DB
        rows = conn.execute("SELECT center, version, ct_blob, comp_hash, leaf_index, proof_json FROM papers").fetchall()
        assert len(rows) == 1000
        for r in rows:
            ct_sha = hashlib.sha256(bytes(r["ct_blob"])).digest()
            lf = merkle_ledger.leaf(epoch, r["center"], r["version"], bytes.fromhex(r["comp_hash"]), ct_sha)
            proof = json.loads(r["proof_json"])
            assert len(proof) == 10
            assert merkle_ledger.verify_proof(lf, r["leaf_index"], proof, root_hex)

        # Clean recompute matches root with zero bad indices
        rec_root, bad = merkle_ledger.recompute_root(conn, archive, epoch, artifacts_dir=artifacts_dir)
        assert rec_root == root
        assert bad == []

        target_idx = merkle_ledger.leaf_index(7, 1)

        # 1) Edit one paper_questions q_id in archive
        orig_item = list(archive["paper_questions"]["7-1"][0])
        archive["paper_questions"]["7-1"][0][0] = (orig_item[0] % 3000) + 1
        rec_root, bad = merkle_ledger.recompute_root(conn, archive, epoch, artifacts_dir=artifacts_dir)
        assert rec_root != root
        assert bad == [target_idx]
        archive["paper_questions"]["7-1"][0] = orig_item

        # 2) Edit one perm_idx in archive
        archive["paper_questions"]["7-1"][0][1] = (orig_item[1] + 1) % 24
        rec_root, bad = merkle_ledger.recompute_root(conn, archive, epoch, artifacts_dir=artifacts_dir)
        assert rec_root != root
        assert bad == [target_idx]
        archive["paper_questions"]["7-1"][0] = orig_item

        # 3) Flip one ciphertext byte in SQLite
        row7 = conn.execute("SELECT ct_blob FROM papers WHERE center = 7 AND version = 1").fetchone()
        orig_blob = bytes(row7["ct_blob"])
        mod_blob = bytearray(orig_blob)
        mod_blob[0] ^= 0xFF
        conn.execute("UPDATE papers SET ct_blob = ? WHERE center = 7 AND version = 1", (bytes(mod_blob),))
        rec_root, bad = merkle_ledger.recompute_root(conn, archive, epoch, artifacts_dir=artifacts_dir)
        assert rec_root != root
        assert bad == [target_idx]
        conn.execute("UPDATE papers SET ct_blob = ? WHERE center = 7 AND version = 1", (orig_blob,))
    finally:
        conn.close()


def test_merkle_against_shared_test_vectors_if_present():
    vec_path = Path("shared/test_vectors.json")
    if not vec_path.is_file():
        pytest.skip("shared/test_vectors.json not generated yet (Zaahid's gen_vectors.py)")
    data = json.loads(vec_path.read_text(encoding="utf-8"))
    merkle_cases = [c for c in data.get("cases", []) if c.get("kind") == "merkle"]
    if not merkle_cases:
        pytest.skip("shared/test_vectors.json has no merkle cases yet")
    for case in merkle_cases:
        ver = case.get("ver", case.get("version"))
        if "pad_leaf_hex" in case:
            assert merkle_ledger.PAD_LEAF.hex() == case["pad_leaf_hex"]
        if "items" in case and "salt_hex" in case:
            ch = merkle_ledger.comp_hash(bytes.fromhex(case["salt_hex"]), case["items"])
            assert ch.hex() == case["comp_hash_hex"]
        else:
            ch = bytes.fromhex(case.get("comp_hash_hex", case.get("comp_hash")))

        if "ct_blob_b64u" in case:
            ct_sha = hashlib.sha256(merkle_ledger._unb64u(case["ct_blob_b64u"])).digest()
        else:
            ct_sha = bytes.fromhex(case.get("ct_sha256_hex", case.get("ct_hash")))

        lf = merkle_ledger.leaf(case["epoch"], case["center"], ver, ch, ct_sha)
        expected_ok = case.get("expect", "pass") == "pass"
        if expected_ok and ("leaf_hex" in case or "leaf" in case):
            assert lf.hex() == case.get("leaf_hex", case.get("leaf"))
        proof = case.get("proof_hex", case.get("proof"))
        root = case.get("root_hex", case.get("root"))
        assert merkle_ledger.verify_proof(lf, case["index"], proof, root) == expected_ok
        if expected_ok and "root_sig_b64u" in case and "sign_pub_b64u" in case:
            assert merkle_ledger.verify_anchor_signature(
                {
                    "epoch": case["epoch"],
                    "root": root,
                    "root_sig": case["root_sig_b64u"],
                    "sign_pub": case["sign_pub_b64u"],
                }
            )


# ---------------------------------------------------------------------------
# 3. Audit chain tests
# ---------------------------------------------------------------------------

def test_audit_chain_detects_edit_delete_reorder_forged_sig_and_soft_reset(tmp_path: Path):
    db_path = tmp_path / "audit.db"
    conn = _create_temp_db(db_path)
    try:
        epoch = 1
        audit_logger.init_epoch(conn, epoch)
        conn.execute("INSERT INTO meta (key, value) VALUES ('epoch', '1')")

        h1 = audit_logger.append(conn, "BANK_LOCKED", {"papers": 1000}, checkpoint=True, epoch=epoch, ts=1000)
        h2 = audit_logger.append(conn, "SHARE_RECEIVED", {"trustee": 1}, checkpoint=False, epoch=epoch, ts=1001)
        h3 = audit_logger.append(conn, "SOFT_RESET", {"reason": "drill"}, checkpoint=True, epoch=epoch, ts=1002)
        h4 = audit_logger.append(conn, "QUORUM_ARMED", {"count": 3}, checkpoint=True, epoch=epoch, ts=1003)
        conn.commit()

        assert audit_logger.head(conn, epoch=epoch) == h4
        res = audit_logger.verify(conn, epoch=epoch)
        assert res["ok"] is True
        assert res["length"] == 4
        assert res["checkpoints"] == 3
        assert res["checkpoints_ok"] is True

        # 1) Edit row 2 data_json
        conn.execute("UPDATE audit_log SET data_json = '{\"trustee\":9}' WHERE id = 2")
        bad_edit = audit_logger.verify(conn, epoch=epoch)
        assert bad_edit["ok"] is False
        assert bad_edit["first_bad_id"] == 2
        conn.execute("UPDATE audit_log SET data_json = '{\"trustee\":1}' WHERE id = 2")

        # 2) Delete row 2
        row2 = dict(conn.execute("SELECT * FROM audit_log WHERE id = 2").fetchone())
        conn.execute("DELETE FROM audit_log WHERE id = 2")
        bad_del = audit_logger.verify(conn, epoch=epoch)
        assert bad_del["ok"] is False
        assert bad_del["first_bad_id"] == 3
        conn.execute(
            "INSERT INTO audit_log (id, epoch, ts, type, data_json, prev_hash, hash, checkpoint_sig) "
            "VALUES (:id, :epoch, :ts, :type, :data_json, :prev_hash, :hash, :checkpoint_sig)",
            row2,
        )

        # 3) Reorder rows 2 and 3 (swap contents keeping ids 2 and 3)
        row3 = dict(conn.execute("SELECT * FROM audit_log WHERE id = 3").fetchone())
        conn.execute(
            "UPDATE audit_log SET ts=?, type=?, data_json=?, prev_hash=?, hash=?, checkpoint_sig=? WHERE id = 2",
            (row3["ts"], row3["type"], row3["data_json"], row3["prev_hash"], row3["hash"], row3["checkpoint_sig"]),
        )
        conn.execute(
            "UPDATE audit_log SET ts=?, type=?, data_json=?, prev_hash=?, hash=?, checkpoint_sig=? WHERE id = 3",
            (row2["ts"], row2["type"], row2["data_json"], row2["prev_hash"], row2["hash"], row2["checkpoint_sig"]),
        )
        bad_reord = audit_logger.verify(conn, epoch=epoch)
        assert bad_reord["ok"] is False
        assert bad_reord["first_bad_id"] == 2
        # Restore rows 2 and 3
        conn.execute(
            "UPDATE audit_log SET ts=?, type=?, data_json=?, prev_hash=?, hash=?, checkpoint_sig=? WHERE id = 2",
            (row2["ts"], row2["type"], row2["data_json"], row2["prev_hash"], row2["hash"], row2["checkpoint_sig"]),
        )
        conn.execute(
            "UPDATE audit_log SET ts=?, type=?, data_json=?, prev_hash=?, hash=?, checkpoint_sig=? WHERE id = 3",
            (row3["ts"], row3["type"], row3["data_json"], row3["prev_hash"], row3["hash"], row3["checkpoint_sig"]),
        )

        # 4) Forged checkpoint signature on row 3
        orig_sig = row3["checkpoint_sig"]
        bad_sig = _b64u(b"\x00" * 64)
        conn.execute("UPDATE audit_log SET checkpoint_sig = ? WHERE id = 3", (bad_sig,))
        bad_ckpt = audit_logger.verify(conn, epoch=epoch)
        assert bad_ckpt["ok"] is False
        assert bad_ckpt["checkpoints_ok"] is False
        assert bad_ckpt["first_bad_id"] == 3
        conn.execute("UPDATE audit_log SET checkpoint_sig = ? WHERE id = 3", (orig_sig,))

        assert audit_logger.verify(conn, epoch=epoch)["ok"] is True
    finally:
        conn.close()


# ---------------------------------------------------------------------------
# 4. Forensics unit, presets, gate & tamper tests
# ---------------------------------------------------------------------------

def test_option_evidence_unit_values():
    o_hit = forensics.option_evidence([1] * 9 + [0] * 3)
    o_miss = forensics.option_evidence([0] * 12)
    assert abs(o_hit - 20.2) < 0.15
    assert abs(o_miss - (-1.5)) < 0.15


def test_forensics_presets_and_gates(tmp_path: Path, generated_bundle):
    db_path = tmp_path / "forensics.db"
    artifacts_dir = tmp_path / "artifacts"
    presets_dir = artifacts_dir / "presets"
    conn = _create_temp_db(db_path)

    try:
        archive, _, _ = _populate_merkle_and_archive(conn, generated_bundle, artifacts_dir)
        epoch = generated_bundle["epoch"]

        forensics.make_presets(
            generated_bundle["bank"],
            generated_bundle["papers"],
            epoch,
            presets_dir,
        )

        # Refuses when archive is closed
        with pytest.raises(forensics.ForensicsGateError) as exc_closed:
            forensics.analyze_with_gate(conn, None, epoch, "1. dummy", artifacts_dir=artifacts_dir)
        assert exc_closed.value.code == "ARCHIVE_CLOSED"

        # Run all 10 presets through the gate
        preset_files = sorted(presets_dir.glob("*.json"))
        assert len(preset_files) == 10

        for pf in preset_files:
            pdata = json.loads(pf.read_text(encoding="utf-8"))
            res = forensics.analyze_with_gate(
                conn,
                archive,
                epoch,
                pdata["text"],
                artifacts_dir=artifacts_dir,
            )
            assert res["disclaimer"] == "A result names a paper copy, never a guilty person."
            assert res["verdict"] == pdata["expected_verdict"], f"{pdata['id']}: {res['verdict']} != {pdata['expected_verdict']}"

            if pdata["id"] in ("clean", "altered", "reordered_full", "reordered_partial", "excerpt_3"):
                assert (res["candidates"][0]["center"], res["candidates"][0]["version"]) == (7, 1)
            if pdata["id"] == "collusion_2":
                assert res["tier"] == "HIGH"
                cov_pairs = {(m["center"], m["version"]) for m in res["cover"]}
                assert (7, 1) in cov_pairs and (123, 1) in cov_pairs
            if pdata["id"] == "collusion_3":
                cov_pairs = {(m["center"], m["version"]) for m in res["cover"]}
                assert {(7, 1), (123, 1), (250, 1)}.issubset(cov_pairs)
            if pdata["id"] == "excerpt_3":
                assert res["tier"] != "HIGH"

        # Tamper mode: paper_questions
        forensics.set_tamper_mode("paper_questions", conn=conn, archive=archive, epoch=epoch)
        with pytest.raises(forensics.ForensicsGateError) as exc_pq:
            forensics.analyze_with_gate(
                conn,
                archive,
                epoch,
                json.loads((presets_dir / "clean.json").read_text())["text"],
                artifacts_dir=artifacts_dir,
            )
        assert exc_pq.value.code == "TAMPER_DETECTED"
        assert {"center": 7, "version": 1} in exc_pq.value.extra["bad_leaves"]

        # Tamper mode: ciphertext
        forensics.set_tamper_mode("ciphertext", conn=conn, archive=archive, epoch=epoch)
        with pytest.raises(forensics.ForensicsGateError) as exc_ct:
            forensics.analyze_with_gate(
                conn,
                archive,
                epoch,
                json.loads((presets_dir / "clean.json").read_text())["text"],
                artifacts_dir=artifacts_dir,
            )
        assert exc_ct.value.code == "TAMPER_DETECTED"
        assert {"center": 7, "version": 1} in exc_ct.value.extra["bad_leaves"]

        # Toggle off restores cleanly
        forensics.set_tamper_mode("off", conn=conn, archive=archive, epoch=epoch)
        res_ok = forensics.analyze_with_gate(
            conn,
            archive,
            epoch,
            json.loads((presets_dir / "clean.json").read_text())["text"],
            artifacts_dir=artifacts_dir,
        )
        assert res_ok["verdict"] == "SINGLE_SOURCE"

        # reset_results clears table
        forensics.reset_results(conn, archive=archive)
        cnt = conn.execute("SELECT COUNT(*) FROM forensic_results").fetchone()[0]
        assert cnt == 0
    finally:
        forensics._restore_tamper(conn=conn)
        conn.close()


# ---------------------------------------------------------------------------
# 5. FastAPI router tests (mocked database / session_state / auth / config)
# ---------------------------------------------------------------------------

def test_routers_end_to_end(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, generated_bundle):
    db_path = tmp_path / "router.db"
    artifacts_dir = tmp_path / "artifacts"
    presets_dir = artifacts_dir / "presets"
    conn = _create_temp_db(db_path)
    archive, _, _ = _populate_merkle_and_archive(conn, generated_bundle, artifacts_dir)
    forensics.make_presets(generated_bundle["bank"], generated_bundle["papers"], 1, presets_dir)
    conn.close()

    # Fake backend.database, backend.config, backend.session_state, backend.auth
    from typing import Any
    fake_db: Any = types.ModuleType("backend.database")

    def _get_conn():
        c = sqlite3.connect(str(db_path))
        c.row_factory = sqlite3.Row
        return c

    @contextmanager
    def _write():
        c = _get_conn()
        try:
            yield c
            c.commit()
        finally:
            c.close()

    fake_db.get_conn = _get_conn
    fake_db.write = _write

    fake_cfg: Any = types.ModuleType("backend.config")
    fake_cfg.settings = lambda: types.SimpleNamespace(artifacts_dir=str(artifacts_dir))

    state_holder: dict[str, Any] = {"archive": archive}
    fake_ss: Any = types.ModuleType("backend.session_state")
    fake_ss.get_open_archive = lambda: state_holder["archive"]

    fake_auth: Any = types.ModuleType("backend.auth")
    fake_auth.verify_bearer = lambda tok: {"username": "admin1", "role": "admin"} if tok == "adm" else (
        {"username": "analyst1", "role": "analyst"} if tok == "ana" else None
    )

    monkeypatch.setitem(sys.modules, "backend.database", fake_db)
    monkeypatch.setitem(sys.modules, "backend.config", fake_cfg)
    monkeypatch.setitem(sys.modules, "backend.session_state", fake_ss)
    monkeypatch.setitem(sys.modules, "backend.auth", fake_auth)

    app = FastAPI()
    app.include_router(paper_routes.router, prefix="/api")
    app.include_router(forensics_routes.router, prefix="/api")
    app.include_router(audit_routes.router, prefix="/api")
    client = TestClient(app)

    # Public routes
    r_fair = client.get("/api/fairness")
    assert r_fair.status_code == 200
    assert r_fair.json()["constraints"]["papers"] == 1000

    r_anc = client.get("/api/anchor")
    assert r_anc.status_code == 200
    assert r_anc.json()["epoch"] == 1
    assert len(r_anc.json()["proof"] if "proof" in r_anc.json() else r_anc.json()["root"]) == 64

    r_mp = client.get("/api/merkle/proof/7/1")
    assert r_mp.status_code == 200
    assert r_mp.json()["ok"] is True
    assert len(r_mp.json()["proof"]) == 10

    # Auth enforcement
    assert client.get("/api/forensics/presets").status_code == 401
    assert client.post("/api/forensics/tamper", json={"mode": "off"}, headers={"Authorization": "Bearer ana"}).status_code == 403

    # Analyst presets & analyze
    r_pre = client.get("/api/forensics/presets", headers={"Authorization": "Bearer ana"})
    assert r_pre.status_code == 200
    assert len(r_pre.json()) == 10

    r_an = client.post(
        "/api/forensics/analyze",
        json={"preset": "collusion_2"},
        headers={"Authorization": "Bearer ana"},
    )
    assert r_an.status_code == 200
    assert r_an.json()["verdict"] == "MIXED_SOURCES"

    # Tamper & Merkle alert
    r_tamper = client.post(
        "/api/forensics/tamper",
        json={"mode": "ciphertext"},
        headers={"Authorization": "Bearer adm"},
    )
    assert r_tamper.status_code == 200
    r_blocked = client.post(
        "/api/forensics/analyze",
        json={"preset": "clean"},
        headers={"Authorization": "Bearer ana"},
    )
    assert r_blocked.status_code == 409
    assert r_blocked.json()["detail"]["error"] == "TAMPER_DETECTED"

    # Tamper off -> works again
    assert client.post("/api/forensics/tamper", json={"mode": "off"}, headers={"Authorization": "Bearer adm"}).status_code == 200
    assert client.post("/api/forensics/analyze", json={"preset": "clean"}, headers={"Authorization": "Bearer ana"}).status_code == 200

    # Closed archive -> 409 ARCHIVE_CLOSED
    state_holder["archive"] = None
    r_closed = client.post(
        "/api/forensics/analyze",
        json={"preset": "clean"},
        headers={"Authorization": "Bearer ana"},
    )
    assert r_closed.status_code == 409
    assert r_closed.json()["detail"]["error"] == "ARCHIVE_CLOSED"

    # Audit routes
    r_aud = client.get("/api/audit", headers={"Authorization": "Bearer ana"})
    assert r_aud.status_code == 200
    assert len(r_aud.json()["entries"]) >= 1

    r_ver = client.post("/api/audit/verify", headers={"Authorization": "Bearer ana"})
    assert r_ver.status_code == 200
    assert r_ver.json()["ok"] is True


def test_parse_leaked_text_variants():
    sample = (
        "Q1) First stem line\n\n"
        "(a) opt one\n(b) opt two\n(c) opt three\n(d) opt four\n\n"
        "2. Second stem line\n"
        "A. alpha\nB. beta\nC. gamma\nD. delta\n"
        "3: Third stem line\n"
        "1) one\n2) two\n3) three\n4) four"
    )
    items = forensics.parse_leaked_text(sample)
    assert len(items) == 3
    assert items[0]["stem"] == "First stem line"
    assert items[0]["options"] == ["opt one", "opt two", "opt three", "opt four"]
    assert items[1]["stem"] == "Second stem line"
    assert items[1]["options"] == ["alpha", "beta", "gamma", "delta"]
    assert items[2]["stem"] == "Third stem line"
    assert items[2]["options"] == ["one", "two", "three", "four"]


def test_forensics_inconclusive_cases(generated_bundle):
    bank = generated_bundle["bank"]
    bank_by_id = generated_bundle["bank_by_id"]
    papers = generated_bundle["papers"]
    archive = {
        "questions": bank,
        "paper_questions": {f"{c}-{v}": [[q, p] for q, p in items] for (c, v), items in papers.items()},
        "salts": {},
        "answer_keys": {},
        "watermark_key": generated_bundle["wk"].hex(),
    }

    # 1) <= 2 matched questions -> INCONCLUSIVE
    p7 = papers[(7, 1)]
    two_blocks = []
    for idx, (qid, perm) in enumerate(p7[:2], start=1):
        q = bank_by_id[qid]
        opts = [q["options"][i] for i in paper_engine.PERMS[perm]]
        two_blocks.append(f"{idx}. {q['text']}\nA) {opts[0]}\nB) {opts[1]}\nC) {opts[2]}\nD) {opts[3]}")
    res_two = forensics.analyze_archive_leak("\n\n".join(two_blocks), archive, "00" * 32)
    assert res_two["verdict"] == "INCONCLUSIVE"
    assert res_two["tier"] is None

    # 2) Near-tie (gap < 1.0): 3 canonical-ordered questions shared identically by two papers
    p7_qids = [qid for qid, _ in p7]
    shared_3 = None
    for c_alt in range(1, 501):
        if c_alt == 7:
            continue
        alt_set = {qid for qid, _ in papers[(c_alt, 1)]}
        common = [qid for qid in p7_qids if qid in alt_set]
        if len(common) >= 3:
            shared_3 = common[:3]
            break
    assert shared_3 is not None
    tie_blocks = []
    for idx, qid in enumerate(shared_3, start=1):
        q = bank_by_id[qid]
        tie_blocks.append(
            f"{idx}. {q['text']}\nA) {q['options'][0]}\nB) {q['options'][1]}\nC) {q['options'][2]}\nD) {q['options'][3]}"
        )
    res_tie = forensics.analyze_archive_leak("\n\n".join(tie_blocks), archive, "00" * 32)
    assert res_tie["verdict"] == "INCONCLUSIVE"
    assert res_tie["gap"] < 1.0
    assert res_tie["tier"] is None


def test_audit_first_row_delete_and_multi_soft_reset(tmp_path: Path):
    conn = _create_temp_db(tmp_path / "audit_multi.db")
    try:
        epoch = 2
        audit_logger.init_epoch(conn, epoch)
        conn.execute("INSERT INTO meta (key, value) VALUES ('epoch', '2')")
        assert audit_logger.verify(conn, epoch=epoch)["ok"] is True

        audit_logger.append(conn, "MERKLE_ANCHORED", {"epoch": epoch}, checkpoint=True, epoch=epoch, ts=100)
        audit_logger.append(conn, "SOFT_RESET", {"epoch": epoch, "n": 1}, checkpoint=True, epoch=epoch, ts=101)
        audit_logger.append(conn, "SOFT_RESET", {"epoch": epoch, "n": 2}, checkpoint=True, epoch=epoch, ts=102)
        audit_logger.append(conn, "AUDIT_DONE", {"epoch": epoch}, checkpoint=True, epoch=epoch, ts=103)
        conn.commit()

        v_ok = audit_logger.verify(conn, epoch=epoch)
        assert v_ok["ok"] is True
        assert v_ok["length"] == 4
        assert v_ok["checkpoints"] == 4

        # Deleting genesis row 1 must be caught
        conn.execute("DELETE FROM audit_log WHERE id = 1")
        v_del = audit_logger.verify(conn, epoch=epoch)
        assert v_del["ok"] is False
        assert v_del["first_bad_id"] == 2
    finally:
        conn.close()


def test_generate_bank_retries_distinctness_collision(monkeypatch: pytest.MonkeyPatch):
    calls: list[int] = []
    orig_gen = seeder.generate_bank
    orig_val = seeder.validate_bank_distinctness

    def _fake_gen(rng_seed: int = 2026):
        calls.append(rng_seed)
        return orig_gen(rng_seed)

    def _fake_val(bank, threshold: float = 80.0):
        if len(calls) == 1:
            raise ValueError("Simulated distinctness collision")
        return orig_val(bank, threshold=threshold)

    monkeypatch.setattr(seeder, "generate_bank", _fake_gen)
    monkeypatch.setattr(seeder, "validate_bank_distinctness", _fake_val)

    bank = paper_engine.generate_bank(9000)
    assert len(bank) == 3000
    assert calls == [9000, 9001]


def test_parse_and_analyze_center_pwa_copy_paste(generated_bundle):
    bank = generated_bundle["bank"]
    bank_by_id = generated_bundle["bank_by_id"]
    papers = generated_bundle["papers"]
    archive = {
        "questions": bank,
        "paper_questions": {f"{c}-{v}": [[q, p] for q, p in items] for (c, v), items in papers.items()},
        "salts": {},
        "answer_keys": {},
        "watermark_key": generated_bundle["wk"].hex(),
    }

    # Exact DOM selection copy-paste format produced by CenterPWA.jsx
    dom_blocks = []
    for pos, (qid, perm) in enumerate(papers[(401, 1)][:25], start=1):
        q = bank_by_id[qid]
        opts = [q["options"][i] for i in paper_engine.PERMS[perm]]
        dom_blocks.append(
            f"Q{pos}\n{q['topic']}\nCenter 401 · Seat 1 (ABC1234) · ID #{qid}\n\n"
            f"{q['text']}\n\n"
            f"A.\n{opts[0]}\n\nB.\n{opts[1]}\n\nC.\n{opts[2]}\n\nD.\n{opts[3]}"
        )
    dom_text = "\n\n".join(dom_blocks)
    parsed = forensics.parse_leaked_text(dom_text)
    assert len(parsed) == 25
    assert all(len(item["options"]) == 4 for item in parsed)

    res = forensics.analyze_archive_leak(dom_text, archive, "00" * 32)
    assert res["verdict"] == "SINGLE_SOURCE"
    assert res["tier"] == "HIGH"
    assert (res["candidates"][0]["center"], res["candidates"][0]["version"]) == (401, 1)
    assert (res["cover"][0]["center"], res["cover"][0]["version"]) == (401, 1)





