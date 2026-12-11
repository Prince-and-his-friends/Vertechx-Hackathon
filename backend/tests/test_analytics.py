"""Comprehensive tests for locked bank/setter specs, 1,000-paper validation, difficulty calibration, and 499,500 pairwise comparisons."""

from __future__ import annotations

import hashlib
import json
import sqlite3
from collections import Counter
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import analytics, auth, database as db, paper_engine, seeder
from backend.routers import paper_routes


def _build_full_fixture(tmp_path: Path):
    db_file = tmp_path / "analytics_test.db"
    import os

    old_db = os.environ.get("GHOST_DB")
    old_admin = os.environ.get("ADMIN_PASSWORD")
    os.environ["GHOST_DB"] = str(db_file)
    os.environ["ADMIN_PASSWORD"] = "test-admin-pw"
    db.init_db()
    auth.ensure_users()

    bank = paper_engine.generate_bank(2026)
    wk = hashlib.sha256(b"analytics-watermark").digest()
    epoch = 1
    papers, fairness = paper_engine.generate_papers(bank, epoch, wk)

    with db.write() as conn:
        db.set_meta(conn, "epoch", str(epoch))
        db.set_meta(conn, "state", "MERKLE_ANCHORED")
        conn.execute(
            "INSERT OR REPLACE INTO reports (epoch, kind, json) VALUES (?, 'fairness', ?)",
            (epoch, json.dumps(fairness)),
        )
        diff_rep, sim_rep = analytics.persist_and_compute_all(conn, epoch, bank, papers)

    return bank, papers, fairness, diff_rep, sim_rep, db_file, old_db, old_admin


def test_locked_bank_setter_and_1000_paper_validation(tmp_path):
    bank, papers, fairness, diff_rep, sim_rep, _, old_db, old_admin = _build_full_fixture(tmp_path)
    import os

    try:
        # Question bank exact constraints
        assert len(bank) == 3000
        qids = {q["id"] for q in bank}
        assert qids == set(range(1, 3001))
        setter_counts = Counter(q["setter"] for q in bank)
        assert len(setter_counts) == 40
        assert all(setter_counts[s] == 75 for s in range(1, 41))

        # Papers exact constraints
        assert len(papers) == 1000
        bank_by_id = {q["id"]: q for q in bank}
        total_assign = 0
        setter_totals = Counter()
        for (c, v), items in papers.items():
            assert len(items) == 90
            paper_qids = [qid for qid, _ in items]
            assert len(set(paper_qids)) == 90
            topics = Counter(bank_by_id[qid]["topic"] for qid in paper_qids)
            assert len(topics) == 10 and all(cnt == 9 for cnt in topics.values())
            for topic in seeder.TOPICS:
                t_b = Counter(
                    bank_by_id[qid]["bucket"] for qid in paper_qids if bank_by_id[qid]["topic"] == topic
                )
                assert t_b["easy"] == 3 and t_b["medium"] == 4 and t_b["hard"] == 2
            p_setters = Counter(bank_by_id[qid]["setter"] for qid in paper_qids)
            assert max(p_setters.values()) <= 6
            setter_totals.update(p_setters)
            total_assign += len(items)
            # Answer key valid
            ak = paper_engine.answer_key(bank_by_id, items)
            assert len(ak) == 90 and all(0 <= idx < 4 for idx in ak)

        assert total_assign == 90000
        assert all(setter_totals[s] > 0 for s in range(1, 41))
        assert sum(setter_totals.values()) == 90000

        # Validation & separation vs Monte Carlo sensitivity
        val = fairness["validation"]
        assert val["papers_validated"] == 1000
        assert val["papers_passing"] == 1000
        assert val["papers_failing"] == 0
        assert val["total_assignments"] == 90000
        assert val["contributing_setters"] == 40
        assert val["missing_setters"] == []
        assert val["empirical_student_data"] is False
        assert val["max_observed_spread"] <= 0.5

        sens = fairness["sensitivity"]
        assert sens["runs"] == 20
        assert sens["mode"] == "MONTE_CARLO_SIMULATION"
        assert sens["empirical"] is False

        # All 40 setters reflected accurately in fairness report
        assert len(fairness["setter_exposure"]["all"]) == 40
        assert sum(item["total_contributions"] for item in fairness["setter_exposure"]["all"]) == 90000
        assert all(item["total_contributions"] > 0 and item["max_in_any_paper"] <= 6 for item in fairness["setter_exposure"]["all"])
    finally:
        if old_db is None:
            os.environ.pop("GHOST_DB", None)
        else:
            os.environ["GHOST_DB"] = old_db
        if old_admin is None:
            os.environ.pop("ADMIN_PASSWORD", None)
        else:
            os.environ["ADMIN_PASSWORD"] = old_admin


