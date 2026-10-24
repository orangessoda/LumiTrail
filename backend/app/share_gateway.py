"""Internet-facing, invite-gated proxy for the local LumiTrail app."""

import hashlib
import re
import secrets
import tempfile
import time
from datetime import datetime, timedelta
from pathlib import Path

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response
from pydantic import BaseModel
from sqlalchemy import select, update

from app.db.session import SessionLocal
from app.models import Photo, Place, ShareInvite, ShareSession, ShareState


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
BACKEND_URL = "http://127.0.0.1:42174"
COOKIE_NAME = "lumitrail_share_session"
SESSION_HOURS = 24
MAX_UPLOAD_BYTES = 200 * 1024 * 1024
CHUNK_BYTES = 4 * 1024 * 1024
UPLOAD_TTL_SECONDS = 3600
upload_dir = Path(tempfile.mkdtemp(prefix="lumitrail-share-"))
pending_uploads: dict[str, dict] = {}


def token_hash(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def current_invite(request: Request) -> ShareInvite | None:
    token = request.cookies.get(COOKIE_NAME)
    if not token:
        return None
    with SessionLocal() as db:
        state = db.get(ShareState, 1)
        if state is None or not state.active:
            return None
        session = db.scalar(select(ShareSession).where(ShareSession.token_hash == token_hash(token)))
        if session is None or session.expires_at <= datetime.utcnow():
            return None
        invite = session.invite
        if invite.revoked_at or invite.deleted_at or invite.expires_at <= datetime.utcnow():
            return None
        db.expunge(invite)
        return invite


LOGIN_HTML = """<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>进入觅光</title><style>
body{font-family:system-ui,sans-serif;background:#f7faf3;color:#17151a;display:grid;place-items:center;min-height:100vh;margin:0}
main{background:white;padding:32px;border-radius:14px;width:min(360px,calc(100vw - 32px));box-shadow:0 14px 34px #3a312e20}
input,button{box-sizing:border-box;width:100%;padding:12px;margin-top:12px;border-radius:8px;font:inherit}
input{border:1px solid #ccc}button{border:0;background:#c85a6d;color:white;cursor:pointer}p{color:#a84256}
</style></head><body><main><h1>觅光</h1><p>请输入分享者提供的一次性访问码。</p>
<form id="form"><input id="code" aria-label="访问码" autocomplete="one-time-code" required><button>进入</button></form>
<p id="error" role="alert"></p></main><script>
document.getElementById('form').addEventListener('submit',async e=>{e.preventDefault();
const error=document.getElementById('error');error.textContent='';
try{const r=await fetch('/share/redeem',{method:'POST',headers:{'Content-Type':'application/json'},
body:JSON.stringify({code:document.getElementById('code').value})});
if(!r.ok){const data=await r.json();throw new Error(data.detail||'验证失败')}
location.replace('/')}catch(err){error.textContent=err.message}});
</script></body></html>"""


class RedeemRequest(BaseModel):
    code: str


class UploadStart(BaseModel):
    filename: str
    size: int
    city_id: int
    place_id: int
    shot_at: str | None = None


def collaborator(request: Request) -> ShareInvite:
    invite = current_invite(request)
    if invite is None:
        raise HTTPException(status_code=401, detail="请重新输入访问码")
    if invite.role != "collaborator":
        raise HTTPException(status_code=403, detail="只有共创者可以上传")
    return invite


def clean_pending_uploads() -> None:
    for upload_id, item in list(pending_uploads.items()):
        if time.monotonic() - item["updated"] > UPLOAD_TTL_SECONDS:
            item["path"].unlink(missing_ok=True)
            pending_uploads.pop(upload_id, None)


def pending_upload(upload_id: str, invite_id: int) -> dict:
    item = pending_uploads.get(upload_id)
    if item is None or item["invite_id"] != invite_id:
        raise HTTPException(status_code=404, detail="上传任务不存在或已过期")
    return item


@app.post("/share/upload/start")
def start_upload(payload: UploadStart, request: Request) -> dict[str, str]:
    invite = collaborator(request)
    clean_pending_uploads()
    if not 0 < payload.size <= MAX_UPLOAD_BYTES or not payload.filename or len(payload.filename) > 255:
        raise HTTPException(status_code=400, detail="照片大小或文件名无效")
    if sum(item["invite_id"] == invite.id for item in pending_uploads.values()) >= 3:
        raise HTTPException(status_code=429, detail="请先完成当前上传")
    upload_id = secrets.token_urlsafe(24)
    path = upload_dir / upload_id
    path.touch()
    pending_uploads[upload_id] = {
        "invite_id": invite.id, "path": path, "size": payload.size,
        "received": 0, "filename": payload.filename,
        "city_id": payload.city_id, "place_id": payload.place_id,
        "shot_at": payload.shot_at, "updated": time.monotonic(),
    }
    return {"upload_id": upload_id}


@app.put("/share/upload/{upload_id}")
async def upload_chunk(upload_id: str, request: Request) -> dict[str, int]:
    invite = collaborator(request)
    item = pending_upload(upload_id, invite.id)
    try:
        offset = int(request.headers.get("x-upload-offset", "-1"))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="上传位置无效") from exc
    if offset != item["received"]:
        raise HTTPException(status_code=409, detail="上传位置不一致，请重试")
    if int(request.headers.get("content-length", "0")) > CHUNK_BYTES:
        raise HTTPException(status_code=413, detail="照片分块过大")
    chunk = await request.body()
    if offset != item["received"]:
        raise HTTPException(status_code=409, detail="上传位置不一致，请重试")
    if not chunk or len(chunk) > CHUNK_BYTES or item["received"] + len(chunk) > item["size"]:
        raise HTTPException(status_code=400, detail="照片分块无效")
    with item["path"].open("ab") as target:
        target.write(chunk)
    item["received"] += len(chunk)
    item["updated"] = time.monotonic()
    return {"received": item["received"]}


