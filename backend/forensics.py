"""Leak forensics: mandatory Merkle gate, TF-IDF + RapidFuzz matching, lambda-mixture option scoring, greedy cover, and presets."""

from __future__ import annotations

import hashlib
import importlib
import json
import math
import random
import re
import sqlite3
from collections import Counter
from pathlib import Path
from typing import Any

import numpy as np
from rapidfuzz import fuzz
from sklearn.feature_extraction.text import TfidfVectorizer

try:
    from backend import merkle_ledger, paper_engine, seeder
except ImportError:  # pragma: no cover
    import merkle_ledger  # type: ignore[import-not-found]
    import paper_engine  # type: ignore[import-not-found]
    import seeder  # type: ignore[import-not-found]

DISCLAIMER: str = "A result names a paper copy, never a guilty person."
LAMBDAS: tuple[float, ...] = (0.1, 0.5, 0.9, 1.0)
PIS: tuple[float, ...] = (0.35, 0.25, 0.25, 0.15)

# Tunable starting thresholds (CONTRACT / PROMPT_2 Step D)
EXACT_THRESHOLD: float = 85.0
ALTERED_THRESHOLD: float = 65.0
MAX_UNMATCHED_FRAC: float = 0.40
NEAR_TIE_GAP: float = 1.0
TIER_HIGH_GAP: float = 4.6
TIER_MEDIUM_GAP: float = 2.3

_TAMPER_STATE: dict[str, Any] = {
    "mode": "off",
    "target": None,
    "saved_ct_blob": None,
    "saved_ct_epoch": None,
    "saved_pq": None,
}


