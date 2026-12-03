"""More deterministic slide layouts: image bands, diagrams, data and didactic slides.

Same contract as presentation_layouts: a renderer receives the themed kit, the normalised content and the
slide number and appends in-bounds, text-fit, theme-role blocks. No LLM geometry, no free colours.
Registered into presentation_layouts.LAYOUTS (imported at the end of that module).
"""
from __future__ import annotations

import math
import re
from typing import Optional

from app.services.presentation_assets import icon_for
from app.services.presentation_layouts import _Kit, _split_card

_NUMBER_RE = re.compile(r"-?\d+(?:[.,]\d+)?")


def _heads(items: list[str]) -> list[tuple[str, str]]:
    return [_split_card(item) for item in items]


def _number(value: str) -> Optional[float]:
    match = _NUMBER_RE.search(value or "")
    if not match:
        return None
    try:
        return float(match.group(0).replace(",", "."))
    except ValueError:
        return None


def _band_text(k: _Kit, c: dict, x: float, w: float, top: float, bottom: float, *, max_points: int = 5):
    """Title, optional subtitle and list stacked in a column (used by the image band layouts)."""
    title_h = k.h * 0.2
    k.text(x, top, w, title_h, c["title"], color_role="text", font="heading", base=34, minimum=20, weight="bold", line_height=1.12)
    y = top + title_h + k.h * 0.02
    if k.theme.get("motif") == "underline" and c["title"]:
        k.rect(x, y - k.h * 0.015, 56, 4, "accent", radius=2)
    if c["subtitle"]:
        k.text(x, y, w, k.h * 0.1, c["subtitle"], color_role="muted", base=18, minimum=13, line_height=1.3)
        y += k.h * 0.12
    points = c["points"][:max_points]
    if points:
        k.bullet_list(points, x, y + k.h * 0.01, w, bottom - y, base=21)


# ── Image layouts ────────────────────────────────────────────────────────────

def layout_image_left(k: _Kit, c: dict, number: Optional[int]):
    """Picture filling the whole left band, edge to edge; text on the right."""
    k.background()
    band = k.w * 0.42
    k.image(0, 0, band, k.h, c["image_prompt"] or c["title"], radius=0)
    x = band + k.w * 0.06
    _band_text(k, c, x, k.w - x - k.mx * 0.8, k.h * 0.12, k.h * 0.88)
    k.slide_number(number, "muted")


def layout_image_right(k: _Kit, c: dict, number: Optional[int]):
    """Picture filling the whole right band, edge to edge; text on the left."""
    k.background()
    k.motif()
    band = k.w * 0.42
    k.image(k.w - band, 0, band, k.h, c["image_prompt"] or c["title"], radius=0)
    _band_text(k, c, k.mx, k.w - band - k.mx - k.w * 0.05, k.h * 0.12, k.h * 0.88)


def layout_image_top(k: _Kit, c: dict, number: Optional[int]):
    """Picture across the whole top band; title and text below, in two columns when there are many points."""
    k.background()
    band = k.h * 0.44
    k.image(0, 0, k.w, band, c["image_prompt"] or c["title"], radius=0)
    top = band + k.h * 0.05
    k.text(k.mx, top, k.w - 2 * k.mx, k.h * 0.12, c["title"], color_role="text", font="heading",
           base=32, minimum=20, weight="bold", line_height=1.12)
    y = top + k.h * 0.14
    points = c["points"][:6]
    if points:
        if len(points) > 3:
            half = math.ceil(len(points) / 2)
            col = (k.w - 2 * k.mx - k.w * 0.04) / 2
            size = min(k.list_size(points[:half], col, k.h * 0.92 - y, 19), k.list_size(points[half:], col, k.h * 0.92 - y, 19))
            k.bullet_list(points[:half], k.mx, y, col, k.h * 0.92 - y, size=size)
            k.bullet_list(points[half:], k.mx + col + k.w * 0.04, y, col, k.h * 0.92 - y, size=size)
        else:
            k.bullet_list(points, k.mx, y, k.w - 2 * k.mx, k.h * 0.92 - y, base=19)
    elif c["subtitle"]:
        k.text(k.mx, y, k.w - 2 * k.mx, k.h * 0.2, c["subtitle"], color_role="muted", base=20, minimum=14, line_height=1.35)


def layout_image_hero(k: _Kit, c: dict, number: Optional[int]):
    """Full-screen picture with big type on an opaque band (contrast never depends on the photo)."""
    k.background()
    picture = k.image(0, 0, k.w, k.h, c["image_prompt"] or c["title"], radius=0)
    picture["imagePrompt"] = picture["imagePrompt"] or c["title"]
    band_y = k.h * 0.62
    k.rect(0, band_y, k.w, k.h - band_y, "photo_panel")
    k.rect(k.mx, band_y + k.h * 0.06, 6, k.h * 0.26, "accent", radius=3)
    k.text(k.mx + 26, band_y + k.h * 0.05, k.w - 2 * k.mx - 26, k.h * 0.18, c["title"], color_role="photo_ink", font="heading",
           base=52, minimum=26, weight="bold", line_height=1.05)
    k.text(k.mx + 26, band_y + k.h * 0.24, k.w - 2 * k.mx - 26, k.h * 0.1, c["subtitle"] or (c["points"][0] if c["points"] else ""),
           color_role="photo_ink", base=20, minimum=13, line_height=1.25)


