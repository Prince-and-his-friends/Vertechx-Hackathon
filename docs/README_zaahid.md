# GHOST PAPER — Zaahid Backend Module Documentation

> **Time-lock status (`TIMELOCK=off`):**
> Release is a policy gate on the server clock, not time-lock encryption; any 3 trustees could open early. Production adds a drand time-lock.

---

## Chronological Change History

- **Step A (C1 target):** Implemented `backend/crypto_core.py`, `backend/gen_vectors.py`, generated `shared/test_vectors.json`, and added Step A unit tests in `backend/tests/test_crypto_release.py`. Cross-checked HKDF, AES-256-GCM, Ed25519, Merkle proof, and signed-request vectors against Node 24 WebCrypto.
- **Step B & Step C (C2/C3 targets) + C0/C1/C3 fixes + Hardening:** Merged C0 scaffold (`origin/main` at `0794e87`). Implemented `backend/database.py`, `backend/session_state.py`, `backend/auth.py` (`verify_bearer(token)` for P's routers), `backend/timelock.py`, `backend/setup_ceremony.py`, `backend/routers/auth_routes.py`, `backend/routers/release_routes.py`, and `backend/routers/admin_routes.py` using `shared/schemas.py` and `backend/config.py`. Aligned `merkle` vector keys in `backend/gen_vectors.py` / `shared/test_vectors.json` with P's `test_papers_forensics.py`. Resolved B's C1 `CROSS-TEAM REQUEST` (`T0_DELAY_S=2` race): when `TIMELOCK=off`, `setup_ceremony.run` sets `t0 = now + T0_DELAY_S` after heavy setup IO right before entering `MERKLE_ANCHORED`, and `test_crypto_release.py` uses a deterministic test clock. Fixed server-restart recovery while `QUORUM_ARMED` in `release_routes.py`, added boundary + multi-threaded SQLite WAL concurrency tests, and added `MAX_BANK_ATTEMPTS=8` retry on `generate_bank` distinctness `ValueError` (converting exhausted retries to `ConstraintFailedError` / `500 CONSTRAINT_FAILED`) per B's C3 request.

---

## Owned Files & Architecture

| File | Responsibility |
|---|---|
| `backend/crypto_core.py` | HKDF-SHA256 (empty salt), AES-256-GCM paper/archive sealing, 3-of-5 Shamir over $p = 2^{521}-1$ (67 B shares), Ed25519 keys & domain-separated signatures (`GHOST-ROOT-V1`, `GHOST-REQ-V1`), 116 B / 155-char Base64URL tokens, 36-char Crockford Base32 + Luhn mod 32 voice codes, SHA-256 fingerprints |
| `backend/gen_vectors.py` | Deterministic generator producing `shared/test_vectors.json` |
| `shared/test_vectors.json` | 14 cross-language test vectors (`unlock`, `voice`, `merkle`, `shamir`, `signed_request`; pass + negative cases) |
| `backend/database.py` | SQLite WAL (`busy_timeout=5000`), single `threading.RLock` serialized writer `write()`, read connection `get_conn()`, `get_meta`/`set_meta`, and all 15 tables from `shared/CONTRACT.md` §8 |
| `backend/session_state.py` | RAM-only storage for `S`, `A`, `T` (`bytearray` with best-effort zeroing), pending quorum shares, v2 switch votes, opened archive dict, and 120 s one-time challenge nonces |
| `backend/auth.py` | `scrypt` ($n=2^{14}, r=8, p=1$) password hashing for `admin`/`analyst`, 8 h HMAC-SHA256 bearer tokens, and `X-Ghost-Id` / `X-Ghost-Nonce` / `X-Ghost-Sig` Ed25519 request verification |
| `backend/timelock.py` | `TIMELOCK` feature flag and P2 drand quicknet subprocess bridge (`tools/tlock/tlock.mjs`) |
| `backend/setup_ceremony.py` | Full epoch setup pipeline (`run(epoch, timelock)`): AuditKey init, paper generation/fairness report, center auth keys, 1,000 paper encryptions, Merkle anchor, sealed archive, forensic presets (pre-wipe), Shamir 3-of-5 cards + QR PNGs, and best-effort secret wipe |
| `backend/routers/auth_routes.py` | `POST /auth/login` |
| `backend/routers/release_routes.py` | `GET /challenge`, `GET /status`, `GET /centers/{c}/sync`, `POST /quorum/{epoch}/shares`, `POST /compromise`, `GET /release/{epoch}/{c}`, `GET /release/{epoch}/{c}/codes`, `POST /receipts`, `POST /archive/close`, plus P2 endpoints (404 when `TIMELOCK=off`) |
| `backend/routers/admin_routes.py` | `POST /admin/reset?mode=soft\|hard`, `POST /admin/close-exam`, `POST /admin/audit-done`, `POST /admin/anchor-ref` |
| `backend/tests/test_crypto_release.py` | Unit + FastAPI integration tests (with mocked Prince modules until C0/Prince branch merges) |

---

## API Endpoints (mounted at `/api` by `backend/main.py`)

| Method & Path | Auth | Notes |
|---|---|---|
| `POST /api/auth/login` | public | Returns `{token, role, expires}` |
| `GET /api/challenge` | public | Returns `{nonce, expires_in: 120}` |
| `GET /api/status` | public | Calls `maybe_release()` first; returns lifecycle state, `quorum` counts, `tokens_ready`, `archive_open`, `tamper` |
| `GET /api/centers/{c}/sync` | `center:c` | Returns pinned keys/root and both v1/v2 encrypted packages + 10-hash proofs |
| `POST /api/quorum/{epoch}/shares` | `trustee:i` | Accepts `kind: "release" \| "archive"`; verifies `SignKey` on release (422 `BAD_SHARE` clears batch) or AES-GCM archive open; never stores shares in DB |
| `POST /api/compromise` | `trustee:i` | 3 approvals switch `active_version` 1 → 2; allowed only in `MERKLE_ANCHORED` or `QUORUM_ARMED` |
| `GET /api/release/{epoch}/{c}` | `center:c` | Returns `{token, bytes: 116, chars: 155, version}`; returns `409 RELEASE_NOT_BEFORE_T0` if armed before `T0` |
| `GET /api/release/{epoch}/{c}/codes` | `admin` | Returns QR `token`, `sms` (`GP1 ...`), and 36-char Crockford `voice` code |
| `POST /api/receipts` | `center:c` | Stores unlock & reopen receipts (`ON CONFLICT(center, nonce)` updates `reopens_json`) |
| `POST /api/archive/close` | `admin` | Wipes `A` and opened archive from RAM |
| `POST /api/admin/reset?mode=soft\|hard` | `admin` | Soft reset clears quorum/tokens/receipts/results back to `MERKLE_ANCHORED` preserving `T0`; hard reset increments epoch and runs `setup_ceremony.run` |
| `POST /api/admin/close-exam` | `admin` | Transitions `RELEASE_OPEN` → `EXAM_CLOSED` with audit checkpoint |
| `POST /api/admin/audit-done` | `admin` | Transitions `EXAM_CLOSED` → `AUDIT_DONE` with audit checkpoint |
| `POST /api/admin/anchor-ref` | `admin` | Saves external public Gist URL to `anchors.external_ref` |
| `POST /api/timelock/demo`, `GET /api/timelock/demo/{id}`, `POST /api/beacon` | `admin` | P2 only; returns `404` when `TIMELOCK=off` |

---

## Database Tables (`backend/database.py`)

`meta`, `users`, `centers`, `trustees`, `papers`, `archive`, `tokens`, `quorum_events` (stores verified signature, **never** shares), `compromise_events`, `anchors`, `reports`, `receipts`, `audit_log`, `audit_keys`, `forensic_results`.

---

## Environment Variables & Dependencies

- **Python dependencies added locally:** `cryptography==51.0.1`, `qrcode[pil]==8.2` (on top of pre-installed `fastapi`, `pydantic`, `uvicorn`, `httpx`, `pytest`, `pillow`).
- **Environment variables:**
  - `GHOST_DB` (default `artifacts/ghost.db`)
  - `ARTIFACTS_DIR` (default `artifacts`)
  - `TIMELOCK` (default `off`)
  - `T0_DELAY_S` (default `180`)
  - `ADMIN_PASSWORD` / `ANALYST_PASSWORD` (if unset on first run, random passwords are generated and printed once to stdout)

---

## Vector Schema (`shared/test_vectors.json`) for `check_vectors.mjs`

Top-level: `{"version": 1, "cases": [...]}` with `name`, `kind`, `expect` (`"pass"` or `"fail"`), plus optional `failure_reason`:
- `kind: "unlock"` (7 cases: v1 off, v2 off, v1 timelock on, flipped token sig, wrong `F`, flipped ct byte, flipped GCM tag byte)
- `kind: "voice"` (2 cases: valid Crockford + Luhn mod 32, single-char typo)
- `kind: "merkle"` (2 cases: valid 1,024-leaf tree / 10-hash proof + `GHOST-ROOT-V1` root sig, tampered `ct_blob`)
- `kind: "shamir"` (1 case: 3-of-5 split & combine for subset `[1, 3, 5]`)
- `kind: "signed_request"` (2 cases: valid `trustee:3` POST, tampered JSON body)

---

## Testing & Measured Timings

Run the backend test suite from repo root (`pytest.ini` sets `pythonpath = .` and `testpaths = backend/tests`):
```powershell
python -m pytest -v -s
```
- **Result (Zaahid branch):** `20 passed` (`18/18` in `backend/tests/test_crypto_release.py` including restart-recovery, boundary values, concurrent WAL writes, Check 13 wrong AuthKey / old-epoch card rejection after hard reset, and auto-generated default password seeding + `2/2` in `backend/tests/test_scaffold.py` via `backend.main:app`; Step B/C tests in `test_crypto_release.py` use monkeypatched fakes for Prince's modules so `zaahid` passes standalone).
- **C2 `policy-gate` integration verification (`origin/backup` `3a669dc`, detached worktree):**
  - `pytest`: **`29 passed in 14.86s`** (`16` Zaahid + `11` Prince + `2` Scaffold).
  - `python -m backend.verify_all`: **`PASS 12 / FAIL 0 / NOT VERIFIED 2`** (`Check #7 TIMELOCK=off: policy gate`, `Check #14 manual real-phone checklist`).
  - `node frontend/scripts/check_vectors.mjs`: **`PASS 14 / FAIL 0`** against `shared/test_vectors.json`.
  - `cd frontend && npm test`: **`17 passed`** (`4` test files: `api.test.js`, `webcrypto.test.js`, `centerPwa.test.jsx`, `ui.test.jsx`).
  - `cd frontend && npm run build`: **built in 321ms** (`vite v8.4.2`, PWA v2.0.0, 23 precache entries).
  - Zero-mock backend E2E lifecycle via `backend.main:app`: **`ZERO_MOCK_E2E_INTEGRATION_OK`** (`hard reset` in **`4.084s`** with Prince's real 3,000-question bank & 1,000 IRT-balanced papers).

---

## Honest Limits (from `shared/CONTRACT.md` §10)

1. With `TIMELOCK=off`, release is a server-clock policy gate; use the fallback wording above.
2. HQ issued `F`, so on-device X25519 keys are a post-hackathon upgrade. The setup host knows `S`, `A`, `T`, every `F` and every `TrusteeKey` during setup.
3. `AuditKey` lives on the server, so a server compromise can forge later checkpoints. History is fixed only up to a published chain head.
4. After release the paper sits in browser memory and can be read through devtools; the PIN and the timer are client-side checks.
5. The IRT $\le 0.5$ result holds under the synthetic difficulty estimates; real use needs pilot calibration.
6. A forensic tier measures the gap to the runner-up, not a probability of guilt. A result names a paper copy, never a person.
7. The memory wipe is best-effort in Python (`bytearray` zeroing + `gc.collect()`).

## Current Integration Notes

- Merged `origin/main` (`0794e87`, C0 scaffold) into `zaahid`. All 13 changed files are strictly within Zaahid's ownership list in `shared/CONTRACT.md` §3.
- Routers directly import and validate against `shared/schemas.py` (`LoginRequest/Response`, `ShareRequest/Response`, `CompromiseRequest/Response`, `ReceiptsRequest/Response`, `AnchorRefRequest/Response`, `StatusResponse`, `SyncResponse`, `ReleaseResponse`, `CodesResponse`, `ResetResponse`, `CloseExamResponse`, `AuditDoneResponse`, `ChallengeResponse`, `ArchiveCloseResponse`, `TimelockDemo*`, `Beacon*`) and `database.get_setting` reads `backend/config.settings()`.
- Next integration steps: push `origin/zaahid` so Bhavaneeth can run C1 (`check_vectors.mjs`) and C2 integration with Prince's real `paper_engine` / `merkle_ledger` / `audit_logger` / `forensics` modules.
