"""Master verification runner: prints PASS / FAIL / NOT VERIFIED per check (spec v6 §14).

Owner: Bhavaneeth. Runs on a fresh temporary DB with T0_DELAY_S=3.
Never prints PASS for something it did not execute.
Run:  python -m backend.verify_all
"""

from __future__ import annotations

import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

from cryptography.exceptions import InvalidSignature, InvalidTag
from fastapi.testclient import TestClient

from backend import audit_logger
from backend import crypto_core as cc
from backend import main as backend_main
from backend import merkle_ledger
from backend import session_state as ss
from backend import timelock as tl
from backend.routers import release_routes as rr

REPO_ROOT = Path(__file__).resolve().parent.parent

MANUAL_ITEMS = [
    "airplane-mode QR unlock on a real phone",
    "v2 offline open",
    "timer close/reopen + PIN",
    "backup-card restore",
    "fingerprints equal the Gist",
    "iOS home-screen install",
]


def _signed_headers(
    client: TestClient,
    actor_id: str,
    seed_b64: str,
    method: str,
    path: str,
    body_bytes: bytes = b"",
) -> dict[str, str]:
    ch = client.get("/api/challenge")
    assert ch.status_code == 200, f"challenge failed: {ch.text}"
    nonce = ch.json()["nonce"]
    sk = cc.ed25519_from_seed(cc.unb64u(seed_b64))
    sig = cc.sign_request(sk, method, path, nonce, body_bytes)
    return {
        "X-Ghost-Id": actor_id,
        "X-Ghost-Nonce": nonce,
        "X-Ghost-Sig": sig,
    }


def _load_card(artifacts_dir: Path, filename: str) -> dict[str, Any]:
    return json.loads((artifacts_dir / "cards" / filename).read_text(encoding="utf-8"))


def _flip_byte(data: bytes, index: int) -> bytes:
    buf = bytearray(data)
    buf[index] ^= 0x01
    return bytes(buf)


def _wait_for_release_open(client: TestClient, unlock_ts: int, timelock_on: bool, *, timeout_s: float = 20.0) -> dict[str, Any]:
    if time.time() < unlock_ts:
        time.sleep(max(0.5, unlock_ts - time.time() + (1.5 if timelock_on else 1.0)))
    deadline = time.time() + timeout_s
    st = client.get("/api/status").json()
    while timelock_on and st.get("state") != "RELEASE_OPEN" and time.time() < deadline:
        time.sleep(1.5)
        st = client.get("/api/status").json()
    return st