def layout_image_frame(k: _Kit, c: dict, number: Optional[int]):
    """A framed picture in the centre with title above and caption below: for an object to observe."""
    k.background()
    k.motif()
    k.text(k.mx, k.h * 0.06, k.w - 2 * k.mx, k.h * 0.13, c["title"], color_role="text", font="heading",
           base=32, minimum=20, weight="bold", align="center", line_height=1.12)
    frame_w, frame_h = k.w * 0.6, k.h * 0.6
    x, y = (k.w - frame_w) / 2, k.h * 0.21
    k.rect(x - 10, y - 10, frame_w + 20, frame_h + 20, "surface", radius=18, stroke_role="border", stroke_width=1)
    k.image(x, y, frame_w, frame_h, c["image_prompt"] or c["title"], radius=10)
    caption = c["subtitle"] or (c["points"][0] if c["points"] else "")
    k.text(k.w * 0.15, y + frame_h + 20, k.w * 0.7, k.h * 0.1, caption, color_role="muted", base=17, minimum=12,
           align="center", line_height=1.3, italic=True)
    k.slide_number(number, "muted")


def layout_image_mosaic(k: _Kit, c: dict, number: Optional[int]):
    """Text column on the left, three pictures in a mosaic on the right (one tall, two stacked)."""
    k.background()
    k.motif()
    col = k.w * 0.4
    _band_text(k, c, k.mx, col - k.mx * 0.4, k.h * 0.12, k.h * 0.88, max_points=4)
    gx, gap = k.mx + col, 10
    gw = k.w - gx - k.mx * 0.6
    gy, gh = k.h * 0.1, k.h * 0.8
    base = c["image_prompt"] or c["title"]
    extra = c["points"][:3]
    tall_w = gw * 0.55
    k.image(gx, gy, tall_w, gh, f"{base}" + (f" — {extra[0]}" if extra else ""), radius=12)
    small_w = gw - tall_w - gap
    k.image(gx + tall_w + gap, gy, small_w, (gh - gap) / 2, f"{base} — dettaglio" + (f": {extra[1]}" if len(extra) > 1 else ""), radius=12)
    k.image(gx + tall_w + gap, gy + (gh + gap) / 2, small_w, (gh - gap) / 2, f"{base} — contesto" + (f": {extra[2]}" if len(extra) > 2 else ""), radius=12)


def layout_gallery(k: _Kit, c: dict, number: Optional[int]):
    """2-4 pictures side by side, each with its caption (the points)."""
    k.background()
    k.motif()
    k.title(c["title"])
    captions = c["points"][:4] or [c["subtitle"] or c["title"]] * 3
    n = max(2, min(4, len(captions)))
    captions = (captions + [""] * n)[:n]
    gap = k.w * 0.022
    w = (k.w - 2 * k.mx - gap * (n - 1)) / n
    top = k.h * 0.3
    img_h = min(w * 0.85, k.h * 0.42)
    base = c["image_prompt"] or c["title"]
    for index, caption in enumerate(captions):
        x = k.mx + index * (w + gap)
        head, body = _split_card(caption)
        k.image(x, top, w, img_h, f"{base} — {head or body or index + 1}", radius=12)
        if head:
            k.text(x, top + img_h + 12, w, k.h * 0.07, head, color_role="text", font="heading", base=20, minimum=13,
                   weight="bold", line_height=1.15)
        k.text(x, top + img_h + 12 + (k.h * 0.07 if head else 0), w, k.h * 0.9 - top - img_h - 12 - (k.h * 0.07 if head else 0),
               body, color_role="muted", base=18, minimum=12, line_height=1.3)
    k.slide_number(number, "muted")


# ── Diagrams ─────────────────────────────────────────────────────────────────

def layout_timeline_vertical(k: _Kit, c: dict, number: Optional[int]):
    """Vertical track with dated stops: label on the left, explanation on the right."""
    k.background()
    k.motif()
    k.title(c["title"])
    steps = c["points"][:6] or [c["subtitle"] or c["title"]]
    top, bottom = k.h * 0.3, k.h * 0.92
    row = (bottom - top) / len(steps)
    track_x = k.mx + k.w * 0.2
    k.rect(track_x - 2, top + row * 0.25, 4, row * (len(steps) - 1) + 4, "border", radius=2)
    for index, step in enumerate(steps):
        y = top + index * row
        label, body = _split_card(step)
        k.text(k.mx, y + row * 0.1, track_x - k.mx - 26, row * 0.6, label or f"{index + 1:02d}", color_role="primary_text",
               font="heading", base=22, minimum=12, weight="bold", align="right", line_height=1.15)
        k.ellipse(track_x - 9, y + row * 0.25 - 7, 18, 18, "accent")
        k.text(track_x + 28, y + row * 0.1, k.w - k.mx - track_x - 28, row * 0.82, body, color_role="text",
               base=21, minimum=12, line_height=1.28)
    k.slide_number(number, "muted")


def layout_process_arrows(k: _Kit, c: dict, number: Optional[int]):
    """Chevron flow: each step a coloured arrow with its name, the explanation underneath."""
    k.background()
    k.motif()
    k.title(c["title"])
    steps = c["points"][:5] or [c["title"]]
    n = len(steps)
    width = k.w - 2 * k.mx
    overlap = 14
    w = (width + overlap * (n - 1)) / n
    y, h = k.h * 0.34, k.h * 0.17
    roles = ["primary", "accent"]
    for index, step in enumerate(steps):
        x = k.mx + index * (w - overlap)
        head, body = _split_card(step)
        role = roles[index % 2]
        k.shape(x, y, w, h, "chevron_first" if index == 0 else "chevron", role)
        inset = h * 0.5 if index else 14
        k.text(x + inset, y + h * 0.14, w - inset - h * 0.45, h * 0.72, head or f"{index + 1}",
               color_role="on_primary" if role == "primary" else "on_accent", font="heading", base=20, minimum=11,
               weight="bold", align="center", line_height=1.1, valign="middle")
        k.text(x + 6, y + h + 18, w - overlap - 12, k.h * 0.92 - y - h - 18, body if head else "", color_role="text",
               base=19, minimum=12, line_height=1.3)
    k.slide_number(number, "muted")


