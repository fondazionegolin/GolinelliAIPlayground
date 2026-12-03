import io
import zipfile

from PIL import Image, ImageDraw

from app.services import presentation_user_themes as user_themes
from app.services.presentation_layouts import render_outline_slide
from app.services.presentation_studio import apply_theme
from app.services.presentation_themes import deck_theme_ref, resolve_theme, theme_from_deck
from app.services.slide_render import CLIP_SHAPES, _block_html

W, H = 960, 540


def _logo_png() -> bytes:
    image = Image.new("RGBA", (400, 200), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.rectangle((40, 40, 220, 160), fill=(232, 92, 141, 255))
    draw.ellipse((240, 40, 360, 160), fill=(26, 26, 46, 255))
    out = io.BytesIO()
    image.save(out, format="PNG")
    return out.getvalue()


def test_logo_gives_palette_and_goes_on_the_slides(tmp_path, monkeypatch):
    monkeypatch.setattr(user_themes, "UPLOAD_ROOT", tmp_path)
    monkeypatch.setattr(user_themes, "THEME_ASSET_DIR", tmp_path / "themes")
    spec = user_themes.spec_from_image(_logo_png(), "golinelli-logo.png", as_logo=True)
    assert spec["colors"]["background"] == "#FFFFFF"
    assert spec["logo"].startswith("/uploads/themes/") and 2.5 < spec["logo_ratio"] < 2.8  # transparent margins cropped (321×121)
    theme = resolve_theme("custom", {}, spec)
    slide = render_outline_slide({"layout": "title_bullets", "title": "Fonti", "points": ["Sole", "Vento"]}, 1, W, H, theme)
    logo = [b for b in slide["blocks"] if b.get("assetRole") == "logo"]
    assert len(logo) == 1 and logo[0]["style"]["objectFit"] == "contain"
    assert logo[0]["x"] + logo[0]["width"] <= W and logo[0]["zIndex"] == max(b["zIndex"] for b in slide["blocks"])


def test_theme_switch_replaces_or_removes_the_logo():
    with_logo = resolve_theme("custom", {}, {"colors": {"background": "#FFFFFF", "text": "#111111"}, "logo": "/uploads/themes/a.png"})
    slide = render_outline_slide({"layout": "title_bullets", "title": "A", "points": ["b"]}, 1, W, H, with_logo)
    slide["customized"] = True
    [plain], _ = apply_theme([slide], resolve_theme("aula"), W, H)
    assert not any(b.get("assetRole") == "logo" for b in plain["blocks"])


def test_corners_and_type_scale_change_the_render():
    content = {"layout": "cards", "title": "Tre stati della materia", "points": ["Solido: forma propria", "Liquido: volume proprio"]}
    soft = render_outline_slide(content, 1, W, H, resolve_theme("custom", {}, {"colors": {"background": "#FFFFFF", "text": "#111"}}))
    square = render_outline_slide(content, 1, W, H, resolve_theme("custom", {}, {"colors": {"background": "#FFFFFF", "text": "#111"},
                                                                               "corners": "square", "type_scale": {"heading": 0.85}}))
    radius = lambda s: max(b["style"].get("cornerRadius") or 0 for b in s["blocks"] if b["type"] == "rectangle")
    title = lambda s: next(b["style"]["fontSize"] for b in s["blocks"] if b["type"] == "text" and "Tre stati" in b["content"])
    assert radius(soft) > 0 and radius(square) == 0
    assert title(square) < title(soft)


def test_pptx_theme_xml_is_read():
    xml = ('<a:theme xmlns:a="x" name="Scuola"><a:themeElements><a:clrScheme name="c">'
           '<a:dk1><a:sysClr val="windowText" lastClr="111111"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>'
           '<a:accent1><a:srgbClr val="0B5394"/></a:accent1><a:accent2><a:srgbClr val="E69138"/></a:accent2></a:clrScheme>'
           '<a:fontScheme name="f"><a:majorFont><a:latin typeface="Montserrat"/></a:majorFont>'
           '<a:minorFont><a:latin typeface="Open Sans"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>')
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("ppt/theme/theme1.xml", xml)
    declared = user_themes.pptx_theme_xml(buffer.getvalue())
    assert declared["colors"]["accent1"] == "#0B5394" and declared["colors"]["dk1"] == "#111111"
    assert declared["fonts"] == {"heading": "Montserrat", "body": "Open Sans"} and declared["name"] == "Scuola"


def test_deck_theme_round_trip_keeps_saved_id_and_style():
    spec = user_themes.normalize_spec({"colors": {"background": "#FDF6EC", "text": "#222222", "primary": "#C2410C"},
                                       "corners": "round", "layouts": ["timeline", "cards"]}, "Arancio")
    theme = resolve_theme("custom", {"slide_numbers": False}, spec)
    theme["saved_id"] = "abc"
    ref = deck_theme_ref(theme)
    back = theme_from_deck(ref)
    assert back["saved_id"] == "abc" and back["style"]["corners"] == "round" and back["style"]["layouts"] == ["timeline", "cards"]
    assert back["options"]["slide_numbers"] is False


def test_save_deck_as_theme_from_catalogue_and_from_painted_slides():
    theme = resolve_theme("laboratorio")
    slides = [render_outline_slide({"layout": "timeline", "title": "Fasi", "points": ["1: a", "2: b"]}, i, W, H, theme) for i in range(3)]
    spec = user_themes.spec_from_deck(slides, {"id": "laboratorio", "options": {}}, W, H)
    assert spec["colors"]["primary"] == "#0F766E" and spec["fonts"]["heading"] == "Plus Jakarta Sans" and spec["layouts"] == ["timeline"]
    for slide in slides:
        slide.pop("layout")
    painted = user_themes.spec_from_deck(slides, None, W, H)
    assert painted["colors"]["background"] == theme["colors"]["background"]


def test_clip_shapes_render():
    block = {"id": "i", "type": "image", "content": "https://example.org/a.png", "x": 0, "y": 0, "width": 100, "height": 100,
             "style": {"clipShape": "hexagon", "objectFit": "contain"}}
    out = _block_html(block, 1)
    assert CLIP_SHAPES["hexagon"] in out and "object-fit:contain" in out
