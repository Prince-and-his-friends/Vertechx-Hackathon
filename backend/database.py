"""SQLite WAL database layer with serialized writer lock for GHOST PAPER."""

from __future__ import annotations

import os
import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

_WRITE_LOCK = threading.RLock()

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT
);

CREATE TABLE IF NOT EXISTS users (
    username TEXT PRIMARY KEY,
    role TEXT NOT NULL,
    scrypt_hash TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS centers (
    id INTEGER PRIMARY KEY,
    mode TEXT NOT NULL,
    auth_pub TEXT NOT NULL,
    active_version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS trustees (
    id INTEGER PRIMARY KEY,
    trustee_pub TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS papers (
    center INTEGER NOT NULL,
    version INTEGER NOT NULL,
    epoch INTEGER NOT NULL,
    ct_blob BLOB NOT NULL,
    ct_hash TEXT NOT NULL,
    comp_hash TEXT NOT NULL,
    wrapped_dek BLOB NOT NULL,
    leaf_index INTEGER NOT NULL,
    proof_json TEXT NOT NULL,
    PRIMARY KEY (center, version)
);

CREATE TABLE IF NOT EXISTS archive (
    epoch INTEGER PRIMARY KEY,
    blob BLOB NOT NULL
);

CREATE TABLE IF NOT EXISTS tokens (
    center INTEGER NOT NULL,
    version INTEGER NOT NULL,
    token_b64 TEXT NOT NULL,
    voice_code TEXT NOT NULL,
    issued_ts INTEGER NOT NULL,
    PRIMARY KEY (center, version)
);

CREATE TABLE IF NOT EXISTS quorum_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    epoch INTEGER NOT NULL,
    trustee INTEGER NOT NULL,
    kind TEXT NOT NULL,
    sig TEXT NOT NULL,
    ts INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS compromise_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope TEXT NOT NULL,
    revoked_v INTEGER NOT NULL,
    new_v INTEGER NOT NULL,
    signers TEXT NOT NULL,
    ts INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS anchors (
    epoch INTEGER PRIMARY KEY,
    root TEXT NOT NULL,
    root_sig TEXT NOT NULL,
    external_ref TEXT,
    r0 INTEGER,
    ct_t TEXT,
    beacon TEXT,
    anchor_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reports (
    epoch INTEGER NOT NULL,
    kind TEXT NOT NULL,
    json TEXT NOT NULL,
    PRIMARY KEY (epoch, kind)
);

CREATE TABLE IF NOT EXISTS receipts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    center INTEGER NOT NULL,
    nonce TEXT NOT NULL,
    unlock_ts INTEGER NOT NULL,
    code_type TEXT NOT NULL,
    reopens_json TEXT NOT NULL,
    received_ts INTEGER NOT NULL,
    UNIQUE (center, nonce)
);

CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    epoch INTEGER NOT NULL,
    ts INTEGER NOT NULL,
    type TEXT NOT NULL,
    data_json TEXT NOT NULL,
    prev_hash TEXT NOT NULL,
    hash TEXT NOT NULL,
    checkpoint_sig TEXT
);

CREATE TABLE IF NOT EXISTS audit_keys (
    epoch INTEGER PRIMARY KEY,
    priv BLOB NOT NULL,
    pub BLOB NOT NULL
);

CREATE TABLE IF NOT EXISTS forensic_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS question_stats (
    epoch INTEGER NOT NULL,
    q_id INTEGER NOT NULL,
    setter INTEGER NOT NULL,
    grp TEXT NOT NULL,
    topic TEXT NOT NULL,
    bucket TEXT NOT NULL,
    teacher_rating INTEGER NOT NULL,
    d_setter REAL NOT NULL,
    d_system REAL NOT NULL,
    calibrated_score REAL NOT NULL,
    PRIMARY KEY (epoch, q_id)
);

CREATE INDEX IF NOT EXISTS idx_qstats_epoch_setter ON question_stats (epoch, setter);

CREATE TABLE IF NOT EXISTS paper_qids (
    epoch INTEGER NOT NULL,
    paper_idx INTEGER NOT NULL,
    center INTEGER NOT NULL,
    version INTEGER NOT NULL,
    q_id INTEGER NOT NULL,
    setter INTEGER NOT NULL,
    PRIMARY KEY (epoch, center, version, q_id)
);

CREATE INDEX IF NOT EXISTS idx_pqids_epoch_cv ON paper_qids (epoch, center, version);
CREATE INDEX IF NOT EXISTS idx_pqids_epoch_qid ON paper_qids (epoch, q_id);
CREATE INDEX IF NOT EXISTS idx_pqids_epoch_setter ON paper_qids (epoch, setter);
"""


def get_setting(name: str, default: str | None = None) -> str | None:
    """Read configuration from backend.config.settings() if available, else os.environ."""
    try:
        from backend import config  # type: ignore[import-not-found]

        cfg = config.settings()
        if isinstance(cfg, dict) and cfg.get(name) is not None:
            return str(cfg[name])
        for attr in (name, name.lower()):
            if hasattr(cfg, attr):
                val = getattr(cfg, attr)
                if val is not None:
                    return str(val)
    except ImportError:
        pass
    return os.environ.get(name, default)


def db_path() -> Path:
    """Return configured SQLite database file path."""
    raw = get_setting("GHOST_DB", "artifacts/ghost.db") or "artifacts/ghost.db"
    return Path(raw)


def _configure_conn(conn: sqlite3.Connection) -> sqlite3.Connection:
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=5000")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def _ensure_schema(conn: sqlite3.Connection) -> None:
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='question_stats'"
    ).fetchone()
    if row is None:
        conn.executescript(SCHEMA_SQL)


def init_db() -> None:
    """Create database file and ensure schema exists."""
    with _WRITE_LOCK:
        path = db_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        conn = _configure_conn(sqlite3.connect(str(path), check_same_thread=False))
        try:
            conn.executescript(SCHEMA_SQL)
            conn.commit()
        finally:
            conn.close()


def get_conn() -> sqlite3.Connection:
    """Open a SQLite connection with Row factory, WAL mode, and schema initialized."""
    path = db_path()
    if not path.exists():
        init_db()
    conn = _configure_conn(sqlite3.connect(str(path), check_same_thread=False))
    try:
        row = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='question_stats'"
        ).fetchone()
    except sqlite3.DatabaseError:
        conn.close()
        raise
    if row is None:
        with _WRITE_LOCK:
            _ensure_schema(conn)
            conn.commit()
    return conn


@contextmanager
def write() -> Iterator[sqlite3.Connection]:
    """Serialize all database writes across threads and commit on clean exit."""
    with _WRITE_LOCK:
        path = db_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        conn = _configure_conn(sqlite3.connect(str(path), check_same_thread=False))
        try:
            _ensure_schema(conn)
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()


def get_meta(key: str, conn: sqlite3.Connection | None = None) -> str | None:
    """Read a metadata value by key."""
    own_conn = conn is None
    c = get_conn() if own_conn else conn
    assert c is not None
    try:
        row = c.execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
        return None if row is None else row["value"]
    finally:
        if own_conn:
            c.close()


def set_meta(conn: sqlite3.Connection, key: str, value: str | int | None) -> None:
    """Insert or update a metadata value inside an active write transaction."""
    if value is None:
        conn.execute("DELETE FROM meta WHERE key = ?", (key,))
    else:
        conn.execute(
            "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
            (key, str(value)),
        )
