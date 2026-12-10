# GHOST PAPER: API contract (`shared/api_contract.md`)

- **Base:** everything is served under `/api` by one FastAPI process, from the same origin as the PWA. The frontend uses relative `/api/...` paths.
- **Encodings:** binary values are Base64URL without padding; hashes are lowercase hex (CONTRACT §4). Pydantic models for every body live in `shared/schemas.py`.

**Auth types:**

| Name | How |
|---|---|
| `public` | No auth |
| `admin` / `analyst` | `Authorization: Bearer <token>` from `POST /api/auth/login`. An admin can do everything an analyst can |
| `center:c` / `trustee:i` | Signed request headers (CONTRACT §5.1): `X-Ghost-Id`, `X-Ghost-Nonce`, `X-Ghost-Sig` |

**Errors:** `HTTPException(status, detail={"error": CODE, "message": str, ...extra})` → body `{"detail": {"error": "...", "message": "..."}}`.

| Code | HTTP | When |
|---|---|---|
| NOT_AUTHENTICATED | 401 | Missing or expired bearer token or signature headers |
| BAD_SIGNATURE | 401 | Signature check failed or the id doesn't match the path |
| NONCE_INVALID | 401 | Unknown, used or expired challenge |
| FORBIDDEN | 403 | Wrong role |
| NOT_FOUND | 404 | Unknown center, version or preset |
| WRONG_STATE | 409 | The action isn't allowed in the current state; `extra: {state}` |
| RELEASE_NOT_BEFORE_T0 | 409 | Quorum met but the server time is before T0; `extra: {t0, server_time}` |
| NOT_RELEASED | 409 | No token yet |
| DUPLICATE | 409 | The same trustee submitted the same kind twice |
| ARCHIVE_CLOSED | 409 | Forensics was called without an open archive |
| TAMPER_DETECTED | 409 | The Merkle gate failed; `extra: {bad_indices, bad_leaves:[{center, version}]}` |
| BAD_SHARE | 422 | 3 shares combined but the derived public key ≠ the pinned key. All pending shares of that kind are cleared; `extra: {trustees}` |
| BAD_INPUT | 422 | Body validation failed |
| CONSTRAINT_FAILED | 500 | Setup could not meet a hard constraint; `extra: {diagnostics}` |

---

## Zaahid: `auth_routes.py`, `release_routes.py`, `admin_routes.py`

| Method and path | Auth | Request | Response 200 |
|---|---|---|---|
| POST `/api/auth/login` | public | `{username, password}` | `{token, role, expires}` |
| GET `/api/challenge` | public | | `{nonce, expires_in: 120}` |
| GET `/api/status` | public | | `{epoch, state, active_version, timelock, t0, r0, server_time, threshold: 3, quorum: {release, archive, switch}, tokens_ready, archive_open, tamper}` |
| GET `/api/centers/{c}/sync` | center:c | | `{epoch, center, mode, pins: {epoch, root, root_sig, sign_pub, sign_fpr, audit_pub, audit_fpr, t0, r0, timelock}, packages: [{version, ct_blob, wrapped_dek, comp_hash, leaf_index, proof: [10 hex]}]}` (both versions) |
| POST `/api/quorum/{epoch}/shares` | trustee:i | `{kind: "release" \| "archive", share}` | `{kind, count, threshold, state, result: "pending" \| "armed" \| "released" \| "archive_open"}` |
| POST `/api/compromise` | trustee:i | `{epoch, revoke: 1, new: 2}` | `{count, threshold, switched, active_version}` |
| GET `/api/release/{epoch}/{c}` | center:c | | `{token, bytes: 116, chars: 155, version}` |
| GET `/api/release/{epoch}/{c}/codes` | admin | | `{center, version, token, sms, voice, bytes: 116, chars: 155, voice_chars: 36}` |
| POST `/api/receipts` | center:c | `{receipts: [{nonce, unlock_ts, code_type: "qr" \| "sms" \| "voice" \| "online", reopens: [{ts, last_checkpoint}]}]}` | `{stored}` |
| POST `/api/archive/close` | admin | | `{archive_open: false}` |
| POST `/api/admin/reset?mode=soft\|hard` | admin | | `{state, epoch, t0}` |
| POST `/api/admin/close-exam` | admin | | `{state: "EXAM_CLOSED", chain_head}` |
| POST `/api/admin/audit-done` | admin | | `{state: "AUDIT_DONE"}` |
| POST `/api/admin/anchor-ref` | admin | `{url}` (the public Gist URL) | `{external_ref}`, stored in `anchors.external_ref` and shown by `GET /api/anchor` |

