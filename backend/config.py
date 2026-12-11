"""Settings read from environment variables and optional local .env file (overridable by os.environ/tests).

Owner: Bhavaneeth / Zaahid.
"""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

_PROJECT_ROOT = Path(__file__).resolve().parent.parent


def _parse_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    try:
        raw = path.read_text(encoding="utf-8")
    except OSError:
        return values
    for line in raw.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if stripped.startswith("export "):
            stripped = stripped[7:].strip()
        if "=" not in stripped:
            continue
        k, v = stripped.split("=", 1)
        key = k.strip()
        val = v.strip()
        if len(val) >= 2 and ((val[0] == val[-1] == '"') or (val[0] == val[-1] == "'")):
            val = val[1:-1]
        if key:
            values[key] = val
    return values


def _dotenv_defaults() -> dict[str, str]:
    explicit_file = os.environ.get("GHOST_ENV_FILE")
    if explicit_file:
        return _parse_env_file(Path(explicit_file))
    # Do not let a developer's local .env leak into automated pytest isolation unless GHOST_ENV_FILE is explicitly passed.
    if os.environ.get("PYTEST_CURRENT_TEST"):
        return {}
    return _parse_env_file(_PROJECT_ROOT / ".env")


def get_env_or_dotenv(key: str, default: str = "") -> str:
    val = os.environ.get(key)
    if val is not None:
        return val
    dotenv = _dotenv_defaults()
    if key in dotenv:
        return dotenv[key]
    return default


@dataclass(frozen=True)
class Settings:
    ghost_db: str
    timelock: bool
    t0_delay_s: int
    admin_password: str
    analyst_password: str
    artifacts_dir: str
    auth_token_secret: str


def settings() -> Settings:
    return Settings(
        ghost_db=get_env_or_dotenv("GHOST_DB", "artifacts/ghost.db"),
        timelock=get_env_or_dotenv("TIMELOCK", "off").strip().lower() in ("on", "1", "true", "yes"),
        t0_delay_s=int(get_env_or_dotenv("T0_DELAY_S", "180") or "180"),
        admin_password=get_env_or_dotenv("ADMIN_PASSWORD", ""),
        analyst_password=get_env_or_dotenv("ANALYST_PASSWORD", ""),
        artifacts_dir=get_env_or_dotenv("ARTIFACTS_DIR", "artifacts"),
        auth_token_secret=get_env_or_dotenv("AUTH_TOKEN_SECRET", ""),
    )
