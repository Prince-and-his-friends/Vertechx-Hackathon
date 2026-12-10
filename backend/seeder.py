"""Synthetic question bank, center roster, and setter generator for GHOST PAPER."""

from __future__ import annotations

import hashlib
import random
from typing import Any

import numpy as np
from rapidfuzz import fuzz
from sklearn.feature_extraction.text import TfidfVectorizer

TOPICS: list[str] = [
    "Network Security",
    "Applied Cryptography",
    "Operating Systems",
    "Database Internals",
    "Web Application Security",
    "Distributed Systems",
    "Cloud Infrastructure",
    "Software Engineering",
    "Computer Architecture",
    "Incident Response",
]

# Per-topic technical entities: (concept, correct_fact, distractor_pool)
_TOPIC_SPECS: dict[str, dict[str, list[Any]]] = {
    "Network Security": {
        "actors": ["border gateway", "packet filter", "reverse proxy", "IDS sensor", "TLS terminator", "BGP peer", "DNS resolver", "NAC controller", "VPN concentrator", "flow exporter"],
        "mechanisms": [
            ("RPKI route origin validation", "rejects hijacked IP prefix announcements via cryptographic ROAs", ["compresses BGP keepalive headers", "encrypts DNS zone transfers", "assigns static MAC leases"]),
            ("SYN cookies", "encodes connection state in the initial sequence number without allocating TCB memory", ["doubles the TCP receive window", "disables ICMP echo replies", "caches ARP entries across VLANs"]),
            ("DNSSEC", "authenticates resource records with RRSIG signatures anchored to a DS chain", ["encrypts DNS payloads over UDP port 53", "blocks recursive queries from external subnets", "strips EDNS0 client subnet options"]),
            ("802.1X port access control", "authenticates supplicants via EAP before enabling switch port forwarding", ["rotates Wi-Fi SSIDs hourly", "merges trunk VLAN tags", "rewrites DHCP lease timers"]),
            ("mTLS client verification", "requires both endpoints to present X.509 certificates during the handshake", ["downgrades cipher suites to RC4", "skips SNI extension parsing", "shares one symmetric key across all tenants"]),
            ("ingress BCP 38 filtering", "drops outbound packets whose source IP falls outside the customer prefix", ["rewrites TTL values on transit hops", "balances ECMP flows across uplinks", "throttles UDP fragmentation"]),
            ("WireGuard noise handshake", "binds static Curve25519 keys with ephemeral Diffie-Hellman exchanges", ["negotiates parameters via IKEv1 aggressive mode", "relies on SSLv3 session tickets", "broadcasts pre-shared keys over multicast"]),
            ("IPsec ESP in tunnel mode", "encapsulates and authenticates the entire original IP datagram", ["leaves the inner IP payload unauthenticated", "only signs TCP urgent pointers", "replaces Ethernet frames with MPLS labels"]),
            ("ARP inspection", "validates address bindings against a trusted DHCP snooping table", ["floods gratuitous replies to every port", "disables IPv6 neighbor discovery", "pins multicast MAC addresses"]),
            ("QUIC connection migration", "preserves active streams across IP changes using connection IDs", ["restarts the TLS handshake on every packet", "binds sessions strictly to source UDP ports", "relies on TCP fast open cookies"]),
        ],
    },
    "Applied Cryptography": {
        "actors": ["KMS module", "HSM enclave", "signing daemon", "key escrow", "token issuer", "cipher engine", "nonce generator", "attestation service", "vault client", "root authority"],
        "mechanisms": [
            ("AES-GCM authentication", "computes a GHASH tag over AAD and ciphertext to detect tampering", ["pads plaintext with PKCS#7 before CTR mode", "derives keys using raw MD5 digests", "reuses nonces safely across blocks"]),
            ("HKDF-Extract and Expand", "separates entropy extraction from domain-separated key expansion", ["stretches low-entropy passwords without work factors", "uses ECB mode as a pseudorandom function", "requires asymmetric RSA padding"]),
            ("Ed25519 deterministic signing", "derives the per-signature scalar from the secret seed and message", ["needs a fresh CSPRNG call during every sign operation", "exposes the private scalar on repeated messages", "uses 1024-bit modular exponentiation"]),
            ("Shamir secret sharing over GF(p)", "reconstructs a constant term via Lagrange interpolation at zero", ["requires all n shares to recover the secret", "encrypts shares with a master symmetric password", "truncates polynomial coefficients to 32 bits"]),
            ("Argon2id key derivation", "combines memory-hard data-dependent and independent passes against GPU cracking", ["runs in constant 1 KB L1 cache", "omits salt parameters for determinism", "replaces salts with fixed initialization vectors"]),
            ("constant-time comparison", "examines every byte regardless of mismatch index to prevent timing leaks", ["returns immediately on the first differing byte", "logs comparison latency for diagnostics", "sorts byte arrays before equality checks"]),
            ("X25519 key agreement", "computes a shared secret via scalar multiplication on Montgomery Curve25519", ["signs certificates with Schnorr proofs", "transmits the private scalar inside the ClientHello", "requires prime modulus generation per session"]),
            ("envelope encryption", "wraps a random data encryption key under a higher-tier key encryption key", ["re-encrypts multi-gigabyte blobs on every rotation", "stores plaintext DEKs inside HTTP headers", "uses a single static key for all records"]),
            ("OAEP padding for RSA", "adds randomized mask generation to achieve IND-CCA2 security", ["places deterministic zero bytes before the message", "allows Bleichenbacher oracle decryption", "eliminates modular arithmetic entirely"]),
            ("Merkle tree inclusion proof", "verifies membership in O(log n) hashes using sibling nodes along the path", ["downloads every sibling subtree in the database", "signs each leaf individually with RSA-4096", "replaces SHA-256 with CRC32 checksums"]),
        ],
    },
    "Operating Systems": {
        "actors": ["kernel scheduler", "page fault handler", "VFS layer", "syscall dispatcher", "slab allocator", "process manager", "IOMMU driver", "cgroup controller", "journal thread", "interrupt router"],
        "mechanisms": [
            ("copy-on-write fork", "shares read-only physical frames until either process attempts a write", ["copies the entire heap eagerly at fork time", "maps kernel stacks into user space", "flushes the disk buffer cache on context switch"]),
            ("ASLR randomization", "randomizes stack, heap, and shared library base addresses per execution", ["encrypts CPU instruction opcodes in L1 cache", "prevents integer overflows in user code", "disables virtual memory paging"]),
            ("NX non-executable bit", "marks data pages so the CPU faults if instruction fetch occurs there", ["compiles binaries with static linking", "pins kernel threads to core zero", "strips symbol tables from ELF headers"]),
            ("seccomp-bpf filtering", "evaluates a Berkeley Packet Filter program on syscall numbers and arguments", ["sandboxes GPU shaders inside browser tabs", "encrypts swap partitions at shutdown", "replaces POSIX file permissions"]),
            ("epoll edge-triggered mode", "notifies the caller only when a descriptor transitions to ready state", ["polls every file descriptor in O(n) user loops", "spawns one kernel thread per socket", "guarantees fixed-size datagram framing"]),
            ("futex synchronization", "avoids kernel entry in the uncontended fast path using user-space atomics", ["acquires the global kernel lock on every increment", "spins indefinitely across all CPU cores", "serializes mutexes over Unix sockets"]),
            ("TLB shootdown", "sends inter-processor interrupts to invalidate stale page translations", ["rebuilds the ext4 superblock on unmount", "zeroes physical RAM before booting", "compresses anonymous swap pages"]),
            ("CFS virtual runtime", "orders runnable tasks by weighted CPU time consumed so far", ["assigns strict real-time deadlines to batch jobs", "runs processes strictly in PID order", "preempts only when a process calls yield"]),
            ("page cache writeback", "flushes dirty buffers asynchronously unless fsync forces durability", ["writes every byte synchronously to platter sectors", "bypasses RAM entirely for buffered stdio", "deletes uncommitted journal entries"]),
            ("capabilities splitting", "partitions root privileges into granular tokens like CAP_NET_BIND_SERVICE", ["grants full UID 0 access to every helper", "disables setuid binaries kernel-wide", "stores ACLs inside environment variables"]),
        ],
    },
    "Database Internals": {
        "actors": ["query planner", "WAL writer", "buffer pool", "lock manager", "B+ tree index", "vacuum daemon", "MVCC engine", "catalog cache", "checkpoint worker", "replication slot"],
        "mechanisms": [
            ("write-ahead logging", "persists log records sequentially to disk before dirty pages are flushed", ["modifies data pages in place without recovery metadata", "batches commits only at midnight", "rebuilds B-trees on every SELECT"]),
            ("MVCC snapshot isolation", "gives readers a consistent transaction-ID view without blocking writers", ["acquires table-wide exclusive locks for SELECT queries", "overwrites old tuple versions immediately", "requires two-phase commit on single-node reads"]),
            ("SQLite WAL mode", "appends modified pages to a separate log so readers never block a single writer", ["allows unlimited concurrent writers without serialization", "eliminates the need for fsync on checkpoints", "stores indexes in external CSV files"]),
            ("covering index scan", "answers queries directly from index entries without fetching heap tuples", ["forces a sequential scan across every partition", "drops foreign key constraints automatically", "caches entire tables in browser storage"]),
            ("cost-based join reordering", "estimates cardinalities via histograms to pick hash, merge, or nested loops", ["executes joins strictly in SQL FROM-clause order", "materializes Cartesian products before filtering", "disables predicate pushdown"]),
            ("LSM-tree compaction", "merges sorted SSTables in the background to reclaim tombstones and bound read amplification", ["updates B-tree leaf pages randomly on every insert", "refuses writes whenever memory exceeds 1 MB", "stores rows without bloom filters"]),
            ("parametrized prepared statements", "separates SQL syntax parsing from bound literal parameter values", ["escapes quotes via client-side regex alone", "executes dynamic string concatenation faster", "disables query plan caching"]),
            ("two-phase locking", "acquires all needed locks in a growing phase before releasing any in shrinking", ["detects deadlocks only after server reboot", "grants dirty reads under serializable mode", "skips row locks during UPDATE"]),
            ("bloom filter probe", "rules out absent keys in an SSTable with zero false negatives", ["returns exact row offsets without false positives", "sorts tuples during SELECT DISTINCT", "compresses WAL segments using JPEG"]),
            ("vacuum freeze horizon", "advances tuple visibility markers to prevent transaction ID wraparound", ["truncates primary key columns after 1000 rows", "drops secondary indexes during idle hours", "converts integer keys to UUIDs"]),
        ],
    },
    "Web Application Security": {
        "actors": ["API gateway", "session middleware", "CORS filter", "CSP header", "OAuth2 broker", "template engine", "cookie jar", "WAF rule", "upload handler", "GraphQL parser"],
        "mechanisms": [
            ("strict Content-Security-Policy with nonces", "permits inline scripts only when carrying a fresh cryptographic nonce", ["validates HTML markup against an XSD schema", "encrypts DOM nodes inside localStorage", "replaces TLS termination at the edge"]),
            ("SameSite=Lax session cookies", "withholds session cookies on cross-site subresource POST requests", ["exposes tokens to document.cookie scripts", "disables HTTPS transport requirements", "shares cookies across unrelated top-level domains"]),
            ("PKCE code challenge", "binds an authorization code to a client-held verifier via SHA-256", ["transmits client secrets inside browser URLs", "skips state parameter validation", "issues bearer tokens without expiration"]),
            ("contextual output encoding", "escapes untrusted strings according to HTML body, attribute, or JS sink", ["strips SQL keywords from form inputs", "relies solely on client-side maxlength checks", "renders raw innerHTML inside React components"]),
            ("SSRF egress allowlisting", "blocks metadata IP ranges and resolves hostnames safely before connecting", ["trusts user-supplied X-Forwarded-For headers", "follows arbitrary HTTP 302 redirects blindly", "allows file:// schemes in image fetchers"]),
            ("constant-time HMAC verification", "authenticates webhook payloads without leaking tag prefix bytes", ["compares base64 signatures using == operator", "trusts timestamps without verifying signatures", "stores shared secrets in frontend bundles"]),
            ("object-level authorization check", "verifies the authenticated principal owns or may access the requested ID", ["hides sequential IDs behind base64 encoding", "checks role permissions only in the UI menu", "caches private responses in public CDNs"]),
            ("CORS credential enforcement", "forbids wildcard origins when Access-Control-Allow-Credentials is true", ["encrypts preflight OPTIONS bodies", "prevents server-to-server curl requests", "replaces CSRF tokens on same-origin forms"]),
            ("scrypt password hashing", "applies salt and high CPU/memory cost to slow offline brute-force attacks", ["allows instant recovery of forgotten passwords", "hashes passwords with unkeyed SHA-1", "truncates inputs after 8 characters"]),
            ("JSON schema strict validation", "rejects unexpected fields and enforces types before business logic runs", ["converts XML entities automatically with DTDs", "deserializes pickle payloads from cookies", "evaluates user strings with eval()"]),
        ],
    },
    "Distributed Systems": {
        "actors": ["Raft leader", "gossip ring", "consensus quorum", "vector clock", "shard router", "lease coordinator", "message broker", "circuit breaker", "saga orchestrator", "service mesh"],
        "mechanisms": [
            ("Raft majority quorum", "ensures any new leader holds all committed entries via log matching", ["elects leaders strictly by lowest IP address", "commits entries after a single follower ack", "requires synchronized GPS atomic clocks"]),
            ("idempotency key deduplication", "returns the cached outcome when a retried request carries the same key", ["drops duplicate TCP packets at the NIC", "disables client retry loops completely", "assumes exactly-once network delivery"]),
            ("Lamport logical clock", "orders causal events with monotonically increasing counters across messages", ["measures wall-clock drift to microseconds", "prevents network partitions automatically", "eliminates split-brain without quorums"]),
            ("consistent hashing with virtual nodes", "minimizes key remapping when nodes join or leave a ring", ["rehashes 100% of keys on every node failure", "pins every shard to node zero", "requires manual range edits per key"]),
            ("fencing token monotonicity", "rejects stale writes from a paused lock holder using an increasing epoch", ["trusts client wall clocks to expire leases", "retries failed mutations without bounds", "shares one mutex over NFS"]),
            ("exponential backoff with jitter", "spreads retry storms over time to avoid thundering-herd collapse", ["retries immediately in a tight while loop", "doubles batch sizes on 503 errors", "drops health checks permanently"]),
            ("outbox pattern publishing", "writes domain state and events atomically in one local DB transaction", ["fires Kafka messages before committing SQL", "ignores broker connection errors", "polls external APIs inside DB triggers"]),
            ("two-phase commit blocking", "leaves participants holding locks if the coordinator crashes after prepare", ["guarantees progress under arbitrary partitions", "commits asynchronously without prepare logs", "requires zero disk fsyncs"]),
            ("circuit breaker half-open probe", "tests recovery with limited requests before restoring full traffic", ["buffers infinite failed requests in RAM", "restarts downstream databases remotely", "ignores timeout thresholds"]),
            ("CRDT state convergence", "merges replicas via associative, commutative, idempotent lattice joins", ["blocks updates until all replicas are online", "resolves conflicts by deleting older replicas", "requires global distributed locks"]),
        ],
    },
    "Cloud Infrastructure": {
        "actors": ["IAM policy engine", "IMDSv2 endpoint", "container runtime", "kube-apiserver", "ingress controller", "VPC flow logger", "secret manager", "OPA gatekeeper", "node kubelet", "artifact registry"],
        "mechanisms": [
            ("IMDSv2 session-oriented tokens", "requires a PUT request with hop-limit 1 to mitigate SSRF credential theft", ["exposes IAM credentials via unauthenticated GET", "caches root access keys in /etc/hosts", "disables local loopback routing"]),
            ("least-privilege IAM boundary", "caps maximum effective permissions regardless of identity policies attached", ["grants *:* wildcard access for convenience", "embeds long-lived keys in container images", "shares one service account across all namespaces"]),
            ("read-only root filesystem", "prevents runtime binary tampering inside containers by mounting / ro", ["disables memory limits in cgroups", "runs containers with --privileged flag", "mounts the host Docker socket inside pods"]),
            ("Kubernetes NetworkPolicy default-deny", "blocks all pod ingress and egress unless explicitly whitelisted", ["encrypts every packet with pod-specific PGP keys", "replaces DNS resolution inside CoreDNS", "routes traffic through the public internet"]),
            ("signed container provenance", "verifies image digests and Cosign signatures before admission", ["pulls :latest tags without digest checks", "skips vulnerability scanning on base layers", "stores build secrets in Dockerfile ENV"]),
            ("short-lived OIDC federation", "exchanges workload identity tokens for temporary scoped credentials", ["rotates static access keys once per decade", "commits .env files into private repos", "passes secrets through CLI arguments"]),
            ("VPC security group statefulness", "automatically permits return traffic for allowed inbound connections", ["requires explicit stateless rules for ephemeral return ports", "inspects TLS application payloads", "terminates BGP sessions"]),
            ("user-namespace remapping", "maps container root UID 0 to an unprivileged host UID range", ["grants CAP_SYS_ADMIN to every pod", "shares host PID namespace by default", "disables seccomp profiles"]),
            ("sealed secret encryption", "encrypts Kubernetes secret manifests asymmetrically for safe Git storage", ["base64-encodes secrets as cryptographic protection", "prints secret values into pod startup logs", "stores keys in public ConfigMaps"]),
            ("drift detection reconciliation", "compares live infrastructure state against declarative IaC templates", ["applies manual console hotfixes without tracking", "deletes production VPCs during plan", "ignores state lock files"]),
        ],
    },
    "Software Engineering": {
        "actors": ["static analyzer", "fuzzing harness", "CI runner", "SBOM generator", "dependency resolver", "type checker", "contract test", "linter pipeline", "build sandbox", "release gate"],
        "mechanisms": [
            ("coverage-guided fuzzing", "mutates corpus inputs to explore new basic-block edges and find crashes", ["executes only manually written happy-path unit tests", "skips boundary inputs on parsers", "replaces code review with compiler warnings"]),
            ("lockfile hash pinning", "verifies downloaded dependency archives match exact cryptographic digests", ["resolves floating caret ranges at deploy time", "fetches unverified tarballs over HTTP", "commits node_modules directly without manifests"]),
            ("property-based testing", "checks invariants across hundreds of generated inputs and shrinks counterexamples", ["asserts one hardcoded example per function", "mocks out the system under test completely", "disables assertions in CI"]),
            ("reproducible build determinism", "strips timestamps and non-deterministic paths so binaries match bit-for-bit", ["embeds build host IP addresses in ELF sections", "randomizes symbol order on every link", "skips compiler version pinning"]),
            ("taint analysis tracking", "traces untrusted source data to sensitive sinks without sanitization", ["counts cyclomatic complexity per file", "formats indentation automatically", "compiles bytecode faster"]),
            ("canary rollout verification", "routes a small traffic slice to the new version and monitors error budgets", ["replaces 100% of production instances simultaneously", "deletes rollback artifacts before deploy", "ignores p99 latency regressions"]),
            ("schema contract testing", "validates producer responses and consumer expectations stay compatible", ["bundles monolith databases into one table", "skips serialization tests on DTOs", "relies on manual spreadsheet checklists"]),
            ("memory sanitizer instrumentation", "detects reads of uninitialized stack or heap memory at runtime", ["silently zeroes dangling pointers in production", "disables bounds checking in debug builds", "reduces binary size by 50%"]),
            ("immutable audit changelog", "records released artifact digests, reviewers, and CI run IDs", ["allows force-pushes to protected release tags", "deploys unreviewed local developer builds", "omits commit SHA metadata"]),
            ("cyclomatic complexity bound", "flags deeply nested branches that obscure edge cases and hinder testing", ["forces all logic into a single 1000-line file", "eliminates unit test suites", "rewrites functions into global macros"]),
        ],
    },
    "Computer Architecture": {
        "actors": ["branch predictor", "L1 data cache", "MMU walker", "store buffer", "reorder buffer", "SIMD unit", "DMA controller", "pipeline stage", "prefetcher", "CSR register"],
        "mechanisms": [
            ("Spectre speculative boundary check", "leaks secrets via cache timing when out-of-order execution bypasses bounds", ["corrupts ECC DRAM rows permanently", "overheats the VRM via voltage scaling", "requires physical JTAG probes"]),
            ("cache line false sharing", "degrades multicore throughput when threads modify adjacent variables in one 64B line", ["increases L3 capacity by doubling associativity", "prevents virtual-to-physical translation", "disables out-of-order retirement"]),
            ("memory barrier fence", "orders prior loads and stores globally before subsequent memory operations", ["flushes the entire SSD write cache", "doubles CPU base clock frequency", "bypasses privilege ring checks"]),
            ("Pointer Authentication (PAC)", "signs upper address bits with a hardware key to detect ROP/JOP tampering", ["encrypts all heap allocations with AES-256", "eliminates stack frames entirely", "increases virtual addresses to 128 bits"]),
            ("IOMMU DMA remapping", "restricts peripheral device memory access to explicitly mapped physical pages", ["allows PCIe cards unrestricted read/write over all RAM", "accelerates L1 instruction fetches", "replaces CPU privilege rings"]),
            ("MESI cache coherence", "tracks Modified, Exclusive, Shared, and Invalid states across core caches", ["allows stale dirty lines to remain visible to other cores", "eliminates main DRAM refresh cycles", "pins threads to single NUMA nodes"]),
            ("hardware AES-NI instructions", "executes round transformations in constant time without table-lookup timing leaks", ["relies on S-box arrays in shared L1 cache", "halves key length to 64 bits", "requires kernel mode for each block"]),
            ("privileged ring separation", "isolates kernel control registers from user-space instructions via CPU modes", ["lets user code execute HLT and LGDT directly", "stores page tables in user-writable heap", "disables interrupt descriptor tables"]),
            ("ECC SECDED memory", "corrects single-bit DRAM errors and detects double-bit errors using Hamming codes", ["prevents software buffer overflows", "encrypts memory buses against cold-boot attacks", "eliminates TLB misses"]),
            ("store-to-load forwarding", "supplies a pending store value directly from the store buffer to a matching load", ["flushes the pipeline on every arithmetic instruction", "writes every register spill straight to NVMe", "disables speculative execution"]),
        ],
    },
    "Incident Response": {
        "actors": ["SOC analyst", "EDR agent", "SIEM correlator", "DFIR collector", "memory imager", "pcap archiver", "playbooks engine", "threat hunter", "triage lead", "containment proxy"],
        "mechanisms": [
            ("volatile RAM acquisition first", "preserves running processes, sockets, and ephemeral keys before rebooting", ["reboots the host immediately to clear malware", "runs antivirus full-disk scans before imaging", "overwrites /tmp logs with zero bytes"]),
            ("hash-chained evidence custody", "links sequential log entries with cryptographic digests to expose deletion", ["stores mutable plain-text CSV logs on the compromised host", "updates timestamps in place during review", "emails raw credentials over unencrypted channels"]),
            ("host network isolation", "quarantines an endpoint via EDR firewall rules while keeping forensic telemetry", ["powers off the server abruptly mid-investigation", "deletes user accounts before timeline reconstruction", "whitelists unknown C2 beacons"]),
            ("YARA memory rule matching", "scans process address spaces for byte sequences and unpacked malware signatures", ["blocks outbound DNS queries at the registrar", "patches kernel binaries dynamically", "replaces TLS root certificates"]),
            ("timeline super-timeline fusion", "correlates MFT timestamps, event logs, and browser artifacts in UTC", ["sorts events by local workstation timezone strings", "discards prefetch and shimcache records", "truncates logs older than 1 hour"]),
            ("credential rotation after containment", "invalidates compromised tokens and secrets only after attacker access is severed", ["rotates passwords while an active backdoor remains on the host", "reuses previous master keys with a suffix", "skips OAuth refresh token revocation"]),
            ("Sigma vendor-neutral rules", "expresses log detection logic portably across heterogeneous SIEM backends", ["parses raw x86 machine code in RAM", "encrypts forensic disk images", "replaces firewall ACLs"]),
            ("atomic IOC enrichment", "checks observed hashes, domains, and IPs against historical telemetry", ["blocks entire /8 cloud provider prefixes blindly", "trusts unverified social media rumors", "modifies original evidence timestamps"]),
            ("canary token tripwire", "triggers an immediate alert when an attacker accesses a decoy file or URL", ["prevents all lateral movement by itself", "encrypts production customer backups", "patches zero-day kernel bugs"]),
            ("post-incident blameless postmortem", "identifies systemic control gaps and detection delays to harden defenses", ["assigns individual blame without fixing root causes", "skips action-item ownership tracking", "deletes incident tickets after closure"]),
        ],
    },
}

