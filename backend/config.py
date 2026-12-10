"""Settings read from the environment at call time (so tests can override them).

Owner: Bhavaneeth.
"""
import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    ghost_db: str
    timelock: bool
    t0_delay_s: int
    admin_password: str
    analyst_password: str
    artifacts_dir: str


def settings() -> Settings:
    return Settings(
        ghost_db=os.environ.get("GHOST_DB", "artifacts/ghost.db"),
        timelock=os.environ.get("TIMELOCK", "off").strip().lower() in ("on", "1", "true", "yes"),
        t0_delay_s=int(os.environ.get("T0_DELAY_S", "180")),
        admin_password=os.environ.get("ADMIN_PASSWORD", ""),
        analyst_password=os.environ.get("ANALYST_PASSWORD", ""),
        artifacts_dir=os.environ.get("ARTIFACTS_DIR", "artifacts"),
    )
