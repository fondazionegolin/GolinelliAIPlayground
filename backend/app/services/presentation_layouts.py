"""Deterministic slide layout rendering for AI-generated presentations.

Root-cause fixes for malformed AI slides:
- the LLM never emits pixel geometry: it picks a named *layout* and writes the structured
  content (title, points, a stat, a quote...); these renderers turn that into concrete,
  in-bounds, text-fit blocks;
- the LLM never picks colours: every colour comes from a semantic role of a resolved theme
  (see presentation_themes.resolve_theme), whose text roles are contrast-checked. Each generated
  block records its roles in ``themeRole`` so the editor can switch theme later without
  re-generating (and without losing the user's manual edits);
- there are no decorative shapes without a purpose: shapes are backgrounds, cards, list markers
  or a single theme motif.

Used by the Presentation Studio (outline → template → render), by the one-shot chat generator
(POST /llm/presentations/agent) and by its fallback, so there is one source of truth.
"""
import html
import logging
import math
import uuid
from typing import Optional
from urllib.parse import quote_plus

from app.services.presentation_themes import CORNER_STYLES, resolve_theme

logger = logging.getLogger(__name__)
from app.services.presentation_assets import ICON_NAMES, SHAPE_NAMES, icon_for, icon_image, paper_image, shape_image

# ---------------------------------------------------------------------------
# Text fitting: estimates wrapped line count from content length / box width / font size using a
# character-width heuristic (no headless browser server-side). Also used by the sanitizer and the
# quality pass as a defense-in-depth check for blocks that don't come from a layout renderer.
# ---------------------------------------------------------------------------

AVG_CHAR_WIDTH_EM = 0.53  # heuristic average glyph width for common UI sans-serif fonts, in em
_FONT_WIDTH_EM = {"lexend": 0.58, "plus jakarta": 0.55, "georgia": 0.51, "inter": 0.53}


def _char_width_for(font_family: str) -> float:
    family = (font_family or "").lower()
    for key, width in _FONT_WIDTH_EM.items():
        if family.startswith(key) or family.startswith(f"'{key}"):
            return width
    return AVG_CHAR_WIDTH_EM


def estimate_wrapped_lines(text: str, box_width: float, font_size: float, char_width_em: float = AVG_CHAR_WIDTH_EM) -> int:
    if not text:
        return 1
    chars_per_line = max(1, int(box_width / max(1.0, font_size * char_width_em)))
    lines = 0
    for paragraph in text.split("\n") or [""]:
        # Word-wrap wastes the tail of each line: approximate with a 0.92 fill factor.
        lines += max(1, math.ceil(len(paragraph) / max(1, chars_per_line * 0.95)))
    return max(1, lines)


def estimate_text_height(text: str, box_width: float, font_size: float, line_height: float, padding: float = 0,
                         char_width_em: float = AVG_CHAR_WIDTH_EM) -> float:
    lines = estimate_wrapped_lines(text, max(1.0, box_width - 2 * padding), font_size, char_width_em)
    return lines * font_size * line_height + 2 * padding


def fit_font_size(
    text: str,
    box_width: float,
    box_height: float,
    base_font_size: float,
    min_font_size: float = 10,
    line_height: float = 1.25,
    padding: float = 0,
    char_width_em: float = AVG_CHAR_WIDTH_EM,
) -> float:
    """Shrinks font size step-wise until the estimated wrapped text height fits the box."""
    font_size = base_font_size
    while font_size > min_font_size:
        if estimate_text_height(text, box_width, font_size, line_height, padding, char_width_em) <= box_height:
            return font_size
        font_size -= 1
    return min_font_size


# ---------------------------------------------------------------------------
# Content normalisation: accepts both the Studio outline fields and the older composer fields.
# ---------------------------------------------------------------------------

MAX_POINTS = 8
MAX_IMAGES = 4


def _clean_url(value) -> str:
    """A picture the slide can show: http(s), the platform's own uploads or an inline data image. Placeholders
    are not pictures (their slot shows the prompt instead)."""
    url = str(value or "").strip()
    if not url or "placehold.co" in url:
        return ""
    if url.startswith("data:image/") and len(url) <= 12_000_000:
        return url
    if url.startswith(("https://", "http://", "/uploads/", "/api/")) and len(url) <= 2000:
        return url
    return ""


def _clean_urls(value) -> list[str]:
    items = value if isinstance(value, list) else [value]
    urls: list[str] = []
    for item in items:
        url = _clean_url(item)
        if url and url not in urls:
            urls.append(url)
    return urls[:MAX_IMAGES]


def _clean_table(value) -> list[list[str]]:
    if not isinstance(value, list):
        return []
    rows = []
    for row in value[:7]:
        if isinstance(row, str):
            row = [cell for cell in row.split("|")]
        if isinstance(row, list):
            cells = [str(cell).strip()[:80] for cell in row[:5]]
            if any(cells):
                rows.append(cells)
    width = max((len(row) for row in rows), default=0)
    return [row + [""] * (width - len(row)) for row in rows]


def _clean_list(value, limit: int = MAX_POINTS) -> list[str]:
    if isinstance(value, str):
        value = [line for line in value.split("\n")]
    if not isinstance(value, list):
        return []
    return [str(item).strip()[:220] for item in value if str(item).strip()][:limit]


