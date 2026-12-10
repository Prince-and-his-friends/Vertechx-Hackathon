"""Core cryptographic primitives, Shamir secret sharing, and release codes for GHOST PAPER."""

from __future__ import annotations

import base64
import hashlib
import json
import secrets
import struct
from typing import Iterable

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

SHAMIR_PRIME = (1 << 521) - 1
SHAMIR_SHARE_LEN = 67  # 1 B x + 66 B big-endian y
TOKEN_VERSION = 0x01
TOKEN_LEN = 116
TOKEN_SIGNED_LEN = 52
VOICE_VERSION = 0x01
VOICE_PAYLOAD_LEN = 20
CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
_CROCKFORD_INDEX = {ch: idx for idx, ch in enumerate(CROCKFORD_ALPHABET)}


def b64u(b: bytes) -> str:
    """Encode bytes as unpadded Base64URL."""
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode("ascii")


def unb64u(s: str) -> bytes:
    """Decode strict unpadded Base64URL text into bytes."""
    if not isinstance(s, str):
        raise ValueError("Base64URL input must be a string")
    if "=" in s:
        raise ValueError("Unpadded Base64URL string must not contain '='")
    pad = "=" * (-len(s) % 4)
    try:
        raw = base64.urlsafe_b64decode(s + pad)
    except Exception as exc:
        raise ValueError("Invalid Base64URL encoding") from exc
    if b64u(raw) != s:
        raise ValueError("Non-canonical Base64URL string")
    return raw


def zero_bytes(buf: bytearray | None) -> None:
    """Best-effort in-place zeroing of a mutable bytearray."""
    if buf is None:
        return
    for idx in range(len(buf)):
        buf[idx] = 0


def hkdf(ikm: bytes, info: bytes, length: int) -> bytes:
    """Derive key material using HKDF-SHA256 with empty salt."""
    if length <= 0:
        raise ValueError("HKDF output length must be positive")
    return HKDF(
        algorithm=hashes.SHA256(),
        length=length,
        salt=None,
        info=info,
    ).derive(bytes(ikm))


def aad(epoch: int, c: int, v: int) -> bytes:
    """Build 7-byte big-endian AAD: epoch(4) || center(2) || version(1)."""
    if not (0 <= epoch <= 0xFFFFFFFF):
        raise ValueError(f"epoch out of uint32 range: {epoch}")
    if not (0 <= c <= 0xFFFF):
        raise ValueError(f"center out of uint16 range: {c}")
    if not (0 <= v <= 0xFF):
        raise ValueError(f"version out of uint8 range: {v}")
    return struct.pack(">IHB", epoch, c, v)


def seed(S: bytes, epoch: int, c: int, v: int) -> bytes:
    """Derive 16-byte Seed[c,v] from master release secret S."""
    return hkdf(S, b"seed" + aad(epoch, c, v), 16)


def seed2(seed16: bytes, T: bytes | None = None) -> bytes:
    """Derive 16-byte Seed'[c,v]; equals Seed[c,v] when T is None (TIMELOCK=off)."""
    if len(seed16) != 16:
        raise ValueError("seed16 must be 16 bytes")
    if T is None:
        return bytes(seed16)
    if len(T) == 0:
        raise ValueError("timelock secret T must be non-empty when provided")
    return hkdf(bytes(seed16) + bytes(T), b"seed2", 16)


def kek(F: bytes, s2: bytes) -> bytes:
    """Derive 32-byte Key Encryption Key from center secret F and Seed'."""
    if len(F) != 32:
        raise ValueError("Center secret F must be 32 bytes")
    if len(s2) != 16:
        raise ValueError("Seed' must be 16 bytes")
    return hkdf(bytes(F) + bytes(s2), b"kek", 32)


def archive_key_from_A(A: bytes) -> bytes:
    """Derive 32-byte archive encryption key from archive secret A."""
    if len(A) != 32:
        raise ValueError("Archive secret A must be 32 bytes")
    return hkdf(A, b"archive", 32)


