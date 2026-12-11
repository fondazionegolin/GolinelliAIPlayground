import io
import json
import struct

from PIL import Image

from app.services.glb_optimize import MAX_TEXTURE_PX, shrink_glb_textures, strip_to_animations


def _glb(texture_px: int = 2048) -> bytes:
    noise = Image.effect_noise((texture_px, texture_px), 60).convert("RGB")
    png = io.BytesIO()
    noise.save(png, "PNG")
    image = png.getvalue()
    positions = struct.pack("<9f", 0, 0, 0, 1, 0, 0, 0, 1, 0)
    image_padded = image + b"\0" * (-len(image) % 4)
    binary = image_padded + positions
    gltf = {
        "asset": {"version": "2.0"},
        "buffers": [{"byteLength": len(binary)}],
        "bufferViews": [
            {"buffer": 0, "byteOffset": 0, "byteLength": len(image)},
            {"buffer": 0, "byteOffset": len(image_padded), "byteLength": len(positions)},
        ],
        "accessors": [{"bufferView": 1, "componentType": 5126, "count": 3, "type": "VEC3"}],
        "images": [{"bufferView": 0, "mimeType": "image/png"}],
        "textures": [{"source": 0}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
        "extras": {"face": {"mouth": [0.5, 0.4]}},
    }
    chunk = json.dumps(gltf).encode()
    chunk += b" " * (-len(chunk) % 4)
    total = 12 + 8 + len(chunk) + 8 + len(binary)
    return (struct.pack("<4sII", b"glTF", 2, total) + struct.pack("<I4s", len(chunk), b"JSON") + chunk
            + struct.pack("<I4s", len(binary), b"BIN\0") + binary)


def _parse(data: bytes):
    json_len = struct.unpack_from("<I", data, 12)[0]
    gltf = json.loads(data[20:20 + json_len])
    bin_len = struct.unpack_from("<I", data, 20 + json_len)[0]
    binary = data[28 + json_len:28 + json_len + bin_len]
    return gltf, binary


def test_textures_become_small_webp_and_geometry_is_untouched():
    source = _glb()
    result = shrink_glb_textures(source)
    gltf, binary = _parse(result)

    assert len(result) < len(source) / 2
    assert struct.unpack_from("<I", result, 8)[0] == len(result)
    assert gltf["images"][0]["mimeType"] == "image/webp"
    assert gltf["textures"][0] == {"extensions": {"EXT_texture_webp": {"source": 0}}}
    assert "EXT_texture_webp" in gltf["extensionsUsed"] and "EXT_texture_webp" in gltf["extensionsRequired"]
    assert gltf["extras"] == {"face": {"mouth": [0.5, 0.4]}}
    assert gltf["buffers"][0]["byteLength"] == len(binary)

    image_view, position_view = gltf["bufferViews"]
    assert position_view["byteOffset"] % 4 == 0
    positions = binary[position_view["byteOffset"]:position_view["byteOffset"] + position_view["byteLength"]]
    assert struct.unpack("<9f", positions) == (0, 0, 0, 1, 0, 0, 0, 1, 0)
    webp = Image.open(io.BytesIO(binary[image_view["byteOffset"]:image_view["byteOffset"] + image_view["byteLength"]]))
    assert webp.format == "WEBP" and max(webp.size) == MAX_TEXTURE_PX


def test_already_optimized_or_invalid_input_is_returned_unchanged():
    once = shrink_glb_textures(_glb())
    assert shrink_glb_textures(once) == once
    assert shrink_glb_textures(b"not a glb") == b"not a glb"


def _write(gltf: dict, binary: bytes) -> bytes:
    chunk = json.dumps(gltf).encode()
    chunk += b" " * (-len(chunk) % 4)
    total = 12 + 8 + len(chunk) + 8 + len(binary)
    return (struct.pack("<4sII", b"glTF", 2, total) + struct.pack("<I4s", len(chunk), b"JSON") + chunk
            + struct.pack("<I4s", len(binary), b"BIN\0") + binary)


def _webp_bytes(px: int) -> bytes:
    out = io.BytesIO()
    Image.effect_noise((px, px), 60).convert("RGB").save(out, "WEBP", quality=82)
    return out.getvalue()


def test_detail_maps_go_to_512_and_colour_map_stays():
    colour, normal = _webp_bytes(1024), _webp_bytes(1024)
    colour_padded = colour + b"\0" * (-len(colour) % 4)
    binary = colour_padded + normal + b"\0" * (-len(normal) % 4)
    gltf = {
        "asset": {"version": "2.0"},
        "buffers": [{"byteLength": len(binary)}],
        "bufferViews": [
            {"buffer": 0, "byteOffset": 0, "byteLength": len(colour)},
            {"buffer": 0, "byteOffset": len(colour_padded), "byteLength": len(normal)},
        ],
        "images": [{"bufferView": 0, "mimeType": "image/webp"}, {"bufferView": 1, "mimeType": "image/webp"}],
        "textures": [{"extensions": {"EXT_texture_webp": {"source": 0}}}, {"extensions": {"EXT_texture_webp": {"source": 1}}}],
        "materials": [{"pbrMetallicRoughness": {"baseColorTexture": {"index": 0}}, "normalTexture": {"index": 1}}],
        "extensionsUsed": ["EXT_texture_webp"], "extensionsRequired": ["EXT_texture_webp"],
    }
    result = shrink_glb_textures(_write(gltf, binary))
    out, out_binary = _parse(result)
    sizes = []
    for image in out["images"]:
        view = out["bufferViews"][image["bufferView"]]
        sizes.append(Image.open(io.BytesIO(out_binary[view["byteOffset"]:view["byteOffset"] + view["byteLength"]])).size)
    assert sizes == [(1024, 1024), (512, 512)]
    assert shrink_glb_textures(result) == result


def test_strip_to_animations_keeps_bones_and_clips_only():
    positions = struct.pack("<9f", 0, 0, 0, 1, 0, 0, 0, 1, 0)
    times = struct.pack("<2f", 0, 1)
    rotations = struct.pack("<8f", 0, 0, 0, 1, 0, 0.7071, 0, 0.7071)
    binary = positions + b"\0" * (-len(positions) % 4) + times + rotations
    gltf = {
        "asset": {"version": "2.0"},
        "scene": 0, "scenes": [{"nodes": [2]}],
        "nodes": [
            {"name": "mixamorig:Hips", "translation": [0, 1, 0]},
            {"name": "geometry_0", "mesh": 0, "skin": 0},
            {"name": "Armature", "children": [0, 1, 3]},
            {"name": "headfront", "rotation": [0, 0, 0, 1]},
        ],
        "buffers": [{"byteLength": len(binary)}],
        "bufferViews": [
            {"buffer": 0, "byteOffset": 0, "byteLength": len(positions)},
            {"buffer": 0, "byteOffset": 36, "byteLength": len(times)},
            {"buffer": 0, "byteOffset": 44, "byteLength": len(rotations)},
        ],
        "accessors": [
            {"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3"},
            {"bufferView": 1, "componentType": 5126, "count": 2, "type": "SCALAR", "min": [0], "max": [1]},
            {"bufferView": 2, "componentType": 5126, "count": 2, "type": "VEC4"},
        ],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
        "skins": [{"joints": [0, 3]}],
        "materials": [{"name": "grey"}],
        "animations": [{"name": "hello", "samplers": [{"input": 1, "output": 2}], "channels": [
            {"sampler": 0, "target": {"node": 3, "path": "rotation"}}]}],
    }
    result = strip_to_animations(_write(gltf, binary))
    out, out_binary = _parse(result)

    assert struct.unpack_from("<I", result, 8)[0] == len(result)
    assert not {"meshes", "skins", "materials"} & set(out)
    assert [node["name"] for node in out["nodes"]] == ["mixamorig:Hips", "geometry_0", "Armature", "headfront"]
    assert out["nodes"][0]["extras"] == {"bone": True} and out["nodes"][3]["extras"] == {"bone": True}
    assert "extras" not in out["nodes"][1] and "mesh" not in out["nodes"][1]
    sampler = out["animations"][0]["samplers"][0]
    key_times = out["accessors"][sampler["input"]]
    key_values = out["accessors"][sampler["output"]]
    view = out["bufferViews"][key_values["bufferView"]]
    assert out_binary[view["byteOffset"]:view["byteOffset"] + view["byteLength"]] == rotations
    assert key_times["max"] == [1] and len(out["accessors"]) == 2
    assert out["buffers"][0]["byteLength"] == len(out_binary) < len(binary)
    assert strip_to_animations(result) == result