def normalize_content(content: Optional[dict]) -> dict:
    content = content if isinstance(content, dict) else {}
    points = _clean_list(content.get("points") or content.get("bullets") or content.get("steps") or content.get("left_bullets"))
    points_right = _clean_list(content.get("points_right") or content.get("right_bullets"))
    return {
        "title": str(content.get("title") or "").strip()[:160],
        "subtitle": str(content.get("subtitle") or content.get("supporting_text") or "").strip()[:280],
        "points": points,
        "points_right": points_right,
        "left_label": str(content.get("left_label") or "").strip()[:60],
        "right_label": str(content.get("right_label") or "").strip()[:60],
        "stat_value": str(content.get("stat_value") or "").strip()[:24],
        "stat_label": str(content.get("stat_label") or "").strip()[:120],
        "quote": str(content.get("quote") or content.get("quote_text") or "").strip()[:360],
        "attribution": str(content.get("attribution") or "").strip()[:80],
        "image_prompt": str(content.get("image_prompt") or "").strip()[:400],
        "image_urls": _clean_urls([content.get("image_url"), *(content.get("image_urls") if isinstance(content.get("image_urls"), list) else [])]),
        "table": _clean_table(content.get("table")),
        "icons": [name if isinstance(name, str) and name in ICON_NAMES else "" for name in
                  (content.get("icons") if isinstance(content.get("icons"), list) else [])[:MAX_POINTS]],
    }


# ---------------------------------------------------------------------------
# Themed block kit
# ---------------------------------------------------------------------------

