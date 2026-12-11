# SealVault / GHOST PAPER (VertechX 14 / ASTRA 2026)

Secure exam-paper distribution and leak attribution: 3-of-5 Shamir trustee release, offline unlock codes ($\le 200$ B), optional drand quicknet time-lock (`TIMELOCK=on`), Merkle-anchored package integrity, hash-chained audit logs, watermark forensics, and a 4-model interactive Three.js 3D analytical suite (`https://sealvault-hq.vercel.app`).

**Specs & contracts:** [`shared/CONTRACT.md`](shared/CONTRACT.md) (source of truth) · [`shared/api_contract.md`](shared/api_contract.md) · [`docs/GHOST_PAPER_spec_v6.html`](docs/GHOST_PAPER_spec_v6.html)

**Team work logs:** [Zaahid](docs/README_zaahid.md) · [Prince](docs/README_prince.md) · [Sanmay](docs/README_sanmay.md) · [Bhavaneeth](docs/README_bhavaneeth.md)

---

## Architecture Overview

| Surface / Module | Route / Path | Responsibility |
|---|---|---|
| **Login Gate** | `/login` ([`LoginPage.jsx`](frontend/src/pages/LoginPage.jsx)) | Default entry gate protecting `/hq` (admin) and `/forensics`, `/audit` (analyst/admin) via [`RequireAuth.jsx`](frontend/src/components/RequireAuth.jsx); brute-force throttled via `POST /api/auth/login` |
| **HQ Dashboard** | `/hq` ([`HQDashboard.jsx`](frontend/src/pages/HQDashboard.jsx)) | Admin console: epoch setup/reset, live tunnel/demo override toggle, quorum status, release code distribution, Gist anchor URL, close exam, conditional time-lock demo, and 4 interactive Three.js 3D analytical models ([`FairnessCharts.jsx`](frontend/src/components/FairnessCharts.jsx), [`Bars3D.jsx`](frontend/src/components/Bars3D.jsx), [`Difficulty3D.jsx`](frontend/src/components/Difficulty3D.jsx), [`Similarity3D.jsx`](frontend/src/components/Similarity3D.jsx)) |
| **Backend API & Analytics** | [`backend/`](backend/main.py) · [`analytics.py`](backend/analytics.py) · [`tools/tlock/`](tools/tlock/tlock.mjs) | FastAPI routers under `/api`, SQLite WAL + non-secret indexed analytics tables (`question_stats`, `paper_qids`), `.env` config + persistent token secret, `1,000`-paper IRT generator (40 setters / 90,000 assignments) & full validator, `499,500`-pair batch similarity engine, `3`-of-`5` Shamir over $2^{521}-1$, `1,024`-leaf Merkle tree, drand quicknet bridge |
| **Vercel Edge Proxy** | [`api/[...path].js`](api/[...path].js) · [`vercel.json`](vercel.json) | Same-origin HTTPS proxy with SSRF protection forwarding signed requests to a live tunnel (`X-Ghost-Backend-Url` / `BACKEND_TUNNEL_URL`), normalizing unreachable tunnels to `503 BACKEND_OFFLINE` for seamless interactive demo fallback |
| **Trustee Portal** | `/trustee` ([`TrusteePortal.jsx`](frontend/src/pages/TrusteePortal.jsx)) | Mobile-first trustee card scan/paste, Ed25519 challenge-signed release shares, v1 → v2 compromise switch votes, archive quorum shares |
| **Center PWA** | `/center/:id` ([`CenterPWA.jsx`](frontend/src/pages/CenterPWA.jsx)) | Offline-first PWA: card onboarding + PBKDF2 PIN, encrypted sync + offline Merkle/RootSig verification, airplane-mode unlock (QR / `155`-char token / `GP1` SMS / `36`-char Crockford voice code), RAM-only `90`-question view, `180`-min timer & receipt sync |
| **Forensics Lab** | `/forensics` ([`ForensicsLab.jsx`](frontend/src/pages/ForensicsLab.jsx)) | Merkle tamper gate, pasted leak analyzer, `10` presets (`P0` + `P1`), evidence-gap attribution tiers, admin framing tamper toggle |
| **Audit & Merkle View** | `/audit` ([`AuditMerkleView.jsx`](frontend/src/pages/AuditMerkleView.jsx)) | Anchor & key fingerprints, `10`-hash Merkle inclusion verifier, AuditKey-signed log verification |
| **Backend API & Crypto** | [`backend/`](backend/main.py) · [`tools/tlock/`](tools/tlock/tlock.mjs) | FastAPI routers under `/api` (strict CSP, `X-Frame-Options: DENY`, `no-store` on `/api`, dummy-hash + `429` login throttling), `1,000`-paper IRT generator & HMAC option watermarking, `3`-of-`5` Shamir over $2^{521}-1$, `1,024`-leaf Merkle tree, drand quicknet `tlock-js@0.9.0` + `drand-client@1.4.2` BLS bridge |

---

## Setup & Run

Requires **Python 3.12+** and **Node 20+**.

```bash
python -m venv .venv
# Linux/macOS: source .venv/bin/activate
# Windows PowerShell: .venv\Scripts\Activate.ps1
pip install -r requirements.txt

cd tools/tlock && npm ci && cd ../..
cd frontend && npm ci && npm run build && cd ..

uvicorn backend.main:app --host 0.0.0.0 --port 8000 --workers 1 --no-server-header
```