@app.get("/share/upload/{upload_id}")
def upload_status(upload_id: str, request: Request) -> dict[str, int]:
    invite = collaborator(request)
    item = pending_upload(upload_id, invite.id)
    return {"received": item["received"]}


@app.post("/share/upload/{upload_id}/finish")
async def finish_upload(upload_id: str, request: Request) -> Response:
    invite = collaborator(request)
    item = pending_upload(upload_id, invite.id)
    if item["received"] != item["size"]:
        raise HTTPException(status_code=409, detail="照片尚未传输完毕")
    try:
        with item["path"].open("rb") as source:
            async with httpx.AsyncClient(timeout=180) as client:
                upstream = await client.post(
                    f"{BACKEND_URL}/api/photos/upload",
                    data={
                        "city_id": item["city_id"],
                        "place_id": item["place_id"],
                        **({"shot_at": item["shot_at"]} if item["shot_at"] else {}),
                    },
                    files={"files": (item["filename"], source, "application/octet-stream")},
                    headers={"X-LumiTrail-Invite": str(invite.id)},
                )
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail="本机照片服务暂时不可用，请重试") from exc
    if upstream.is_success or 400 <= upstream.status_code < 500:
        item["path"].unlink(missing_ok=True)
        pending_uploads.pop(upload_id, None)
    return Response(upstream.content, status_code=upstream.status_code, media_type="application/json")


@app.get("/share/health")
def health() -> dict[str, str]:
    return {"service": "lumitrail-share"}


@app.get("/share/login", response_class=HTMLResponse)
def login() -> str:
    return LOGIN_HTML


@app.post("/share/redeem")
def redeem(payload: RedeemRequest) -> JSONResponse:
    code = payload.code.strip()
    if not code or len(code) > 128:
        raise HTTPException(status_code=400, detail="访问码无效")
    now = datetime.utcnow()
    with SessionLocal() as db:
        state = db.get(ShareState, 1)
        if state is None or not state.active:
            raise HTTPException(status_code=503, detail="分享已停止")
        invite = db.scalar(select(ShareInvite).where(ShareInvite.code_hash == token_hash(code)))
        if invite is None:
            raise HTTPException(status_code=401, detail="访问码无效或已使用")
        result = db.execute(
            update(ShareInvite)
            .where(
                ShareInvite.id == invite.id,
                ShareInvite.redeemed_at.is_(None),
                ShareInvite.revoked_at.is_(None),
                ShareInvite.deleted_at.is_(None),
                ShareInvite.expires_at > now,
            )
            .values(redeemed_at=now)
        )
        if result.rowcount != 1:
            db.rollback()
            raise HTTPException(status_code=401, detail="访问码无效或已使用")
        token = secrets.token_urlsafe(32)
        expiry = min(invite.expires_at, now + timedelta(hours=SESSION_HOURS))
        role, label = invite.role, invite.label
        db.add(ShareSession(invite_id=invite.id, token_hash=token_hash(token), expires_at=expiry))
        db.commit()
    response = JSONResponse({"role": role, "label": label})
    response.set_cookie(
        COOKIE_NAME,
        token,
        max_age=max(1, int((expiry - now).total_seconds())),
        httponly=True,
        secure=True,
        samesite="lax",
        path="/",
    )
    return response


