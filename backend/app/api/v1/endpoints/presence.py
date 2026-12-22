"""Foreground presence ping of signed-in platform users (teachers, admins): feeds «accessi e permanenza» in the report.

Students are tracked through their existing ``/student/heartbeat``.
"""
from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.database import get_db
from app.models.enums import UserRole
from app.models.user import User
from app.services.platform_presence import record_presence

router = APIRouter()


@router.post("/ping")
async def presence_ping(user: Annotated[User, Depends(get_current_user)], db: Annotated[AsyncSession, Depends(get_db)]) -> dict:
    actor = "teacher" if user.role == UserRole.TEACHER else "admin" if user.role == UserRole.ADMIN else str(getattr(user.role, "value", user.role)).lower()
    await record_presence(db, actor_type=actor, user_id=user.id, tenant_id=user.tenant_id)
    await db.commit()
    return {"ok": True}
