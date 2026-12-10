# Bhavaneeth: work log

Owner: Bhavaneeth. Record features added / changed / removed, endpoints, tables, test results and known limits here before every push.

## C0 — Scaffold
- Added C0 repo scaffold, root configs (`requirements.txt`, `pytest.ini`, `.gitignore`), `shared/schemas.py`, `backend/main.py`, `backend/config.py`, `backend/verify_all.py`, `frontend/` Vite + React 19 + Tailwind + PWA setup, and all owner stubs.
- Verified backend (`pytest -q`: 2 passed, `uvicorn` `/api/health` and SPA routes 200) and frontend (`npm ci`, `npm run build`, `vitest`, `check:vectors` stub).
- Pushed `0794e87` to `main`, `bhavaneeth`, and `backup`.

## C1 — Browser crypto, offline store, signed fetch, QR scanner, center API, vector checker
- Added `frontend/src/lib/webcrypto.js`: Base64URL (unpadded) & hex codecs, HKDF-SHA256 (empty salt), Ed25519 key derivation (`deriveAuthKey`, `pubFromSeed`) and canonical `GHOST-REQ-V1` request signing (`signRequest`), 116 B / 155-char token parsing & Ed25519 verification (`parseToken`, `verifyToken`), 36-char Crockford + Luhn mod 32 voice-code decoding (`decodeVoiceCode`, `encodeVoiceCode`), AES-256-GCM DEK unwrap & paper decryption with 7-byte AAD (`openPaper`), 1,024-leaf / 10-hash Merkle verification (`verifyMerkle`), root signature verification (`verifyRootSig`), key/root `fingerprint`, and HMAC seat code (`seatCode`).
- Added `frontend/src/lib/signedFetch.js`: `GET /api/challenge` + `signRequest` + `X-Ghost-*` headers with `cache: 'no-store'`.
- Added `frontend/src/lib/offlineStore.js`: isolated `idb-keyval` IndexedDB stores per vault item (`center-card`, `package`, `pins`, `timer`, `receipts`, `pin-hash`, `trustee-card`), PBKDF2-SHA256 center PIN hashing, `resetSession()`, `saveReceipts()`, and a guard rejecting plaintext `questions` persistence.
- Added `frontend/src/lib/qrScan.js`: `html5-qrcode` rear-camera (`facingMode: 'environment'`) wrapper returning an idempotent `stop` function (requires HTTPS on phones).
- Added `frontend/src/lib/centerApi.js`: `sync(c)`, `fetchToken(epoch, c)`, and `postReceipts(c, list)` using `signedFetch` with `center:c` and `CenterApiError` preserving backend `detail` codes/extras.
- Implemented `frontend/scripts/check_vectors.mjs` (Node 20+ CLI runner validating pass/fail vector cases, including real CenterPWA rejection paths for negative unlock vectors and BigInt Shamir combine over 2^521 - 1) and unit tests in `frontend/src/lib/webcrypto.test.js`.
- Pushed `b393e2d` to `origin/bhavaneeth`.

## C2 + P1 — CenterPWA, integration merges, and `verify_all.py`
- Merged `origin/zaahid` (`cdec54e`), `origin/prince` (`f2b0fc2`), and `origin/sanmay` (`182d4b3`) into `bhavaneeth` with zero conflicts.
- Implemented `frontend/src/pages/CenterPWA.jsx` (`/center/:id`) using Sanmay's ASTRA components/theme (`NavShell`, `GlassCard`, `ByteMeter`, `Countdown`, `ErrorBanner`, `HashText`, `Modal`, `StatusBadge`):
  - P0 onboarding (QR scan or JSON paste, `c === :id` check, PBKDF2 PIN set twice).
  - P0 online sync & offline Merkle verification (`verifyRootSig` + `verifyMerkle` on both v1 & v2, root & `sign_pub` fingerprints with `"Compare with the public Gist before the exam"`).
  - P0 offline unlock (QR scan, pasted 155-char token / `GP1` SMS, 36-char voice code, live byte/char meter, CONTRACT §6 check order, distinct `"Invalid code"` vs `"Code doesn't open this center's paper"` errors, plus online `"Get release from server"` with T0 countdown).
  - P0 RAM-only 90-question rendering with invigilator seat count & 7-char `seatCode`.
  - P1 180-minute exam timer (`max(wall-clock, monotonic performance.now() deltas)` checkpointed every 10s, backward clock-jump warning, reload reopen logging + PIN lock screen, timer preservation across reload/re-decrypt), queued/auto-synced receipts, PIN-protected `"Reset session"`, `"Restore from backup"` (clearing stale prior-epoch packages/pins), and offline v2 fallback.