def test_pairwise_499500_conservation_law_and_metrics(tmp_path):
    bank, papers, _, _, sim_rep, _, old_db, old_admin = _build_full_fixture(tmp_path)
    import os

    try:
        assert sim_rep["papers_compared"] == 1000
        assert sim_rep["unique_pairs_evaluated"] == 499500
        assert sim_rep["expected_pairs"] == 499500
        assert sim_rep["status"] == "COMPLETE"
        assert sim_rep["threshold_pct"] == 25.0
        assert sim_rep["threshold_metric"] == "directional_overlap"

        # Exact combinatorial conservation check over all 499,500 pairs:
        # sum_{i<j} |A_i ∩ A_j| MUST equal sum_{q=1..3000} n_q * (n_q - 1) // 2
        q_freq = Counter()
        for items in papers.values():
            for qid, _ in items:
                q_freq[qid] += 1
        exact_total_shared = sum(cnt * (cnt - 1) // 2 for cnt in q_freq.values())
        hist_total_shared = sum(item["shared"] * item["count"] for item in sim_rep["shared_histogram"])
        hist_total_pairs = sum(item["count"] for item in sim_rep["shared_histogram"])

        assert hist_total_pairs == 499500
        assert hist_total_shared == exact_total_shared

        # Verify Jaccard != Directional Overlap and exact formulas on top_20_pairs
        assert len(sim_rep["top_20_pairs"]) == 20
        for p in sim_rep["top_20_pairs"]:
            sh = p["shared_questions"]
            expected_ov = round((sh / 90.0) * 100.0, 2)
            expected_ja = round((sh / (180.0 - sh)) * 100.0, 2)
            assert p["overlap_pct"] == expected_ov
            assert p["jaccard_pct"] == expected_ja
            assert p["paper_a"] < p["paper_b"] or (p["version_a"], p["center_a"]) < (p["version_b"], p["center_b"])
    finally:
        if old_db is None:
            os.environ.pop("GHOST_DB", None)
        else:
            os.environ["GHOST_DB"] = old_db
        if old_admin is None:
            os.environ.pop("ADMIN_PASSWORD", None)
        else:
            os.environ["ADMIN_PASSWORD"] = old_admin


def test_difficulty_calibration_reproducibility_and_api_routes(tmp_path):
    bank, _, _, diff_rep, _, db_file, old_db, old_admin = _build_full_fixture(tmp_path)
    import os

    try:
        assert diff_rep["available"] is True
        assert diff_rep["empirical_student_data"] is False
        assert diff_rep["score_type"] == "COMPUTATIONAL_ESTIMATE"
        m = diff_rep["metrics"]
        assert m["total_questions"] == 3000
        assert m["matching_count"] + m["mismatching_count"] == 3000
        assert m["distribution"]["teacher"] == {"easy": 1000, "medium": 1340, "hard": 660}
        assert len(diff_rep["points"]) == 3000

        # Check database rows match bank & contain no leaked stem/answer secrets
        conn = sqlite3.connect(str(db_file))
        q_count = conn.execute("SELECT COUNT(*) FROM question_stats WHERE epoch = 1").fetchone()[0]
        p_count = conn.execute("SELECT COUNT(*) FROM paper_qids WHERE epoch = 1").fetchone()[0]
        cols = [r[1] for r in conn.execute("PRAGMA table_info(question_stats)").fetchall()]
        conn.close()
        assert q_count == 3000
        assert p_count == 90000
        assert "text" not in cols and "options" not in cols and "correct_idx" not in cols

        # Verify routes work cleanly and return zero secret strings
        app = FastAPI()
        app.include_router(paper_routes.router, prefix="/api")
        client = TestClient(app)

        r_dash = client.get("/api/analytics/dashboard")
        assert r_dash.status_code == 200
        dash = r_dash.json()
        assert dash["fairness"]["validation"]["papers_validated"] == 1000
        assert dash["difficulty"]["metrics"]["total_questions"] == 3000
        assert dash["similarity"]["unique_pairs_evaluated"] == 499500

        r_peer = client.get("/api/analytics/similarity/paper/1/1")
        assert r_peer.status_code == 200
        peer_data = r_peer.json()
        assert peer_data["peers_compared"] == 999
        assert len(peer_data["same_version_distribution"]) == 499

        # Admin recompute endpoint works with valid admin bearer token
        tok, _ = auth.create_bearer_token("admin", "admin")
        r_re = client.post("/api/analytics/recompute", headers={"Authorization": f"Bearer {tok}"})
        assert r_re.status_code == 200
        r_prog = client.get("/api/analytics/progress")
        assert r_prog.status_code == 200
        assert r_prog.json()["total"] == 499500
    finally:
        if old_db is None:
            os.environ.pop("GHOST_DB", None)
        else:
            os.environ["GHOST_DB"] = old_db
        if old_admin is None:
            os.environ.pop("ADMIN_PASSWORD", None)
        else:
            os.environ["ADMIN_PASSWORD"] = old_admin


def test_dotenv_persistent_passwords_and_token_secret(tmp_path, monkeypatch):
    monkeypatch.delenv("ADMIN_PASSWORD", raising=False)
    monkeypatch.delenv("ANALYST_PASSWORD", raising=False)
    monkeypatch.delenv("AUTH_TOKEN_SECRET", raising=False)
    env_file = tmp_path / ".env"
    env_file.write_text(
        "ADMIN_PASSWORD=persist-admin-pw\nANALYST_PASSWORD=persist-analyst-pw\nAUTH_TOKEN_SECRET=super-persistent-test-secret-0123456789\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("GHOST_DB", str(tmp_path / "persist_auth.db"))
    monkeypatch.setenv("GHOST_ENV_FILE", str(env_file))

    auth.ensure_users()
    res = auth.authenticate_user("admin", "persist-admin-pw")
    assert res["role"] == "admin"
    tok = res["token"]
    assert auth.verify_bearer(tok)["username"] == "admin"

    # Changing .env password cleanly updates existing DB scrypt_hash on next ensure_users()
    env_file.write_text(
        "ADMIN_PASSWORD=rotated-admin-pw\nANALYST_PASSWORD=persist-analyst-pw\nAUTH_TOKEN_SECRET=super-persistent-test-secret-0123456789\n",
        encoding="utf-8",
    )
    auth.ensure_users()
    assert auth.authenticate_user("admin", "rotated-admin-pw")["role"] == "admin"
    # Existing token minted with same persistent AUTH_TOKEN_SECRET remains valid
    assert auth.verify_bearer(tok)["username"] == "admin"
