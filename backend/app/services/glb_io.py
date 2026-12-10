"""Minimal GLB container reader/writer: lets the platform keep its own metadata inside an avatar's glTF `extras`."""
from __future__ import annotations

import json
import struct


class GlbError(ValueError):
    pass


def split(data: bytes) -> tuple[dict, bytes]:
    """(glTF JSON, binary chunk) of a GLB file."""
    try:
        magic, version, length, json_size, kind = struct.unpack_from("<4sIII4s", data)
        if magic != b"glTF" or version != 2 or length != len(data) or kind != b"JSON":
            raise GlbError("GLB non valido")
        gltf = json.loads(data[20:20 + json_size])
        offset = 20 + json_size
        binary = b""
        if offset + 8 <= len(data):
            size, chunk = struct.unpack_from("<I4s", data, offset)
            if chunk == b"BIN\0":
                binary = data[offset + 8:offset + 8 + size]
    except (struct.error, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise GlbError("GLB non valido") from error
    if not isinstance(gltf, dict):
        raise GlbError("GLB non valido")
    return gltf, binary


def join(gltf: dict, binary: bytes) -> bytes:
    chunk = json.dumps(gltf, separators=(",", ":")).encode()
    chunk += b" " * (-len(chunk) % 4)
    binary += b"\0" * (-len(binary) % 4)
    parts = [struct.pack("<I4s", len(chunk), b"JSON"), chunk]
    if binary:
        parts += [struct.pack("<I4s", len(binary), b"BIN\0"), binary]
    body = b"".join(parts)
    return struct.pack("<4sII", b"glTF", 2, 12 + len(body)) + body


def get_extra(data: bytes, key: str):
    gltf, _ = split(data)
    return ((gltf.get("asset") or {}).get("extras") or {}).get(key)


def set_extra(data: bytes, key: str, value) -> bytes:
    """Store `value` under asset.extras[key] (three.js exposes it as gltf.asset.extras)."""
    gltf, binary = split(data)
    asset = gltf.setdefault("asset", {"version": "2.0"})
    extras = asset.get("extras") if isinstance(asset.get("extras"), dict) else {}
    if value is None:
        extras.pop(key, None)
    else:
        extras[key] = value
    asset["extras"] = extras
    return join(gltf, binary)
