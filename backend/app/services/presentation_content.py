"""What a slide *says*, independent of how it is drawn: the bridge that lets any slide change layout.

- ``slide_content``: structured content of a slide. Studio slides carry it (``layout`` + ``content``); slides
  edited by hand, imported from PowerPoint or drawn freely are read back from their blocks (title by size and
  position, lists from paragraphs/list items, cards from text grouped on a panel, pictures, a big number).
- ``derive_theme``: the palette and fonts a slide already uses, so an unthemed (imported) slide keeps its look
  when it is re-laid out.
- ``relayout_slide``: content + layout + theme → a new slide, deterministically (no LLM).
"""
from __future__ import annotations

import html as html_lib
import re
import uuid
from collections import Counter
from typing import Optional

from app.services.presentation_layouts import (LAYOUTS, MAX_POINTS, _clean_url, fit_problems, normalize_content,
                                               render_outline_slide)
from app.services.presentation_themes import contrast_ratio, custom_base, is_dark, mix, parse_color, resolve_theme, to_hex

_TAG_RE = re.compile(r"<[^>]+>")
_BLOCK_SPLIT_RE = re.compile(r"</(?:p|li|h[1-6]|div)>|<br\s*/?>", re.IGNORECASE)
_STAT_RE = re.compile(r"^[~≈+\-−]?\s?\d[\d.,]*\s?(%|‰|°C?|x|×|k|K|M|mln|mld|bn|€|\$)?$")
_SLIDE_NUMBER_RE = re.compile(r"^\d{1,3}$")