_SYSTEM_PREFIXES = [
    "Atlas", "Beacon", "Cipher", "Delta", "Echo", "Falcon", "Granite", "Helios",
    "Iridium", "Jade", "Kestrel", "Lattice", "Meridian", "Nexus", "Onyx", "Prism",
    "Quartz", "Relay", "Stratos", "Titan", "Umbra", "Vanguard", "Warden", "Xenon",
    "Aegis", "Bastion", "Cobalt", "Dynamo", "Ember", "Flux", "Gale", "Horizon",
]
_SYSTEM_SUFFIXES = [
    "Core", "Gate", "Vault", "Mesh", "Node", "Bridge", "Grid", "Shield",
    "Stack", "Hub", "Broker", "Engine", "Guard", "Proxy", "Daemon", "Cluster",
    "Fabric", "Router", "Plane", "Portal", "Relay", "Store", "Tracer", "Worker",
]
_ENV_KINDS = [
    "multi-region production cluster", "air-gapped campus enclave", "zero-trust edge PoP",
    "high-throughput telemetry pipeline", "federated identity plane", "regulated financial ledger",
    "containerized CI/CD runner fleet", "hybrid cloud control plane", "low-latency trading fabric",
    "isolated research testbed", "sovereign gov-cloud tenant", "distributed storage backend",
    "autonomous telemetry broker", "cross-AZ service mesh", "bare-metal compute rack",
    "geo-replicated DR site", "embedded gateway appliance", "ephemeral build sandbox",
]