def allowed_read(path: str) -> bool:
    if "\\" in path or (path and any(segment in ("", ".", "..") for segment in path.split("/"))):
        return False
    return (
        path in ("", "api/cities", "api/places", "api/photos", "api/geocoding/search")
        or re.fullmatch(r"api/(?:cities|places|photos)/\d+", path) is not None
        or re.fullmatch(r"assets/[A-Za-z0-9_./-]+", path) is not None
        or re.fullmatch(r"media/(?:thumbs|medium)/[A-Za-z0-9_.-]+", path) is not None
    )


def allowed_write(path: str, method: str, invite: ShareInvite, body: bytes) -> bool:
    if invite.role != "collaborator":
        return False
    if method == "POST":
        return path in ("api/cities", "api/places", "api/photos/upload")
    if method not in ("PATCH", "DELETE"):
        return False
    place_match = re.fullmatch(r"api/places/(\d+)", path)
    photo_match = re.fullmatch(r"api/photos/(\d+)", path)
    with SessionLocal() as db:
        if place_match:
            place = db.get(Place, int(place_match.group(1)))
            return place is not None and place.created_by_invite_id == invite.id
        if photo_match and method == "DELETE":
            photo = db.get(Photo, int(photo_match.group(1)))
            return photo is not None and photo.created_by_invite_id == invite.id
        if path == "api/photos/order" and method == "PATCH":
            try:
                import json

                data = json.loads(body)
                photo_ids = data["photo_ids"]
                place_id = int(data["place_id"])
                if not isinstance(photo_ids, list) or not photo_ids:
                    return False
                photos = list(db.scalars(select(Photo).where(Photo.id.in_(photo_ids))))
                return len(photos) == len(set(photo_ids)) and all(
                    photo.created_by_invite_id == invite.id and photo.place_id == place_id
                    for photo in photos
                )
            except (KeyError, TypeError, ValueError):
                return False
    return False


@app.api_route("/", methods=["GET", "HEAD", "POST", "PATCH", "DELETE", "PUT", "OPTIONS"])
@app.api_route("/{path:path}", methods=["GET", "HEAD", "POST", "PATCH", "DELETE", "PUT", "OPTIONS"])
async def proxy(request: Request, path: str = "") -> Response:
    invite = current_invite(request)
    if invite is None:
        if request.method in ("GET", "HEAD"):
            return RedirectResponse("/share/login", status_code=303)
        raise HTTPException(status_code=401, detail="请先输入访问码")

    if path == "api/share/viewer" and request.method == "GET":
        return JSONResponse({"role": invite.role, "invite_id": invite.id, "label": invite.label})

    body = await request.body() if request.method not in ("GET", "HEAD") else b""
    if len(body) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="上传文件过大")
    if request.method in ("GET", "HEAD"):
        if not allowed_read(path):
            raise HTTPException(status_code=404, detail="页面不存在")
    elif not allowed_write(path, request.method, invite, body):
        raise HTTPException(status_code=403, detail="当前身份没有修改权限")

    headers = {}
    if request.headers.get("content-type"):
        headers["content-type"] = request.headers["content-type"]
    if request.method not in ("GET", "HEAD"):
        headers["X-LumiTrail-Invite"] = str(invite.id)
    target = f"{BACKEND_URL}/{path}"
    if request.url.query:
        target += f"?{request.url.query}"
    try:
        async with httpx.AsyncClient(timeout=120) as client:
            upstream = await client.request(request.method, target, content=body, headers=headers)
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail="本机觅光服务暂时不可用") from exc
    response_headers = {"Cache-Control": "private, no-store"}
    if "content-type" in upstream.headers:
        response_headers["Content-Type"] = upstream.headers["content-type"]
    return Response(content=upstream.content, status_code=upstream.status_code, headers=response_headers)
