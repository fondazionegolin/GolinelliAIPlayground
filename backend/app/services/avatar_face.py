"""«Volto vivo»: locates the eyes and mouth painted on a Meshy avatar so the browser can draw an animated face over them.

The browser renders the head from the front (unlit, orthographic) and sends the picture together with the frame it
covers, in the model's own coordinates. A vision model finds the features; the skin colour is sampled from the same
picture. The result is stored inside the GLB (`asset.extras.golinelli_face`), so it travels with the model.
"""
from __future__ import annotations

import base64
import io
import statistics

from PIL import Image
from typing import Literal

from pydantic import BaseModel, Field

from app.services import glb_io
from app.services.visual_comprehension import generate_validated, normalize_image

EXTRA_KEY = "golinelli_face"
VERSION = 2
HEX = r"^#[0-9a-fA-F]{6}$"


class Point(BaseModel):
    x: float = Field(ge=0, le=100, description="percent of image width from the left")
    y: float = Field(ge=0, le=100, description="percent of image height from the top")


class FaceLandmarks(BaseModel):
    face_visible: bool = Field(description="false if no eyes are visible (helmet, visor, back of the head)")
    left_eye: Point = Field(description="center of the pupil/iris of the eye on the left side of the IMAGE")
    right_eye: Point = Field(description="center of the pupil/iris of the eye on the right side of the IMAGE")
    eye_radius: float = Field(ge=.3, le=25, description="half the width of one whole painted eye (white included), percent of image width")
    eye_style: Literal["realistic", "bead"] = Field(description="realistic: eye whites with a coloured iris; bead: plain dark eyes")
    iris_color: str = Field(pattern=HEX, description="iris colour (or the eye colour for bead eyes)")
    has_glasses: bool
    brow_y: float = Field(ge=0, le=100, description="vertical centre of the eyebrows (or where they would be), percent of height")
    brow_width: float = Field(ge=1, le=50, description="width of one eyebrow, percent of image width")
    brow_color: str = Field(pattern=HEX, description="eyebrow colour (hair colour if no brows are painted)")
    mouth: Point = Field(description="center of the mouth; if none is painted, where it would naturally be")
    mouth_width: float = Field(ge=1, le=60, description="mouth width corner to corner, percent of image width")
    mouth_height: float = Field(ge=0, le=40, description="height of the painted mouth (lips included), percent of image height")
    lip_color: str = Field(pattern=HEX, description="colour of the lips, or a slightly darker skin tone if none are painted")


class Feature(BaseModel):
    x: float = Field(ge=0, le=100)
    y: float = Field(ge=0, le=100)
    radius: float = Field(ge=0, le=60, description="for eyes: half the width of the whole eye; for the mouth: half its width")
    height: float = Field(ge=0, le=100, description="full height of the feature, percent of the crop height")


class Refined(BaseModel):
    left_eye: Feature
    right_eye: Feature
    mouth: Feature


class Frame(BaseModel):
    left: float
    right: float
    bottom: float
    top: float


PROMPT = (
    "The image is a FRONT orthographic render of the head of a stylized 3D character (mascot, animal, robot or person), "
    "flat colours, no lighting. Locate the facial features painted or modelled on it, for an animated cartoon face that "
    "will be drawn exactly over them. Measure carefully: the centre of each pupil/iris (left/right as seen in the image, "
    "NOT the centre of glasses frames), the eye size, the eyebrows, the mouth corners and height, and the colours. "
    "If a feature is not painted, give where it naturally belongs for this character. "
    "Coordinates are percentages of the image, origin top-left."
)
REFINE = (
    "Three close-up crops of the same character: 1) the eye on the left of the face picture, 2) the eye on the right, "
    "3) the mouth. In each crop, coordinates are percentages OF THAT CROP (origin top-left). For each eye give the exact "
    "centre of the iris/pupil, `radius` = half the width of the whole visible eye (eye white included, glasses frames "
    "excluded) and `height` = the full visible eye height. For the mouth give its centre, `radius` = half the width from "
    "corner to corner and `height` = full height including lips. Be precise: an animated face is drawn exactly there."
)


def _crop(picture: Image.Image, cx: float, cy: float, half: float) -> tuple[str, tuple[float, float, float]]:
    """Square crop (percent centre/half-size of the picture) upscaled to 384 px; returns data URL and (left, top, size) in percent."""
    half = max(half, 2.0)
    left, top = cx - half, cy - half
    width, height = picture.size
    box = (int(left / 100 * width), int(top / 100 * height), int((left + 2 * half) / 100 * width), int((top + 2 * half) / 100 * height))
    crop = picture.crop(box).resize((384, 384), Image.Resampling.LANCZOS)
    output = io.BytesIO()
    crop.save(output, format="PNG")
    return "data:image/png;base64," + base64.b64encode(output.getvalue()).decode(), (left, top, 2 * half)