class _Kit:
    def __init__(self, width: float, height: float, theme: dict):
        self.w = width
        self.h = height
        self.theme = theme
        self.c = theme["colors"]
        self.fonts = theme["fonts"]
        self.scale = 1.15 if theme.get("options", {}).get("large_text") else 1.0
        look = theme.get("style") if isinstance(theme.get("style"), dict) else {}
        self.corner = CORNER_STYLES.get(look.get("corners"), 1.0)
        type_scale = look.get("type_scale") if isinstance(look.get("type_scale"), dict) else {}
        self.type_scale = {"heading": float(type_scale.get("heading") or 1.0), "body": float(type_scale.get("body") or 1.0)}
        self.mx = width * 0.07
        self.blocks: list[dict] = []
        self.image_urls: list[str] = []
        self._image_slot = 0

    def size(self, base: float, font: str = "body") -> float:
        """Base size × «large text» × the theme's type scale for the role (heading / body)."""
        return base * self.scale * self.type_scale.get("heading" if font == "heading" else "body", 1.0)

    def radius(self, value: float, w: float, h: float) -> float:
        """Corner rounding of the theme (square / soft / round), never more than half the shorter side."""
        return round(min(value * self.corner, max(0.0, min(w, h) / 2)), 1)

    def _add(self, block: dict) -> dict:
        block["id"] = str(uuid.uuid4())
        block["zIndex"] = len(self.blocks)
        block["rotation"] = 0
        self.blocks.append(block)
        return block

    def rect(self, x, y, w, h, fill_role: str, *, radius=0, stroke_role: Optional[str] = None, stroke_width=0):
        role = {"fill": fill_role}
        if stroke_role:
            role["stroke"] = stroke_role
        return self._add({
            "type": "rectangle", "content": "", "x": round(x, 1), "y": round(y, 1), "width": round(w, 1), "height": round(h, 1),
            "style": {"fill": self.c[fill_role], "stroke": self.c[stroke_role] if stroke_role else self.c[fill_role],
                      "strokeWidth": stroke_width, "cornerRadius": self.radius(radius, w, h)},
            "themeRole": role,
        })

    def ellipse(self, x, y, w, h, fill_role: str):
        return self._add({
            "type": "ellipse", "content": "", "x": round(x, 1), "y": round(y, 1), "width": round(w, 1), "height": round(h, 1),
            "style": {"fill": self.c[fill_role], "stroke": self.c[fill_role], "strokeWidth": 0},
            "themeRole": {"fill": fill_role},
        })

    def line(self, x, y, w, stroke_role: str, stroke_width=2):
        return self._add({
            "type": "line", "content": "", "x": round(x, 1), "y": round(y, 1), "width": round(w, 1), "height": 0,
            "style": {"stroke": self.c[stroke_role], "strokeWidth": stroke_width},
            "themeRole": {"stroke": stroke_role},
        })

    def text(self, x, y, w, h, text: str, *, color_role: str, font: str = "body", base: float = 20,
             minimum: float = 12, weight: str = "normal", align: str = "left", line_height: float = 1.3,
             italic: bool = False, fixed_size: Optional[float] = None, valign: Optional[str] = None):
        text = (text or "").strip()
        if not text:
            return None
        family = self.fonts[font]
        size = fixed_size or fit_font_size(text, w, h, self.size(base, font), min_font_size=minimum, line_height=line_height,
                                           char_width_em=_char_width_for(family))
        style = {
            "fontFamily": family, "fontSize": round(size), "color": self.c[color_role], "backgroundColor": "transparent",
            "fontWeight": weight, "textAlign": align, "lineHeight": line_height, "padding": 0, "borderRadius": 0,
        }
        if italic:
            style["fontStyle"] = "italic"
        if valign in {"middle", "bottom"}:
            style["verticalAlign"] = valign
        return self._add({
            "type": "text", "content": f"<p>{html.escape(text, quote=False)}</p>",
            "x": round(x, 1), "y": round(y, 1), "width": round(w, 1), "height": round(h, 1),
            "style": style, "themeRole": {"color": color_role, "font": font},
        })

    def image(self, x, y, w, h, prompt: str, radius: float = 14):
        """An image slot: the slide's own picture for this slot when it has one (re-layouts keep pictures),
        otherwise a placeholder carrying the prompt to generate it from."""
        slot = self._image_slot
        self._image_slot += 1
        url = self.image_urls[slot] if slot < len(self.image_urls) else ""
        if not url:
            label = quote_plus(("Immagine: " + (prompt or "da scegliere"))[:60])
            bg = self.c["surface"].lstrip("#")
            fg = self.c["muted"].lstrip("#")
            url = f"https://placehold.co/{max(int(w), 1)}x{max(int(h), 1)}/{bg}/{fg}/png?text={label}&font=inter"
        return self._add({
            "type": "image",
            "content": url,
            "x": round(x, 1), "y": round(y, 1), "width": round(w, 1), "height": round(h, 1),
            "style": {"borderRadius": self.radius(radius, w, h), "padding": 0, "backgroundColor": "transparent"},
            "imagePrompt": prompt,
        })

    def shape(self, x, y, w, h, name: str, fill_role: str):
        """Filled shape with no native block (chevron, arrow, triangle): a theme-coloured picture, recoloured on
        theme switch through ``shapeName`` + ``themeRole``."""
        name = name if name in SHAPE_NAMES else "chevron"
        block = self.asset(x, y, w, h, shape_image(name, self.c[fill_role], int(w), int(h)), "shape")
        block["shapeName"] = name
        block["style"]["fill"] = self.c[fill_role]  # what it paints, for the contrast check of text on top
        block["themeRole"] = {"fill": fill_role}
        return block

    def icon(self, x, y, size, name: str, color_role: str = "primary_text"):
        block = self.asset(x, y, size, size, icon_image(name, self.c[color_role]), "icon")
        block["iconName"] = name
        block["themeRole"] = {"color": color_role}
        return block

    def asset(self, x, y, w, h, source: str, role: str):
        return self._add({
            "type": "image", "content": source, "x": round(x, 1), "y": round(y, 1),
            "width": round(w, 1), "height": round(h, 1), "assetRole": role,
            "style": {"padding": 0, "borderRadius": 0, "backgroundColor": "transparent"},
        })

    # -- composite helpers ---------------------------------------------------

    def background(self, role: str = "background"):
        # Locked: clicking empty slide space must not grab (and drag) the whole background.
        self.rect(0, 0, self.w, self.h, role)["locked"] = True

    def measure(self, text: str, width: float, size: float, line_height: float = 1.25, font: str = "body") -> float:
        return estimate_text_height(text, width, size, line_height, 0, _char_width_for(self.fonts[font]))

    def motif(self):
        motif = self.theme.get("motif")
        if motif == "bar":
            self.rect(0, 0, self.w * 0.012, self.h, "primary")
        elif motif == "band":
            self.rect(0, 0, self.w, self.h * 0.016, "accent")

    def title(self, text: str, *, y: Optional[float] = None, height: Optional[float] = None, color_role: str = "text"):
        y = self.h * 0.08 if y is None else y
        height = self.h * 0.17 if height is None else height
        self.text(self.mx, y, self.w - 2 * self.mx, height, text, color_role=color_role, font="heading",
                  base=36, minimum=22, weight="bold", line_height=1.15)
        if self.theme.get("motif") == "underline" and text:
            self.rect(self.mx, y + height + self.h * 0.005, 64, 4, "accent", radius=2)

    def list_size(self, items: list[str], width: float, height: float, base: float = 22) -> float:
        """Largest uniform font size (one size per list: mixed sizes look broken) at which every item
        fits, with rows only as tall as their text."""
        text_w = width - 26
        size = self.size(base)
        while size > 14:
            gap = size * 0.7
            total = sum(self.measure(item, text_w, size) for item in items) + gap * (len(items) - 1)
            if total <= height:
                return size
            size -= 1
        return 14

    def bullet_list(self, items: list[str], x: float, y: float, w: float, h: float, *, color_role: str = "text",
                    marker_role: str = "accent", base: float = 22, size: Optional[float] = None) -> float:
        """Draw the list; returns the y where it ends."""
        if not items:
            return y
        marker = 10
        text_x = x + marker + 16
        text_w = x + w - text_x
        size = size or self.list_size(items, w, h, base)
        top = y
        for item in items:
            row_h = self.measure(item, text_w, size)
            self.rect(x, top + size * 0.65 - marker / 2, marker, marker, marker_role, radius=3)
            self.text(text_x, top, text_w, row_h + 4, item, color_role=color_role, fixed_size=size, line_height=1.25)
            top += row_h + size * 0.7
        return top - size * 0.7

    def slide_number(self, number: Optional[int], color_role: str):
        if not number or not self.theme.get("options", {}).get("slide_numbers", True):
            return
        self.text(self.w - self.mx - 60, self.h - self.h * 0.075, 60, 22, str(number), color_role=color_role,
                  fixed_size=12, align="right", line_height=1.2)


def _split_card(point: str) -> tuple[str, str]:
    for separator in (":", " — ", " – ", " - "):
        if separator in point:
            head, _, body = point.partition(separator)
            if 0 < len(head.strip()) <= 48 and body.strip():
                return head.strip(), body.strip()
    return "", point


# ---------------------------------------------------------------------------
# Layout renderers: (kit, content, slide_number) → blocks appended to kit
# ---------------------------------------------------------------------------

def layout_cover(k: _Kit, c: dict, number: Optional[int]):
    # Same background as every other slide: a cover in a different colour made a light deck look
    # like a dark theme had been chosen and then ignored.
    title = c["title"] or "Presentazione"
    k.background()
    k.rect(0, k.h * 0.94, k.w, k.h * 0.06, "primary")
    k.rect(k.mx, k.h * 0.22, 96, 6, "accent", radius=3)
    k.text(k.mx, k.h * 0.27, k.w - 2 * k.mx, k.h * 0.34, title, color_role="text", font="heading",
           base=56, minimum=30, weight="bold", line_height=1.1)
    k.text(k.mx, k.h * 0.65, k.w - 2 * k.mx, k.h * 0.2, c["subtitle"], color_role="muted",
           base=24, minimum=15, line_height=1.35)