_TRIGGERS = [
    "post-deployment review", "blue-team tabletop exercise", "failover simulation",
    "canary traffic spike", "quarterly compliance check", "nighttime batch cutover",
    "capacity stress run", "packet-capture triage", "firmware roll-forward",
    "cold-start recovery", "multi-tenant onboarding", "chaos injection test",
    "scheduled key rotation", "kernel upgrade drill", "cross-region drain",
    "synthetic load benchmark", "red-team purple exercise", "schema migration window",
    "incident containment sweep", "zero-downtime blue-green swap",
]

_NOUNS_A = [
    "northbound ingress", "east-west corridor", "control channel", "data plane",
    "ephemeral session", "state snapshot", "replay buffer", "metadata header",
    "outbound queue", "telemetry stream", "worker pool", "verification path",
    "handshake phase", "storage tier", "dispatch table", "admission hook",
]

_NOUNS_B = [
    "stale cache entry", "malformed frame", "partial write", "clock skew",
    "bursty contention", "untrusted peer", "privilege boundary", "silent corruption",
    "split-brain risk", "latency jitter", "downgrade attempt", "exhausted descriptor",
    "unsigned payload", "orphan lock", "rogue announcement", "oversized batch",
]

_QUALIFIERS = [
    "under strict SLA limits", "across untrusted links", "without halting live traffic",
    "during peak burst intervals", "under zero-trust assumptions", "with bounded memory overhead",
    "across heterogeneous nodes", "while preserving auditability", "under single-node failures",
    "without shared global state", "within sub-millisecond budgets", "under adversarial probing",
]

