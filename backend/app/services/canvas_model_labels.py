"""Add a textured annotation mesh to a board GLB for native mobile AR viewers."""

import hashlib
import io
import json
import math
import struct
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

# Cards are drawn at PIXEL_SCALE× resolution (sharp on phones up close) and shown GROW× bigger than the first version
# (owner request 2026-12-02: AR labels must be large and readable at arm's length).
PIXEL_SCALE = 2
GROW = 1.7
CARD_WIDTH = 480 * PIXEL_SCALE
FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"


def _card(text: str, font: ImageFont.FreeTypeFont) -> Image.Image:
    lines = []
    line = ""
    for word in text.split():
        if line and font.getlength(f"{line} {word}") > CARD_WIDTH - 48 * PIXEL_SCALE:
            lines.append(line)
            line = ""
        if line:
            line += " "
        for character in word:
            if font.getlength(line + character) > CARD_WIDTH - 48 * PIXEL_SCALE:
                lines.append(line)
                line = ""
            line += character
    lines.append(line)
    p = PIXEL_SCALE
    width = max(90 * p, math.ceil(max(map(font.getlength, lines))) + 48 * p)
    height = len(lines) * 32 * p + 22 * p
    card = Image.new("RGBA", (width, height))
    rounded = Image.new("L", card.size)
    ImageDraw.Draw(rounded).rounded_rectangle((2 * p, p, width - 3 * p, height - 4 * p), radius=16 * p, fill=255)
    draw = ImageDraw.Draw(card)
    draw.rounded_rectangle((2 * p, 4 * p, width - 3 * p, height - p), radius=16 * p, fill=(15, 23, 42, 105))
    shade = Image.new("RGBA", card.size)
    shade_draw = ImageDraw.Draw(shade)
    for y in range(height):
        blend = y / height
        shade_draw.line((0, y, width, y), fill=(255 - int(17 * blend), 255 - int(14 * blend), 255 - int(9 * blend), 247 - int(7 * blend)))
    card.paste(shade, (0, 0), rounded)
    for index, value in enumerate(lines):
        draw.text((width / 2, 11 * p + index * 32 * p), value, anchor="mt", fill="#111218", font=font)
    return card


def _chunk(data: bytes | bytearray, tag: bytes, pad: bytes) -> bytes:
    data = data + pad * (-len(data) % 4)
    return struct.pack("<I4s", len(data), tag) + data


