"""Hash-chained audit log, AuditKey, checkpoints, verify (CONTRACT §8).

C0 STUB. Owner: Prince. Only Prince edits this file (shared/CONTRACT.md §3).
Signatures follow shared/CONTRACT.md §7. Replace the bodies; keep the names.
"""


def init_epoch(conn, epoch: int) -> bytes:
    raise NotImplementedError("owner: Prince")


def append(conn, type: str, data: dict, checkpoint: bool = False) -> str:
    raise NotImplementedError("owner: Prince")


def verify(conn) -> dict:
    raise NotImplementedError("owner: Prince")


def head(conn) -> str:
    raise NotImplementedError("owner: Prince")