_OPENINGS = [
    "At {org} ({code}),",
    "Inside {sys} ({code}),",
    "During {trig} at {org},",
    "Inspecting {sys} under {trig},",
    "Reviewing {org} baseline {code},",
    "On {sys} node {code},",
    "For {org}'s {env},",
    "Across {sys}'s {env},",
    "Evaluating {org} ({trig}),",
    "Auditing {sys} ({code}),",
    "Within {org}'s {env},",
    "Following {trig} on {sys},",
    "Hardening {org} ({code}),",
    "Debugging {sys} during {trig},",
    "Validating {org}'s {env},",
    "In {sys} deployment {code},",
]

_VERBS = [
    "enforces", "activates", "integrates", "verifies", "applies",
    "maintains", "configures", "triggers", "instruments", "deploys",
    "combines", "executes", "engages", "monitors", "evaluates", "preserves",
]

_ASKS = [
    "What guarantee results?",
    "Which technical property holds?",
    "Identify the accurate outcome.",
    "How does this control behave?",
    "Which behavior is verified?",
    "What concrete effect follows?",
    "Select the valid technical claim.",
    "Which invariant is preserved?",
    "What protection is achieved?",
    "Which consequence applies?",
    "What risk is mitigated?",
    "Which statement is accurate?",
    "How is safety maintained?",
    "What mechanism explains this?",
    "Which detail holds true?",
    "What does this achieve?",
]

