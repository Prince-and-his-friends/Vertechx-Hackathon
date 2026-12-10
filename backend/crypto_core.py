"""All server crypto (CONTRACT §5, §6).

C0 STUB. Owner: Zaahid. Only Zaahid edits this file (shared/CONTRACT.md §3).
Signatures follow shared/CONTRACT.md §7. Replace the bodies; keep the names.
"""


def hkdf(ikm: bytes, info: bytes, length: int) -> bytes:
    raise NotImplementedError("owner: Zaahid")


def aad(epoch: int, c: int, v: int) -> bytes:
    raise NotImplementedError("owner: Zaahid")


def seed(S: bytes, epoch: int, c: int, v: int) -> bytes:
    raise NotImplementedError("owner: Zaahid")


def seed2(seed16: bytes, T: bytes) -> bytes:
    raise NotImplementedError("owner: Zaahid")


def seal_paper(plain: bytes, F: bytes, seed2: bytes, epoch: int, c: int, v: int) -> tuple[bytes, bytes]:
    """Returns (ct_blob, wrapped_dek)."""
    raise NotImplementedError("owner: Zaahid")


def open_paper(ct_blob: bytes, wrapped_dek: bytes, F: bytes, seed2: bytes, epoch: int, c: int, v: int) -> bytes:
    raise NotImplementedError("owner: Zaahid")


def sign_key_from_S(S: bytes):
    raise NotImplementedError("owner: Zaahid")


def auth_key_from_F(F: bytes):
    raise NotImplementedError("owner: Zaahid")


def seal_archive(A: bytes, epoch: int, obj: dict) -> bytes:
    raise NotImplementedError("owner: Zaahid")


def open_archive(A: bytes, epoch: int, blob: bytes) -> dict:
    raise NotImplementedError("owner: Zaahid")


def shamir_split(secret32: bytes, n: int = 5, k: int = 3) -> list[bytes]:
    raise NotImplementedError("owner: Zaahid")


def shamir_combine(shares: list[bytes]) -> bytes:
    raise NotImplementedError("owner: Zaahid")


def build_token(*args, **kwargs) -> bytes:
    raise NotImplementedError("owner: Zaahid")


def parse_token(raw: bytes) -> dict:
    raise NotImplementedError("owner: Zaahid")


def b64u(b: bytes) -> str:
    raise NotImplementedError("owner: Zaahid")


def unb64u(s: str) -> bytes:
    raise NotImplementedError("owner: Zaahid")


def voice_encode(c: int, v: int, seed2: bytes) -> str:
    raise NotImplementedError("owner: Zaahid")


def voice_decode(s: str) -> tuple[int, int, bytes]:
    raise NotImplementedError("owner: Zaahid")


def fingerprint(b: bytes) -> str:
    raise NotImplementedError("owner: Zaahid")
