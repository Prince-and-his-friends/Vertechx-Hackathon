"""Analytical engine for Teacher-vs-Computational difficulty and complete 499,500-pair paper similarity."""

from __future__ import annotations

import datetime as _dt
import json
import sqlite3
import threading
import time
from typing import Any

import numpy as np

from backend import database as db

_PROGRESS_LOCK = threading.Lock()
_SIM_PROGRESS: dict[str, Any] = {
    "epoch": None,
    "status": "IDLE",
    "processed": 0,
    "total": 499500,
    "percent": 0.0,
    "batches": [],
    "duration_ms": 0.0,
    "error": None,
}

BUCKET_TO_RATING: dict[str, int] = {"easy": 1, "medium": 2, "hard": 3}
RATING_LABELS: dict[int, str] = {1: "Easy", 2: "Medium", 3: "Hard"}

TOPIC_TO_IDX: dict[str, int] = {
    "Network Security": 0,
    "Applied Cryptography": 1,
    "Operating Systems": 2,
    "Database Internals": 3,
    "Web Application Security": 4,
    "Distributed Systems": 5,
    "Cloud Infrastructure": 6,
    "Software Engineering": 7,
    "Computer Architecture": 8,
    "Incident Response": 9,
}

TOPICS_LIST: list[str] = [k for k, _ in sorted(TOPIC_TO_IDX.items(), key=lambda kv: kv[1])]


