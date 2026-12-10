"""Forensics routes: /forensics/presets, /forensics/analyze, and /forensics/tamper."""

from __future__ import annotations

import importlib
import json
import re
import time
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException

try:
    from shared.schemas import AnalyzeRequest, Preset, TamperRequest, TamperResponse
except ImportError:  # pragma: no cover
    from pydantic import BaseModel

    class AnalyzeRequest(BaseModel):  # type: ignore[no-redef]
        text: str | None = None
        preset: str | None = None

    class TamperRequest(BaseModel):  # type: ignore[no-redef]
        mode: str

try:
    from backend import forensics, merkle_ledger
except ImportError:  # pragma: no cover
    import forensics  # type: ignore[import-not-found]
    import merkle_ledger  # type: ignore[import-not-found]

router = APIRouter(tags=["forensics"])
_PRESET_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")


def _import_backend(name: str):
    for mod_name in (f"backend.{name}", name):
        try:
            return importlib.import_module(mod_name)
        except ImportError:
            continue
    return None


def _verify_role(required_role: str, authorization: str | None) -> dict[str, Any]:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(
            status_code=401,
            detail={"error": "NOT_AUTHENTICATED", "message": "Missing bearer token"},
        )
    token = authorization.split(" ", 1)[1].strip()
    if not token:
        raise HTTPException(
            status_code=401,
            detail={"error": "NOT_AUTHENTICATED", "message": "Empty bearer token"},
        )

    auth_mod = _import_backend("auth")
    if auth_mod is None:
        raise HTTPException(
            status_code=401,
            detail={"error": "NOT_AUTHENTICATED", "message": "Auth module unavailable"},
        )

    # Support Zaahid's auth.py helper conventions dynamically
    user: Any = None
    found_helper = False
    for fn_name in ("verify_bearer", "verify_token", "decode_token", "get_user_from_token"):
        fn = getattr(auth_mod, fn_name, None)
        if callable(fn):
            user = fn(token)
            found_helper = True
            break

    if not found_helper:
        dep_name = "require_admin" if required_role == "admin" else "require_analyst"
        dep = getattr(auth_mod, dep_name, None)
        if callable(dep):
            import inspect
            try:
                sig = inspect.signature(dep)
                res = dep(authorization) if len(sig.parameters) >= 1 else dep()
                return res if isinstance(res, dict) else {"role": required_role}
            except NotImplementedError:
                pass

    if user is None:
        raise HTTPException(
            status_code=401,
            detail={"error": "NOT_AUTHENTICATED", "message": "Invalid or expired token"},
        )

    role = user.get("role") if isinstance(user, dict) else getattr(user, "role", None)
    if required_role == "admin" and role != "admin":
        raise HTTPException(
            status_code=403,
            detail={"error": "FORBIDDEN", "message": "Admin role required"},
        )
    if required_role == "analyst" and role not in ("analyst", "admin"):
        raise HTTPException(
            status_code=403,
            detail={"error": "FORBIDDEN", "message": "Analyst or admin role required"},
        )
    return user if isinstance(user, dict) else {"role": role}


