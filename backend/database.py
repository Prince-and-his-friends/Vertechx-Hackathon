"""SQLite WAL, one serialized writer, full schema (CONTRACT §8).

C0 STUB. Owner: Zaahid. Only Zaahid edits this file (shared/CONTRACT.md §3).
Signatures follow shared/CONTRACT.md §7. Replace the bodies; keep the names.
"""

import sqlite3
from contextlib import contextmanager


def init_db() -> None:
    """Create every table in CONTRACT §8. Called by main.py at startup. Stub: does nothing yet."""
    return None


def get_conn() -> sqlite3.Connection:
    raise NotImplementedError("owner: Zaahid")


@contextmanager
def write():
    """The single serialized writer; commits on exit."""
    raise NotImplementedError("owner: Zaahid")
    yield  # pragma: no cover


def get_meta(key: str) -> str | None:
    raise NotImplementedError("owner: Zaahid")


def set_meta(conn: sqlite3.Connection, key: str, value: str) -> None:
    raise NotImplementedError("owner: Zaahid")
