"""Paper generator, IRT fairness optimizer, option watermarking, and validator."""

from __future__ import annotations

import datetime as _dt
import hashlib
import hmac
import itertools
import json
import math
import random
import struct
from collections import Counter
from typing import Any

import numpy as np

try:
    from backend import seeder
except ImportError:  # pragma: no cover
    import seeder  # type: ignore[import-not-found]

PERMS: list[tuple[int, ...]] = sorted(itertools.permutations(range(4)))
THETAS: tuple[float, float, float] = (-1.0, 0.0, 1.0)


class ConstraintError(RuntimeError):
    """Raised when a hard paper-generation constraint cannot be satisfied."""

    def __init__(self, message: str, diagnostics: dict[str, Any] | None = None) -> None:
        super().__init__(message)
        self.diagnostics = diagnostics or {}


def generate_bank(rng_seed: int = 2026) -> list[dict]:
    """Generate the 3,000-question synthetic bank, retrying seed offsets if distinctness collides."""
    last_exc: Exception | None = None
    for attempt in range(10):
        bank = seeder.generate_bank(int(rng_seed) + attempt)
        try:
            seeder.validate_bank_distinctness(bank, threshold=80.0)
            return bank
        except ValueError as exc:
            last_exc = exc
    assert last_exc is not None
    raise last_exc


def generate_centers() -> list[dict]:
    """Generate the 500 exam centers (thin wrapper around seeder)."""
    return seeder.generate_centers()


def _wk_bytes(watermark_key: bytes | str) -> bytes:
    if isinstance(watermark_key, str):
        return bytes.fromhex(watermark_key)
    return bytes(watermark_key)


def watermark_perm(
    watermark_key: bytes | str,
    epoch: int,
    c: int,
    v: int,
    q_id: int,
    permutable: bool,
) -> int:
    """Compute option permutation index (1..23 if permutable, 0 otherwise)."""
    if not permutable:
        return 0
    wk = _wk_bytes(watermark_key)
    msg = struct.pack(">IHBH", epoch, c, v, q_id)
    digest = hmac.new(wk, msg, hashlib.sha256).digest()
    return 1 + (int.from_bytes(digest, "big") % 23)


def _irt_vec(difficulty: float) -> np.ndarray:
    b = difficulty - 3.0
    return np.array(
        [1.0 / (1.0 + math.exp(-(theta - b))) for theta in THETAS],
        dtype=np.float64,
    )


