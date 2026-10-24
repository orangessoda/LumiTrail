"""Owner-only sharing controls, served by the loopback-only local backend."""

import hashlib
import os
import secrets
import shutil
import subprocess
import sys
import threading
import time
from datetime import datetime, timedelta
from pathlib import Path

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.db.session import SessionLocal, get_db
from app.models import ShareInvite, ShareSession, ShareState
from app.share_labels import clean_label, label_key


def require_local_origin(request: Request) -> None:
    origin = request.headers.get("origin")
    allowed = {
        "http://127.0.0.1:42173",
        "http://localhost:42173",
        "http://127.0.0.1:42174",
        "http://localhost:42174",
    }
    if origin and origin not in allowed:
        raise HTTPException(status_code=403, detail="只能从本机觅光页面管理分享")
    if request.headers.get("sec-fetch-site") == "cross-site":
        raise HTTPException(status_code=403, detail="只能从本机觅光页面管理分享")


router = APIRouter(prefix="/share", tags=["sharing"], dependencies=[Depends(require_local_origin)])
ROOT = Path(__file__).resolve().parents[3]
GATEWAY_URL = "http://127.0.0.1:42175"
LOG_DIR = ROOT / "run-logs"


class InviteCreate(BaseModel):
    label: str = Field(min_length=1, max_length=128)
    role: str


class ShareManager:
    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.gateway: subprocess.Popen | None = None
        self.tunnel: subprocess.Popen | None = None
        self.public_url: str | None = None

    def status(self) -> dict[str, str | bool | None]:
        with self.lock:
            active = (
                self.gateway is not None
                and self.gateway.poll() is None
                and self.tunnel is not None
                and self.tunnel.poll() is None
                and self.public_url is not None
            )
            if not active and (self.gateway is not None or self.tunnel is not None):
                self._stop_processes()
                self._revoke_access()
            return {"active": bool(active), "url": self.public_url if active else None}

    def start(self) -> dict[str, str | bool | None]:
        with self.lock:
            if self.status()["active"]:
                return self.status()

            npm = shutil.which("npm.cmd" if os.name == "nt" else "npm")
            ngrok = shutil.which("ngrok")
            if not npm:
                raise HTTPException(status_code=503, detail="未找到 npm，请先安装 Node.js")
            if not ngrok:
                raise HTTPException(status_code=503, detail="未找到 ngrok，请先安装并配置 ngrok")

            build = subprocess.run(
                [npm, "run", "build"],
                cwd=ROOT / "frontend",
                capture_output=True,
                text=True,
                timeout=180,
                check=False,
            )
            if build.returncode != 0:
                raise HTTPException(status_code=500, detail="分享页面构建失败，请在前端目录运行 npm run build 查看原因")

            LOG_DIR.mkdir(exist_ok=True)
            flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
            try:
                with (LOG_DIR / "share-gateway.log").open("ab") as log:
                    self.gateway = subprocess.Popen(
                        [sys.executable, "-m", "uvicorn", "app.share_gateway:app", "--app-dir", "backend", "--host", "127.0.0.1", "--port", "42175"],
                        cwd=ROOT,
                        stdout=log,
                        stderr=subprocess.STDOUT,
                        creationflags=flags,
                    )
                deadline = time.monotonic() + 20
                while time.monotonic() < deadline:
                    if self.gateway.poll() is not None:
                        raise RuntimeError("分享入口启动失败")
                    try:
                        response = httpx.get(f"{GATEWAY_URL}/share/health", timeout=1)
                        if response.status_code == 200 and response.json().get("service") == "lumitrail-share":
                            break
                    except httpx.HTTPError:
                        pass
                    time.sleep(0.3)
                else:
                    raise RuntimeError("分享入口启动超时")

                with (LOG_DIR / "share-tunnel.log").open("ab") as log:
                    self.tunnel = subprocess.Popen(
                        [ngrok, "http", GATEWAY_URL, "--log=stdout", "--log-format=json"],
                        cwd=ROOT,
                        stdout=log,
                        stderr=subprocess.STDOUT,
                        creationflags=flags,
                    )
                deadline = time.monotonic() + 30
                while time.monotonic() < deadline:
                    if self.tunnel.poll() is not None:
                        raise RuntimeError("ngrok 隧道启动失败，请检查账号和网络")
                    try:
                        response = httpx.get("http://127.0.0.1:4040/api/tunnels", timeout=1)
                        response.raise_for_status()
                        for tunnel in response.json().get("tunnels", []):
                            address = str(tunnel.get("config", {}).get("addr", ""))
                            url = str(tunnel.get("public_url", ""))
                            if "42175" in address and url.startswith("https://"):
                                self.public_url = url
                                with SessionLocal() as db:
                                    state = db.get(ShareState, 1)
                                    if state is None:
                                        state = ShareState(id=1, active=True)
                                        db.add(state)
                                    else:
                                        state.active = True
                                    db.commit()
                                return self.status()
                    except (httpx.HTTPError, ValueError, KeyError):
                        pass
                    time.sleep(0.5)
                raise RuntimeError("未能获取 ngrok 公网网址")
            except Exception as exc:
                self._stop_processes()
                raise HTTPException(status_code=502, detail=f"分享启动失败：{exc}。请查看 run-logs/ 中的分享日志") from exc

    def _stop_processes(self) -> None:
        for process in (self.tunnel, self.gateway):
            if process is not None and process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)
        self.tunnel = None
        self.gateway = None
        self.public_url = None

    def _revoke_access(self) -> None:
        now = datetime.utcnow()
        with SessionLocal() as db:
            state = db.get(ShareState, 1)
            if state is not None:
                state.active = False
            db.execute(update(ShareInvite).where(ShareInvite.revoked_at.is_(None)).values(revoked_at=now))
            db.query(ShareSession).delete()
            db.commit()

    def stop(self) -> None:
        with self.lock:
            self._stop_processes()
            self._revoke_access()


