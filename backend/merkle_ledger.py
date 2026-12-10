"""Merkle commitment tree, 10-hash proofs, external anchor verification, and root recomputation."""

from __future__ import annotations

import base64
import hashlib
import importlib
import json
import sqlite3
import struct
from pathlib import Path
from typing import Any

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

PAD_LEAF: bytes = hashlib.sha256(b"\x02EMPTY").digest()
TREE_SIZE: int = 1024
PROOF_LEN: int = 10


def _import_config():
    for mod_name in ("backend.config", "config"):
        try:
            return importlib.import_module(mod_name)
        except ImportError:
            continue
    return None


def _unb64u(s: str) -> bytes:
    pad = "=" * ((4 - len(s) % 4) % 4)
    return base64.urlsafe_b64decode(s + pad)


def _to_bytes32(val: bytes | str) -> bytes:
    if isinstance(val, (bytes, bytearray, memoryview)):
        return bytes(val)
    return bytes.fromhex(val)


def _to_hex(val: bytes | str | None) -> str:
    if val is None:
        return ""
    if isinstance(val, (bytes, bytearray, memoryview)):
        return bytes(val).hex()
    return str(val).lower()


def _to_blob(val: bytes | bytearray | memoryview | str) -> bytes:
    if isinstance(val, (bytes, bytearray, memoryview)):
        return bytes(val)
    return _unb64u(val)


def leaf_index(c: int, v: int) -> int:
    """Compute canonical Merkle leaf index 0..999 for (center, version)."""
    return (v - 1) * 500 + (c - 1)