def _generate_version_papers(
    pool: list[dict],
    bank_by_id: dict[int, dict],
    p_vecs: dict[int, np.ndarray],
    epoch: int,
    version: int,
    rng: random.Random,
) -> tuple[dict[int, list[int]], int]:
    """Select and IRT-balance 500 papers for one version (1 or 2)."""
    # Organize questions by (topic, bucket)
    buckets: dict[tuple[str, str], list[int]] = {}
    for topic in seeder.TOPICS:
        for b_name in ("easy", "medium", "hard"):
            buckets[(topic, b_name)] = []
    for q in pool:
        buckets[(q["topic"], q["bucket"])].append(q["id"])

    quotas = (("hard", 2), ("medium", 4), ("easy", 3))
    usage: Counter[int] = Counter()
    paper_qids: dict[int, list[int]] = {}
    paper_sets: dict[int, set[int]] = {}
    setter_counts: dict[int, Counter[int]] = {}
    seen_sets: set[frozenset[int]] = set()

    topics_order = list(seeder.TOPICS)

    for p_idx in range(500):
        rng.shuffle(topics_order)
        chosen: list[int] = []
        chosen_set: set[int] = set()
        s_cnt: Counter[int] = Counter()

        for topic in topics_order:
            for b_name, quota in quotas:
                cands = [
                    qid
                    for qid in buckets[(topic, b_name)]
                    if qid not in chosen_set and s_cnt[bank_by_id[qid]["setter"]] < 6
                ]
                # Least-used first, randomized tie-break
                cands.sort(key=lambda qid: (usage[qid], rng.random()))
                picked: list[int] = []
                for qid in cands:
                    s_id = bank_by_id[qid]["setter"]
                    if s_cnt[s_id] >= 6:
                        continue
                    picked.append(qid)
                    chosen.append(qid)
                    chosen_set.add(qid)
                    s_cnt[s_id] += 1
                    usage[qid] += 1
                    if len(picked) == quota:
                        break
                if len(picked) < quota:
                    raise ConstraintError(
                        f"Insufficient candidates in ({topic}, {b_name}) for v{version} paper {p_idx + 1}",
                        {"version": version, "paper": p_idx + 1, "topic": topic, "bucket": b_name},
                    )

        fset = frozenset(chosen_set)
        # Ensure uniqueness across 500 papers
        if fset in seen_sets:
            swapped = False
            for i, old_qid in enumerate(chosen):
                oq = bank_by_id[old_qid]
                for alt_qid in buckets[(oq["topic"], oq["bucket"])]:
                    if alt_qid in chosen_set:
                        continue
                    alt_setter = bank_by_id[alt_qid]["setter"]
                    if alt_setter != oq["setter"] and s_cnt[alt_setter] >= 6:
                        continue
                    cand_set = (chosen_set - {old_qid}) | {alt_qid}
                    if frozenset(cand_set) not in seen_sets:
                        chosen[i] = alt_qid
                        chosen_set = cand_set
                        s_cnt[oq["setter"]] -= 1
                        s_cnt[alt_setter] += 1
                        usage[old_qid] -= 1
                        usage[alt_qid] += 1
                        fset = frozenset(cand_set)
                        swapped = True
                        break
                if swapped:
                    break
            if not swapped:
                raise ConstraintError(
                    f"Duplicate question set could not be resolved for v{version} paper {p_idx + 1}",
                    {"version": version, "paper": p_idx + 1},
                )

        seen_sets.add(fset)
        paper_qids[p_idx] = chosen
        paper_sets[p_idx] = chosen_set
        setter_counts[p_idx] = s_cnt

    # Build 500x3 score matrix
    S = np.zeros((500, 3), dtype=np.float64)
    for p_idx in range(500):
        S[p_idx] = sum(p_vecs[qid] for qid in paper_qids[p_idx])

    # Index positions per paper by (topic, bucket) for O(1) swap lookup
    setter_total: Counter[int] = Counter()
    for p_idx in range(500):
        for s_id, cnt in setter_counts[p_idx].items():
            setter_total[s_id] += cnt

    paper_tb_indices: list[dict[tuple[str, str], list[int]]] = []
    for p_idx in range(500):
        tb_map: dict[tuple[str, str], list[int]] = {}
        for pos, qid in enumerate(paper_qids[p_idx]):
            q = bank_by_id[qid]
            tb_map.setdefault((q["topic"], q["bucket"]), []).append(pos)
        paper_tb_indices.append(tb_map)

    swaps_per_paper = [0] * 500
    total_swaps = 0
    target_spread = 0.48
    max_iters = 15000

    for _ in range(max_iters):
        mins = S.min(axis=0)
        maxs = S.max(axis=0)
        spreads = maxs - mins
        if np.all(spreads <= target_spread):
            break

        worst_t = int(np.argmax(spreads))
        # Candidate high and low papers on worst theta
        hi_order = np.argsort(-S[:, worst_t])[:5]
        lo_order = np.argsort(S[:, worst_t])[:5]

        best_move: tuple[Any, ...] | None = None
        best_gain = 0.0

        # Try pairwise swaps between top high papers and bottom low papers
        for p_hi in hi_order:
            p_hi = int(p_hi)
            if swaps_per_paper[p_hi] >= 200:
                continue
            for p_lo in lo_order:
                p_lo = int(p_lo)
                if p_hi == p_lo or swaps_per_paper[p_lo] >= 200:
                    continue

                cur_pair_err = float(
                    np.sum((S[p_hi] - S.mean(axis=0)) ** 2 + (S[p_lo] - S.mean(axis=0)) ** 2)
                )
                mean_vec = S.mean(axis=0)

                for tb_key, pos_hi_list in paper_tb_indices[p_hi].items():
                    pos_lo_list = paper_tb_indices[p_lo][tb_key]
                    for pos_hi in pos_hi_list:
                        qid_hi = paper_qids[p_hi][pos_hi]
                        if qid_hi in paper_sets[p_lo]:
                            continue
                        s_hi_old = bank_by_id[qid_hi]["setter"]
                        for pos_lo in pos_lo_list:
                            qid_lo = paper_qids[p_lo][pos_lo]
                            if qid_lo in paper_sets[p_hi]:
                                continue
                            s_lo_old = bank_by_id[qid_lo]["setter"]

                            # Check setter cap <= 6 on both papers after swap
                            if s_hi_old != s_lo_old:
                                if setter_counts[p_hi][s_lo_old] >= 6:
                                    continue
                                if setter_counts[p_lo][s_hi_old] >= 6:
                                    continue

                            delta = p_vecs[qid_lo] - p_vecs[qid_hi]
                            # Must reduce excess on worst_t
                            if delta[worst_t] >= -1e-6:
                                continue

                            new_hi = S[p_hi] + delta
                            new_lo = S[p_lo] - delta
                            new_pair_err = float(
                                np.sum((new_hi - mean_vec) ** 2 + (new_lo - mean_vec) ** 2)
                            )
                            gain = cur_pair_err - new_pair_err
                            if gain > best_gain:
                                # Verify uniqueness
                                cand_hi = (paper_sets[p_hi] - {qid_hi}) | {qid_lo}
                                cand_lo = (paper_sets[p_lo] - {qid_lo}) | {qid_hi}
                                if frozenset(cand_hi) in seen_sets or frozenset(cand_lo) in seen_sets:
                                    continue
                                best_gain = gain
                                best_move = ("pair", p_hi, p_lo, pos_hi, pos_lo, qid_hi, qid_lo, delta)
                if best_move is not None:
                    break
            if best_move is not None:
                break

        if best_move is not None:
            _, p_hi, p_lo, pos_hi, pos_lo, qid_hi, qid_lo, delta = best_move
            seen_sets.remove(frozenset(paper_sets[p_hi]))
            seen_sets.remove(frozenset(paper_sets[p_lo]))

            paper_qids[p_hi][pos_hi] = qid_lo
            paper_qids[p_lo][pos_lo] = qid_hi
            paper_sets[p_hi].remove(qid_hi)
            paper_sets[p_hi].add(qid_lo)
            paper_sets[p_lo].remove(qid_lo)
            paper_sets[p_lo].add(qid_hi)

            s_hi_old = bank_by_id[qid_hi]["setter"]
            s_lo_old = bank_by_id[qid_lo]["setter"]
            setter_counts[p_hi][s_hi_old] -= 1
            setter_counts[p_hi][s_lo_old] += 1
            setter_counts[p_lo][s_lo_old] -= 1
            setter_counts[p_lo][s_hi_old] += 1

            seen_sets.add(frozenset(paper_sets[p_hi]))
            seen_sets.add(frozenset(paper_sets[p_lo]))

            S[p_hi] += delta
            S[p_lo] -= delta
            swaps_per_paper[p_hi] += 1
            swaps_per_paper[p_lo] += 1
            total_swaps += 2
            continue

        # Fallback: single-paper bank swap for worst extreme paper
        mean_vec = S.mean(axis=0)
        made_single = False
        for p_target in (int(hi_order[0]), int(lo_order[0])):
            if swaps_per_paper[p_target] >= 200:
                continue
            cur_err = float(np.sum((S[p_target] - mean_vec) ** 2))
            best_s_move = None
            best_s_gain = 0.0
            for tb_key, pos_list in paper_tb_indices[p_target].items():
                for pos in pos_list:
                    qid_out = paper_qids[p_target][pos]
                    s_out = bank_by_id[qid_out]["setter"]
                    for qid_in in buckets[tb_key]:
                        if qid_in in paper_sets[p_target]:
                            continue
                        s_in = bank_by_id[qid_in]["setter"]
                        if s_in != s_out:
                            if setter_counts[p_target][s_in] >= 6 or setter_total[s_out] <= 1:
                                continue
                        delta = p_vecs[qid_in] - p_vecs[qid_out]
                        new_err = float(np.sum((S[p_target] + delta - mean_vec) ** 2))
                        gain = cur_err - new_err
                        if gain > best_s_gain:
                            cand_set = (paper_sets[p_target] - {qid_out}) | {qid_in}
                            if frozenset(cand_set) in seen_sets:
                                continue
                            best_s_gain = gain
                            best_s_move = (pos, qid_out, qid_in, delta)
            if best_s_move is not None:
                pos, qid_out, qid_in, delta = best_s_move
                seen_sets.remove(frozenset(paper_sets[p_target]))
                paper_qids[p_target][pos] = qid_in
                paper_sets[p_target].remove(qid_out)
                paper_sets[p_target].add(qid_in)
                s_out_swap = bank_by_id[qid_out]["setter"]
                s_in_swap = bank_by_id[qid_in]["setter"]
                setter_counts[p_target][s_out_swap] -= 1
                setter_counts[p_target][s_in_swap] += 1
                setter_total[s_out_swap] -= 1
                setter_total[s_in_swap] += 1
                seen_sets.add(frozenset(paper_sets[p_target]))
                S[p_target] += delta
                swaps_per_paper[p_target] += 1
                total_swaps += 1
                made_single = True
                break

        if not made_single:
            break

    final_spreads = S.max(axis=0) - S.min(axis=0)
    if np.any(final_spreads > 0.5):
        raise ConstraintError(
            f"IRT spread <= 0.5 not achieved for v{version}: spreads={final_spreads.tolist()}",
            {
                "version": version,
                "spreads": {str(int(t)): float(sp) for t, sp in zip(THETAS, final_spreads)},
                "total_swaps": total_swaps,
                "max_swaps_paper": max(swaps_per_paper),
            },
        )

    return paper_qids, total_swaps