- Added `frontend/src/lib/centerPwa.test.jsx` for SSR render verification of `/center/:id` and invalid center guard.
- Implemented `backend/verify_all.py` (14-point automated verification runner on fresh temp DB with `T0_DELAY_S=3`, including v2 armed switch + IRT sensitivity reporting).
- Merged latest teammate updates (`origin/zaahid` `5dd3848` fixing `setup_ceremony.py` `T0` timing & restart recovery, `origin/prince` `b9cacc7` adding IRT sensitivity & parser hardening, `origin/sanmay` `b554dcd` UI polish & expanded tests) with zero conflicts.
- Test results:
  - `pytest -q`: `29 passed`
  - `python -m backend.verify_all`: `PASS 12 / FAIL 0 / NOT VERIFIED 2` (Check #7 `TIMELOCK=off: policy gate`, Check #14 manual phone checklist)
  - `cd frontend && npm test`: `17 passed` (`4` test files)
  - `cd frontend && npm run build`: passed (`vite v8.4.2`, `PWA v2.0.0`, 23 precache entries)
  - `node frontend/scripts/check_vectors.mjs`: `PASS 14 / FAIL 0`
- Known limits:
  - Same honest limits as CONTRACT §10 (`TIMELOCK=off` policy gate; client-side PIN/timer; manual phone checks in Check #14 pending real-device HTTPS tunnel drill before C4 `main` push).

## C3 — Hardening integration (`4fd138c` + `9afc627` + `10e1da0`) & QA coverage
- Merged `origin/zaahid` (`4fd138c`: `setup_ceremony` bank distinctness retry), `origin/prince` (`9afc627`: `excerpt_3` multi-paper overlap guard + distinctness retry), and `origin/sanmay` (`10e1da0`: `EXAM_CLOSED` `chain_head` banner + browser anchor verification) with zero conflicts.
- Polished `CenterPWA.jsx` (two-step card QR scan notice before PIN entry, quick center-switch links `#1/#7/#123/#401`), expanded `frontend/src/lib/centerPwa.test.jsx` (`validateCenterCardPayload`, `measureReleaseInput`, v1/v2 `verifyPackageSet`, and `offlineStore` PBKDF2 PIN + plaintext guard + `resetSession()`), and expanded `backend/tests/test_scaffold.py` (`TIMELOCK=off` 404 gate, SPA traversal protection, and full `api_contract.md` route coverage).

## P2 — drand quicknet time-lock integration (`origin/zaahid` `9d3c03c`)
- Merged Zaahid's P2 drand quicknet bridge (`tools/tlock/`, `backend/timelock.py`, `backend/routers/release_routes.py`, `backend/tests/test_crypto_release.py`) into `bhavaneeth` and installed `tools/tlock` dependencies (`npm ci`, `tlock-js@0.9.0`, `drand-client@1.4.2`).
- Updated `frontend/src/pages/CenterPWA.jsx` to display pinned drand `R0` round status alongside package verification badges and server countdown notices when `pins.timelock` is enabled.
- Updated `backend/verify_all.py` to support `--timelock` (or `TIMELOCK=on`), executing live drand quicknet Check #7 (`R0` ceiling check, pre-`R0` beacon lock, forged `422 BAD_BEACON` rejection, `/api/timelock/demo` lock->open transition, live beacon release, and `POST /api/beacon` BLS check) while preserving the default `TIMELOCK=off` policy-gate mode.
- Merged `origin/prince` (`6197e5d`: `parse_leaked_text` support for CenterPWA DOM copy-paste leaks and forensics unit tests).

## C4 — Final verification & `main` integration
- Updated root `README.md` with full system overview, P2 `tools/tlock` setup, verification commands (`TIMELOCK=off` and `--timelock`), C4 integration status, and CONTRACT §10 honest limits.
- Merged `origin/sanmay-ui` (`effe801`: `/login` route guard, Three.js 3D charts, self-hosted fonts, CSP/security headers, login rate limiting), restored `ID #{q.q_id}` in `CenterPWA.jsx` for single-line DOM leak parsing in `backend/forensics.py`, and added security-header / `/api/docs` / login-throttle assertions in `backend/tests/test_scaffold.py`.
- Merged `origin/zaahid` (`5d62f70`: hard-reset tamper clearing, `http(s)` validation on `/api/admin/anchor-ref`, canonical `clear_login_throttle()` reset, and `_DEMO_ITEMS` cap).
- Ran complete final test suite (`pytest -q`, `verify_all` default and `--timelock`, `vitest`, `vite build`, `check:vectors`, and live HTTP + PWA static + `TIMELOCK=off` and `TIMELOCK=on` E2E against `uvicorn`) before pushing `bhavaneeth`, `backup`, and `main`.
