from datetime import datetime

from fastapi import Depends, Header, HTTPException
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.models import ShareInvite


def creator_invite_id(
    invite_id: int | None = Header(default=None, alias="X-LumiTrail-Invite"),
    db: Session = Depends(get_db),
) -> int | None:
    if invite_id is None:
        return None
    invite = db.get(ShareInvite, invite_id)
    if (
        invite is None
        or invite.role != "collaborator"
        or invite.revoked_at is not None
        or invite.redeemed_at is None
        or invite.expires_at <= datetime.utcnow()
    ):
        raise HTTPException(status_code=403, detail="邀请身份已失效")
    return invite.id