def _num(value, default: float = 0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _plain(fragment: str) -> str:
    text = html_lib.unescape(_TAG_RE.sub(" ", fragment or ""))
    return re.sub(r"\s+", " ", text).strip()


def _paragraphs(content: str) -> list[str]:
    parts = _BLOCK_SPLIT_RE.split(str(content or ""))
    items = [_plain(part) for part in parts]
    return [re.sub(r"^[•\-–▪●◦*]\s*", "", item) for item in items if item]


def _is_bold(block: dict) -> bool:
    style = block.get("style") or {}
    content = str(block.get("content") or "")
    return str(style.get("fontWeight") or "").lower() in {"bold", "600", "700", "800", "900"} or (
        content.lstrip().lower().startswith(("<p><strong>", "<strong>", "<b>", "<p><b>")))


def _first_family(stack: object) -> str:
    return str(stack or "").split(",")[0].strip().strip("'\"")


def _real_image(block: dict, width: float, height: float) -> bool:
    if block.get("type") != "image" or block.get("assetRole") or block.get("hidden"):
        return False
    return bool(_clean_url(block.get("content")))


def _text_blocks(slide: dict, width: float, height: float) -> list[dict]:
    texts = []
    for block in slide.get("blocks") or []:
        if not isinstance(block, dict) or block.get("type") != "text" or block.get("hidden"):
            continue
        text = _plain(block.get("content") or "")
        if not text:
            continue
        size = _num((block.get("style") or {}).get("fontSize"), 18)
        y = _num(block.get("y"))
        # Footers, slide numbers and tiny captions are chrome, not content.
        if (_SLIDE_NUMBER_RE.match(text) and size <= 16) or (y > height * 0.9 and size <= 13):
            continue
        texts.append({"block": block, "text": text, "size": size, "bold": _is_bold(block), "x": _num(block.get("x")), "y": y,
                      "w": _num(block.get("width")), "h": _num(block.get("height"))})
    texts.sort(key=lambda t: (round(t["y"] / 12), t["x"]))
    return texts


def _panels(slide: dict, width: float, height: float) -> list[dict]:
    panels = []
    for block in slide.get("blocks") or []:
        if not isinstance(block, dict) or block.get("type") not in {"rectangle", "ellipse"}:
            continue
        w, h = _num(block.get("width")), _num(block.get("height"))
        if w >= width * 0.9 and h >= height * 0.85:
            continue
        if w * h >= width * height * 0.025:
            panels.append({"x": _num(block.get("x")), "y": _num(block.get("y")), "w": w, "h": h})
    return panels


def _inside(text: dict, panel: dict) -> bool:
    cx, cy = text["x"] + text["w"] / 2, text["y"] + min(text["h"], 40) / 2
    return panel["x"] <= cx <= panel["x"] + panel["w"] and panel["y"] <= cy <= panel["y"] + panel["h"]


def extract_content(slide: dict, width: float, height: float) -> dict:
    """Read a free-form slide back into Studio content fields."""
    texts = _text_blocks(slide, width, height)
    content: dict = {"title": "", "subtitle": "", "points": [], "points_right": [], "left_label": "", "right_label": "",
                     "stat_value": "", "stat_label": "", "quote": "", "attribution": "", "image_prompt": "", "icons": []}
    images = [b for b in slide.get("blocks") or [] if isinstance(b, dict) and _real_image(b, width, height)]
    images.sort(key=lambda b: -_num(b.get("width")) * _num(b.get("height")))
    content["image_urls"] = [b.get("content") for b in images][:4]
    prompts = [str(b.get("imagePrompt") or "") for b in slide.get("blocks") or []
               if isinstance(b, dict) and b.get("type") == "image" and not b.get("assetRole") and b.get("imagePrompt")]
    if prompts:
        content["image_prompt"] = prompts[0][:400]
    content["icons"] = [str(b.get("iconName")) for b in sorted(
        (b for b in slide.get("blocks") or [] if isinstance(b, dict) and b.get("assetRole") == "icon" and b.get("iconName")),
        key=lambda b: (round(_num(b.get("y")) / 20), _num(b.get("x"))))]
    if not texts:
        content["title"] = str(slide.get("title") or "")[:160]
        return content

    # Title: biggest text in the upper part (or anywhere when nothing is up there).
    upper = [t for t in texts if t["y"] < height * 0.4] or texts
    title = max(upper, key=lambda t: (t["size"] + (4 if t["bold"] else 0), -t["y"]))
    remaining = [t for t in texts if t is not title]

    # A big lone number is a stat, not a title.
    if _STAT_RE.match(title["text"]) and title["size"] >= 40:
        content["stat_value"] = title["text"][:24]
        below = sorted((t for t in remaining if t["y"] > title["y"]), key=lambda t: t["y"])
        if below:
            content["stat_label"] = below[0]["text"][:120]
            remaining = [t for t in remaining if t is not below[0]]
        if remaining:
            content["subtitle"] = " ".join(t["text"] for t in remaining)[:280]
        content["title"] = content["stat_label"] or str(slide.get("title") or "")
        return content

    # A quotation: one long italic/quoted text.
    if title["text"][:1] in "“\"«" or (str((title["block"].get("style") or {}).get("fontStyle")) == "italic" and len(title["text"]) > 50):
        content["quote"] = title["text"].strip("“”\"«» ")[:360]
        if remaining:
            content["attribution"] = remaining[0]["text"].lstrip("—–- ")[:80]
        return content
    content["title"] = title["text"][:160]

    # Subtitle: a short, smaller, single-paragraph text right under the title.
    under = [t for t in remaining if title["y"] < t["y"] <= title["y"] + title["h"] + height * 0.14 and t["size"] < title["size"]
             and len(_paragraphs(t["block"].get("content"))) == 1 and len(t["text"]) <= 200]
    if under:
        subtitle = min(under, key=lambda t: t["y"])
        content["subtitle"] = subtitle["text"][:280]
        remaining = [t for t in remaining if t is not subtitle]

    # Cards: texts sitting on the same panel become one 'Head: body' point.
    groups: list[list[dict]] = []
    loose: list[dict] = []
    for panel in sorted(_panels(slide, width, height), key=lambda p: (round(p["y"] / 30), p["x"])):
        members = [t for t in remaining if _inside(t, panel) and not any(t in g for g in groups)]
        if len(members) >= 2:
            groups.append(sorted(members, key=lambda t: t["y"]))
    grouped = {id(t) for g in groups for t in g}
    loose = [t for t in remaining if id(t) not in grouped]

    points: list[tuple[float, float, str]] = []
    for group in groups:
        head, rest = group[0], group[1:]
        body = " ".join(t["text"] for t in rest)
        if len(head["text"]) <= 60 and (head["bold"] or head["size"] > rest[0]["size"]):
            points.append((group[0]["x"], group[0]["y"], f"{head['text']}: {body}"))
        else:
            points.append((group[0]["x"], group[0]["y"], " ".join(t["text"] for t in group)))
    for text in loose:
        for paragraph in _paragraphs(text["block"].get("content")):
            points.append((text["x"], text["y"], paragraph[:220]))

    # Two clear columns (side by side, both with content) stay two lists.
    xs = sorted({round(p[0] / 40) for p in points})
    if len(points) >= 4 and len(xs) >= 2:
        split = width / 2
        left = [p for p in points if p[0] < split - 20]
        right = [p for p in points if p[0] >= split - 20]
        if len(left) >= 2 and len(right) >= 2 and not groups:
            left.sort(key=lambda p: p[1])
            right.sort(key=lambda p: p[1])
            content["points"] = [p[2] for p in left]
            content["points_right"] = [p[2] for p in right]
            for side, key in (("points", "left_label"), ("points_right", "right_label")):
                first = content[side][0]
                if len(first) <= 40 and len(content[side]) > 1:
                    content[key] = first
                    content[side] = content[side][1:]
            return content
    points.sort(key=lambda p: (round(p[1] / 16), p[0]))
    content["points"] = [p[2] for p in points]
    return content


def slide_content(slide: dict, width: float, height: float) -> dict:
    """Studio content when the slide still matches it; otherwise read back from the blocks. Pictures already
    on the slide always come along (a re-layout must never lose a generated image)."""
    stored = slide.get("content") if isinstance(slide.get("content"), dict) else None
    if stored and slide.get("layout") in LAYOUTS and not slide.get("customized"):
        content = dict(stored)
        real = [b.get("content") for b in slide.get("blocks") or [] if isinstance(b, dict) and _real_image(b, width, height)]
        if real:
            content["image_urls"] = real[:4]
        return normalize_content(content)
    extracted = extract_content(slide, width, height)
    if stored:
        for key in ("image_prompt", "icons", "table", "attribution"):
            if stored.get(key) and not extracted.get(key):
                extracted[key] = stored[key]
    return normalize_content(extracted)


def derive_theme(slide: dict, width: float, height: float) -> dict:
    """Custom theme spec from what an unthemed slide paints: background, ink, title/body fonts, accents."""
    blocks = [b for b in slide.get("blocks") or [] if isinstance(b, dict) and not b.get("hidden")]
    blocks.sort(key=lambda b: _num(b.get("zIndex")))
    background = None
    for block in blocks:
        if block.get("type") == "rectangle" and _num(block.get("width")) >= width * 0.9 and _num(block.get("height")) >= height * 0.85:
            fill = (block.get("style") or {}).get("fill")
            if parse_color(fill) and parse_color(fill)[3] >= 0.95:
                background = fill
    background = background or slide.get("backgroundColor") or "#FFFFFF"
    if not parse_color(background):
        background = "#FFFFFF"
    background = to_hex(parse_color(background)[:3])

    ink: Counter = Counter()
    heading_font, body_fonts = "", Counter()
    texts = _text_blocks(slide, width, height)
    biggest = max(texts, key=lambda t: t["size"], default=None)
    for text in texts:
        style = text["block"].get("style") or {}
        color = style.get("color")
        if parse_color(color) and contrast_ratio(color, background) >= 3:
            ink[to_hex(parse_color(color)[:3])] += len(text["text"])
        family = _first_family(style.get("fontFamily"))
        if text is biggest and family:
            heading_font = family
        elif family:
            body_fonts[family] += len(text["text"])
    text_color = ink.most_common(1)[0][0] if ink else ("#F8FAFC" if is_dark(background) else "#111827")

    accents: Counter = Counter()
    for block in blocks:
        if block.get("type") not in {"rectangle", "ellipse", "line"}:
            continue
        style = block.get("style") or {}
        for key in ("fill", "stroke"):
            color = style.get(key)
            parsed = parse_color(color)
            if not parsed or parsed[3] < 0.9:
                continue
            hex_color = to_hex(parsed[:3])
            if contrast_ratio(hex_color, background) >= 1.6 and hex_color != text_color:
                accents[hex_color] += 1
    for text in texts:  # coloured headings count as brand colours too
        color = (text["block"].get("style") or {}).get("color")
        parsed = parse_color(color)
        if parsed and to_hex(parsed[:3]) != text_color and contrast_ratio(color, background) >= 3:
            accents[to_hex(parsed[:3])] += 2
    ranked = [color for color, _ in accents.most_common(3)]
    primary = ranked[0] if ranked else text_color
    accent = ranked[1] if len(ranked) > 1 else (mix(primary, background, 0.35) if primary != text_color else primary)
    body_font = body_fonts.most_common(1)[0][0] if body_fonts else heading_font or "Inter"
    return {
        "name": "Stile della presentazione",
        "colors": {"background": background, "text": text_color, "primary": primary, "accent": accent,
                   "surface": mix(background, text_color, 0.05), "border": mix(background, text_color, 0.14),
                   "muted": mix(text_color, background, 0.3)},
        "fonts": {"heading": heading_font or body_font, "body": body_font},
        "motif": "none",
    }


def theme_for_slide(deck_theme: Optional[dict], slide: dict, width: float, height: float) -> dict:
    """The deck's theme when it has one, else the slide's own look as a custom theme."""
    from app.services.presentation_themes import theme_from_deck

    resolved = theme_from_deck(deck_theme) if deck_theme else None
    if resolved:
        return resolved
    spec = derive_theme(slide, width, height)
    return resolve_theme("custom", {"slide_numbers": False}, spec) if custom_base(spec) else resolve_theme(None)


def guess_layout(content: dict, *, index: int = 1) -> str:
    """A sensible layout for content read back from a free slide (used when a slide is normalised)."""
    points = content.get("points") or []
    heads = sum(1 for p in points if ":" in p[:60])
    if index == 0 and len(points) <= 1:
        return "cover"
    if content.get("stat_value"):
        return "big_stat"
    if content.get("quote"):
        return "quote"
    if content.get("table"):
        return "table"
    if content.get("points_right"):
        return "two_column"
    if content.get("image_urls"):
        return "image_right" if len(points) <= 5 else "image_top"
    if 2 <= len(points) <= 6 and heads >= len(points) - 1:
        return "icon_cards" if len(points) != 3 else "cards"
    if not points:
        return "section"
    return "title_bullets"


def slide_number_of(index: int, layout: str) -> Optional[int]:
    return None if layout == "cover" else index + 1


def relayout_slide(slide: dict, layout: str, *, index: int, width: float, height: float, theme: dict,
                   content: Optional[dict] = None) -> tuple[dict, list[str]]:
    """Same slide (id, title, notes), new arrangement. Returns (slide, problems with the fit)."""
    content = normalize_content(content) if content is not None else slide_content(slide, width, height)
    if LAYOUTS.get(layout, {}).get("image") and not content["image_prompt"]:
        content["image_prompt"] = content["title"] or str(slide.get("title") or "")
    problems = fit_problems(layout, content)
    rendered = render_outline_slide({**content, "layout": layout, "id": slide.get("id") or str(uuid.uuid4()),
                                     "notes": slide.get("speakerNotes") or ""}, index, width, height, theme, strict=True)
    if slide.get("title") and not content.get("title"):
        rendered["title"] = slide["title"]
    return rendered, problems


def compact_content(content: dict) -> dict:
    """Content without empty fields and without inline image bytes (for prompts)."""
    out = {}
    for key, value in content.items():
        if value in ("", [], None):
            continue
        if key == "image_urls":
            out["images"] = len(value)
            continue
        out[key] = value
    return out


__all__ = ["slide_content", "extract_content", "derive_theme", "theme_for_slide", "relayout_slide", "compact_content", "MAX_POINTS"]