def layout_section(k: _Kit, c: dict, number: Optional[int]):
    k.background()
    panel_w = k.w * 0.3
    k.rect(0, 0, panel_w, k.h, "primary")
    k.text(k.w * 0.04, k.h * 0.7, panel_w - k.w * 0.08, k.h * 0.18, c["subtitle"], color_role="on_primary",
           font="heading", base=26, minimum=15, weight="bold", line_height=1.2)
    k.rect(panel_w + k.mx, k.h * 0.34, 72, 6, "accent", radius=3)
    k.text(panel_w + k.mx, k.h * 0.39, k.w - panel_w - 2 * k.mx, k.h * 0.32, c["title"], color_role="text",
           font="heading", base=46, minimum=26, weight="bold", line_height=1.1)
    k.slide_number(number, "muted")


def layout_title_bullets(k: _Kit, c: dict, number: Optional[int]):
    k.background()
    k.motif()
    k.title(c["title"])
    top = k.h * 0.33
    if c["subtitle"]:
        k.text(k.mx, k.h * 0.27, k.w - 2 * k.mx, k.h * 0.08, c["subtitle"], color_role="muted", base=18, minimum=13)
        top = k.h * 0.38
    k.bullet_list(c["points"], k.mx, top, k.w - 2 * k.mx, k.h * 0.88 - top)
    k.slide_number(number, "muted")


def layout_two_column(k: _Kit, c: dict, number: Optional[int]):
    left, right = c["points"], c["points_right"]
    if not right and len(left) > 1:
        half = math.ceil(len(left) / 2)
        left, right = left[:half], left[half:]
    k.background()
    k.motif()
    k.title(c["title"])
    gap = k.w * 0.03
    col_w = (k.w - 2 * k.mx - gap) / 2
    top, bottom = k.h * 0.32, k.h * 0.88
    pad = 22
    label_h = k.h * 0.08 if (c["left_label"] or c["right_label"]) else 0
    inner_w = col_w - 2 * pad
    room = bottom - top - 2 * pad - 6 - label_h
    # Both columns share one font size and one panel height, sized on their content.
    size = min(k.list_size(items, inner_w, room, 22) for items in (left, right) if items) if (left or right) else 18
    heights = [sum(k.measure(i, inner_w - 26, size) for i in items) + size * 0.7 * max(0, len(items) - 1) for items in (left, right)]
    panel_h = min(bottom - top, max(heights) + 2 * pad + 6 + label_h + 4)
    for index, (label, items) in enumerate(((c["left_label"], left), (c["right_label"], right))):
        x = k.mx + index * (col_w + gap)
        k.rect(x, top, col_w, panel_h, "surface", radius=14, stroke_role="border", stroke_width=1)
        k.rect(x, top, col_w, 6, "primary" if index == 0 else "accent", radius=3)
        if label:
            k.text(x + pad, top + pad, inner_w, label_h, label, color_role="primary_text", font="heading",
                   base=22, minimum=15, weight="bold", line_height=1.2)
        k.bullet_list(items, x + pad, top + pad + 6 + label_h, inner_w, room, size=size)
    k.slide_number(number, "muted")


def layout_cards(k: _Kit, c: dict, number: Optional[int]):
    items = c["points"][:4] or [c["subtitle"] or c["title"]]
    k.background()
    k.motif()
    k.title(c["title"])
    n = len(items)
    gap = k.w * 0.025
    card_w = (k.w - 2 * k.mx - gap * (n - 1)) / n
    top, bottom = k.h * 0.33, k.h * 0.88
    pad = 20
    inner_w = card_w - 2 * pad
    parts = [_split_card(item) for item in items]
    head_size = k.size(24 if n <= 3 else 21)
    head_h = max((k.measure(head, inner_w, head_size, 1.15, "heading") for head, _ in parts if head), default=k.h * 0.09)
    body_room = bottom - top - 2 * pad - 6 - head_h - 12
    body_size = k.size(22 if n <= 3 else 19)
    while body_size > 14 and max(k.measure(body, inner_w, body_size, 1.3) for _, body in parts) > body_room:
        body_size -= 1
    body_h = max(k.measure(body, inner_w, body_size, 1.3) for _, body in parts)
    card_h = min(bottom - top, 2 * pad + 6 + head_h + 12 + body_h + 6)
    for index, (head, body) in enumerate(parts):
        x = k.mx + index * (card_w + gap)
        k.rect(x, top, card_w, card_h, "surface", radius=16, stroke_role="border", stroke_width=1)
        k.rect(x, top, card_w, 6, "accent", radius=3)
        k.text(x + pad, top + pad + 6, inner_w, head_h, head or f"{index + 1:02d}",
               color_role="primary_text" if head else "accent_text", font="heading", fixed_size=head_size if head else 30,
               weight="bold", line_height=1.15)
        k.text(x + pad, top + pad + 6 + head_h + 12, inner_w, body_h + 6, body, color_role="text",
               fixed_size=body_size, line_height=1.3)
    k.slide_number(number, "muted")