_SCOPES = [
    "region us-east-1", "cluster eu-central", "zone ap-south", "shard alpha-09",
    "rack beta-14", "subnet 10.44/16", "ring gamma-7", "pod delta-32",
    "cell omega-5", "tier prod-v3", "lane fast-80", "slice edge-12",
    "bus pci-04", "port 8443", "vlan 310", "epoch 92",
    "vault-k7", "node-m19", "mesh-q4", "queue-p6",
]

_DOMAINS = [
    "acme-core", "borealis-net", "caldera-ops", "draco-sec", "elara-cloud", "fathom-db",
    "galileo-io", "halcyon-sys", "ionia-mesh", "jupiter-auth", "kronos-kv", "lumen-edge",
    "monarch-ci", "nebula-iam", "orion-gw", "pulsar-log", "quasar-fs", "rigel-tls",
    "sirius-bus", "tundra-vm", "ursa-k8s", "vega-rpc", "wren-waf", "zephyr-dns",
]

_METRICS = [
    "p99 latency", "jitter variance", "queue depth", "error budget", "cache miss rate",
    "retry amplification", "heap pressure", "token entropy", "handshakes/sec", "frame loss",
    "drift margin", "lock contention", "replay window", "fanout ratio", "tail skew",
    "page fault rate", "write stall", "key churn", "entropy pool", "ack backlog",
]


