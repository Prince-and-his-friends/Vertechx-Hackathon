"""FastAPI app: mounts every router under /api and serves the built PWA (single origin).

Owner: Bhavaneeth. Run:  uvicorn backend.main:app --host 0.0.0.0 --port 8000 --workers 1
"""
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse, JSONResponse

from backend import database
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
    yield


app = FastAPI(title="GHOST PAPER", lifespan=lifespan)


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
