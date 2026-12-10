# GHOST PAPER — Frontend Notes (`docs/README_sanmay.md`)

**Owner:** Sanmay  
**Branch:** `sanmay` → `origin/sanmay` (merged `origin/main` at `0794e87`)  
**Theme:** VertechX 14 / ASTRA 2026 Cosmic Space HUD

---

## Architecture & Routing (`frontend/src/App.jsx`)

- React 19 + React Router v7 (`BrowserRouter` mounted in `src/main.jsx`) with route-level code splitting (`React.lazy` + `Suspense`):
  - `/` → redirects to `/hq`
  - `/hq` → `HQDashboard.jsx` (admin login, setup/reset, fairness charts, quorums, release codes, Gist anchor, close exam, conditional P2 Time-lock panel, snapshot fallback)
  - `/trustee` → `TrusteePortal.jsx` (375 px phone-first card scan/paste, `TrusteePub` fingerprint, release/v2-switch/archive signed approvals, graceful fallback if C0 `offlineStore` stubs throw)
  - `/forensics` → `ForensicsLab.jsx` (archive status gate, 4 primary + extra presets, pasted leak input, Merkle pre-check alert, verdict/tier/gap/cover/setter-flag report, admin tamper toggle)
  - `/audit` → `AuditMerkleView.jsx` (anchor fingerprints, external Gist link, 10-level Merkle proof visualizer, hash-chained audit ledger + verify chain)
  - `/center/:id` → lazy-loaded `CenterPWA.jsx` (Bhavaneeth's module)

## Components Added (`frontend/src/components/`)

- `NavShell.jsx`: Persistent ASTRA top bar, pure-CSS starfield/nebula stage, mock/live indicator toggle.
- `StatePipeline.jsx`: 8-stage ceremony lifecycle stepper (`INIT` → `AUDIT_DONE`) on `/hq`.
- `FairnessCharts.jsx`: Lazy-loaded Recharts IRT difficulty & setter-exposure charts with v1/v2 toggle and ≤ 0.50 spread table.
- `GlassCard.jsx`: Translucent cosmic glass panel (`rgba(15,23,42,0.72)`) with hairline cyan/indigo borders and optional hover lift.
- `StatusBadge.jsx`: Semantic state/verdict/tier pills with optional live dot pulse.
- `QuorumMeter.jsx`: 0–3 pip meter with `2/3 → 3/3` unlock glow animation.
- `ByteMeter.jsx`: GPU-composited (`transform: scaleX`) `116 / 200 B` payload budget meter.
- `HashText.jsx`: Truncated monospace hashes/fingerprints with copy and expand actions.
- `Countdown.jsx`: Server-time-anchored T0 countdown badge.
- `ErrorBanner.jsx`: Typed `ApiError` banner (`RELEASE_NOT_BEFORE_T0`, `TAMPER_DETECTED` red shockwave, `BAD_SHARE`, `DUPLICATE`, `ARCHIVE_CLOSED`, `WRONG_STATE`).
- `AuthGate.jsx`: Shared bearer login panel (`POST /api/auth/login`) stored in `sessionStorage`.
- `Modal.jsx` & `Skeleton.jsx`: Accessible Escape-closable dialog and loading skeleton.

## API Integrations (`frontend/src/services/api.js`)

- Central client covering `health()` and every endpoint in `shared/api_contract.md` using relative `/api/...` paths.
- Bearer token stored in `sessionStorage`; trustee calls routed through `signedFetch` (`src/lib/signedFetch.js`).
- Hard reset (`POST /api/admin/reset?mode=hard`) uses a 120 s timeout; default requests use 15 s.
- **Temporary Mock Mode:** Enabled via `VITE_USE_MOCKS=1` or the top-bar `MOCK DATA ON` / `LIVE API` toggle while backend endpoints are being merged. Clearly badged in the UI.
- **Snapshot Fallback (P2):** `/hq`, `/forensics`, and `/audit` include "Load pre-computed snapshot" reading `frontend/public/snapshot/{hq,forensics,audit}.json` and displaying a `SNAPSHOT (not live)` banner.

## Styling & Motion (`frontend/src/styles/`)

- `theme.css` & `components.css`: Tailwind v4 (`@import "tailwindcss";` + `@theme` tokens + `@layer base` resets), midnight void `#050816`, glass `#0F172A/72`, starlight cyan `#22D3EE`, nebula violet `#8B5CF6`, ASTRA amber `#F59E0B`, green `#10B981`, red `#EF4444`.
- Pure CSS starfield and GPU-only (`transform`, `opacity`) animations with `prefers-reduced-motion` support.
- Responsive layouts targeting 375 px (mobile), 768 px (tablet), and 1440 px (desktop/projector) with zero horizontal overflow.

## Verification & Checks

- **Tests (sanmay branch):** `npm test` (`vitest run --passWithNoTests`) — `src/services/api.test.js` (5/5) and `src/services/ui.test.jsx` (2/2) passed (7/7 total).
- **Integrated Test Run (`origin/backup` `dc5e238` + `sanmay` `d325211` in detached worktree):**
  - Merge: zero conflicts across all P0/P1/P2 Sanmay files (including updated `CenterPWA.jsx`, persistent `chain_head` banner, and `verifyRootSig` anchor badge).
  - `node scripts/check_vectors.mjs`: **PASS 14 / FAIL 0**.
  - `npm test`: **4 test files, 17 / 17 passed** (`api.test.js` 5, `webcrypto.test.js` 9, `centerPwa.test.jsx` 1, `ui.test.jsx` 2).
  - `npm run build`: **passed in 2.84s** (0 chunk warnings, PWA v2.0.0 with 23 precache entries).
- **Production Build:** `npm run build` (`vite build`) — builds cleanly with PWA v2.0.0 (`dist/sw.js`, `dist/manifest.webmanifest`).
- **Contract Cross-Check:** Verified all endpoints and JSON shapes against `shared/schemas.py`, `origin/zaahid` routers, and `origin/prince` routers (`clean`, `altered`, `collusion_2`, `fabricated` presets; boolean `checkpoints_ok`).
- **C1 Compatibility Check:** Verified against Bhavaneeth's `origin/bhavaneeth` `src/lib/*` (`signedFetch`, `offlineStore`, `qrScan`, `webcrypto`); fixed `#trustee-qr-reader` DOM mount timing in `TrusteePortal.jsx` prior to `startScan()`.
- **Ownership Check:** Every modified/added file belongs strictly to Sanmay (`CONTRACT.md` §3); zero edits to Bhavaneeth's, Zaahid's, Prince's, or `shared/` files.

## Honest Limits (per `shared/CONTRACT.md` §10)

- While `TIMELOCK=off`, `/hq` labels the release gate honestly: *"Release gate: server clock (policy gate)"*.
- Forensic tiers are labelled as *"evidence gap to runner-up"*, never probability of guilt, alongside *"A result names a paper copy, never a guilty person."*
- Snapshot views display a persistent *"SNAPSHOT (not live)"* banner.
- Live backend integration and real-phone QR/Ed25519 signing checks are pending Zaahid/Prince/Bhavaneeth endpoint & `src/lib/*` merges.