def comp_hash(salt16: bytes, items: list[tuple[int, int]] | list[list[int]]) -> bytes:
    """CompHash = SHA256(salt16 || json.dumps([[q_id, perm_idx], ...], separators=(',', ':')))."""
    canonical = [[int(q_id), int(perm_idx)] for q_id, perm_idx in items]
    payload = json.dumps(canonical, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(bytes(salt16) + payload).digest()


def leaf(epoch: int, c: int, v: int, comp_hash32: bytes, ct_sha256_32: bytes) -> bytes:
    """Leaf = SHA256(0x00 || epoch4 || c2 || v1 || CompHash || SHA256(ct_blob))."""
    header = struct.pack(">BIHB", 0x00, int(epoch), int(c), int(v))
    return hashlib.sha256(header + bytes(comp_hash32) + bytes(ct_sha256_32)).digest()


def _node(left: bytes, right: bytes) -> bytes:
    return hashlib.sha256(b"\x01" + left + right).digest()


def build_tree(leaves_by_index: list[bytes]) -> tuple[bytes, list[list[bytes]]]:
    """Build padded 1,024-leaf Merkle tree and return (root, 10-hash proofs per leaf)."""
    n = len(leaves_by_index)
    if n > TREE_SIZE:
        raise ValueError(f"Expected at most {TREE_SIZE} leaves, got {n}")

    level: list[bytes] = [bytes(lf) for lf in leaves_by_index] + [PAD_LEAF] * (TREE_SIZE - n)
    levels: list[list[bytes]] = [level]

    cur = level
    while len(cur) > 1:
        nxt = [_node(cur[i], cur[i + 1]) for i in range(0, len(cur), 2)]
        levels.append(nxt)
        cur = nxt

    root = levels[-1][0]
    proofs: list[list[bytes]] = []
    for idx in range(n):
        pos = idx
        proof: list[bytes] = []
        for lvl_idx in range(PROOF_LEN):
            sib_pos = pos ^ 1
            proof.append(levels[lvl_idx][sib_pos])
            pos >>= 1
        proofs.append(proof)

    return root, proofs


def verify_proof(
    leaf_hash: bytes | str,
    index: int,
    proof: list[bytes | str],
    root: bytes | str,
) -> bool:
    """Verify a bottom-up 10-hash Merkle inclusion proof."""
    if index < 0 or index >= TREE_SIZE or len(proof) != PROOF_LEN:
        return False
    cur = _to_bytes32(leaf_hash)
    root_b = _to_bytes32(root)
    pos = index
    for sib in proof:
        sib_b = _to_bytes32(sib)
        if (pos & 1) == 0:
            cur = _node(cur, sib_b)
        else:
            cur = _node(sib_b, cur)
        pos >>= 1
    return cur == root_b


def get_artifacts_dir(artifacts_dir: str | Path | None = None) -> Path:
    """Resolve artifacts directory from explicit argument or backend.config.settings()."""
    if artifacts_dir is not None:
        return Path(artifacts_dir)
    cfg_mod = _import_config()
    if cfg_mod is not None and hasattr(cfg_mod, "settings"):
        st = cfg_mod.settings()
        if hasattr(st, "artifacts_dir"):
            return Path(st.artifacts_dir)
        if isinstance(st, dict) and "artifacts_dir" in st:
            return Path(st["artifacts_dir"])
    return Path("artifacts")


def load_external_anchor(epoch: int, artifacts_dir: str | Path | None = None) -> dict[str, Any] | None:
    """Load artifacts/anchor_<epoch>.json if it exists."""
    base = get_artifacts_dir(artifacts_dir)
    path = base / f"anchor_{epoch}.json"
    if not path.is_file():
        return None
    return json.loads(path.read_text(encoding="utf-8"))


def verify_anchor_signature(anchor: dict[str, Any]) -> bool:
    """Verify Ed25519 signature over b'GHOST-ROOT-V1' || epoch4 || root32."""
    try:
        epoch = int(anchor["epoch"])
        root_b = bytes.fromhex(anchor["root"])
        sig_b = _unb64u(anchor["root_sig"])
        pub_b = _unb64u(anchor["sign_pub"])
        pub = Ed25519PublicKey.from_public_bytes(pub_b)
        msg = b"GHOST-ROOT-V1" + struct.pack(">I", epoch) + root_b
        pub.verify(sig_b, msg)
        return True
    except (KeyError, ValueError, TypeError, InvalidSignature):
        return False


def recompute_root(
    conn: sqlite3.Connection,
    archive: dict[str, Any],
    epoch: int,
    external_root: bytes | str | None = None,
    artifacts_dir: str | Path | None = None,
) -> tuple[bytes, list[int]]:
    """Recompute all 1,000 leaves from SQLite ct_blob + opened archive and flag mismatching indices."""
    rows = conn.execute(
        "SELECT center, version, ct_blob, ct_hash, comp_hash, leaf_index, proof_json "
        "FROM papers WHERE epoch = ?",
        (epoch,),
    ).fetchall()

    row_map: dict[tuple[int, int], sqlite3.Row] = {}
    for row in rows:
        row_map[(int(row["center"]), int(row["version"]))] = row

    anchor_root_b: bytes | None = None
    if external_root is not None:
        anchor_root_b = _to_bytes32(external_root)
    else:
        ext = load_external_anchor(epoch, artifacts_dir=artifacts_dir)
        if ext is not None and "root" in ext:
            anchor_root_b = bytes.fromhex(ext["root"])
        else:
            arow = conn.execute(
                "SELECT root FROM anchors WHERE epoch = ?", (epoch,)
            ).fetchone()
            if arow is not None and arow["root"]:
                anchor_root_b = bytes.fromhex(arow["root"])

    leaves: list[bytes] = [PAD_LEAF] * 1000
    bad_indices: set[int] = set()
    paper_questions = archive.get("paper_questions", {})
    salts = archive.get("salts", {})

    for v in (1, 2):
        for c in range(1, 501):
            idx = leaf_index(c, v)
            row = row_map.get((c, v))
            if row is None:
                bad_indices.add(idx)
                continue

            key = f"{c}-{v}"
            items = paper_questions.get(key)
            salt_hex = salts.get(key)
            if items is None or salt_hex is None:
                bad_indices.add(idx)
                continue

            ct_blob = _to_blob(row["ct_blob"])
            ct_sha = hashlib.sha256(ct_blob).digest()
            salt16 = bytes.fromhex(salt_hex)
            ch = comp_hash(salt16, items)
            lf = leaf(epoch, c, v, ch, ct_sha)
            leaves[idx] = lf

            # Detect archive question/perm edits vs stored DB comp_hash
            stored_ch_hex = _to_hex(row["comp_hash"])
            if stored_ch_hex and ch.hex() != stored_ch_hex:
                bad_indices.add(idx)

            # Detect SQLite ct_blob edits vs stored ct_hash
            stored_ct_hex = _to_hex(row["ct_hash"])
            if stored_ct_hex and ct_sha.hex() != stored_ct_hex:
                bad_indices.add(idx)

            # Detect tampering even if DB hashes were rewritten alongside ct_blob
            if anchor_root_b is not None and row["proof_json"]:
                try:
                    proof_list = json.loads(row["proof_json"])
                    if not verify_proof(lf, idx, proof_list, anchor_root_b):
                        bad_indices.add(idx)
                except (json.JSONDecodeError, TypeError, ValueError):
                    bad_indices.add(idx)

    new_root, _ = build_tree(leaves)
    return new_root, sorted(bad_indices)