def layout_image_split(k: _Kit, c: dict, number: Optional[int]):
    k.background()
    k.motif()
    text_w = k.w * 0.46
    image_x = k.mx + text_w + k.w * 0.04
    image_w = k.w - k.mx - image_x
    k.text(k.mx, k.h * 0.1, text_w, k.h * 0.22, c["title"], color_role="text", font="heading", base=34,
           minimum=20, weight="bold", line_height=1.15)
    if k.theme.get("motif") == "underline" and c["title"]:
        k.rect(k.mx, k.h * 0.33, 64, 4, "accent", radius=2)
    k.bullet_list(c["points"][:4], k.mx, k.h * 0.38, text_w, k.h * 0.52, base=22)
    k.image(image_x, k.h * 0.1, image_w, k.h * 0.78, c["image_prompt"] or c["title"])
    k.slide_number(number, "muted")


def layout_big_stat(k: _Kit, c: dict, number: Optional[int]):
    k.background()
    k.motif()
    stat = c["stat_value"] or c["title"]
    k.text(k.mx, k.h * 0.12, k.w - 2 * k.mx, k.h * 0.36, stat, color_role="primary_text", font="heading", base=112,
           minimum=40, weight="bold", align="center", line_height=1.0)
    k.rect(k.w / 2 - 40, k.h * 0.5, 80, 6, "accent", radius=3)
    k.text(k.mx, k.h * 0.54, k.w - 2 * k.mx, k.h * 0.12, c["stat_label"] or (c["title"] if c["stat_value"] else ""),
           color_role="text", font="heading", base=28, minimum=16, weight="bold", align="center", line_height=1.2)
    k.text(k.w * 0.15, k.h * 0.68, k.w * 0.7, k.h * 0.2, c["subtitle"] or " ".join(c["points"][:1]),
           color_role="muted", base=21, minimum=14, align="center", line_height=1.35)
    k.slide_number(number, "muted")


def layout_timeline(k: _Kit, c: dict, number: Optional[int]):
    steps = c["points"][:5]
    k.background()
    k.motif()
    k.title(c["title"])
    n = max(1, len(steps))
    col_w = (k.w - 2 * k.mx) / n
    track_y = k.h * 0.44
    dot = 16
    k.line(k.mx + col_w / 2, track_y, (k.w - 2 * k.mx) - col_w, "border", stroke_width=3)
    family = k.fonts["body"]
    text_w = col_w * 0.88
    text_h = k.h * 0.34
    size = min(fit_font_size(step, text_w, text_h, k.size(20), min_font_size=14, line_height=1.3,
                             char_width_em=_char_width_for(family)) for step in steps) if steps else 16
    for index, step in enumerate(steps):
        cx = k.mx + col_w * index + col_w / 2
        k.ellipse(cx - dot / 2, track_y - dot / 2, dot, dot, "accent")
        label, body = _split_card(step)
        k.text(cx - text_w / 2, track_y - k.h * 0.11, text_w, k.h * 0.08, label or f"{index + 1:02d}",
               color_role="primary_text", font="heading", base=22, minimum=13, weight="bold", align="center", line_height=1.15)
        k.text(cx - text_w / 2, track_y + dot / 2 + 22, text_w, text_h, body, color_role="text", fixed_size=size,
               align="center", line_height=1.3)
    k.slide_number(number, "muted")


def layout_quote(k: _Kit, c: dict, number: Optional[int]):
    k.background()
    k.motif()
    k.text(k.mx, k.h * 0.04, 130, 150, "“", color_role="accent_text", font="heading", fixed_size=120,
           weight="bold", line_height=1.0)
    k.text(k.mx + k.w * 0.05, k.h * 0.3, k.w - 2 * k.mx - k.w * 0.1, k.h * 0.38, c["quote"] or c["title"],
           color_role="text", font="heading", base=32, minimum=18, line_height=1.3, italic=True)
    attribution = c["attribution"]
    k.text(k.mx + k.w * 0.05, k.h * 0.72, k.w - 2 * k.mx - k.w * 0.1, k.h * 0.08,
           f"— {attribution}" if attribution else "", color_role="muted", base=18, minimum=13, weight="bold")
    k.slide_number(number, "muted")


def layout_summary(k: _Kit, c: dict, number: Optional[int]):
    k.background()
    k.motif()
    k.title(c["title"] or "In sintesi")
    items = c["points"][:5]
    top, bottom = k.h * 0.32, k.h * 0.88
    pad = 26
    inner_w = k.w - 2 * k.mx - 2 * pad
    size = k.list_size(items, inner_w, bottom - top - 2 * pad, 23) if items else 20
    content_h = sum(k.measure(i, inner_w - 26, size) for i in items) + size * 0.7 * max(0, len(items) - 1)
    k.rect(k.mx, top, k.w - 2 * k.mx, min(bottom - top, content_h + 2 * pad + 4), "surface", radius=18,
           stroke_role="border", stroke_width=1)
    k.rect(k.mx, top, 8, min(bottom - top, content_h + 2 * pad + 4), "primary", radius=4)
    k.bullet_list(items, k.mx + pad, top + pad, inner_w, bottom - top - 2 * pad, size=size)
    k.slide_number(number, "muted")


