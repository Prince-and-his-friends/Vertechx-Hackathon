# GHOST PAPER: build contract (`shared/CONTRACT.md`)

This file is the single source of truth for the build.
- It follows spec v6 (`docs/GHOST_PAPER_spec_v6.html`). Where the spec doesn't say, this file decides; the two don't conflict.
- Endpoints and JSON shapes are in `shared/api_contract.md`.
- **Only Bhavaneeth edits files in `shared/`.** The one exception is `shared/test_vectors.json`, which Zaahid's `backend/gen_vectors.py` generates.
- To change something here, ask in team chat. Bhavaneeth then edits, pushes to `main`, and announces it.
- Every agent rereads this file after each `git merge origin/main`.

---

## 1. Scope for a 10-hour sprint

There are 40 build hours (4 people × 10 h). v6 planned 64, so scope is tiered.

| Tier | Meaning | Items |
|---|---|---|
| **P0** | The demo fails without it | 3,000-question bank → 1,000 papers meeting every hard constraint, with IRT spread ≤ 0.5 · encryption with center secret F + quorum seed · Shamir 3-of-5 with the SignKey public-key check · policy gate on the server clock (`TIMELOCK=off`) · 116 B signed token · center PWA opens in airplane mode from a QR or pasted token · Merkle root + 10-hash proofs + anchor JSON · archive quorum (3-of-5 opens the sealed bank; forensics can't run without it) · forensics on pasted text with verdict, tier and disclaimer · 4 one-click presets · tamper toggle → Merkle alert · HQ dashboard (fairness + quorum) · trustee portal (card scan + signed share) · `verify_all.py` |
| **P1** | Planned and in the demo flow | v2 switch (API + button) · audit chain + AuditKey checkpoints + audit view · voice code · soft reset · exam timer + reopen PIN · receipts · restore center from backup card · extra presets (3-center mix, assembled fabrication, setter-side, partial reorder, 3-question excerpt) |
| **P2** | Only if P0 and P1 are green at checkpoint C3 | drand time-lock (`TIMELOCK=on`) + Time-lock demo panel + `POST /api/beacon` · PDF leak input · IRT sensitivity check · snapshot fallback screens · photo OCR (practically never) |

**Cut order if behind:**
1. Everything in P2
2. Voice code
3. v2 switch UI (keep the API and its test)
4. Audit view UI (keep the chain and its test)
5. Backup-card restore
6. Timer PIN

**Never cut:**
- the 1-mark rule
- 3-of-5 with the public-key check
- offline unlock ≤ 200 B
- the Merkle framing check before forensics
- verdicts with a tier and the disclaimer
- honest wording about what is built

### Time-lock rule (decided now, not on stage)

The build default is `TIMELOCK=off`. With it off:
- Seed' = Seed.
- The server refuses release before T0 by its own clock.

Zaahid may attempt `TIMELOCK=on` only after C3, and only if every P0 and P1 item is green. This is the only exception to the C3 feature freeze, and it must sit behind the flag. Leave it off unless a full run (arm → R0 → token → phone opens) passes on real phones before the final freeze.

**While it is off,** use exactly this wording on stage, in the README and on deck slides 1–3:
> "Release is a policy gate on the server clock, not time-lock encryption; any 3 trustees could open early. Production adds a drand time-lock."

Never present an untested time-lock as built.

---

## 2. Checkpoints (H = hours since the sprint started)

| When | Checkpoint | Pass condition |
|---|---|---|
| H0:45 | **C0 scaffold** | Bhavaneeth has pushed the scaffold to `main`: every file in §3 exists as a stub, and the backend and frontend both start. Everyone runs `git fetch origin` and puts their branch on `origin/main`. |
| H2:30 | **C1 vectors** | Zaahid has pushed `shared/test_vectors.json`. By H3:00, `node frontend/scripts/check_vectors.mjs` passes on Bhavaneeth's branch. If not, Zaahid and Bhavaneeth pair until it does. |
| H5:30 | **C2 first integration** | On `bhavaneeth`: hard reset runs the setup → 1,000 valid papers → root anchored → 3 trustee phones arm → tokens appear → an online center opens its paper in the browser. Merge, test, push to `backup`, and tag `policy-gate`. |
| H7:45 | **C3 full run** | On real phones: hard reset → card scans → arm → offline phone in airplane mode opens from the QR → leak drill → archive quorum → verdict → tamper toggle → Merkle alert. **Feature freeze** after this; only fixes from here. |
| H9:00 | **C4 code freeze** | `verify_all.py` green, all docs updated, `backup` pushed. Bhavaneeth fast-forwards `main` to `backup` (team agrees in chat). |
| H9–10 | Rehearse | Run the full demo twice with a stopwatch, plus Q&A. |

---

## 3. Repository layout and ownership (zero-conflict rule)

Each file has exactly one owner, and only that owner edits it.
- C0 creates every file below as a stub. Each owner then replaces their stubs, so merges are always one-sided.
- If you need a change in a file you don't own, write a **CROSS-TEAM REQUEST** (format in §11) and send it to the owner.

```
backend/
  __init__.py                       B
  main.py                           B  app, router mounting, static SPA serving, lifespan
  config.py                         B  settings() reads env at call time (GHOST_DB, TIMELOCK, T0_DELAY_S, ADMIN_PASSWORD, ARTIFACTS_DIR)
  database.py                       Z  SQLite WAL, serialized writer, full schema (§8)
  auth.py                           Z  scrypt admin/analyst login, bearer tokens, signed-request verification
  crypto_core.py                    Z  all server crypto (§5, §6)
  session_state.py                  Z  RAM-only state: pending shares, S, A, opened archive, challenges
  setup_ceremony.py                 Z  the setup pipeline (§9), used by hard reset
  timelock.py                       Z  TIMELOCK flag; P2: drand bridge via tools/tlock
  gen_vectors.py                    Z  writes shared/test_vectors.json
  routers/__init__.py               B
  routers/auth_routes.py            Z
  routers/release_routes.py         Z  status, sync, quorum, compromise, release, codes, receipts, archive close
  routers/admin_routes.py           Z  reset soft/hard, close-exam, audit-done
  seeder.py                         P  bank, centers, setters
  paper_engine.py                   P  difficulty, generator, IRT, watermark, paper JSON render
  merkle_ledger.py                  P  CompHash, leaves, tree, proofs, anchor
  audit_logger.py                   P  hash chain, AuditKey, checkpoints, verify
  forensics.py                      P  Merkle gate, matcher, scoring, cover, verdicts, presets, tamper
  routers/paper_routes.py           P  fairness, anchor, merkle proof
  routers/forensics_routes.py       P  presets, analyze, tamper
  routers/audit_routes.py           P  audit list, verify
  verify_all.py                     B
  tests/conftest.py                 B
  tests/test_crypto_release.py      Z
  tests/test_papers_forensics.py    P
tools/tlock/                        Z  (P2) package.json + tlock.mjs
shared/
  CONTRACT.md                       B
  api_contract.md                   B
  schemas.py                        B  Pydantic v2 models for every body in api_contract.md
  test_vectors.json                 Z  (generated, never hand-edited) shape: {"version":1,"cases":[{"name","kind","expect":"pass"|"fail", ...values}]}
frontend/
  package.json, package-lock.json   B
  vite.config.js, index.html        B
  src/main.jsx                      B
  src/App.jsx                       S  routes: / → /hq, /hq, /trustee, /forensics, /audit, /center/:id (lazy)
  src/styles/*                      S
  src/components/*                  S
  src/services/api.js               S  all HQ, trustee, forensics and audit calls (+ mock mode)
  src/pages/HQDashboard.jsx         S
  src/pages/TrusteePortal.jsx       S
  src/pages/ForensicsLab.jsx        S
  src/pages/AuditMerkleView.jsx     S
  public/snapshot/*.json            S  (P2) snapshot fallback data
  src/pages/CenterPWA.jsx           B
  src/lib/webcrypto.js              B  browser crypto (§7)
  src/lib/offlineStore.js           B  IndexedDB: center vault + trustee card
  src/lib/signedFetch.js            B  challenge → sign → fetch helper (centers and trustees)
  src/lib/qrScan.js                 B  html5-qrcode wrapper used by center and trustee pages
  src/lib/centerApi.js              B  center-only calls (sync, release, receipts)
  scripts/check_vectors.mjs         B  runs webcrypto.js against shared/test_vectors.json in Node
docs/
  GHOST_PAPER_spec_v6.html          B  (copied in at C0)
  BUILD_NOTES.md                    B
  README_zaahid.md                  Z
  README_prince.md                  P
  README_sanmay.md                  S
  README_bhavaneeth.md              B
README.md                           B  links the four docs/README_*.md files + run instructions
requirements.txt, .gitignore        B
pytest.ini                          B  [pytest] pythonpath = .   testpaths = backend/tests
artifacts/                          gitignored: DB, cards, anchor JSON, presets, keys
```

Key: Z = Zaahid, P = Prince, S = Sanmay, B = Bhavaneeth.

**Dependencies.** Bhavaneeth adds the full lists at C0, so nobody else needs to touch these files:
- **Backend:** fastapi, uvicorn[standard], pydantic>=2, cryptography, numpy, scikit-learn, rapidfuzz, qrcode[pil], httpx, pytest. P2 only: pymupdf.
- **Frontend:** react@19, react-dom@19, react-router-dom, vite, @vitejs/plugin-react, vite-plugin-pwa, tailwindcss@4, @tailwindcss/vite, recharts, lucide-react, qrcode.react, html5-qrcode, idb-keyval, @noble/curves, @noble/hashes. Dev: vitest.
- **Node** 20+ is required: `check_vectors.mjs` uses `globalThis.crypto.subtle`.

---

## 4. Identifiers and integer encodings

| Name | Range | Bytes (big-endian) |
|---|---|---|
| `epoch` | 1… (new value on every hard reset) | uint32, 4 B |
| `center` (c) | 1–500. 1–400 online, 401–500 offline | uint16, 2 B |
| `version` (v) | 1 = v1 (setter group A), 2 = v2 (group B) | uint8, 1 B |
| `q_id` | 1–3000 | uint16, 2 B |
| `trustee` | 1–5 | — |
| `setter` | 1–40. Group A = 1–20, group B = 21–40 | — |
| timestamps | Unix seconds, UTC | uint32 in tokens |

- `AAD(epoch, c, v)` = epoch(4) ‖ c(2) ‖ v(1), so 7 bytes.
- `leaf_index(c, v)` = (v − 1)·500 + (c − 1), so 0–999.
- **Wire encodings:**
  - Hashes, roots and proof entries are **lowercase hex**.
  - Keys, signatures, ciphertexts, shares and seeds are **Base64URL without padding**.
- **Demo centers:** 1 (online) and 401 (offline). Leak-drill sources: centers 7 and 123.

---

## 5. Cryptography (Python `crypto_core.py` ⇄ JS `webcrypto.js`, must match byte for byte)

### HKDF

**HKDF:** HKDF-SHA256 with salt = empty (zero-length, which RFC 5869 treats as 32 zero bytes). Python: `HKDF(algorithm=SHA256(), length=L, salt=None, info=info)`. WebCrypto: `salt: new Uint8Array(0)`.

| Value | Definition |
|---|---|
| `Seed[c,v]` | HKDF(ikm=S, info=`b"seed"` ‖ epoch4 ‖ c2 ‖ v1, L=16) |
| `Seed'[c,v]` | `TIMELOCK=on`: HKDF(ikm=Seed ‖ T, info=`b"seed2"`, L=16). **`TIMELOCK=off`: Seed' = Seed** |
| `KEK` | HKDF(ikm=F ‖ Seed', info=`b"kek"`, L=32) |
| `SignKey` | Ed25519 private key from the 32 B seed HKDF(ikm=S, info=`b"sign"`, L=32) |
| `AuthKey[c]` | Ed25519 from the 32 B seed HKDF(ikm=F, info=`b"auth"`, L=32). The server stores only `AuthPub` |
| `ArchiveKey` | HKDF(ikm=A, info=`b"archive"`, L=32) |
| `TrusteeKey[i]` | Random 32 B Ed25519 seed, printed on the trustee card. The server stores only `TrusteePub` |
| `AuditKey` | Random Ed25519 key made at setup, kept server-side in table `audit_keys` |

Ed25519 seeds follow RFC 8032 in both stacks: Python `Ed25519PrivateKey.from_private_bytes(seed)`, JS `ed25519.getPublicKey(seed)` / `ed25519.sign(msg, seed)` from @noble/curves.

### AES-256-GCM

- **Blob format:** `nonce(12) ‖ ciphertext ‖ tag(16)`. WebCrypto's `encrypt` already returns ciphertext ‖ tag; Python `AESGCM(key).encrypt(nonce, pt, aad)` returns the same.
- **Paper:** DEK = random 32 B. `ct_blob` = AES-GCM(DEK, paper_json_utf8, AAD(epoch, c, v)).
- **Wrap:** `wrapped_dek` = AES-GCM(KEK, DEK, AAD(epoch, c, v)), which is 12 + 32 + 16 = **60 B**.
- **Archive:** `archive_blob` = AES-GCM(ArchiveKey, archive_json_utf8, `b"GHOST-ARCHIVE-V1"` ‖ epoch4).
- A wrong Seed' or a wrong F makes the unwrap fail. That failure is the real authentication.
- **Security claim:** "AES-256-GCM with a 128-bit release factor". Never claim "256-bit end to end".

### Shamir 3-of-5 over p = 2^521 − 1

- The secret is a 32 B value read as a big-endian integer. Split it with a random degree-2 polynomial, share x = 1..5.
- **Share encoding:** x(1 B) ‖ y(66 B, big-endian) = **67 B**.
- Combine with Lagrange interpolation at 0. Reject fewer than 3 shares, duplicate x values, and x outside 1..5.
- S and A are split separately; the same trustee i gets the share with x = i of each.
- Never write a share to the database or the logs.

### Signatures and domain separation

| What | Signed by | Message |
|---|---|---|
| Merkle root | SignKey | `b"GHOST-ROOT-V1"` ‖ epoch4 ‖ root32 |
| Token | SignKey | the token's first 52 bytes (§6) |
| Audit checkpoint | AuditKey | `b"GHOST-CKPT-V1"` ‖ epoch4 ‖ chain_hash32 |
| Signed request (center or trustee) | AuthKey or TrusteeKey | §5.1 |

**Fingerprint** of a key or root: `SHA256(bytes)` → first 16 hex characters, uppercase, in 4 groups (`ABCD-EF01-2345-6789`).

### 5.1 Signed requests (centers and trustees)

1. `GET /api/challenge` returns `{nonce}`: 32 random bytes as hex. It works once and expires after 120 s.
2. The client sends three headers:
   - `X-Ghost-Id: center:17` or `trustee:3`
   - `X-Ghost-Nonce: <nonce>`
   - `X-Ghost-Sig: <b64url Ed25519 signature>`
3. Message = UTF-8 of
   `"GHOST-REQ-V1\n" + METHOD + "\n" + PATH + "\n" + nonce + "\n" + sha256_hex(raw_body_bytes)`
   - METHOD is uppercase.
   - PATH is the URL path without the query string, including `/api`, for example `/api/centers/17/sync`.
   - An empty body hashes the empty string.
4. The server checks the signature against `centers.auth_pub` or `trustees.trustee_pub`, consumes the nonce, and checks that the id matches the path (center 17 can only fetch `/centers/17/...`).

---

## 6. Release codes

### QR/SMS token: 116 B raw, 155 Base64URL characters (no padding)

| Offset | Field | Encoding | Bytes |
|---|---|---|---|
| 0 | Version | uint8 = 0x01 | 1 |
| 1 | EpochID | uint32 | 4 |
| 5 | CenterID | uint16 | 2 |
| 7 | PaperVer | uint8 (1 or 2) | 1 |
| 8 | ReleaseTS | uint32 (time the tokens were built) | 4 |
| 12 | Deadline | uint32 (T0 + 180 min, audit field) | 4 |
| 16 | Nonce | random | 8 |
| 24 | Seed'[c,v] | | 16 |
| 40 | BundleHashPrefix | SHA256(ct_blob)[0:12] | 12 |
| 52 | Signature | Ed25519 by SignKey over bytes 0–51 | 64 |

**Center check order:**
1. Length 116 and version 0x01.
2. Epoch equals the pinned epoch.
3. Center equals its own id.
4. Version is 1 or 2.
5. Bundle prefix equals SHA256(its ct_blob for that version)[0:12].
6. Signature verifies against the pinned `sign_pub`.
7. Then unwrap and decrypt.

### Voice code: 20 B, 36 characters

- **Payload:** 0x01 ‖ c(2) ‖ v(1) ‖ Seed'(16) = 20 B = 160 bits.
- **Encoding:** 32 Crockford Base32 characters, alphabet `0123456789ABCDEFGHJKMNPQRSTVWXYZ`. Take 5-bit groups from the most significant bit.
- **Check characters:** split into 4 blocks of 8 characters and append one **Luhn mod 32** check character per block, so 4 groups of 9 = 36 characters. Display as `XXXXXXXXC-XXXXXXXXC-XXXXXXXXC-XXXXXXXXC`.
- **Luhn mod N (N = 32):** over the 8 values, from right to left, with factor starting at 2:
  - addend = factor·value; then addend = addend // N + addend % N
  - sum += addend
  - swap factor between 2 and 1
  - check = (N − sum % N) % N
- **Decode:** uppercase; map I and L → 1, O → 0; strip dashes and spaces; verify all 4 check characters (a single typo must fail).
- The code is unsigned, carries no epoch (the center uses its pinned epoch) and no bundle hash. A wrong code fails the GCM unwrap.

---

## 7. Shared interfaces

### Python (call only these across module owners)

```python
# database.py (Z)
get_conn() -> sqlite3.Connection              # read connection, row_factory=sqlite3.Row
write() -> contextmanager[sqlite3.Connection]   # the single serialized writer; commits on exit
get_meta(key) -> str | None ; set_meta(conn, key, value)

# crypto_core.py (Z)
hkdf(ikm: bytes, info: bytes, length: int) -> bytes
aad(epoch, c, v) -> bytes
seed(S, epoch, c, v) -> bytes ; seed2(seed16, T) -> bytes
seal_paper(plain: bytes, F: bytes, seed2: bytes, epoch, c, v) -> tuple[bytes, bytes]   # (ct_blob, wrapped_dek)
open_paper(ct_blob, wrapped_dek, F, seed2, epoch, c, v) -> bytes
sign_key_from_S(S) -> Ed25519PrivateKey ; auth_key_from_F(F) -> Ed25519PrivateKey
seal_archive(A, epoch, obj: dict) -> bytes ; open_archive(A, epoch, blob) -> dict
shamir_split(secret32, n=5, k=3) -> list[bytes] ; shamir_combine(shares) -> bytes
build_token(...) -> bytes ; parse_token(raw) -> dict ; b64u(b) / unb64u(s)
voice_encode(c, v, seed2) -> str ; voice_decode(s) -> tuple[int, int, bytes]
fingerprint(b: bytes) -> str

# session_state.py (Z)
get_open_archive() -> dict | None     # forensics reads the opened archive from here
archive_is_open() -> bool

# paper_engine.py (P)
generate_bank(rng_seed: int) -> list[dict]          # question dicts (§8 archive layout)
generate_centers() -> list[dict]                    # {id, mode}
generate_papers(bank, epoch, watermark_key) -> tuple[dict, dict]
    # papers[(c, v)] = [(q_id, perm_idx), ... 90 items in paper order]; second item = fairness report
render_paper_json(bank_by_id, epoch, c, v, items) -> bytes   # the plaintext that gets encrypted
answer_key(bank_by_id, items) -> list[int]

# merkle_ledger.py (P)
comp_hash(salt16, items) -> bytes
leaf(epoch, c, v, comp_hash32, ct_sha256_32) -> bytes
build_tree(leaves_by_index: list[bytes]) -> tuple[bytes, list[list[bytes]]]   # root, proofs[index]
verify_proof(leaf, index, proof, root) -> bool
recompute_root(conn, archive: dict, epoch) -> tuple[bytes, list[int]]          # root, mismatching indices

# audit_logger.py (P)
init_epoch(conn, epoch) -> bytes                     # creates AuditKey, returns its public key
append(conn, type: str, data: dict, checkpoint: bool = False) -> str   # returns new head hex
verify(conn) -> dict
head(conn) -> str

# forensics.py (P)
make_presets(bank, papers, epoch, out_dir) -> None   # called by setup BEFORE the wipe
tamper_mode() -> str ; reset_results(conn) -> None
```

### JavaScript (Bhavaneeth's `src/lib/*`, which Sanmay's pages import)

```js
// webcrypto.js: works in browsers and in Node 20+ (uses globalThis.crypto)
b64uEncode(u8) / b64uDecode(str) ; hexEncode / hexDecode
hkdf(ikmU8, infoU8, len) -> Promise<Uint8Array>
deriveAuthKey(F) -> Promise<{ seed, pub }>
pubFromSeed(seed32) -> Uint8Array                // Ed25519 public key (trustee card display)
signRequest({ seed, method, path, nonce, body }) -> Promise<string>       // b64url signature (§5.1)
parseToken(b64) -> { version, epoch, center, ver, releaseTs, deadline, nonce, seed2, bundlePrefix, sig, raw }
verifyToken(parsed, signPubU8) -> boolean
decodeVoiceCode(str) -> { center, ver, seed2 }    // throws on a check-character failure
openPaper({ F, seed2, epoch, center, ver, ctBlob, wrappedDek }) -> Promise<object>   // paper JSON
verifyMerkle({ epoch, center, ver, compHashHex, ctBlob, index, proofHex, rootHex }) -> Promise<boolean>
verifyRootSig({ rootHex, epoch, sigB64, signPubB64 }) -> boolean
fingerprint(u8) -> Promise<string>

// signedFetch.js
signedFetch(method, path, bodyObj | null, { id: "trustee:3" | "center:17", seed }) -> Promise<Response>

// offlineStore.js
saveCenterCard(card) / getCenterCard() ; savePackage(pkg) / getPackage() ; savePins / getPins
saveTimer / getTimer ; addReceipt / getReceipts / clearReceipts ; setPinHash / checkPin ; resetSession()
saveTrusteeCard(card) / getTrusteeCard() / clearTrusteeCard()

// qrScan.js
startScan(elementId, onText) -> Promise<stopFn>
```

### Card QR contents (compact JSON)

- **Center card:** `{"t":"center","e":<epoch>,"c":<c>,"f":"<b64url F 32B>"}`. The officer sets the center PIN in the app at onboarding; it is never on the card.
- **Trustee card:** `{"t":"trustee","e":<epoch>,"i":<i>,"k":"<b64url TrusteeKey seed>","rs":"<b64url release share 67B>","as":"<b64url archive share 67B>"}`

---

## 8. Data

### Paper plaintext (what gets encrypted; the answer key is never included)

```json
{"epoch":E,"center":c,"version":v,"questions":[
  {"pos":1,"q_id":123,"topic":"Network Security","text":"…","options":["…","…","…","…"]}, … 90 items ]}
```

Serialize with `json.dumps(obj, ensure_ascii=False, separators=(",",":"))` and encode as UTF-8.

### Option watermark

- `PERMS = sorted(itertools.permutations(range(4)))`, so 24 permutations, and `PERMS[0]` is canonical.
- Canonical options are stored in alphabetical order.
- **Permutable question:** `perm_idx = 1 + int.from_bytes(HMAC_SHA256(WK, epoch4‖c2‖v1‖q_id2), "big") % 23`. The canonical order is never assigned.
- **Non-permutable question** ("all of the above" or numeric options): perm_idx = 0.
- Displayed `options[i] = canonical[PERMS[perm_idx][i]]`. The correct displayed index is `PERMS[perm_idx].index(correct_idx)`.

### Merkle (one tree per epoch)

- `CompHash = SHA256(salt16 ‖ json.dumps([[q_id, perm_idx], …], separators=(",",":")).encode())`, with salt16 random per (c, v).
- `Leaf = SHA256(0x00 ‖ epoch4 ‖ c2 ‖ v1 ‖ CompHash ‖ SHA256(ct_blob))`
- `Node = SHA256(0x01 ‖ left ‖ right)`
- `Pad = SHA256(0x02 ‖ b"EMPTY")` for indices 1000–1023
- 1,024 leaves give a **10-hash proof**.
  - The proof lists siblings bottom-up.
  - At level i, if `(index >> i) & 1 == 0` then cur = Node(cur, sib), else Node(sib, cur).

### Archive (sealed under A; the server holds no plaintext question text after the wipe)

```json
{"questions":[{"id","topic","setter","group","difficulty","text","options","correct_idx","permutable"}],
 "paper_questions":{"<c>-<v>":[[q_id,perm_idx],…]}, "salts":{"<c>-<v>":"<hex>"},
 "answer_keys":{"<c>-<v>":[…]}, "watermark_key":"<hex>"}
```

### SQLite tables (Zaahid creates all of them in `database.py`; WAL, `busy_timeout=5000`, one serialized writer)

| Table | Columns |
|---|---|
| meta | key PK, value. Keys: epoch, state, t0, r0, timelock, active_version, sign_pub, audit_pub, root, root_sig |
| users | username PK, role (admin/analyst), scrypt_hash |
| centers | id PK, mode, auth_pub, active_version |
| trustees | id PK, trustee_pub |
| papers | center, version, epoch, ct_blob, ct_hash, comp_hash, wrapped_dek, leaf_index, proof_json (PK center, version) |
| archive | epoch PK, blob |
| tokens | center, version, token_b64, voice_code, issued_ts (PK center, version), written at release |
| quorum_events | id, epoch, trustee, kind (release/archive/switch), sig, ts. **No shares** |
| compromise_events | id, scope, revoked_v, new_v, signers, ts |
| anchors | epoch PK, root, root_sig, external_ref, r0, ct_t, beacon, anchor_json |
| reports | epoch, kind (fairness/sensitivity), json |
| receipts | id, center, nonce, unlock_ts, code_type, reopens_json, received_ts |
| audit_log | id, epoch, ts, type, data_json, prev_hash, hash, checkpoint_sig |
| audit_keys | epoch PK, priv, pub |
| forensic_results | id, ts, json |

Prince's modules write only through `database.write()`. Need a new column? Send Zaahid a CROSS-TEAM REQUEST.

### Audit chain

- `event_bytes = json.dumps({"ts","type","data"}, sort_keys=True, separators=(",",":")).encode()`
- `hash = SHA256(prev_hash ‖ event_bytes)`; the genesis prev_hash is 32 zero bytes, once per epoch.
- A checkpoint row also stores `AuditKey.sign(b"GHOST-CKPT-V1" ‖ epoch4 ‖ hash)`.
- Write a checkpoint on every state transition and every soft reset.

---

## 9. State machine and setup pipeline

```
INIT → BANK_LOCKED → PAPERS_SEALED → MERKLE_ANCHORED → QUORUM_ARMED → RELEASE_OPEN → EXAM_CLOSED → AUDIT_DONE
```

- **v2 switch:** allowed only in MERKLE_ANCHORED or QUORUM_ARMED; refused from RELEASE_OPEN on. If it happens while armed, tokens are built for v2.
- **Release** (`TIMELOCK=off`):
  - It happens on the first request at or after T0 while QUORUM_ARMED (`maybe_release()` is called at the top of `/status`, `/quorum`, `/release`). If the 3rd share arrives after T0, release happens in that same request.
  - It builds tokens and voice codes for all 500 centers of the active version, wipes S, and enters RELEASE_OPEN.
  - Before T0 the server answers `409 RELEASE_NOT_BEFORE_T0`, even with 5 shares.
- **T0** is set at hard reset: now + `T0_DELAY_S` (default 180). There is **no time-advance endpoint**; it would be a backdoor.
- **Archive quorum** (kind = archive): allowed from MERKLE_ANCHORED on. 3 shares → A in RAM → archive opened in RAM → `archive_open`. `POST /api/archive/close` wipes both.
- **Soft reset:**
  - Clears quorum_events, tokens, compromise_events (active_version → 1), receipts and forensic_results, and wipes S, A, T and the opened archive.
  - Writes a checkpoint and returns to MERKLE_ANCHORED. T0 is unchanged.
- **Hard reset:** a new epoch, the full setup below, and new cards.

### Setup pipeline (`setup_ceremony.run(epoch, timelock)`, Zaahid's, calling Prince's modules)

0. `audit_pub = audit_logger.init_epoch(conn, epoch)` makes the AuditKey **first**, so every transition below can be checkpointed. State INIT.
1. `bank = paper_engine.generate_bank(rng_seed)`; `centers = paper_engine.generate_centers()`.
2. `WK = random 32`; `papers, fairness = paper_engine.generate_papers(bank, epoch, WK)`. A violated constraint raises and stops setup. Store `fairness` in `reports` → state **BANK_LOCKED** (checkpoint).
3. S and A random 32 B. T0 = now + `T0_DELAY_S`. If timelock: R0 = ⌈(T0 − genesis)/3⌉ + 1, T random 32 B, `ct_T = timelock.encrypt(T, R0)`.
4. For each center: F random 32 B, AuthPub from F → `centers` table.
5. For each (c, v):
   - plain = render_paper_json
   - seed2 = Seed'(…)
   - ct_blob, wdek = seal_paper(…)
   - salt16 random
   - comp = comp_hash(…)
   - leaf = leaf(…)
   Then state **PAPERS_SEALED** (checkpoint).
6. root, proofs = build_tree; SignKey from S; root_sig.
   - Store papers (with proofs) and the anchors row.
   - Write `artifacts/anchor_<epoch>.json` with epoch, root, root_sig, sign_pub + fingerprint, audit_pub + fingerprint, r0, t0.
7. archive = {…} (CONTRACT §8); `seal_archive(A, epoch, archive)` → table archive.
8. `forensics.make_presets(...)` → `artifacts/presets/*.json`, **before** the wipe.
9. Split S and A; make TrusteeKeys (store only TrusteePub); write cards:
   - JSON to `artifacts/cards/` for all trustees and all centers.
   - PNG QR for the 5 trustees and centers 1, 7, 123 and 401.
10. **Wipe:** delete S, A, T, every F, every TrusteeKey seed, seeds, DEKs, plaintext and the bank.
    - Use bytearray and zero it where possible.
    - Python cannot guarantee memory erasure; say "best-effort wipe" in the README.
11. State **MERKLE_ANCHORED** (checkpoint). Setup is complete.
12. Publishing to the Gist is manual: copy the anchor JSON into a public Gist, then save its URL with `POST /api/admin/anchor-ref`.

---

## 10. Honest limits (copy into README; say them out loud)

1. With `TIMELOCK=off`, release is a server-clock policy gate; use the fallback wording in §1.
2. HQ issued F, so on-device X25519 keys are a post-hackathon upgrade. The setup host knows S, A, T, every F and every TrusteeKey during setup.
3. AuditKey lives on the server, so a server compromise can forge later checkpoints. History is fixed only up to a published chain head.
4. After release the paper sits in browser memory and can be read through devtools; the PIN and the timer are client-side checks.
5. The IRT ≤ 0.5 result holds under the synthetic difficulty estimates; real use needs pilot calibration.
6. A forensic tier measures the gap to the runner-up, not a probability of guilt. A result names a paper copy, never a person.
7. The wipe is best-effort in Python.

---

## 11. Team rules for every agent

- **Branches:**
  - Work only on your own branch, created from `origin/main` after C0. Pick up contract updates with `git fetch origin && git merge origin/main`.
  - Never push to `main` or to anyone else's branch. Never force-push. Never push without your human's explicit "push".
- **Docs:** record what you add, change or remove in your own `docs/README_<name>.md`. Do not edit the root `README.md`.
- **Running the full app:** use a separate worktree of `origin/backup`, so you don't merge other people's branches into yours:
  `git worktree add ../ghost-int origin/backup`.
- **Mocks:** while a teammate's piece isn't merged, build against this contract with mocks or fixtures. Never invent endpoints or fields.
- **Diagnostics:** never relax a hard constraint silently; stop with a diagnostic. Never report a test as passed unless it ran.
- **CROSS-TEAM REQUEST format** (print it for your human to send; never edit the file yourself):
  ```
  CROSS-TEAM REQUEST → <owner>
  File: <path>     Change: <exact change>     Why: <one line>     Blocking me: yes/no
  ```
- **PRE-PUSH REPORT** (print it, then wait for "push"):
  ```
  Branch / remote:        <git branch --show-current> → origin/<branch>
  Merged origin/main:     yes (<short sha>)
  Files changed:          <list>; every one is in my ownership list: yes/no
  Tests:                  <command> → <passed>/<total>; failures: <none or list>
  docs/README_<name>.md:  updated (added / changed / removed / limits)
  Contract deviations:    none or list
  Next checkpoint:        <C-id> — on track / at risk (why)
  ```