def ed25519_from_seed(seed32: bytes) -> Ed25519PrivateKey:
    """Construct an Ed25519 private key from a 32-byte RFC 8032 seed."""
    if len(seed32) != 32:
        raise ValueError("Ed25519 seed must be 32 bytes")
    return Ed25519PrivateKey.from_private_bytes(bytes(seed32))


def ed25519_pub_from_bytes(pub32: bytes) -> Ed25519PublicKey:
    """Construct an Ed25519 public key from 32 raw bytes."""
    if len(pub32) != 32:
        raise ValueError("Ed25519 public key must be 32 bytes")
    return Ed25519PublicKey.from_public_bytes(bytes(pub32))


def ed25519_pub_bytes(key: Ed25519PrivateKey | Ed25519PublicKey) -> bytes:
    """Extract raw 32-byte Ed25519 public key bytes."""
    pub = key.public_key() if isinstance(key, Ed25519PrivateKey) else key
    return pub.public_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PublicFormat.Raw,
    )


def sign_key_from_S(S: bytes) -> Ed25519PrivateKey:
    """Derive Ed25519 SignKey from 32-byte master release secret S."""
    if len(S) != 32:
        raise ValueError("Master release secret S must be 32 bytes")
    return ed25519_from_seed(hkdf(S, b"sign", 32))


def auth_key_from_F(F: bytes) -> Ed25519PrivateKey:
    """Derive Ed25519 AuthKey[c] from 32-byte center secret F."""
    if len(F) != 32:
        raise ValueError("Center secret F must be 32 bytes")
    return ed25519_from_seed(hkdf(F, b"auth", 32))


def aes_gcm_encrypt(
    key32: bytes,
    plaintext: bytes,
    aad_bytes: bytes,
    *,
    nonce: bytes | None = None,
) -> bytes:
    """Encrypt plaintext with AES-256-GCM; returns nonce(12) || ct || tag(16)."""
    if len(key32) != 32:
        raise ValueError("AES-256-GCM key must be 32 bytes")
    iv = secrets.token_bytes(12) if nonce is None else bytes(nonce)
    if len(iv) != 12:
        raise ValueError("AES-GCM nonce must be 12 bytes")
    ct_and_tag = AESGCM(bytes(key32)).encrypt(iv, bytes(plaintext), bytes(aad_bytes))
    return iv + ct_and_tag


def aes_gcm_decrypt(key32: bytes, blob: bytes, aad_bytes: bytes) -> bytes:
    """Decrypt nonce(12) || ct || tag(16) using AES-256-GCM."""
    if len(key32) != 32:
        raise ValueError("AES-256-GCM key must be 32 bytes")
    if len(blob) < 28:  # 12 B nonce + 16 B tag
        raise ValueError("AES-GCM blob is too short")
    iv = bytes(blob[:12])
    ct_and_tag = bytes(blob[12:])
    return AESGCM(bytes(key32)).decrypt(iv, ct_and_tag, bytes(aad_bytes))


def seal_paper(
    plain: bytes,
    F: bytes,
    s2: bytes,
    epoch: int,
    c: int,
    v: int,
    *,
    dek: bytes | None = None,
    ct_nonce: bytes | None = None,
    wrap_nonce: bytes | None = None,
) -> tuple[bytes, bytes]:
    """Encrypt paper plaintext with a fresh DEK and wrap DEK with KEK(F, Seed')."""
    a = aad(epoch, c, v)
    dek_buf = bytearray(secrets.token_bytes(32) if dek is None else dek)
    if len(dek_buf) != 32:
        zero_bytes(dek_buf)
        raise ValueError("DEK must be 32 bytes")
    kek_buf = bytearray(kek(F, s2))
    try:
        ct_blob = aes_gcm_encrypt(bytes(dek_buf), plain, a, nonce=ct_nonce)
        wrapped_dek = aes_gcm_encrypt(bytes(kek_buf), bytes(dek_buf), a, nonce=wrap_nonce)
        return ct_blob, wrapped_dek
    finally:
        zero_bytes(kek_buf)
        if dek is None:
            zero_bytes(dek_buf)


