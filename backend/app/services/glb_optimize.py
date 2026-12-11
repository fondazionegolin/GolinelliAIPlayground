"""Shrink the textures embedded in a GLB.

Meshy avatars arrive with 2048 px PNG/JPEG textures: ~11 of their ~12 MB. Every
student who opens a bot with a 3D mascot downloads the model, so a class would
pull hundreds of MB over the school network. Colour maps are resized to 1024 px,
detail maps (normal, metallic-roughness, occlusion) to 512 px, all re-encoded as
WebP (EXT_texture_webp, read natively by three.js GLTFLoader); geometry, skins and
animations are copied byte for byte.
"""
from __future__ import annotations

import io
import json
import struct

from PIL import Image

MAX_TEXTURE_PX = 1024
# Normal / metallic-roughness / occlusion maps add surface detail that a chat-sized mascot cannot show:
# half the resolution of the colour map is invisible there and saves about half of the texture bytes.
DETAIL_TEXTURE_PX = 512
WEBP_QUALITY = 82
_REENCODE = {"image/png", "image/jpeg", "image/webp"}
_COLOR_SLOTS = {"baseColorTexture", "emissiveTexture"}
_WEBP_EXT = "EXT_texture_webp"


def _pad(data: bytes, fill: bytes) -> bytes:
    return data + fill * (-len(data) % 4)


def _webp(data: bytes, max_px: int = MAX_TEXTURE_PX) -> bytes | None:
    try:
        image = Image.open(io.BytesIO(data))
        image.load()
    except Exception:
        return None
    if image.format == "WEBP" and max(image.size) <= max_px:
        return None  # already done: never re-encode a lossy image for nothing
    has_alpha = image.mode in ("RGBA", "LA", "PA") or (image.mode == "P" and "transparency" in image.info)
    image = image.convert("RGBA" if has_alpha else "RGB")
    image.thumbnail((max_px, max_px), Image.LANCZOS)
    out = io.BytesIO()
    image.save(out, "WEBP", quality=WEBP_QUALITY, method=4)
    return out.getvalue()


def _read_glb(data: bytes) -> tuple[dict, bytes] | None:
    """(json, binary chunk) of a GLB with one embedded buffer that every view points to, else None."""
    try:
        magic, version, length = struct.unpack_from("<4sII", data)
        json_len, json_type = struct.unpack_from("<I4s", data, 12)
        if magic != b"glTF" or version != 2 or length != len(data) or json_type != b"JSON":
            return None
        gltf = json.loads(data[20:20 + json_len])
        offset = 20 + json_len
        if offset + 8 > len(data):
            return None
        bin_len, bin_type = struct.unpack_from("<I4s", data, offset)
        if bin_type != b"BIN\x00":
            return None
        binary = data[offset + 8:offset + 8 + bin_len]
    except (struct.error, ValueError, UnicodeDecodeError):
        return None
    buffers = gltf.get("buffers") or []
    if len(buffers) != 1 or "uri" in buffers[0] or any(view.get("buffer", 0) != 0 for view in gltf.get("bufferViews") or []):
        return None
    return gltf, binary


def _repack(gltf: dict, binary: bytes, replaced: dict[int, bytes] | None = None) -> bytes:
    """Write the GLB with every view copied (or replaced) in order, 4-byte aligned (enough for every accessor type)."""
    replaced = replaced or {}
    chunks: list[bytes] = []
    cursor = 0
    for view_index, view in enumerate(gltf.get("bufferViews") or []):
        start = view.get("byteOffset", 0)
        payload = replaced.get(view_index, binary[start:start + view["byteLength"]])
        view["byteOffset"] = cursor
        view["byteLength"] = len(payload)
        padded = _pad(payload, b"\x00")
        chunks.append(padded)
        cursor += len(padded)
    new_binary = b"".join(chunks)
    gltf["buffers"][0]["byteLength"] = len(new_binary)
    json_chunk = _pad(json.dumps(gltf, separators=(",", ":")).encode(), b" ")
    total = 12 + 8 + len(json_chunk) + 8 + len(new_binary)
    return b"".join((
        struct.pack("<4sII", b"glTF", 2, total),
        struct.pack("<I4s", len(json_chunk), b"JSON"), json_chunk,
        struct.pack("<I4s", len(new_binary), b"BIN\x00"), new_binary,
    ))


def _texture_source(texture: dict):
    return texture.get("extensions", {}).get(_WEBP_EXT, {}).get("source", texture.get("source"))


