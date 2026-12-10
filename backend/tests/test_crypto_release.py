"""Tests for GHOST PAPER cryptography, Shamir, release codes, vectors, setup, and APIs."""

from __future__ import annotations

import hashlib
import itertools
import json
import secrets
import time
import types
from pathlib import Path

import pytest
from cryptography.exceptions import InvalidTag
from fastapi.testclient import TestClient

from backend import auth
from backend import crypto_core as cc
from backend import database as db
from backend import gen_vectors
from backend import main as backend_main
from backend import session_state as ss
from backend import setup_ceremony
from backend import timelock as tl
from backend.routers import admin_routes, release_routes


def _flip_byte(data: bytes, index: int) -> bytes:
    buf = bytearray(data)
    buf[index] ^= 0x01
    return bytes(buf)


def _make_fake_prince_modules(num_centers: int = 4):
    """Build deterministic in-memory fakes for Prince's modules matching CONTRACT §7."""
    state = {"tamper": "off"}

    def generate_bank(rng_seed: int):
        del rng_seed
        return [
            {
                "id": qid,
                "topic": "Network Security",
                "setter": ((qid - 1) % 40) + 1,
                "group": "A" if qid <= 1500 else "B",
                "difficulty": 0.0,
                "text": f"SECRET_BANK_QUESTION_TEXT_{qid}",
                "options": ["Alpha", "Beta", "Delta", "Gamma"],
                "correct_idx": 0,
                "permutable": True,
            }
            for qid in range(1, 201)
        ]

    def generate_centers():
        return [
            {"id": c, "mode": "offline" if c == 401 else "online"}
            for c in ([1, 7, 123, 401][:num_centers] if num_centers <= 4 else range(1, num_centers + 1))
        ]

    def generate_papers(bank, epoch, watermark_key):
        del bank, epoch, watermark_key
        centers = generate_centers()
        papers = {}
        for ctr in centers:
            cid = ctr["id"]
            for v in (1, 2):
                offset = 0 if v == 1 else 100
                papers[(cid, v)] = [(offset + i + 1, (cid % 23) + 1) for i in range(5)]
        fairness = {"versions": {"1": {}, "2": {}}, "constraints": {"papers": len(papers)}}
        return papers, fairness

    def render_paper_json(bank_by_id, epoch, c, v, items):
        questions = [
            {
                "pos": pos + 1,
                "q_id": q_id,
                "topic": bank_by_id[q_id]["topic"],
                "text": bank_by_id[q_id]["text"],
                "options": bank_by_id[q_id]["options"],
            }
            for pos, (q_id, _perm) in enumerate(items)
        ]
        obj = {"epoch": epoch, "center": c, "version": v, "questions": questions}
        return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")

    def answer_key(bank_by_id, items):
        return [bank_by_id[q_id]["correct_idx"] for q_id, _ in items]

    def comp_hash(salt16, items):
        payload = json.dumps(items, separators=(",", ":")).encode("utf-8")
        return hashlib.sha256(salt16 + payload).digest()

    def leaf(epoch, c, v, comp_hash32, ct_sha256_32):
        return hashlib.sha256(
            b"\x00" + cc.aad(epoch, c, v) + comp_hash32 + ct_sha256_32
        ).digest()

    def build_tree(leaves_by_index):
        assert len(leaves_by_index) == 1000
        pad = hashlib.sha256(b"\x02" + b"EMPTY").digest()
        level = list(leaves_by_index) + [pad] * 24
        proofs = [[] for _ in range(1000)]
        indices = list(range(1000))
        while len(level) > 1:
            for orig_idx, cur_idx in zip(range(1000), indices):
                proofs[orig_idx].append(level[cur_idx ^ 1])
            level = [
                hashlib.sha256(b"\x01" + level[i] + level[i + 1]).digest()
                for i in range(0, len(level), 2)
            ]
            indices = [idx >> 1 for idx in indices]
        return level[0], proofs

    def init_epoch(conn, epoch):
        priv = secrets.token_bytes(32)
        pub = cc.ed25519_pub_bytes(cc.ed25519_from_seed(priv))
        conn.execute(
            "INSERT INTO audit_keys (epoch, priv, pub) VALUES (?, ?, ?)",
            (epoch, priv, pub),
        )
        return pub

    def append(conn, ev_type, data, checkpoint=False):
        epoch = int(db.get_meta("epoch", conn) or data.get("epoch") or 1)
        last = conn.execute(
            "SELECT hash FROM audit_log WHERE epoch = ? ORDER BY id DESC LIMIT 1",
            (epoch,),
        ).fetchone()
        prev_h = bytes.fromhex(last["hash"]) if last else b"\x00" * 32
        ts = int(time.time())
        ev_bytes = json.dumps(
            {"ts": ts, "type": ev_type, "data": data},
            sort_keys=True,
            separators=(",", ":"),
        ).encode("utf-8")
        new_h = hashlib.sha256(prev_h + ev_bytes).digest()
        sig_b64 = None
        if checkpoint:
            krow = conn.execute(
                "SELECT priv FROM audit_keys WHERE epoch = ?", (epoch,)
            ).fetchone()
            akey = cc.ed25519_from_seed(bytes(krow["priv"]))
            sig_b64 = cc.b64u(
                akey.sign(b"GHOST-CKPT-V1" + epoch.to_bytes(4, "big") + new_h)
            )
        conn.execute(
            """
            INSERT INTO audit_log (epoch, ts, type, data_json, prev_hash, hash, checkpoint_sig)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                epoch,
                ts,
                ev_type,
                json.dumps(data, separators=(",", ":")),
                prev_h.hex(),
                new_h.hex(),
                sig_b64,
            ),
        )
        return new_h.hex()

    def make_presets(bank, papers, epoch, out_dir):
        Path(out_dir).mkdir(parents=True, exist_ok=True)
        (Path(out_dir) / f"preset_{epoch}.json").write_text("{}", encoding="utf-8")

    def tamper_mode():
        return state["tamper"]

    def reset_results(conn):
        del conn
        state["tamper"] = "off"

    pe = types.SimpleNamespace(
        generate_bank=generate_bank,
        generate_centers=generate_centers,
        generate_papers=generate_papers,
        render_paper_json=render_paper_json,
        answer_key=answer_key,
    )
    ml = types.SimpleNamespace(
        comp_hash=comp_hash,
        leaf=leaf,
        build_tree=build_tree,
    )
    al = types.SimpleNamespace(init_epoch=init_epoch, append=append)
    fo = types.SimpleNamespace(
        make_presets=make_presets,
        tamper_mode=tamper_mode,
        reset_results=reset_results,
    )
    return pe, ml, al, fo


@pytest.fixture()
def ghost_env(tmp_path, monkeypatch):
    """Isolated DB, artifacts dir, T0_DELAY_S=2, fake Prince modules, and TestClient."""
    db_file = tmp_path / "ghost.db"
    artifacts_dir = tmp_path / "artifacts"
    monkeypatch.setenv("GHOST_DB", str(db_file))
    monkeypatch.setenv("ARTIFACTS_DIR", str(artifacts_dir))
    monkeypatch.setenv("TIMELOCK", "off")
    monkeypatch.setenv("T0_DELAY_S", "2")
    monkeypatch.setenv("ADMIN_PASSWORD", "admin-secret-pw")
    monkeypatch.setenv("ANALYST_PASSWORD", "analyst-secret-pw")

    pe, ml, al, fo = _make_fake_prince_modules(num_centers=4)
    monkeypatch.setattr(setup_ceremony, "paper_engine", pe)
    monkeypatch.setattr(setup_ceremony, "merkle_ledger", ml)
    monkeypatch.setattr(setup_ceremony, "audit_logger", al)
    monkeypatch.setattr(setup_ceremony, "forensics", fo)
    monkeypatch.setattr(release_routes, "audit_logger", al)
    monkeypatch.setattr(release_routes, "forensics", fo)
    monkeypatch.setattr(admin_routes, "audit_logger", al)
    monkeypatch.setattr(admin_routes, "forensics", fo)

    ss.reset_all(clear_challenges=True)
    auth.clear_login_throttle()

    with TestClient(backend_main.app) as client:
        yield {
            "client": client,
            "db_path": db_file,
            "artifacts_dir": artifacts_dir,
            "monkeypatch": monkeypatch,
            "paper_engine": pe,
            "forensics": fo,
        }
    ss.reset_all(clear_challenges=True)
    auth.clear_login_throttle()


def _login(client: TestClient, username: str, password: str) -> dict:
    r = client.post("/api/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return r.json()


def _signed_headers(
    client: TestClient,
    ghost_id: str,
    seed_b64: str,
    method: str,
    path: str,
    body_bytes: bytes = b"",
    *,
    nonce: str | None = None,
) -> dict[str, str]:
    if nonce is None:
        ch = client.get("/api/challenge")
        assert ch.status_code == 200
        nonce = ch.json()["nonce"]
    priv = cc.ed25519_from_seed(cc.unb64u(seed_b64))
    sig = cc.sign_request(priv, method, path, nonce, body_bytes)
    return {
        "X-Ghost-Id": ghost_id,
        "X-Ghost-Nonce": nonce,
        "X-Ghost-Sig": sig,
    }


def _load_card(artifacts_dir: Path, filename: str) -> dict:
    return json.loads((artifacts_dir / "cards" / filename).read_text(encoding="utf-8"))


def _install_fake_clock(monkeypatch) -> dict[str, int]:
    """Deterministic clock so T0_DELAY_S=2 never flakes on slower machines."""
    clock = {"ts": int(time.time())}

    def fake_time() -> float:
        return float(clock["ts"])

    monkeypatch.setattr(setup_ceremony.time, "time", fake_time)
    monkeypatch.setattr(release_routes.time, "time", fake_time)
    return clock


# --- Step A tests ---


def test_shamir_threshold_and_all_subsets():
    secret = secrets.token_bytes(32)
    shares = cc.shamir_split(secret, n=5, k=3)
    assert len(shares) == 5
    assert all(len(s) == 67 for s in shares)

    with pytest.raises(ValueError):
        cc.shamir_combine(shares[:1])
    with pytest.raises(ValueError):
        cc.shamir_combine(shares[:2])

    for subset in itertools.combinations(shares, 3):
        assert cc.shamir_combine(subset) == secret

    assert cc.shamir_combine(shares[:4]) == secret
    assert cc.shamir_combine(shares) == secret


def test_shamir_rejects_duplicates_bad_x_and_corruption():
    secret = secrets.token_bytes(32)
    shares = cc.shamir_split(secret, n=5, k=3)

    with pytest.raises(ValueError, match="Duplicate"):
        cc.shamir_combine([shares[0], shares[0], shares[2]])

    bad_x0 = bytes([0]) + shares[0][1:]
    bad_x6 = bytes([6]) + shares[0][1:]
    with pytest.raises(ValueError):
        cc.shamir_combine([bad_x0, shares[1], shares[2]])
    with pytest.raises(ValueError):
        cc.shamir_combine([bad_x6, shares[1], shares[2]])

    with pytest.raises(ValueError):
        cc.shamir_combine([shares[0][:-1], shares[1], shares[2]])

    pinned_pub = cc.ed25519_pub_bytes(cc.sign_key_from_S(secret))
    corrupted = _flip_byte(shares[2], 10)
    try:
        recovered = cc.shamir_combine([shares[0], shares[1], corrupted])
    except ValueError:
        pass
    else:
        assert cc.ed25519_pub_bytes(cc.sign_key_from_S(recovered)) != pinned_pub


def test_paper_sealing_and_rejections():
    S = secrets.token_bytes(32)
    F = secrets.token_bytes(32)
    epoch, c, v = 3, 401, 1
    seed16 = cc.seed(S, epoch, c, v)
    s2 = cc.seed2(seed16, None)
    assert s2 == seed16

    plain = b'{"epoch":3,"center":401,"version":1,"questions":[]}'
    ct_blob, wrapped_dek = cc.seal_paper(plain, F, s2, epoch, c, v)
    assert len(wrapped_dek) == 60
    assert cc.open_paper(ct_blob, wrapped_dek, F, s2, epoch, c, v) == plain

    wrong_F = _flip_byte(F, 0)
    with pytest.raises(InvalidTag):
        cc.open_paper(ct_blob, wrapped_dek, wrong_F, s2, epoch, c, v)

    with pytest.raises(InvalidTag):
        cc.open_paper(_flip_byte(ct_blob, 15), wrapped_dek, F, s2, epoch, c, v)

    with pytest.raises(InvalidTag):
        cc.open_paper(_flip_byte(ct_blob, len(ct_blob) - 1), wrapped_dek, F, s2, epoch, c, v)

    with pytest.raises(InvalidTag):
        cc.open_paper(ct_blob, wrapped_dek, F, s2, epoch, c + 1, v)
    with pytest.raises(InvalidTag):
        cc.open_paper(ct_blob, wrapped_dek, F, s2, epoch, c, 2)
    with pytest.raises(InvalidTag):
        cc.open_paper(ct_blob, wrapped_dek, F, s2, epoch + 1, c, v)


def test_archive_sealing_and_timelock_seed2():
    A = secrets.token_bytes(32)
    obj = {"questions": [{"id": 1}], "watermark_key": "aa" * 32}
    blob = cc.seal_archive(A, 5, obj)
    assert cc.open_archive(A, 5, blob) == obj
    with pytest.raises(InvalidTag):
        cc.open_archive(_flip_byte(A, 3), 5, blob)
    with pytest.raises(InvalidTag):
        cc.open_archive(A, 6, blob)

    s1 = secrets.token_bytes(16)
    T = secrets.token_bytes(32)
    assert cc.seed2(s1, None) == s1
    assert cc.seed2(s1, T) != s1
    assert len(cc.seed2(s1, T)) == 16


def test_token_format_and_verification():
    S = secrets.token_bytes(32)
    sign_key = cc.sign_key_from_S(S)
    sign_pub = cc.ed25519_pub_bytes(sign_key)
    ct_blob = b"encrypted-bundle-payload"
    ct_prefix = hashlib.sha256(ct_blob).digest()[:12]
    s2 = cc.seed(S, 12, 17, 2)

    raw = cc.build_token(sign_key, 12, 17, 2, 1700000000, 1700010800, s2, ct_prefix)
    b64_tok = cc.b64u(raw)
    assert len(raw) == 116
    assert len(b64_tok) == 155
    assert "=" not in b64_tok

    parsed = cc.verify_token(
        b64_tok,
        sign_pub,
        expected_epoch=12,
        expected_center=17,
        expected_ct_blob=ct_blob,
    )
    assert parsed["seed2"] == s2
    assert parsed["ver"] == 2

    with pytest.raises(ValueError, match="signature"):
        cc.verify_token(_flip_byte(raw, 70), sign_pub, expected_epoch=12, expected_center=17)

    with pytest.raises(ValueError, match="center"):
        cc.verify_token(raw, sign_pub, expected_epoch=12, expected_center=18)
    with pytest.raises(ValueError, match="epoch"):
        cc.verify_token(raw, sign_pub, expected_epoch=13, expected_center=17)
    with pytest.raises(ValueError, match="prefix"):
        cc.verify_token(raw, sign_pub, expected_ct_blob=b"other-bundle")


def test_voice_code_format_normalization_and_single_typo_detection():
    s2 = secrets.token_bytes(16)
    code = cc.voice_encode(401, 1, s2)
    groups = code.split("-")
    assert len(groups) == 4
    assert all(len(g) == 9 for g in groups)
    assert len(code.replace("-", "")) == 36

    assert cc.voice_decode(code) == (401, 1, s2)
    assert cc.voice_decode(code.lower().replace("-", " ")) == (401, 1, s2)
    assert cc.voice_decode(code.replace("1", "i").replace("0", "o")) == (401, 1, s2)

    compact = code.replace("-", "")
    for pos in range(36):
        orig = compact[pos]
        alt = next(ch for ch in cc.CROCKFORD_ALPHABET if ch != orig)
        mutated = compact[:pos] + alt + compact[pos + 1 :]
        with pytest.raises(ValueError):
            cc.voice_decode(mutated)


def test_signed_request_verification_and_rejections():
    priv = cc.auth_key_from_F(secrets.token_bytes(32))
    pub = cc.ed25519_pub_bytes(priv)
    nonce = secrets.token_hex(32)
    body = b'{"kind":"release"}'
    sig = cc.sign_request(priv, "POST", "/api/quorum/1/shares", nonce, body)

    assert cc.verify_request_sig(pub, "POST", "/api/quorum/1/shares", nonce, body, sig)
    assert not cc.verify_request_sig(pub, "GET", "/api/quorum/1/shares", nonce, body, sig)
    assert not cc.verify_request_sig(pub, "POST", "/api/quorum/2/shares", nonce, body, sig)
    assert not cc.verify_request_sig(pub, "POST", "/api/quorum/1/shares", "00" * 32, body, sig)
    assert not cc.verify_request_sig(pub, "POST", "/api/quorum/1/shares", nonce, b"{}", sig)


def test_vectors_file_matches_generator_and_executes():
    vectors_path = Path(gen_vectors.DEFAULT_VECTORS_PATH)
    assert vectors_path.exists()
    assert vectors_path.read_text(encoding="utf-8") == gen_vectors.generate_vectors_json()

    data = json.loads(vectors_path.read_text(encoding="utf-8"))
    assert data["version"] == 1
    assert len(data["cases"]) >= 10

    for case in data["cases"]:
        kind = case["kind"]
        expect = case["expect"]
        if kind == "unlock":
            S = cc.unb64u(case["S_b64u"])
            F = cc.unb64u(case["F_b64u"])
            T = cc.unb64u(case["T_b64u"]) if case["T_b64u"] is not None else None
            s1 = cc.seed(S, case["epoch"], case["center"], case["ver"])
            assert cc.b64u(s1) == case["seed_b64u"]
            s2 = cc.seed2(s1, T)
            assert cc.b64u(s2) == case["seed2_b64u"]
            ct_blob = cc.unb64u(case["ct_blob_b64u"])
            wrapped_dek = cc.unb64u(case["wrapped_dek_b64u"])
            sign_pub = cc.unb64u(case["sign_pub_b64u"])

            def _run_unlock():
                parsed = cc.verify_token(
                    case["token_b64u"],
                    sign_pub,
                    expected_epoch=case["epoch"],
                    expected_center=case["center"],
                    expected_ct_blob=ct_blob,
                )
                pt = cc.open_paper(
                    ct_blob,
                    wrapped_dek,
                    F,
                    parsed["seed2"],
                    case["epoch"],
                    case["center"],
                    case["ver"],
                )
                assert pt.decode("utf-8") == case["plaintext_utf8"]

            if expect == "pass":
                _run_unlock()
                assert cc.voice_decode(case["voice_code"]) == (
                    case["center"],
                    case["ver"],
                    s2,
                )
                sr = case["signed_request"]
                assert cc.verify_request_sig(
                    cc.unb64u(case["auth_pub_b64u"]),
                    sr["method"],
                    sr["path"],
                    sr["nonce"],
                    cc.unb64u(sr["body_b64u"]),
                    sr["sig_b64u"],
                )
            else:
                with pytest.raises(Exception):
                    _run_unlock()

        elif kind == "voice":
            if expect == "pass":
                c, v, s2 = cc.voice_decode(case["voice_code"])
                assert (c, v, cc.b64u(s2)) == (
                    case["center"],
                    case["ver"],
                    case["seed2_b64u"],
                )
            else:
                with pytest.raises(ValueError):
                    cc.voice_decode(case["voice_code"])

        elif kind == "merkle":
            assert case["version"] == case["ver"]
            assert case["comp_hash"] == case["comp_hash_hex"]
            assert case["leaf"] == case["leaf_hex"]
            assert case["proof"] == case["proof_hex"]
            assert case["root"] == case["root_hex"]
            ct_blob = cc.unb64u(case["ct_blob_b64u"])
            ct_hash = hashlib.sha256(ct_blob).digest()
            assert ct_hash.hex() == case["ct_hash"] == case["ct_sha256_hex"]
            cur = hashlib.sha256(
                b"\x00"
                + cc.aad(case["epoch"], case["center"], case["ver"])
                + bytes.fromhex(case["comp_hash_hex"])
                + ct_hash
            ).digest()
            idx = case["index"]
            for lvl, sib_hex in enumerate(case["proof_hex"]):
                sib = bytes.fromhex(sib_hex)
                if ((idx >> lvl) & 1) == 0:
                    cur = hashlib.sha256(b"\x01" + cur + sib).digest()
                else:
                    cur = hashlib.sha256(b"\x01" + sib + cur).digest()
            sig_ok = cc.verify_root_sig(
                cc.unb64u(case["sign_pub_b64u"]),
                case["epoch"],
                bytes.fromhex(case["root_hex"]),
                cc.unb64u(case["root_sig_b64u"]),
            )
            passed = cur.hex() == case["root_hex"] and sig_ok
            assert passed is (expect == "pass")

        elif kind == "shamir":
            subset = [cc.unb64u(s) for s in case["subset_shares_b64u"]]
            recovered = cc.shamir_combine(subset)
            assert cc.b64u(recovered) == case["secret_b64u"]
            assert case["combined_b64u"] == case["secret_b64u"]

        elif kind == "signed_request":
            ok = cc.verify_request_sig(
                cc.unb64u(case["pub_b64u"]),
                case["method"],
                case["path"],
                case["nonce"],
                cc.unb64u(case["body_b64u"]),
                case["sig_b64u"],
            )
            assert ok is (expect == "pass")


# --- Step B & C backend tests ---


def test_auth_login_roles_and_rejections(ghost_env):
    client = ghost_env["client"]

    # Bad password.
    bad = client.post("/api/auth/login", json={"username": "admin", "password": "wrong"})
    assert bad.status_code == 401
    assert bad.json()["detail"]["error"] == "NOT_AUTHENTICATED"

    # Unauthenticated admin route.
    no_auth = client.post("/api/admin/reset?mode=hard")
    assert no_auth.status_code == 401
    assert no_auth.json()["detail"]["error"] == "NOT_AUTHENTICATED"

    # Analyst cannot call admin routes.
    analyst = _login(client, "analyst", "analyst-secret-pw")
    assert analyst["role"] == "analyst"
    forb = client.post(
        "/api/admin/reset?mode=hard",
        headers={"Authorization": f"Bearer {analyst['token']}"},
    )
    assert forb.status_code == 403
    assert forb.json()["detail"]["error"] == "FORBIDDEN"

    # P2 endpoints return 404 while TIMELOCK=off.
    admin = _login(client, "admin", "admin-secret-pw")
    tl_res = client.post(
        "/api/timelock/demo",
        json={"text": "hello"},
        headers={"Authorization": f"Bearer {admin['token']}"},
    )
    assert tl_res.status_code == 404


def test_signed_request_auth_rejections_and_sync(ghost_env):
    client = ghost_env["client"]
    artifacts = ghost_env["artifacts_dir"]
    admin = _login(client, "admin", "admin-secret-pw")
    adm_hdr = {"Authorization": f"Bearer {admin['token']}"}

    r = client.post("/api/admin/reset?mode=hard", headers=adm_hdr)
    assert r.status_code == 200, r.text
    assert r.json()["state"] == "MERKLE_ANCHORED"
    epoch = r.json()["epoch"]

    c1_card = _load_card(artifacts, "center_1.json")
    c7_card = _load_card(artifacts, "center_7.json")
    t1_card = _load_card(artifacts, "trustee_1.json")

    c1_auth_seed = cc.b64u(cc.hkdf(cc.unb64u(c1_card["f"]), b"auth", 32))
    c7_auth_seed = cc.b64u(cc.hkdf(cc.unb64u(c7_card["f"]), b"auth", 32))

    # Missing headers rejected.
    assert client.get("/api/centers/1/sync").status_code == 401

    # Center 1 fetching center 7's sync rejected.
    hdr_wrong_path = _signed_headers(
        client, "center:1", c1_auth_seed, "GET", "/api/centers/7/sync"
    )
    r_cross = client.get("/api/centers/7/sync", headers=hdr_wrong_path)
    assert r_cross.status_code == 401
    assert r_cross.json()["detail"]["error"] == "BAD_SIGNATURE"

    # Valid sync for center 7 works, and reusing the same nonce is rejected.
    hdr_c7 = _signed_headers(
        client, "center:7", c7_auth_seed, "GET", "/api/centers/7/sync"
    )
    r_ok = client.get("/api/centers/7/sync", headers=hdr_c7)
    assert r_ok.status_code == 200
    sync_data = r_ok.json()
    assert sync_data["epoch"] == epoch
    assert len(sync_data["packages"]) == 2
    assert len(sync_data["packages"][0]["proof"]) == 10

    r_replay = client.get("/api/centers/7/sync", headers=hdr_c7)
    assert r_replay.status_code == 401
    assert r_replay.json()["detail"]["error"] == "NONCE_INVALID"

    # Bad TrusteeKey signature rejected.
    wrong_seed = cc.b64u(secrets.token_bytes(32))
    body_bytes = json.dumps(
        {"kind": "release", "share": t1_card["rs"]}, separators=(",", ":")
    ).encode("utf-8")
    bad_t_hdr = _signed_headers(
        client,
        "trustee:1",
        wrong_seed,
        "POST",
        f"/api/quorum/{epoch}/shares",
        body_bytes,
    )
    r_bad_sig = client.post(
        f"/api/quorum/{epoch}/shares",
        content=body_bytes,
        headers={**bad_t_hdr, "Content-Type": "application/json"},
    )
    assert r_bad_sig.status_code == 401
    assert r_bad_sig.json()["detail"]["error"] == "BAD_SIGNATURE"


def test_release_gate_five_shares_before_t0_bad_share_and_unlock(ghost_env):
    client = ghost_env["client"]
    artifacts = ghost_env["artifacts_dir"]
    clock = _install_fake_clock(ghost_env["monkeypatch"])
    admin = _login(client, "admin", "admin-secret-pw")
    adm_hdr = {"Authorization": f"Bearer {admin['token']}"}

    r_setup = client.post("/api/admin/reset?mode=hard", headers=adm_hdr)
    assert r_setup.status_code == 200
    epoch = r_setup.json()["epoch"]

    cards = {i: _load_card(artifacts, f"trustee_{i}.json") for i in range(1, 6)}

    def post_share(tid: int, kind: str, share_b64: str):
        body = json.dumps({"kind": kind, "share": share_b64}, separators=(",", ":")).encode(
            "utf-8"
        )
        hdr = _signed_headers(
            client,
            f"trustee:{tid}",
            cards[tid]["k"],
            "POST",
            f"/api/quorum/{epoch}/shares",
            body,
        )
        return client.post(
            f"/api/quorum/{epoch}/shares",
            content=body,
            headers={**hdr, "Content-Type": "application/json"},
        )

    # Corrupted share in batch of 3 -> 422 BAD_SHARE and clears pending batch.
    assert post_share(1, "release", cards[1]["rs"]).status_code == 200
    # Duplicate trustee rejected with 409 DUPLICATE.
    dup = post_share(1, "release", cards[1]["rs"])
    assert dup.status_code == 409
    assert dup.json()["detail"]["error"] == "DUPLICATE"

    assert post_share(2, "release", cards[2]["rs"]).status_code == 200
    bad_share_bytes = _flip_byte(cc.unb64u(cards[3]["rs"]), 20)
    r_bad = post_share(3, "release", cc.b64u(bad_share_bytes))
    assert r_bad.status_code == 422
    assert r_bad.json()["detail"]["error"] == "BAD_SHARE"
    assert client.get("/api/status").json()["quorum"]["release"] == 0

    # Submit all 5 valid shares BEFORE T0 -> armed, no tokens yet, 409 RELEASE_NOT_BEFORE_T0.
    for tid in range(1, 6):
        res = post_share(tid, "release", cards[tid]["rs"])
        assert res.status_code == 200, res.text
        data = res.json()
        if tid < 3:
            assert data["result"] == "pending"
        else:
            assert data["state"] == "QUORUM_ARMED"
            assert data["result"] == "armed"

    c401_card = _load_card(artifacts, "center_401.json")
    c401_auth_seed = cc.b64u(cc.hkdf(cc.unb64u(c401_card["f"]), b"auth", 32))
    sync_hdr = _signed_headers(
        client, "center:401", c401_auth_seed, "GET", "/api/centers/401/sync"
    )
    sync_payload = client.get("/api/centers/401/sync", headers=sync_hdr).json()

    rel_hdr = _signed_headers(
        client, "center:401", c401_auth_seed, "GET", f"/api/release/{epoch}/401"
    )
    before_t0 = client.get(f"/api/release/{epoch}/401", headers=rel_hdr)
    assert before_t0.status_code == 409
    assert before_t0.json()["detail"]["error"] == "RELEASE_NOT_BEFORE_T0"

    conn = db.get_conn()
    try:
        assert conn.execute("SELECT COUNT(*) FROM tokens").fetchone()[0] == 0
    finally:
        conn.close()

    # Advance past T0 (T0_DELAY_S=2), then /status triggers release and wipes S.
    clock["ts"] += 3
    st = client.get("/api/status").json()
    assert st["state"] == "RELEASE_OPEN"
    assert st["tokens_ready"] is True
    assert ss.get_S() is None

    # Fetch token (center-signed) and codes (admin).
    rel_hdr2 = _signed_headers(
        client, "center:401", c401_auth_seed, "GET", f"/api/release/{epoch}/401"
    )
    tok_res = client.get(f"/api/release/{epoch}/401", headers=rel_hdr2)
    assert tok_res.status_code == 200
    tok_json = tok_res.json()
    assert tok_json["bytes"] == 116
    assert tok_json["chars"] == 155

    codes_res = client.get(f"/api/release/{epoch}/401/codes", headers=adm_hdr).json()
    assert codes_res["sms"] == f"GP1 {tok_json['token']}"
    assert codes_res["voice_chars"] == 36

    # Offline center verifies token against pinned sign_pub and decrypts v1 paper after S wiped.
    pkg_v1 = sync_payload["packages"][0]
    ct_blob = cc.unb64u(pkg_v1["ct_blob"])
    wdek = cc.unb64u(pkg_v1["wrapped_dek"])
    parsed = cc.verify_token(
        tok_json["token"],
        cc.unb64u(sync_payload["pins"]["sign_pub"]),
        expected_epoch=epoch,
        expected_center=401,
        expected_ct_blob=ct_blob,
    )
    plain = cc.open_paper(
        ct_blob, wdek, cc.unb64u(c401_card["f"]), parsed["seed2"], epoch, 401, 1
    )
    paper_obj = json.loads(plain.decode("utf-8"))
    assert paper_obj["center"] == 401
    assert paper_obj["version"] == 1

    # Voice code also decrypts the same paper.
    vc, vv, vs2 = cc.voice_decode(codes_res["voice"])
    assert (vc, vv) == (401, 1)
    assert cc.open_paper(ct_blob, wdek, cc.unb64u(c401_card["f"]), vs2, epoch, 401, 1) == plain


def test_v2_switch_archive_quorum_receipts_and_reset_hygiene(ghost_env):
    client = ghost_env["client"]
    artifacts = ghost_env["artifacts_dir"]
    clock = _install_fake_clock(ghost_env["monkeypatch"])
    admin = _login(client, "admin", "admin-secret-pw")
    adm_hdr = {"Authorization": f"Bearer {admin['token']}"}

    r_setup = client.post("/api/admin/reset?mode=hard", headers=adm_hdr)
    assert r_setup.status_code == 200
    epoch = r_setup.json()["epoch"]
    t0 = r_setup.json()["t0"]

    cards = {i: _load_card(artifacts, f"trustee_{i}.json") for i in range(1, 6)}
    c1_card = _load_card(artifacts, "center_1.json")
    c1_auth_seed = cc.b64u(cc.hkdf(cc.unb64u(c1_card["f"]), b"auth", 32))

    # DB hygiene scan: NO raw secrets or plaintext question text anywhere in DB.
    conn = db.get_conn()
    try:
        forbidden_bytes = [
            cc.unb64u(c1_card["f"]),
            cc.unb64u(cards[1]["rs"]),
            cc.unb64u(cards[1]["as"]),
            cc.unb64u(cards[1]["k"]),
            b"SECRET_BANK_QUESTION_TEXT",
        ]
        tables = [
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
            ).fetchall()
        ]
        for tbl in tables:
            for row in conn.execute(f"SELECT * FROM {tbl}").fetchall():
                for val in row:
                    if val is None:
                        continue
                    raw = bytes(val) if isinstance(val, (bytes, memoryview)) else str(val).encode("utf-8")
                    for fb in forbidden_bytes:
                        assert fb not in raw, f"Secret leaked in table {tbl}"
    finally:
        conn.close()

    # Arm release quorum (trustees 1, 2, 3).
    for tid in (1, 2, 3):
        body = json.dumps(
            {"kind": "release", "share": cards[tid]["rs"]}, separators=(",", ":")
        ).encode("utf-8")
        hdr = _signed_headers(
            client,
            f"trustee:{tid}",
            cards[tid]["k"],
            "POST",
            f"/api/quorum/{epoch}/shares",
            body,
        )
        assert (
            client.post(
                f"/api/quorum/{epoch}/shares",
                content=body,
                headers={**hdr, "Content-Type": "application/json"},
            ).status_code
            == 200
        )

    # v2 compromise switch while QUORUM_ARMED.
    for idx, tid in enumerate((1, 2, 3), start=1):
        c_body = json.dumps(
            {"epoch": epoch, "revoke": 1, "new": 2}, separators=(",", ":")
        ).encode("utf-8")
        c_hdr = _signed_headers(
            client, f"trustee:{tid}", cards[tid]["k"], "POST", "/api/compromise", c_body
        )
        res = client.post(
            "/api/compromise",
            content=c_body,
            headers={**c_hdr, "Content-Type": "application/json"},
        )
        assert res.status_code == 200
        if idx < 3:
            assert res.json()["switched"] is False
        else:
            assert res.json()["switched"] is True
            assert res.json()["active_version"] == 2

    # Advance past T0 -> tokens must be version 2 and open v2 package.
    clock["ts"] += 3
    assert client.get("/api/status").json()["state"] == "RELEASE_OPEN"

    # Compromise switch refused after RELEASE_OPEN.
    c_body_late = json.dumps(
        {"epoch": epoch, "revoke": 1, "new": 2}, separators=(",", ":")
    ).encode("utf-8")
    c_hdr_late = _signed_headers(
        client, "trustee:4", cards[4]["k"], "POST", "/api/compromise", c_body_late
    )
    late = client.post(
        "/api/compromise",
        content=c_body_late,
        headers={**c_hdr_late, "Content-Type": "application/json"},
    )
    assert late.status_code == 409
    assert late.json()["detail"]["error"] == "WRONG_STATE"

    # Center 1 opens v2 paper with v2 token.
    sync_hdr = _signed_headers(
        client, "center:1", c1_auth_seed, "GET", "/api/centers/1/sync"
    )
    sync_data = client.get("/api/centers/1/sync", headers=sync_hdr).json()
    rel_hdr = _signed_headers(
        client, "center:1", c1_auth_seed, "GET", f"/api/release/{epoch}/1"
    )
    tok = client.get(f"/api/release/{epoch}/1", headers=rel_hdr).json()
    assert tok["version"] == 2
    pkg_v2 = sync_data["packages"][1]
    parsed = cc.verify_token(
        tok["token"],
        cc.unb64u(sync_data["pins"]["sign_pub"]),
        expected_epoch=epoch,
        expected_center=1,
        expected_ct_blob=cc.unb64u(pkg_v2["ct_blob"]),
    )
    opened_v2 = json.loads(
        cc.open_paper(
            cc.unb64u(pkg_v2["ct_blob"]),
            cc.unb64u(pkg_v2["wrapped_dek"]),
            cc.unb64u(c1_card["f"]),
            parsed["seed2"],
            epoch,
            1,
            2,
        ).decode("utf-8")
    )
    assert opened_v2["version"] == 2

    # Receipts, anchor-ref, close-exam, audit-done.
    rcpt_body = json.dumps(
        {
            "receipts": [
                {
                    "nonce": "abc123",
                    "unlock_ts": int(time.time()),
                    "code_type": "online",
                    "reopens": [{"ts": int(time.time()), "last_checkpoint": 0}],
                }
            ]
        },
        separators=(",", ":"),
    ).encode("utf-8")
    rcpt_hdr = _signed_headers(
        client, "center:1", c1_auth_seed, "POST", "/api/receipts", rcpt_body
    )
    rcpt_res = client.post(
        "/api/receipts",
        content=rcpt_body,
        headers={**rcpt_hdr, "Content-Type": "application/json"},
    )
    assert rcpt_res.status_code == 200
    assert rcpt_res.json()["stored"] == 1

    ref_res = client.post(
        "/api/admin/anchor-ref",
        json={"url": "https://gist.github.com/example/anchor"},
        headers=adm_hdr,
    )
    assert ref_res.status_code == 200

    # Archive quorum: bad share fails, valid 3 shares open archive, close wipes.
    for tid in (1, 2):
        ab = json.dumps(
            {"kind": "archive", "share": cards[tid]["as"]}, separators=(",", ":")
        ).encode("utf-8")
        ah = _signed_headers(
            client,
            f"trustee:{tid}",
            cards[tid]["k"],
            "POST",
            f"/api/quorum/{epoch}/shares",
            ab,
        )
        assert (
            client.post(
                f"/api/quorum/{epoch}/shares",
                content=ab,
                headers={**ah, "Content-Type": "application/json"},
            ).status_code
            == 200
        )
    bad_ab = json.dumps(
        {
            "kind": "archive",
            "share": cc.b64u(_flip_byte(cc.unb64u(cards[3]["as"]), 15)),
        },
        separators=(",", ":"),
    ).encode("utf-8")
    bad_ah = _signed_headers(
        client, "trustee:3", cards[3]["k"], "POST", f"/api/quorum/{epoch}/shares", bad_ab
    )
    bad_arc = client.post(
        f"/api/quorum/{epoch}/shares",
        content=bad_ab,
        headers={**bad_ah, "Content-Type": "application/json"},
    )
    assert bad_arc.status_code == 422
    assert bad_arc.json()["detail"]["error"] == "BAD_SHARE"

    for tid in (2, 4, 5):
        ab = json.dumps(
            {"kind": "archive", "share": cards[tid]["as"]}, separators=(",", ":")
        ).encode("utf-8")
        ah = _signed_headers(
            client,
            f"trustee:{tid}",
            cards[tid]["k"],
            "POST",
            f"/api/quorum/{epoch}/shares",
            ab,
        )
        ok_arc = client.post(
            f"/api/quorum/{epoch}/shares",
            content=ab,
            headers={**ah, "Content-Type": "application/json"},
        )
        assert ok_arc.status_code == 200
    assert ok_arc.json()["result"] == "archive_open"
    assert ss.archive_is_open() is True
    assert "watermark_key" in (ss.get_open_archive() or {})

    assert client.post("/api/archive/close", headers=adm_hdr).json() == {
        "archive_open": False
    }
    assert ss.archive_is_open() is False
    assert ss.get_A() is None

    # Close exam & audit done.
    close_res = client.post("/api/admin/close-exam", headers=adm_hdr)
    assert close_res.status_code == 200
    assert close_res.json()["state"] == "EXAM_CLOSED"
    assert len(close_res.json()["chain_head"]) == 64

    audit_res = client.post("/api/admin/audit-done", headers=adm_hdr)
    assert audit_res.status_code == 200
    assert audit_res.json()["state"] == "AUDIT_DONE"

    # Soft reset returns to MERKLE_ANCHORED with same epoch and T0, allowing a 2nd run.
    soft = client.post("/api/admin/reset?mode=soft", headers=adm_hdr)
    assert soft.status_code == 200
    assert soft.json() == {"state": "MERKLE_ANCHORED", "epoch": epoch, "t0": t0}
    assert client.get("/api/status").json()["active_version"] == 1

    # Second run releases v1 because T0 has already passed.
    for tid in (1, 3, 5):
        rb = json.dumps(
            {"kind": "release", "share": cards[tid]["rs"]}, separators=(",", ":")
        ).encode("utf-8")
        rh = _signed_headers(
            client,
            f"trustee:{tid}",
            cards[tid]["k"],
            "POST",
            f"/api/quorum/{epoch}/shares",
            rb,
        )
        res2 = client.post(
            f"/api/quorum/{epoch}/shares",
            content=rb,
            headers={**rh, "Content-Type": "application/json"},
        )
        assert res2.status_code == 200
    assert res2.json()["state"] == "RELEASE_OPEN"
    assert res2.json()["result"] == "released"

    # Hard reset advances epoch.
    hard2 = client.post("/api/admin/reset?mode=hard", headers=adm_hdr)
    assert hard2.status_code == 200
    assert hard2.json()["epoch"] == epoch + 1


def test_init_status_error_cases_and_expired_bearer(ghost_env):
    client = ghost_env["client"]
    monkeypatch = ghost_env["monkeypatch"]

    # Health and initial INIT status before setup.
    assert client.get("/api/health").json() == {"ok": True}
    init_st = client.get("/api/status")
    assert init_st.status_code == 200
    assert init_st.json()["state"] == "INIT"
    assert init_st.json()["epoch"] == 0

    admin = _login(client, "admin", "admin-secret-pw")
    adm_hdr = {"Authorization": f"Bearer {admin['token']}"}

    # Invalid reset mode -> 422 BAD_INPUT.
    bad_mode = client.post("/api/admin/reset?mode=invalid", headers=adm_hdr)
    assert bad_mode.status_code == 422
    assert bad_mode.json()["detail"]["error"] == "BAD_INPUT"

    # Soft reset before MERKLE_ANCHORED -> 409 WRONG_STATE.
    early_soft = client.post("/api/admin/reset?mode=soft", headers=adm_hdr)
    assert early_soft.status_code == 409
    assert early_soft.json()["detail"]["error"] == "WRONG_STATE"

    # Empty anchor-ref URL -> 422 BAD_INPUT.
    empty_ref = client.post(
        "/api/admin/anchor-ref", json={"url": "   "}, headers=adm_hdr
    )
    assert empty_ref.status_code == 422
    assert empty_ref.json()["detail"]["error"] == "BAD_INPUT"

    # Hard reset constraint failure -> 500 CONSTRAINT_FAILED and clean DB rollback.
    def _fail_papers(bank, epoch, wk):
        raise ValueError("IRT spread exceeded 0.5")

    monkeypatch.setattr(ghost_env["paper_engine"], "generate_papers", _fail_papers)
    fail_hard = client.post("/api/admin/reset?mode=hard", headers=adm_hdr)
    assert fail_hard.status_code == 500
    assert fail_hard.json()["detail"]["error"] == "CONSTRAINT_FAILED"
    assert client.get("/api/status").json()["state"] == "INIT"

    # Bank distinctness ValueError retries cleanly and succeeds, or returns 500 CONSTRAINT_FAILED if exhausted.
    orig_gen_papers = _make_fake_prince_modules(num_centers=4)[0].generate_papers
    monkeypatch.setattr(ghost_env["paper_engine"], "generate_papers", orig_gen_papers)
    orig_gen_bank = ghost_env["paper_engine"].generate_bank
    attempts = {"count": 0}

    def _flaky_bank(seed):
        attempts["count"] += 1
        if attempts["count"] <= 2:
            raise ValueError("max token_set_ratio=82.20 >= 80.0")
        return orig_gen_bank(seed)

    monkeypatch.setattr(ghost_env["paper_engine"], "generate_bank", _flaky_bank)
    retry_hard = client.post("/api/admin/reset?mode=hard", headers=adm_hdr)
    assert retry_hard.status_code == 200, retry_hard.text
    assert retry_hard.json()["state"] == "MERKLE_ANCHORED"
    assert attempts["count"] == 3

    def _always_bad_bank(seed):
        raise ValueError("max token_set_ratio=85.00 >= 80.0")

    monkeypatch.setattr(ghost_env["paper_engine"], "generate_bank", _always_bad_bank)
    exhausted_hard = client.post("/api/admin/reset?mode=hard", headers=adm_hdr)
    assert exhausted_hard.status_code == 500
    assert exhausted_hard.json()["detail"]["error"] == "CONSTRAINT_FAILED"

    # Expired bearer token -> 401 NOT_AUTHENTICATED.
    exp_tok, _ = auth.create_bearer_token("admin", "admin", ttl_s=-10)
    r_exp = client.post(
        "/api/admin/reset?mode=hard",
        headers={"Authorization": f"Bearer {exp_tok}"},
    )
    assert r_exp.status_code == 401
    assert r_exp.json()["detail"]["error"] == "NOT_AUTHENTICATED"
    assert auth.verify_bearer(admin["token"])["role"] == "admin"


def test_boundary_values_and_invalid_inputs():
    S = secrets.token_bytes(32)
    skey = cc.sign_key_from_S(S)
    s2 = cc.seed(S, 2**32 - 1, 500, 2)
    prefix = b"\xaa" * 12

    # Boundary center 1 & 500, max uint32 epoch, version 1 & 2.
    for c in (1, 500):
        for v in (1, 2):
            vc = cc.voice_encode(c, v, s2)
            assert cc.voice_decode(vc) == (c, v, s2)
            tok = cc.build_token(skey, 2**32 - 1, c, v, 100, 200, s2, prefix)
            parsed = cc.parse_token(tok)
            assert (parsed["epoch"], parsed["center"], parsed["ver"]) == (2**32 - 1, c, v)

    # Out-of-range boundaries rejected.
    for bad_c in (0, 501):
        with pytest.raises(ValueError):
            cc.voice_encode(bad_c, 1, s2)
        with pytest.raises(ValueError):
            cc.build_token(skey, 1, bad_c, 1, 100, 200, s2, prefix)
    for bad_v in (0, 3):
        with pytest.raises(ValueError):
            cc.voice_encode(1, bad_v, s2)
        with pytest.raises(ValueError):
            cc.build_token(skey, 1, 1, bad_v, 100, 200, s2, prefix)
    with pytest.raises(ValueError):
        cc.build_token(skey, 0, 1, 1, 100, 200, s2, prefix)
    with pytest.raises(ValueError):
        cc.unb64u("not+valid=b64u")


def test_quorum_armed_restart_recovery_and_concurrency(ghost_env):
    from concurrent.futures import ThreadPoolExecutor

    client = ghost_env["client"]
    artifacts = ghost_env["artifacts_dir"]
    clock = _install_fake_clock(ghost_env["monkeypatch"])
    admin = _login(client, "admin", "admin-secret-pw")
    adm_hdr = {"Authorization": f"Bearer {admin['token']}"}

    r_setup = client.post("/api/admin/reset?mode=hard", headers=adm_hdr)
    assert r_setup.status_code == 200
    epoch = r_setup.json()["epoch"]
    cards = {i: _load_card(artifacts, f"trustee_{i}.json") for i in range(1, 6)}

    # Bad inputs and wrong-state checks before arming/release.
    assert client.post("/api/admin/close-exam", headers=adm_hdr).status_code == 409
    assert client.post("/api/admin/audit-done", headers=adm_hdr).status_code == 409
    assert client.get(f"/api/release/{epoch}/999/codes", headers=adm_hdr).status_code == 404

    def post_share(tid: int, kind: str, share_str: str):
        body = json.dumps({"kind": kind, "share": share_str}, separators=(",", ":")).encode("utf-8")
        hdr = _signed_headers(
            client, f"trustee:{tid}", cards[tid]["k"], "POST", f"/api/quorum/{epoch}/shares", body
        )
        return client.post(
            f"/api/quorum/{epoch}/shares",
            content=body,
            headers={**hdr, "Content-Type": "application/json"},
        )

    # Bad share encoding & wrong x-coordinate.
    assert post_share(1, "release", "bad=share").status_code == 422
    assert post_share(1, "release", cards[2]["rs"]).status_code == 422

    # Arm release quorum before T0.
    for tid in (1, 2, 3):
        assert post_share(tid, "release", cards[tid]["rs"]).status_code == 200
    assert client.get("/api/status").json()["state"] == "QUORUM_ARMED"

    # Simulate server restart while QUORUM_ARMED (RAM cleared, DB stays QUORUM_ARMED).
    ss.reset_all(clear_challenges=True)
    assert ss.get_S() is None

    # After T0 passes while S is missing, /status cannot release until trustees resubmit.
    clock["ts"] += 3
    assert client.get("/api/status").json()["state"] == "QUORUM_ARMED"

    # Corrupted share in resubmitted batch clears cleanly, then 3 valid shares release immediately.
    assert post_share(1, "release", cards[1]["rs"]).status_code == 200
    assert post_share(2, "release", cards[2]["rs"]).status_code == 200
    bad_r = post_share(3, "release", cc.b64u(_flip_byte(cc.unb64u(cards[3]["rs"]), 18)))
    assert bad_r.status_code == 422
    assert client.get("/api/status").json()["quorum"]["release"] == 0

    for tid in (1, 2, 4):
        res_re = post_share(tid, "release", cards[tid]["rs"])
        assert res_re.status_code == 200
    assert res_re.json()["state"] == "RELEASE_OPEN"
    assert res_re.json()["result"] == "released"

    # Concurrent status checks and concurrent SQLite WAL receipt writes.
    with ThreadPoolExecutor(max_workers=6) as pool:
        statuses = list(pool.map(lambda _: client.get("/api/status").json()["state"], range(6)))
    assert all(s == "RELEASE_OPEN" for s in statuses)

    c1_card = _load_card(artifacts, "center_1.json")
    c7_card = _load_card(artifacts, "center_7.json")
    c1_seed = cc.b64u(cc.hkdf(cc.unb64u(c1_card["f"]), b"auth", 32))
    c7_seed = cc.b64u(cc.hkdf(cc.unb64u(c7_card["f"]), b"auth", 32))

    def send_receipt(args):
        cid, seed_b64, nonce_val = args
        body = json.dumps(
            {
                "receipts": [
                    {
                        "nonce": nonce_val,
                        "unlock_ts": clock["ts"],
                        "code_type": "online",
                        "reopens": [],
                    }
                ]
            },
            separators=(",", ":"),
        ).encode("utf-8")
        hdr = _signed_headers(client, f"center:{cid}", seed_b64, "POST", "/api/receipts", body)
        return client.post(
            "/api/receipts",
            content=body,
            headers={**hdr, "Content-Type": "application/json"},
        )

    tasks = [(1, c1_seed, f"n1-{k}") for k in range(5)] + [(7, c7_seed, f"n7-{k}") for k in range(5)]
    with ThreadPoolExecutor(max_workers=4) as pool:
        rcpt_responses = list(pool.map(send_receipt, tasks))
    assert all(r.status_code == 200 and r.json()["stored"] == 1 for r in rcpt_responses)
    conn = db.get_conn()
    try:
        assert conn.execute("SELECT COUNT(*) FROM receipts").fetchone()[0] == 10
        # Only one QUORUM_ARMED and one RELEASE_OPEN checkpoint recorded across restart/concurrency.
        rel_ckpts = conn.execute(
            "SELECT COUNT(*) FROM audit_log WHERE type = 'RELEASE_OPEN'"
        ).fetchone()[0]
        assert rel_ckpts == 1
    finally:
        conn.close()


def test_wrong_auth_key_and_old_epoch_card_rejected_after_hard_reset(ghost_env):
    client = ghost_env["client"]
    artifacts = ghost_env["artifacts_dir"]
    admin = _login(client, "admin", "admin-secret-pw")
    adm_hdr = {"Authorization": f"Bearer {admin['token']}"}

    # Epoch 1 hard reset.
    r1 = client.post("/api/admin/reset?mode=hard", headers=adm_hdr)
    assert r1.status_code == 200
    epoch1 = r1.json()["epoch"]
    c1_card_e1 = _load_card(artifacts, "center_1.json")
    assert c1_card_e1["e"] == epoch1
    c1_auth_e1 = cc.b64u(cc.hkdf(cc.unb64u(c1_card_e1["f"]), b"auth", 32))

    # Random wrong AuthKey rejected on sync.
    wrong_seed = cc.b64u(secrets.token_bytes(32))
    wrong_hdr = _signed_headers(
        client, "center:1", wrong_seed, "GET", "/api/centers/1/sync"
    )
    r_wrong = client.get("/api/centers/1/sync", headers=wrong_hdr)
    assert r_wrong.status_code == 401
    assert r_wrong.json()["detail"]["error"] == "BAD_SIGNATURE"

    # Epoch 1 card succeeds in epoch 1.
    ok_e1 = client.get(
        "/api/centers/1/sync",
        headers=_signed_headers(
            client, "center:1", c1_auth_e1, "GET", "/api/centers/1/sync"
        ),
    )
    assert ok_e1.status_code == 200

    # Epoch 2 hard reset rotates F / AuthPub; old epoch 1 card must be rejected.
    r2 = client.post("/api/admin/reset?mode=hard", headers=adm_hdr)
    assert r2.status_code == 200
    epoch2 = r2.json()["epoch"]
    assert epoch2 == epoch1 + 1

    old_hdr = _signed_headers(
        client, "center:1", c1_auth_e1, "GET", "/api/centers/1/sync"
    )
    r_old = client.get("/api/centers/1/sync", headers=old_hdr)
    assert r_old.status_code == 401
    assert r_old.json()["detail"]["error"] == "BAD_SIGNATURE"

    # New epoch 2 card succeeds.
    c1_card_e2 = _load_card(artifacts, "center_1.json")
    assert c1_card_e2["e"] == epoch2
    assert c1_card_e2["f"] != c1_card_e1["f"]
    c1_auth_e2 = cc.b64u(cc.hkdf(cc.unb64u(c1_card_e2["f"]), b"auth", 32))
    ok_e2 = client.get(
        "/api/centers/1/sync",
        headers=_signed_headers(
            client, "center:1", c1_auth_e2, "GET", "/api/centers/1/sync"
        ),
    )
    assert ok_e2.status_code == 200
    assert ok_e2.json()["epoch"] == epoch2


def test_auto_generated_passwords_when_unset(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("GHOST_DB", str(tmp_path / "autopw.db"))
    monkeypatch.delenv("ADMIN_PASSWORD", raising=False)
    monkeypatch.delenv("ANALYST_PASSWORD", raising=False)

    auth.ensure_users()
    out = capsys.readouterr().out
    assert "Generated initial admin password:" in out
    assert "Generated initial analyst password:" in out

    admin_pw = [
        line.split(": ", 1)[1].strip()
        for line in out.splitlines()
        if "Generated initial admin password:" in line
    ][0]
    res = auth.authenticate_user("admin", admin_pw)
    assert res["role"] == "admin"


def test_setup_1000_papers_performance(tmp_path, monkeypatch):
    """Benchmark full 500-center / 1,000-paper setup_ceremony.run latency."""
    monkeypatch.setenv("GHOST_DB", str(tmp_path / "perf.db"))
    monkeypatch.setenv("ARTIFACTS_DIR", str(tmp_path / "artifacts"))
    monkeypatch.setenv("TIMELOCK", "off")
    monkeypatch.setenv("T0_DELAY_S", "180")
    monkeypatch.setenv("ADMIN_PASSWORD", "perf-admin")
    monkeypatch.setenv("ANALYST_PASSWORD", "perf-analyst")

    pe, ml, al, fo = _make_fake_prince_modules(num_centers=500)
    monkeypatch.setattr(setup_ceremony, "paper_engine", pe)
    monkeypatch.setattr(setup_ceremony, "merkle_ledger", ml)
    monkeypatch.setattr(setup_ceremony, "audit_logger", al)
    monkeypatch.setattr(setup_ceremony, "forensics", fo)

    res = setup_ceremony.run(1, False, rng_seed=42)
    assert res["state"] == "MERKLE_ANCHORED"
    assert res["elapsed_s"] < 60.0
    cards_dir = tmp_path / "artifacts" / "cards"
    assert len(list(cards_dir.glob("center_*.json"))) == 500
    assert len(list(cards_dir.glob("trustee_*.json"))) == 5
    assert len(list(cards_dir.glob("*.png"))) == 9
    print(f"1,000-paper setup elapsed_s={res['elapsed_s']}")


_REAL_QUICKNET_ROUND = 34709882
_REAL_QUICKNET_SIG = (
    "b6284b5efd4d2a4bd3391feb51e5984c429942ae407b0385fde4e5602ccb1032"
    "4f3f7d02199c839cc52b9e718123ab96"
)


def test_timelock_bridge_encrypt_decrypt_and_bls_rejection(tmp_path, monkeypatch):
    monkeypatch.setenv("GHOST_DB", str(tmp_path / "tl_unit.db"))
    monkeypatch.setenv("TIMELOCK", "off")
    secret = secrets.token_bytes(32)

    with pytest.raises(tl.TimelockError):
        tl.encrypt(secret, _REAL_QUICKNET_ROUND)
    with pytest.raises(tl.TimelockError):
        tl.decrypt("BEGIN AGE ENCRYPTED FILE", _REAL_QUICKNET_ROUND, _REAL_QUICKNET_SIG)

    monkeypatch.setenv("TIMELOCK", "on")
    info = tl.chain_info(live=False)["chain_info"]
    assert info["hash"] == tl.QUICKNET_CHAIN_HASH
    assert info["period"] == 3
    assert info["genesis_time"] == tl.QUICKNET_GENESIS
    assert info["schemeID"] == "bls-unchained-g1-rfc9380"

    assert tl.verify_beacon(_REAL_QUICKNET_ROUND, _REAL_QUICKNET_SIG)["ok"] is True

    # Forged signature (1 bit flipped) & mismatched round must fail BLS check.
    bad_sig = _REAL_QUICKNET_SIG[:-2] + f"{int(_REAL_QUICKNET_SIG[-2:], 16) ^ 1:02x}"
    with pytest.raises(tl.BadBeaconError):
        tl.verify_beacon(_REAL_QUICKNET_ROUND, bad_sig)
    with pytest.raises(tl.BadBeaconError):
        tl.verify_beacon(_REAL_QUICKNET_ROUND + 1, _REAL_QUICKNET_SIG)
    with pytest.raises(tl.BadBeaconError):
        tl.verify_beacon(_REAL_QUICKNET_ROUND, "abcd")

    ct = tl.encrypt(secret, _REAL_QUICKNET_ROUND)
    assert "BEGIN AGE ENCRYPTED FILE" in ct
    assert tl.decrypt(ct, _REAL_QUICKNET_ROUND, _REAL_QUICKNET_SIG) == secret

    # Future round cannot be decrypted early even with a real past signature.
    future_round = tl.compute_r0(int(time.time()) + 120)
    ct_future = tl.encrypt(secret, future_round)
    with pytest.raises(tl.BadBeaconError):
        tl.decrypt(ct_future, future_round, _REAL_QUICKNET_SIG)


def test_timelock_on_ceremony_beacon_release_and_demo(ghost_env):
    client = ghost_env["client"]
    artifacts = ghost_env["artifacts_dir"]
    monkeypatch = ghost_env["monkeypatch"]

    from backend.routers import release_routes as rr

    rr._DEMO_ITEMS.clear()
    rr._BEACON_CACHE.clear()
    rr._BEACON_NEG_TS.clear()


def test_hard_reset_clears_tamper_state_and_anchor_ref_url_validation(ghost_env):
    client = ghost_env["client"]
    monkeypatch = ghost_env["monkeypatch"]
    fo = ghost_env["forensics"]

    admin = _login(client, "admin", "admin-secret-pw")
    adm_hdr = {"Authorization": f"Bearer {admin['token']}"}

    # Simulate tamper left active before hard reset -> setup_ceremony must clear it.
    reset_calls = []
    tamper_state = {"mode": "ciphertext"}
    monkeypatch.setattr(fo, "tamper_mode", lambda: tamper_state["mode"])

    def _spy_reset(conn):
        reset_calls.append(conn is not None)
        tamper_state["mode"] = "off"

    monkeypatch.setattr(fo, "reset_results", _spy_reset)

    hard = client.post("/api/admin/reset?mode=hard", headers=adm_hdr)
    assert hard.status_code == 200
    assert reset_calls == [True]
    assert client.get("/api/status").json()["tamper"] == "off"

    # anchor-ref rejects non-http(s) / malformed schemes (blocks stored javascript:/data: links).
    for bad_url in (
        "javascript:alert(1)",
        "data:text/html,<script>1</script>",
        "ftp://gist.github.com/u/1",
        "https://",
        "gist.github.com/u/1",
    ):
        bad_res = client.post("/api/admin/anchor-ref", json={"url": bad_url}, headers=adm_hdr)
        assert bad_res.status_code == 422, f"Expected 422 for {bad_url!r}, got {bad_res.status_code}"
        assert bad_res.json()["detail"]["error"] == "BAD_INPUT"

    ok_res = client.post(
        "/api/admin/anchor-ref",
        json={"url": "  https://gist.github.com/zaahid/anchor_1  "},
        headers=adm_hdr,
    )
    assert ok_res.status_code == 200
    assert ok_res.json() == {"external_ref": "https://gist.github.com/zaahid/anchor_1"}


def test_login_rate_limiting_and_nonexistent_user_timing_safety(ghost_env):
    client = ghost_env["client"]
    auth.clear_login_throttle()

    # Nonexistent username runs dummy scrypt verification and fails with 401.
    unknown = client.post(
        "/api/auth/login",
        json={"username": "nonexistent_user", "password": "pw"},
        headers={"CF-Connecting-IP": "10.0.0.99"},
    )
    assert unknown.status_code == 401
    assert unknown.json()["detail"]["error"] == "NOT_AUTHENTICATED"

    # 5 consecutive failures for (10.0.0.1, admin) trigger 429 RATE_LIMITED on the 6th attempt.
    ip1_hdr = {"CF-Connecting-IP": "10.0.0.1"}
    for _ in range(auth.LOGIN_MAX_FAILS):
        fail = client.post(
            "/api/auth/login",
            json={"username": "admin", "password": "wrong-pw"},
            headers=ip1_hdr,
        )
        assert fail.status_code == 401

    locked = client.post(
        "/api/auth/login",
        json={"username": "admin", "password": "admin-secret-pw"},
        headers=ip1_hdr,
    )
    assert locked.status_code == 429
    assert locked.json()["detail"]["error"] == "RATE_LIMITED"
    assert int(locked.headers["Retry-After"]) >= 1

    # Different client IP is not locked out and valid login clears its own key.
    ip2_ok = client.post(
        "/api/auth/login",
        json={"username": "admin", "password": "admin-secret-pw"},
        headers={"CF-Connecting-IP": "10.0.0.2"},
    )
    assert ip2_ok.status_code == 200
    assert ip2_ok.json()["role"] == "admin"

    auth.clear_login_throttle()

    admin = _login(client, "admin", "admin-secret-pw")
    adm_hdr = {"Authorization": f"Bearer {admin['token']}"}

    # With TIMELOCK=off, P2 endpoints return 404.
    assert client.post("/api/timelock/demo", json={"text": "x"}, headers=adm_hdr).status_code == 404
    assert client.get("/api/timelock/demo/missing", headers=adm_hdr).status_code == 404
    assert (
        client.post(
            "/api/beacon",
            json={"round": _REAL_QUICKNET_ROUND, "signature": _REAL_QUICKNET_SIG},
            headers=adm_hdr,
        ).status_code
        == 404
    )

    monkeypatch.setenv("TIMELOCK", "on")
    monkeypatch.setenv("T0_DELAY_S", "10")
    monkeypatch.setenv("TIMELOCK_DEMO_DELAY_S", "60")
    monkeypatch.setattr(tl, "fetch_beacon", lambda r: {"ok": False, "relay_has_beacon": False, "round": r})

    clock = _install_fake_clock(monkeypatch)
    orig_compute_r0 = tl.compute_r0
    # Pin compute_r0 for this test epoch so setup encrypts real T to _REAL_QUICKNET_ROUND
    # and we verify genuine offline tlock decrypt + HKDF seed2 token unlock end-to-end.
    monkeypatch.setattr(tl, "compute_r0", lambda t0_val: _REAL_QUICKNET_ROUND)

    hard = client.post("/api/admin/reset?mode=hard", headers=adm_hdr)
    assert hard.status_code == 200
    epoch = hard.json()["epoch"]
    t0 = hard.json()["t0"]

    st = client.get("/api/status").json()
    assert st["timelock"] is True
    assert st["r0"] == _REAL_QUICKNET_ROUND
    assert ss.get_T() is None

    anchor_disk = json.loads((artifacts / f"anchor_{epoch}.json").read_text(encoding="utf-8"))
    assert anchor_disk["timelock"] is True
    assert anchor_disk["r0"] == _REAL_QUICKNET_ROUND

    # Restore compute_r0 to test real future-round demo locking.
    monkeypatch.setattr(tl, "compute_r0", orig_compute_r0)
    assert client.post("/api/timelock/demo", json={"text": ""}, headers=adm_hdr).status_code == 422

    demo_create = client.post("/api/timelock/demo", json={"text": "ASTRA-LIVE-LOCK"}, headers=adm_hdr)
    assert demo_create.status_code == 200
    demo_id = demo_create.json()["id"]
    demo_status = client.get(f"/api/timelock/demo/{demo_id}", headers=adm_hdr)
    assert demo_status.status_code == 200
    assert demo_status.json()["status"] == "locked"
    assert demo_status.json()["relay_has_beacon"] is False
    assert demo_status.json()["seconds_left"] > 0
    assert demo_status.json()["text"] is None

    # Arm 3 release shares before T0 -> blocked by T0 gate.
    cards = {i: _load_card(artifacts, f"trustee_{i}.json") for i in range(1, 6)}
    for tid in (1, 2, 3):
        body = json.dumps({"kind": "release", "share": cards[tid]["rs"]}, separators=(",", ":")).encode("utf-8")
        hdr = _signed_headers(client, f"trustee:{tid}", cards[tid]["k"], "POST", f"/api/quorum/{epoch}/shares", body)
        r = client.post(f"/api/quorum/{epoch}/shares", content=body, headers={**hdr, "Content-Type": "application/json"})
        assert r.status_code == 200

    c1_card = _load_card(artifacts, "center_1.json")
    c1_f = cc.unb64u(c1_card["f"])
    c1_seed = cc.b64u(cc.hkdf(c1_f, b"auth", 32))
    assert (
        client.get(
            f"/api/release/{epoch}/1",
            headers=_signed_headers(client, "center:1", c1_seed, "GET", f"/api/release/{epoch}/1"),
        ).status_code
        == 409
    )

    # Even after T0, without relay beacon or uploaded beacon it remains QUORUM_ARMED.
    clock["ts"] = t0 + 5
    assert client.get("/api/status").json()["state"] == "QUORUM_ARMED"

    # Forged beacon rejected with 422 BAD_BEACON before touching DB/release.
    forged_sig = _REAL_QUICKNET_SIG[:-2] + f"{int(_REAL_QUICKNET_SIG[-2:], 16) ^ 1:02x}"
    forged_res = client.post(
        "/api/beacon",
        json={"round": _REAL_QUICKNET_ROUND, "signature": forged_sig},
        headers=adm_hdr,
    )
    assert forged_res.status_code == 422
    assert forged_res.json()["detail"]["error"] == "BAD_BEACON"
    assert client.get("/api/status").json()["state"] == "QUORUM_ARMED"

    # Valid beacon via POST /api/beacon passes BLS, unlocks ct_t -> T, builds seed2 tokens, and wipes T.
    valid_res = client.post(
        "/api/beacon",
        json={"round": _REAL_QUICKNET_ROUND, "signature": _REAL_QUICKNET_SIG},
        headers=adm_hdr,
    )
    assert valid_res.status_code == 200
    assert valid_res.json() == {"ok": True}
    assert client.get("/api/status").json()["state"] == "RELEASE_OPEN"
    assert ss.get_T() is None

    # Create a demo locked to _REAL_QUICKNET_ROUND and confirm it opens via BLS-verified cached beacon.
    monkeypatch.setattr(tl, "compute_r0", lambda t0_val: _REAL_QUICKNET_ROUND)
    demo2 = client.post("/api/timelock/demo", json={"text": "ASTRA-UNLOCKED"}, headers=adm_hdr)
    assert demo2.status_code == 200
    demo2_id = demo2.json()["id"]
    demo2_open = client.get(f"/api/timelock/demo/{demo2_id}", headers=adm_hdr)
    assert demo2_open.status_code == 200
    assert demo2_open.json() == {
        "status": "open",
        "relay_has_beacon": True,
        "seconds_left": 0,
        "text": "ASTRA-UNLOCKED",
    }

    # Center 1 token opens its sealed paper (proving T matched setup seed2!).
    sync_data = client.get(
        "/api/centers/1/sync",
        headers=_signed_headers(client, "center:1", c1_seed, "GET", "/api/centers/1/sync"),
    ).json()
    assert sync_data["pins"]["timelock"] is True
    assert sync_data["pins"]["r0"] == _REAL_QUICKNET_ROUND
    rel = client.get(
        f"/api/release/{epoch}/1",
        headers=_signed_headers(client, "center:1", c1_seed, "GET", f"/api/release/{epoch}/1"),
    )
    assert rel.status_code == 200
    tok = cc.parse_token(cc.unb64u(rel.json()["token"]))
    pkg1 = next(p for p in sync_data["packages"] if p["version"] == 1)
    pt = json.loads(
        cc.open_paper(
            cc.unb64u(pkg1["ct_blob"]),
            cc.unb64u(pkg1["wrapped_dek"]),
            c1_f,
            tok["seed2"],
            epoch,
            1,
            1,
        ).decode("utf-8")
    )
    assert len(pt["questions"]) == 5
    assert pt["center"] == 1
    assert pt["epoch"] == epoch

    # Soft reset keeps cached public beacon in anchors, so re-arming releases offline too.
    assert client.post("/api/admin/reset?mode=soft", headers=adm_hdr).status_code == 200
    for tid in (2, 4, 5):
        body = json.dumps({"kind": "release", "share": cards[tid]["rs"]}, separators=(",", ":")).encode("utf-8")
        hdr = _signed_headers(client, f"trustee:{tid}", cards[tid]["k"], "POST", f"/api/quorum/{epoch}/shares", body)
        r2 = client.post(f"/api/quorum/{epoch}/shares", content=body, headers={**hdr, "Content-Type": "application/json"})
        assert r2.status_code == 200
    assert r2.json()["state"] == "RELEASE_OPEN"

    rr._DEMO_ITEMS.clear()
    rr._BEACON_CACHE.clear()
    rr._BEACON_NEG_TS.clear()


def test_hard_reset_clears_tamper_state_and_anchor_ref_url_validation(ghost_env):
    client = ghost_env["client"]
    monkeypatch = ghost_env["monkeypatch"]
    fo = ghost_env["forensics"]

    admin = _login(client, "admin", "admin-secret-pw")
    adm_hdr = {"Authorization": f"Bearer {admin['token']}"}

    # Simulate tamper left active before hard reset -> setup_ceremony must clear it.
    reset_calls = []
    tamper_state = {"mode": "ciphertext"}
    monkeypatch.setattr(fo, "tamper_mode", lambda: tamper_state["mode"])

    def _spy_reset(conn):
        reset_calls.append(conn is not None)
        tamper_state["mode"] = "off"

    monkeypatch.setattr(fo, "reset_results", _spy_reset)

    hard = client.post("/api/admin/reset?mode=hard", headers=adm_hdr)
    assert hard.status_code == 200
    assert reset_calls == [True]
    assert client.get("/api/status").json()["tamper"] == "off"

    # anchor-ref rejects non-http(s) / malformed schemes (blocks stored javascript:/data: links).
    for bad_url in (
        "javascript:alert(1)",
        "data:text/html,<script>1</script>",
        "ftp://gist.github.com/u/1",
        "https://",
        "gist.github.com/u/1",
    ):
        bad_res = client.post("/api/admin/anchor-ref", json={"url": bad_url}, headers=adm_hdr)
        assert bad_res.status_code == 422, f"Expected 422 for {bad_url!r}, got {bad_res.status_code}"
        assert bad_res.json()["detail"]["error"] == "BAD_INPUT"

    ok_res = client.post(
        "/api/admin/anchor-ref",
        json={"url": "  https://gist.github.com/zaahid/anchor_1  "},
        headers=adm_hdr,
    )
    assert ok_res.status_code == 200
    assert ok_res.json() == {"external_ref": "https://gist.github.com/zaahid/anchor_1"}


def test_login_rate_limiting_and_nonexistent_user_timing_safety(ghost_env):
    client = ghost_env["client"]
    auth.clear_login_throttle()

    # Nonexistent username runs dummy scrypt verification and fails with 401.
    unknown = client.post(
        "/api/auth/login",
        json={"username": "nonexistent_user", "password": "pw"},
        headers={"CF-Connecting-IP": "10.0.0.99"},
    )
    assert unknown.status_code == 401
    assert unknown.json()["detail"]["error"] == "NOT_AUTHENTICATED"

    # 5 consecutive failures for (10.0.0.1, admin) trigger 429 RATE_LIMITED on the 6th attempt.
    ip1_hdr = {"CF-Connecting-IP": "10.0.0.1"}
    for _ in range(auth.LOGIN_MAX_FAILS):
        fail = client.post(
            "/api/auth/login",
            json={"username": "admin", "password": "wrong-pw"},
            headers=ip1_hdr,
        )
        assert fail.status_code == 401

    locked = client.post(
        "/api/auth/login",
        json={"username": "admin", "password": "admin-secret-pw"},
        headers=ip1_hdr,
    )
    assert locked.status_code == 429
    assert locked.json()["detail"]["error"] == "RATE_LIMITED"
    assert int(locked.headers["Retry-After"]) >= 1

    # Different client IP is not locked out and valid login clears its own key.
    ip2_ok = client.post(
        "/api/auth/login",
        json={"username": "admin", "password": "admin-secret-pw"},
        headers={"CF-Connecting-IP": "10.0.0.2"},
    )
    assert ip2_ok.status_code == 200
    assert ip2_ok.json()["role"] == "admin"

    auth.clear_login_throttle()