def open_paper(
    ct_blob: bytes,
    wrapped_dek: bytes,
    F: bytes,
    s2: bytes,
    epoch: int,
    c: int,
    v: int,
) -> bytes:
    """Unwrap DEK with KEK(F, Seed') and decrypt paper plaintext."""
    if len(wrapped_dek) != 60:
        raise ValueError(f"wrapped_dek must be 60 bytes, got {len(wrapped_dek)}")
    a = aad(epoch, c, v)
    kek_buf = bytearray(kek(F, s2))
    dek_buf: bytearray | None = None
    try:
        dek_buf = bytearray(aes_gcm_decrypt(bytes(kek_buf), wrapped_dek, a))
        return aes_gcm_decrypt(bytes(dek_buf), ct_blob, a)
    finally:
        zero_bytes(kek_buf)
        zero_bytes(dek_buf)


def seal_archive(
    A: bytes,
    epoch: int,
    obj: dict,
    *,
    nonce: bytes | None = None,
) -> bytes:
    """Seal archive JSON dict with ArchiveKey derived from A."""
    if not (0 <= epoch <= 0xFFFFFFFF):
        raise ValueError(f"epoch out of uint32 range: {epoch}")
    key_buf = bytearray(archive_key_from_A(A))
    aad_bytes = b"GHOST-ARCHIVE-V1" + struct.pack(">I", epoch)
    pt = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    try:
        return aes_gcm_encrypt(bytes(key_buf), pt, aad_bytes, nonce=nonce)
    finally:
        zero_bytes(key_buf)


def open_archive(A: bytes, epoch: int, blob: bytes) -> dict:
    """Open and parse sealed archive JSON dict using A."""
    if not (0 <= epoch <= 0xFFFFFFFF):
        raise ValueError(f"epoch out of uint32 range: {epoch}")
    key_buf = bytearray(archive_key_from_A(A))
    aad_bytes = b"GHOST-ARCHIVE-V1" + struct.pack(">I", epoch)
    try:
        pt = aes_gcm_decrypt(bytes(key_buf), blob, aad_bytes)
        return json.loads(pt.decode("utf-8"))
    finally:
        zero_bytes(key_buf)


def shamir_split(
    secret32: bytes,
    n: int = 5,
    k: int = 3,
    *,
    coeffs: tuple[int, ...] | None = None,
) -> list[bytes]:
    """Split a 32-byte secret using k-of-n Shamir secret sharing over p = 2^521 - 1."""
    if len(secret32) != 32:
        raise ValueError("secret32 must be 32 bytes")
    if not (2 <= k <= n <= 255):
        raise ValueError("Invalid Shamir parameters")
    secret_int = int.from_bytes(secret32, "big")
    if coeffs is None:
        poly_coeffs = [secret_int] + [secrets.randbelow(SHAMIR_PRIME) for _ in range(k - 1)]
    else:
        if len(coeffs) != k - 1:
            raise ValueError(f"Expected {k - 1} coefficients")
        for c in coeffs:
            if not (0 <= c < SHAMIR_PRIME):
                raise ValueError("Shamir coefficient out of field range")
        poly_coeffs = [secret_int, *coeffs]

    shares: list[bytes] = []
    for x in range(1, n + 1):
        y = 0
        # Horner's method evaluates from highest-degree coefficient down.
        for coef in reversed(poly_coeffs):
            y = (y * x + coef) % SHAMIR_PRIME
        shares.append(bytes([x]) + y.to_bytes(66, "big"))
    return shares


