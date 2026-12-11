#!/usr/bin/env python3
"""Move inline (data URL) profile avatars into MinIO as 256px thumbnails.

Rows whose image cannot be decoded are cleared (they would be dropped from
socket payloads anyway). Run with --dry-run first to see what would change.

    docker compose exec api python scripts/migrate_inline_avatars.py --dry-run
    docker compose exec api python scripts/migrate_inline_avatars.py
"""
import argparse
import asyncio
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from fastapi import HTTPException
from sqlalchemy import select

from app.core.database import AsyncSessionLocal
from app.models.session import SessionStudent
from app.models.user import User
from app.services.avatar_service import decode_data_url, store_avatar_image


async def migrate(dry_run: bool) -> None:
    async with AsyncSessionLocal() as db:
        for model, prefix in ((SessionStudent, "students"), (User, "teachers")):
            rows = (await db.execute(select(model).where(model.avatar_url.like("data:%")))).scalars().all()
            for row in rows:
                before = len(row.avatar_url)
                try:
                    url = store_avatar_image(decode_data_url(row.avatar_url), f"{prefix}/{row.id}") if not dry_run else "(dry run)"
                except HTTPException as exc:
                    url = None
                    print(f"{prefix} {row.id}: {before} chars, unreadable ({exc.detail}) -> cleared")
                else:
                    print(f"{prefix} {row.id}: {before} chars -> {url}")
                if not dry_run:
                    row.avatar_url = url
        if not dry_run:
            await db.commit()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true")
    asyncio.run(migrate(parser.parse_args().dry_run))
