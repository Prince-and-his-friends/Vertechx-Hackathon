> **Note:** for the 10-hour sprint, the schedule in `shared/CONTRACT.md` §2 replaces §1–§2 of these notes. The demo notes (§3) and the verification notes (§4) still apply.

# GHOST PAPER: build-day notes

These notes go with spec v6, which stays frozen. Where they differ from v6 §13, follow these notes. Copy them into the repo README.

---

## 1. Schedule override for hours 0–6

**The problem in v6 §13.**
- P1 spends hours 2–4 on the tlock spike.
- That leaves 2 hours for crypto_core, which is estimated at 4.5 hours.
- The browser crypto library starts at hour 6.
- So no one has written the JS side that the hour-6 gate checks ("Python vectors pass in JS?").

**What to do instead.**

| Hours | Who | Task |
|---|---|---|
| 0–2 | 1 person (P1) | **tlock smoke test, about 30 min.** Run `npm ci` with the pinned versions. tlock-encrypt 32 random bytes to the quicknet round about 30 s ahead. Check that decrypting fails now and succeeds after that round. |
| 0–2 | 2 people | Tunnel up, and a page loading on every phone. |
| 0–2 | 1 person | Lock `schemas.py`, `api_contract.md` and the byte layouts. |
| 2–6 | P1 | crypto_core, plus the first `vectors.json` by hour 4: HKDF, AAD, wrap, decrypt and signature cases. |
| 4–6 | P4 | A small JS runner that loads `vectors.json` and checks each case with WebCrypto and the Ed25519 library. This is the first part of P4's browser-library pairing, done 2 hours earlier. P4's other hour 4–6 work moves to later. |
| 6 (gate) | — | Do the Python vectors pass in JS? If not, P1 and P4 pair until they do. **Remove** the "is the tlock spike green?" question from this gate: the smoke test already answered it at hour 2. |
| 8–12 | P1 | The full tlock bridge: encrypt T, the BLS-checked beacon fetch and upload, `POST /beacon`, and the `TIMELOCK` flag. §13 already puts it here. |

**Rules that stay as v6 says.**
- Tag `policy-gate` at hour 8.
- Apply the degrade rule at hour 12.
- Each person still totals 16 hours. Only the order changes.

**If the smoke test fails at hour 2,** P1 still builds crypto_core and does not debug tlock in hours 2–6. That gives you three paths:
1. The hour-8 `policy-gate` tag is your working build.
2. P1 retries tlock in hours 8–12.
3. If tlock is still not green at hour 12, set `TIMELOCK=off` and use the fallback wording from §13.

---

## 2. Hours 0–2 checklist

- [ ] **Install before the venue.** Commit `package-lock.json` and use `npm ci`, not `npm install`. Run `pip download -r requirements.txt -d wheels/` so pip can install offline.
- [ ] **Pin versions.**
  - tlock-js 0.9.0. From the npm registry, the quicknet hash is `52db9ba7…` and the rounds are 3 s.
  - drand-client 1.4.2, which also passes the BLS check.
  - If an install fails, use the version that installs, and write that down here.
- [ ] **Pin the chain.** Fetch the live drand `/info` for quicknet. Check the hash, the public key, genesis 1692803367 and the 3 s period. Save the result as `chain_info.json` and commit it.
- [ ] **tlock round trip:**
  - Encrypt to the round about 30 s ahead.
  - Decrypting now fails with "too early".
  - After that round, decrypting returns the same 32 bytes.
  - Then test an upload: pass a beacon with one changed byte to the BLS check. It must be rejected.
- [ ] **Tunnel:** a fixed hostname, a page loading on every phone, and the PWA installed.
- [ ] **Lock** `schemas.py`, `api_contract.md` and the byte layouts. After this, they change only with whole-team agreement.
- [ ] **First commit,** tagged `h2`.

---

## 3. Demo notes

**Tamper toggle**
- Run it inside the analysis session, while the archive is still open: verdict, then the toggle, then verify again.
- After A is wiped, an edited sealed row can show up as an AES-GCM error, not the Merkle alert you want judges to see.

**Leak drill**
- The leaked text comes from the pre-generated fixtures, because the setup wipe deletes the plaintext.
- Say "pre-generated leak" out loud.
- If you have time, also paste real text copied from one unlocked phone.

**Timing**
- The 12-step flow, with 3 trustee phones and the airplane-mode scan, will probably take 6–7 minutes on the first runs.
- Time two full rehearsals with a stopwatch.
- If you are over 5 minutes, move the tamper toggle to Q&A.

**Time-lock demo panel**
- Opening the lock needs internet at that moment, so keep the hotspot on.

---

## 4. Which numbers are checked and which are estimates

- **Package versions:** the tlock-js and drand-client versions and the quicknet details come from the npm package code. They are not confirmed until your first install works on the team's laptops.
- **drand `/info`:** I could not fetch it, so pin it at the venue (§2 above).
- **Forensic figures:** the runner-up gaps of 10.5–464, the 74%, and the setter-leak limits come from my own 500-paper simulation, not from your code. If your presets give different results, trust the presets and adjust the thresholds.
- **Hours:** all hour figures are estimates.