def shamir_combine(shares: Iterable[bytes], *, k: int = 3, max_x: int = 5) -> bytes:
    """Combine k-of-5 Shamir shares (67 B each) via Lagrange interpolation at x=0."""
    share_list = list(shares)
    if len(share_list) < k:
        raise ValueError(f"At least {k} shares required, got {len(share_list)}")

    points: list[tuple[int, int]] = []
    seen_x: set[int] = set()
    for sh in share_list:
        if not isinstance(sh, (bytes, bytearray)) or len(sh) != SHAMIR_SHARE_LEN:
            raise ValueError(f"Each share must be {SHAMIR_SHARE_LEN} bytes")
        x = sh[0]
        if not (1 <= x <= max_x):
            raise ValueError(f"Share x-coordinate out of range 1..{max_x}: {x}")
        if x in seen_x:
            raise ValueError(f"Duplicate share x-coordinate: {x}")
        seen_x.add(x)
        y = int.from_bytes(sh[1:], "big")
        if y >= SHAMIR_PRIME:
            raise ValueError("Share y-coordinate exceeds field prime")
        points.append((x, y))

    secret_int = 0
    for i, (xi, yi) in enumerate(points):
        num = 1
        den = 1
        for j, (xj, _) in enumerate(points):
            if i != j:
                num = (num * (-xj)) % SHAMIR_PRIME
                den = (den * (xi - xj)) % SHAMIR_PRIME
        lagrange = (num * pow(den, -1, SHAMIR_PRIME)) % SHAMIR_PRIME
        secret_int = (secret_int + yi * lagrange) % SHAMIR_PRIME

    if secret_int >= (1 << 256):
        raise ValueError("Combined secret does not fit in 32 bytes")
    return secret_int.to_bytes(32, "big")


def sign_root(sign_key: Ed25519PrivateKey, epoch: int, root32: bytes) -> bytes:
    """Sign Merkle root using domain separation GHOST-ROOT-V1."""
    if len(root32) != 32:
        raise ValueError("Merkle root must be 32 bytes")
    msg = b"GHOST-ROOT-V1" + struct.pack(">I", epoch) + bytes(root32)
    return sign_key.sign(msg)


def verify_root_sig(
    sign_pub: bytes | Ed25519PublicKey,
    epoch: int,
    root32: bytes,
    sig: bytes,
) -> bool:
    """Verify Merkle root signature."""
    if len(root32) != 32 or len(sig) != 64:
        return False
    pub = ed25519_pub_from_bytes(sign_pub) if isinstance(sign_pub, (bytes, bytearray)) else sign_pub
    msg = b"GHOST-ROOT-V1" + struct.pack(">I", epoch) + bytes(root32)
    try:
        pub.verify(bytes(sig), msg)
        return True
    except InvalidSignature:
        return False


def build_request_message(method: str, path: str, nonce: str, raw_body: bytes) -> bytes:
    """Build canonical GHOST-REQ-V1 message for signed center/trustee HTTP requests."""
    body_hash = hashlib.sha256(raw_body).hexdigest()
    return f"GHOST-REQ-V1\n{method.upper()}\n{path}\n{nonce}\n{body_hash}".encode("utf-8")


def sign_request(
    priv_key: Ed25519PrivateKey,
    method: str,
    path: str,
    nonce: str,
    raw_body: bytes = b"",
) -> str:
    """Sign an HTTP request and return Base64URL signature."""
    msg = build_request_message(method, path, nonce, raw_body)
    return b64u(priv_key.sign(msg))


def verify_request_sig(
    pub: bytes | Ed25519PublicKey,
    method: str,
    path: str,
    nonce: str,
    raw_body: bytes,
    sig_b64: str,
) -> bool:
    """Verify a signed HTTP request header against a raw or parsed Ed25519 public key."""
    try:
        sig = unb64u(sig_b64)
    except ValueError:
        return False
    if len(sig) != 64:
        return False
    pub_key = ed25519_pub_from_bytes(pub) if isinstance(pub, (bytes, bytearray)) else pub
    msg = build_request_message(method, path, nonce, raw_body)
    try:
        pub_key.verify(sig, msg)
        return True
    except InvalidSignature:
        return False


