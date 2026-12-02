import io
import json
import struct

from PIL import Image

from app.services.canvas_model_labels import annotated_model


def _chunk(data, kind, padding):
    aligned = data + padding * (-len(data) % 4)
    return struct.pack("<I4s", len(aligned), kind) + aligned


def test_native_ar_snapshot_preserves_model_and_embeds_label_mesh(tmp_path):
    # A model with a translated root verifies that the new anchors use scene coordinates.
    original = {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"translation": [1, 0, 0], "mesh": 0}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
        "buffers": [{"byteLength": 36}],
        "bufferViews": [{"buffer": 0, "byteLength": 36}],
        "accessors": [{"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3", "min": [-1, -1, 0], "max": [1, 1, 0]}],
    }
    positions = struct.pack("<9f", -1, -1, 0, 1, -1, 0, 0, 1, 0)
    chunks = _chunk(json.dumps(original).encode(), b"JSON", b" ") + _chunk(positions, b"BIN\0", b"\0")
    source = tmp_path / "source.glb"
    source.write_bytes(struct.pack("<4sII", b"glTF", 2, len(chunks) + 12) + chunks)
    spec = {
        "center": [1, 0, 0],
        "size": [2, 2, 0],
        "labels": [
            {"text": "Fegato", "position": [1.5, 0.3, 0], "side": "right"},
            {"text": "Esofago · parte superiore", "position": [0.8, 0.7, 0], "side": "left"},
        ],
    }

    snapshot = annotated_model(source, spec)
    assert snapshot != source
    assert annotated_model(source, spec) == snapshot
    data = snapshot.read_bytes()
    assert struct.unpack_from("<4sII", data) == (b"glTF", 2, len(data))
    json_size, tag = struct.unpack_from("<I4s", data, 12)
    assert tag == b"JSON"
    doc = json.loads(data[20:20 + json_size])
    binary = data[28 + json_size:]
    assert binary[:len(positions)] == positions
    assert doc["nodes"][0] == original["nodes"][0]
    assert doc["scenes"][0]["nodes"] == [0, 1]
    cards, leaders = doc["meshes"][1]["primitives"]
    assert doc["accessors"][cards["attributes"]["POSITION"]]["count"] == 12
    assert doc["accessors"][leaders["attributes"]["POSITION"]]["count"] > 12
    material = doc["materials"][cards["material"]]
    assert material["alphaMode"] == "BLEND"
    assert "KHR_materials_unlit" not in material.get("extensions", {})
    view = doc["bufferViews"][doc["images"][0]["bufferView"]]
    png = binary[view["byteOffset"]:view["byteOffset"] + view["byteLength"]]
    with Image.open(io.BytesIO(png)) as atlas:
        assert atlas.mode == "RGBA"
        assert atlas.getchannel("A").getextrema() == (0, 255)