class ForensicsGateError(RuntimeError):
    """Raised when archive is closed or Merkle tamper gate fails."""

    def __init__(self, code: str, status_code: int, message: str, extra: dict[str, Any] | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.status_code = status_code
        self.message = message
        self.extra = extra or {}


def _import_backend(name: str):
    for mod_name in (f"backend.{name}", name):
        try:
            return importlib.import_module(mod_name)
        except ImportError:
            continue
    return None


def tamper_mode() -> str:
    """Return current tamper demo mode ('off', 'paper_questions', or 'ciphertext')."""
    return str(_TAMPER_STATE["mode"])


def _restore_tamper(conn: sqlite3.Connection | None = None, archive: dict[str, Any] | None = None) -> None:
    """Undo any active tamper state cleanly."""
    mode = _TAMPER_STATE["mode"]
    if mode == "ciphertext" and _TAMPER_STATE["saved_ct_blob"] is not None:
        if conn is not None:
            conn.execute(
                "UPDATE papers SET ct_blob = ? WHERE center = 7 AND version = 1 AND epoch = ?",
                (_TAMPER_STATE["saved_ct_blob"], _TAMPER_STATE["saved_ct_epoch"]),
            )
    elif mode == "paper_questions" and _TAMPER_STATE["saved_pq"] is not None:
        if archive is None:
            ss = _import_backend("session_state")
            if ss is not None and hasattr(ss, "get_open_archive"):
                archive = ss.get_open_archive()
        if archive is not None and "paper_questions" in archive:
            archive["paper_questions"]["7-1"] = _TAMPER_STATE["saved_pq"]

    _TAMPER_STATE["mode"] = "off"
    _TAMPER_STATE["target"] = None
    _TAMPER_STATE["saved_ct_blob"] = None
    _TAMPER_STATE["saved_ct_epoch"] = None
    _TAMPER_STATE["saved_pq"] = None


def set_tamper_mode(
    mode: str,
    conn: sqlite3.Connection | None = None,
    archive: dict[str, Any] | None = None,
    epoch: int | None = None,
) -> dict[str, Any]:
    """Toggle framing-attack tamper mode ('off', 'paper_questions', 'ciphertext')."""
    if mode not in ("off", "paper_questions", "ciphertext"):
        raise ValueError(f"Unsupported tamper mode: {mode}")

    # Always restore prior mode first
    if _TAMPER_STATE["mode"] != "off":
        _restore_tamper(conn=conn, archive=archive)

    if mode == "off":
        return {"mode": "off", "target": None}

    if mode == "paper_questions":
        if archive is None:
            ss = _import_backend("session_state")
            if ss is not None and hasattr(ss, "get_open_archive"):
                archive = ss.get_open_archive()
        if archive is None:
            raise ForensicsGateError("ARCHIVE_CLOSED", 409, "Archive must be open to tamper paper_questions")
        pq = archive["paper_questions"]["7-1"]
        _TAMPER_STATE["saved_pq"] = [list(item) for item in pq]
        # Swap one q_id in center 7 v1 with another Group A question not in 7-1
        existing = {int(item[0]) for item in pq}
        replacement_qid = None
        for q in archive["questions"]:
            if q["group"] == "A" and int(q["id"]) not in existing:
                replacement_qid = int(q["id"])
                break
        if replacement_qid is None:
            replacement_qid = (int(pq[0][0]) % 3000) + 1
        pq[0] = [replacement_qid, int(pq[0][1])]
        _TAMPER_STATE["mode"] = "paper_questions"
        _TAMPER_STATE["target"] = {"center": 7, "version": 1}
        return {"mode": "paper_questions", "target": {"center": 7, "version": 1}}

    # mode == "ciphertext"
    if conn is None:
        raise RuntimeError("SQLite connection required for ciphertext tamper")
    if epoch is None:
        row_ep = conn.execute("SELECT value FROM meta WHERE key = 'epoch'").fetchone()
        epoch = int(row_ep["value"]) if row_ep is not None else 1
    row = conn.execute(
        "SELECT ct_blob FROM papers WHERE center = 7 AND version = 1 AND epoch = ?",
        (epoch,),
    ).fetchone()
    if row is None:
        raise ForensicsGateError("NOT_FOUND", 404, "Center 7 v1 paper not found")

    raw_blob = merkle_ledger._to_blob(row["ct_blob"])
    _TAMPER_STATE["saved_ct_blob"] = raw_blob
    _TAMPER_STATE["saved_ct_epoch"] = epoch
    tampered = bytearray(raw_blob)
    tampered[0] ^= 0x01
    new_val: bytes | str
    if isinstance(row["ct_blob"], str):
        import base64
        new_val = base64.urlsafe_b64encode(bytes(tampered)).rstrip(b"=").decode("ascii")
    else:
        new_val = bytes(tampered)
    conn.execute(
        "UPDATE papers SET ct_blob = ? WHERE center = 7 AND version = 1 AND epoch = ?",
        (new_val, epoch),
    )
    _TAMPER_STATE["mode"] = "ciphertext"
    _TAMPER_STATE["target"] = {"center": 7, "version": 1}
    return {"mode": "ciphertext", "target": {"center": 7, "version": 1}}


def reset_results(conn: sqlite3.Connection, archive: dict[str, Any] | None = None) -> None:
    """Clear forensic_results table and reset tamper mode to off."""
    _restore_tamper(conn=conn, archive=archive)
    conn.execute("DELETE FROM forensic_results")


def option_evidence(match_flags: list[int]) -> float:
    """Compute log-likelihood ratio O(c) via lambda-mixture in log space."""
    if not match_flags:
        return 0.0
    log_terms: list[float] = []
    for lam, pi in zip(LAMBDAS, PIS):
        term = math.log(pi)
        log_hit = math.log((1.0 - lam) * 24.0 + lam)
        log_miss = math.log(lam)
        for m in match_flags:
            term += log_hit if m == 1 else log_miss
        log_terms.append(term)
    m_max = max(log_terms)
    return m_max + math.log(sum(math.exp(lt - m_max) for lt in log_terms))


_STEM_PREFIX_RE = re.compile(r"^\s*(?:Q(?:uestion)?\s*)?\d+\s*[\.\)\:\-]\s*", re.IGNORECASE)
_OPT_LINE_RE = re.compile(r"^\s*(?:\(([A-Da-d1-4])\)|([A-Da-d1-4])[\.\)\:])\s+(.*)$")
_STANDALONE_OPT_LABEL_RE = re.compile(r"^\s*(?:\(([A-Da-d1-4])\)|([A-Da-d1-4])[\.\)\:])\s*$")
_Q_BADGE_ONLY_RE = re.compile(r"^\s*Q\s*\d+\s*$", re.IGNORECASE)
_CENTER_META_RE = re.compile(r"^\s*Center\s+\d+\s*[·•\|\-]\s*Seat\s+\d+.*$", re.IGNORECASE)
_TOPIC_LOWER_SET = {t.lower() for t in seeder.TOPICS}
_CENTER_INLINE_PREFIX_RE = re.compile(
    r"^\s*Q\s*\d+\s+(?:"
    + "|".join(re.escape(t) for t in seeder.TOPICS)
    + r")\s+Center\s+\d+\s*[·•\|\-]\s*Seat\s+\d+.*?ID\s*#\d+\s*",
    re.IGNORECASE,
)


def _normalize_pasted_blocks(text: str) -> list[list[str]]:
    """Strip CenterPWA card headers and merge standalone option labels ('A.') with their text."""
    raw_lines = [ln.strip() for ln in text.splitlines()]
    norm_lines: list[str] = []
    i = 0
    n = len(raw_lines)
    in_card_hdr = False

    while i < n:
        ln = raw_lines[i]
        if not ln:
            if norm_lines and norm_lines[-1] != "":
                norm_lines.append("")
            i += 1
            continue

        ln = _CENTER_INLINE_PREFIX_RE.sub("", ln).strip()
        if not ln:
            i += 1
            continue

        if _Q_BADGE_ONLY_RE.match(ln):
            in_card_hdr = True
            i += 1
            continue
        if _CENTER_META_RE.match(ln):
            in_card_hdr = False
            i += 1
            continue
        if in_card_hdr and ln.lower() in _TOPIC_LOWER_SET:
            i += 1
            continue
        in_card_hdr = False

        # Merge standalone option label line ("A." / "(a)" / "1)") with next non-empty line
        if _STANDALONE_OPT_LABEL_RE.match(ln):
            j = i + 1
            while j < n and not raw_lines[j]:
                j += 1
            if j < n:
                norm_lines.append(f"{ln} {raw_lines[j]}")
                i = j + 1
                continue

        norm_lines.append(ln)
        i += 1

    blocks: list[list[str]] = []
    cur: list[str] = []
    for ln in norm_lines:
        if ln == "":
            if cur:
                blocks.append(cur)
                cur = []
        else:
            cur.append(ln)
    if cur:
        blocks.append(cur)
    return blocks


def parse_leaked_text(text: str) -> list[dict[str, Any]]:
    """Parse pasted leaked exam text into [{'stem': str, 'options': [str, ...]}]."""
    blocks = _normalize_pasted_blocks(text)
    parsed: list[dict[str, Any]] = []
    for lines in blocks:
        if not lines:
            continue

        # If blank line(s) separated stem from options (or individual options), attach to prior item
        if parsed and len(parsed[-1]["options"]) < 4 and all(_OPT_LINE_RE.match(ln) for ln in lines):
            for ln in lines:
                m = _OPT_LINE_RE.match(ln)
                if m and len(parsed[-1]["options"]) < 4:
                    parsed[-1]["options"].append(m.group(3).strip())
            continue

        stem_parts: list[str] = []
        opts: list[str] = []
        in_opts = False

        def _flush() -> None:
            if not stem_parts:
                return
            raw_stem = " ".join(stem_parts)
            stem = _STEM_PREFIX_RE.sub("", raw_stem).strip()
            if stem:
                parsed.append({"stem": stem, "options": opts[:4]})
            stem_parts.clear()
            opts.clear()

        for ln in lines:
            m = _OPT_LINE_RE.match(ln)
            if in_opts and (len(opts) >= 4 or not m) and _STEM_PREFIX_RE.match(ln) and len(opts) >= 2:
                _flush()
                in_opts = False
                stem_parts.append(ln)
                continue
            if m and (stem_parts or in_opts):
                in_opts = True
                opts.append(m.group(3).strip())
            elif not in_opts:
                stem_parts.append(ln)
            elif len(opts) < 4:
                opts.append(ln)
        _flush()
    return parsed


def _observed_perm(leaked_opts: list[str], canonical_opts: list[str], permutable: bool) -> int | None:
    """Map 4 leaked options to canonical options by best RapidFuzz match; None if < 4 or non-bijective."""
    if not permutable or len(leaked_opts) != 4 or len(canonical_opts) != 4:
        return None
    mapped: list[int] = []
    for lo in leaked_opts:
        best_j = -1
        best_score = -1.0
        for j, co in enumerate(canonical_opts):
            sc = float(fuzz.token_set_ratio(lo, co)) + 0.01 * float(fuzz.ratio(lo, co))
            if sc > best_score:
                best_score = sc
                best_j = j
        if best_score < 50.0:
            return None
        mapped.append(best_j)
    if len(set(mapped)) != 4:
        return None
    return paper_engine.PERMS.index(tuple(mapped))


def check_merkle_gate(
    conn: sqlite3.Connection,
    archive: dict[str, Any] | None,
    epoch: int,
    artifacts_dir: str | Path | None = None,
) -> str:
    """Enforce open archive + external anchor Merkle root verification before forensics."""
    if archive is None:
        raise ForensicsGateError("ARCHIVE_CLOSED", 409, "Archive is closed; 3-of-5 archive quorum required.")

    ext_anchor = merkle_ledger.load_external_anchor(epoch, artifacts_dir=artifacts_dir)
    if ext_anchor is None:
        raise ForensicsGateError(
            "TAMPER_DETECTED",
            409,
            f"External anchor anchor_{epoch}.json missing",
            {"bad_indices": [], "bad_leaves": []},
        )
    if not merkle_ledger.verify_anchor_signature(ext_anchor):
        raise ForensicsGateError(
            "TAMPER_DETECTED",
            409,
            "External anchor root_sig failed Ed25519 verification",
            {"bad_indices": [], "bad_leaves": []},
        )

    expected_root_hex = str(ext_anchor["root"]).lower()
    recomputed_root, bad_indices = merkle_ledger.recompute_root(
        conn,
        archive,
        epoch,
        external_root=expected_root_hex,
        artifacts_dir=artifacts_dir,
    )
    if recomputed_root.hex() != expected_root_hex or bad_indices:
        bad_leaves = [
            {"center": (idx % 500) + 1, "version": (idx // 500) + 1}
            for idx in bad_indices
        ]
        raise ForensicsGateError(
            "TAMPER_DETECTED",
            409,
            "Merkle gate failed: paper or archive mismatch against external anchor",
            {"bad_indices": bad_indices, "bad_leaves": bad_leaves},
        )
    return expected_root_hex


def analyze_archive_leak(
    text: str,
    archive: dict[str, Any],
    merkle_root_hex: str = "",
) -> dict[str, Any]:
    """Run TF-IDF + RapidFuzz attribution, option scoring, greedy cover, and verdict logic in RAM."""
    questions = archive["questions"]
    q_by_id: dict[int, dict[str, Any]] = {int(q["id"]): q for q in questions}
    stems = [q["text"] for q in questions]
    q_ids = [int(q["id"]) for q in questions]

    parsed = parse_leaked_text(text)
    if not parsed:
        return {
            "merkle": {"ok": True, "root": merkle_root_hex},
            "summary": {"leaked": 0, "exact": 0, "altered": 0, "unmatched": 0},
            "matches": [],
            "candidates": [],
            "cover": [],
            "verdict": "LIKELY_FABRICATED",
            "tier": None,
            "gap": 0.0,
            "setter_flag": {"raised": False, "setter": None},
            "notes": ["No parseable questions found in input text."],
            "disclaimer": DISCLAIMER,
        }

    # Fit TF-IDF on archive stems in RAM only
    vec = TfidfVectorizer(ngram_range=(1, 2), lowercase=True)
    X_bank = vec.fit_transform(stems)
    X_leak = vec.transform([item["stem"] for item in parsed])
    sims = (X_leak @ X_bank.T).toarray()

    matches_out: list[dict[str, Any]] = []
    # Keep best match per q_id for scoring (avoid duplicate boost)
    matched_by_qid: dict[int, tuple[str, int | None]] = {}
    exact_cnt = 0
    altered_cnt = 0
    unmatched_cnt = 0

    for leak_idx, item in enumerate(parsed):
        row_sim = sims[leak_idx]
        top10 = np.argpartition(row_sim, -10)[-10:]
        best_idx = -1
        best_rf = -1.0
        for bank_idx in top10:
            rf = float(fuzz.token_set_ratio(item["stem"], stems[int(bank_idx)]))
            if rf > best_rf:
                best_rf = rf
                best_idx = int(bank_idx)

        matched_qid = q_ids[best_idx]
        if best_rf >= EXACT_THRESHOLD:
            kind = "exact"
            exact_cnt += 1
        elif best_rf >= ALTERED_THRESHOLD:
            kind = "altered"
            altered_cnt += 1
        else:
            kind = "unmatched"
            unmatched_cnt += 1
            matched_qid = None

        obs_perm: int | None = None
        if matched_qid is not None:
            q_obj = q_by_id[matched_qid]
            obs_perm = _observed_perm(item["options"], q_obj["options"], bool(q_obj["permutable"]))
            # Record for scoring (prefer exact over altered if duplicated)
            prev = matched_by_qid.get(matched_qid)
            if prev is None or (prev[0] == "altered" and kind == "exact"):
                matched_by_qid[matched_qid] = (kind, obs_perm)

        matches_out.append(
            {
                "leak_pos": leak_idx + 1,
                "q_id": matched_qid,
                "score": round(best_rf, 2),
                "kind": kind,
                "observed_perm": obs_perm,
            }
        )

    total_leaked = len(parsed)
    matched_qids = list(matched_by_qid.keys())
    matched_count = len(matched_qids)

    # Build inverted index q_id -> [(c, v, perm_idx)] and version frequency f(q)
    inv_index: dict[int, list[tuple[int, int, int]]] = {}
    ver_freq: dict[tuple[int, int], int] = Counter()
    paper_perms: dict[tuple[int, int], dict[int, int]] = {}

    for key, items in archive["paper_questions"].items():
        c_str, v_str = key.split("-")
        c_i, v_i = int(c_str), int(v_str)
        pmap: dict[int, int] = {}
        for q_id, perm_idx in items:
            qid_i = int(q_id)
            p_i = int(perm_idx)
            pmap[qid_i] = p_i
            inv_index.setdefault(qid_i, []).append((c_i, v_i, p_i))
            ver_freq[(v_i, qid_i)] += 1
        paper_perms[(c_i, v_i)] = pmap

    def score_paper_subset(c_i: int, v_i: int, subset_qids: list[int]) -> tuple[float, float, float]:
        pmap = paper_perms[(c_i, v_i)]
        sq = 0.0
        flags: list[int] = []
        for qid_i in subset_qids:
            if qid_i not in pmap:
                continue
            kind, obs_perm = matched_by_qid[qid_i]
            w = 1.0 if kind == "exact" else 0.7
            fq = max(ver_freq[(v_i, qid_i)], 1)
            sq += w * math.log(500.0 / fq)
            paper_p = pmap[qid_i]
            if obs_perm is not None and obs_perm != 0 and paper_p != 0:
                flags.append(1 if obs_perm == paper_p else 0)
        o_val = option_evidence(flags)
        return sq, o_val, sq + o_val

    # Score all candidate papers containing at least 1 matched question
    cand_qids: dict[tuple[int, int], list[int]] = {}
    for qid_i in matched_qids:
        for c_i, v_i, _ in inv_index.get(qid_i, []):
            cand_qids.setdefault((c_i, v_i), []).append(qid_i)

    candidates_all: list[dict[str, Any]] = []
    for (c_i, v_i), qlist in cand_qids.items():
        sq, o_val, total_sc = score_paper_subset(c_i, v_i, qlist)
        candidates_all.append(
            {
                "center": c_i,
                "version": v_i,
                "s_q": round(sq, 4),
                "o": round(o_val, 4),
                "score": round(total_sc, 4),
                "matched": len(qlist),
                "_qset": set(qlist),
            }
        )

    candidates_all.sort(key=lambda d: (-d["score"], -d["matched"], d["center"], d["version"]))
    top15 = candidates_all[:15]

    # Greedy set cover over top 15 (1..3 papers)
    def eval_cover(members: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], set[int], float]:
        assigned_all: set[int] = set()
        cover_entries: list[dict[str, Any]] = []
        total_cov_score = 0.0
        for mem in members:
            owned = [qid for qid in matched_qids if qid in mem["_qset"] and qid not in assigned_all]
            assigned_all.update(owned)
            sq, o_val, sc = score_paper_subset(mem["center"], mem["version"], owned)
            total_cov_score += sc
            cover_entries.append(
                {
                    "center": mem["center"],
                    "version": mem["version"],
                    "questions": owned,
                    "s_q": round(sq, 4),
                    "o": round(o_val, 4),
                }
            )
        return cover_entries, assigned_all, total_cov_score

    best_members: list[dict[str, Any]] = []
    covered_set: set[int] = set()
    req_count = math.ceil(0.9 * matched_count) if matched_count > 0 else 0

    for _ in range(3):
        if matched_count == 0 or len(covered_set) >= req_count:
            break
        remaining = [c for c in top15 if c not in best_members]
        if not remaining:
            break
        best_next = max(
            remaining,
            key=lambda c: (len(c["_qset"] - covered_set), c["score"]),
        )
        new_cov = best_next["_qset"] - covered_set
        if not new_cov:
            break
        best_members.append(best_next)
        covered_set.update(new_cov)

    cover_out, final_covered, cover_score = eval_cover(best_members)
    # Build extended 3-paper cover for setter-side flag check
    ext_members = list(best_members)
    ext_covered = set(final_covered)
    while len(ext_members) < 3 and len(ext_covered) < req_count:
        remaining = [c for c in top15 if c not in ext_members]
        if not remaining:
            break
        nxt = max(remaining, key=lambda c: (len(c["_qset"] - ext_covered), c["score"]))
        if not (nxt["_qset"] - ext_covered):
            break
        ext_members.append(nxt)
        ext_covered.update(nxt["_qset"])

    # Compute gap vs best alternative
    gap = 0.0
    if len(best_members) == 1:
        alt_score = top15[1]["score"] if len(top15) >= 2 else 0.0
        gap = cover_score - alt_score
    elif len(best_members) >= 2:
        alt_scores_90: list[float] = []
        alt_scores_any: list[float] = []
        for idx_pos in range(len(best_members)):
            for cand in top15:
                if cand in best_members:
                    continue
                alt_list = list(best_members)
                alt_list[idx_pos] = cand
                _, alt_cov, alt_sc = eval_cover(alt_list)
                alt_scores_any.append(alt_sc)
                if len(alt_cov) >= req_count:
                    alt_scores_90.append(alt_sc)
        if alt_scores_90:
            gap = cover_score - max(alt_scores_90)
        elif alt_scores_any:
            gap = cover_score - max(alt_scores_any)
        else:
            gap = cover_score

    # Setter-side flag
    unexplained = [qid for qid in matched_qids if qid not in ext_covered]
    setter_flag = {"raised": False, "setter": None}
    if matched_count > 0 and len(ext_covered) < req_count and len(unexplained) >= 3:
        setter_counts = Counter(int(q_by_id[qid]["setter"]) for qid in unexplained)
        top_setter, top_cnt = setter_counts.most_common(1)[0]
        if top_cnt > len(unexplained) / 2.0:
            setter_flag = {"raised": True, "setter": top_setter}

    # Verdict decision in EXACT frozen order
    unmatched_frac = unmatched_cnt / total_leaked if total_leaked > 0 else 1.0
    covers_90 = matched_count > 0 and len(final_covered) >= req_count

    notes: list[str] = []
    if unmatched_frac > MAX_UNMATCHED_FRAC:
        verdict = "LIKELY_FABRICATED"
        notes.append(f"{unmatched_cnt}/{total_leaked} leaked stems ({unmatched_frac:.0%}) did not match the question bank.")
    elif matched_count <= 2:
        verdict = "INCONCLUSIVE"
        notes.append(f"Only {matched_count} distinct bank questions matched; insufficient evidence.")
    elif covers_90:
        if gap < NEAR_TIE_GAP:
            verdict = "INCONCLUSIVE"
            notes.append(f"Cover explains {len(final_covered)}/{matched_count} matches, but gap={gap:.2f} < {NEAR_TIE_GAP} (near-tie).")
        elif len(best_members) == 1:
            verdict = "SINGLE_SOURCE"
            notes.append(f"Center {best_members[0]['center']} v{best_members[0]['version']} explains {len(final_covered)}/{matched_count} matched questions.")
        else:
            verdict = "MIXED_SOURCES"
            desc = ", ".join(f"C{m['center']}v{m['version']}" for m in best_members)
            notes.append(f"Cover ({desc}) explains {len(final_covered)}/{matched_count} matched questions.")
    elif setter_flag["raised"]:
        verdict = "SETTER_SIDE_LEAK"
        notes.append(f"No 3-paper cover reaches 90%; {len(unexplained)} unexplained matches concentrate on setter {setter_flag['setter']}.")
    else:
        verdict = "LIKELY_FABRICATED"
        notes.append("Matched questions are scattered across many papers and setters with no coherent source.")

    if not covers_90 and gap < 0.0:
        gap = 0.0

    # Tier assignment
    tier: str | None
    if verdict in ("SINGLE_SOURCE", "MIXED_SOURCES", "SETTER_SIDE_LEAK"):
        if gap >= TIER_HIGH_GAP:
            tier = "HIGH"
        elif gap >= TIER_MEDIUM_GAP:
            tier = "MEDIUM"
        else:
            tier = "LOW"
    else:
        tier = None

    candidates_clean = [
        {k: v for k, v in c.items() if k != "_qset"}
        for c in top15
    ]

    return {
        "merkle": {"ok": True, "root": merkle_root_hex},
        "summary": {
            "leaked": total_leaked,
            "exact": exact_cnt,
            "altered": altered_cnt,
            "unmatched": unmatched_cnt,
        },
        "matches": matches_out,
        "candidates": candidates_clean,
        "cover": cover_out,
        "verdict": verdict,
        "tier": tier,
        "gap": round(gap, 4),
        "setter_flag": setter_flag,
        "notes": notes,
        "disclaimer": DISCLAIMER,
    }


def analyze_with_gate(
    conn: sqlite3.Connection,
    archive: dict[str, Any] | None,
    epoch: int,
    text: str,
    artifacts_dir: str | Path | None = None,
    store_result: bool = True,
) -> dict[str, Any]:
    """Run mandatory Merkle gate, then leak attribution, and optionally persist to forensic_results."""
    root_hex = check_merkle_gate(conn, archive, epoch, artifacts_dir=artifacts_dir)
    assert archive is not None
    result = analyze_archive_leak(text, archive, merkle_root_hex=root_hex)
    if store_result:
        import time as _time
        conn.execute(
            "INSERT INTO forensic_results (ts, json) VALUES (?, ?)",
            (int(_time.time()), json.dumps(result, separators=(",", ":"))),
        )
    return result


def _format_leak_block(
    idx: int,
    stem: str,
    options: list[str],
) -> str:
    labels = ("A", "B", "C", "D")
    lines = [f"{idx}. {stem}"] + [f"{labels[i]}) {options[i]}" for i in range(4)]
    return "\n".join(lines)


def _lightly_edit_stem(stem: str) -> str:
    """Edit <= 10% of words in stem while preserving high RapidFuzz similarity (>= 70)."""
    words = stem.split()
    if len(words) >= 6:
        # Replace one non-keyword middle word with a slight synonym/typo
        pos = len(words) // 2
        words[pos] = words[pos].rstrip(".,?:;") + "-rev"
    return " ".join(words)


def _different_perm_idx(q: dict[str, Any], orig_perm: int) -> int:
    if not q["permutable"]:
        return 0
    return 1 if orig_perm != 1 else 2


def make_presets(
    bank: list[dict],
    papers: dict[tuple[int, int], list[tuple[int, int]]],
    epoch: int,
    out_dir: str | Path,
) -> None:
    """Build P0 and P1 forensic preset JSON files before the setup wipe."""
    out_path = Path(out_dir)
    out_path.mkdir(parents=True, exist_ok=True)
    bank_by_id = {int(q["id"]): q for q in bank}

    def render_item(qid: int, perm_idx: int) -> tuple[str, list[str]]:
        q = bank_by_id[qid]
        perm = paper_engine.PERMS[perm_idx]
        return q["text"], [q["options"][i] for i in perm]

    p7 = papers[(7, 1)]
    p7_qids = {qid for qid, _ in p7}
    p123 = [(qid, p) for qid, p in papers[(123, 1)] if qid not in p7_qids]
    p123_qids = {qid for qid, _ in p123}
    p250 = [(qid, p) for qid, p in papers[(250, 1)] if qid not in p7_qids and qid not in p123_qids]

    def make_decoy(i: int) -> tuple[str, list[str]]:
        stem = (
            f"Hypothetical syllabus module Z{i:02d}: which proprietary lunar telemetry widget "
            f"calibrates orbital flux capacitor {900 + i}?"
        )
        opts = [
            f"Calibrator alpha-{i}",
            f"Flux modulator beta-{i}",
            f"Quantum relay gamma-{i}",
            f"Telemetry damper delta-{i}",
        ]
        return stem, opts

    presets: list[dict[str, Any]] = []

    # 1. clean (P0)
    blocks = []
    for idx, (qid, perm) in enumerate(p7[:30], start=1):
        st, opts = render_item(qid, perm)
        blocks.append(_format_leak_block(idx, st, opts))
    presets.append({
        "id": "clean",
        "name": "Clean Center 7 Leak",
        "description": "30 questions from center 7 v1 exactly as printed.",
        "expected_verdict": "SINGLE_SOURCE",
        "text": "\n\n".join(blocks),
    })

    # 2. altered (P0)
    blocks = []
    for idx, (qid, perm) in enumerate(p7[:30], start=1):
        q = bank_by_id[qid]
        use_perm = _different_perm_idx(q, perm) if idx <= 5 else perm
        st, opts = render_item(qid, use_perm)
        if idx <= 10:
            st = _lightly_edit_stem(st)
        blocks.append(_format_leak_block(idx, st, opts))
    presets.append({
        "id": "altered",
        "name": "Altered Center 7 Leak",
        "description": "30 questions from center 7 v1 with <=10% stem edits and 5 reordered options.",
        "expected_verdict": "SINGLE_SOURCE",
        "text": "\n\n".join(blocks),
    })

    # 3. collusion_2 (P0): 20 from c7 (9 reordered), 6 from c123, 2 of those 26 edited, 4 decoys
    blocks = []
    reordered_c7 = 0
    for idx, (qid, perm) in enumerate(p7[:20], start=1):
        q = bank_by_id[qid]
        if q["permutable"] and reordered_c7 < 9:
            use_perm = _different_perm_idx(q, perm)
            reordered_c7 += 1
        else:
            use_perm = perm
        st, opts = render_item(qid, use_perm)
        if idx == 1:
            st = _lightly_edit_stem(st)
        blocks.append(_format_leak_block(idx, st, opts))
    for offset, (qid, perm) in enumerate(p123[:6], start=21):
        st, opts = render_item(qid, perm)
        if offset == 21:
            st = _lightly_edit_stem(st)
        blocks.append(_format_leak_block(offset, st, opts))
    for d_i in range(4):
        st, opts = make_decoy(d_i + 1)
        blocks.append(_format_leak_block(27 + d_i, st, opts))
    presets.append({
        "id": "collusion_2",
        "name": "2-Center Collusion Drill",
        "description": "20 from center 7 (9 reordered), 6 from center 123, 2 edited, and 4 decoys.",
        "expected_verdict": "MIXED_SOURCES",
        "text": "\n\n".join(blocks),
    })

    # 4. fabricated (P0)
    blocks = []
    for d_i in range(1, 31):
        st, opts = make_decoy(100 + d_i)
        blocks.append(_format_leak_block(d_i, st, opts))
    presets.append({
        "id": "fabricated",
        "name": "Fabricated Leak",
        "description": "30 completely invented questions outside the bank.",
        "expected_verdict": "LIKELY_FABRICATED",
        "text": "\n\n".join(blocks),
    })

    # 5. collusion_3 (P1): 14 from c7 + 9 from c123 + 7 from c250
    blocks = []
    idx_counter = 1
    for qid, perm in p7[:14]:
        st, opts = render_item(qid, perm)
        blocks.append(_format_leak_block(idx_counter, st, opts))
        idx_counter += 1
    for qid, perm in p123[:9]:
        st, opts = render_item(qid, perm)
        blocks.append(_format_leak_block(idx_counter, st, opts))
        idx_counter += 1
    for qid, perm in p250[:7]:
        st, opts = render_item(qid, perm)
        blocks.append(_format_leak_block(idx_counter, st, opts))
        idx_counter += 1
    presets.append({
        "id": "collusion_3",
        "name": "3-Center Collusion",
        "description": "14 from center 7, 9 from center 123, and 7 from center 250.",
        "expected_verdict": "MIXED_SOURCES",
        "text": "\n\n".join(blocks),
    })

    # 6. assembled (P1): 30 bank questions spread across many papers & setters so no 3-paper cover hits 90%
    q_to_papers: dict[int, set[int]] = {}
    for (c_i, v_i), items in papers.items():
        if v_i != 1:
            continue
        for qid, _ in items:
            q_to_papers.setdefault(qid, set()).add(c_i)

    # Greedily pick 30 questions minimizing max overlap on any paper and balancing setters
    assembled_picks: list[tuple[int, int]] = []
    paper_hit_cnt: Counter[int] = Counter()
    setter_hit_cnt: Counter[int] = Counter()
    rng = random.Random(epoch + 77)
    pool_v1 = [q for q in bank if q["group"] == "A" and q["id"] in q_to_papers]
    rng.shuffle(pool_v1)
    for _ in range(30):
        best_q = min(
            [q for q in pool_v1 if all(qid != q["id"] for qid, _ in assembled_picks)],
            key=lambda q: (
                setter_hit_cnt[q["setter"]],
                sum(paper_hit_cnt[c_i] for c_i in q_to_papers[q["id"]]),
                len(q_to_papers[q["id"]]),
            ),
        )
        c_first = next(iter(q_to_papers[best_q["id"]]))
        perm_first = dict(papers[(c_first, 1)])[best_q["id"]]
        assembled_picks.append((best_q["id"], perm_first))
        setter_hit_cnt[best_q["setter"]] += 1
        for c_i in q_to_papers[best_q["id"]]:
            paper_hit_cnt[c_i] += 1

    blocks = []
    for idx, (qid, perm) in enumerate(assembled_picks, start=1):
        st, opts = render_item(qid, perm)
        blocks.append(_format_leak_block(idx, st, opts))
    presets.append({
        "id": "assembled",
        "name": "Assembled Multi-Paper Fabrication",
        "description": "30 real bank questions cherry-picked across many papers and setters.",
        "expected_verdict": "LIKELY_FABRICATED",
        "text": "\n\n".join(blocks),
    })

    # 7. setter_side (P1): 20 questions from setter 1 across many papers
    setter1_qs = [q for q in bank if q["setter"] == 1 and q["id"] in q_to_papers]
    s1_paper_hits: Counter[int] = Counter()
    s1_picks: list[int] = []
    for _ in range(20):
        cand = min(
            [q for q in setter1_qs if q["id"] not in s1_picks],
            key=lambda q: (
                max((s1_paper_hits[c_i] for c_i in q_to_papers[q["id"]]), default=0),
                len(q_to_papers[q["id"]]),
            ),
        )
        s1_picks.append(cand["id"])
        for c_i in q_to_papers[cand["id"]]:
            s1_paper_hits[c_i] += 1

    blocks = []
    for idx, qid in enumerate(s1_picks, start=1):
        q = bank_by_id[qid]
        # Canonical order (as authored by setter before paper watermarking)
        blocks.append(_format_leak_block(idx, q["text"], q["options"]))
    presets.append({
        "id": "setter_side",
        "name": "Setter-Side Leak",
        "description": "20 unwatermarked questions from setter 1 spanning many papers.",
        "expected_verdict": "SETTER_SIDE_LEAK",
        "text": "\n\n".join(blocks),
    })

    # 8. reordered_full (P1): 30 from center 7 v1 re-sorted to canonical alphabetical order
    blocks = []
    for idx, (qid, _) in enumerate(p7[:30], start=1):
        st, opts = render_item(qid, 0)
        blocks.append(_format_leak_block(idx, st, opts))
    presets.append({
        "id": "reordered_full",
        "name": "Fully Reordered Leak",
        "description": "30 questions from center 7 v1 with all options re-sorted alphabetically.",
        "expected_verdict": "SINGLE_SOURCE",
        "text": "\n\n".join(blocks),
    })

    # 9. reordered_partial (P1): 15 printed + 15 canonical from center 7 v1
    blocks = []
    for idx, (qid, perm) in enumerate(p7[:30], start=1):
        use_perm = 0 if idx > 15 else perm
        st, opts = render_item(qid, use_perm)
        blocks.append(_format_leak_block(idx, st, opts))
    presets.append({
        "id": "reordered_partial",
        "name": "Partially Reordered Leak",
        "description": "30 questions from center 7 v1 with half keeping watermarked options.",
        "expected_verdict": "SINGLE_SOURCE",
        "text": "\n\n".join(blocks),
    })

    # 10. excerpt_3 (P1): 3 reordered questions from center 7 v1 where max overlap with any other
    #     paper is <= 2 and exact S_q gap sits strictly in [1.2, TIER_HIGH_GAP - 0.1)
    other_v1_sets = [
        {qid for qid, _ in papers[(c_alt, 1)]}
        for c_alt in range(1, 501)
        if c_alt != 7
    ]
    v1_q_freq: Counter[int] = Counter()
    for (c_i, v_i), items in papers.items():
        if v_i == 1:
            for qid, _ in items:
                v1_q_freq[qid] += 1
    q_weight = {qid: math.log(500.0 / max(cnt, 1)) for qid, cnt in v1_q_freq.items()}

    best_alt_shared = None
    for alt_set in other_v1_sets:
        shared = [item for item in p7 if item[0] in alt_set]
        unique_to_7 = [item for item in p7 if item[0] not in alt_set]
        if len(shared) < 2 or len(unique_to_7) < 1:
            continue
        for u_item in unique_to_7:
            cand_qids = {shared[0][0], shared[1][0], u_item[0]}
            if any(len(cand_qids & os_set) > 2 for os_set in other_v1_sets):
                continue
            s7 = sum(q_weight[q] for q in cand_qids)
            max_other = max(
                (sum(q_weight[q] for q in (cand_qids & os_set)) for os_set in other_v1_sets if cand_qids & os_set),
                default=0.0,
            )
            gap_est = s7 - max_other
            if NEAR_TIE_GAP + 0.2 <= gap_est < TIER_HIGH_GAP - 0.1:
                best_alt_shared = [shared[0], shared[1], u_item]
                break
        if best_alt_shared is not None:
            break
    if best_alt_shared is None:
        # Fallback: pick any 3 items from p7 with max overlap <= 2 and gap < TIER_HIGH_GAP
        best_alt_shared = p7[:3]
        for i in range(len(p7) - 2):
            cand_qids = {p7[i][0], p7[i + 1][0], p7[i + 2][0]}
            if all(len(cand_qids & os_set) <= 2 for os_set in other_v1_sets):
                best_alt_shared = [p7[i], p7[i + 1], p7[i + 2]]
                break

    blocks = []
    for idx, (qid, _) in enumerate(best_alt_shared, start=1):
        st, opts = render_item(qid, 0)
        blocks.append(_format_leak_block(idx, st, opts))
    presets.append({
        "id": "excerpt_3",
        "name": "3-Question Excerpt",
        "description": "Only 3 reordered questions from center 7 v1; insufficient gap for High confidence.",
        "expected_verdict": "SINGLE_SOURCE",
        "text": "\n\n".join(blocks),
    })

    for preset in presets:
        (out_path / f"{preset['id']}.json").write_text(
            json.dumps(preset, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