manager = ShareManager()


@router.get("/viewer")
def local_viewer() -> dict[str, str | None]:
    return {"role": "owner", "invite_id": None, "label": "我"}


@router.get("/status")
def share_status() -> dict[str, str | bool | None]:
    return manager.status()


@router.post("/start")
def start_share() -> dict[str, str | bool | None]:
    return manager.start()


@router.post("/stop")
def stop_share() -> dict[str, str | bool | None]:
    manager.stop()
    return {"active": False, "url": None}


@router.get("/invitations")
def list_invitations(db: Session = Depends(get_db)) -> list[dict[str, object]]:
    invitations = db.scalars(
        select(ShareInvite).where(ShareInvite.deleted_at.is_(None)).order_by(ShareInvite.created_at.desc())
    )
    return [
        {
            "id": invite.id,
            "label": invite.label,
            "role": invite.role,
            "created_at": invite.created_at.isoformat(),
            "expires_at": invite.expires_at.isoformat(),
            "redeemed": invite.redeemed_at is not None,
            "revoked": invite.revoked_at is not None,
        }
        for invite in invitations
    ]


@router.post("/invitations", status_code=201)
def create_invitation(payload: InviteCreate, db: Session = Depends(get_db)) -> dict[str, object]:
    if not manager.status()["active"]:
        raise HTTPException(status_code=409, detail="请先开始分享")
    if payload.role not in ("guest", "collaborator"):
        raise HTTPException(status_code=400, detail="邀请身份无效")
    label = clean_label(payload.label)
    if not label or len(label) > 128:
        raise HTTPException(status_code=400, detail="请填写邀请备注")
    key = label_key(label)
    existing_id = db.scalar(select(ShareInvite.id).where(
        ShareInvite.label_key == key,
        ShareInvite.deleted_at.is_(None),
    ))
    if existing_id is not None:
        raise HTTPException(status_code=409, detail="身份名称已存在，请使用原身份的“重新邀请”")
    code = secrets.token_urlsafe(18)
    invite = ShareInvite(
        label=label,
        label_key=key,
        role=payload.role,
        code_hash=hashlib.sha256(code.encode("utf-8")).hexdigest(),
        expires_at=datetime.utcnow() + timedelta(days=7),
    )
    db.add(invite)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=409, detail="身份名称已存在，请使用原身份的“重新邀请”") from exc
    db.refresh(invite)
    return {"id": invite.id, "code": code, "role": invite.role, "label": invite.label, "url": manager.public_url}


@router.delete("/invitations/{invite_id}", status_code=204)
def revoke_invitation(invite_id: int, db: Session = Depends(get_db)) -> None:
    invite = db.get(ShareInvite, invite_id)
    if invite is None or invite.deleted_at is not None:
        raise HTTPException(status_code=404, detail="邀请不存在")
    invite.revoked_at = datetime.utcnow()
    db.commit()


@router.post("/invitations/{invite_id}/renew")
def renew_invitation(invite_id: int, db: Session = Depends(get_db)) -> dict[str, object]:
    if not manager.status()["active"]:
        raise HTTPException(status_code=409, detail="请先开始分享")
    invite = db.get(ShareInvite, invite_id)
    if invite is None or invite.deleted_at is not None:
        raise HTTPException(status_code=404, detail="邀请不存在")
    code = secrets.token_urlsafe(18)
    invite.code_hash = hashlib.sha256(code.encode("utf-8")).hexdigest()
    invite.expires_at = datetime.utcnow() + timedelta(days=7)
    invite.redeemed_at = None
    invite.revoked_at = None
    db.query(ShareSession).filter(ShareSession.invite_id == invite.id).delete()
    db.commit()
    return {"id": invite.id, "code": code, "role": invite.role, "label": invite.label, "url": manager.public_url}


@router.delete("/invitations/{invite_id}/identity", status_code=204)
def delete_identity(invite_id: int, db: Session = Depends(get_db)) -> None:
    invite = db.get(ShareInvite, invite_id)
    if invite is None or invite.deleted_at is not None:
        raise HTTPException(status_code=404, detail="身份不存在")
    now = datetime.utcnow()
    invite.revoked_at = now
    invite.deleted_at = now
    db.query(ShareSession).filter(ShareSession.invite_id == invite.id).delete()
    db.commit()