def _setter_assignments() -> list[tuple[int, int, str, int]]:
    """Return exact (setter, topic_idx, group, count) assignments.

    40 setters x 75 questions = 3,000 questions.
    Group A = setters 1..20, Group B = setters 21..40.
    Each setter writes 7 or 8 questions per topic (5 topics x 8 + 5 topics x 7 = 75).
    Each (group, topic) has 10 setters writing 8 and 10 writing 7 => 150 questions.
    """
    assignments: list[tuple[int, int, str, int]] = []
    for s_idx in range(40):
        setter = s_idx + 1
        group = "A" if setter <= 20 else "B"
        local_s = s_idx % 20
        for t_idx in range(10):
            cnt = 8 if (t_idx + local_s) % 2 == 0 else 7
            assignments.append((setter, t_idx, group, cnt))
    return assignments


def _unique_org(rng: random.Random, q_id: int) -> tuple[str, str, str]:
    p1 = rng.choice(_SYSTEM_PREFIXES)
    p2 = rng.choice(_SYSTEM_SUFFIXES)
    h = hashlib.sha256(f"org-{q_id}-{rng.randrange(10**9)}".encode()).hexdigest().upper()
    org = f"{p1}-{h[:4]} Labs"
    sys_name = f"{p2}{h[4:8]}-{q_id:04d}"
    code = f"SPEC-{h[8:12]}-{q_id}"
    return org, sys_name, code


