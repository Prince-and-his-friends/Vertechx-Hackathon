# Bhavaneeth: work log

Owner: Bhavaneeth. Record features added / changed / removed, endpoints, tables, test results and known limits here before every push.

## C0 — Scaffold
- Added C0 repo scaffold, root configs (`requirements.txt`, `pytest.ini`, `.gitignore`), `shared/schemas.py`, `backend/main.py`, `backend/config.py`, `backend/verify_all.py`, `frontend/` Vite + React 19 + Tailwind + PWA setup, and all owner stubs.
- Verified backend (`pytest -q`: 2 passed, `uvicorn` `/api/health` and SPA routes 200) and frontend (`npm ci`, `npm run build`, `vitest`, `check:vectors` stub).
- Pushed `0794e87` to `main`, `bhavaneeth`, and `backup`.

## C1 — Browser crypto, offline store, signed fetch, QR scanner, center API, vector checker
- Added `frontend/src/lib/webcrypto.js`: Base64URL (unpadded) & hex codecs, HKDF-SHA256 (empty salt), Ed25519 key derivation (`deriveAuthKey`, `pubFromSeed`) and canonical `GHOST-REQ-V1` request signing (`signRequest`), 116 B / 155-char token parsing & Ed25519 verification (`parseToken`, `verifyToken`), 36-char Crockford + Luhn mod 32 voice-code decoding (`decodeVoiceCode`, `encodeVoiceCode`), AES-256-GCM DEK unwrap & paper decryption with 7-byte AAD (`openPaper`), 1,024-leaf / 10-hash Merkle verification (`verifyMerkle`), root signature verification (`verifyRootSig`), key/root `fingerprint`, and HMAC seat code (`seatCode`).
- Added `frontend/src/lib/signedFetch.js`: `GET /api/challenge` + `signRequest` + `X-Ghost-*` headers with `cache: 'no-store'`.
- Added `frontend/src/lib/offlineStore.js`: isolated `idb-keyval` IndexedDB stores per vault item (`center-card`, `package`, `pins`, `timer`, `receipts`, `pin-hash`, `trustee-card`), PBKDF2-SHA256 center PIN hashing, `resetSession()`, and a defensive guard rejecting plaintext `questions` persistence.
- Added `frontend/src/lib/qrScan.js`: `html5-qrcode` rear-camera (`facingMode: 'environment'`) wrapper returning an idempotent `stop` function (requires HTTPS on phones).
- Added `frontend/src/lib/centerApi.js`: `sync(c)`, `fetchToken(epoch, c)`, and `postReceipts(c, list)` using `signedFetch` with `center:c` and `CenterApiError` preserving backend `detail` codes/extras.
- Implemented `frontend/scripts/check_vectors.mjs` (Node 20+ CLI runner validating pass/fail vector cases) and unit tests in `frontend/src/lib/webcrypto.test.js`.
- Known limits: Same as CONTRACT §10 (`TIMELOCK=off` policy gate; client-side PIN/timer; `CenterPWA.jsx` UI still C0 stub until C2).
