#!/usr/bin/env python3
"""Shrink the textures of 3D mascots saved before glb_optimize existed.

Each original is first copied to backup/bot-avatars-original/<key> in the same bucket.
Run with --dry-run first to see the expected sizes.

    docker compose exec api python scripts/optimize_avatar_glbs.py --dry-run
    docker compose exec api python scripts/optimize_avatar_glbs.py
"""
import argparse
import asyncio
import hashlib
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from sqlalchemy import select

from app.core.database import AsyncSessionLocal
from app.models.file import File
from app.services.bot_avatar_assets import ASSET_PREFIX, GLB_TYPE
from app.services.glb_optimize import shrink_glb_textures
from app.services.storage_service import storage_service

BACKUP_PREFIX = "backup/bot-avatars-original/"


def _exists(key: str) -> bool:
    try:
        storage_service.client.stat_object(storage_service.bucket, key)
        return True
    except Exception:  # noqa: BLE001 - missing object (or unreadable: then write the backup)
        return False


async def optimize(dry_run: bool) -> None:
    async with AsyncSessionLocal() as db:
        rows = (await db.execute(select(File).where(
            File.storage_key.startswith(ASSET_PREFIX), File.mime_type == GLB_TYPE,
        ))).scalars().all()
        before_total = after_total = 0
        for row in rows:
            try:
                data = await asyncio.to_thread(storage_service.download_file, row.storage_key)
            except Exception as exc:  # noqa: BLE001 - report and continue
                print(f"{row.id}: cannot read {row.storage_key}: {exc}")
                continue
            result = await asyncio.to_thread(shrink_glb_textures, data)
            before_total += len(data)
            after_total += len(result)
            print(f"{row.id}: {len(data) / 1e6:.1f} MB -> {len(result) / 1e6:.1f} MB")
            if dry_run or result == data:
                continue
            # Keep the first original: a later run (smaller limits) must not overwrite it with an optimized copy.
            if not await asyncio.to_thread(_exists, BACKUP_PREFIX + row.storage_key):
                await asyncio.to_thread(storage_service.upload_file, BACKUP_PREFIX + row.storage_key, data, GLB_TYPE)
            await asyncio.to_thread(storage_service.upload_file, row.storage_key, result, GLB_TYPE)
            row.size_bytes = len(result)
            row.checksum_sha256 = hashlib.sha256(result).hexdigest()
            await db.commit()
        print(f"total: {before_total / 1e6:.1f} MB -> {after_total / 1e6:.1f} MB ({len(rows)} files)")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true")
    asyncio.run(optimize(parser.parse_args().dry_run))