def layout_icon_cards(k: _Kit, c: dict, number: Optional[int]):
    """A quiet 2x2 grid; one specific pictogram per concept, with no ornamental top bars."""
    k.background()
    k.title(c["title"])
    items = c["points"][:4]
    columns = 2
    rows = math.ceil(len(items) / columns)
    gap = k.w * 0.025
    card_w = (k.w - 2 * k.mx - gap) / 2
    top, bottom = k.h * 0.31, k.h * 0.88
    card_h = (bottom - top - gap * (rows - 1)) / max(1, rows)
    for index, item in enumerate(items):
        x = k.mx + index % columns * (card_w + gap)
        y = top + index // columns * (card_h + gap)
        k.rect(x, y, card_w, card_h, "surface", radius=10)
        head, body = _split_card(item)
        requested = c["icons"][index] if index < len(c["icons"]) else ""
        name = icon_for(item, requested)
        icon = k.asset(x + 18, y + 20, 36, 36, icon_image(name, k.c["primary_text"]), "icon")
        icon["iconName"] = name
        icon["themeRole"] = {"color": "primary_text"}
        text_x, text_w = x + 70, card_w - 88
        head_h = min(52, card_h * 0.37) if head else 0
        if head:
            k.text(text_x, y + 18, text_w, head_h, head, color_role="text", font="heading",
                   base=22, minimum=16, weight="bold", line_height=1.15)
        k.text(text_x, y + 20 + head_h, text_w, card_h - 36 - head_h, body,
               color_role="text", base=19, minimum=14, line_height=1.25)
    k.slide_number(number, "muted")


def layout_image_full(k: _Kit, c: dict, number: Optional[int]):
    k.background()
    picture = k.image(0, 0, k.w, k.h, c["image_prompt"] or c["title"])
    picture["style"]["borderRadius"] = 0
    picture["imagePrompt"] = ("Fotografia editoriale a piena pagina, soggetto sulla destra, spazio visivo tranquillo a sinistra. "
                              + (c["image_prompt"] or c["title"]))
    # Opaque ink panel: contrast stays predictable with every photo and survives Office import.
    k.rect(k.mx * 0.65, k.h * 0.36, k.w * 0.58, k.h * 0.53, "photo_panel", radius=4)
    k.text(k.mx, k.h * 0.4, k.w * 0.49, k.h * 0.27, c["title"], color_role="photo_ink", font="heading",
           base=42, minimum=24, weight="bold", line_height=1.12)
    k.text(k.mx, k.h * 0.7, k.w * 0.49, k.h * 0.14, c["subtitle"], color_role="photo_ink",
           base=21, minimum=14, line_height=1.25)


def layout_editorial(k: _Kit, c: dict, number: Optional[int]):
    k.background()
    k.rect(0, 0, k.w, k.h, "paper")["locked"] = True
    k.asset(0, 0, k.w, k.h, paper_image(), "paper")["locked"] = True
    # Two typographic columns and one functional divider, as in a printed essay.
    left_w = k.w * 0.4
    k.text(k.mx, k.h * 0.12, left_w, k.h * 0.55, c["title"], color_role="paper_ink", font="editorial",
           base=44, minimum=24, italic=True, line_height=1.12)
    k.text(k.mx, k.h * 0.72, left_w, k.h * 0.14, c["subtitle"], color_role="paper_muted",
           base=17, minimum=13, line_height=1.3)
    right_x = k.w * 0.55
    rule = k.line(right_x - 26, k.h * 0.14, 0, "paper_rule", stroke_width=1)
    rule["height"] = round(k.h * 0.69, 1)
    items = c["points"][:3]
    row_h = k.h * 0.72 / max(1, len(items))
    for index, item in enumerate(items):
        y = k.h * 0.14 + index * row_h
        head, body = _split_card(item)
        head_h = row_h * 0.35 if head else 0
        if head:
            k.text(right_x, y, k.w - k.mx - right_x, head_h, head, color_role="paper_ink", font="editorial",
                   base=25, minimum=17, weight="bold", line_height=1.15)
        k.text(right_x, y + head_h, k.w - k.mx - right_x, row_h - head_h - 12, body,
               color_role="paper_ink", base=20, minimum=14, line_height=1.35)
    k.slide_number(number, "paper_muted")


