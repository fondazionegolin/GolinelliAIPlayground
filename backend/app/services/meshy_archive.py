"""Durable copies of generated Meshy files.

Meshy signs image-to-3D links for 3 days and deletes old tasks soon after, so a model that is only stored as a Meshy URL
vanishes from the 3D Lab. Every file of a finished task is copied to our storage under its task id, and the asset proxy
serves that copy before it asks Meshy.
"""
from __future__ import annotations

import asyncio
import logging
import re
from typing import Iterable

import httpx

from app.services.storage_service import storage_service

logger = logging.getLogger(__name__)
PREFIX = "meshy-archive/"
HOSTS = {"assets.meshy.ai", "cdn.meshy.ai"}
MAX_BYTES = 80 * 1024 * 1024
_PATH = re.compile(r"/tasks/([0-9a-fA-F-]{36})/output/([A-Za-z0-9._-]{1,80})$")


def key_for(url: str | None) -> str | None:
    parsed = httpx.URL(url or "")
    match = _PATH.search(parsed.path) if parsed.scheme == "https" and parsed.host in HOSTS else None
    return f"{PREFIX}{match.group(1).lower()}/{match.group(2)}" if match else None


async def fetch_stored(url: str) -> bytes | None:
    key = key_for(url)
    if not key or not await asyncio.to_thread(storage_service.file_exists, key):
        return None
    return await asyncio.to_thread(storage_service.download_file, key)


async def archive(urls: Iterable[str | None]) -> int:
    """Copy every given Meshy URL that is not stored yet. Best effort: returns how many files were saved."""
    saved = 0
    async with httpx.AsyncClient(timeout=httpx.Timeout(120, connect=20), follow_redirects=False) as client:
        for url in dict.fromkeys(u for u in urls if isinstance(u, str)):
            key = key_for(url)
            if not key or await asyncio.to_thread(storage_service.file_exists, key):
                continue
            try:
                data = bytearray()
                async with client.stream("GET", url) as response:
                    if response.status_code != 200:
                        continue
                    async for chunk in response.aiter_bytes():
                        data.extend(chunk)
                        if len(data) > MAX_BYTES:
                            raise ValueError("file too large")
                kind = response.headers.get("content-type", "application/octet-stream").split(";")[0]
                await asyncio.to_thread(storage_service.upload_file, key, bytes(data), kind)
                saved += 1
            except Exception as error:
                logger.warning("Could not archive Meshy file %s: %s", key, error)
    return saved