def validate_bank_distinctness(bank: list[dict], threshold: float = 80.0) -> float:
    """Validate that every stem's max RapidFuzz token_set_ratio vs 5 nearest TF-IDF neighbours < threshold."""
    stems = [q["text"] for q in bank]
    vec = TfidfVectorizer(ngram_range=(1, 2), lowercase=True)
    X = vec.fit_transform(stems)
    # Cosine similarity matrix (3000 x 3000 float32 is ~36 MB, fast dot product)
    sim = (X @ X.T).toarray()
    np.fill_diagonal(sim, -1.0)
    top5 = np.argpartition(sim, -5, axis=1)[:, -5:]

    max_ratio = 0.0
    worst_pair: tuple[int, int] = (-1, -1)
    for i in range(len(stems)):
        s_i = stems[i]
        for j in top5[i]:
            score = float(fuzz.token_set_ratio(s_i, stems[int(j)]))
            if score > max_ratio:
                max_ratio = score
                worst_pair = (i, int(j))

    if max_ratio >= threshold:
        raise ValueError(
            f"Bank distinctness constraint failed: max token_set_ratio={max_ratio:.2f} >= {threshold} "
            f"(q_ids {bank[worst_pair[0]]['id']} and {bank[worst_pair[1]]['id']})"
        )
    return max_ratio