LAYOUTS: dict[str, dict] = {
    "cover": {"render": layout_cover, "label": "Copertina", "category": "testo", "fields": ["title", "subtitle"],
              "guide": "copertina (solo la prima slide). Campi: title, subtitle."},
    "section": {"render": layout_section, "label": "Divisore di sezione", "category": "testo", "fields": ["title", "subtitle"],
                "guide": "divisore che apre una nuova parte. Campi: title, subtitle (es. 'Parte 2')."},
    "title_bullets": {"render": layout_title_bullets, "label": "Titolo ed elenco", "category": "testo",
                      "fields": ["title", "subtitle", "points"], "points": (1, 7),
                      "guide": "titolo + elenco puntato. Campi: title, subtitle (opzionale), points."},
    "two_column": {"render": layout_two_column, "label": "Due colonne / confronto", "category": "testo",
                   "fields": ["title", "left_label", "points", "right_label", "points_right"], "points": (2, 10),
                   "guide": "confronto o due aspetti. Campi: title, left_label, points, right_label, points_right."},
    "cards": {"render": layout_cards, "label": "Schede (2–4 concetti)", "category": "testo", "fields": ["title", "points"], "points": (2, 4),
              "guide": "2-4 concetti affiancati. Campi: title, points nel formato 'Nome concetto: spiegazione breve'."},
    "icon_cards": {"render": layout_icon_cards, "label": "Schede con icone", "category": "testo", "fields": ["title", "points", "icons"],
                   "points": (2, 6),
                   "guide": "2-6 concetti con pittogrammi funzionali in una griglia ariosa. Campi: title, points ('Concetto: spiegazione'), "
                            "icons (un nome per punto, tra: " + ", ".join(ICON_NAMES) + "). Icone specifiche per il significato, mai riempitivo."},
    "image_full": {"render": layout_image_full, "label": "Immagine a piena pagina", "category": "immagini",
                   "fields": ["title", "subtitle", "image_prompt"], "image": True,
                   "guide": "fotografia a piena pagina con titolo e breve sottotitolo su un pannello scuro. Campi: title, subtitle, "
                            "image_prompt (soggetto concreto sulla destra). Per un luogo, un caso concreto, un'apertura di sezione."},
    "editorial": {"render": layout_editorial, "label": "Editoriale su carta", "category": "testo", "fields": ["title", "subtitle", "points"],
                  "points": (0, 3),
                  "guide": "pagina analogica su carta, titolo serif corsivo e testo a due colonne. Campi: title, subtitle, points "
                           "(max 3, 'Concetto: spiegazione'). Per riflessioni, narrazione, pause di lettura."},
    "image_split": {"render": layout_image_split, "label": "Testo e immagine incorniciata", "category": "immagini",
                    "fields": ["title", "points", "image_prompt"], "image": True, "points": (0, 5),
                    "guide": "testo a sinistra, immagine illustrativa a destra. Campi: title, points (max 4), image_prompt."},
    "big_stat": {"render": layout_big_stat, "label": "Dato in evidenza", "category": "dati", "fields": ["stat_value", "stat_label", "subtitle"],
                 "requires": ["stat_value"],
                 "guide": "un numero o dato chiave. Campi: stat_value (es. '70%'), stat_label, subtitle (contesto)."},
    "timeline": {"render": layout_timeline, "label": "Linea del tempo", "category": "diagrammi", "fields": ["title", "points"], "points": (2, 5),
                 "guide": "cronologia orizzontale di 2-5 tappe. Campi: title, points ('Data o fase: spiegazione breve'). Solo per un vero ordine temporale."},
    "quote": {"render": layout_quote, "label": "Citazione", "category": "testo", "fields": ["quote", "attribution"], "requires": ["quote"],
              "guide": "citazione significativa. Campi: quote, attribution."},
    "summary": {"render": layout_summary, "label": "Sintesi finale", "category": "testo", "fields": ["title", "points"], "points": (1, 6),
                "guide": "sintesi finale. Campi: title, points."},
}

DEFAULT_LAYOUT = "title_bullets"
LAYOUT_CATEGORIES = {
    "testo": "Testo", "immagini": "Immagini", "diagrammi": "Diagrammi", "dati": "Dati", "didattica": "Didattica",
}


def _content_size(key: str, content: dict) -> int:
    points = len(content.get("points") or [])
    if key in {"two_column", "pros_cons", "before_after", "qa"}:
        points += len(content.get("points_right") or [])
    return points


def fit_problems(layout_key: str, content: dict) -> list[str]:
    """What the content lacks or has too much of for this layout (an explicit choice is honoured anyway;
    these are reasons to offer «Adatta con AI»)."""
    spec = LAYOUTS.get(layout_key)
    if not spec:
        return ["Layout sconosciuto"]
    problems = []
    for field in spec.get("requires") or []:
        if field == "table" and not content.get("table"):
            problems.append("Serve una tabella")
        elif field != "table" and not content.get(field):
            problems.append({"stat_value": "Serve un numero da mettere in evidenza", "quote": "Serve una citazione"}.get(field, f"Manca {field}"))
    if spec.get("points"):
        low, high = spec["points"]
        size = _content_size(layout_key, content)
        if size < low:
            problems.append(f"Servono almeno {low} elementi (ora {size})")
        elif size > high:
            problems.append(f"Al massimo {high} elementi (ora {size}): i restanti finiscono nelle note")
    return problems


def coerce_layout(layout_key: Optional[str], content: dict, *, images: bool = True) -> str:
    """Valid layout for this content: never a big-stat without a stat, a quote without a quote,
    an image slide when images are off, or a list layout with nothing to list."""
    key = layout_key if layout_key in LAYOUTS else DEFAULT_LAYOUT
    spec = LAYOUTS[key]
    if spec.get("image") and not images:
        return DEFAULT_LAYOUT
    if key in {"cover", "section"}:
        return key
    problems = fit_problems(key, content)
    # Too many items only trims (rest to the notes); missing essentials falls back to a plain list.
    if any(not p.startswith("Al massimo") for p in problems):
        return DEFAULT_LAYOUT
    return key


def choose_layout(role: Optional[str], key_points: Optional[list], visual_idea: Optional[str]) -> str:
    """Deterministic layout choice from a strategist's per-slide intent (one-shot chat generator)."""
    role = (role or "").strip().lower()
    idea = (visual_idea or "").strip().lower()
    points = [str(p) for p in (key_points or []) if str(p).strip()]
    word_count = sum(len(p.split()) for p in points)

    if role == "cover":
        return "cover"
    if role == "summary":
        return "summary"
    if role == "process":
        return "timeline"
    if any(word in idea for word in ("carta", "editorial", "analogic", "serif")):
        return "editorial"
    if any(word in idea for word in ("pieno schermo", "piena pagina", "full bleed", "full screen")):
        return "image_full"
    if any(word in idea for word in ("icone", "icons", "pittogram")) and 2 <= len(points) <= 4:
        return "icon_cards"
    if role == "comparison" or len(points) == 2 and word_count > 12:
        return "two_column"
    if any(word in idea for word in ("immagine", "foto", "illustrazione", "photo", "image")):
        return "image_split"
    if 3 <= len(points) <= 4 and word_count <= 40:
        return "cards"
    if word_count > 45:
        return "two_column"
    return "title_bullets"


