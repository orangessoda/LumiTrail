from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from sqlalchemy import inspect, text

from app.api import backups, cities, geocoding, photos, places, sharing
from app.core.config import get_settings
from app.db.session import engine
from app.models import Base
from app.services.images import ensure_storage_dirs
from app.db.session import SessionLocal
from app.models import ShareState
from app.share_labels import clean_label, label_key


settings = get_settings()
app = FastAPI(title=settings.app_name)

def ensure_runtime_schema() -> None:
    inspector = inspect(engine)
    tables = set(inspector.get_table_names())
    if "share_invites" in tables:
        invite_columns = {column["name"] for column in inspector.get_columns("share_invites")}
        if "deleted_at" not in invite_columns:
            with engine.begin() as connection:
                connection.execute(text("ALTER TABLE share_invites ADD COLUMN deleted_at DATETIME"))
        if "label_key" not in invite_columns:
            with engine.begin() as connection:
                connection.execute(text("ALTER TABLE share_invites ADD COLUMN label_key VARCHAR(160)"))
        with engine.begin() as connection:
            rows = connection.execute(text(
                "SELECT id, label, role, deleted_at FROM share_invites ORDER BY created_at DESC, id DESC"
            )).mappings().all()
            used: set[str] = set()
            for row in rows:
                label = clean_label(row["label"]) or f"身份 {row['id']}"
                key = label_key(label)
                if row["deleted_at"] is None:
                    if key in used:
                        role_name = "访客" if row["role"] == "guest" else "共创"
                        base = label
                        number = 1
                        while key in used:
                            suffix = f"（{role_name} {row['id']}{'-' + str(number) if number > 1 else ''}）"
                            label = f"{base[:128 - len(suffix)]}{suffix}"
                            key = label_key(label)
                            number += 1
                    used.add(key)
                connection.execute(
                    text("UPDATE share_invites SET label = :label, label_key = :key WHERE id = :id"),
                    {"label": label, "key": key, "id": row["id"]},
                )
            connection.execute(text(
                "CREATE UNIQUE INDEX IF NOT EXISTS uq_share_invites_visible_label_key "
                "ON share_invites(label_key) WHERE deleted_at IS NULL"
            ))
    for table in ("cities", "places", "photos"):
        if table not in tables:
            continue
        columns = {column["name"] for column in inspector.get_columns(table)}
        with engine.begin() as connection:
            if table == "photos" and "sort_order" not in columns:
                connection.execute(text("ALTER TABLE photos ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0"))
            if "created_by_invite_id" not in columns:
                connection.execute(text(f"ALTER TABLE {table} ADD COLUMN created_by_invite_id INTEGER"))


@app.on_event("startup")
def on_startup() -> None:
    settings.storage_dir.mkdir(parents=True, exist_ok=True)
    ensure_storage_dirs()
    Base.metadata.create_all(bind=engine)
    ensure_runtime_schema()
    with SessionLocal() as db:
        state = db.get(ShareState, 1)
        if state is not None:
            state.active = False
            db.commit()


@app.on_event("shutdown")
def on_shutdown() -> None:
    sharing.manager.stop()


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok", "app": settings.app_name, "service": "lumitrail"}


app.include_router(cities.router, prefix="/api")
app.include_router(geocoding.router, prefix="/api")
app.include_router(places.router, prefix="/api")
app.include_router(photos.router, prefix="/api")
app.include_router(backups.router, prefix="/api")
app.include_router(sharing.router, prefix="/api")

@app.get("/media/{kind}/{filename}")
def get_media(
    kind: str,
    filename: str,
) -> FileResponse:
    media_roots = {
        "thumbs": settings.thumbs_dir,
        "medium": settings.medium_dir,
        "originals": settings.originals_dir,
    }
    root = media_roots.get(kind)
    if root is None:
        raise HTTPException(status_code=404, detail="Media folder not found")

    resolved_root = root.resolve()
    file_path = (resolved_root / filename).resolve()
    if not file_path.is_relative_to(resolved_root):
        raise HTTPException(status_code=404, detail="Media file not found")
    if not file_path.exists() or not file_path.is_file():
        raise HTTPException(status_code=404, detail="Media file not found")
    return FileResponse(file_path)


def serve_frontend_file(path: str, allow_spa_fallback: bool) -> FileResponse:
    current_settings = get_settings()
    root = current_settings.frontend_dist_dir.resolve()
    index_path = root / "index.html"
    file_path = (root / path).resolve()

    if not file_path.is_relative_to(root):
        raise HTTPException(status_code=404, detail="Frontend file not found")

    if file_path.exists() and file_path.is_file():
        return FileResponse(file_path)
    if allow_spa_fallback and index_path.exists():
        return FileResponse(index_path)
    raise HTTPException(status_code=404, detail="Frontend build not found")


@app.get("/", include_in_schema=False)
def get_frontend_index() -> FileResponse:
    return serve_frontend_file("index.html", allow_spa_fallback=False)


@app.get("/assets/{path:path}", include_in_schema=False)
def get_frontend_asset(path: str) -> FileResponse:
    return serve_frontend_file(f"assets/{path}", allow_spa_fallback=False)


@app.get("/{path:path}", include_in_schema=False)
def get_frontend_route(path: str) -> FileResponse:
    if path == "api" or path.startswith("api/") or path == "media" or path.startswith("media/"):
        raise HTTPException(status_code=404, detail="Not found")
    return serve_frontend_file(path, allow_spa_fallback=True)