def generate_bank(rng_seed: int = 2026) -> list[dict]:
    """Generate 3,000 synthetic questions across 10 topics and 40 setters."""
    rng = random.Random(rng_seed)
    np_rng = np.random.default_rng(rng_seed)

    # First collect the 3,000 (setter, topic_idx, group) slots in deterministic order
    slots: list[tuple[int, int, str]] = []
    for setter, t_idx, group, cnt in _setter_assignments():
        for _ in range(cnt):
            slots.append((setter, t_idx, group))

    # Shuffle slots deterministically so q_ids 1..3000 mix topics and setters
    rng.shuffle(slots)

    # Pick ~10% (300) questions to be non-permutable (All of the above / numeric)
    non_perm_indices = set(rng.sample(range(3000), 300))

    # Pre-assign unique (opening_idx, mech_idx) per topic (16*10 = 160 -> expand with verb/ask or 32*10)
    # Use (opening_idx, ask_idx, mech_idx) uniquely per topic by cycling 300 distinct tuples
    topic_triples: dict[int, list[tuple[int, int, int]]] = {}
    for t_idx in range(10):
        all_triples = [
            (oi, ai, mi)
            for oi in range(len(_OPENINGS))
            for ai in range(len(_ASKS))
            for mi in range(10)
        ]
        rng.shuffle(all_triples)
        topic_triples[t_idx] = all_triples[:300]

    raw_questions: list[dict] = []
    for idx, (setter, t_idx, group) in enumerate(slots):
        q_id = idx + 1
        topic = TOPICS[t_idx]
        spec = _TOPIC_SPECS[topic]
        actors = spec["actors"]
        mechanisms = spec["mechanisms"]

        oi, ai, mech_idx = topic_triples[t_idx].pop()
        actor = rng.choice(actors)
        mech_name, correct_fact, distractors = mechanisms[mech_idx]
        org, sys_name, code = _unique_org(rng, q_id)
        env = rng.choice(_ENV_KINDS)
        trig = rng.choice(_TRIGGERS)
        na = rng.choice(_NOUNS_A)
        nb = rng.choice(_NOUNS_B)
        qual = rng.choice(_QUALIFIERS)
        verb = rng.choice(_VERBS)
        scope = rng.choice(_SCOPES)
        dom = rng.choice(_DOMAINS)
        metric = rng.choice(_METRICS)
        opening = _OPENINGS[oi].format(org=org, sys=sys_name, code=code, trig=trig, env=env)
        ask = _ASKS[ai]
        uniq_tag = f"trace-{code.lower()}-{rng.randint(100, 999)}ms-v{rng.randint(1, 9)}"

        stem = (
            f"{opening} {actor} {verb} {mech_name} across {dom} {na} "
            f"({scope}, {metric} {rng.randint(10, 999)}, {uniq_tag}) countering {nb} {qual}. {ask}"
        )

        is_non_perm = idx in non_perm_indices
        if is_non_perm:
            if idx % 2 == 0:
                # Numeric option set (non-permutable)
                base_val = 64 * (1 + (idx % 4))
                correct_text = f"{base_val * 2} ms threshold in {code}"
                opts = [
                    f"{base_val} ms threshold in {code}",
                    correct_text,
                    f"{base_val * 4} ms threshold in {code}",
                    f"{base_val * 8} ms threshold in {code}",
                ]
            else:
                # "All of the above" style (non-permutable)
                correct_text = "All of the above"
                opts = [
                    f"It {correct_fact}",
                    f"It instruments {sys_name} metrics under {code}",
                    f"It logs audit metadata for {org}",
                    correct_text,
                ]
        else:
            correct_text = f"It {correct_fact}."
            d_list = [f"It {d}." for d in distractors]
            opts = [correct_text] + d_list

        # Canonical alphabetical order
        canonical_opts = sorted(opts)
        correct_idx = canonical_opts.index(correct_text)

        # Synthetic setter & system difficulty on 1..5 scale
        d_system = float(np.clip(np_rng.normal(3.0, 0.85), 1.0, 5.0))
        if idx % 17 == 0:
            # Intentional ~6% discrepancy >= 1.5
            shift = 1.65 if d_system <= 3.0 else -1.65
            d_setter = float(np.clip(d_system + shift, 1.0, 5.0))
        else:
            d_setter = float(np.clip(d_system + np_rng.normal(0.0, 0.45), 1.0, 5.0))

        d_eff = 0.4 * d_setter + 0.6 * d_system

        raw_questions.append(
            {
                "id": q_id,
                "topic": topic,
                "setter": setter,
                "group": group,
                "d_setter": round(d_setter, 4),
                "d_system": round(d_system, 4),
                "difficulty": round(d_eff, 6),
                "bucket": "medium",  # filled below by rank within (group, topic)
                "text": stem,
                "options": canonical_opts,
                "correct_idx": correct_idx,
                "permutable": not is_non_perm,
            }
        )

    # Assign easy (50) / medium (67) / hard (33) by rank within each (group, topic)
    for group in ("A", "B"):
        for topic in TOPICS:
            subset = [q for q in raw_questions if q["group"] == group and q["topic"] == topic]
            subset.sort(key=lambda q: (q["difficulty"], q["id"]))
            for rank, q in enumerate(subset):
                if rank < 50:
                    q["bucket"] = "easy"
                elif rank < 117:
                    q["bucket"] = "medium"
                else:
                    q["bucket"] = "hard"

    # Sort by id 1..3000
    raw_questions.sort(key=lambda q: q["id"])
    return raw_questions


def generate_centers() -> list[dict]:
    """Generate 500 exam centers: 1..400 online, 401..500 offline."""
    return [
        {"id": c, "mode": "online" if c <= 400 else "offline"}
        for c in range(1, 501)
    ]