def _theme_from_style(style: Optional[dict]) -> dict:
    if isinstance(style, dict) and isinstance(style.get("colors"), dict) and style.get("fonts"):
        return style
    theme_id = style.get("theme_id") if isinstance(style, dict) else None
    return resolve_theme(theme_id)


def trim_for_layout(layout_key: str, content: dict) -> tuple[dict, list[str]]:
    """Content cut to what the layout can show; the cut items are returned so callers keep them (notes)."""
    spec = LAYOUTS.get(layout_key) or {}
    high = (spec.get("points") or (0, MAX_POINTS))[1]
    content = dict(content)
    extra: list[str] = []
    if layout_key in {"two_column", "pros_cons", "before_after", "qa"}:
        half = max(1, high // 2)
        extra = content["points"][half:] + content["points_right"][half:]
        content["points"], content["points_right"] = content["points"][:half], content["points_right"][:half]
    else:
        extra = content["points"][high:]
        content["points"] = content["points"][:high]
    return content, extra


def render_slide_blocks(layout_key: str, width: float, height: float, content: dict, style: Optional[dict] = None,
                        slide_number: Optional[int] = None, *, strict: bool = False) -> list:
    """Render one slide. `style` is a resolved theme (presentation_themes.resolve_theme); anything
    else falls back to the default theme, so legacy callers keep working. ``strict`` renders exactly the
    requested layout (an explicit user choice) instead of coercing it to one the content fits."""
    theme = _theme_from_style(style)
    normalized = normalize_content(content)
    if strict and layout_key in LAYOUTS:
        key = layout_key
    else:
        key = coerce_layout(layout_key, normalized, images=theme.get("options", {}).get("images", True))
    normalized, _ = trim_for_layout(key, normalized)
    kit = _Kit(width, height, theme)
    kit.image_urls = list(normalized.get("image_urls") or [])
    try:
        LAYOUTS[key]["render"](kit, normalized, slide_number)
    except Exception:
        logger.exception("Layout %s failed: falling back to a list", key)
        # A malformed content dict must degrade to *something* renderable, not a 500.
        kit = _Kit(width, height, theme)
        kit.image_urls = list(normalized.get("image_urls") or [])
        layout_title_bullets(kit, normalized, slide_number)
    add_logo(kit.blocks, theme, width, height, cover=key == "cover")
    return kit.blocks


def add_logo(blocks: list[dict], theme: dict, width: float, height: float, *, cover: bool = False) -> None:
    """The theme's logo in the top-right corner (bigger on the cover), above everything; replaces any previous one."""
    blocks[:] = [b for b in blocks if not (isinstance(b, dict) and b.get("assetRole") == "logo")]
    look = theme.get("style") if isinstance(theme.get("style"), dict) else {}
    logo = look.get("logo")
    if not logo:
        return
    box_h = height * (0.085 if cover else 0.05)
    box_w = min(width * 0.22, box_h * float(look.get("logo_ratio") or 3.0))
    box_h = box_w / float(look.get("logo_ratio") or 3.0)
    margin = width * 0.035
    top = max((b.get("zIndex") or 0) for b in blocks if isinstance(b, dict)) + 1 if blocks else 0
    blocks.append({
        "id": str(uuid.uuid4()), "type": "image", "content": logo, "assetRole": "logo", "rotation": 0, "zIndex": top,
        "x": round(width - margin - box_w, 1), "y": round(height * 0.03, 1), "width": round(box_w, 1), "height": round(box_h, 1),
        "style": {"padding": 0, "borderRadius": 0, "backgroundColor": "transparent", "objectFit": "contain"},
    })


def render_outline_slide(slide: dict, index: int, width: float, height: float, theme: dict, *, strict: bool = False) -> dict:
    """Studio outline slide → editor slide, keeping layout + content so it can be re-rendered."""
    content = normalize_content(slide)
    if strict and slide.get("layout") in LAYOUTS:
        key = slide["layout"]
    else:
        key = coerce_layout(slide.get("layout"), content, images=theme.get("options", {}).get("images", True))
        if index == 0 and slide.get("layout") in (None, "", "cover"):
            key = "cover"
    content, extra = trim_for_layout(key, content)
    notes = str(slide.get("notes") or slide.get("speaker_notes") or "").strip()
    if extra:
        notes = (notes + "\n" + "\n".join(f"• {item}" for item in extra if item not in notes)).strip()
    blocks = render_slide_blocks(key, width, height, content, theme, slide_number=index + 1 if key != "cover" else None, strict=True)
    return {
        "id": str(slide.get("id") or uuid.uuid4()),
        "title": (content["title"] or content["stat_value"] or content["quote"][:60] or f"Slide {index + 1}")[:120],
        "speakerNotes": notes[:3000],
        "layout": key,
        "content": content,
        "blocks": blocks,
    }


def layout_guide_lines() -> str:
    """One line per layout for the LLM prompts (generated from the registry: one source of truth)."""
    lines = []
    for category in LAYOUT_CATEGORIES:
        for key, spec in LAYOUTS.items():
            if spec.get("category") == category:
                lines.append(f"- {key}: {spec['guide']}")
    return "\n".join(lines)


def layout_catalog() -> list[dict]:
    return [{"id": key, "label": spec["label"], "category": spec.get("category", "testo"), "fields": spec["fields"],
             "image": bool(spec.get("image")), "points": list(spec["points"]) if spec.get("points") else None}
            for key, spec in LAYOUTS.items()]


# More layouts (image bands, diagrams, data, didactic): registered into LAYOUTS.
from app.services import presentation_layout_library as _library  # noqa: E402

LAYOUTS.update(_library.LIBRARY)

