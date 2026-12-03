import asyncio
import json
from types import SimpleNamespace

import pytest

from app.services.presentation_content import derive_theme, extract_content, relayout_slide, slide_content, theme_for_slide
from app.services.presentation_layouts import LAYOUTS, fit_problems, render_outline_slide
from app.services.presentation_slide_agent import Deck, apply_ops, run_agent
from app.services.presentation_studio import apply_theme
from app.services.presentation_themes import resolve_theme, theme_from_deck

W, H = 960, 540
PHOTO = "https://example.org/foto.jpg"


def _text(id_, html, x, y, w, h, size, bold=False, color="#1F2937", font="Calibri"):
    return {"id": id_, "type": "text", "content": html, "x": x, "y": y, "width": w, "height": h, "zIndex": 2,
            "style": {"fontSize": size, "fontWeight": "bold" if bold else "normal", "color": color, "fontFamily": font}}


IMPORTED = {
    "id": "s1", "title": "Le fonti di energia",
    "blocks": [
        {"id": "bg", "type": "rectangle", "x": 0, "y": 0, "width": W, "height": H, "zIndex": 0, "locked": True,
         "style": {"fill": "#FDF6EC", "stroke": "#FDF6EC", "strokeWidth": 0}},
        {"id": "bar", "type": "rectangle", "x": 60, "y": 120, "width": 80, "height": 6, "zIndex": 1, "style": {"fill": "#C2410C"}},
        _text("t", "<p>Le fonti di energia</p>", 60, 40, 700, 70, 40, True, "#7C2D12", "Montserrat"),
        _text("b", "<ul><li><p>Solare: luce del sole</p></li><li><p>Eolica: forza del vento</p></li>"
                   "<li><p>Idroelettrica: acqua in movimento</p></li></ul>", 60, 150, 480, 300, 22),
        {"id": "img", "type": "image", "content": PHOTO, "x": 600, "y": 140, "width": 300, "height": 300, "zIndex": 3, "style": {}},
        _text("n", "<p>7</p>", 900, 500, 40, 20, 12),
    ],
}


def test_extract_content_reads_a_free_slide():
    content = extract_content(IMPORTED, W, H)
    assert content["title"] == "Le fonti di energia"
    assert content["points"] == ["Solare: luce del sole", "Eolica: forza del vento", "Idroelettrica: acqua in movimento"]
    assert content["image_urls"] == [PHOTO]


def test_extract_content_cards_on_panels_become_head_body_points():
    slide = {"blocks": [
        _text("t", "<p>Tre stati</p>", 60, 30, 600, 60, 36, True),
        {"id": "p1", "type": "rectangle", "x": 60, "y": 150, "width": 260, "height": 200, "zIndex": 1, "style": {"fill": "#EEE"}},
        {"id": "p2", "type": "rectangle", "x": 350, "y": 150, "width": 260, "height": 200, "zIndex": 1, "style": {"fill": "#EEE"}},
        _text("h1", "<p><strong>Solido</strong></p>", 80, 170, 220, 30, 22, True),
        _text("d1", "<p>Forma propria</p>", 80, 210, 220, 60, 18),
        _text("h2", "<p><strong>Liquido</strong></p>", 370, 170, 220, 30, 22, True),
        _text("d2", "<p>Forma del recipiente</p>", 370, 210, 220, 60, 18),
    ]}
    assert extract_content(slide, W, H)["points"] == ["Solido: Forma propria", "Liquido: Forma del recipiente"]


def test_derive_theme_keeps_the_imported_look():
    spec = derive_theme(IMPORTED, W, H)
    assert spec["colors"]["background"] == "#FDF6EC"
    assert spec["fonts"]["heading"] == "Montserrat"
    assert spec["colors"]["primary"] in {"#C2410C", "#7C2D12"}


@pytest.mark.parametrize("layout", list(LAYOUTS))
def test_relayout_of_an_imported_slide_keeps_text_picture_and_look(layout):
    theme = theme_for_slide(None, IMPORTED, W, H)
    slide, _ = relayout_slide(IMPORTED, layout, index=2, width=W, height=H, theme=theme)
    assert slide["id"] == "s1" and slide["layout"] == layout
    texts = " ".join(b["content"] for b in slide["blocks"] if b["type"] == "text")
    if layout not in {"big_stat", "quote", "table"}:
        assert "fonti di energia" in texts or "Solare" in texts
    if LAYOUTS[layout].get("image"):
        assert any(b["type"] == "image" and b["content"] == PHOTO for b in slide["blocks"]), "the picture must survive"
    if layout != "editorial":  # the paper layout is serif by design
        assert any("Montserrat" in str((b.get("style") or {}).get("fontFamily")) for b in slide["blocks"] if b["type"] == "text")


