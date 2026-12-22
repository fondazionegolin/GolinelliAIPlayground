"""Foreground presence → platform visits (accessi e permanenza, research report).

Clients ping while the page is open *and visible* (teachers every ~60 s, students through their 30 s heartbeat). A ping
extends the actor's latest visit if it was seen less than ``VISIT_GAP`` ago, otherwise it opens a new visit. Hidden tabs
do not ping, so the time measured is time with the platform in front of the user, not time with a tab left open.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.platform_visit import PlatformVisit

VISIT_GAP = timedelta(minutes=5)
PING_CREDIT = timedelta(seconds=60)  # time credited to the last ping of a visit (it stands for the interval that follows it)
MIN_UPDATE_INTERVAL = timedelta(seconds=20)


async def record_presence(db: AsyncSession, *, actor_type: str, user_id=None, student_id=None, tenant_id=None, session_id=None) -> None:
    """Extend or open the actor's current visit. Commits nothing: the caller owns the transaction."""
    actor_id = user_id or student_id
    if actor_id is None:
        return
    now = datetime.now(timezone.utc)
    # Two tabs pinging at once must not open two visits.
    await db.execute(text("SELECT pg_advisory_xact_lock(hashtext(:k))"), {"k": f"visit:{actor_id}"})
    column = PlatformVisit.user_id if user_id else PlatformVisit.student_id
    visit = (await db.execute(
        select(PlatformVisit).where(column == actor_id, PlatformVisit.last_seen_at >= now - VISIT_GAP)
        .order_by(PlatformVisit.last_seen_at.desc()).limit(1)
    )).scalar_one_or_none()
    if visit:
        last = visit.last_seen_at if visit.last_seen_at.tzinfo else visit.last_seen_at.replace(tzinfo=timezone.utc)
        if now - last >= MIN_UPDATE_INTERVAL:
            visit.last_seen_at = now
            visit.pings = (visit.pings or 0) + 1
        return
    db.add(PlatformVisit(actor_type=actor_type, user_id=user_id, student_id=student_id, tenant_id=tenant_id,
                         session_id=session_id, started_at=now, last_seen_at=now, pings=1))


def visit_duration_sql():
    """Seconds of a visit, crediting the last ping with its interval."""
    return func.extract("epoch", PlatformVisit.last_seen_at - PlatformVisit.started_at) + PING_CREDIT.total_seconds()
