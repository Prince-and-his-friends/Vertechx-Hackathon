"""C0 smoke test (owner: Bhavaneeth): the app imports and /api/health answers."""
from fastapi.testclient import TestClient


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
