# GHOST PAPER (VertechX 14 / ASTRA 2026)

Secure exam-paper distribution: 3-of-5 trustee release, offline unlock codes ≤ 200 B, Merkle-anchored integrity and leak forensics.

**Start here:** [`shared/CONTRACT.md`](shared/CONTRACT.md) (source of truth) · [`shared/api_contract.md`](shared/api_contract.md) · spec [`docs/GHOST_PAPER_spec_v6.html`](docs/GHOST_PAPER_spec_v6.html)

Work logs: [Zaahid](docs/README_zaahid.md) · [Prince](docs/README_prince.md) · [Sanmay](docs/README_sanmay.md) · [Bhavaneeth](docs/README_bhavaneeth.md)

## Run

Requires Python 3.12+ and Node 20+.

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cd frontend && npm ci && npm run build && cd ..
uvicorn backend.main:app --host 0.0.0.0 --port 8000 --workers 1
```

Open http://localhost:8000 . Dev mode for the frontend: `cd frontend && npm run dev` (proxies `/api` to :8000).

Tests: `pytest -q` · `python -m backend.verify_all` · `cd frontend && npm test && npm run check:vectors`

HTTPS for phones: `cloudflared tunnel --protocol http2 --url http://localhost:8000` (start once; never restart it during judging).

## Integration status

| Checkpoint | Status |
|---|---|
| C0 scaffold | done |
| C1 vectors | — |
| C2 first integration | — |
| C3 full run | — |
| C4 code freeze | — |

## Honest limits

See CONTRACT §10. While `TIMELOCK=off`: "Release is a policy gate on the server clock, not time-lock encryption; any 3 trustees could open early. Production adds a drand time-lock."