def layout_cycle(k: _Kit, c: dict, number: Optional[int]):
    """A ring of numbered stops (the process repeats) with the legend beside it."""
    k.background()
    k.motif()
    k.title(c["title"])
    steps = c["points"][:6] or [c["title"]]
    n = len(steps)
    diameter = k.h * 0.56
    cx, cy = k.mx + diameter / 2 + 10, k.h * 0.3 + diameter / 2 + 6
    ring = k.ellipse(cx - diameter / 2, cy - diameter / 2, diameter, diameter, "background")
    ring["style"].update({"stroke": k.c["border"], "strokeWidth": 4})
    ring["themeRole"]["stroke"] = "border"
    node = 46
    for index in range(n):
        angle = -math.pi / 2 + 2 * math.pi * index / n
        nx, ny = cx + math.cos(angle) * diameter / 2, cy + math.sin(angle) * diameter / 2
        k.ellipse(nx - node / 2, ny - node / 2, node, node, "primary" if index % 2 == 0 else "accent")
        k.text(nx - node / 2, ny - 13, node, 26, str(index + 1), color_role="on_primary" if index % 2 == 0 else "on_accent",
               font="heading", fixed_size=18, weight="bold", align="center", line_height=1.2)
    center_label = c["subtitle"]
    if center_label:
        k.text(cx - diameter * 0.32, cy - 30, diameter * 0.64, 60, center_label, color_role="muted", font="heading",
               base=19, minimum=11, weight="bold", align="center", line_height=1.15, valign="middle")
    lx = cx + diameter / 2 + k.w * 0.07
    lw = k.w - k.mx - lx
    top, bottom = k.h * 0.3, k.h * 0.92
    row = (bottom - top) / n
    for index, step in enumerate(steps):
        head, body = _split_card(step)
        y = top + index * row
        k.text(lx, y, 30, row * 0.6, f"{index + 1}", color_role="accent_text", font="heading", base=20, minimum=12,
               weight="bold", line_height=1.2)
        k.text(lx + 34, y, lw - 34, row * 0.92, f"{head}: {body}" if head else body, color_role="text", base=20,
               minimum=12, line_height=1.25)
    k.slide_number(number, "muted")


def layout_pyramid(k: _Kit, c: dict, number: Optional[int]):
    """Hierarchy from the top (narrow, most important or most specific) to the base."""
    k.background()
    k.motif()
    k.title(c["title"])
    levels = c["points"][:5] or [c["title"]]
    n = len(levels)
    top, bottom = k.h * 0.28, k.h * 0.92
    gap = 6
    level_h = (bottom - top - gap * (n - 1)) / n
    pyramid_w = k.w * 0.46
    center = k.mx + pyramid_w / 2
    for index, level in enumerate(levels):
        y = top + index * (level_h + gap)
        ratio = 0.34 + 0.66 * (index + 1) / n
        w = pyramid_w * ratio
        head, body = _split_card(level)
        role = "primary" if index % 2 == 0 else "accent"
        if index == 0:
            k.shape(center - w / 2, y, w, level_h, "triangle", role)
            label_y, label_h = y + level_h * 0.42, level_h * 0.5
        else:
            k.rect(center - w / 2, y, w, level_h, role, radius=6)
            label_y, label_h = y + level_h * 0.15, level_h * 0.7
        k.text(center - w / 2 + 10, label_y, w - 20, label_h, head or f"{index + 1}",
               color_role="on_primary" if role == "primary" else "on_accent", font="heading", base=20, minimum=10,
               weight="bold", align="center", line_height=1.1, valign="middle")
        k.line(center + w / 2 + 12, y + level_h / 2, k.mx + pyramid_w + k.w * 0.04 - (center + w / 2 + 12), "border", stroke_width=1)
        tx = k.mx + pyramid_w + k.w * 0.05
        k.text(tx, y, k.w - k.mx - tx, level_h, body if head else level, color_role="text", base=20, minimum=12, line_height=1.25,
               valign="middle")
    k.slide_number(number, "muted")


