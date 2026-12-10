"""C0+C3 smoke and contract alignment tests (owner: Bhavaneeth)."""
from pathlib import Path

from fastapi.testclient import TestClient

DIST = Path(__file__).resolve().parents[2] / "frontend" / "dist"


def test_health():
    from backend.main import app

    with TestClient(app) as client:
        assert client.get("/api/health").json() == {"ok": True}


def test_unknown_api_path_is_404_not_spa():
    from backend.main import app

    with TestClient(app) as client:
        r = client.get("/api/does-not-exist")
        assert r.status_code == 404
        assert r.json()["detail"]["error"] == "NOT_FOUND"


def test_timelock_p2_routes_return_404_when_off(monkeypatch):
    from backend.main import app

    monkeypatch.setenv("TIMELOCK", "off")
    with TestClient(app) as client:
        r = client.post("/api/timelock/demo", json={"text": "hello"})
        assert r.status_code == 404


def test_spa_dist_and_path_traversal_guard():
    from backend.main import app

    if not (DIST / "index.html").is_file():
        return
    with TestClient(app) as client:
        for path in ("/", "/hq", "/trustee", "/forensics", "/audit", "/center/401", "/manifest.webmanifest", "/sw.js"):
            r = client.get(path)
            assert r.status_code == 200, f"{path} returned {r.status_code}"
        traversal = client.get("/../backend/config.py")
        assert traversal.status_code in (200, 404)
        assert "ADMIN_PASSWORD" not in traversal.text


def test_api_contract_routes_registered():
    from backend.main import app

    mounted = set()
    for route in app.routes:
        path = getattr(route, "path", None)
        methods = getattr(route, "methods", None) or set()
        if path and path.startswith("/api"):
            for m in methods:
                if m in ("GET", "POST"):
                    mounted.add((m, path))

    expected = {
        ("GET", "/api/health"),
        ("POST", "/api/auth/login"),
        ("GET", "/api/challenge"),
        ("GET", "/api/status"),
        ("GET", "/api/centers/{c}/sync"),
        ("POST", "/api/quorum/{epoch}/shares"),
        ("POST", "/api/compromise"),
        ("GET", "/api/release/{epoch}/{c}"),
        ("GET", "/api/release/{epoch}/{c}/codes"),
        ("POST", "/api/receipts"),
        ("POST", "/api/archive/close"),
        ("POST", "/api/admin/reset"),
        ("POST", "/api/admin/close-exam"),
        ("POST", "/api/admin/audit-done"),
        ("POST", "/api/admin/anchor-ref"),
        ("GET", "/api/fairness"),
        ("GET", "/api/anchor"),
        ("GET", "/api/merkle/proof/{c}/{v}"),
        ("GET", "/api/forensics/presets"),
        ("POST", "/api/forensics/analyze"),
        ("POST", "/api/forensics/tamper"),
        ("GET", "/api/audit"),
        ("POST", "/api/audit/verify"),
    }
    missing = expected - mounted
    assert not missing, f"Missing API routes from api_contract.md: {missing}"
