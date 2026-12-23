"""Minimal static server for the Brick Label Studio marketing site.

Serves the Vite build in ``dist/`` with SPA fallback. No API routes, no
catalog, no accounts. Editable page content is fetched client-side from the
app API, not from this process.
"""

from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

DIST = (Path(__file__).resolve().parent / "dist").resolve()
INDEX = DIST / "index.html"

app = FastAPI(title="Brick Label Studio marketing", docs_url=None, redoc_url=None, openapi_url=None)


@app.get("/health")
def health() -> JSONResponse:
    return JSONResponse({"status": "ok", "built": INDEX.is_file()})


if (DIST / "assets").is_dir():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")


@app.api_route("/api", methods=["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"], include_in_schema=False)
@app.api_route("/api/{api_path:path}", methods=["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"], include_in_schema=False)
def api_not_found() -> None:
    # The marketing site has no API. Editable content is served by the app.
    raise HTTPException(status_code=404, detail="Not found")


@app.get("/{full_path:path}", include_in_schema=False)
def spa(full_path: str) -> FileResponse:
    if not INDEX.is_file():
        raise HTTPException(status_code=503, detail="Site not built. Run npm run build.")

    candidate = (DIST / full_path).resolve()
    if full_path and candidate.is_file() and candidate.is_relative_to(DIST):
        return FileResponse(candidate)

    # Paths with a file extension that do not exist are real 404s, not routes.
    if Path(full_path).suffix:
        raise HTTPException(status_code=404, detail="Not found")

    return FileResponse(INDEX, headers={"Cache-Control": "no-cache"})