def _add_labels(source: bytes, center: list[float], size: list[float], labels: list[dict]) -> bytes:
    if source[:8] != b"glTF\x02\x00\x00\x00" or len(source) < 28:
        raise ValueError("Invalid GLB header")
    json_size, tag = struct.unpack_from("<I4s", source, 12)
    if tag != b"JSON":
        raise ValueError("Missing GLB manifest")
    doc = json.loads(source[20:20 + json_size])
    binary_size, tag = struct.unpack_from("<I4s", source, 20 + json_size)
    if tag != b"BIN\x00" or binary_size != len(source) - 28 - json_size or len(doc.get("buffers", [])) != 1:
        raise ValueError("Expected a self-contained board GLB")
    binary = bytearray(source[28 + json_size:])
    font = ImageFont.truetype(FONT, 25 * PIXEL_SCALE)
    cards = [_card(label["text"], font) for label in labels]
    atlas_width, atlas_height = CARD_WIDTH + 4, sum(card.height + 4 for card in cards)
    # Wrap tall atlases to stay within mobile GPU limits.
    atlas_height = min(atlas_height, 4096)
    locations = []
    column, top = 0, 2
    for card in cards:
        if top + card.height + 2 > atlas_height:
            column += 1
            top = 2
        locations.append((column * atlas_width + 2, top))
        top += card.height + 4
    atlas = Image.new("RGBA", (atlas_width * (column + 1), atlas_height))
    for card, location in zip(cards, locations):
        atlas.paste(card, location)

    scale = max(size) / 760
    card_scale = scale * GROW / PIXEL_SCALE  # world units per card pixel
    card_positions, texture_uvs, leader_positions = [], [], []

    corners = [(-0.5, -0.5), (0.5, -0.5), (0.5, 0.5), (-0.5, 0.5)]
    for side, direction in (("left", -1), ("right", 1)):
        indexes = sorted((i for i, label in enumerate(labels) if label["side"] == side), key=lambda i: -labels[i]["position"][1])
        previous_bottom = math.inf
        for i in indexes:
            label, card = labels[i], cards[i]
            x, y, z = label["position"]
            height, width = card.height * card_scale, card.width * card_scale
            side_x = center[0] + direction * (size[0] / 2 + 25 * scale)
            card_y = min(y, previous_bottom - height / 2 - 7 * scale)
            previous_bottom = card_y - height / 2
            card_x = side_x + direction * width / 2
            front = center[2] + size[2] / 2 + scale * 2
            card_positions.extend(
                (corners[index][0] * width + card_x, corners[index][1] * height + card_y, front + scale)
                for index in (0, 1, 2, 0, 2, 3)
            )
            left, top = locations[i]
            u0, v0, u1, v1 = left / atlas.width, top / atlas.height, (left + card.width) / atlas.width, (top + card.height) / atlas.height
            texture_uvs.extend([(u0, v1), (u1, v1), (u1, v0), (u0, v1), (u1, v0), (u0, v0)])

            # Keep the leader in front of the mesh, with a short segment down to the selected surface point.
            dx, dy = side_x - x, card_y - y
            length = max(math.hypot(dx, dy), scale)
            ox, oy = -dy / length * scale, dx / length * scale
            a, b = (x - ox, y - oy, front), (x + ox, y + oy, front)
            c, d = (side_x + ox, card_y + oy, front), (side_x - ox, card_y - oy, front)
            leader_positions.extend([a, b, c, a, c, d])
            if z < front - scale:
                leader_positions.extend([a, (x, y, z), b])
            for step in range(12):
                angle = step * math.tau / 12
                end = angle + math.tau / 12
                radius = 4 * scale
                leader_positions.extend([
                    (x, y, front),
                    (x + radius * math.cos(angle), y + radius * math.sin(angle), front),
                    (x + radius * math.cos(end), y + radius * math.sin(end), front),
                ])

    def append(key, value):
        values = doc.setdefault(key, [])
        values.append(value)
        return len(values) - 1

    def view(payload, **properties):
        binary.extend(b"\0" * (-len(binary) % 4))
        offset = len(binary)
        binary.extend(payload)
        return append("bufferViews", {"buffer": 0, "byteOffset": offset, "byteLength": len(payload), **properties})

    def accessor(points, kind, *, bounds=False):
        components = len(points[0])
        payload = struct.pack(f"<{len(points) * components}f", *(axis for point in points for axis in point))
        values = {"bufferView": view(payload, target=34962), "componentType": 5126, "count": len(points), "type": kind}
        if bounds:
            axes = list(zip(*points))
            values.update(min=[min(axis) for axis in axes], max=[max(axis) for axis in axes])
        return append("accessors", values)

    png = io.BytesIO()
    atlas.save(png, format="PNG")
    image = append("images", {"bufferView": view(png.getvalue()), "mimeType": "image/png"})
    sampler = append("samplers", {"magFilter": 9729, "minFilter": 9729, "wrapS": 33071, "wrapT": 33071})
    texture = append("textures", {"source": image, "sampler": sampler})
    # Quick Look conversion exports standard PBR meshes, including color textures and opacity.
    card_material = append("materials", {
        "pbrMetallicRoughness": {"baseColorTexture": {"index": texture}, "metallicFactor": 0, "roughnessFactor": 1},
        # Mostly self-lit: the cards stay bright and contrasted whatever the room light in AR.
        "emissiveTexture": {"index": texture}, "emissiveFactor": [0.75, 0.75, 0.75], "alphaMode": "BLEND",
    })
    leader_material = append("materials", {
        # glTF stores material factors in linear space.
        "pbrMetallicRoughness": {"baseColorFactor": [0.347, 0.006, 0.041, 1], "metallicFactor": 0, "roughnessFactor": 1},
        "doubleSided": True,
    })
    mesh = append("meshes", {"name": "Canvas labels", "primitives": [
        {"attributes": {
            "POSITION": accessor(card_positions, "VEC3", bounds=True),
            "NORMAL": accessor([(0, 0, 1)] * len(card_positions), "VEC3"),
            "TEXCOORD_0": accessor(texture_uvs, "VEC2"),
        }, "material": card_material},
        {"attributes": {
            "POSITION": accessor(leader_positions, "VEC3", bounds=True),
            "NORMAL": accessor([(0, 0, 1)] * len(leader_positions), "VEC3"),
        }, "material": leader_material},
    ]})
    node = append("nodes", {"name": "Canvas labels", "mesh": mesh})
    doc["scenes"][doc.get("scene", 0)].setdefault("nodes", []).append(node)
    doc["buffers"][0]["byteLength"] = len(binary)
    chunks = _chunk(json.dumps(doc, separators=(",", ":")).encode(), b"JSON", b" ") + _chunk(binary, b"BIN\0", b"\0")
    return struct.pack("<4sII", b"glTF", 2, len(chunks) + 12) + chunks


def annotated_model(source: Path, specification: dict) -> Path:
    # A content-addressed variant makes retries and repeated QR opens reuse the same immutable URL.
    key = json.dumps(specification, sort_keys=True, ensure_ascii=False).encode()
    digest = hashlib.sha256(b"canvas-labels-v2:" + source.stem.encode() + key).hexdigest()[:32]
    dest = source.with_name(f"{digest}.glb")
    if dest.exists():
        return dest
    data = _add_labels(source.read_bytes(), **specification)
    with tempfile.NamedTemporaryFile(dir=source.parent, delete=False) as handle:
        draft = Path(handle.name)
        try:
            handle.write(data)
            handle.close()
            draft.replace(dest)
        finally:
            draft.unlink(missing_ok=True)
    return dest