def _skin_colour(image: Image.Image, points: list[tuple[float, float]], radius: int) -> str:
    """Median colour around cheek/forehead points, ignoring the white background."""
    pixels = []
    width, height = image.size
    for px, py in points:
        cx, cy = int(px / 100 * width), int(py / 100 * height)
        for x in range(max(0, cx - radius), min(width, cx + radius + 1)):
            for y in range(max(0, cy - radius), min(height, cy + radius + 1)):
                r, g, b = image.getpixel((x, y))[:3]
                if r + g + b < 735:
                    pixels.append((r, g, b))
    if not pixels:
        return "#d9b48f"
    return "#" + "".join(f"{int(statistics.median(channel)):02x}" for channel in zip(*pixels))


async def locate(image_data_url: str, frame: Frame, on_usage) -> dict:
    """Detect the face (coarse pass on the head, precise pass on close-ups) and return it in model coordinates."""
    image = normalize_image(image_data_url)
    found: FaceLandmarks = await generate_validated(
        "avatar_face", PROMPT, FaceLandmarks, FaceLandmarks.model_validate, image, on_usage,
        max_tokens=2000, system_prompt="You locate facial features in images and answer only with JSON matching the schema.",
        role="vision.grounding",
    )
    if not found.face_visible:
        raise ValueError("Non trovo un viso con gli occhi visibili su questo modello.")
    picture = Image.open(io.BytesIO(base64.b64decode(image.split(",", 1)[1]))).convert("RGB")
    left, right = sorted((found.left_eye, found.right_eye), key=lambda p: p.x)
    eye_half = max(found.eye_radius * 2.2, (right.x - left.x) * .42)
    crops = [_crop(picture, left.x, left.y, eye_half), _crop(picture, right.x, right.y, eye_half),
             _crop(picture, found.mouth.x, found.mouth.y, max(found.mouth_width * .85, found.mouth_height * 1.2))]
    refined: Refined = await generate_validated(
        "avatar_face_refine", REFINE, Refined, Refined.model_validate, crops[0][0], on_usage,
        max_tokens=1500, system_prompt="You measure facial features precisely and answer only with JSON matching the schema.",
        role="vision.grounding", extra_images=(crops[1][0], crops[2][0]),
    )

    def back(feature: Feature, crop) -> tuple[float, float, float, float]:
        x0, y0, size = crop[1]
        return x0 + feature.x / 100 * size, y0 + feature.y / 100 * size, feature.radius / 100 * size, feature.height / 100 * size

    lx, ly, lr, lh = back(refined.left_eye, crops[0])
    rx, ry, rr, rh = back(refined.right_eye, crops[1])
    mx, my, mr, mh = back(refined.mouth, crops[2])
    span_x, span_y = frame.right - frame.left, frame.top - frame.bottom
    sx = lambda value: round(value / 100 * span_x, 5)
    sy = lambda value: round(value / 100 * span_y, 5)

    def to_model(x: float, y: float) -> list[float]:
        return [round(frame.left + x / 100 * span_x, 5), round(frame.top - y / 100 * span_y, 5)]

    radius = (lr + rr) / 2 or found.eye_radius
    gap = rx - lx
    cheeks = [(lx - .2 * gap, ly + 2.4 * radius), (rx + .2 * gap, ry + 2.4 * radius), ((lx + rx) / 2, (ly + my) / 2)]
    skin = _skin_colour(picture, [(x, y) for x, y in cheeks if 0 <= x <= 100 and 0 <= y <= 100], max(2, picture.width // 120))
    return {
        "version": VERSION,
        "eyes": [to_model(lx, ly), to_model(rx, ry)],
        "eye_radius": sx(radius),
        "eye_height": sy(((lh + rh) / 2) or radius * 2),
        "eye_style": found.eye_style,
        "iris": found.iris_color,
        "glasses": found.has_glasses,
        "brow_y": round(frame.top - found.brow_y / 100 * span_y, 5),
        "brow_width": sx(found.brow_width),
        "brow_color": found.brow_color,
        "mouth": to_model(mx, my),
        "mouth_width": sx(mr * 2 or found.mouth_width),
        "mouth_height": sy(mh or found.mouth_height),
        "lip": found.lip_color,
        "skin": skin,
    }


def store(data: bytes, face: dict | None) -> bytes:
    return glb_io.set_extra(data, EXTRA_KEY, face)


def read(data: bytes) -> dict | None:
    return glb_io.get_extra(data, EXTRA_KEY)