def test_studio_slide_keeps_generated_picture_across_layouts():
    theme = resolve_theme("aula")
    slide = render_outline_slide({"layout": "image_split", "title": "Il bosco", "points": ["Alberi", "Funghi"],
                                  "image_prompt": "bosco"}, 2, W, H, theme)
    slot = next(b for b in slide["blocks"] if b["type"] == "image")
    slot["content"] = "/uploads/generated/bosco.png"
    for layout in ("image_left", "image_top", "image_hero", "image_frame"):
        moved, _ = relayout_slide(slide, layout, index=2, width=W, height=H, theme=theme)
        assert any(b.get("content") == "/uploads/generated/bosco.png" for b in moved["blocks"]), layout
    plain, _ = relayout_slide(slide, "title_bullets", index=2, width=W, height=H, theme=theme)
    back, _ = relayout_slide(plain, "image_right", index=2, width=W, height=H, theme=theme)
    assert any(b.get("imagePrompt") == "bosco" for b in back["blocks"])


def test_fit_problems_explain_the_mismatch():
    assert fit_problems("matrix_2x2", {"points": ["a", "b"]})
    assert fit_problems("cards", {"points": ["a"] * 7})[0].startswith("Al massimo")
    assert not fit_problems("title_bullets", {"points": ["a", "b"]})


def test_theme_switch_recolours_shape_pictures():
    slide = render_outline_slide({"layout": "process_arrows", "title": "Fasi", "points": ["Uno: a", "Due: b", "Tre: c"]},
                                 1, W, H, resolve_theme("aula"))
    before = [b["content"] for b in slide["blocks"] if b.get("assetRole") == "shape"]
    slide["customized"] = True  # force the recolour path instead of a re-render
    [after_slide], _ = apply_theme([slide], resolve_theme("notte"), W, H)
    after = [b["content"] for b in after_slide["blocks"] if b.get("assetRole") == "shape"]
    assert before and after and before != after


def test_custom_theme_round_trip():
    spec = derive_theme(IMPORTED, W, H)
    resolved = theme_from_deck({"id": "custom", "options": {}, "custom": spec})
    assert resolved and resolved["colors"]["background"] == "#FDF6EC"


def _deck():
    theme = resolve_theme("aula")
    slides = [render_outline_slide({"layout": "cover", "title": "Energia"}, 0, W, H, theme)]
    slides.append(render_outline_slide({"layout": "title_bullets", "title": "Fonti", "points": [
        "Solare: luce", "Eolica: vento", "Idro: acqua", "Geotermica: calore", "Biomasse: materia organica", "Nucleare: atomo",
        "Fossili: carbone e petrolio"]}, 1, W, H, theme))
    return slides


def test_apply_ops_structural_operations():
    slides = _deck()
    deck = Deck("Energia", slides, {"id": "aula", "options": {}}, W, H)
    target = slides[1]["id"]
    done = apply_ops(deck, [
        {"op": "split_slide", "slide": target, "parts": [
            {"layout": "icon_cards", "content": {"title": "Rinnovabili", "points": ["Solare: luce", "Eolica: vento", "Idro: acqua"]}},
            {"layout": "pros_cons", "content": {"title": "Non rinnovabili", "points": ["Molta energia"], "points_right": ["Emissioni"]}},
        ]},
        {"op": "add_image", "slide": target, "prompt": "pannelli solari su un tetto", "position": "left"},
        {"op": "insert_slide", "after": target, "layout": "class_question", "content": {"title": "Quale fonte usi a casa?"}},
        {"op": "set_theme", "theme_id": "natura"},
    ], None)
    assert len(done) == 4
    assert len(deck.slides) == 4
    assert deck.get(target)["layout"] == "image_left"
    assert any(b.get("autoGenerate") for b in deck.get(target)["blocks"])
    patch = deck.patch()
    assert patch["theme"]["id"] == "natura" and patch["order"][1] == target


def test_agent_loop_renders_and_streams_a_patch():
    pytest.importorskip("playwright")
    slides = _deck()
    target = slides[1]["id"]
    calls = []

    async def director(prompt, system, max_tokens):
        calls.append(prompt)
        ops = [{"op": "set_layout", "slide": target, "layout": "timeline_vertical"}] if len(calls) == 1 else []
        return SimpleNamespace(content=json.dumps({"plan": "linea del tempo", "ops": ops, "message": "Fatto"}),
                               provider="x", model="y", prompt_tokens=1, completion_tokens=1)

    async def collect():
        events = []
        async for event in run_agent(request="rendila una linea del tempo", title="Energia", slides=slides,
                                     theme={"id": "aula", "options": {}}, width=W, height=H, scope="slide", current_id=target,
                                     selected_ids=[], history=[], language="it", director=director, critic=None,
                                     usage=SimpleNamespace(add=lambda *a: None)):
            events.append(event)
        return events

    try:
        events = asyncio.run(collect())
    except RuntimeError as exc:  # no Chromium in this environment
        pytest.skip(str(exc))
    done = events[-1]
    assert done["type"] == "done" and done["patch"]["slides"][0]["layout"] == "timeline_vertical"
    assert any(e["type"] == "review" for e in events) or any(e.get("agent") == "Occhio" for e in events)
