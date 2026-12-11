"""FastAPI app: mounts every router under /api and serves the built PWA (single origin).

Owner: Bhavaneeth. Run:  uvicorn backend.main:app --host 0.0.0.0 --port 8000 --workers 1
"""
import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse

from backend import auth, config, database
from backend.routers import (
    admin_routes,
    audit_routes,
    auth_routes,
    forensics_routes,
    paper_routes,
    release_routes,
)

DIST = (Path(__file__).resolve().parent.parent / "frontend" / "dist").resolve()


@asynccontextmanager
async def lifespan(app: FastAPI):
    database.init_db()  # Zaahid: create the schema (CONTRACT §8); the stub does nothing
    cfg = config.settings()
    if cfg.admin_password or cfg.analyst_password:
        auth.ensure_users()
    yield


# API docs expose the full endpoint map (free recon for an attacker): off unless GHOST_DOCS=1.
_DOCS = os.environ.get("GHOST_DOCS") == "1"
app = FastAPI(
    title="GHOST PAPER",
    lifespan=lifespan,
    docs_url="/api/docs" if _DOCS else None,
    redoc_url=None,
    openapi_url="/api/openapi.json" if _DOCS else None,
)

# Strict same-origin policy: no third-party scripts, styles, fonts or API calls; no framing.
_CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; media-src 'self' blob:; "
    "worker-src 'self' blob:; manifest-src 'self'; frame-ancestors 'none'; base-uri 'self'; "
    "form-action 'self'; object-src 'none'"
)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    h = response.headers
    h["Content-Security-Policy"] = _CSP
    h["X-Content-Type-Options"] = "nosniff"
    h["X-Frame-Options"] = "DENY"
    h["Referrer-Policy"] = "no-referrer"
    h["Permissions-Policy"] = "camera=(self), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()"
    h["Cross-Origin-Opener-Policy"] = "same-origin"
    h["Cross-Origin-Resource-Policy"] = "same-origin"
    h["X-Robots-Tag"] = "noindex, nofollow, noarchive"  # keep the tunnel out of search engines / OSINT crawls
    if request.url.path.startswith("/api/"):
        h["Cache-Control"] = "no-store"  # tokens, codes and status never land in browser/CDN caches
    if request.headers.get("x-forwarded-proto") == "https" or request.url.scheme == "https":
        h["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    return response


@app.get("/api/health")
def health():
    return {"ok": True}


for module in (auth_routes, release_routes, admin_routes, paper_routes, forensics_routes, audit_routes):
    app.include_router(module.router, prefix="/api")


@app.get("/{full_path:path}", include_in_schema=False)
def spa(full_path: str):
    """Static files from frontend/dist, with an SPA fallback to index.html (never for /api)."""
    if full_path == "api" or full_path.startswith("api/"):
        return JSONResponse({"detail": {"error": "NOT_FOUND", "message": "unknown API path"}}, status_code=404)
    if full_path:
        candidate = (DIST / full_path).resolve()
        if candidate.is_file() and DIST in candidate.parents:
            return FileResponse(candidate)
    index = DIST / "index.html"
    if index.is_file():
        return FileResponse(index)
    return JSONResponse(
        {"detail": {"error": "NOT_FOUND", "message": "frontend not built: cd frontend && npm ci && npm run build"}},
        status_code=404,
    )