def fingerprint(b: bytes) -> str:
    """Compute SHA-256 fingerprint formatted as 16 uppercase hex chars in 4 groups."""
    h = hashlib.sha256(bytes(b)).hexdigest()[:16].upper()
    return f"{h[0:4]}-{h[4:8]}-{h[8:12]}-{h[12:16]}"


def build_token(
    sign_key: Ed25519PrivateKey,
    epoch: int,
    center: int,
    ver: int,
    release_ts: int,
    deadline: int,
    seed2_bytes: bytes,
    bundle_prefix: bytes,
    *,
    nonce: bytes | None = None,
) -> bytes:
    """Build and sign the 116-byte release token."""
    if not (1 <= epoch <= 0xFFFFFFFF):
        raise ValueError(f"Invalid epoch: {epoch}")
    if not (1 <= center <= 500):
        raise ValueError(f"Invalid center id: {center}")
    if ver not in (1, 2):
        raise ValueError(f"Invalid paper version: {ver}")
    if not (0 <= release_ts <= 0xFFFFFFFF and 0 <= deadline <= 0xFFFFFFFF):
        raise ValueError("Timestamps must fit uint32")
    if len(seed2_bytes) != 16:
        raise ValueError("seed2 must be 16 bytes")
    if len(bundle_prefix) != 12:
        raise ValueError("bundle_prefix must be 12 bytes")

    tok_nonce = secrets.token_bytes(8) if nonce is None else bytes(nonce)
    if len(tok_nonce) != 8:
        raise ValueError("token nonce must be 8 bytes")

    header = struct.pack(">BIHBII", TOKEN_VERSION, epoch, center, ver, release_ts, deadline)
    body = header + tok_nonce + bytes(seed2_bytes) + bytes(bundle_prefix)
    assert len(body) == TOKEN_SIGNED_LEN
    sig = sign_key.sign(body)
    raw = body + sig
    assert len(raw) == TOKEN_LEN
    return raw


def parse_token(raw: bytes | str) -> dict:
    """Parse a 116-byte raw token or 155-character Base64URL token."""
    if isinstance(raw, str):
        raw_bytes = unb64u(raw)
    elif isinstance(raw, (bytes, bytearray)):
        raw_bytes = bytes(raw)
    else:
        raise ValueError("Token must be bytes or Base64URL string")

    if len(raw_bytes) != TOKEN_LEN:
        raise ValueError(f"Token must be {TOKEN_LEN} bytes, got {len(raw_bytes)}")
    version, epoch, center, ver, release_ts, deadline = struct.unpack(
        ">BIHBII", raw_bytes[:16]
    )
    if version != TOKEN_VERSION:
        raise ValueError(f"Unsupported token version: {version}")

    return {
        "version": version,
        "epoch": epoch,
        "center": center,
        "ver": ver,
        "release_ts": release_ts,
        "deadline": deadline,
        "nonce": raw_bytes[16:24],
        "seed2": raw_bytes[24:40],
        "bundle_prefix": raw_bytes[40:52],
        "sig": raw_bytes[52:116],
        "raw": raw_bytes,
    }


