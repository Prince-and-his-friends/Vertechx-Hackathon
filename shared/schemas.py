"""Pydantic v2 models for every request and response body in shared/api_contract.md.

Owner: Bhavaneeth. Single source of truth for JSON shapes; ask in team chat before changing.
Encodings (CONTRACT §4): binary = Base64URL without padding; hashes/roots/proofs = lowercase hex.
"""
from typing import Literal

from pydantic import BaseModel, Field

State = Literal[
    "INIT", "BANK_LOCKED", "PAPERS_SEALED", "MERKLE_ANCHORED",
    "QUORUM_ARMED", "RELEASE_OPEN", "EXAM_CLOSED", "AUDIT_DONE",
]
Verdict = Literal["SINGLE_SOURCE", "MIXED_SOURCES", "SETTER_SIDE_LEAK", "LIKELY_FABRICATED", "INCONCLUSIVE"]
Tier = Literal["HIGH", "MEDIUM", "LOW"]
TamperMode = Literal["off", "paper_questions", "ciphertext"]


# ---------- errors ----------
class ErrorDetail(BaseModel):
    """Sent as HTTPException(status, detail=ErrorDetail(...).model_dump()); extra keys allowed."""
    model_config = {"extra": "allow"}
    error: str
    message: str


# ---------- auth ----------
class LoginRequest(BaseModel):
    username: str
    password: str


class LoginResponse(BaseModel):
    token: str
    role: Literal["admin", "analyst"]
    expires: int


class ChallengeResponse(BaseModel):
    nonce: str
    expires_in: int = 120


# ---------- status ----------
class QuorumCounts(BaseModel):
    release: int = 0
    archive: int = 0
    switch: int = 0


class StatusResponse(BaseModel):
    epoch: int
    state: State
    active_version: Literal[1, 2]
    timelock: bool
    t0: int
    r0: int | None = None
    server_time: int
    threshold: int = 3
    quorum: QuorumCounts
    tokens_ready: bool
    archive_open: bool
    tamper: TamperMode


# ---------- center sync ----------
class Pins(BaseModel):
    epoch: int
    root: str
    root_sig: str
    sign_pub: str
    sign_fpr: str
    audit_pub: str
    audit_fpr: str
    t0: int
    r0: int | None = None
    timelock: bool


class Package(BaseModel):
    version: Literal[1, 2]
    ct_blob: str
    wrapped_dek: str
    comp_hash: str
    leaf_index: int
    proof: list[str] = Field(min_length=10, max_length=10)


class SyncResponse(BaseModel):
    epoch: int
    center: int
    mode: Literal["online", "offline"]
    pins: Pins
    packages: list[Package]


# ---------- quorum / switch ----------
class ShareRequest(BaseModel):
    kind: Literal["release", "archive"]
    share: str


class ShareResponse(BaseModel):
    kind: Literal["release", "archive"]
    count: int
    threshold: int = 3
    state: State
    result: Literal["pending", "armed", "released", "archive_open"]


class CompromiseRequest(BaseModel):
    epoch: int
    revoke: Literal[1] = 1
    new: Literal[2] = 2


class CompromiseResponse(BaseModel):
    count: int
    threshold: int = 3
    switched: bool
    active_version: Literal[1, 2]


# ---------- release ----------
class ReleaseResponse(BaseModel):
    token: str
    bytes: int = 116
    chars: int = 155
    version: Literal[1, 2]


class CodesResponse(BaseModel):
    center: int
    version: Literal[1, 2]
    token: str
    sms: str
    voice: str
    bytes: int = 116
    chars: int = 155
    voice_chars: int = 36


class Reopen(BaseModel):
    ts: int
    last_checkpoint: int


class Receipt(BaseModel):
    nonce: str
    unlock_ts: int
    code_type: Literal["qr", "sms", "voice", "online"]
    reopens: list[Reopen] = []


class ReceiptsRequest(BaseModel):
    receipts: list[Receipt]


class ReceiptsResponse(BaseModel):
    stored: int


# ---------- admin ----------
class ArchiveCloseResponse(BaseModel):
    archive_open: Literal[False] = False


class ResetResponse(BaseModel):
    state: State
    epoch: int
    t0: int


class CloseExamResponse(BaseModel):
    state: Literal["EXAM_CLOSED"] = "EXAM_CLOSED"
    chain_head: str