def validate_all(
    bank: list[dict],
    papers: dict[tuple[int, int], list[tuple[int, int]]],
    epoch: int,
    watermark_key: bytes | str,
) -> dict[str, Any]:
    """Independently verify every hard constraint across all 3,000 questions and 1,000 papers."""
    if len(bank) != 3000:
        raise ConstraintError(f"Expected 3000 bank questions, got {len(bank)}", {"count": len(bank)})

    bank_by_id = {q["id"]: q for q in bank}
    if len(bank_by_id) != 3000:
        raise ConstraintError("Duplicate question IDs found in bank", {"unique_ids": len(bank_by_id)})

    bank_setter_counts: Counter[int] = Counter()
    valid_topics = set(seeder.TOPICS)
    for q in bank:
        s_id = int(q["setter"])
        if not (1 <= s_id <= 40):
            raise ConstraintError(f"Invalid setter ID {s_id} on q_id={q['id']}", {"q_id": q["id"], "setter": s_id})
        if q.get("topic") not in valid_topics or q.get("bucket") not in ("easy", "medium", "hard"):
            raise ConstraintError(f"Invalid topic/bucket metadata on q_id={q['id']}", {"q_id": q["id"]})
        opts = q.get("options") or []
        c_idx = int(q.get("correct_idx", -1))
        if len(opts) != 4 or not (0 <= c_idx < 4):
            raise ConstraintError(f"Invalid options or answer key on q_id={q['id']}", {"q_id": q["id"]})
        bank_setter_counts[s_id] += 1

    if len(bank_setter_counts) != 40 or any(bank_setter_counts[s] != 75 for s in range(1, 41)):
        raise ConstraintError(
            "Expected 40 setters with 75 questions each",
            {"setter_counts": dict(bank_setter_counts)},
        )

    p_vecs = {q["id"]: _irt_vec(q["difficulty"]) for q in bank}

    if len(papers) != 1000:
        raise ConstraintError(f"Expected 1000 papers, got {len(papers)}", {"count": len(papers)})

    max_setter_seen = 0
    groups_disjoint = True
    unique_sets = True
    total_assignments = 0
    papers_passing = 0
    papers_failing = 0
    version_scores: dict[str, list[np.ndarray]] = {"1": [], "2": []}
    setter_max_by_ver: dict[str, Counter[int]] = {"1": Counter(), "2": Counter()}
    setter_total_by_ver: dict[str, Counter[int]] = {"1": Counter(), "2": Counter()}
    setter_papers_by_ver: dict[str, Counter[int]] = {"1": Counter(), "2": Counter()}

    for v in (1, 2):
        expected_group = "A" if v == 1 else "B"
        seen_sets: set[frozenset[int]] = set()
        for c in range(1, 501):
            items = papers.get((c, v))
            if items is None or len(items) != 90:
                raise ConstraintError(
                    f"Paper ({c}, {v}) missing or wrong length",
                    {"center": c, "version": v, "len": 0 if items is None else len(items)},
                )

            qids = [qid for qid, _ in items]
            qset = frozenset(qids)
            if len(qset) != 90:
                raise ConstraintError(f"Duplicate question inside paper ({c}, {v})", {"center": c, "version": v})
            if qset in seen_sets:
                unique_sets = False
                raise ConstraintError(f"Duplicate question set on v{v} center {c}", {"center": c, "version": v})
            seen_sets.add(qset)

            tb_counts: Counter[tuple[str, str]] = Counter()
            s_counts: Counter[int] = Counter()
            score_vec = np.zeros(3, dtype=np.float64)

            for qid, perm_idx in items:
                q = bank_by_id[qid]
                if q["group"] != expected_group:
                    groups_disjoint = False
                    raise ConstraintError(
                        f"Group mismatch on ({c}, {v}): q_id={qid} is group {q['group']}",
                        {"center": c, "version": v, "q_id": qid},
                    )
                expected_perm = watermark_perm(watermark_key, epoch, c, v, qid, q["permutable"])
                if perm_idx != expected_perm:
                    raise ConstraintError(
                        f"Watermark mismatch on ({c}, {v}) q_id={qid}",
                        {"center": c, "version": v, "q_id": qid},
                    )
                if q["permutable"] and perm_idx == 0:
                    raise ConstraintError(
                        f"Canonical perm 0 assigned to permutable q_id={qid}",
                        {"center": c, "version": v, "q_id": qid},
                    )
                tb_counts[(q["topic"], q["bucket"])] += 1
                s_counts[q["setter"]] += 1
                score_vec += p_vecs[qid]

            total_assignments += len(items)

            for topic in seeder.TOPICS:
                if (
                    tb_counts[(topic, "easy")] != 3
                    or tb_counts[(topic, "medium")] != 4
                    or tb_counts[(topic, "hard")] != 2
                ):
                    raise ConstraintError(
                        f"Topic/difficulty quota failed on ({c}, {v}) {topic}",
                        {"center": c, "version": v, "topic": topic},
                    )

            paper_max_s = max(s_counts.values())
            if paper_max_s > 6:
                raise ConstraintError(
                    f"Setter cap > 6 on ({c}, {v}): {paper_max_s}",
                    {"center": c, "version": v, "max_setter": paper_max_s},
                )
            if paper_max_s > max_setter_seen:
                max_setter_seen = paper_max_s

            for setter_id, cnt in s_counts.items():
                setter_total_by_ver[str(v)][setter_id] += cnt
                setter_papers_by_ver[str(v)][setter_id] += 1
                if cnt > setter_max_by_ver[str(v)][setter_id]:
                    setter_max_by_ver[str(v)][setter_id] = cnt

            papers_passing += 1
            version_scores[str(v)].append(score_vec)

    if total_assignments != 90000:
        raise ConstraintError(f"Expected 90000 question assignments, got {total_assignments}", {"total": total_assignments})

    all_spreads: list[float] = []
    theta_summary: dict[str, dict[str, dict[str, float]]] = {}
    for v_str in ("1", "2"):
        mat = np.vstack(version_scores[v_str])
        t_dict: dict[str, dict[str, float]] = {}
        for col, t_val in enumerate(THETAS):
            t_min = float(mat[:, col].min())
            t_max = float(mat[:, col].max())
            t_mean = float(mat[:, col].mean())
            spread = t_max - t_min
            if spread > 0.5:
                raise ConstraintError(
                    f"IRT spread > 0.5 on v{v_str} theta={t_val}: {spread:.4f}",
                    {"version": v_str, "theta": t_val, "spread": spread},
                )
            all_spreads.append(spread)
            t_dict[str(int(t_val))] = {
                "min": round(t_min, 4),
                "max": round(t_max, 4),
                "mean": round(t_mean, 4),
                "spread": round(spread, 4),
            }
        theta_summary[v_str] = t_dict

    setter_all: list[dict[str, Any]] = []
    missing_setters: list[int] = []
    for s in range(1, 41):
        v1_tot = int(setter_total_by_ver["1"].get(s, 0))
        v2_tot = int(setter_total_by_ver["2"].get(s, 0))
        tot = v1_tot + v2_tot
        v1_p = int(setter_papers_by_ver["1"].get(s, 0))
        v2_p = int(setter_papers_by_ver["2"].get(s, 0))
        p_in = v1_p + v2_p
        v1_mx = int(setter_max_by_ver["1"].get(s, 0))
        v2_mx = int(setter_max_by_ver["2"].get(s, 0))
        mx = max(v1_mx, v2_mx)
        if tot == 0:
            missing_setters.append(s)
        status = "OVER_CAP" if mx > 6 else ("ZERO" if tot == 0 else "OK")
        setter_all.append(
            {
                "setter": s,
                "group": "A" if s <= 20 else "B",
                "bank_questions": int(bank_setter_counts.get(s, 0)),
                "v1_contributions": v1_tot,
                "v2_contributions": v2_tot,
                "total_contributions": tot,
                "v1_papers": v1_p,
                "v2_papers": v2_p,
                "papers_represented_in": p_in,
                "v1_max_in_paper": v1_mx,
                "v2_max_in_paper": v2_mx,
                "max_in_any_paper": mx,
                "status": status,
            }
        )

    if missing_setters:
        raise ConstraintError(
            f"Setter(s) disappeared from paper collection: {missing_setters}",
            {"missing_setters": missing_setters},
        )

    setter_exposure = {
        "1": [
            {
                "setter": item["setter"],
                "max_in_any_paper": item["v1_max_in_paper"],
                "total_contributions": item["v1_contributions"],
                "papers_represented_in": item["v1_papers"],
                "bank_questions": item["bank_questions"],
            }
            for item in setter_all
            if item["setter"] <= 20
        ],
        "2": [
            {
                "setter": item["setter"],
                "max_in_any_paper": item["v2_max_in_paper"],
                "total_contributions": item["v2_contributions"],
                "papers_represented_in": item["v2_papers"],
                "bank_questions": item["bank_questions"],
            }
            for item in setter_all
            if item["setter"] >= 21
        ],
        "all": setter_all,
    }

    calculated_at = _dt.datetime.now(_dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    validation = {
        "papers_validated": 1000,
        "papers_passing": papers_passing,
        "papers_failing": papers_failing,
        "bank_questions_validated": len(bank),
        "total_assignments": total_assignments,
        "contributing_setters": 40 - len(missing_setters),
        "missing_setters": missing_setters,
        "max_observed_spread": round(max(all_spreads), 4),
        "avg_observed_spread": round(sum(all_spreads) / len(all_spreads), 4),
        "target_spread": 0.5,
        "dataset_version": epoch,
        "calculated_at": calculated_at,
        "empirical_student_data": False,
    }

    setter_summary = {
        "total_setters": 40,
        "contributing_setters": 40 - len(missing_setters),
        "bank_questions_total": len(bank),
        "total_assignments": total_assignments,
        "target_per_setter": 2250.0,
        "min_contributions": min(item["total_contributions"] for item in setter_all),
        "max_contributions": max(item["total_contributions"] for item in setter_all),
        "zero_contribution_setters": missing_setters,
        "max_in_any_paper": max_setter_seen,
    }

    return {
        "theta_summary": theta_summary,
        "max_per_setter_seen": max_setter_seen,
        "unique_sets": unique_sets,
        "groups_disjoint": groups_disjoint,
        "setter_exposure": setter_exposure,
        "setter_summary": setter_summary,
        "validation": validation,
        "calculated_at": calculated_at,
    }


def irt_sensitivity(
    bank: list[dict],
    papers: dict[tuple[int, int], list[tuple[int, int]]],
    runs: int = 20,
    seed: int = 1,
) -> dict[str, Any]:
    """Perturb every question b by Uniform(-0.5, +0.5) over `runs` trials; report worst spread per theta."""
    max_qid = max(int(q["id"]) for q in bank)
    b_base = np.zeros(max_qid + 1, dtype=np.float64)
    for q in bank:
        b_base[int(q["id"])] = float(q["difficulty"]) - 3.0

    # Build 500x90 q_id index matrices for v1 and v2
    idx_v1 = np.array([[qid for qid, _ in papers[(c, 1)]] for c in range(1, 501)], dtype=np.int64)
    idx_v2 = np.array([[qid for qid, _ in papers[(c, 2)]] for c in range(1, 501)], dtype=np.int64)

    rng = np.random.default_rng(seed)
    worst = {"-1": 0.0, "0": 0.0, "1": 0.0}

    for _ in range(runs):
        b_noisy = b_base + rng.uniform(-0.5, 0.5, size=b_base.shape)
        for theta in THETAS:
            t_key = str(int(theta))
            for idx_mat in (idx_v1, idx_v2):
                scores = (1.0 / (1.0 + np.exp(-(theta - b_noisy[idx_mat])))).sum(axis=1)
                spread = float(scores.max() - scores.min())
                if spread > worst[t_key]:
                    worst[t_key] = spread

    return {
        "worst": {k: round(v, 4) for k, v in worst.items()},
        "runs": runs,
        "mode": "MONTE_CARLO_SIMULATION",
        "empirical": False,
        "perturbation": "Uniform(-0.5, +0.5) difficulty noise",
    }


def generate_papers(
    bank: list[dict],
    epoch: int,
    watermark_key: bytes | str,
) -> tuple[dict[tuple[int, int], list[tuple[int, int]]], dict[str, Any]]:
    """Generate all 1,000 watermarked papers (500 centers x 2 versions) and fairness report."""
    bank_by_id = {q["id"]: q for q in bank}
    p_vecs = {q["id"]: _irt_vec(q["difficulty"]) for q in bank}
    wk = _wk_bytes(watermark_key)

    papers: dict[tuple[int, int], list[tuple[int, int]]] = {}
    swaps_by_ver: dict[str, int] = {}

    for v in (1, 2):
        group = "A" if v == 1 else "B"
        pool = [q for q in bank if q["group"] == group]
        rng_seed = int.from_bytes(
            hashlib.sha256(f"ghost-paper-gen-{epoch}-{v}".encode()).digest()[:8],
            "big",
        )
        rng = random.Random(rng_seed)
        raw_qids, swaps_used = _generate_version_papers(pool, bank_by_id, p_vecs, epoch, v, rng)
        swaps_by_ver[str(v)] = swaps_used

        for p_idx in range(500):
            c = p_idx + 1
            qids = list(raw_qids[p_idx])
            order_seed = int.from_bytes(
                hashlib.sha256(struct.pack(">IHB", epoch, c, v)).digest()[:8],
                "big",
            )
            random.Random(order_seed).shuffle(qids)
            papers[(c, v)] = [
                (qid, watermark_perm(wk, epoch, c, v, qid, bank_by_id[qid]["permutable"]))
                for qid in qids
            ]

    val = validate_all(bank, papers, epoch, wk)
    sensitivity = irt_sensitivity(bank, papers, runs=20, seed=epoch)

    fairness_report = {
        "epoch": epoch,
        "versions": {
            "1": {
                "theta": val["theta_summary"]["1"],
                "swaps_used": swaps_by_ver["1"],
            },
            "2": {
                "theta": val["theta_summary"]["2"],
                "swaps_used": swaps_by_ver["2"],
            },
        },
        "constraints": {
            "papers": 1000,
            "questions_per_paper": 90,
            "per_topic": 9,
            "max_per_setter_seen": val["max_per_setter_seen"],
            "unique_sets": val["unique_sets"],
            "groups_disjoint": val["groups_disjoint"],
        },
        "setter_exposure": val["setter_exposure"],
        "setter_summary": val["setter_summary"],
        "validation": val["validation"],
        "sensitivity": sensitivity,
        "calculated_at": val["calculated_at"],
    }
    return papers, fairness_report


def render_paper_json(
    bank_by_id: dict[int, dict],
    epoch: int,
    c: int,
    v: int,
    items: list[tuple[int, int]],
) -> bytes:
    """Render the plaintext paper JSON bytes (no answer keys) per CONTRACT §8."""
    questions = []
    for pos, (qid, perm_idx) in enumerate(items, start=1):
        q = bank_by_id[qid]
        perm = PERMS[perm_idx]
        displayed_opts = [q["options"][i] for i in perm]
        questions.append(
            {
                "pos": pos,
                "q_id": qid,
                "topic": q["topic"],
                "text": q["text"],
                "options": displayed_opts,
            }
        )
    obj = {
        "epoch": epoch,
        "center": c,
        "version": v,
        "questions": questions,
    }
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def answer_key(bank_by_id: dict[int, dict], items: list[tuple[int, int]]) -> list[int]:
    """Remap canonical correct_idx through each question's watermark permutation."""
    return [
        PERMS[perm_idx].index(bank_by_id[qid]["correct_idx"])
        for qid, perm_idx in items
    ]