def verify_token(
    token_or_raw: dict | bytes | str,
    sign_pub: bytes | Ed25519PublicKey,
    *,
    expected_epoch: int | None = None,
    expected_center: int | None = None,
    expected_ct_blob: bytes | None = None,
    expected_ct_hash: bytes | None = None,
) -> dict:
    """Validate token fields, bundle hash prefix, and Ed25519 signature in contract order."""
    parsed = token_or_raw if isinstance(token_or_raw, dict) else parse_token(token_or_raw)
    if len(parsed["raw"]) != TOKEN_LEN or parsed["version"] != TOKEN_VERSION:
        raise ValueError("Invalid token length or version")
    if expected_epoch is not None and parsed["epoch"] != expected_epoch:
        raise ValueError("Token epoch mismatch")
    if expected_center is not None and parsed["center"] != expected_center:
        raise ValueError("Token center mismatch")
    if parsed["ver"] not in (1, 2):
        raise ValueError("Invalid paper version in token")

    if expected_ct_blob is not None:
        expected_prefix = hashlib.sha256(expected_ct_blob).digest()[:12]
        if parsed["bundle_prefix"] != expected_prefix:
            raise ValueError("Token bundle hash prefix mismatch")
    elif expected_ct_hash is not None:
        if parsed["bundle_prefix"] != expected_ct_hash[:12]:
            raise ValueError("Token bundle hash prefix mismatch")

    pub = ed25519_pub_from_bytes(sign_pub) if isinstance(sign_pub, (bytes, bytearray)) else sign_pub
    try:
        pub.verify(parsed["sig"], parsed["raw"][:TOKEN_SIGNED_LEN])
    except InvalidSignature as exc:
        raise ValueError("Invalid token signature") from exc
    return parsed


def _luhn_mod32_check(values: list[int]) -> int:
    """Compute Luhn mod 32 check value over 8 base-32 values from right to left."""
    n = 32
    factor = 2
    total = 0
    for val in reversed(values):
        addend = factor * val
        addend = (addend // n) + (addend % n)
        total += addend
        factor = 1 if factor == 2 else 2
    return (n - (total % n)) % n


def voice_encode(c: int, v: int, s2: bytes) -> str:
    """Encode (center, ver, Seed') into 36-char Crockford Base32 with Luhn mod 32 check chars."""
    if not (1 <= c <= 500):
        raise ValueError(f"Invalid center id: {c}")
    if v not in (1, 2):
        raise ValueError(f"Invalid paper version: {v}")
    if len(s2) != 16:
        raise ValueError("seed2 must be 16 bytes")

    payload = struct.pack(">BHB", VOICE_VERSION, c, v) + bytes(s2)
    assert len(payload) == VOICE_PAYLOAD_LEN
    val = int.from_bytes(payload, "big")

    data_vals = [(val >> shift) & 0x1F for shift in range(155, -1, -5)]
    groups: list[str] = []
    for start in range(0, 32, 8):
        block = data_vals[start : start + 8]
        check = _luhn_mod32_check(block)
        groups.append("".join(CROCKFORD_ALPHABET[x] for x in (*block, check)))
    return "-".join(groups)


def voice_decode(s: str) -> tuple[int, int, bytes]:
    """Decode and validate a 36-char Crockford Base32 voice code into (center, ver, seed2)."""
    if not isinstance(s, str):
        raise ValueError("Voice code must be a string")
    cleaned = (
        s.upper()
        .replace("-", "")
        .replace(" ", "")
        .replace("I", "1")
        .replace("L", "1")
        .replace("O", "0")
    )
    if len(cleaned) != 36:
        raise ValueError(f"Voice code must contain 36 characters, got {len(cleaned)}")

    data_vals: list[int] = []
    for start in range(0, 36, 9):
        group_str = cleaned[start : start + 9]
        vals: list[int] = []
        for ch in group_str:
            if ch not in _CROCKFORD_INDEX:
                raise ValueError(f"Invalid Crockford Base32 character: {ch!r}")
            vals.append(_CROCKFORD_INDEX[ch])
        expected_check = _luhn_mod32_check(vals[:8])
        if vals[8] != expected_check:
            raise ValueError("Voice code check character mismatch")
        data_vals.extend(vals[:8])

    val = 0
    for digit in data_vals:
        val = (val << 5) | digit
    payload = val.to_bytes(VOICE_PAYLOAD_LEN, "big")
    version, c, v = struct.unpack(">BHB", payload[:4])
    if version != VOICE_VERSION:
        raise ValueError(f"Unsupported voice code version: {version}")
    if not (1 <= c <= 500):
        raise ValueError(f"Invalid center id in voice code: {c}")
    if v not in (1, 2):
        raise ValueError(f"Invalid paper version in voice code: {v}")
    return c, v, payload[4:20]
