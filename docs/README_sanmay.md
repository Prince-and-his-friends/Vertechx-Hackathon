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

## UI redesign — "Deep-Space Teal & Solar Amber" (branch `sanmay-ui`, not merged)

Styling-only rebuild on top of `backup` (d8a74c0). No API call, poll interval, state, handler or honesty label changed.

**Design system** (`src/styles/theme.css`, `components.css`, `fonts.css`)
- Tokens: void `#05070B`, surface `#0B101B`, glass `rgba(15,23,42,.58)` + blur 16px + 1px `rgba(148,197,255,.14)` edge, Ion Cyan `#38BDF8→#67E8F9`, Solar Amber `#F59E0B`, Red Shift `#F43F5E` (alerts only), verify green `#10B981`. Violet removed → teal `#2DD4BF`. Old names (`--cyan`, `--violet`, `--red`, …) are aliases, so CenterPWA re-skins without edits.
- Type: Space Grotesk (display, −0.03em), Inter (UI), JetBrains Mono + tabular-nums (telemetry). Self-hosted latin-only woff2 (~108 KB), precached → offline-safe, no CDN.
- Finish: edge vignette, 2.8 % SVG film grain (stepped, off under reduced motion), HUD corner brackets, cursor-tracking specular rim on cards, mono eyebrows (`01 // …`), telemetry ticker.
- **Button hover highlight** (all buttons, incl. HQ console): cursor-following inner glow, accent border + 2px ring + outer glow, one-shot light sweep, 2px lift. Same highlight on keyboard focus; disabled buttons never highlight.

**WebGL backdrop** (`src/components/space/*`)
- Plain `three` (lazy chunk `SpaceCanvas-*.js`, ~139 KB gzip): starfield (3.2k points), orbital ring + ticks + amber marker/trail, planet-limb fresnel, ACES Filmic + UnrealBloom (threshold .82) + OutputPass. Damped cursor parallax (lerp .06).
- Only `/hq`, `/forensics`, `/audit` on screens > 768 px with WebGL2 and no reduced motion. Never on `/trustee`, `/center/*` or phones (chunk is not even requested). Excluded from the PWA precache.
- DPR ≤ 1.5, paused on hidden tab, throttles to 30 fps if frames > 20 ms for 2 s, falls back to CSS if the first second < 30 fps, full dispose + `forceContextLoss` on unmount.
- Demo override: `?ambient=off` (weak laptop / projector) · `?ambient=force` · `?ambient=auto` — remembered per tab. Check FPS in DevTools: `document.querySelector('.space-canvas-host-inner').dataset.fps`.

**Verification (local backend + mock)**
- vitest 25/25 (21 baseline + 4 new `ambientMode` tests) · build OK · check_vectors 14/14.
- Entry JS 83.91 → 84.99 KB gzip (+1.1), CSS 5.84 → 9.03 KB gzip, precache 1279 → 1406 KiB (fonts).
- Playwright, 5 routes × 375/1440 (+1920 HQ): 0 console errors, 0 horizontal overflow.
- End-to-end through the UI on a local backend: admin login → hard reset (modal) → 3 trustee approvals on 390 px phones → RELEASE_OPEN, QR/SMS/voice codes → 3 archive approvals → forensics `collusion_2` = MIXED_SOURCES HIGH; tamper alert; audit verify.
- 20× `/hq ↔ /trustee ↔ /audit` navigation: 1 canvas, no context warnings, heap flat.
- Contrast (WCAG AA): muted text 6.1:1 on glass, secondary 10.3:1, primary 18:1.
- Known limit: this container only has software GL (≈11 fps), so the 60 fps target must be confirmed on the demo laptop; the auto-fallback covers a slow GPU.

**Ownership note:** `package.json`, `package-lock.json` (three + 3 @fontsource-variable fonts), `vite.config.js` (`globIgnores` for the 3D chunk, theme colour) and `index.html` (theme-color meta) are Bhavaneeth's files: needs his OK before merge.

---

## Login gate, security hardening & interaction effects (sanmay-ui, part 2)

**What changed for the demo**
- New `/login` (default route). Nebula photo (contrast +42 %, brightness kept at the original mean; WebP 1600/960 px) with an endless fly-in loop: two layers cross-fade while zooming 1 → 1.5 over 46 s. A 2D star-warp canvas on top (280 stars desktop / 150 phone, DPR ≤ 1.5, paused on hidden tab, static under reduced motion). Title hover = scramble-decode.
- `/hq` (admin) and `/forensics`, `/audit` (analyst or admin) now sit behind the login. Unknown routes go to `/login`. `/trustee` and `/center/:id` stay open **by design**: they authenticate every action with the trustee's Ed25519 card or the center card, not a password.
- Global effects (one rAF pointer loop, transform/opacity only, off on touch and reduced motion): magnetic buttons, cursor spotlight + proximity dot grid, proximity glow on KPI tiles / pipeline / feature orbs, click ripple. Every button icon animates to match its action (reset spins, lock snaps, approve pops, scan sweeps, danger shakes and the danger button throbs red).

**Security**
| Layer | Measure |
|---|---|
| Route guard | `RequireAuth` checks token + expiry + role; safe `?next=` whitelist (no open redirect); auto sign-out on expiry and after 15 min idle; Sign out button; mock toggle clears the session |
| Brute force | Server: 5 failures per (IP, username) → 429 + `Retry-After`, 30 s doubling to 5 min. Client: mirrors the lock. Unknown usernames run a dummy hash so timing does not reveal valid usernames |
| Headers | CSP (`script-src 'self'`, `frame-ancestors 'none'`, `connect-src 'self'`), `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, COOP/CORP, HSTS behind HTTPS, `Cache-Control: no-store` on `/api` |
| OSINT / recon | `/api/docs` and `/api/openapi.json` off unless `GHOST_DOCS=1`; `X-Robots-Tag` + robots meta + `robots.txt` (noindex); run uvicorn with `--no-server-header` |

**Verification (local backend)**
- pytest 38/38 · vitest 25/25 · build OK · check_vectors 14/14.
- Playwright, 27/27: `/login` at 375/768/1440/1920 with no overflow and no data API calls before sign-in; `/hq`, `/forensics`, `/audit` redirect when signed out; hostile `?next=//evil.example` ignored; admin → `/hq`; analyst → `/forensics`, blocked from `/hq`; sign out locks again; `/trustee`, `/center/401` still open on 390 px; 5 wrong passwords lock the form and the server returns 429 even for the right password; 0 CSP violations.

**Ownership note:** `backend/auth.py` and `backend/routers/auth_routes.py` (throttle, timing) are Zaahid's; `backend/main.py` (headers, docs off) and `frontend/index.html` (robots/referrer meta) are Bhavaneeth's: needs their OK before merge.