def require_analyst(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    return _verify_role("analyst", authorization)


def require_admin(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    return _verify_role("admin", authorization)


def _get_db():
    db = _import_backend("database")
    if db is None:
        raise HTTPException(
            status_code=500,
            detail={"error": "INTERNAL_ERROR", "message": "database module unavailable"},
        )
    return db


def _get_open_archive() -> dict[str, Any] | None:
    ss = _import_backend("session_state")
    if ss is not None and hasattr(ss, "get_open_archive"):
        return ss.get_open_archive()
    return None


@router.get("/forensics/presets")
def list_presets(_user: dict[str, Any] = Depends(require_analyst)) -> list[dict[str, str]]:
    """List available forensic demo presets (metadata only, no plaintext stems)."""
    presets_dir = merkle_ledger.get_artifacts_dir() / "presets"
    if not presets_dir.is_dir():
        return []

    order = [
        "clean",
        "altered",
        "collusion_2",
        "fabricated",
        "collusion_3",
        "assembled",
        "setter_side",
        "reordered_full",
        "reordered_partial",
        "excerpt_3",
    ]
    rank = {pid: idx for idx, pid in enumerate(order)}

    items: list[dict[str, str]] = []
    for path in presets_dir.glob("*.json"):
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            items.append(
                {
                    "id": str(data["id"]),
                    "name": str(data["name"]),
                    "description": str(data["description"]),
                    "expected_verdict": str(data["expected_verdict"]),
                }
            )
        except (OSError, KeyError, json.JSONDecodeError):
            continue

    items.sort(key=lambda d: (rank.get(d["id"], 999), d["id"]))
    return items


@router.post("/forensics/analyze")
def analyze_leak(
    body: AnalyzeRequest,
    _user: dict[str, Any] = Depends(require_analyst),
) -> dict[str, Any]:
    """Run Merkle tamper gate + leak attribution over pasted text or a preset."""
    if not body.text and not body.preset:
        raise HTTPException(
            status_code=422,
            detail={"error": "BAD_INPUT", "message": "Provide either text or preset"},
        )

    leak_text = body.text
    if body.preset:
        if not _PRESET_ID_RE.match(body.preset):
            raise HTTPException(
                status_code=404,
                detail={"error": "NOT_FOUND", "message": "Unknown preset"},
            )
        preset_path = merkle_ledger.get_artifacts_dir() / "presets" / f"{body.preset}.json"
        if not preset_path.is_file():
            raise HTTPException(
                status_code=404,
                detail={"error": "NOT_FOUND", "message": f"Preset '{body.preset}' not found"},
            )
        preset_data = json.loads(preset_path.read_text(encoding="utf-8"))
        leak_text = preset_data.get("text", "")

    archive = _get_open_archive()
    if archive is None:
        raise HTTPException(
            status_code=409,
            detail={"error": "ARCHIVE_CLOSED", "message": "Archive is closed; 3-of-5 archive quorum required."},
        )

    db = _get_db()
    conn = db.get_conn()
    try:
        row_ep = conn.execute("SELECT value FROM meta WHERE key = 'epoch'").fetchone()
        epoch = int(row_ep["value"]) if row_ep is not None and row_ep["value"] is not None else 1
        result = forensics.analyze_with_gate(
            conn,
            archive,
            epoch,
            leak_text or "",
            store_result=False,
        )
    except forensics.ForensicsGateError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail={"error": exc.code, "message": exc.message, **exc.extra},
        ) from exc
    finally:
        conn.close()

    with db.write() as wconn:
        wconn.execute(
            "INSERT INTO forensic_results (ts, json) VALUES (?, ?)",
            (int(time.time()), json.dumps(result, separators=(",", ":"))),
        )

    return result


@router.post("/forensics/tamper")
def toggle_tamper(
    body: TamperRequest,
    _user: dict[str, Any] = Depends(require_admin),
) -> dict[str, Any]:
    """Toggle demo framing attack tamper mode ('off', 'paper_questions', or 'ciphertext')."""
    if body.mode not in ("off", "paper_questions", "ciphertext"):
        raise HTTPException(
            status_code=422,
            detail={"error": "BAD_INPUT", "message": "mode must be off, paper_questions, or ciphertext"},
        )

    archive = _get_open_archive()
    db = _get_db()
    try:
        with db.write() as wconn:
            row_ep = wconn.execute("SELECT value FROM meta WHERE key = 'epoch'").fetchone()
            epoch = int(row_ep["value"]) if row_ep is not None and row_ep["value"] is not None else 1
            return forensics.set_tamper_mode(
                body.mode,
                conn=wconn,
                archive=archive,
                epoch=epoch,
            )
    except forensics.ForensicsGateError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail={"error": exc.code, "message": exc.message, **exc.extra},
        ) from exc

