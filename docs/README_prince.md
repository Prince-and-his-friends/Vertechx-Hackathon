# GHOST PAPER — Prince's Backend Documentation (Papers, Integrity, Forensics)

**Branch:** `prince` (merged `origin/main` `0794e87` C0 scaffold).

---

## Features Added

### Step A — Synthetic Bank & Paper Engine
- **`backend/seeder.py`**:
  - Generates 3,000 synthetic questions across 10 CS/security topics (300 per topic) and 40 setters (75 each, 7–8 per topic per setter).
  - Disjoint setter groups: Group A (`1..20`, 150/topic) and Group B (`21..40`, 150/topic).
  - Synthetic difficulty `D_eff = 0.4 * D_setter + 0.6 * D_system` on a `1..5` scale, rank-bucketed within each `(group, topic)` into exactly **50 easy / 67 medium / 33 hard**. Flags `|D_setter - D_system| >= 1.5` (`179` questions at seed `2026`).
  - Canonical alphabetically sorted 4-option arrays with ~10% (`300`) flagged `permutable: false`.
  - TF-IDF top-5 neighbour + RapidFuzz `token_set_ratio` validation enforcing max stem similarity `< 80`.
  - Generates 500 centers (`1..400` online, `401..500` offline).
- **`backend/paper_engine.py`**:
  - Generates 1,000 watermarked papers (500 centers × 2 versions; `v1 ⊆ A`, `v2 ⊆ B`), 90 questions per paper (1 mark each, 9 per topic: 3 easy / 4 medium / 2 hard, ≤ 6 per setter, unique question sets).
  - Bounded NumPy IRT fairness swaps (`<= 200` swaps/paper) driving `max - min` expected score spread `<= 0.5` at `θ = -1, 0, +1` for both versions.
  - HMAC-SHA256 option watermarking (`perm_idx ∈ 1..23` for permutable, `0` for non-permutable; canonical index `0` never assigned to permutable questions).
  - Independent `validate_all` constraint checker, `render_paper_json`, `answer_key`, and `GET /api/fairness` report builder.

### Step B — Merkle Commitment, Audit Chain & Paper Routes
- **`backend/merkle_ledger.py`**:
  - `comp_hash`, `leaf` (`0x00 || epoch4 || c2 || v1 || comp_hash32 || ct_sha256_32`), `Node` (`0x01 || left || right`), `Pad` (`SHA256(0x02 || b"EMPTY")`), 1,024-leaf tree with 10-hash proofs (`build_tree`, `verify_proof`).
  - `recompute_root(conn, archive, epoch)` verifies SQLite `papers.ct_blob`, `comp_hash`, and `proof_json` against the opened archive and external anchor `artifacts/anchor_<epoch>.json`, plus `verify_anchor_signature` (`Ed25519` over `b"GHOST-ROOT-V1" || epoch4 || root32`).
- **`backend/audit_logger.py`**:
  - `init_epoch`, `append`, `head`, and `verify` with per-epoch `AuditKey` Ed25519 checkpoints (`b"GHOST-CKPT-V1" || epoch4 || hash32`).
  - `verify` detects edited rows, deleted rows (first, middle, and trailing when `anchors.chain_head` is set), reordered rows, and forged checkpoint signatures, and verifies seamlessly across soft-reset checkpoints.
- **`backend/routers/paper_routes.py`**:
  - `GET /fairness` (`public`)
  - `GET /anchor` (`public`)
  - `GET /merkle/proof/{c}/{v}` (`public`)

### Step C — Forensics & Audit Routes
- **`backend/forensics.py`**:
  - Mandatory Merkle gate (`check_merkle_gate`) requiring open archive (`409 ARCHIVE_CLOSED`) and external anchor match (`409 TAMPER_DETECTED` with `bad_indices` and `bad_leaves`).
  - Pasted-text parser, in-RAM TF-IDF top-10 shortlist + RapidFuzz `token_set_ratio` matcher (`exact >= 85`, `altered 65..84`, `unmatched < 65`), 1-to-1 option permutation recovery, `S_q(c)` rarity weighting, log-space λ-mixture `option_evidence`, greedy 1–3 paper cover over top 15, gap/tier scoring, setter-side flag, and frozen verdict ordering.
  - P0 + P1 preset generator (`make_presets`, 10 presets written before wipe).
  - Framing-attack tamper demo (`set_tamper_mode`, `tamper_mode`, `reset_results`) supporting `off`, `paper_questions`, and `ciphertext` on center 7 v1.
- **`backend/routers/forensics_routes.py`**:
  - `GET /forensics/presets` (`analyst`)
  - `POST /forensics/analyze` (`analyst`)
  - `POST /forensics/tamper` (`admin`)