def _utc_now_iso() -> str:
    return _dt.datetime.now(_dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def calibrate_system_score(d_system: float) -> float:
    """Linearly map raw 1..5 computational score onto the 1..3 rating scale."""
    return 1.0 + 0.5 * (float(d_system) - 1.0)


def _rank_average(values: np.ndarray) -> np.ndarray:
    """Compute 1-based average ranks with tie handling using pure NumPy."""
    n = len(values)
    order = np.argsort(values, kind="mergesort")
    sorted_v = values[order]
    ranks = np.empty(n, dtype=np.float64)
    i = 0
    while i < n:
        j = i + 1
        while j < n and sorted_v[j] == sorted_v[i]:
            j += 1
        avg_rank = 0.5 * ((i + 1) + j)
        ranks[order[i:j]] = avg_rank
        i = j
    return ranks


def _pearson(a: np.ndarray, b: np.ndarray) -> float:
    a0 = a - np.mean(a)
    b0 = b - np.mean(b)
    denom = float(np.sqrt(np.sum(a0 * a0) * np.sum(b0 * b0)))
    if denom <= 1e-12:
        return 0.0
    return float(np.sum(a0 * b0) / denom)


def _spearman(a: np.ndarray, b: np.ndarray) -> float:
    return _pearson(_rank_average(a), _rank_average(b))


def get_progress() -> dict[str, Any]:
    """Return thread-safe snapshot of pairwise comparison progress."""
    with _PROGRESS_LOCK:
        return {
            "epoch": _SIM_PROGRESS["epoch"],
            "status": _SIM_PROGRESS["status"],
            "processed": int(_SIM_PROGRESS["processed"]),
            "total": int(_SIM_PROGRESS["total"]),
            "percent": float(_SIM_PROGRESS["percent"]),
            "batches": list(_SIM_PROGRESS["batches"]),
            "duration_ms": float(_SIM_PROGRESS["duration_ms"]),
            "error": _SIM_PROGRESS["error"],
        }


def _set_progress(
    *,
    epoch: int | None,
    status: str,
    processed: int,
    total: int = 499500,
    batches: list[dict[str, Any]] | None = None,
    duration_ms: float = 0.0,
    error: str | None = None,
) -> None:
    with _PROGRESS_LOCK:
        _SIM_PROGRESS["epoch"] = epoch
        _SIM_PROGRESS["status"] = status
        _SIM_PROGRESS["processed"] = int(processed)
        _SIM_PROGRESS["total"] = int(total)
        _SIM_PROGRESS["percent"] = round((processed / total) * 100.0, 2) if total > 0 else 0.0
        if batches is not None:
            _SIM_PROGRESS["batches"] = batches
        _SIM_PROGRESS["duration_ms"] = round(float(duration_ms), 2)
        _SIM_PROGRESS["error"] = error


def compute_difficulty_analytics(
    questions: list[dict[str, Any]],
    epoch: int,
    calculated_at: str | None = None,
) -> dict[str, Any]:
    """Compare Teacher-assigned ratings (1/2/3) vs calibrated computational estimates across all 3,000 questions."""
    calc_ts = calculated_at or _utc_now_iso()
    ordered = sorted(questions, key=lambda q: int(q["id"]))
    n = len(ordered)
    if n == 0 or not all("d_system" in q and "bucket" in q for q in ordered):
        return {
            "epoch": epoch,
            "available": False,
            "reason": "Question difficulty metadata unavailable for this dataset.",
            "calculated_at": calc_ts,
        }

    tr = np.array(
        [BUCKET_TO_RATING.get(str(q["bucket"]).lower(), 2) for q in ordered],
        dtype=np.float64,
    )
    ds = np.array([float(q["d_setter"]) for q in ordered], dtype=np.float64)
    dc = np.array([float(q["d_system"]) for q in ordered], dtype=np.float64)
    cal = 1.0 + 0.5 * (dc - 1.0)

    # Quantile-calibrated boundaries aligned with the bank's empirical tertile split (1000/1340/660)
    t_easy_count = int(np.sum(tr == 1))
    t_med_count = int(np.sum(tr == 2))
    t_hard_count = int(np.sum(tr == 3))
    q_low = float(np.quantile(cal, t_easy_count / n))
    q_high = float(np.quantile(cal, (t_easy_count + t_med_count) / n))
    pred = np.where(cal <= q_low, 1, np.where(cal <= q_high, 2, 3))

    diff = cal - tr
    abs_diff = np.abs(diff)
    raw_abs_diff = np.abs(ds - dc)

    matches = pred == tr.astype(np.int64)
    matching_count = int(np.sum(matches))
    mismatching_count = int(n - matching_count)
    agreement_rate = round((matching_count / n) * 100.0, 2)

    review_mask = (abs_diff >= 0.75) | (np.abs(pred - tr.astype(np.int64)) >= 2) | (raw_abs_diff >= 1.5)
    manual_review_count = int(np.sum(review_mask))

    mae = round(float(np.mean(abs_diff)), 4)
    rmse = round(float(np.sqrt(np.mean(diff * diff))), 4)
    pearson_r = round(_pearson(tr, cal), 4)
    spearman_rho = round(_spearman(tr, cal), 4)
    raw_pearson = round(_pearson(ds, dc), 4)
    raw_spearman = round(_spearman(ds, dc), 4)

    # Build 3 x 8 3D surface grid (Teacher category [1,2,3] x calibrated bin in [1.0..3.0] -> count Z)
    n_bins = 8
    bin_edges = np.linspace(1.0, 3.0, n_bins + 1)
    bin_labels = [f"{bin_edges[b]:.2f}-{bin_edges[b + 1]:.2f}" for b in range(n_bins)]
    grid_counts = [[0 for _ in range(n_bins)] for _ in range(3)]
    grid_flagged = [[0 for _ in range(n_bins)] for _ in range(3)]

    compact_points: list[list[Any]] = []
    discrepancies: list[dict[str, Any]] = []

    for idx, q in enumerate(ordered):
        qid = int(q["id"])
        setter = int(q["setter"])
        topic = str(q["topic"])
        topic_idx = TOPIC_TO_IDX.get(topic, 0)
        t_val = int(tr[idx])
        c_raw = round(float(dc[idx]), 4)
        c_cal = round(float(cal[idx]), 4)
        p_val = int(pred[idx])
        d_signed = round(float(diff[idx]), 4)
        d_abs = round(float(abs_diff[idx]), 4)
        needs_rev = bool(review_mask[idx])

        b_idx = int(np.searchsorted(bin_edges[1:-1], c_cal, side="right"))
        b_idx = max(0, min(n_bins - 1, b_idx))
        grid_counts[t_val - 1][b_idx] += 1
        if needs_rev:
            grid_flagged[t_val - 1][b_idx] += 1

        compact_points.append([qid, setter, t_val, round(float(ds[idx]), 3), c_raw, c_cal, p_val, d_abs, 1 if needs_rev else 0, topic_idx])

        if needs_rev or p_val != t_val:
            status_lbl = "MANUAL_REVIEW" if needs_rev else "MINOR_DRIFT"
        else:
            status_lbl = "ALIGNED"

        discrepancies.append(
            {
                "q_id": qid,
                "setter": setter,
                "topic": topic,
                "teacher_rating": t_val,
                "teacher_label": RATING_LABELS[t_val],
                "d_setter": round(float(ds[idx]), 3),
                "computed_score": c_raw,
                "calibrated_score": c_cal,
                "predicted_rating": p_val,
                "predicted_label": RATING_LABELS[p_val],
                "difference": d_signed,
                "abs_diff": d_abs,
                "status": status_lbl,
                "requires_review": needs_rev,
            }
        )

    # Sort discrepancy table by manual review first, then largest calibrated divergence
    discrepancies.sort(key=lambda r: (0 if r["requires_review"] else 1, -r["abs_diff"], r["q_id"]))

    return {
        "epoch": epoch,
        "available": True,
        "empirical_student_data": False,
        "score_type": "COMPUTATIONAL_ESTIMATE",
        "calculated_at": calc_ts,
        "calibration": {
            "formula": "C_cal = 1.0 + 0.5 * (d_system - 1.0)",
            "raw_scale": [1.0, 5.0],
            "calibrated_scale": [1.0, 3.0],
            "cutoff_easy_max": round(q_low, 4),
            "cutoff_medium_max": round(q_high, 4),
            "source_note": (
                "d_system is a synthetic computational difficulty estimate generated during bank seeding; "
                "TF-IDF in seeder.py/forensics.py measures textual distinctiveness/leak similarity and does not measure academic difficulty. "
                "No empirical student-response dataset exists."
            ),
        },
        "metrics": {
            "total_questions": n,
            "agreement_rate": agreement_rate,
            "mae": mae,
            "rmse": rmse,
            "pearson_r": pearson_r,
            "spearman_rho": spearman_rho,
            "raw_pearson_r": raw_pearson,
            "raw_spearman_rho": raw_spearman,
            "matching_count": matching_count,
            "mismatching_count": mismatching_count,
            "manual_review_count": manual_review_count,
            "distribution": {
                "teacher": {"easy": t_easy_count, "medium": t_med_count, "hard": t_hard_count},
                "computed": {
                    "easy": int(np.sum(pred == 1)),
                    "medium": int(np.sum(pred == 2)),
                    "hard": int(np.sum(pred == 3)),
                },
            },
        },
        "topics": TOPICS_LIST,
        "grid": {
            "teacher_labels": ["Easy (1)", "Medium (2)", "Hard (3)"],
            "bin_edges": [round(float(x), 3) for x in bin_edges],
            "bin_labels": bin_labels,
            "counts": grid_counts,
            "flagged": grid_flagged,
        },
        "points": compact_points,
        "discrepancies": discrepancies[:120],
        "flagged_total": manual_review_count,
    }


def compute_pairwise_similarity(
    paper_items: list[tuple[int, int, int, list[int]]],
    epoch: int,
    threshold_pct: float = 25.0,
    calculated_at: str | None = None,
) -> dict[str, Any]:
    """Compute all N*(N-1)/2 = 499,500 exact unique paper pair comparisons using batched binary matrix math."""
    t0 = time.perf_counter()
    calc_ts = calculated_at or _utc_now_iso()
    ordered = sorted(paper_items, key=lambda x: (int(x[2]), int(x[1])))  # (version, center)
    n_papers = len(ordered)
    expected_pairs = (n_papers * (n_papers - 1)) // 2

    if n_papers <= 1 or expected_pairs == 0:
        return {"epoch": epoch, "available": False, "calculated_at": calc_ts}

    max_qid = max(max(qids) for _, _, _, qids in ordered)
    q_size = max(3000, max_qid)
    M = np.zeros((n_papers, q_size), dtype=np.float32)
    labels: list[str] = []
    meta_cv: list[tuple[int, int]] = []
    for idx, (p_idx, center, ver, qids) in enumerate(ordered):
        labels.append(f"C{int(center):03d}-v{int(ver)}")
        meta_cv.append((int(center), int(ver)))
        for qid in qids:
            M[idx, int(qid) - 1] = 1.0

    _set_progress(epoch=epoch, status="RUNNING", processed=0, total=expected_pairs, batches=[])

    batch_size = 250
    processed = 0
    batches_log: list[dict[str, Any]] = []

    sum_j = 0.0
    sum_o = 0.0
    max_j = 0.0
    min_j = 100.0
    max_o = 0.0
    min_o = 100.0
    exceed_o = 0
    exceed_j = 0
    hist_shared = np.zeros(91, dtype=np.int64)

    # 50x50 block summary over all 1,000x1,000 papers (20 consecutive papers per block)
    block_dim = 20
    n_blocks = (n_papers + block_dim - 1) // block_dim
    blk_max_o = np.zeros((n_blocks, n_blocks), dtype=np.float32)
    blk_sum_o = np.zeros((n_blocks, n_blocks), dtype=np.float64)
    blk_max_j = np.zeros((n_blocks, n_blocks), dtype=np.float32)
    blk_cnt = np.zeros((n_blocks, n_blocks), dtype=np.int64)

    top_candidates: list[tuple[int, int, int]] = []

    MT = M.T
    for start in range(0, n_papers, batch_size):
        end = min(n_papers, start + batch_size)
        # Matrix multiply batch rows against remaining columns >= start
        block_shared = M[start:end] @ MT[:, start:]
        for local_i in range(end - start):
            gi = start + local_i
            bi = gi // block_dim
            # Strictly upper triangle j > gi -> slice offset in block_shared starts at (local_i + 1)
            row_vals = np.rint(block_shared[local_i, local_i + 1 :]).astype(np.int32)
            m_len = len(row_vals)
            if m_len == 0:
                continue

            j_indices = np.arange(gi + 1, n_papers, dtype=np.int32)
            shared_clipped = np.clip(row_vals, 0, 90)
            hist_shared += np.bincount(shared_clipped, minlength=91)

            ov_vec = (row_vals / 90.0) * 100.0
            jacc_vec = (row_vals / (180.0 - row_vals)) * 100.0

            sum_o += float(np.sum(ov_vec))
            sum_j += float(np.sum(jacc_vec))

            r_max_o = float(np.max(ov_vec))
            r_min_o = float(np.min(ov_vec))
            r_max_j = float(np.max(jacc_vec))
            r_min_j = float(np.min(jacc_vec))
            if r_max_o > max_o:
                max_o = r_max_o
            if r_min_o < min_o:
                min_o = r_min_o
            if r_max_j > max_j:
                max_j = r_max_j
            if r_min_j < min_j:
                min_j = r_min_j

            exceed_o += int(np.sum(ov_vec > threshold_pct))
            exceed_j += int(np.sum(jacc_vec > threshold_pct))

            # Update 50x50 blocks vectorized per block column
            bj_vec = j_indices // block_dim
            for bj in range(bi, n_blocks):
                mask = bj_vec == bj
                if not np.any(mask):
                    continue
                sub_o = ov_vec[mask]
                sub_j = jacc_vec[mask]
                blk_cnt[bi, bj] += int(len(sub_o))
                blk_sum_o[bi, bj] += float(np.sum(sub_o))
                cur_mo = float(np.max(sub_o))
                cur_mj = float(np.max(sub_j))
                if cur_mo > blk_max_o[bi, bj]:
                    blk_max_o[bi, bj] = cur_mo
                if cur_mj > blk_max_j[bi, bj]:
                    blk_max_j[bi, bj] = cur_mj

            # Collect high-overlap candidates cleanly per row without storing all 499,500 tuples
            row_max_shared = int(np.max(row_vals))
            if row_max_shared >= 11 or gi < 50:
                hi_pos = np.argsort(-row_vals)[:8]
                for p in hi_pos:
                    sh = int(row_vals[p])
                    if sh > 0 or len(top_candidates) < 200:
                        top_candidates.append((sh, gi, int(j_indices[p])))
                if len(top_candidates) > 1500:
                    top_candidates.sort(key=lambda t: (-t[0], t[1], t[2]))
                    top_candidates = top_candidates[:300]

            processed += m_len

        batches_log.append({"processed": processed, "total": expected_pairs})
        _set_progress(
            epoch=epoch,
            status="RUNNING",
            processed=processed,
            total=expected_pairs,
            batches=batches_log,
            duration_ms=(time.perf_counter() - t0) * 1000.0,
        )

    # Exact medians computed directly from the 91-bucket shared integer histogram!
    cum = np.cumsum(hist_shared)
    mid_lo = (expected_pairs - 1) // 2
    mid_hi = expected_pairs // 2
    med_s_lo = int(np.searchsorted(cum, mid_lo, side="right"))
    med_s_hi = int(np.searchsorted(cum, mid_hi, side="right"))
    med_shared = 0.5 * (med_s_lo + med_s_hi)
    median_overlap = round((med_shared / 90.0) * 100.0, 4)
    median_jaccard = round((med_shared / (180.0 - med_shared)) * 100.0, 4)

    # Sort unique top candidates
    seen_pairs: set[tuple[int, int]] = set()
    unique_top: list[tuple[int, int, int]] = []
    top_candidates.sort(key=lambda t: (-t[0], t[1], t[2]))
    for sh, i, j in top_candidates:
        if (i, j) not in seen_pairs:
            seen_pairs.add((i, j))
            unique_top.append((sh, i, j))
        if len(unique_top) >= 200:
            break

    def _pair_dict(sh: int, i: int, j: int) -> dict[str, Any]:
        ov = round((sh / 90.0) * 100.0, 2)
        ja = round((sh / (180.0 - sh)) * 100.0, 2)
        ca, va = meta_cv[i]
        cb, vb = meta_cv[j]
        return {
            "idx_a": int(i),
            "idx_b": int(j),
            "paper_a": labels[i],
            "paper_b": labels[j],
            "center_a": ca,
            "version_a": va,
            "center_b": cb,
            "version_b": vb,
            "shared_questions": int(sh),
            "jaccard_pct": ja,
            "overlap_pct": ov,
            "status": "EXCEEDS_25%" if ov > threshold_pct else "WITHIN_LIMIT",
        }

    top_20_pairs = [_pair_dict(*item) for item in unique_top[:20]]
    high_pairs = [_pair_dict(*item) for item in unique_top[:160]]

    matrix_blocks: list[dict[str, Any]] = []
    for bi in range(n_blocks):
        for bj in range(bi, n_blocks):
            cnt = int(blk_cnt[bi, bj])
            if cnt == 0:
                continue
            a_start = bi * block_dim + 1
            a_end = min(n_papers, (bi + 1) * block_dim)
            b_start = bj * block_dim + 1
            b_end = min(n_papers, (bj + 1) * block_dim)
            matrix_blocks.append(
                {
                    "bi": bi,
                    "bj": bj,
                    "range_a": f"#{a_start}-{a_end}",
                    "range_b": f"#{b_start}-{b_end}",
                    "max_overlap": round(float(blk_max_o[bi, bj]), 2),
                    "mean_overlap": round(float(blk_sum_o[bi, bj] / cnt), 2),
                    "max_jaccard": round(float(blk_max_j[bi, bj]), 2),
                    "pair_count": cnt,
                }
            )

    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    _set_progress(
        epoch=epoch,
        status="COMPLETE",
        processed=processed,
        total=expected_pairs,
        batches=batches_log,
        duration_ms=elapsed_ms,
    )

    avg_j = round(sum_j / expected_pairs, 4)
    avg_o = round(sum_o / expected_pairs, 4)
    pct_below = round(((expected_pairs - exceed_o) / expected_pairs) * 100.0, 4)

    return {
        "epoch": epoch,
        "available": True,
        "status": "COMPLETE",
        "calculated_at": calc_ts,
        "duration_ms": elapsed_ms,
        "papers_compared": n_papers,
        "unique_pairs_evaluated": processed,
        "expected_pairs": expected_pairs,
        "threshold_pct": threshold_pct,
        "threshold_metric": "directional_overlap",
        "avg_jaccard_pct": avg_j,
        "median_jaccard_pct": median_jaccard,
        "max_jaccard_pct": round(max_j, 2),
        "min_jaccard_pct": round(min_j, 2),
        "avg_overlap_pct": avg_o,
        "median_overlap_pct": median_overlap,
        "max_overlap_pct": round(max_o, 2),
        "min_overlap_pct": round(min_o, 2),
        "pairs_exceeding_threshold": exceed_o,
        "pairs_exceeding_jaccard_threshold": exceed_j,
        "pct_below_threshold": pct_below,
        "progress": {
            "processed": processed,
            "total": expected_pairs,
            "percent": 100.0,
            "status": "COMPLETE",
            "batches": batches_log,
        },
        "block_dim": block_dim,
        "n_blocks": n_blocks,
        "matrix_blocks": matrix_blocks,
        "top_20_pairs": top_20_pairs,
        "high_pairs": high_pairs,
        "shared_histogram": [
            {"shared": s, "count": int(hist_shared[s])}
            for s in range(len(hist_shared))
            if hist_shared[s] > 0
        ],
        "security_note": (
            "Pairwise overlap tracks shared canonical question IDs regardless of HMAC option permutations. "
            "Option reordering prevents naive answer-letter copying between shared stems, while low question "
            "overlap alone does not make papers immune to post-release leaks."
        ),
    }


def compute_single_paper_similarity(
    conn: sqlite3.Connection,
    epoch: int,
    center: int,
    version: int,
    threshold_pct: float = 25.0,
) -> dict[str, Any]:
    """Compute exact 999 peer comparisons for one selected (center, version) paper directly from indexed paper_qids."""
    rows = conn.execute(
        "SELECT center, version, q_id FROM paper_qids WHERE epoch = ? ORDER BY version, center, q_id",
        (epoch,),
    ).fetchall()
    if not rows:
        return {"available": False, "epoch": epoch, "center": center, "version": version}

    by_paper: dict[tuple[int, int], set[int]] = {}
    for r in rows:
        key = (int(r["center"]), int(r["version"]))
        by_paper.setdefault(key, set()).add(int(r["q_id"]))

    target_key = (int(center), int(version))
    target_set = by_paper.get(target_key)
    if target_set is None:
        return {"available": False, "epoch": epoch, "center": center, "version": version}

    t_len = len(target_set)
    peers: list[dict[str, Any]] = []
    for (oc, ov), oset in sorted(by_paper.items(), key=lambda kv: (kv[0][1], kv[0][0])):
        if (oc, ov) == target_key:
            continue
        sh = len(target_set & oset)
        denom_u = t_len + len(oset) - sh
        ov_pct = round((sh / t_len) * 100.0, 2) if t_len else 0.0
        ja_pct = round((sh / denom_u) * 100.0, 2) if denom_u else 0.0
        peers.append(
            {
                "center": oc,
                "version": ov,
                "paper": f"C{oc:03d}-v{ov}",
                "shared_questions": sh,
                "jaccard_pct": ja_pct,
                "overlap_pct": ov_pct,
                "status": "EXCEEDS_25%" if ov_pct > threshold_pct else "WITHIN_LIMIT",
            }
        )

    peers.sort(key=lambda p: (-p["shared_questions"], p["version"], p["center"]))
    return {
        "available": True,
        "epoch": epoch,
        "center": int(center),
        "version": int(version),
        "paper": f"C{int(center):03d}-v{int(version)}",
        "peers_compared": len(peers),
        "max_overlap_pct": max((p["overlap_pct"] for p in peers), default=0.0),
        "max_jaccard_pct": max((p["jaccard_pct"] for p in peers), default=0.0),
        "top_peers": peers[:30],
        "same_version_distribution": [
            {"center": p["center"], "overlap_pct": p["overlap_pct"], "jaccard_pct": p["jaccard_pct"], "shared": p["shared_questions"]}
            for p in sorted((x for x in peers if x["version"] == int(version)), key=lambda x: x["center"])
        ],
    }


def persist_and_compute_all(
    conn: sqlite3.Connection,
    epoch: int,
    bank: list[dict[str, Any]],
    papers: dict[tuple[int, int], list[tuple[int, int]]],
    calculated_at: str | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Store sanitized question_stats and paper_qids in SQLite and cache difficulty & similarity reports."""
    calc_ts = calculated_at or _utc_now_iso()
    bank_by_id = {int(q["id"]): q for q in bank}

    conn.execute("DELETE FROM question_stats WHERE epoch = ?", (epoch,))
    conn.execute("DELETE FROM paper_qids WHERE epoch = ?", (epoch,))

    q_rows = []
    for q in bank:
        if "d_system" not in q or "bucket" not in q:
            continue
        q_rows.append(
            (
                epoch,
                int(q["id"]),
                int(q["setter"]),
                str(q["group"]),
                str(q["topic"]),
                str(q["bucket"]),
                BUCKET_TO_RATING.get(str(q["bucket"]).lower(), 2),
                float(q.get("d_setter", q.get("difficulty", 3.0))),
                float(q["d_system"]),
                round(calibrate_system_score(float(q["d_system"])), 4),
            )
        )
    if q_rows:
        conn.executemany(
            """
            INSERT INTO question_stats (
                epoch, q_id, setter, grp, topic, bucket,
                teacher_rating, d_setter, d_system, calibrated_score
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            q_rows,
        )

    p_rows: list[tuple[int, int, int, int, int, int]] = []
    paper_items: list[tuple[int, int, int, list[int]]] = []
    sorted_keys = sorted(papers.keys(), key=lambda kv: (kv[1], kv[0]))
    for p_idx, (c, v) in enumerate(sorted_keys):
        items = papers[(c, v)]
        qids = [int(qid) for qid, _ in items]
        paper_items.append((p_idx, int(c), int(v), qids))
        for qid in qids:
            p_rows.append((epoch, p_idx, int(c), int(v), qid, int(bank_by_id[qid]["setter"])))

    conn.executemany(
        """
        INSERT INTO paper_qids (epoch, paper_idx, center, version, q_id, setter)
        VALUES (?, ?, ?, ?, ?, ?)
        """,
        p_rows,
    )

    diff_report = compute_difficulty_analytics(bank, epoch, calculated_at=calc_ts)
    sim_report = compute_pairwise_similarity(paper_items, epoch, calculated_at=calc_ts)

    conn.execute(
        "INSERT OR REPLACE INTO reports (epoch, kind, json) VALUES (?, 'difficulty_analytics', ?)",
        (epoch, json.dumps(diff_report, separators=(",", ":"))),
    )
    conn.execute(
        "INSERT OR REPLACE INTO reports (epoch, kind, json) VALUES (?, 'pairwise_similarity', ?)",
        (epoch, json.dumps(sim_report, separators=(",", ":"))),
    )
    return diff_report, sim_report


def recompute_from_db(epoch: int | None = None) -> dict[str, Any]:
    """Recompute difficulty & pairwise similarity from persisted SQLite tables (used by background worker)."""
    conn = db.get_conn()
    try:
        if epoch is None:
            row_ep = conn.execute("SELECT value FROM meta WHERE key = 'epoch'").fetchone()
            epoch = int(row_ep["value"]) if row_ep and row_ep["value"] is not None else 1

        q_rows = conn.execute(
            """
            SELECT q_id AS id, setter, grp AS "group", topic, bucket, d_setter, d_system
            FROM question_stats WHERE epoch = ? ORDER BY q_id
            """,
            (epoch,),
        ).fetchall()
        p_rows = conn.execute(
            "SELECT paper_idx, center, version, q_id FROM paper_qids WHERE epoch = ? ORDER BY paper_idx, q_id",
            (epoch,),
        ).fetchall()
    finally:
        conn.close()

    if not q_rows or not p_rows:
        _set_progress(epoch=epoch, status="UNAVAILABLE", processed=0, total=499500, error="No epoch dataset in database")
        return {"available": False, "epoch": epoch}

    questions = [dict(r) for r in q_rows]
    grouped: dict[tuple[int, int, int], list[int]] = {}
    for r in p_rows:
        grouped.setdefault((int(r["paper_idx"]), int(r["center"]), int(r["version"])), []).append(int(r["q_id"]))
    paper_items = [(p_idx, c, v, qids) for (p_idx, c, v), qids in sorted(grouped.items())]

    calc_ts = _utc_now_iso()
    diff_report = compute_difficulty_analytics(questions, epoch, calculated_at=calc_ts)
    sim_report = compute_pairwise_similarity(paper_items, epoch, calculated_at=calc_ts)

    with db.write() as wconn:
        wconn.execute(
            "INSERT OR REPLACE INTO reports (epoch, kind, json) VALUES (?, 'difficulty_analytics', ?)",
            (epoch, json.dumps(diff_report, separators=(",", ":"))),
        )
        wconn.execute(
            "INSERT OR REPLACE INTO reports (epoch, kind, json) VALUES (?, 'pairwise_similarity', ?)",
            (epoch, json.dumps(sim_report, separators=(",", ":"))),
        )

    return {"available": True, "epoch": epoch, "difficulty": diff_report, "similarity": sim_report}
