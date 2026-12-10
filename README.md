# GHOST PAPER (VertechX 14 / ASTRA 2026)

Secure exam-paper distribution: 3-of-5 trustee release, offline unlock codes ≤ 200 B, Merkle-anchored integrity and leak forensics.

**Start here:** [`shared/CONTRACT.md`](shared/CONTRACT.md) (source of truth) · [`shared/api_contract.md`](shared/api_contract.md) · spec [`docs/GHOST_PAPER_spec_v6.html`](docs/GHOST_PAPER_spec_v6.html)

Work logs: [Zaahid](docs/README_zaahid.md) · [Prince](docs/README_prince.md) · [Sanmay](docs/README_sanmay.md) · [Bhavaneeth](docs/README_bhavaneeth.md)

## Run

Requires Python 3.12+ and Node 20+.

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cd tools/tlock && npm ci && cd ../..
cd frontend && npm ci && npm run build && cd ..
uvicorn backend.main:app --host 0.0.0.0 --port 8000 --workers 1
```

Open http://localhost:8000 . Dev mode for the frontend: `cd frontend && npm run dev` (proxies `/api` to :8000).

- **P2 drand quicknet mode:** set `TIMELOCK=on` before starting `uvicorn` (requires `tools/tlock` dependencies and internet access to drand relays at round `R0`, or beacon upload via `POST /api/beacon`).
- **Tests:** `pytest -q` · `python -m backend.verify_all` (add `--timelock` for live quicknet Check #7) · `cd frontend && npm test && npm run check:vectors`

HTTPS for phones: `cloudflared tunnel --protocol http2 --url http://localhost:8000` (start once; never restart it during judging).

## Integration status

| Checkpoint | Status |
|---|---|
| C0 scaffold | done (`0794e87` on `main`, `bhavaneeth`, `backup`) |
| C1 vectors | done (`14 / 14` vectors PASS) |
| C2 first integration | done (`policy-gate` tagged; `pytest` `29/29`, `vitest` `17/17`, `verify_all` `12/12` automated PASS) |
| C3 full run | automated checks green; manual phone/HTTPS tunnel drill pending |
| P2 time-lock | `tools/tlock` drand quicknet bridge merged from `origin/zaahid` behind `TIMELOCK=on`; `verify_all --timelock` exercises Check #7 live |
| C4 code freeze | — |

## Honest limits

While `TIMELOCK=off`:
> "Release is a policy gate on the server clock, not time-lock encryption; any 3 trustees could open early. Production adds a drand time-lock."

*(Pitch-deck slides 1–3 must use this exact policy-gate wording while `TIMELOCK=off`.)*

1. With `TIMELOCK=off`, release is a server-clock policy gate rather than time-lock encryption.
2. HQ issued `F`, so on-device X25519 keys are a post-hackathon upgrade; the setup host knows `S`, `A`, `T`, every `F`, and every `TrusteeKey` during setup.
3. `AuditKey` lives on the server, so a server compromise can forge later checkpoints; history is fixed only up to a published chain head.
4. After release the decrypted paper sits in browser memory and can be read through DevTools; the center PIN and exam timer are client-side checks.
5. The IRT spread ≤ 0.5 result holds under the synthetic difficulty estimates; real deployment needs pilot calibration.
6. A forensic tier measures the gap to the runner-up, not a probability of guilt; a result names a paper copy, never a person.
7. Secret memory wipe is best-effort in Python.