def layout_matrix_2x2(k: _Kit, c: dict, number: Optional[int]):
    """Four quadrants (e.g. urgent/important, cause/effect): head + explanation in each."""
    k.background()
    k.motif()
    k.title(c["title"])
    items = (c["points"][:4] + ["", "", "", ""])[:4]
    top, bottom = k.h * 0.29, k.h * 0.92
    gap = 12
    w = (k.w - 2 * k.mx - gap) / 2
    h = (bottom - top - gap) / 2
    fills = ["primary_soft", "accent_soft", "accent_soft", "primary_soft"]
    for index, item in enumerate(items):
        x = k.mx + (index % 2) * (w + gap)
        y = top + (index // 2) * (h + gap)
        k.rect(x, y, w, h, fills[index], radius=14)
        head, body = _split_card(item)
        if head:
            k.text(x + 22, y + 16, w - 44, h * 0.3, head, color_role="text", font="heading", base=25, minimum=14,
                   weight="bold", line_height=1.12)
        k.text(x + 22, y + 16 + (h * 0.32 if head else 0), w - 44, h - 32 - (h * 0.32 if head else 0), body,
               color_role="text", base=21, minimum=12, line_height=1.28)
    k.slide_number(number, "muted")


def layout_before_after(k: _Kit, c: dict, number: Optional[int]):
    """Two states with an arrow between them: before → after."""
    left, right = c["points"], c["points_right"]
    if not right and len(left) > 1:
        half = math.ceil(len(left) / 2)
        left, right = left[:half], left[half:]
    k.background()
    k.motif()
    k.title(c["title"])
    arrow_w = k.w * 0.07
    w = (k.w - 2 * k.mx - arrow_w - 28) / 2
    top, bottom = k.h * 0.3, k.h * 0.92
    for index, (label, items, role) in enumerate(((c["left_label"] or "Prima", left, "surface"), (c["right_label"] or "Dopo", right, "primary_soft"))):
        x = k.mx + index * (w + arrow_w + 28)
        k.rect(x, top, w, bottom - top, role, radius=16, stroke_role="border", stroke_width=1)
        k.text(x + 22, top + 18, w - 44, k.h * 0.08, label, color_role="primary_text" if index else "muted", font="heading",
               base=22, minimum=14, weight="bold", line_height=1.15)
        k.bullet_list(items[:5], x + 22, top + 18 + k.h * 0.1, w - 44, bottom - top - 36 - k.h * 0.1, base=22)
    k.shape(k.mx + w + 14, (top + bottom) / 2 - 22, arrow_w, 44, "arrow_right", "accent")
    k.slide_number(number, "muted")


def layout_concept_map(k: _Kit, c: dict, number: Optional[int]):
    """A central concept linked to 3-6 related ideas, split left and right."""
    k.background()
    k.motif()
    k.title(c["title"])
    nodes = c["points"][:6] or [c["subtitle"] or "Idea"]
    center_w, center_h = k.w * 0.24, k.h * 0.2
    cx, cy = k.w / 2, k.h * 0.6
    k.ellipse(cx - center_w / 2, cy - center_h / 2, center_w, center_h, "primary")
    k.text(cx - center_w / 2 + 18, cy - center_h / 2 + 12, center_w - 36, center_h - 24, c["subtitle"] or c["title"],
           color_role="on_primary", font="heading", base=22, minimum=11, weight="bold", align="center", line_height=1.12, valign="middle")
    left = nodes[0::2]
    right = nodes[1::2]
    card_w = k.w * 0.27
    top, bottom = k.h * 0.29, k.h * 0.93
    for side, items in ((0, left), (1, right)):
        if not items:
            continue
        gap = 12
        card_h = min(k.h * 0.19, (bottom - top - gap * (len(items) - 1)) / len(items))
        total = card_h * len(items) + gap * (len(items) - 1)
        start = cy - total / 2
        start = max(top, min(start, bottom - total))
        x = k.mx * 0.7 if side == 0 else k.w - k.mx * 0.7 - card_w
        for index, item in enumerate(items):
            y = start + index * (card_h + gap)
            k.rect(x, y, card_w, card_h, "surface", radius=12, stroke_role="border", stroke_width=1)
            head, body = _split_card(item)
            if head:
                k.text(x + 14, y + 8, card_w - 28, card_h * 0.4, head, color_role="primary_text", font="heading",
                       base=18, minimum=11, weight="bold", line_height=1.15, valign="bottom")
            k.text(x + 14, y + 8 + (card_h * 0.4 if head else 0), card_w - 28, card_h - 16 - (card_h * 0.4 if head else 0), body,
                   color_role="text", base=16, minimum=10, line_height=1.22, valign=None if head else "middle")
            # Connector: always drawn left → right (positive width) between the card edge and the centre ellipse.
            if side == 0:
                k.line(x + card_w, y + card_h / 2, (cx - center_w / 2 + 6) - (x + card_w), "border", stroke_width=2)["height"] = round(cy - (y + card_h / 2), 1)
            else:
                k.line(cx + center_w / 2 - 6, cy, x - (cx + center_w / 2 - 6), "border", stroke_width=2)["height"] = round((y + card_h / 2) - cy, 1)
    k.slide_number(number, "muted")


# ── Data ─────────────────────────────────────────────────────────────────────

def layout_key_numbers(k: _Kit, c: dict, number: Optional[int]):
    """2-4 key figures in a row ('70%: degli studenti...')."""
    k.background()
    k.motif()
    k.title(c["title"])
    items = c["points"][:4] or [f"{c['stat_value']}: {c['stat_label']}"]
    n = len(items)
    gap = k.w * 0.025
    w = (k.w - 2 * k.mx - gap * (n - 1)) / n
    top = k.h * 0.36
    for index, item in enumerate(items):
        x = k.mx + index * (w + gap)
        value, label = _split_card(item)
        if not value:
            match = _NUMBER_RE.search(item)
            value, label = (match.group(0), item.replace(match.group(0), "", 1).strip(" :–-")) if match else ("", item)
        k.rect(x, top, w, 6, "accent" if index % 2 else "primary", radius=3)
        k.text(x, top + 22, w, k.h * 0.2, value, color_role="primary_text" if index % 2 == 0 else "accent_text", font="heading",
               base=64 if n <= 3 else 52, minimum=26, weight="bold", line_height=1.0)
        k.text(x, top + 26 + k.h * 0.2, w, k.h * 0.88 - top - 26 - k.h * 0.2, label, color_role="text", base=19, minimum=12,
               line_height=1.3)
    if c["subtitle"]:
        k.text(k.mx, k.h * 0.9, k.w - 2 * k.mx, k.h * 0.06, c["subtitle"], color_role="muted", fixed_size=13, line_height=1.2)
    k.slide_number(number, "muted")


def layout_bar_chart(k: _Kit, c: dict, number: Optional[int]):
    """Horizontal bars from 'Label: value' points, proportional to the largest value."""
    k.background()
    k.motif()
    k.title(c["title"])
    rows = []
    for item in c["points"][:7]:
        label, value_text = _split_card(item)
        value = _number(value_text)
        if value is None:
            value = _number(item)
            label = label or _NUMBER_RE.sub("", item).strip(" :–-")
            value_text = value_text if value is not None else ""
        rows.append((label or item, value or 0.0, value_text if value is not None else ""))
    rows = rows or [(c["title"], 1.0, "")]
    top, bottom = k.h * 0.3, k.h * (0.84 if c["subtitle"] else 0.9)
    row_h = (bottom - top) / len(rows)
    label_w = k.w * 0.26
    track_x = k.mx + label_w + 16
    track_w = k.w - k.mx - track_x - 90
    peak = max((value for _, value, _ in rows), default=1.0) or 1.0
    bar_h = min(34, row_h * 0.56)
    for index, (label, value, shown) in enumerate(rows):
        y = top + index * row_h + (row_h - bar_h) / 2
        k.text(k.mx, y - 4, label_w, bar_h + 8, label, color_role="text", base=19, minimum=11, align="right", line_height=1.15,
               valign="middle")
        k.rect(track_x, y, track_w, bar_h, "primary_soft", radius=6)
        k.rect(track_x, y, max(8.0, track_w * max(0.0, value) / peak), bar_h, "primary" if index % 2 == 0 else "accent", radius=6)
        k.text(track_x + track_w + 10, y - 2, 80, bar_h + 4, shown.strip() or f"{value:g}", color_role="text", font="heading",
               base=19, minimum=11, weight="bold", line_height=1.2, valign="middle")
    if c["subtitle"]:
        k.text(k.mx, k.h * 0.88, k.w - 2 * k.mx, k.h * 0.06, c["subtitle"], color_role="muted", fixed_size=13, line_height=1.2)
    k.slide_number(number, "muted")


def layout_table(k: _Kit, c: dict, number: Optional[int]):
    """A readable table: header row on the primary colour, striped rows."""
    k.background()
    k.motif()
    k.title(c["title"])
    rows = c["table"]
    if not rows:
        rows = [[head or "", body] for head, body in _heads(c["points"][:6])] or [[c["title"], ""]]
    columns = max(len(row) for row in rows)
    top, bottom = k.h * 0.28, k.h * 0.92
    row_h = min(k.h * 0.11, (bottom - top) / len(rows))
    width = k.w - 2 * k.mx
    first_w = width * (0.34 if columns == 2 else 1 / columns)
    other_w = (width - first_w) / max(1, columns - 1) if columns > 1 else width
    has_header = bool(c["table"]) and len(rows) > 1
    for r, row in enumerate(rows):
        y = top + r * row_h
        header = has_header and r == 0
        fill = "primary" if header else ("surface" if r % 2 else "background")
        k.rect(k.mx, y, width, row_h, fill, radius=6 if header else 0)
        x = k.mx
        for col in range(columns):
            w = first_w if col == 0 else other_w
            text = row[col] if col < len(row) else ""
            k.text(x + 12, y + 6, w - 24, row_h - 12, text, color_role="on_primary" if header else "text",
                   font="heading" if header or col == 0 else "body", base=19, minimum=10,
                   weight="bold" if header or col == 0 else "normal", line_height=1.2, valign="middle")
            x += w
    k.line(k.mx, top + row_h * len(rows), width, "border", stroke_width=2)
    k.slide_number(number, "muted")


def layout_pros_cons(k: _Kit, c: dict, number: Optional[int]):
    """Advantages and limits side by side, each item with a check or warning pictogram."""
    pros, cons = c["points"], c["points_right"]
    if not cons and len(pros) > 1:
        half = math.ceil(len(pros) / 2)
        pros, cons = pros[:half], pros[half:]
    k.background()
    k.motif()
    k.title(c["title"])
    gap = k.w * 0.03
    w = (k.w - 2 * k.mx - gap) / 2
    top, bottom = k.h * 0.29, k.h * 0.92
    for index, (label, items, icon, role) in enumerate(((c["left_label"] or "Pro", pros, "check", "primary_text"),
                                                         (c["right_label"] or "Contro", cons, "warning", "accent_text"))):
        x = k.mx + index * (w + gap)
        k.rect(x, top, w, bottom - top, "surface", radius=16, stroke_role="border", stroke_width=1)
        k.icon(x + 20, top + 18, 30, icon, role)
        k.text(x + 60, top + 18, w - 80, 34, label, color_role=role, font="heading", base=22, minimum=14, weight="bold", line_height=1.2)
        k.bullet_list(items[:5], x + 22, top + 70, w - 44, bottom - top - 88, marker_role="accent" if index else "primary", base=22)
    k.slide_number(number, "muted")


# ── Didactic ─────────────────────────────────────────────────────────────────

def layout_class_question(k: _Kit, c: dict, number: Optional[int]):
    """A question to the class, big; optional answer options (points) as a 2x2 grid."""
    k.background()
    options = c["points"][:4]
    k.icon(k.w / 2 - 30, k.h * 0.08, 60, "question", "accent_text")
    question_h = k.h * (0.26 if options else 0.36)
    k.text(k.mx, k.h * 0.23, k.w - 2 * k.mx, question_h, c["title"] or c["subtitle"], color_role="text", font="heading",
           base=44 if not options else 36, minimum=22, weight="bold", align="center", line_height=1.12)
    if options:
        top = k.h * 0.23 + question_h + k.h * 0.04
        gap = 12
        w = (k.w - 2 * k.mx - gap) / 2
        h = (k.h * 0.92 - top - gap) / 2
        for index, option in enumerate(options):
            x = k.mx + (index % 2) * (w + gap)
            y = top + (index // 2) * (h + gap)
            k.rect(x, y, w, h, "surface", radius=12, stroke_role="border", stroke_width=1)
            k.ellipse(x + 14, y + h / 2 - 17, 34, 34, "primary")
            k.text(x + 14, y + h / 2 - 12, 34, 24, "ABCD"[index], color_role="on_primary", font="heading", fixed_size=16,
                   weight="bold", align="center", line_height=1.2)
            k.text(x + 62, y + 8, w - 76, h - 16, option, color_role="text", base=21, minimum=11, line_height=1.25, valign="middle")
    elif c["subtitle"] and c["title"]:
        k.text(k.w * 0.18, k.h * 0.66, k.w * 0.64, k.h * 0.14, c["subtitle"], color_role="muted", base=20, minimum=13,
               align="center", line_height=1.35)
    k.slide_number(number, "muted")


def layout_glossary(k: _Kit, c: dict, number: Optional[int]):
    """Terms and definitions in two aligned columns with thin dividers."""
    k.background()
    k.motif()
    k.title(c["title"] or "Glossario")
    items = c["points"][:6] or [c["subtitle"]]
    top, bottom = k.h * 0.29, k.h * 0.93
    row = (bottom - top) / len(items)
    term_w = k.w * 0.25
    for index, item in enumerate(items):
        y = top + index * row
        term, definition = _split_card(item)
        if index:
            k.line(k.mx, y - 4, k.w - 2 * k.mx, "border", stroke_width=1)
        k.text(k.mx, y + 4, term_w, row - 12, term or f"{index + 1}.", color_role="primary_text", font="heading", base=23,
               minimum=12, weight="bold", line_height=1.15, valign="middle")
        k.text(k.mx + term_w + 20, y + 4, k.w - 2 * k.mx - term_w - 20, row - 12, definition, color_role="text", base=21,
               minimum=11, line_height=1.28, valign="middle")
    k.slide_number(number, "muted")


def layout_exercise_steps(k: _Kit, c: dict, number: Optional[int]):
    """An activity: instruction (subtitle) and numbered steps in circles."""
    k.background()
    k.motif()
    k.title(c["title"])
    top = k.h * 0.28
    if c["subtitle"]:
        k.rect(k.mx, top, k.w - 2 * k.mx, k.h * 0.1, "accent_soft", radius=10)
        k.icon(k.mx + 14, top + k.h * 0.05 - 14, 28, "pencil", "accent_text")
        k.text(k.mx + 54, top + 8, k.w - 2 * k.mx - 68, k.h * 0.1 - 16, c["subtitle"], color_role="text", base=18, minimum=11,
               weight="bold", line_height=1.2)
        top += k.h * 0.13
    steps = c["points"][:6] or [c["title"]]
    columns = 2 if len(steps) > 3 else 1
    per_col = math.ceil(len(steps) / columns)
    col_w = (k.w - 2 * k.mx - (columns - 1) * k.w * 0.03) / columns
    row = (k.h * 0.93 - top) / per_col
    for index, step in enumerate(steps):
        col, r = divmod(index, per_col)
        x = k.mx + col * (col_w + k.w * 0.03)
        y = top + r * row
        circle = min(40, row * 0.7)
        k.ellipse(x, y + 4, circle, circle, "primary")
        k.text(x, y + 4 + circle / 2 - 12, circle, 24, str(index + 1), color_role="on_primary", font="heading", fixed_size=17,
               weight="bold", align="center", line_height=1.2)
        k.text(x + circle + 16, y + 4, col_w - circle - 16, row - 10, step, color_role="text", base=21, minimum=11, line_height=1.28)
    k.slide_number(number, "muted")


def layout_objectives(k: _Kit, c: dict, number: Optional[int]):
    """Learning objectives as a checklist ('Alla fine saprai…')."""
    k.background()
    k.motif()
    k.title(c["title"] or "Obiettivi")
    top = k.h * 0.29
    if c["subtitle"]:
        k.text(k.mx, top, k.w - 2 * k.mx, k.h * 0.07, c["subtitle"], color_role="muted", base=18, minimum=12, line_height=1.2)
        top += k.h * 0.09
    items = c["points"][:6] or [c["title"]]
    row = (k.h * 0.93 - top) / len(items)
    for index, item in enumerate(items):
        y = top + index * row
        size = min(30, row * 0.62)
        k.shape(k.mx, y + 4, size, size, "check_circle", "primary")
        k.text(k.mx + size + 16, y + 2, k.w - 2 * k.mx - size - 16, row - 8, item, color_role="text", base=21, minimum=12,
               line_height=1.25)
    k.slide_number(number, "muted")


def layout_agenda(k: _Kit, c: dict, number: Optional[int]):
    """The plan of the lesson: a coloured title panel and big numbered items."""
    k.background()
    panel = k.w * 0.32
    k.rect(0, 0, panel, k.h, "primary")
    k.text(k.w * 0.05, k.h * 0.38, panel - k.w * 0.09, k.h * 0.24, c["title"] or "Agenda", color_role="on_primary", font="heading",
           base=40, minimum=22, weight="bold", line_height=1.1)
    if c["subtitle"]:
        k.text(k.w * 0.05, k.h * 0.64, panel - k.w * 0.09, k.h * 0.14, c["subtitle"], color_role="on_primary_muted", base=17,
               minimum=12, line_height=1.3)
    items = c["points"][:7] or [c["title"]]
    top, bottom = k.h * 0.1, k.h * 0.92
    row = (bottom - top) / len(items)
    x = panel + k.w * 0.06
    for index, item in enumerate(items):
        y = top + index * row
        k.text(x, y + row * 0.12, 64, row * 0.76, f"{index + 1:02d}", color_role="accent_text", font="heading",
               base=30, minimum=14, weight="bold", line_height=1.0)
        k.text(x + 74, y + row * 0.12, k.w - k.mx - x - 74, row * 0.76, item, color_role="text", base=22, minimum=12,
               line_height=1.2)
        if index < len(items) - 1:
            k.line(x, y + row - 2, k.w - k.mx - x, "border", stroke_width=1)


def layout_qa(k: _Kit, c: dict, number: Optional[int]):
    """Questions (points) with their answers (points_right), as 'D' / 'R' pairs."""
    questions = c["points"]
    answers = c["points_right"]
    if not answers:
        pairs = [_split_card(item) for item in questions]
        questions, answers = [q or a for q, a in pairs], [a if q else "" for q, a in pairs]
    k.background()
    k.motif()
    k.title(c["title"] or "Domande e risposte")
    pairs = list(zip(questions, answers + [""] * len(questions)))[:4] or [(c["subtitle"], "")]
    top, bottom = k.h * 0.29, k.h * 0.93
    row = (bottom - top) / len(pairs)
    for index, (question, answer) in enumerate(pairs):
        y = top + index * row
        k.rect(k.mx, y, k.w - 2 * k.mx, row - 10, "surface", radius=12)
        k.text(k.mx + 16, y + 8, 32, 28, "D", color_role="accent_text", font="heading", fixed_size=20, weight="bold", line_height=1.2)
        k.text(k.mx + 52, y + 8, k.w - 2 * k.mx - 68, (row - 26) * 0.42, question, color_role="text", font="heading", base=22,
               minimum=11, weight="bold", line_height=1.2)
        k.text(k.mx + 16, y + 12 + (row - 26) * 0.42, 32, 28, "R", color_role="primary_text", font="heading", fixed_size=20,
               weight="bold", line_height=1.2)
        k.text(k.mx + 52, y + 12 + (row - 26) * 0.42, k.w - 2 * k.mx - 68, (row - 26) * 0.56, answer, color_role="text", base=20,
               minimum=10, line_height=1.25)
    k.slide_number(number, "muted")


def _icon_cards_grid(k: _Kit, c: dict, number: Optional[int]):
    """Replaces the 2x2 icon grid: 2 columns up to 4 concepts, 3 columns for 5-6."""
    k.background()
    k.title(c["title"])
    items = c["points"][:6] or [c["subtitle"] or c["title"]]
    columns = 3 if len(items) > 4 else 2
    rows = math.ceil(len(items) / columns)
    gap = k.w * 0.022
    card_w = (k.w - 2 * k.mx - gap * (columns - 1)) / columns
    top, bottom = k.h * 0.31, k.h * 0.9
    card_h = (bottom - top - gap * (rows - 1)) / max(1, rows)
    for index, item in enumerate(items):
        x = k.mx + index % columns * (card_w + gap)
        y = top + index // columns * (card_h + gap)
        k.rect(x, y, card_w, card_h, "surface", radius=10)
        head, body = _split_card(item)
        requested = c["icons"][index] if index < len(c["icons"]) else ""
        k.icon(x + 18, y + 20, 34, icon_for(item, requested), "primary_text")
        text_x, text_w = x + 66, card_w - 82
        head_h = min(52, card_h * 0.36) if head else 0
        if head:
            k.text(text_x, y + 18, text_w, head_h, head, color_role="text", font="heading", base=21, minimum=13,
                   weight="bold", line_height=1.15)
        k.text(text_x, y + 20 + head_h, text_w, card_h - 34 - head_h, body, color_role="text", base=18, minimum=11, line_height=1.25)
    k.slide_number(number, "muted")


LIBRARY: dict[str, dict] = {
    "icon_cards": {"render": _icon_cards_grid, "label": "Schede con icone", "category": "testo", "fields": ["title", "points", "icons"],
                   "points": (2, 6),
                   "guide": "2-6 concetti con pittogrammi funzionali in una griglia. Campi: title, points ('Concetto: spiegazione'), icons "
                            "(un nome per punto). Icone specifiche per il significato, mai come riempitivo."},
    "image_left": {"render": layout_image_left, "label": "Immagine nella fascia sinistra", "category": "immagini",
                   "fields": ["title", "subtitle", "points", "image_prompt"], "image": True, "points": (0, 5),
                   "guide": "immagine a tutta altezza nella fascia sinistra, testo a destra. Campi: title, subtitle, points (max 4), image_prompt."},
    "image_right": {"render": layout_image_right, "label": "Immagine nella fascia destra", "category": "immagini",
                    "fields": ["title", "subtitle", "points", "image_prompt"], "image": True, "points": (0, 5),
                    "guide": "immagine a tutta altezza nella fascia destra, testo a sinistra. Campi: title, subtitle, points (max 4), image_prompt."},
    "image_top": {"render": layout_image_top, "label": "Immagine nella fascia alta", "category": "immagini",
                  "fields": ["title", "subtitle", "points", "image_prompt"], "image": True, "points": (0, 6),
                  "guide": "immagine panoramica nella fascia alta, titolo e testo sotto. Campi: title, points (max 6) o subtitle, image_prompt "
                           "(paesaggio, scena larga)."},
    "image_hero": {"render": layout_image_hero, "label": "Testo grande su immagine", "category": "immagini",
                   "fields": ["title", "subtitle", "image_prompt"], "image": True,
                   "guide": "immagine a tutto schermo con un titolo grande su una fascia scura in basso. Campi: title (breve, d'impatto), "
                            "subtitle, image_prompt. Per aperture, svolte del racconto, emozioni."},
    "image_frame": {"render": layout_image_frame, "label": "Immagine incorniciata", "category": "immagini",
                    "fields": ["title", "subtitle", "image_prompt"], "image": True,
                    "guide": "un'immagine al centro, incorniciata, con titolo sopra e didascalia (subtitle) sotto. Per un oggetto, "
                             "un reperto, un esperimento da osservare."},
    "image_mosaic": {"render": layout_image_mosaic, "label": "Mosaico di immagini", "category": "immagini",
                     "fields": ["title", "subtitle", "points", "image_prompt"], "image": True, "points": (0, 4),
                     "guide": "testo a sinistra e tre immagini a mosaico a destra (vista d'insieme, dettaglio, contesto). Campi: title, "
                              "subtitle, points (max 3), image_prompt (il soggetto comune)."},
    "gallery": {"render": layout_gallery, "label": "Galleria con didascalie", "category": "immagini",
                "fields": ["title", "points", "image_prompt"], "image": True, "points": (2, 4),
                "guide": "2-4 immagini affiancate, ognuna con la sua didascalia. Campi: title, points (una didascalia per immagine, "
                         "'Nome: descrizione'), image_prompt (stile/soggetto comune). Per confrontare esempi visivi."},
    "timeline_vertical": {"render": layout_timeline_vertical, "label": "Linea del tempo verticale", "category": "diagrammi",
                          "fields": ["title", "points"], "points": (2, 6),
                          "guide": "cronologia verticale di 2-6 tappe con spiegazioni più lunghe. Campi: title, points ('Data o fase: spiegazione')."},
    "process_arrows": {"render": layout_process_arrows, "label": "Processo a frecce", "category": "diagrammi",
                       "fields": ["title", "points"], "points": (2, 5),
                       "guide": "procedura in 2-5 passaggi come frecce in sequenza. Campi: title, points ('Nome passo: cosa si fa')."},
    "cycle": {"render": layout_cycle, "label": "Ciclo", "category": "diagrammi", "fields": ["title", "subtitle", "points"], "points": (3, 6),
              "guide": "processo ciclico che si ripete (ciclo dell'acqua, PDCA). Campi: title, subtitle (nome del ciclo, al centro), "
                       "points (3-6 fasi 'Fase: spiegazione')."},
    "pyramid": {"render": layout_pyramid, "label": "Piramide", "category": "diagrammi", "fields": ["title", "points"], "points": (3, 5),
                "guide": "gerarchia o livelli dal vertice alla base (es. piramide alimentare). Campi: title, points (3-5, dal vertice, "
                         "'Livello: spiegazione')."},
    "matrix_2x2": {"render": layout_matrix_2x2, "label": "Matrice 2×2", "category": "diagrammi", "fields": ["title", "points"],
                   "points": (4, 4),
                   "guide": "quattro quadranti (classificazione su due criteri). Campi: title, points (esattamente 4, 'Quadrante: spiegazione')."},
    "before_after": {"render": layout_before_after, "label": "Prima / dopo", "category": "diagrammi",
                     "fields": ["title", "left_label", "points", "right_label", "points_right"], "points": (2, 10),
                     "guide": "trasformazione tra due stati con una freccia. Campi: title, left_label ('Prima'), points, right_label ('Dopo'), points_right."},
    "concept_map": {"render": layout_concept_map, "label": "Mappa concettuale", "category": "diagrammi",
                    "fields": ["title", "subtitle", "points"], "points": (3, 6),
                    "guide": "concetto centrale (subtitle) collegato a 3-6 idee. Campi: title, subtitle (concetto centrale, 1-3 parole), "
                             "points ('Idea: legame col centro')."},
    "key_numbers": {"render": layout_key_numbers, "label": "Numeri chiave", "category": "dati", "fields": ["title", "subtitle", "points"],
                    "points": (2, 4),
                    "guide": "2-4 numeri chiave affiancati. Campi: title, points ('70%: che cosa indica'), subtitle (fonte). Solo dati certi."},
    "bar_chart": {"render": layout_bar_chart, "label": "Grafico a barre", "category": "dati", "fields": ["title", "subtitle", "points"],
                  "points": (2, 7),
                  "guide": "confronto di quantità come barre orizzontali. Campi: title, points ('Etichetta: valore numerico', es. "
                           "'Italia: 42'), subtitle (fonte/unità). Solo dati certi o presenti nelle fonti."},
    "table": {"render": layout_table, "label": "Tabella", "category": "dati", "fields": ["title", "table"], "requires": ["table"],
              "guide": "tabella leggibile. Campi: title, table (righe come liste di celle, la prima è l'intestazione; max 6 righe × 4 colonne)."},
    "pros_cons": {"render": layout_pros_cons, "label": "Pro e contro", "category": "dati",
                  "fields": ["title", "left_label", "points", "right_label", "points_right"], "points": (2, 10),
                  "guide": "vantaggi e limiti affiancati. Campi: title, points (pro), points_right (contro), left_label/right_label opzionali."},
    "class_question": {"render": layout_class_question, "label": "Domanda alla classe", "category": "didattica",
                       "fields": ["title", "subtitle", "points"], "points": (0, 4),
                       "guide": "una domanda grande per attivare la classe. Campi: title (la domanda), subtitle (indicazione, es. "
                                "'Discutine con il compagno'), points (0-4 opzioni di risposta per un quiz)."},
    "glossary": {"render": layout_glossary, "label": "Glossario", "category": "didattica", "fields": ["title", "points"], "points": (2, 6),
                 "guide": "termini e definizioni. Campi: title, points ('Termine: definizione', 2-6)."},
    "exercise_steps": {"render": layout_exercise_steps, "label": "Esercizio a passi", "category": "didattica",
                       "fields": ["title", "subtitle", "points"], "points": (2, 6),
                       "guide": "attività per gli studenti. Campi: title, subtitle (consegna), points (2-6 passi numerati)."},
    "objectives": {"render": layout_objectives, "label": "Obiettivi di apprendimento", "category": "didattica",
                   "fields": ["title", "subtitle", "points"], "points": (2, 6),
                   "guide": "obiettivi come checklist. Campi: title, subtitle (es. 'Alla fine della lezione saprai…'), points (2-6)."},
    "agenda": {"render": layout_agenda, "label": "Agenda", "category": "didattica", "fields": ["title", "subtitle", "points"],
               "points": (2, 7),
               "guide": "programma della lezione con voci numerate. Campi: title, subtitle (durata/data), points (2-7 voci brevi)."},
    "qa": {"render": layout_qa, "label": "Domande e risposte", "category": "didattica", "fields": ["title", "points", "points_right"],
           "points": (2, 8),
           "guide": "coppie domanda/risposta. Campi: title, points (domande), points_right (risposte nello stesso ordine), max 4 coppie."},
}
