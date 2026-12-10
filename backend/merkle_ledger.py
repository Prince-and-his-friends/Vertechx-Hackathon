"""CompHash, leaves, 1,024-leaf tree, 10-hash proofs, anchor (CONTRACT §8).

C0 STUB. Owner: Prince. Only Prince edits this file (shared/CONTRACT.md §3).
Signatures follow shared/CONTRACT.md §7. Replace the bodies; keep the names.
"""


def comp_hash(salt16: bytes, items: list) -> bytes:
    raise NotImplementedError("owner: Prince")


def leaf(epoch: int, c: int, v: int, comp_hash32: bytes, ct_sha256_32: bytes) -> bytes:
    raise NotImplementedError("owner: Prince")


def build_tree(leaves_by_index: list[bytes]) -> tuple[bytes, list[list[bytes]]]:
    raise NotImplementedError("owner: Prince")


def verify_proof(leaf: bytes, index: int, proof: list[bytes], root: bytes) -> bool:
    raise NotImplementedError("owner: Prince")


def recompute_root(conn, archive: dict, epoch: int) -> tuple[bytes, list[int]]:
    raise NotImplementedError("owner: Prince")