def _image_limits(gltf: dict, max_px: int) -> dict[int, int]:
    """Max size per image: full for colour maps, DETAIL_TEXTURE_PX for maps used only as surface detail."""
    textures = gltf.get("textures") or []
    color: set[int] = set()
    detail: set[int] = set()
    for material in gltf.get("materials") or []:
        slots = {**material, **(material.get("pbrMetallicRoughness") or {})}
        for slot, ref in slots.items():
            if isinstance(ref, dict) and isinstance(ref.get("index"), int) and ref["index"] < len(textures):
                source = _texture_source(textures[ref["index"]])
                if source is not None:
                    (color if slot in _COLOR_SLOTS else detail).add(source)
    return {index: min(max_px, DETAIL_TEXTURE_PX) for index in detail - color}


def shrink_glb_textures(data: bytes, max_px: int = MAX_TEXTURE_PX) -> bytes:
    """Return the GLB with smaller textures, or the input unchanged when it cannot be improved safely."""
    parsed = _read_glb(data)
    if parsed is None:
        return data
    gltf, binary = parsed

    views = gltf.get("bufferViews") or []
    images = gltf.get("images") or []
    limits = _image_limits(gltf, max_px)

    replaced: dict[int, bytes] = {}
    webp_images: set[int] = set()
    for index, image in enumerate(images):
        view_index = image.get("bufferView")
        if view_index is None or image.get("mimeType") not in _REENCODE:
            continue
        view = views[view_index]
        start = view.get("byteOffset", 0)
        original = binary[start:start + view["byteLength"]]
        encoded = _webp(original, limits.get(index, max_px))
        if encoded and len(encoded) < len(original):
            replaced[view_index] = encoded
            webp_images.add(index)
    if not replaced:
        return data

    for index in webp_images:
        images[index]["mimeType"] = "image/webp"
    for texture in gltf.get("textures") or []:
        source = texture.get("source")
        if source in webp_images:
            texture.pop("source")
            texture.setdefault("extensions", {})[_WEBP_EXT] = {"source": source}
    for field in ("extensionsUsed", "extensionsRequired"):
        names = gltf.setdefault(field, [])
        if _WEBP_EXT not in names:
            names.append(_WEBP_EXT)

    return _repack(gltf, binary, replaced)


def strip_to_animations(data: bytes) -> bytes:
    """Keep only the skeleton nodes and the animations of a GLB (drop meshes, skins, materials, textures).

    The shared clip library is downloaded by every avatar viewer only for its clips and the rest pose of its bones:
    the reference mannequin in it was ~2/3 of each file. Nodes keep their order and transforms, so animation channels
    still point at the same bones; former skin joints are marked `extras.bone` (GLTFLoader puts it in userData),
    because without a skin they are no longer loaded as THREE.Bone.
    """
    parsed = _read_glb(data)
    if parsed is None:
        return data
    gltf, binary = parsed
    animations = gltf.get("animations") or []
    if not animations or not (gltf.get("meshes") or gltf.get("skins")):
        return data

    joints = {joint for skin in gltf.get("skins") or [] for joint in skin.get("joints", [])}
    for index, node in enumerate(gltf.get("nodes") or []):
        node.pop("mesh", None)
        node.pop("skin", None)
        node.pop("weights", None)
        if index in joints:
            node.setdefault("extras", {})["bone"] = True

    accessors = gltf.get("accessors") or []
    used = sorted({sampler[key] for animation in animations for sampler in animation["samplers"] for key in ("input", "output")})
    accessor_map = {old: new for new, old in enumerate(used)}
    kept_accessors = [accessors[old] for old in used]
    if any("sparse" in accessor for accessor in kept_accessors):
        return data
    for animation in animations:
        for sampler in animation["samplers"]:
            sampler["input"] = accessor_map[sampler["input"]]
            sampler["output"] = accessor_map[sampler["output"]]

    views = gltf.get("bufferViews") or []
    used_views = sorted({accessor["bufferView"] for accessor in kept_accessors if "bufferView" in accessor})
    view_map = {old: new for new, old in enumerate(used_views)}
    for accessor in kept_accessors:
        if "bufferView" in accessor:
            accessor["bufferView"] = view_map[accessor["bufferView"]]
    kept_views = [views[old] for old in used_views]
    # _repack copies each view from its current byteOffset in the old binary, then renumbers them.
    gltf["accessors"] = kept_accessors
    gltf["bufferViews"] = kept_views
    for field in ("meshes", "skins", "materials", "textures", "images", "samplers"):
        gltf.pop(field, None)
    gltf.pop("extensionsRequired", None)
    gltf.pop("extensionsUsed", None)
    return _repack(gltf, binary)