- **`backend/routers/audit_routes.py`**:
  - `GET /audit` (`analyst`)
  - `POST /audit/verify` (`analyst`)

### Changed / Removed
- None removed. Built against v6 spec and `shared/CONTRACT.md` / `shared/api_contract.md`.
- **Hardening fixes (post-C2 & pre-C3 drill):**
  - `seeder.py` / `paper_engine.py`: added unique per-question trace tags (`max_ratio` `73.55–78.12` across 5 random 64-bit seeds) plus automatic seed-offset retry (up to 10 attempts) in `generate_bank` if distinctness ever collides.
  - `forensics.py`: `excerpt_3` preset selection now checks all 499 other `v1` papers to guarantee max overlap `<= 2` and `1.2 <= gap < 4.5` (`SINGLE_SOURCE`, `MEDIUM`/`LOW`, never `HIGH` or near-tie `INCONCLUSIVE`).
  - `forensics.py` (`parse_leaked_text` / `_normalize_pasted_blocks`): strips `CenterPWA.jsx` card headers (`Q<pos>`, topic badge, `Center X · Seat Y (...) · ID #Z`) and merges standalone option labels (`A.`, `B.`, `C.`, `D.`) across line breaks so browser copy-paste from an unlocked phone attributes cleanly.

---

## Measured Metrics (Seed `2026`, Epoch `1`)

- **Bank generation time (`generate_bank`):** `0.50 s`
- **Paper generation + validation time (`generate_papers`):** `1.99 s` (total `~2.49 s`, well under 60 s)
- **Bank stem distinctness maximum (`token_set_ratio` vs 5 nearest TF-IDF neighbours):** `76.77` (`< 80.0`)
- **Difficulty discrepancies (`|D_setter - D_system| >= 1.5`):** `179 / 3000`
- **IRT Expected-Score Spreads (target `<= 0.50`):**
  - **v1** (`swaps_used = 1074`):
    - `θ = -1`: min `26.5883`, max `27.0654`, spread **`0.4771`**
    - `θ =  0`: min `45.0243`, max `45.4894`, spread **`0.4651`**
    - `θ = +1`: min `63.3643`, max `63.8439`, spread **`0.4797`**
  - **v2** (`swaps_used = 1162`):
    - `θ = -1`: min `26.0346`, max `26.5083`, spread **`0.4737`**
    - `θ =  0`: min `44.3300`, max `44.8037`, spread **`0.4737`**
    - `θ = +1`: min `62.7761`, max `63.2549`, spread **`0.4788`**
- **IRT Sensitivity (±0.5 uniform noise on every `b`, 20 runs):** `worst = {"-1": 3.9005, "0": 4.3056, "1": 4.0271}`, `runs = 20`.
- **Option-evidence unit checks:** `O(9/12 matching) = 20.223` (`≈ +20.2`), `O(0/12 matching) = -1.511` (`≈ -1.5`).

### Forensics Preset Results (All 10 P0 + P1 Presets)

| Preset | Expected | Measured Verdict | Tier | Gap | Top-1 Candidate |
|---|---|---|---|---|---|
| `clean` | `SINGLE_SOURCE` | `SINGLE_SOURCE` | `HIGH` | `139.0161` | `(7, 1)` |
| `altered` | `SINGLE_SOURCE` | `SINGLE_SOURCE` | `HIGH` | `122.8769` | `(7, 1)` |
| `collusion_2` | `MIXED_SOURCES` | `MIXED_SOURCES` | `HIGH` | `23.3292` | `(7, 1)` |
| `fabricated` | `LIKELY_FABRICATED` | `LIKELY_FABRICATED` | `None` | `0.0` | `None` |
| `collusion_3` | `MIXED_SOURCES` | `MIXED_SOURCES` | `HIGH` | `32.0996` | `(7, 1)` |
| `assembled` | `LIKELY_FABRICATED` | `LIKELY_FABRICATED` | `None` | `1.1355` | `(384, 1)` |
| `setter_side` | `SETTER_SIDE_LEAK` | `SETTER_SIDE_LEAK` | `LOW` | `0.0` | `(5, 1)` |
| `reordered_full` | `SINGLE_SOURCE` | `SINGLE_SOURCE` | `HIGH` | `61.8295` | `(7, 1)` |
| `reordered_partial` | `SINGLE_SOURCE` | `SINGLE_SOURCE` | `HIGH` | `98.5794` | `(7, 1)` |
| `excerpt_3` | `SINGLE_SOURCE` | `SINGLE_SOURCE` | `MEDIUM` | `2.8134` | `(7, 1)` |

---

## C3 Live Drill