class AuditDoneResponse(BaseModel):
    state: Literal["AUDIT_DONE"] = "AUDIT_DONE"


class AnchorRefRequest(BaseModel):
    url: str


class AnchorRefResponse(BaseModel):
    external_ref: str


# ---------- fairness / anchor / merkle ----------
class ThetaSpread(BaseModel):
    min: float
    max: float
    spread: float


class VersionFairness(BaseModel):
    theta: dict[str, ThetaSpread]  # keys "-1", "0", "1"
    swaps_used: int


class Constraints(BaseModel):
    papers: int
    questions_per_paper: int
    per_topic: int
    max_per_setter_seen: int
    unique_sets: bool
    groups_disjoint: bool


class SetterExposure(BaseModel):
    model_config = {"extra": "allow"}
    setter: int
    max_in_any_paper: int


class Sensitivity(BaseModel):
    model_config = {"extra": "allow"}
    worst: dict[str, float]  # keys "-1", "0", "1"
    runs: int = 20


class FairnessResponse(BaseModel):
    model_config = {"extra": "allow"}
    epoch: int
    versions: dict[str, VersionFairness]  # keys "1", "2"
    constraints: Constraints
    setter_exposure: dict[str, list[SetterExposure]]
    sensitivity: Sensitivity | None = None


class AnchorResponse(BaseModel):
    epoch: int
    root: str
    root_sig: str
    sign_pub: str
    sign_fpr: str
    audit_pub: str
    audit_fpr: str
    r0: int | None = None
    chain_head: str | None = None
    external_ref: str | None = None


class MerkleProofResponse(BaseModel):
    center: int
    version: Literal[1, 2]
    index: int
    leaf: str
    proof: list[str]
    root: str
    ok: bool


# ---------- forensics ----------
class Preset(BaseModel):
    id: str
    name: str
    description: str
    expected_verdict: Verdict


class AnalyzeRequest(BaseModel):
    text: str | None = None
    preset: str | None = None


class MerkleGate(BaseModel):
    ok: bool
    root: str


class MatchSummary(BaseModel):
    leaked: int
    exact: int
    altered: int
    unmatched: int


class Match(BaseModel):
    leak_pos: int
    q_id: int | None
    score: float
    kind: Literal["exact", "altered", "unmatched"]
    observed_perm: int | None = None


class Candidate(BaseModel):
    center: int
    version: Literal[1, 2]
    s_q: float
    o: float
    score: float
    matched: int


class CoverMember(BaseModel):
    center: int
    version: Literal[1, 2]
    questions: list[int]
    s_q: float
    o: float


class SetterFlag(BaseModel):
    raised: bool
    setter: int | None = None


DISCLAIMER = "A result names a paper copy, never a guilty person."


class AnalyzeResponse(BaseModel):
    merkle: MerkleGate
    summary: MatchSummary
    matches: list[Match]
    candidates: list[Candidate]
    cover: list[CoverMember]
    verdict: Verdict
    tier: Tier | None = None
    gap: float | None = None
    setter_flag: SetterFlag
    notes: list[str] = []
    disclaimer: str = DISCLAIMER


class TamperRequest(BaseModel):
    mode: TamperMode


class TamperTarget(BaseModel):
    center: int
    version: Literal[1, 2]


class TamperResponse(BaseModel):
    mode: TamperMode
    target: TamperTarget | None = None


# ---------- audit ----------
class AuditEntry(BaseModel):
    id: int
    ts: int
    type: str
    data: dict
    hash: str
    checkpoint: bool


class AuditListResponse(BaseModel):
    epoch: int
    head: str
    entries: list[AuditEntry]


class AuditVerifyResponse(BaseModel):
    ok: bool
    length: int
    checkpoints: int
    checkpoints_ok: bool
    first_bad_id: int | None = None
    reason: str | None = None


# ---------- time-lock (P2, TIMELOCK=on only) ----------
class TimelockDemoRequest(BaseModel):
    text: str = Field(max_length=64)


class TimelockDemoResponse(BaseModel):
    id: str
    round: int
    unlock_at: int


class TimelockDemoStatus(BaseModel):
    status: Literal["locked", "open"]
    relay_has_beacon: bool
    seconds_left: int
    text: str | None = None


class BeaconRequest(BaseModel):
    round: int
    signature: str


class BeaconResponse(BaseModel):
    ok: bool
