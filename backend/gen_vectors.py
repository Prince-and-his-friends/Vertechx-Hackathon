"""Deterministic cross-language test vector generator for GHOST PAPER."""

from __future__ import annotations

import hashlib
import json
import struct
from pathlib import Path

from backend import crypto_core as cc

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_VECTORS_PATH = REPO_ROOT / "shared" / "test_vectors.json"


def _det_bytes(label: str, length: int) -> bytes:
    """Derive deterministic fixed bytes for test vectors using SHA-256 expansion."""
    out = bytearray()
    counter = 0
    while len(out) < length:
        out.extend(
            hashlib.sha256(f"GHOST-VEC:{label}:{counter}".encode("utf-8")).digest()
        )
        counter += 1
    return bytes(out[:length])


def _flip_byte(data: bytes, index: int) -> bytes:
    buf = bytearray(data)
    buf[index] ^= 0x01
    return bytes(buf)


def _merkle_comp_hash(salt16: bytes, items: list[list[int]]) -> bytes:
    payload = json.dumps(items, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(salt16 + payload).digest()


def _merkle_leaf(
    epoch: int, c: int, v: int, comp_hash32: bytes, ct_sha256_32: bytes
) -> bytes:
    return hashlib.sha256(
        b"\x00" + cc.aad(epoch, c, v) + comp_hash32 + ct_sha256_32
    ).digest()


def _merkle_node(left: bytes, right: bytes) -> bytes:
    return hashlib.sha256(b"\x01" + left + right).digest()


def _merkle_pad() -> bytes:
    return hashlib.sha256(b"\x02" + b"EMPTY").digest()


def _build_unlock_case(
    *,
    name: str,
    epoch: int,
    center: int,
    ver: int,
    timelock: bool,
    S: bytes,
    F: bytes,
    T: bytes | None,
) -> dict:
    paper_obj = {
        "epoch": epoch,
        "center": center,
        "version": ver,
        "questions": [
            {
                "pos": 1,
                "q_id": 123,
                "topic": "Network Security",
                "text": "Deterministic vector question?",
                "options": ["Alpha", "Beta", "Delta", "Gamma"],
            }
        ],
    }
    plain_str = json.dumps(paper_obj, ensure_ascii=False, separators=(",", ":"))
    plain = plain_str.encode("utf-8")

    seed_raw = cc.seed(S, epoch, center, ver)
    s2 = cc.seed2(seed_raw, T if timelock else None)
    kek_bytes = cc.kek(F, s2)
    aad_bytes = cc.aad(epoch, center, ver)

    dek = _det_bytes(f"{name}:dek", 32)
    ct_nonce = _det_bytes(f"{name}:ct_nonce", 12)
    wrap_nonce = _det_bytes(f"{name}:wrap_nonce", 12)
    ct_blob, wrapped_dek = cc.seal_paper(
        plain,
        F,
        s2,
        epoch,
        center,
        ver,
        dek=dek,
        ct_nonce=ct_nonce,
        wrap_nonce=wrap_nonce,
    )

    sign_seed = cc.hkdf(S, b"sign", 32)
    sign_key = cc.sign_key_from_S(S)
    sign_pub = cc.ed25519_pub_bytes(sign_key)

    auth_seed = cc.hkdf(F, b"auth", 32)
    auth_key = cc.auth_key_from_F(F)
    auth_pub = cc.ed25519_pub_bytes(auth_key)

    release_ts = 1796900000
    deadline = release_ts + 180 * 60
    tok_nonce = _det_bytes(f"{name}:tok_nonce", 8)
    ct_hash = hashlib.sha256(ct_blob).digest()
    bundle_prefix = ct_hash[:12]

    token_raw = cc.build_token(
        sign_key,
        epoch,
        center,
        ver,
        release_ts,
        deadline,
        s2,
        bundle_prefix,
        nonce=tok_nonce,
    )
    voice_code = cc.voice_encode(center, ver, s2)

    req_nonce = _det_bytes(f"{name}:req_nonce", 32).hex()
    req_method = "GET"
    req_path = f"/api/centers/{center}/sync"
    req_body = b""
    req_msg = cc.build_request_message(req_method, req_path, req_nonce, req_body)
    req_sig = cc.sign_request(auth_key, req_method, req_path, req_nonce, req_body)

    return {
        "name": name,
        "kind": "unlock",
        "expect": "pass",
        "timelock": timelock,
        "epoch": epoch,
        "center": center,
        "ver": ver,
        "S_b64u": cc.b64u(S),
        "F_b64u": cc.b64u(F),
        "T_b64u": cc.b64u(T) if timelock and T is not None else None,
        "seed_b64u": cc.b64u(seed_raw),
        "seed2_b64u": cc.b64u(s2),
        "kek_b64u": cc.b64u(kek_bytes),
        "dek_b64u": cc.b64u(dek),
        "aad_hex": aad_bytes.hex(),
        "sign_seed_b64u": cc.b64u(sign_seed),
        "sign_pub_b64u": cc.b64u(sign_pub),
        "sign_fpr": cc.fingerprint(sign_pub),
        "auth_seed_b64u": cc.b64u(auth_seed),
        "auth_pub_b64u": cc.b64u(auth_pub),
        "auth_fpr": cc.fingerprint(auth_pub),
        "plaintext_utf8": plain_str,
        "ct_blob_b64u": cc.b64u(ct_blob),
        "ct_sha256_hex": ct_hash.hex(),
        "wrapped_dek_b64u": cc.b64u(wrapped_dek),
        "release_ts": release_ts,
        "deadline": deadline,
        "token_nonce_b64u": cc.b64u(tok_nonce),
        "bundle_prefix_hex": bundle_prefix.hex(),
        "token_hex": token_raw.hex(),
        "token_b64u": cc.b64u(token_raw),
        "voice_code": voice_code,
        "signed_request": {
            "id": f"center:{center}",
            "method": req_method,
            "path": req_path,
            "nonce": req_nonce,
            "body_b64u": cc.b64u(req_body),
            "message_utf8": req_msg.decode("utf-8"),
            "message_hex": req_msg.hex(),
            "sig_b64u": req_sig,
        },
    }


def generate_vectors() -> dict:
    """Build the complete deterministic vector suite."""
    S = _det_bytes("master_S", 32)
    F = _det_bytes("center_401_F", 32)
    wrong_F = _det_bytes("wrong_F", 32)
    T = _det_bytes("timelock_T", 32)

    case_v1 = _build_unlock_case(
        name="unlock_v1_timelock_off",
        epoch=7,
        center=401,
        ver=1,
        timelock=False,
        S=S,
        F=F,
        T=None,
    )
    case_v2 = _build_unlock_case(
        name="unlock_v2_timelock_off",
        epoch=7,
        center=401,
        ver=2,
        timelock=False,
        S=S,
        F=F,
        T=None,
    )
    case_tl = _build_unlock_case(
        name="unlock_v1_timelock_on",
        epoch=7,
        center=401,
        ver=1,
        timelock=True,
        S=S,
        F=F,
        T=T,
    )

    # Negative unlock cases derived from case_v1.
    tok_raw_bad_sig = _flip_byte(bytes.fromhex(case_v1["token_hex"]), 60)
    case_bad_token_sig = {
        **case_v1,
        "name": "token_flipped_sig",
        "expect": "fail",
        "failure_reason": "bad_token_sig",
        "token_hex": tok_raw_bad_sig.hex(),
        "token_b64u": cc.b64u(tok_raw_bad_sig),
    }

    case_wrong_f = {
        **case_v1,
        "name": "unlock_wrong_f",
        "expect": "fail",
        "failure_reason": "wrong_f",
        "F_b64u": cc.b64u(wrong_F),
    }

    ct_raw = cc.unb64u(case_v1["ct_blob_b64u"])
    ct_flipped_body = _flip_byte(ct_raw, 16)
    case_flipped_ct = {
        **case_v1,
        "name": "unlock_flipped_ct",
        "expect": "fail",
        "failure_reason": "flipped_ct",
        "ct_blob_b64u": cc.b64u(ct_flipped_body),
    }

    ct_flipped_tag = _flip_byte(ct_raw, len(ct_raw) - 1)
    case_flipped_tag = {
        **case_v1,
        "name": "unlock_flipped_tag",
        "expect": "fail",
        "failure_reason": "flipped_tag",
        "ct_blob_b64u": cc.b64u(ct_flipped_tag),
    }

    # Voice cases.
    valid_voice = case_v1["voice_code"]
    # Alter first character cleanly inside Crockford alphabet.
    first_char = valid_voice[0]
    alt_char = "1" if first_char != "1" else "2"
    typo_voice = alt_char + valid_voice[1:]
    case_voice_pass = {
        "name": "voice_valid",
        "kind": "voice",
        "expect": "pass",
        "center": 401,
        "ver": 1,
        "seed2_b64u": case_v1["seed2_b64u"],
        "voice_code": valid_voice,
    }
    case_voice_fail = {
        "name": "voice_single_typo",
        "kind": "voice",
        "expect": "fail",
        "failure_reason": "voice_checksum",
        "center": 401,
        "ver": 1,
        "seed2_b64u": case_v1["seed2_b64u"],
        "voice_code": typo_voice,
    }

    # Merkle 1,024-leaf tree (1,000 real/deterministic leaves + 24 padding leaves).
    epoch = 7
    target_c = 401
    target_v = 1
    target_idx = (target_v - 1) * 500 + (target_c - 1)  # 400
    target_salt = _det_bytes("merkle_salt_401_1", 16)
    target_items = [[123, 3], [456, 7], [789, 12]]
    target_comp = _merkle_comp_hash(target_salt, target_items)
    target_ct_blob = cc.unb64u(case_v1["ct_blob_b64u"])
    target_ct_hash = hashlib.sha256(target_ct_blob).digest()

    leaves: list[bytes] = []
    for idx in range(1000):
        v = 1 if idx < 500 else 2
        c = (idx % 500) + 1
        if idx == target_idx:
            leaves.append(_merkle_leaf(epoch, c, v, target_comp, target_ct_hash))
        else:
            salt_i = _det_bytes(f"merkle_salt:{idx}", 16)
            items_i = [[idx + 1, (idx % 23) + 1]]
            comp_i = _merkle_comp_hash(salt_i, items_i)
            ct_hash_i = _det_bytes(f"merkle_ct_hash:{idx}", 32)
            leaves.append(_merkle_leaf(epoch, c, v, comp_i, ct_hash_i))

    pad_leaf = _merkle_pad()
    leaves.extend([pad_leaf] * 24)
    assert len(leaves) == 1024

    # Build tree bottom-up and capture 10-hash sibling proof for target_idx.
    level = leaves
    cur_idx = target_idx
    proof: list[bytes] = []
    while len(level) > 1:
        sib_idx = cur_idx ^ 1
        proof.append(level[sib_idx])
        next_level: list[bytes] = []
        for i in range(0, len(level), 2):
            next_level.append(_merkle_node(level[i], level[i + 1]))
        level = next_level
        cur_idx >>= 1
    assert len(proof) == 10
    root = level[0]

    sign_key = cc.sign_key_from_S(S)
    sign_pub = cc.ed25519_pub_bytes(sign_key)
    root_sig = cc.sign_root(sign_key, epoch, root)

    case_merkle = {
        "name": "merkle_leaf_400_proof",
        "kind": "merkle",
        "expect": "pass",
        "epoch": epoch,
        "center": target_c,
        "ver": target_v,
        "version": target_v,
        "index": target_idx,
        "items": target_items,
        "salt_hex": target_salt.hex(),
        "comp_hash": target_comp.hex(),
        "comp_hash_hex": target_comp.hex(),
        "ct_blob_b64u": cc.b64u(target_ct_blob),
        "ct_hash": target_ct_hash.hex(),
        "ct_sha256_hex": target_ct_hash.hex(),
        "leaf": leaves[target_idx].hex(),
        "leaf_hex": leaves[target_idx].hex(),
        "pad_leaf_hex": pad_leaf.hex(),
        "proof": [h.hex() for h in proof],
        "proof_hex": [h.hex() for h in proof],
        "root": root.hex(),
        "root_hex": root.hex(),
        "root_fpr": cc.fingerprint(root),
        "root_sig_b64u": cc.b64u(root_sig),
        "sign_pub_b64u": cc.b64u(sign_pub),
    }

    tampered_ct_blob = _flip_byte(target_ct_blob, 0)
    tampered_ct_hash = hashlib.sha256(tampered_ct_blob).digest()
    tampered_leaf = _merkle_leaf(epoch, target_c, target_v, target_comp, tampered_ct_hash)
    case_merkle_fail = {
        **case_merkle,
        "name": "merkle_tampered_ct",
        "expect": "fail",
        "failure_reason": "tampered_ct",
        "ct_blob_b64u": cc.b64u(tampered_ct_blob),
        "ct_hash": tampered_ct_hash.hex(),
        "ct_sha256_hex": tampered_ct_hash.hex(),
        "leaf": tampered_leaf.hex(),
        "leaf_hex": tampered_leaf.hex(),
    }

    # Shamir 3-of-5 case over p = 2^521 - 1.
    a1 = int.from_bytes(_det_bytes("shamir_a1", 65), "big") % cc.SHAMIR_PRIME
    a2 = int.from_bytes(_det_bytes("shamir_a2", 65), "big") % cc.SHAMIR_PRIME
    shares = cc.shamir_split(S, n=5, k=3, coeffs=(a1, a2))
    subset_indices = [1, 3, 5]
    subset_shares = [shares[i - 1] for i in subset_indices]
    combined = cc.shamir_combine(subset_shares)
    assert combined == S

    case_shamir = {
        "name": "shamir_3_of_5",
        "kind": "shamir",
        "expect": "pass",
        "secret_b64u": cc.b64u(S),
        "shares_b64u": [cc.b64u(sh) for sh in shares],
        "subset_indices": subset_indices,
        "subset_shares_b64u": [cc.b64u(sh) for sh in subset_shares],
        "combined_b64u": cc.b64u(combined),
    }

    # Dedicated signed-request cases (trustee POST with JSON body + tampered body fail).
    trustee_seed = _det_bytes("trustee_3_seed", 32)
    trustee_key = cc.ed25519_from_seed(trustee_seed)
    trustee_pub = cc.ed25519_pub_bytes(trustee_key)
    post_body_str = json.dumps(
        {"kind": "release", "share": cc.b64u(shares[2])},
        separators=(",", ":"),
    )
    post_body = post_body_str.encode("utf-8")
    post_nonce = _det_bytes("trustee_req_nonce", 32).hex()
    post_path = "/api/quorum/7/shares"
    post_msg = cc.build_request_message("POST", post_path, post_nonce, post_body)
    post_sig = cc.sign_request(trustee_key, "POST", post_path, post_nonce, post_body)

    case_req_pass = {
        "name": "signed_request_trustee_post",
        "kind": "signed_request",
        "expect": "pass",
        "id": "trustee:3",
        "seed_b64u": cc.b64u(trustee_seed),
        "pub_b64u": cc.b64u(trustee_pub),
        "method": "POST",
        "path": post_path,
        "nonce": post_nonce,
        "body_utf8": post_body_str,
        "body_b64u": cc.b64u(post_body),
        "message_utf8": post_msg.decode("utf-8"),
        "message_hex": post_msg.hex(),
        "sig_b64u": post_sig,
    }

    tampered_body_str = json.dumps(
        {"kind": "archive", "share": cc.b64u(shares[2])},
        separators=(",", ":"),
    )
    case_req_fail = {
        **case_req_pass,
        "name": "signed_request_tampered_body",
        "expect": "fail",
        "failure_reason": "body_mismatch",
        "body_utf8": tampered_body_str,
        "body_b64u": cc.b64u(tampered_body_str.encode("utf-8")),
    }

    return {
        "version": 1,
        "cases": [
            case_v1,
            case_v2,
            case_tl,
            case_bad_token_sig,
            case_wrong_f,
            case_flipped_ct,
            case_flipped_tag,
            case_voice_pass,
            case_voice_fail,
            case_merkle,
            case_merkle_fail,
            case_shamir,
            case_req_pass,
            case_req_fail,
        ],
    }


def generate_vectors_json() -> str:
    """Serialize vectors deterministically."""
    return json.dumps(generate_vectors(), indent=2, ensure_ascii=False) + "\n"


def write_vectors(output_path: Path = DEFAULT_VECTORS_PATH) -> Path:
    """Write shared/test_vectors.json to disk."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(generate_vectors_json(), encoding="utf-8")
    return output_path


def main() -> None:
    out = write_vectors()
    print(f"Wrote {out}")


if __name__ == "__main__":
    main()