| Step | Verdict | Tier | Gap | Cover | Time (ms) | Status |
|---|---|---|---|---|---|---|
| Open archive (3 trustee shares) | — | — | — | — | — | Pending live drill |
| `collusion_2` | | | | | | Pending live drill |
| `clean` | | | | | | Pending live drill |
| `altered` | | | | | | Pending live drill |
| `reordered_full` | | | | | | Pending live drill |
| `reordered_partial` | | | | | | Pending live drill |
| `collusion_3` | | | | | | Pending live drill |
| `fabricated` | | | | | | Pending live drill |
| `assembled` | | | | | | Pending live drill |
| `setter_side` | | | | | | Pending live drill |
| `excerpt_3` | | | | | | Pending live drill |
| Real-text copy from Center 401 phone | | | | | | Pending live drill |
| Tamper `paper_questions` → analyze | | | | | | Pending live drill |
| Tamper `off` → analyze | | | | | | Pending live drill |
| Tamper `ciphertext` → analyze → `off` | | | | | | Pending live drill |
| `/audit` → Verify chain (post Close exam) | — | — | — | — | — | Pending live drill |

---

## Judge Q&A — Forensics Answers

1. **Why is the tier an evidence gap, not a probability of guilt?**
   - `score(c) = S_q(c) + O(c)` is a natural-log score combining question-set rarity (`ln(500 / f(q))`) and option-watermark likelihood ratios. The **gap** is `best_cover_score - runner_up_score` (starting cutoffs: `High >= ln(100) ≈ 4.6`, `Medium >= ln(10) ≈ 2.3`, else `Low`). It measures how strongly one paper copy (or 2–3-paper cover) separates from the next-best paper in the bank—**never** a Bayesian posterior probability of human guilt. Every output states: *"A result names a paper copy, never a guilty person."*
2. **What does a partial reorder do?**
   - Because `O(c)` averages over a λ-mixture (`λ ∈ {0.1, 0.5, 0.9, 1.0}`, `π = {0.35, 0.25, 0.25, 0.15}`), matching option orders strongly boost the true source while mismatched or reordered items do **not** wipe out the score (`O` has a bounded floor around `ln(0.15) ≈ -1.9`, e.g., `O(9/12) = +20.22`, `O(0/12) = -1.51`). In our preset runs, `reordered_partial` (15 printed + 15 canonical) scored `gap = 98.58` (`HIGH`, `(7, 1)` #1), and `reordered_full` (all 30 sorted canonical) still scored `gap = 61.83` (`HIGH`, `(7, 1)` #1) because canonical order (index 0) is never assigned to permutable questions and is excluded from `O(c)`.
3. **Why isn't `excerpt_3` High?**
   - Each question appears in ~30 of 500 papers (`ln(500/30) ≈ 2.81` marks of evidence), so 3 questions with reordered/canonical options carry no option-watermark signal (`O = 0`) and share 2 of those questions with another v1 paper. The gap to the runner-up is only ~1 question's rarity (`gap = 2.81 < 4.6`, `MEDIUM` rather than `HIGH`), reflecting genuinely thin evidence rather than overclaiming confidence.
4. **How does the Merkle gate stop a framing edit?**
   - Every paper's Merkle leaf (`Leaf = SHA256(0x00 || epoch || c || v || CompHash || SHA256(ct_blob))`) covers both the ciphertext **and** `CompHash = SHA256(salt || [[q_id, perm_idx], ...])`—the exact question list and option permutation orders forensics reads. Before any forensic matching runs, `check_merkle_gate` recomputes all 1,000 leaves from SQLite `ct_blob` plus the opened archive and checks the rebuilt root against the **external** published anchor (`anchor_<epoch>.json` / Gist) and `SignKey` signature (`root_sig`). Any edit to `paper_questions`, `perm_idx`, or `ct_blob` triggers `409 TAMPER_DETECTED` naming the exact `(center, version)` leaf and halts attribution.

---

## Known Limits & Honest Disclaimers
1. `AuditKey` lives on the server, so a full server compromise can forge later checkpoints; history is fixed only up to a published chain head.
2. IRT spread `<= 0.5` holds under synthetic difficulty estimates (`D_setter`, `D_system`); real exams require pilot calibration.
3. A forensic tier measures the score gap to the runner-up, never a probability of guilt. Every forensic result carries: *"A result names a paper copy, never a guilty person."*
4. Forensics supports pasted text and presets (P0/P1); PDF parsing (`pymupdf`) is P2 scope. IRT sensitivity (20 runs) is reported in `GET /api/fairness`.
5. `test_merkle_against_shared_test_vectors_if_present` skips on isolated `prince` (where `shared/test_vectors.json` stays at C0 empty `[]`), and passes against Zaahid's vectors on `origin/backup`.