Open `http://localhost:8000` (single origin serving `/api` and the built PWA from `frontend/dist`).

- **Frontend dev server:** `cd frontend && npm run dev` (Vite proxies `/api` to `:8000`).
- **HTTPS for physical phones (camera QR scan & PWA install):** `cloudflared tunnel --protocol http2 --url http://localhost:8000` (start once; do not restart during judging).
- **Environment variables** (can be persisted in a gitignored `.env` file modeled on [`.env.example`](.env.example)):
  - `TIMELOCK`: `off` (default server-clock policy gate) or `on` (drand quicknet round `R0` encryption + live/uploaded BLS-verified beacon release; requires `tools/tlock` dependencies).
  - `T0_DELAY_S`: seconds until `T0` on hard reset (`180` default).
  - `TIMELOCK_DEMO_DELAY_S`: seconds ahead for `POST /api/timelock/demo` (`60` default).
  - `ADMIN_PASSWORD` / `ANALYST_PASSWORD`: persistent credentials synced into SQLite `users` (if unset on first run, random credentials are generated and printed once to stdout).
  - `AUTH_TOKEN_SECRET`: persistent bearer HMAC signing key across server restarts (if unset, auto-persisted in SQLite `meta`).
  - `BACKEND_TUNNEL_URL`: optional persistent HTTPS backend tunnel URL used by `api/[...path].js` when deployed on Vercel.
  - `GHOST_DOCS`: `0`/unset hides `/api/docs` and `/api/openapi.json` (set `1` locally to enable OpenAPI UI).
  - `GHOST_DB` (`artifacts/ghost.db`), `ARTIFACTS_DIR` (`artifacts`).

---

## Verification & Tests

Run from the repository root using the `.venv` Python environment and Node 20+:

```bash
# Backend unit + integration tests (crypto, timelock/tlock, paper engine, forensics, audit, API contracts)
pytest -q

# 14-point master acceptance verifier:
python -m backend.verify_all              # TIMELOCK=off policy-gate mode (Checks 1-6, 8-13)
python -m backend.verify_all --timelock   # TIMELOCK=on live drand quicknet mode (Checks 1-13)

# Frontend unit/component tests, production PWA build, and 14 cross-language JS <-> Python vectors:
cd frontend && npm test && npm run build && npm run check:vectors
```

Note on Check #14: `backend.verify_all` leaves Check #14 (`airplane-mode QR unlock on a real phone; v2 offline open; timer close/reopen + PIN; backup-card restore; fingerprints equal the Gist; iOS home-screen install`) marked `NOT VERIFIED (manual)` because physical mobile hardware cannot be automated from this CLI runner.

---

## Integration Status

| Checkpoint | Status |
|---|---|
| C0 scaffold | done (`0794e87` initial scaffold on `main`, `bhavaneeth`, `backup`) |
| C1 vectors | done (`14 / 14` cross-language vectors PASS) |
| C2 first integration | done (`policy-gate` tagged) |
| C3 full run | done (all automated checks green; physical-phone Check #14 recorded by team in `docs/README_zaahid.md`) |
| P2 time-lock | done (`tools/tlock` drand quicknet bridge + `POST /api/beacon` + `/api/timelock/demo` behind `TIMELOCK=on`; live Check #7 PASS with `--timelock`) |
| C4 release (`main`) | integrated from `bhavaneeth`, `prince`, `sanmay` (`sanmay-ui`), and `zaahid` on `main`, `bhavaneeth`, and `backup` |
| SealVault 3D + Analytics | deployed on Vercel (`https://sealvault-hq.vercel.app`) with restored Three.js 3D Difficulty Balance & 40-Setter Exposure (`90,000` assignments), Teacher-vs-Computational Difficulty (`3,000` items), complete Pairwise Similarity (`499,500` pairs), Vercel proxy + auto-offline demo fallback, and persistent `.env` auth (`pytest` `45/45`, `vitest` `29/29`, `check:vectors` `14/14`, `verify_all` `12/12` default) |

---

## Honest Limits (from `shared/CONTRACT.md` §10)

While running with `TIMELOCK=off` (default):
> "Release is a policy gate on the server clock, not time-lock encryption; any 3 trustees could open early. Production adds a drand time-lock."

*(Pitch-deck slides 1–3 use this exact policy-gate wording whenever running with `TIMELOCK=off`.)*

1. With `TIMELOCK=off`, release is a server-clock policy gate rather than time-lock encryption; start with `TIMELOCK=on` to enforce drand quicknet time-lock encryption and BLS-verified beacon release.
2. HQ issued `F`, so on-device X25519 keys are a post-hackathon upgrade; the setup host knows `S`, `A`, `T`, every `F`, and every `TrusteeKey` during setup.
3. `AuditKey` lives on the server, so a server compromise can forge later checkpoints; history is fixed only up to a published chain head.
4. After release the decrypted paper sits in browser memory and can be read through DevTools; the center PIN and exam timer are client-side checks.
5. The IRT spread $\le 0.5$ result holds under the synthetic difficulty estimates; real deployment needs pilot calibration.
6. A forensic tier measures the gap to the runner-up, not a probability of guilt; a result names a paper copy, never a person.
7. Secret memory wipe is best-effort in Python.
