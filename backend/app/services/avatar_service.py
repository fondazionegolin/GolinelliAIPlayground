"""Profile avatars: keep them as short URLs, never as inline images.

Avatars travel in socket presence events, online-user lists and every chat
message. A base64 data URL there (a 1.6 MB photo in one session) was copied to
every socket of the session on every refresh and saturated the gateway and the
school network. Uploaded images are shrunk and stored in MinIO; only the
`/api/v1/media/avatar/...` URL is saved and sent.
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import io
from typing import Optional

from fastapi import HTTPException, status
from PIL import Image, ImageOps, UnidentifiedImageError

from app.services.storage_service import storage_service

AVATAR_MAX_PX = 256
AVATAR_MAX_INPUT_BYTES = 8 * 1024 * 1024
# Longest avatar value that may appear in a socket event or API payload.
AVATAR_URL_MAX_LEN = 2048
AVATAR_URL_PREFIX = "/api/v1/media/avatar/"


def safe_avatar_url(value: Optional[str]) -> Optional[str]:
    """Avatar value fit to send to clients: inline images and oversized values are dropped."""
    if not value or value.startswith("data:") or len(value) > AVATAR_URL_MAX_LEN:
        return None
    return value


def _thumbnail_jpeg(data: bytes) -> bytes:
    try:
        image = Image.open(io.BytesIO(data))
        image = ImageOps.exif_transpose(image)
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid image") from exc
    if image.mode in ("RGBA", "LA", "P"):
        image = image.convert("RGBA")
        background = Image.new("RGB", image.size, (255, 255, 255))
        background.paste(image, mask=image.getchannel("A"))
        image = background
    else:
        image = image.convert("RGB")
    image.thumbnail((AVATAR_MAX_PX, AVATAR_MAX_PX), Image.LANCZOS)
    out = io.BytesIO()
    image.save(out, "JPEG", quality=82, optimize=True)
    return out.getvalue()


def store_avatar_image(data: bytes, owner_key: str) -> str:
    """Shrink an image, store it in MinIO and return its public avatar URL."""
    if len(data) > AVATAR_MAX_INPUT_BYTES:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Image too large")
    jpeg = _thumbnail_jpeg(data)
    digest = hashlib.sha256(jpeg).hexdigest()[:16]
    # Content-addressed key: the media route serves avatars as immutable.
    storage_key = f"avatars/{owner_key}-{digest}.jpg"
    storage_service.upload_file(storage_key, jpeg, "image/jpeg")
    return f"{AVATAR_URL_PREFIX}{storage_key}"


def decode_data_url(value: str) -> bytes:
    header, _, payload = value.partition(",")
    if not header.startswith("data:image/") or ";base64" not in header or not payload:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Avatar must be an image")
    try:
        return base64.b64decode(payload, validate=False)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid image") from exc


def normalize_avatar_input(value: str, owner_key: str) -> Optional[str]:
    """Turn the avatar sent by a profile form into the value to save.

    Empty clears it, a data URL becomes a stored thumbnail URL, a short URL is kept.
    """
    value = value.strip()
    if not value:
        return None
    if value.startswith("data:"):
        return store_avatar_image(decode_data_url(value), owner_key)
    if len(value) > AVATAR_URL_MAX_LEN:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Avatar URL too long")
    return value