def main() -> int:
    timelock_on = "--timelock" in sys.argv or (
        os.environ.get("TIMELOCK", "off").strip().lower() in ("on", "true", "1", "yes")
    )
    records: dict[int, tuple[str, str, str]] = {}
    env_keys = ("GHOST_DB", "ARTIFACTS_DIR", "T0_DELAY_S", "TIMELOCK", "TIMELOCK_DEMO_DELAY_S", "ADMIN_PASSWORD", "ANALYST_PASSWORD")

    def rec(num: int, status: str, label: str, detail: str = "") -> None:
        records[num] = (status, label, detail)

    with tempfile.TemporaryDirectory(prefix="ghost_verify_") as tmp:
        base = Path(tmp)
        db_path = base / "ghost.db"
        artifacts_dir = base / "artifacts"
        artifacts_dir.mkdir(parents=True, exist_ok=True)

        old_env = {k: os.environ.get(k) for k in env_keys}
        os.environ["GHOST_DB"] = str(db_path)
        os.environ["ARTIFACTS_DIR"] = str(artifacts_dir)
        os.environ["T0_DELAY_S"] = "26" if timelock_on else "3"
        os.environ["TIMELOCK"] = "on" if timelock_on else "off"
        os.environ["TIMELOCK_DEMO_DELAY_S"] = "15"
        os.environ["ADMIN_PASSWORD"] = "verify-admin-pw"
        os.environ["ANALYST_PASSWORD"] = "verify-analyst-pw"

        try:
            rr._DEMO_ITEMS.clear()
            rr._BEACON_CACHE.clear()
            rr._BEACON_NEG_TS.clear()
            ss.reset_all(clear_challenges=True)
            with TestClient(backend_main.app) as client:
                admin_tok = client.post(
                    "/api/auth/login",
                    json={"username": "admin", "password": "verify-admin-pw"},
                ).json()["token"]
                analyst_tok = client.post(
                    "/api/auth/login",
                    json={"username": "analyst", "password": "verify-analyst-pw"},
                ).json()["token"]
                adm_hdr = {"Authorization": f"Bearer {admin_tok}"}
                ana_hdr = {"Authorization": f"Bearer {analyst_tok}"}

                setup_res = client.post("/api/admin/reset?mode=hard", headers=adm_hdr)
                if setup_res.status_code != 200:
                    raise RuntimeError(f"Hard reset setup failed: {setup_res.status_code} {setup_res.text}")
                setup_data = setup_res.json()
                epoch = int(setup_data["epoch"])
                t0 = int(setup_data["t0"])
                status_setup = client.get("/api/status").json()
                r0 = status_setup.get("r0")
                unlock_ts = tl.round_unlock_time(int(r0)) if (timelock_on and r0 is not None) else t0
                demo_id = None
                demo_unlock_at = 0
                tl_pre_ok = True
                if timelock_on:
                    try:
                        assert status_setup.get("timelock") is True and r0 is not None, f"bad status_setup={status_setup}"
                        assert int(r0) == tl.compute_r0(t0), f"r0={r0} != compute_r0({t0})"
                        assert unlock_ts >= t0, f"unlock_ts={unlock_ts} < t0={t0}"
                        assert ss.get_T() is None, "T remained in RAM after setup"
                        d_res = client.post("/api/timelock/demo", json={"text": "VERIFY-TLOCK"}, headers=adm_hdr)
                        assert d_res.status_code == 200, d_res.text
                        demo_id = d_res.json()["id"]
                        demo_unlock_at = int(d_res.json()["unlock_at"])
                        d_st = client.get(f"/api/timelock/demo/{demo_id}", headers=adm_hdr).json()
                        assert d_st["status"] == "locked" and d_st["relay_has_beacon"] is False and d_st["seconds_left"] > 0, f"bad d_st={d_st}"
                    except Exception as exc:
                        tl_pre_ok = f"demo/setup failed: {exc}"

                t_cards = {i: _load_card(artifacts_dir, f"trustee_{i}.json") for i in range(1, 6)}
                c401_card = _load_card(artifacts_dir, "center_401.json")
                c1_card = _load_card(artifacts_dir, "center_1.json")
                c401_f = cc.unb64u(c401_card["f"])
                c401_auth_seed = cc.b64u(cc.hkdf(c401_f, b"auth", 32))
                c1_auth_seed = cc.b64u(cc.hkdf(cc.unb64u(c1_card["f"]), b"auth", 32))

                def post_share(tid: int, kind: str, share_b64: str, key_b64: str | None = None):
                    body = json.dumps({"kind": kind, "share": share_b64}, separators=(",", ":")).encode("utf-8")
                    hdr = _signed_headers(
                        client,
                        f"trustee:{tid}",
                        key_b64 or t_cards[tid]["k"],
                        "POST",
                        f"/api/quorum/{epoch}/shares",
                        body,
                    )
                    return client.post(
                        f"/api/quorum/{epoch}/shares",
                        content=body,
                        headers={**hdr, "Content-Type": "application/json"},
                    )

                fairness = client.get("/api/fairness").json()

                # 1. Setup constraints (checked against /api/fairness + opened archive later in Check 9)
                setup_constraints_ok = False
                try:
                    c = fairness["constraints"]
                    assert c["papers"] == 1000
                    assert c["questions_per_paper"] == 90
                    assert c["per_topic"] == 9
                    assert c["max_per_setter_seen"] <= 6
                    assert c["unique_sets"] is True
                    assert c["groups_disjoint"] is True
                    setup_constraints_ok = True
                except Exception as exc:
                    rec(1, "FAIL", "1. Setup: 1,000 papers, 90 q, 9/topic (3/4/2), 1 mark, <=6/setter, unique, v1<=A, v2<=B", str(exc))

                # 2. IRT spread <= 0.5 at theta -1, 0, +1
                try:
                    for v_str in ("1", "2"):
                        for theta_key in ("-1", "0", "1"):
                            assert fairness["versions"][v_str]["theta"][theta_key]["spread"] <= 0.5
                    sens = fairness.get("sensitivity")
                    sens_note = (
                        "sensitivity: NOT VERIFIED (P2)"
                        if sens is None
                        else f"sensitivity runs={sens.get('runs')}, worst={sens.get('worst')}"
                    )
                    rec(2, "PASS", f"2. IRT spread <= 0.5 at theta -1/0/+1 per version ({sens_note})")
                except Exception as exc:
                    rec(2, "FAIL", "2. IRT spread <= 0.5 at theta -1/0/+1 per version", str(exc))

                # 3. Shamir 2 fail / 3 succeed / corrupted share -> BAD_SHARE / bad TrusteeKey sig rejected
                try:
                    shares_raw = [cc.unb64u(t_cards[i]["rs"]) for i in range(1, 6)]
                    try:
                        cc.shamir_combine(shares_raw[:2])
                        raise AssertionError("2 shares unexpectedly combined")
                    except ValueError:
                        pass
                    assert len(cc.shamir_combine(shares_raw[:3])) == 32

                    bad_key_b64 = cc.b64u(b"\x99" * 32)
                    r_bad_sig = post_share(1, "release", t_cards[1]["rs"], key_b64=bad_key_b64)
                    assert r_bad_sig.status_code == 401 and r_bad_sig.json()["detail"]["error"] == "BAD_SIGNATURE"

                    assert post_share(1, "release", t_cards[1]["rs"]).status_code == 200
                    assert post_share(2, "release", t_cards[2]["rs"]).status_code == 200
                    bad_share = cc.b64u(_flip_byte(cc.unb64u(t_cards[3]["rs"]), 20))
                    r_bad_share = post_share(3, "release", bad_share)
                    assert r_bad_share.status_code == 422 and r_bad_share.json()["detail"]["error"] == "BAD_SHARE"
                    assert client.get("/api/status").json()["quorum"]["release"] == 0
                    rec(3, "PASS", "3. Shamir 2 fail / 3 succeed / corrupted share -> BAD_SHARE / bad TrusteeKey sig rejected")
                except Exception as exc:
                    rec(3, "FAIL", "3. Shamir 2 fail / 3 succeed / corrupted share -> BAD_SHARE / bad TrusteeKey sig rejected", str(exc))

                sync_hdr = _signed_headers(client, "center:401", c401_auth_seed, "GET", "/api/centers/401/sync")
                sync_pkg = client.get("/api/centers/401/sync", headers=sync_hdr).json()
                pkg_v1 = next(p for p in sync_pkg["packages"] if p["version"] == 1)

                # 6. 5 shares before T0 -> RELEASE_NOT_BEFORE_T0; tokens after T0; v2 switch rules; opens after S wiped
                token_str = ""
                voice_str = ""
                try:
                    now_before_shares = time.time()
                    if now_before_shares >= t0:
                        raise AssertionError(
                            f"T0 ({t0}) already elapsed during setup_ceremony (now={now_before_shares:.1f}) with T0_DELAY_S=3"
                        )
                    for tid in range(1, 6):
                        res = post_share(tid, "release", t_cards[tid]["rs"])
                        assert res.status_code == 200, res.text
                        if tid >= 3:
                            assert res.json()["state"] == "QUORUM_ARMED"

                    rel_hdr = _signed_headers(client, "center:401", c401_auth_seed, "GET", f"/api/release/{epoch}/401")
                    early = client.get(f"/api/release/{epoch}/401", headers=rel_hdr)
                    assert early.status_code == 409 and early.json()["detail"]["error"] == "RELEASE_NOT_BEFORE_T0"

                    if timelock_on and tl_pre_ok is True:
                        try:
                            forged_b = client.post(
                                "/api/beacon",
                                json={"round": int(r0), "signature": "00" * 48},
                                headers=adm_hdr,
                            )
                            assert forged_b.status_code == 422 and forged_b.json()["detail"]["error"] == "BAD_BEACON", (
                                f"forged_b={forged_b.status_code} {forged_b.text}"
                            )
                            st_pre = client.get("/api/status").json()
                            assert st_pre["state"] == "QUORUM_ARMED", (
                                f"expected QUORUM_ARMED before unlock_ts={unlock_ts} (now={time.time():.1f}), got {st_pre}"
                            )
                            early_b = tl.fetch_beacon(int(r0))
                            assert not early_b.get("relay_has_beacon"), (
                                f"Early relay beacon unexpectedly ready for R0 {r0} (now={time.time():.1f}, unlock={unlock_ts}): {early_b}"
                            )
                        except Exception as exc:
                            tl_pre_ok = f"pre-R0/forged-beacon check failed: {exc}"

                    st_after = _wait_for_release_open(client, unlock_ts, timelock_on)
                    assert st_after["state"] == "RELEASE_OPEN"
                    assert ss.get_S() is None
                    assert ss.get_T() is None

                    sw_body = json.dumps({"epoch": epoch, "revoke": 1, "new": 2}, separators=(",", ":")).encode("utf-8")
                    sw_hdr = _signed_headers(client, "trustee:1", t_cards[1]["k"], "POST", "/api/compromise", sw_body)
                    sw_res = client.post("/api/compromise", content=sw_body, headers={**sw_hdr, "Content-Type": "application/json"})
                    assert sw_res.status_code == 409 and sw_res.json()["detail"]["error"] == "WRONG_STATE"

                    rel_hdr2 = _signed_headers(client, "center:401", c401_auth_seed, "GET", f"/api/release/{epoch}/401")
                    tok_res = client.get(f"/api/release/{epoch}/401", headers=rel_hdr2)
                    assert tok_res.status_code == 200
                    token_str = tok_res.json()["token"]

                    codes_res = client.get(f"/api/release/{epoch}/401/codes", headers=adm_hdr)
                    assert codes_res.status_code == 200
                    voice_str = codes_res.json()["voice"]

                    parsed_tok = cc.parse_token(cc.unb64u(token_str))
                    opened = json.loads(
                        cc.open_paper(
                            cc.unb64u(pkg_v1["ct_blob"]),
                            cc.unb64u(pkg_v1["wrapped_dek"]),
                            c401_f,
                            parsed_tok["seed2"],
                            epoch,
                            401,
                            1,
                        ).decode("utf-8")
                    )
                    assert len(opened["questions"]) == 90
                    rec(6, "PASS", "6. 5 shares before T0 refused; tokens after T0; v2 switch rules; token opens after S wiped")
                except Exception as exc:
                    rec(6, "FAIL", "6. 5 shares before T0 refused; tokens after T0; v2 switch rules; token opens after S wiped", str(exc))
                    st_now = client.get("/api/status").json()
                    if st_now["state"] == "MERKLE_ANCHORED":
                        for tid in (1, 2, 3):
                            post_share(tid, "release", t_cards[tid]["rs"])
                    _wait_for_release_open(client, unlock_ts, timelock_on)
                    rel_hdr2 = _signed_headers(client, "center:401", c401_auth_seed, "GET", f"/api/release/{epoch}/401")
                    tok_res = client.get(f"/api/release/{epoch}/401", headers=rel_hdr2)
                    if tok_res.status_code == 200:
                        token_str = tok_res.json()["token"]
                    codes_res = client.get(f"/api/release/{epoch}/401/codes", headers=adm_hdr)
                    if codes_res.status_code == 200:
                        voice_str = codes_res.json()["voice"]

                # 4. Token 116 B / 155 chars; voice code 36 chars, single typo caught
                try:
                    raw_tok = cc.unb64u(token_str)
                    assert len(raw_tok) == 116 and len(token_str) == 155
                    compact_v = voice_str.replace("-", "")
                    assert len(compact_v) == 36
                    c_dec, v_dec, s2_dec = cc.voice_decode(voice_str)
                    assert c_dec == 401 and v_dec == 1 and len(s2_dec) == 16
                    for idx_ch, ch in enumerate(compact_v):
                        alt = "2" if ch != "2" else "3"
                        mut = compact_v[:idx_ch] + alt + compact_v[idx_ch + 1 :]
                        try:
                            cc.voice_decode(mut)
                            raise AssertionError(f"Typo at index {idx_ch} was not caught")
                        except ValueError:
                            pass
                    rec(4, "PASS", "4. Token 116 B / 155 chars; voice code 36 chars, single typo caught")
                except Exception as exc:
                    rec(4, "FAIL", "4. Token 116 B / 155 chars; voice code 36 chars, single typo caught", str(exc))

                # 5. Forged token, wrong F, tampered ciphertext, tampered tag rejected
                try:
                    raw_tok = cc.unb64u(token_str)
                    parsed_tok = cc.parse_token(raw_tok)
                    sign_pub = cc.ed25519_pub_from_bytes(cc.unb64u(sync_pkg["pins"]["sign_pub"]))
                    sign_pub.verify(parsed_tok["sig"], raw_tok[:52])
                    forged_tok = _flip_byte(raw_tok, 60)
                    try:
                        sign_pub.verify(forged_tok[52:], forged_tok[:52])
                        raise AssertionError("Forged token verified")
                    except InvalidSignature:
                        pass

                    ct_b = cc.unb64u(pkg_v1["ct_blob"])
                    wdek_b = cc.unb64u(pkg_v1["wrapped_dek"])
                    for label, arg_ct, arg_wdek, arg_f in (
                        ("wrong F", ct_b, wdek_b, _flip_byte(c401_f, 0)),
                        ("tampered ct", _flip_byte(ct_b, 16), wdek_b, c401_f),
                        ("tampered tag", _flip_byte(ct_b, len(ct_b) - 1), wdek_b, c401_f),
                    ):
                        try:
                            cc.open_paper(arg_ct, arg_wdek, arg_f, parsed_tok["seed2"], epoch, 401, 1)
                            raise AssertionError(f"{label} unexpectedly succeeded")
                        except InvalidTag:
                            pass
                    rec(5, "PASS", "5. Forged token, wrong F, tampered ciphertext, tampered tag rejected")
                except Exception as exc:
                    rec(5, "FAIL", "5. Forged token, wrong F, tampered ciphertext, tampered tag rejected", str(exc))

                # 7. Time-lock checks
                if not timelock_on:
                    rec(7, "NOT VERIFIED", "7. Time-lock checks", "TIMELOCK=off: policy gate")
                else:
                    try:
                        assert tl_pre_ok is True, tl_pre_ok
                        assert records.get(6, ("",))[0] == "PASS", "Epoch 1 timelock-gated release did not pass"
                        if time.time() < demo_unlock_at:
                            time.sleep(max(0.5, demo_unlock_at - time.time() + 1.5))
                        demo_deadline = time.time() + 15.0
                        d_open = client.get(f"/api/timelock/demo/{demo_id}", headers=adm_hdr).json()
                        while d_open["status"] != "open" and time.time() < demo_deadline:
                            time.sleep(1.5)
                            d_open = client.get(f"/api/timelock/demo/{demo_id}", headers=adm_hdr).json()
                        assert d_open["status"] == "open" and d_open["relay_has_beacon"] is True
                        assert d_open["text"] == "VERIFY-TLOCK"
                        mconn = sqlite3.connect(str(db_path))
                        try:
                            b_row = mconn.execute("SELECT r0, beacon FROM anchors WHERE epoch = ?", (epoch,)).fetchone()
                            assert b_row is not None and b_row[0] == int(r0) and b_row[1]
                            live_sig = str(b_row[1])
                        finally:
                            mconn.close()
                        bad_sig = live_sig[:-2] + f"{int(live_sig[-2:], 16) ^ 1:02x}"
                        assert client.post("/api/beacon", json={"round": int(r0), "signature": bad_sig}, headers=adm_hdr).status_code == 422
                        assert client.post("/api/beacon", json={"round": int(r0) + 1, "signature": live_sig}, headers=adm_hdr).status_code == 422
                        assert client.post("/api/beacon", json={"round": int(r0), "signature": live_sig}, headers=adm_hdr).status_code == 200
                        rec(7, "PASS", f"7. Time-lock checks (drand quicknet live R0 #{r0}, BLS verified, demo open)")
                    except Exception as exc:
                        rec(7, "FAIL", "7. Time-lock checks", str(exc))

                # 8. JS <-> Python vectors subprocess
                try:
                    vec_proc = subprocess.run(
                        ["node", str(REPO_ROOT / "frontend" / "scripts" / "check_vectors.mjs")],
                        capture_output=True,
                        text=True,
                        check=False,
                    )
                    if vec_proc.returncode != 0:
                        raise AssertionError(f"exit {vec_proc.returncode}: {vec_proc.stdout}\n{vec_proc.stderr}")
                    rec(8, "PASS", "8. JS <-> Python vectors (node frontend/scripts/check_vectors.mjs)")
                except Exception as exc:
                    rec(8, "FAIL", "8. JS <-> Python vectors (node frontend/scripts/check_vectors.mjs)", str(exc))

                # Open archive (3 archive shares) -> finishes Check 1 + runs Check 9 & Check 11
                for tid in (1, 2, 3):
                    ares = post_share(tid, "archive", t_cards[tid]["as"])
                    assert ares.status_code == 200, ares.text
                open_arch = ss.get_open_archive()
                assert open_arch is not None

                if setup_constraints_ok:
                    try:
                        q_by_id = {int(q["id"]): q for q in open_arch["questions"]}
                        topics = {q["topic"] for q in open_arch["questions"]}
                        seen_paper_sets: set[frozenset[int]] = set()
                        for key_cv, items_cv in open_arch["paper_questions"].items():
                            _, ver_str = key_cv.split("-")
                            expected_grp = "A" if ver_str == "1" else "B"
                            assert len(items_cv) == 90, f"{key_cv} has {len(items_cv)} questions"
                            qids_in_paper = [int(qid) for qid, _perm in items_cv]
                            qset = frozenset(qids_in_paper)
                            assert len(qset) == 90, f"duplicate question in {key_cv}"
                            assert qset not in seen_paper_sets, f"duplicate paper set at {key_cv}"
                            seen_paper_sets.add(qset)
                            tb_counts: dict[tuple[str, str], int] = {}
                            setter_counts: dict[int, int] = {}
                            for qid in qids_in_paper:
                                qobj = q_by_id[qid]
                                assert qobj["group"] == expected_grp, f"{key_cv} q{qid} group {qobj['group']} != {expected_grp}"
                                bucket = str(qobj.get("bucket") or "medium")
                                tb_counts[(qobj["topic"], bucket)] = tb_counts.get((qobj["topic"], bucket), 0) + 1
                                s_id = int(qobj["setter"])
                                setter_counts[s_id] = setter_counts.get(s_id, 0) + 1
                                assert setter_counts[s_id] <= 6, f"{key_cv} setter {s_id} > 6"
                            for topic in topics:
                                for b_name, expected_cnt in (("easy", 3), ("medium", 4), ("hard", 2)):
                                    got_cnt = tb_counts.get((topic, b_name), 0)
                                    assert got_cnt == expected_cnt, f"{key_cv} ({topic}, {b_name})={got_cnt} != {expected_cnt}"
                        rec(1, "PASS", "1. Setup: 1,000 papers, 90 q, 9/topic (3/4/2), 1 mark, <=6/setter, unique, v1<=A, v2<=B")
                    except Exception as exc:
                        rec(1, "FAIL", "1. Setup: 1,000 papers, 90 q, 9/topic (3/4/2), 1 mark, <=6/setter, unique, v1<=A, v2<=B", str(exc))

                # 9. Merkle framing check: paper_questions / perm_idx / ciphertext edits caught; 10-hash proof
                try:
                    proof_res = client.get("/api/merkle/proof/7/1").json()
                    assert proof_res["ok"] is True and len(proof_res["proof"]) == 10
                    assert merkle_ledger.verify_proof(
                        proof_res["leaf"],
                        proof_res["index"],
                        proof_res["proof"],
                        proof_res["root"],
                    )

                    assert client.post("/api/forensics/tamper", json={"mode": "paper_questions"}, headers=adm_hdr).status_code == 200
                    t1 = client.post("/api/forensics/analyze", json={"preset": "clean"}, headers=ana_hdr)
                    assert t1.status_code == 409 and t1.json()["detail"]["error"] == "TAMPER_DETECTED"
                    assert 6 in t1.json()["detail"]["bad_indices"]
                    assert client.post("/api/forensics/tamper", json={"mode": "off"}, headers=adm_hdr).status_code == 200

                    orig_pair = list(open_arch["paper_questions"]["7-1"][0])
                    open_arch["paper_questions"]["7-1"][0] = [orig_pair[0], (orig_pair[1] % 23) + 1]
                    t2 = client.post("/api/forensics/analyze", json={"preset": "clean"}, headers=ana_hdr)
                    open_arch["paper_questions"]["7-1"][0] = orig_pair
                    assert t2.status_code == 409 and t2.json()["detail"]["error"] == "TAMPER_DETECTED"
                    assert 6 in t2.json()["detail"]["bad_indices"]

                    assert client.post("/api/forensics/tamper", json={"mode": "ciphertext"}, headers=adm_hdr).status_code == 200
                    t3 = client.post("/api/forensics/analyze", json={"preset": "clean"}, headers=ana_hdr)
                    assert t3.status_code == 409 and t3.json()["detail"]["error"] == "TAMPER_DETECTED"
                    assert 6 in t3.json()["detail"]["bad_indices"]
                    assert client.post("/api/forensics/tamper", json={"mode": "off"}, headers=adm_hdr).status_code == 200

                    rec(9, "PASS", "9. Merkle framing check: paper_questions / perm_idx / ciphertext edits caught; 10-hash proof")
                except Exception as exc:
                    client.post("/api/forensics/tamper", json={"mode": "off"}, headers=adm_hdr)
                    rec(9, "FAIL", "9. Merkle framing check: paper_questions / perm_idx / ciphertext edits caught; 10-hash proof", str(exc))

                # 11. Forensic presets give expected verdicts; excerpt_3 not High
                try:
                    presets = client.get("/api/forensics/presets", headers=ana_hdr).json()
                    assert len(presets) >= 4
                    for p in presets:
                        ares = client.post("/api/forensics/analyze", json={"preset": p["id"]}, headers=ana_hdr)
                        assert ares.status_code == 200, f"{p['id']}: {ares.status_code} {ares.text}"
                        body = ares.json()
                        assert body["verdict"] == p["expected_verdict"], f"{p['id']}: got {body['verdict']} expected {p['expected_verdict']}"
                        if p["id"] in ("clean", "altered", "reordered_full", "reordered_partial", "excerpt_3", "collusion_2", "collusion_3"):
                            assert body["cover"][0]["center"] == 7 and body["cover"][0]["version"] == 1
                        if p["id"] == "excerpt_3":
                            assert body["tier"] != "HIGH"
                    rec(11, "PASS", f"11. Forensic presets give expected verdicts ({len(presets)} presets); excerpt_3 not High")
                except Exception as exc:
                    rec(11, "FAIL", "11. Forensic presets give expected verdicts; excerpt_3 not High", str(exc))

                # 12. Soft reset + second full run
                try:
                    sr = client.post("/api/admin/reset?mode=soft", headers=adm_hdr)
                    assert sr.status_code == 200 and sr.json()["state"] == "MERKLE_ANCHORED"
                    for tid in (1, 2, 3):
                        r_arm = post_share(tid, "release", t_cards[tid]["rs"])
                        assert r_arm.status_code == 200
                    if time.time() < t0:
                        time.sleep(max(0.5, t0 - time.time() + 1.0))
                    st2 = _wait_for_release_open(client, unlock_ts, timelock_on)
                    assert st2["state"] == "RELEASE_OPEN"
                    rel2 = client.get(
                        f"/api/release/{epoch}/401",
                        headers=_signed_headers(client, "center:401", c401_auth_seed, "GET", f"/api/release/{epoch}/401"),
                    )
                    assert rel2.status_code == 200
                    assert client.post("/api/admin/close-exam", headers=adm_hdr).status_code == 200
                    assert client.post("/api/admin/audit-done", headers=adm_hdr).status_code == 200
                    rec(12, "PASS", "12. Soft reset + second full run")
                except Exception as exc:
                    rec(12, "FAIL", "12. Soft reset + second full run", str(exc))

                # 10. Audit chain: edit / delete / reorder detected; checkpoints verify across runs
                try:
                    aver = client.post("/api/audit/verify", headers=ana_hdr).json()
                    assert aver["ok"] is True and aver["checkpoints_ok"] is True and aver["checkpoints"] >= 4

                    for mutation in ("edit", "delete", "reorder"):
                        copy_db = base / f"audit_{mutation}.db"
                        shutil.copy2(db_path, copy_db)
                        mconn = sqlite3.connect(str(copy_db))
                        mconn.row_factory = sqlite3.Row
                        try:
                            rows = mconn.execute(
                                "SELECT id, ts, type, data_json, prev_hash, hash, checkpoint_sig FROM audit_log WHERE epoch = ? ORDER BY id ASC",
                                (epoch,),
                            ).fetchall()
                            assert len(rows) >= 4
                            if mutation == "edit":
                                mconn.execute("UPDATE audit_log SET data_json = '{\"tampered\":true}' WHERE id = ?", (rows[1]["id"],))
                            elif mutation == "delete":
                                mconn.execute("DELETE FROM audit_log WHERE id = ?", (rows[1]["id"],))
                            elif mutation == "reorder":
                                r1, r2 = rows[1], rows[2]
                                for row_src, target_id in ((r2, r1["id"]), (r1, r2["id"])):
                                    mconn.execute(
                                        "UPDATE audit_log SET ts=?, type=?, data_json=?, prev_hash=?, hash=?, checkpoint_sig=? WHERE id=?",
                                        (row_src["ts"], row_src["type"], row_src["data_json"], row_src["prev_hash"], row_src["hash"], row_src["checkpoint_sig"], target_id),
                                    )
                            mconn.commit()
                            res_m = audit_logger.verify(mconn, epoch=epoch)
                            assert res_m["ok"] is False, f"{mutation} not detected"
                        finally:
                            mconn.close()
                    rec(10, "PASS", "10. Audit chain: edit / delete / reorder detected; checkpoints verify across runs")
                except Exception as exc:
                    rec(10, "FAIL", "10. Audit chain: edit / delete / reorder detected; checkpoints verify across runs", str(exc))

                # 13. Wrong AuthKey rejected; old-epoch card cannot sync after hard reset (+ verify v2 switch while armed on epoch 2)
                v2_armed_switch_ok = False
                try:
                    wrong_seed = cc.b64u(b"\x55" * 32)
                    bad_hdr = _signed_headers(client, "center:1", wrong_seed, "GET", "/api/centers/1/sync")
                    r_bad_auth = client.get("/api/centers/1/sync", headers=bad_hdr)
                    assert r_bad_auth.status_code == 401 and r_bad_auth.json()["detail"]["error"] == "BAD_SIGNATURE"

                    r_hard2 = client.post("/api/admin/reset?mode=hard", headers=adm_hdr)
                    assert r_hard2.status_code == 200 and r_hard2.json()["epoch"] == epoch + 1
                    ep2 = int(r_hard2.json()["epoch"])
                    t0_ep2 = int(r_hard2.json()["t0"])
                    r0_ep2 = client.get("/api/status").json().get("r0")
                    unlock_ep2 = tl.round_unlock_time(int(r0_ep2)) if (timelock_on and r0_ep2 is not None) else t0_ep2
                    old_hdr = _signed_headers(client, "center:1", c1_auth_seed, "GET", "/api/centers/1/sync")
                    r_old_sync = client.get("/api/centers/1/sync", headers=old_hdr)
                    assert r_old_sync.status_code == 401 and r_old_sync.json()["detail"]["error"] == "BAD_SIGNATURE"
                    rec(13, "PASS", "13. Wrong AuthKey rejected; old-epoch card cannot sync after hard reset")

                    # Verify v2 switch accepted while QUORUM_ARMED -> releases v2 token after T0
                    t2_cards = {i: _load_card(artifacts_dir, f"trustee_{i}.json") for i in range(1, 6)}
                    c2_401 = _load_card(artifacts_dir, "center_401.json")
                    c2_401_f = cc.unb64u(c2_401["f"])
                    c2_401_seed = cc.b64u(cc.hkdf(c2_401_f, b"auth", 32))
                    for tid in (1, 2, 3):
                        s_body = json.dumps({"kind": "release", "share": t2_cards[tid]["rs"]}, separators=(",", ":")).encode("utf-8")
                        s_hdr = _signed_headers(client, f"trustee:{tid}", t2_cards[tid]["k"], "POST", f"/api/quorum/{ep2}/shares", s_body)
                        s_res = client.post(f"/api/quorum/{ep2}/shares", content=s_body, headers={**s_hdr, "Content-Type": "application/json"})
                        assert s_res.status_code == 200
                    for idx_t, tid in enumerate((1, 2, 3), start=1):
                        sw2_body = json.dumps({"epoch": ep2, "revoke": 1, "new": 2}, separators=(",", ":")).encode("utf-8")
                        sw2_hdr = _signed_headers(client, f"trustee:{tid}", t2_cards[tid]["k"], "POST", "/api/compromise", sw2_body)
                        sw2_res = client.post("/api/compromise", content=sw2_body, headers={**sw2_hdr, "Content-Type": "application/json"})
                        assert sw2_res.status_code == 200
                        if idx_t == 3:
                            assert sw2_res.json()["switched"] is True and sw2_res.json()["active_version"] == 2
                    if time.time() < t0_ep2:
                        time.sleep(max(0.5, t0_ep2 - time.time() + 1.0))
                    _wait_for_release_open(client, unlock_ep2, timelock_on)
                    sync2 = client.get(
                        "/api/centers/401/sync",
                        headers=_signed_headers(client, "center:401", c2_401_seed, "GET", "/api/centers/401/sync"),
                    ).json()
                    pkg2_v2 = next(p for p in sync2["packages"] if p["version"] == 2)
                    rel2_v2 = client.get(
                        f"/api/release/{ep2}/401",
                        headers=_signed_headers(client, "center:401", c2_401_seed, "GET", f"/api/release/{ep2}/401"),
                    )
                    assert rel2_v2.status_code == 200 and rel2_v2.json()["version"] == 2
                    ptok2 = cc.parse_token(cc.unb64u(rel2_v2.json()["token"]))
                    opened2 = json.loads(
                        cc.open_paper(
                            cc.unb64u(pkg2_v2["ct_blob"]),
                            cc.unb64u(pkg2_v2["wrapped_dek"]),
                            c2_401_f,
                            ptok2["seed2"],
                            ep2,
                            401,
                            2,
                        ).decode("utf-8")
                    )
                    assert len(opened2["questions"]) == 90 and opened2["version"] == 2
                    v2_armed_switch_ok = True
                except Exception as exc:
                    if 13 not in records:
                        rec(13, "FAIL", "13. Wrong AuthKey rejected; old-epoch card cannot sync after hard reset", str(exc))
                    else:
                        rec(6, "FAIL", "6. 5 shares before T0 refused; tokens after T0; v2 switch rules; token opens after S wiped", f"v2 armed switch failed: {exc}")

                if records.get(6, ("",))[0] == "PASS" and not v2_armed_switch_ok:
                    rec(6, "FAIL", "6. 5 shares before T0 refused; tokens after T0; v2 switch rules; token opens after S wiped", "v2 armed switch did not pass")

                # 14. Manual checklist
                rec(14, "NOT VERIFIED", "14. Manual checklist: " + "; ".join(MANUAL_ITEMS), "manual")

        finally:
            rr._DEMO_ITEMS.clear()
            rr._BEACON_CACHE.clear()
            rr._BEACON_NEG_TS.clear()
            ss.reset_all(clear_challenges=True)
            for k, v in old_env.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v

    for num in range(1, 15):
        status, label, detail = records[num]
        suffix = f" ({detail})" if detail else ""
        print(f"{status}{suffix}  {label}")

    passed = sum(1 for s, _, _ in records.values() if s == "PASS")
    failed = sum(1 for s, _, _ in records.values() if s == "FAIL")
    not_ver = sum(1 for s, _, _ in records.values() if s == "NOT VERIFIED")
    print(f"\nSUMMARY: PASS {passed} / FAIL {failed} / NOT VERIFIED {not_ver}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