**Notes:**
- `/status` calls `maybe_release()` first. The dashboard polls it every 2 s. That is the only poller; the trustee page polls only while waiting for the quorum.
- `quorum.*` counts distinct trustees in RAM for the current attempt.
- `sms` is the same 155-character token, prefixed with `GP1 ` for the SMS form.
- Hard reset can take tens of seconds (1,000 papers). It returns after setup finishes. The dashboard shows a spinner, and the request timeout is 120 s.

## Prince: `paper_routes.py`, `forensics_routes.py`, `audit_routes.py`

| Method and path | Auth | Request | Response 200 |
|---|---|---|---|
| GET `/api/fairness` | public | | `{epoch, versions: {"1": {theta: {"-1": {min, max, spread}, "0": {...}, "1": {...}}, swaps_used}, "2": {...}}, constraints: {papers: 1000, questions_per_paper: 90, per_topic: 9, max_per_setter_seen, unique_sets: true, groups_disjoint: true}, setter_exposure: {"1": [{setter, max_in_any_paper}], "2": [...]}, sensitivity: null \| {worst: {"-1", "0", "1"}, runs: 20}}` |
| GET `/api/anchor` | public | | `{epoch, root, root_sig, sign_pub, sign_fpr, audit_pub, audit_fpr, r0, chain_head, external_ref}` |
| GET `/api/merkle/proof/{c}/{v}` | public | | `{center, version, index, leaf, proof: [10 hex], root, ok}` |
| GET `/api/forensics/presets` | analyst | | `[{id, name, description, expected_verdict}]` |
| POST `/api/forensics/analyze` | analyst | `{text}` or `{preset}` | see below |
| POST `/api/forensics/tamper` | admin | `{mode: "off" \| "paper_questions" \| "ciphertext"}` | `{mode, target: {center, version} \| null}` |
| GET `/api/audit?limit=200` | analyst | | `{epoch, head, entries: [{id, ts, type, data, hash, checkpoint}]}` |
| POST `/api/audit/verify` | analyst | | `{ok, length, checkpoints: n, checkpoints_ok, first_bad_id, reason}` |

**`/forensics/analyze` response:**

```json
{"merkle": {"ok": true, "root": "<hex>"},
 "summary": {"leaked": 30, "exact": 21, "altered": 5, "unmatched": 4},
 "matches": [{"leak_pos", "q_id", "score", "kind": "exact|altered|unmatched", "observed_perm": 0-23|null}],
 "candidates": [{"center", "version", "s_q", "o", "score", "matched"}],
 "cover": [{"center", "version", "questions": [q_id], "s_q", "o"}],
 "verdict": "SINGLE_SOURCE|MIXED_SOURCES|SETTER_SIDE_LEAK|LIKELY_FABRICATED|INCONCLUSIVE",
 "tier": "HIGH|MEDIUM|LOW|null", "gap": 12.3, "setter_flag": {"raised": false, "setter": null},
 "notes": ["..."], "disclaimer": "A result names a paper copy, never a guilty person."}
```

- If the Merkle gate fails, return `409 TAMPER_DETECTED` instead, and run no attribution.
- If the archive is closed, return `409 ARCHIVE_CLOSED`.

**Tamper modes** (demo of the framing attack):
- `paper_questions` edits one entry in the **opened in-RAM archive**: it swaps one `q_id` of center 7, v1.
- `ciphertext` flips one byte of `papers.ct_blob` for center 7, v1 in SQLite. "off" restores the byte.
- Run the toggle **inside** the analysis session, while the archive is still open.

## Zaahid (P2 only: `TIMELOCK=on`)

| Method and path | Auth | Request | Response |
|---|---|---|---|
| POST `/api/timelock/demo` | admin | `{text}` (≤ 64 chars) | `{id, round, unlock_at}` |
| GET `/api/timelock/demo/{id}` | admin | | `{status: "locked" \| "open", relay_has_beacon, seconds_left, text \| null}` |
| POST `/api/beacon` | admin | `{round, signature}` | `{ok}`. A forged beacon gets `422 BAD_BEACON` from the BLS check before decryption |

With `TIMELOCK=off` these return `404`, and the dashboard hides the Time-lock panel.
