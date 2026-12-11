# GHOST PAPER — Zaahid Backend Module Documentation

> **Time-lock status (`TIMELOCK=off` by default; P2 `TIMELOCK=on` now implemented & verified behind flag):**
> When `TIMELOCK=off` (default), release is a policy gate on the server clock; any 3 trustees could open early, and production/P2 adds a drand time-lock. When started with `TIMELOCK=on` (and `tools/tlock` dependencies installed via `npm ci`), secret `T` is time-locked to drand quicknet round `R0` via `tlock-js@0.9.0` + `drand-client@1.4.2`, with live relay polling and explicit BLS-checked `POST /api/beacon` fallback.

---

## Chronological Change History

- **Step A (C1 target):** Implemented `backend/crypto_core.py`, `backend/gen_vectors.py`, generated `shared/test_vectors.json`, and added Step A unit tests in `backend/tests/test_crypto_release.py`. Cross-checked HKDF, AES-256-GCM, Ed25519, Merkle proof, and signed-request vectors against Node 24 WebCrypto.
- **Step B & Step C (C2/C3 targets) + C0/C1/C3 fixes + Hardening:** Merged C0 scaffold (`origin/main` at `0794e87`). Implemented `backend/database.py`, `backend/session_state.py`, `backend/auth.py` (`verify_bearer(token)` for P's routers), `backend/timelock.py`, `backend/setup_ceremony.py`, `backend/routers/auth_routes.py`, `backend/routers/release_routes.py`, and `backend/routers/admin_routes.py` using `shared/schemas.py` and `backend/config.py`. Aligned `merkle` vector keys in `backend/gen_vectors.py` / `shared/test_vectors.json` with P's `test_papers_forensics.py`. Resolved B's C1 `CROSS-TEAM REQUEST` (`T0_DELAY_S=2` race): when `TIMELOCK=off`, `setup_ceremony.run` sets `t0 = now + T0_DELAY_S` after heavy setup IO right before entering `MERKLE_ANCHORED`, and `test_crypto_release.py` uses a deterministic test clock. Fixed server-restart recovery while `QUORUM_ARMED` in `release_routes.py`, added boundary + multi-threaded SQLite WAL concurrency tests, and added `MAX_BANK_ATTEMPTS=8` retry on `generate_bank` distinctness `ValueError` (converting exhausted retries to `ConstraintFailedError` / `500 CONSTRAINT_FAILED`) per B's C3 request.
- **Step D / P2 (`TIMELOCK=on` drand quicknet time-lock):** After C3 Check #14 passed 6/6 on physical phones and Zaahid authorized `start time lock`, implemented `tools/tlock/` (`package.json`, `package-lock.json`, live-pinned `chain_info.json`, `tlock.mjs`) pinned to `tlock-js@0.9.0` + `drand-client@1.4.2` for drand quicknet (`52db9ba7...`, period `3s`, genesis `1692803367`, scheme `bls-unchained-g1-rfc9380`). Wired `backend/timelock.py` (`encrypt`, `decrypt`, `verify_beacon`, `fetch_beacon`, `chain_info`) and `backend/routers/release_routes.py` (`maybe_release()` `R0` beacon auto-fetch + `anchors.beacon` persistence across soft reset, `POST /api/timelock/demo`, `GET /api/timelock/demo/{id}`, and BLS-verified `POST /api/beacon` rejecting forged/wrong-round beacons with `422 BAD_BEACON`). Added unit + integration tests in `backend/tests/test_crypto_release.py` and verified live against quicknet on both `zaahid` and integrated `origin/backup` (`d8a74c0`).
- **C4 Hardening & Bug Fixes:** Fixed `setup_ceremony.run` (`POST /api/admin/reset?mode=hard`) so `forensics.reset_results(conn)` clears `_TAMPER_STATE` across epochs even if tamper mode was left active before hard reset. Enforced `http`/`https` scheme + host validation in `POST /api/admin/anchor-ref` (`backend/routers/admin_routes.py`, blocking `javascript:`/`data:` URLs). Added constant-time dummy scrypt work on unknown usernames and bounded per-IP+username brute-force rate limiting (`LOGIN_MAX_FAILS=5`, `429 RATE_LIMITED` + `Retry-After`) in `backend/auth.py` + `backend/routers/auth_routes.py` (`CF-Connecting-IP` aware), plus bounded `_DEMO_ITEMS` (max `200`) in `backend/routers/release_routes.py`.
- **SealVault Vercel Hosting, 3D Analytics Restoration & Complete Validation (`2cea432`, `8820b45`):**
  - Integrated the full post-C4 repository state on top of `origin/main` (`c4bcda2`), preserving `7ad6a5d`'s space starfield/3-column login UI while rebranding cleanly to **SealVault** and adding the Vercel serverless SSRF-guarded proxy (`api/[...path].js`, `vercel.json`, `.vercelignore`), runtime tunnel URL config (`X-Ghost-Backend-Url`), manual Admin override (`Live Laptop` ↔ `Demo Mode`), and automatic offline detection (`503 BACKEND_OFFLINE` → Interactive Demo fallback using deterministic pre-computed epoch metrics in `frontend/src/data/deterministicAnalytics.json` and `frontend/public/snapshot/hq.json`).
  - **Restored & Extended 4 Interactive Three.js 3D Visualizations** (`Bars3D.jsx`, `Chart3D.jsx`, `Difficulty3DCanvas.jsx`, `Difficulty3D.jsx`, `Similarity3DCanvas.jsx`, `Similarity3D.jsx`, `FairnessCharts.jsx`): added wheel + HUD zoom/reset controls; restored Difficulty Balance (`Bars3D`, separated 1,000/1,000 paper validation vs 20-run Monte Carlo noise simulation) and Setter Exposure (`Bars3D`, unified all `40` setters `S1–S40`, exact `90,000` assignments, `<=6`/paper limit, viewport windows & 40-row table); added 3D Teacher vs Computational Difficulty scatter/column calibration (`3,000` items, affine normalization `C_cal = 1 + 0.5*(d_system - 1)`, MAE/RMSE/Pearson/Spearman, discrepancy table, honest disclosure that TF-IDF measures lexical similarity and zero empirical student logs exist); added 3D Pairwise Paper Similarity (`499,500` unique pairs computed in 4 batches, `J(A,B)` vs `O(A,B)` with `25%` overlap plane, 50×50 block overview & single-paper peer inspector).
  - **Backend Analytics & Persistent `.env` Auth:** Added `backend/analytics.py`, non-secret SQLite tables (`question_stats`, `paper_qids`) in `backend/database.py`, `validate_all` 40-setter + 90,000-assignment invariants in `backend/paper_engine.py`, analytics routes (`/api/analytics/dashboard`, `/api/analytics/difficulty`, `/api/analytics/similarity`, `/api/analytics/similarity/paper/{c}/{v}`, `/api/analytics/progress`, `/api/analytics/recompute`) in `backend/routers/paper_routes.py`, `.env` support in `backend/config.py` + DB password sync & persistent `AUTH_TOKEN_SECRET` in `backend/auth.py`, `.env.example`, and comprehensive verification in `backend/tests/test_analytics.py`.

---

## Owned Files & Architecture

| File | Responsibility |
|---|---|
| `backend/crypto_core.py` | HKDF-SHA256 (empty salt), AES-256-GCM paper/archive sealing, 3-of-5 Shamir over $p = 2^{521}-1$ (67 B shares), Ed25519 keys & domain-separated signatures (`GHOST-ROOT-V1`, `GHOST-REQ-V1`), 116 B / 155-char Base64URL tokens, 36-char Crockford Base32 + Luhn mod 32 voice codes, SHA-256 fingerprints |
| `backend/gen_vectors.py` | Deterministic generator producing `shared/test_vectors.json` |
| `shared/test_vectors.json` | 14 cross-language test vectors (`unlock`, `voice`, `merkle`, `shamir`, `signed_request`; pass + negative cases) |
| `backend/database.py` | SQLite WAL (`busy_timeout=5000`), single `threading.RLock` serialized writer `write()`, read connection `get_conn()`, `get_meta`/`set_meta`, and all 15 tables from `shared/CONTRACT.md` §8 |
| `backend/session_state.py` | RAM-only storage for `S`, `A`, `T` (`bytearray` with best-effort zeroing), pending quorum shares, v2 switch votes, opened archive dict, and 120 s one-time challenge nonces |
| `backend/auth.py` | `scrypt` ($n=2^{14}, r=8, p=1$) password hashing (plus dummy scrypt work on unknown users), 8 h HMAC-SHA256 bearer tokens, bounded brute-force login throttling (`LOGIN_MAX_FAILS=5`), and `X-Ghost-Id` / `X-Ghost-Nonce` / `X-Ghost-Sig` Ed25519 request verification |
| `backend/timelock.py` | `TIMELOCK` feature flag and P2 drand quicknet subprocess bridge (`tools/tlock/tlock.mjs`, `verify_beacon`, `fetch_beacon`, `encrypt`, `decrypt`) |
| `tools/tlock/` | P2 Node 20+ CLI bridge (`package.json`, `package-lock.json`, live-pinned `chain_info.json`, `tlock.mjs`) using `tlock-js@0.9.0` + `drand-client@1.4.2` |
| `backend/setup_ceremony.py` | Full epoch setup pipeline (`run(epoch, timelock)`): AuditKey init, paper generation/fairness report, center auth keys, 1,000 paper encryptions, Merkle anchor, sealed archive, forensic presets (pre-wipe), Shamir 3-of-5 cards + QR PNGs, and best-effort secret wipe |
| `backend/routers/auth_routes.py` | `POST /auth/login` |
| `backend/routers/release_routes.py` | `GET /challenge`, `GET /status`, `GET /centers/{c}/sync`, `POST /quorum/{epoch}/shares`, `POST /compromise`, `GET /release/{epoch}/{c}`, `GET /release/{epoch}/{c}/codes`, `POST /receipts`, `POST /archive/close`, plus P2 `POST /timelock/demo`, `GET /timelock/demo/{id}`, `POST /beacon` (404 when `TIMELOCK=off`) |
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
| `GET /api/analytics/dashboard`, `GET /api/analytics/difficulty`, `GET /api/analytics/similarity`, `GET /api/analytics/similarity/paper/{c}/{v}`, `GET /api/analytics/progress`, `POST /api/analytics/recompute` | public / `admin` | Non-secret indexed Model 1–4 fairness, difficulty calibration, setter distribution, 499,500-pair similarity, and live batch recompute progress |

---

## Database Tables (`backend/database.py`)

`meta`, `users`, `centers`, `trustees`, `papers`, `archive`, `tokens`, `quorum_events` (stores verified signature, **never** shares), `compromise_events`, `anchors`, `reports`, `receipts`, `audit_log`, `audit_keys`, `forensic_results`, `question_stats` (sanitized ratings/scores without stems/keys), `paper_qids` (canonical paper–question ID map without permutations).

---

## Environment Variables & Dependencies

- **Python dependencies added locally:** `cryptography==51.0.1`, `qrcode[pil]==8.2` (on top of pre-installed `fastapi`, `pydantic`, `uvicorn`, `httpx`, `pytest`, `pillow`).
- **Node dependencies (P2 `tools/tlock/`):** `tlock-js@0.9.0`, `drand-client@1.4.2` — run `cd tools/tlock && npm ci` once before enabling `TIMELOCK=on`.
- **Environment variables:**
  - `GHOST_DB` (default `artifacts/ghost.db`)
  - `ARTIFACTS_DIR` (default `artifacts`)
  - `TIMELOCK` (default `off`; set `on` for live drand quicknet encryption + `R0` beacon gating)
  - `T0_DELAY_S` (default `180`)
  - `TIMELOCK_DEMO_DELAY_S` (default `60`, lock horizon for `POST /api/timelock/demo`)
  - `ADMIN_PASSWORD` / `ANALYST_PASSWORD` (read from `.env` or environment and synced cleanly into SQLite `users`; if unset on first run, random passwords are generated and printed once to stdout)
  - `AUTH_TOKEN_SECRET` (optional `.env` / environment HMAC token signing secret; if unset, persisted once per DB inside `meta.auth_token_secret`)
  - `BACKEND_TUNNEL_URL` (optional HTTPS tunnel target for Vercel serverless proxy `api/[...path].js`)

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
- **Result (Zaahid branch):** `24 passed in 11.23s` (`22/22` in `backend/tests/test_crypto_release.py` covering restart-recovery, boundary values, concurrent WAL writes, Check 13 wrong AuthKey / old-epoch card rejection after hard reset, auto-generated default password seeding, `tools/tlock` offline BLS verification/forged-beacon rejection, `TIMELOCK=on` setup/ceremony/beacon-gated release/demo, hard-reset `_TAMPER_STATE` clearing, `anchor-ref` scheme validation, and login rate-limiting + `2/2` in `backend/tests/test_scaffold.py` via `backend.main:app`; Step B/C tests in `test_crypto_release.py` use monkeypatched fakes for Prince's modules so `zaahid` passes standalone).
- **Live drand quicknet verification (on `zaahid`):**
  - `node tools/tlock/tlock.mjs info --live` matched `chain_info.json` (`52db9ba7...`, period `3s`, genesis `1692803367`, `bls-unchained-g1-rfc9380`); round-trip `encrypt` -> early `fetch-beacon` (`relay_has_beacon: false`) -> live `fetch-beacon` -> forged sig exit `2` (`BAD_BEACON`) -> wrong-round sig exit `2` (`BAD_BEACON`) -> real `decrypt` match passed.
  - FastAPI `TestClient` with `TIMELOCK=on` & `TIMELOCK_DEMO_DELAY_S=6`: `POST /api/timelock/demo` -> immediate `GET` (`locked`, `relay_has_beacon: false`) -> wait `7s` -> `GET` (`open`, `relay_has_beacon: true`, `text: "LIVE-DRAND-OK"`).
- **SealVault 3D + Complete Validation Run (latest on `zaahid`):**
  - `python -m pytest -v`: **`45 passed`** (`4` `test_analytics.py` including `.env`/secret persistence & 499,500 conservation check, `23` `test_crypto_release.py`, `13` `test_papers_forensics.py`, `5` `test_scaffold.py`).
  - `python -m backend.verify_all`: **`PASS 12 / FAIL 0 / NOT VERIFIED 2`** (`Check #7 TIMELOCK=off` & `Check #14 manual phone hardware`).
  - `cd frontend && npm test && npm run check:vectors && npm run build`: Vitest **`5 files / 29 passed`**, cross-language vectors **`PASS 14 / FAIL 0`**, Vite PWA production build succeeded (`33` entries).
  - Live deployment verified at `https://sealvault-hq.vercel.app` (`/login` HTTP `200`, Three.js 3D chunks HTTP `200`, `/api/health` offline `503 BACKEND_OFFLINE` & SSRF `400 INVALID_BACKEND_URL`).
  - *Known visual verification gap:* Live WebGL screenshots were not captured via CLI because Playwright is not installed and Chrome remote debugging (`DevToolsActivePort`) was inactive.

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

- Merged `origin/main` (`0794e87`, C0 scaffold) into `zaahid`. Every changed/added file (`17` total vs `origin/main`) is strictly within Zaahid's ownership list in `shared/CONTRACT.md` §3 (`backend/auth.py`, `backend/crypto_core.py`, `backend/database.py`, `backend/gen_vectors.py`, `backend/routers/admin_routes.py`, `backend/routers/auth_routes.py`, `backend/routers/release_routes.py`, `backend/session_state.py`, `backend/setup_ceremony.py`, `backend/timelock.py`, `backend/tests/test_crypto_release.py`, `shared/test_vectors.json`, `tools/tlock/*`, `docs/README_zaahid.md`).
- Routers directly import and validate against `shared/schemas.py` (`LoginRequest/Response`, `ShareRequest/Response`, `CompromiseRequest/Response`, `ReceiptsRequest/Response`, `AnchorRefRequest/Response`, `StatusResponse`, `SyncResponse`, `ReleaseResponse`, `CodesResponse`, `ResetResponse`, `CloseExamResponse`, `AuditDoneResponse`, `ChallengeResponse`, `ArchiveCloseResponse`, `TimelockDemo*`, `Beacon*`) and `database.get_setting` reads `backend/config.settings()`.
- Next integration steps: push `origin/zaahid` so Bhavaneeth can fast-forward/merge these bug & security fixes into `bhavaneeth`/`backup`/`main`, alongside optional teammate hardening in Bhavaneeth's `backend/main.py` and Prince's `backend/routers/forensics_routes.py`.
