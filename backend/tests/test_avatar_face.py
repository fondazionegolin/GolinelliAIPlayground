import asyncio
import base64
import io

import pytest
from PIL import Image, ImageDraw

from app.services import avatar_face, glb_io


def tiny_glb() -> bytes:
    return glb_io.join({"asset": {"version": "2.0"}, "buffers": [{"byteLength": 4}]}, b"\1\2\3\4")


def test_extras_round_trip_keeps_binary():
    data = avatar_face.store(tiny_glb(), {"version": 1, "eyes": [[0, 1], [1, 1]]})
    assert avatar_face.read(data)["eyes"] == [[0, 1], [1, 1]]
    assert glb_io.split(data)[1].startswith(b"\1\2\3\4")
    assert avatar_face.read(avatar_face.store(data, None)) is None


def test_invalid_glb_is_rejected():
    with pytest.raises(glb_io.GlbError):
        glb_io.split(b"nope" * 10)


COARSE = {
    "face_visible": True, "left_eye": {"x": 67.5, "y": 40}, "right_eye": {"x": 32.5, "y": 40}, "eye_radius": 5,
    "eye_style": "realistic", "iris_color": "#7a4a22", "has_glasses": False, "brow_y": 30, "brow_width": 12,
    "brow_color": "#3a2a20", "mouth": {"x": 50, "y": 70}, "mouth_width": 20, "mouth_height": 6, "lip_color": "#c96f63",
}


def _head_picture() -> str:
    picture = Image.new("RGB", (200, 200), "white")
    draw = ImageDraw.Draw(picture)
    draw.ellipse((20, 20, 180, 190), fill=(200, 120, 60))   # orange head
    draw.ellipse((55, 70, 75, 90), fill=(0, 0, 0))           # eyes
    draw.ellipse((125, 70, 145, 90), fill=(0, 0, 0))
    buffer = io.BytesIO()
    picture.save(buffer, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode()


def test_locate_refines_and_converts_to_model_coordinates(monkeypatch):
    calls = []

    async def fake(stage, instruction, schema, validate, image, on_usage, **kwargs):
        calls.append((stage, kwargs.get("extra_images")))
        if schema is avatar_face.FaceLandmarks:
            return schema.model_validate(COARSE)
        # Close-ups are centred on the coarse guesses: the refined centres sit in the middle of each crop.
        centre = {"x": 50, "y": 50, "radius": 17, "height": 20}
        return schema.model_validate({"left_eye": centre, "right_eye": centre, "mouth": {**centre, "radius": 30}})

    monkeypatch.setattr(avatar_face, "generate_validated", fake)
    face = asyncio.run(avatar_face.locate(_head_picture(), avatar_face.Frame(left=-1, right=1, bottom=0, top=2), None))
    assert [stage for stage, _ in calls] == ["avatar_face", "avatar_face_refine"]
    assert len(calls[1][1]) == 2                                   # right eye and mouth crops go along
    assert face["version"] == avatar_face.VERSION
    assert face["eyes"] == [[-0.35, 1.2], [0.35, 1.2]]          # sorted left to right
    assert face["mouth"] == [0.0, 0.6]
    assert face["eye_radius"] == pytest.approx(.1, abs=1e-3)     # 17% of a 29.4%-wide crop, in a 2-unit frame
    assert face["eye_style"] == "realistic" and face["iris"] == "#7a4a22"
    assert face["brow_y"] == pytest.approx(1.4)
    assert face["skin"] == "#c8783c"


def test_hidden_face_is_reported(monkeypatch):
    async def fake(stage, instruction, schema, validate, image, on_usage, **kwargs):
        return schema.model_validate({**COARSE, "face_visible": False})
    monkeypatch.setattr(avatar_face, "generate_validated", fake)
    image = "data:image/png;base64," + base64.b64encode(_png()).decode()
    with pytest.raises(ValueError):
        asyncio.run(avatar_face.locate(image, avatar_face.Frame(left=0, right=1, bottom=0, top=1), None))


def _png() -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (8, 8), "white").save(buffer, format="PNG")
    return buffer.getvalue()
