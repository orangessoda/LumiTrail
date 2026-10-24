"""Create a portable backup for the local owner."""

import shutil
import sqlite3
import tempfile
from datetime import datetime
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse
from sqlalchemy.engine import make_url
from starlette.background import BackgroundTask

from app.core.config import get_settings
from app.api.sharing import require_local_origin


router = APIRouter(prefix="/backups", tags=["backups"], dependencies=[Depends(require_local_origin)])


@router.get("/export", response_class=FileResponse)
def export_backup() -> FileResponse:
    settings = get_settings()
    database_url = make_url(settings.database_url)
    if not database_url.drivername.startswith("sqlite") or database_url.database in (None, ":memory:"):
        raise HTTPException(status_code=501, detail="当前数据库暂不支持完整备份")

    database_path = Path(database_url.database).resolve()
    if not database_path.is_file():
        raise HTTPException(status_code=404, detail="本地数据库不存在")

    temporary_dir = Path(tempfile.mkdtemp(prefix="lumitrail-backup-", dir=settings.storage_dir.resolve()))
    snapshot_path = temporary_dir / "lumitrail.db"
    archive_path = temporary_dir / "lumitrail.zip"
    media_roots = {
        "originals": settings.originals_dir.resolve(),
        "medium": settings.medium_dir.resolve(),
        "thumbs": settings.thumbs_dir.resolve(),
    }

    try:
        with sqlite3.connect(database_path) as source, sqlite3.connect(snapshot_path) as snapshot:
            source.backup(snapshot)

        with sqlite3.connect(snapshot_path) as snapshot, ZipFile(archive_path, "w", compression=ZIP_STORED) as archive:
            archive.write(snapshot_path, "lumitrail.db")
            added: set[str] = set()
            for original, medium, thumb in snapshot.execute(
                "SELECT original_path, medium_path, thumb_path FROM photos"
            ):
                for kind, stored_path in (("originals", original), ("medium", medium), ("thumbs", thumb)):
                    file_path = Path(stored_path).resolve()
                    root = media_roots[kind]
                    if not file_path.is_relative_to(root) or not file_path.is_file():
                        raise HTTPException(status_code=409, detail="有照片文件缺失，无法生成完整备份")
                    archive_name = f"{kind}/{file_path.relative_to(root).as_posix()}"
                    if archive_name not in added:
                        archive.write(file_path, archive_name)
                        added.add(archive_name)
    except Exception:
        shutil.rmtree(temporary_dir, ignore_errors=True)
        raise

    filename = f"lumitrail-backup-{datetime.now():%Y%m%d-%H%M%S}.zip"
    return FileResponse(
        archive_path,
        media_type="application/zip",
        filename=filename,
        headers={"Cache-Control": "private, no-store"},
        background=BackgroundTask(shutil.rmtree, temporary_dir, ignore_errors=True),
    )
