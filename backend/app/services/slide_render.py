"""Server-side rendering of editor slides: screenshots and real DOM measurements.

The slide agent's eyes. Each slide is rebuilt as HTML with the same box model as the editor (absolutely
positioned blocks, ProseMirror-like text with zero paragraph margins), rendered by Chromium and:
- measured in the DOM: text that overflows its box (or only fits with a tiny font), text boxes overlapping
  other text or pictures, blocks outside the slide — facts, not heuristics;
- photographed: a PNG per slide, plus a contact sheet the vision critic looks at.

Network: only public stylesheets/fonts/images are fetched (html_pdf.public_asset pins public IPs); platform
uploads are inlined from disk; placeholders are drawn locally. JavaScript runs only our own measuring code.
"""
from __future__ import annotations

import base64
import html
import io
import logging
import math
import re
import shutil
import threading
from pathlib import Path
from typing import Optional

from PIL import Image, ImageDraw

logger = logging.getLogger(__name__)

_RENDER_SLOTS = threading.BoundedSemaphore(2)
_UPLOADS_ROOT = Path("/app/uploads")
_MAX_INLINE_BYTES = 12_000_000
_GOOGLE_FAMILIES = {"inter", "plus jakarta sans", "lexend", "montserrat", "poppins", "roboto", "open sans", "lato",
                    "merriweather", "playfair display", "lora", "nunito", "raleway", "source sans 3", "work sans",
                    "dm sans", "space grotesk", "fraunces", "atkinson hyperlegible", "outfit", "manrope", "rubik"}
_SAFE_STYLE_RE = re.compile(r"^[#(),.%\w\s'\"-]{0,160}$")


def _num(value, default: float = 0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _css(value) -> str:
    text = str(value if value is not None else "")
    return text if _SAFE_STYLE_RE.match(text) else ""


def _image_src(content: str) -> str:
    content = str(content or "").strip()
    if content.startswith("data:image/"):
        return content
    path = content.split("?", 1)[0]
    if "/uploads/" in path:
        relative = path.split("/uploads/", 1)[1]
        candidate = (_UPLOADS_ROOT / relative).resolve()
        try:
            if candidate.is_relative_to(_UPLOADS_ROOT.resolve()) and candidate.is_file() and candidate.stat().st_size < _MAX_INLINE_BYTES:
                suffix = candidate.suffix.lower().lstrip(".") or "png"
                mime = {"jpg": "jpeg", "svg": "svg+xml"}.get(suffix, suffix)
                return f"data:image/{mime};base64," + base64.b64encode(candidate.read_bytes()).decode("ascii")
        except OSError:
            return ""
        return ""
    if content.startswith(("https://", "http://")) and "placehold.co" not in content:
        return content
    return ""


def _font_families(slides: list[dict]) -> list[str]:
    found: set[str] = set()
    for slide in slides:
        for block in slide.get("blocks") or []:
            if not isinstance(block, dict) or block.get("type") != "text":
                continue
            stacks = [str((block.get("style") or {}).get("fontFamily") or "")]
            stacks += re.findall(r"font-family:\s*([^;\"]+)", str(block.get("content") or ""))
            for stack in stacks:
                for name in stack.split(","):
                    name = name.strip().strip("'\"").replace("&#39;", "")
                    if name.lower() in _GOOGLE_FAMILIES:
                        found.add(name)
    return sorted(found)


# Masks for pictures and extra shapes for rectangles (`style.clipShape`), same CSS clip-paths as the editor
# (frontend/src/lib/slideShapes.ts).
CLIP_SHAPES = {
    "circle": "ellipse(50% 50% at 50% 50%)",
    "arch": "inset(0 round 50% 50% 0 0 / 38% 38% 0 0)",
    "blob": "inset(0 round 42% 58% 63% 37% / 41% 44% 56% 59%)",
    "hexagon": "polygon(25% 0, 75% 0, 100% 50%, 75% 100%, 25% 100%, 0 50%)",
    "diamond": "polygon(50% 0, 100% 50%, 50% 100%, 0 50%)",
    "triangle": "polygon(50% 0, 100% 100%, 0 100%)",
    "parallelogram": "polygon(16% 0, 100% 0, 84% 100%, 0 100%)",
    "arrow": "polygon(0 30%, 64% 30%, 64% 0, 100% 50%, 64% 100%, 64% 70%, 0 70%)",
    "chevron": "polygon(0 0, 78% 0, 100% 50%, 78% 100%, 0 100%, 22% 50%)",
    "star": "polygon(50% 0, 61% 35%, 98% 35%, 68% 57%, 79% 91%, 50% 70%, 21% 91%, 32% 57%, 2% 35%, 39% 35%)",
}


def _clip(style: dict) -> str:
    shape = CLIP_SHAPES.get(str(style.get("clipShape") or ""))
    return f"clip-path:{shape};" if shape else ""


def _block_html(block: dict, index: int) -> str:
    kind = block.get("type")
    style = block.get("style") if isinstance(block.get("style"), dict) else {}
    x, y = _num(block.get("x")), _num(block.get("y"))
    w, h = _num(block.get("width")), _num(block.get("height"))
    rotation = _num(block.get("rotation"))
    box = (f"left:{x:.1f}px;top:{y:.1f}px;width:{max(w, 1):.1f}px;height:{max(h, 1):.1f}px;z-index:{index};"
           + (f"transform:rotate({rotation:.1f}deg);" if rotation else ""))
    attrs = (f'data-id="{html.escape(str(block.get("id") or ""), quote=True)}" data-type="{html.escape(str(kind), quote=True)}"'
             + (' data-asset="1"' if block.get("assetRole") else ""))
    if kind == "text":
        outer = box + f"background:{_css(style.get('backgroundColor')) or 'transparent'};border-radius:{_num(style.get('borderRadius'))}px;"
        pad = _num(style.get("padding"))
        if style.get("paddingTop") is not None:
            outer += (f"padding:{_num(style.get('paddingTop'))}px {_num(style.get('paddingRight'))}px "
                      f"{_num(style.get('paddingBottom'))}px {_num(style.get('paddingLeft'))}px;")
        else:
            outer += f"padding:{pad}px;"
        inner = (f"font-family:{_css(style.get('fontFamily')) or 'Inter, Arial, sans-serif'};font-size:{_num(style.get('fontSize'), 18)}px;"
                 f"color:{_css(style.get('color')) or '#111827'};font-weight:{_css(style.get('fontWeight')) or 'normal'};"
                 f"font-style:{_css(style.get('fontStyle')) or 'normal'};text-align:{_css(style.get('textAlign')) or 'left'};"
                 f"line-height:{_num(style.get('lineHeight'), 1.25)};text-decoration:{_css(style.get('textDecoration')) or 'none'};")
        valign = style.get("verticalAlign")
        inner += "height:100%;"
        if valign in {"middle", "bottom"}:
            inner += f"display:flex;flex-direction:column;justify-content:{'center' if valign == 'middle' else 'flex-end'};"
        if style.get("whiteSpace") == "nowrap":
            inner += "white-space:nowrap;"
        # Content is the editor's own sanitized rich text (slide_sanitizer); scripts never run (CSP below).
        return (f'<div class="b t" {attrs} style="{box}{outer}"><div class="pm" style="{inner}">'
                f"{block.get('content') or ''}</div></div>")
    if kind in {"rectangle", "ellipse"}:
        stroke_w = _num(style.get("strokeWidth"))
        radius = "50%" if kind == "ellipse" else f"{_num(style.get('cornerRadius'))}px"
        border = f"border:{stroke_w}px solid {_css(style.get('stroke')) or 'transparent'};" if stroke_w > 0 else ""
        return (f'<div class="b s" {attrs} style="{box}background:{_css(style.get("fill")) or "transparent"};'
                f'border-radius:{radius};{border}box-sizing:border-box;{_clip(style)}"></div>')
    if kind == "line":
        stroke = _css(style.get("stroke")) or "#262626"
        return (f'<div class="b l" {attrs} style="left:{x:.1f}px;top:{y:.1f}px;width:1px;height:1px;z-index:{index};">'
                f'<svg style="overflow:visible;position:absolute;left:0;top:0" width="1" height="1"><line x1="0" y1="0" '
                f'x2="{w:.1f}" y2="{h:.1f}" stroke="{stroke}" stroke-width="{_num(style.get("strokeWidth"), 2)}"/></svg></div>')
    if kind == "image":
        radius = _num(style.get("borderRadius"))
        src = _image_src(block.get("content"))
        if not src:
            prompt = html.escape(str(block.get("imagePrompt") or "Immagine")[:140])
            return (f'<div class="b i ph" {attrs} style="{box}border-radius:{radius}px;background:#E9E5F5;border:2px dashed #A78BFA;'
                    f'box-sizing:border-box;color:#5B21B6;font:600 12px Inter,Arial,sans-serif;padding:10px;overflow:hidden">'
                    f"IMMAGINE DA GENERARE<br><span style='font-weight:400'>{prompt}</span></div>")
        fit = "contain" if style.get("objectFit") == "contain" else "cover"
        return (f'<div class="b i" {attrs} style="{box}border-radius:{radius}px;overflow:hidden;{_clip(style)}">'
                f'<img src="{html.escape(src, quote=True)}" style="width:100%;height:100%;object-fit:{fit};display:block"></div>')
    if kind == "video":
        return f'<div class="b v" {attrs} style="{box}background:#111827;border-radius:{_num(style.get("borderRadius"))}px"></div>'
    return ""


def slide_html(slide: dict, width: float, height: float) -> str:
    blocks = [b for b in slide.get("blocks") or [] if isinstance(b, dict) and not b.get("hidden")]
    blocks.sort(key=lambda b: _num(b.get("zIndex")))
    bg = _css(slide.get("backgroundColor")) or "#FFFFFF"
    inner = "".join(_block_html(block, index) for index, block in enumerate(blocks))
    return (f'<div class="slide" style="position:relative;width:{width:.0f}px;height:{height:.0f}px;overflow:hidden;'
            f'background:{bg}">{inner}</div>')


_MEASURE_JS = """
(args) => {
  const [W, H] = args;
  const issues = [];
  const slide = document.querySelector('.slide');
  const rect = (el) => el.getBoundingClientRect();
  const base = rect(slide);
  const boxes = [...slide.querySelectorAll(':scope > .b')].map(el => {
    const r = rect(el);
    return {el, id: el.dataset.id, type: el.dataset.type, x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height};
  });
  const texts = boxes.filter(b => b.type === 'text');
  for (const b of texts) {
    const pm = b.el.querySelector('.pm');
    if (!pm || !pm.innerText.trim()) continue;
    // Real content height, independent of the box: a range over the text.
    const range = document.createRange();
    range.selectNodeContents(pm);
    const rr = range.getBoundingClientRect();
    const overflowY = Math.max(0, (rr.bottom - base.top) - (b.y + b.h));
    const overflowX = Math.max(0, pm.scrollWidth - pm.clientWidth);
    const size = parseFloat(getComputedStyle(pm).fontSize) || 16;
    let smallest = size;
    pm.querySelectorAll('*').forEach(child => { const s = parseFloat(getComputedStyle(child).fontSize); if (s && child.innerText && child.innerText.trim()) smallest = Math.min(smallest, s); });
    if (overflowY > 3) issues.push({code: 'overflow', block_id: b.id, amount: Math.round(overflowY), message: `Il testo esce dalla casella di ${Math.round(overflowY)}px`});
    if (overflowX > 3) issues.push({code: 'overflow_x', block_id: b.id, amount: Math.round(overflowX), message: 'Una parola è più larga della casella'});
    if (smallest < 12.5 && b.w * b.h > 3000) issues.push({code: 'tiny_text', block_id: b.id, amount: Math.round(smallest), message: `Testo troppo piccolo (${Math.round(smallest)}px)`});
    b.textBottom = rr.bottom - base.top;
    b.textRect = {x: rr.left - base.left, y: rr.top - base.top, w: rr.width, h: rr.height};
  }
  const overlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  for (let i = 0; i < texts.length; i++) {
    const a = texts[i];
    if (!a.textRect) continue;
    for (let j = i + 1; j < texts.length; j++) {
      const b = texts[j];
      if (!b.textRect) continue;
      const area = overlap(a.textRect, b.textRect);
      if (area > 120 && area > 0.08 * Math.min(a.textRect.w * a.textRect.h, b.textRect.w * b.textRect.h)) {
        issues.push({code: 'text_overlap', block_id: a.id, other_id: b.id, amount: Math.round(area), message: 'Due testi si sovrappongono'});
      }
    }
    for (const img of boxes.filter(x => (x.type === 'image' || x.type === 'video') && !x.el.dataset.asset)) {
      if (img.w >= W * 0.95 && img.h >= H * 0.95) continue; // full-bleed picture under a panel: by design
      const area = overlap(a.textRect, img);
      if (area > 200 && area > 0.15 * a.textRect.w * a.textRect.h) issues.push({code: 'text_on_image', block_id: a.id, other_id: img.id, amount: Math.round(area), message: 'Il testo copre un\\'immagine'});
    }
  }
  for (const b of boxes) {
    if (b.type === 'line') continue;
    if (b.x < -2 || b.y < -2 || b.x + b.w > W + 2 || b.y + b.h > H + 2) issues.push({code: 'off_canvas', block_id: b.id, amount: 0, message: 'Oggetto fuori dalla slide'});
  }
  const used = texts.filter(t => t.textRect).reduce((sum, t) => sum + t.textRect.w * t.textRect.h, 0);
  return {issues, text_density: Math.round(100 * used / (W * H))};
}
"""


def _document(body: str, families: list[str]) -> str:
    fonts = ""
    if families:
        query = "&".join("family=" + name.replace(" ", "+") + ":ital,wght@0,400;0,700;1,400" for name in families)
        fonts = f'<link rel="stylesheet" href="https://fonts.googleapis.com/css2?{query}&display=block">'
    return ("<!doctype html><html><head><meta charset='utf-8'>"
            "<meta http-equiv=\"Content-Security-Policy\" content=\"script-src 'none'\">"
            f"{fonts}<style>html,body{{margin:0;padding:0;background:#fff}} .b{{position:absolute;box-sizing:border-box}}"
            ".pm p{margin:0} .pm ul,.pm ol{margin:0;padding-left:1.3em} .pm h1,.pm h2,.pm h3{margin:0}"
            "</style></head><body>" + body + "</body></html>")


def render_slides(slides: list[dict], width: float, height: float, *, measure: bool = True, scale: float = 1.0) -> list[dict]:
    """Render each slide: {"png": bytes, "issues": [...], "text_density": int}. Blocking: run in a thread.
    Raises RuntimeError when Chromium is not available."""
    from playwright.sync_api import sync_playwright

    from app.services.html_pdf import public_asset

    executable = shutil.which("chromium") or shutil.which("chromium-browser")
    if not executable:
        raise RuntimeError("Chromium non disponibile")
    width, height = int(max(320, min(1920, width))), int(max(240, min(1440, height)))
    if not _RENDER_SLOTS.acquire(timeout=60):
        raise RuntimeError("Renderer occupato")
    results: list[dict] = []
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=executable, args=["--disable-dev-shm-usage"])
            try:
                context = browser.new_context(viewport={"width": width, "height": height}, device_scale_factor=scale,
                                              service_workers="block")

                def resource(route):
                    request = route.request
                    if request.url.startswith("data:"):
                        route.continue_()
                        return
                    if request.resource_type not in {"stylesheet", "font", "image"}:
                        route.abort()
                        return
                    try:
                        data, mime = public_asset(request.url)
                        route.fulfill(status=200, body=data, content_type=mime, headers={"Access-Control-Allow-Origin": "*"})
                    except Exception:
                        route.abort()

                context.route("**/*", resource)
                page = context.new_page()
                page.set_default_timeout(15_000)
                families = _font_families(slides)
                for slide in slides:
                    page.set_content(_document(slide_html(slide, width, height), families), wait_until="load", timeout=20_000)
                    try:
                        page.evaluate("document.fonts.ready.then(() => true)")
                    except Exception:
                        pass
                    measured = page.evaluate(_MEASURE_JS, [width, height]) if measure else {"issues": [], "text_density": 0}
                    png = page.screenshot(clip={"x": 0, "y": 0, "width": width, "height": height}, type="png")
                    results.append({"png": png, "issues": measured.get("issues") or [], "text_density": measured.get("text_density") or 0})
            finally:
                browser.close()
    finally:
        _RENDER_SLOTS.release()
    return results


def contact_sheet(pngs: list[bytes], labels: list[str], columns: int = 2, thumb_width: int = 640) -> bytes:
    """Several slide screenshots on one JPEG, each labelled, for one vision call."""
    images = [Image.open(io.BytesIO(png)).convert("RGB") for png in pngs]
    if not images:
        return b""
    ratio = images[0].height / images[0].width
    tw, th = thumb_width, int(thumb_width * ratio)
    columns = max(1, min(columns, len(images)))
    rows = math.ceil(len(images) / columns)
    pad, label_h = 16, 26
    sheet = Image.new("RGB", (columns * (tw + pad) + pad, rows * (th + label_h + pad) + pad), "#D4D4D8")
    draw = ImageDraw.Draw(sheet)
    for index, image in enumerate(images):
        col, row = index % columns, index // columns
        x = pad + col * (tw + pad)
        y = pad + row * (th + label_h + pad)
        draw.text((x, y + 4), labels[index][:80], fill="#111827")
        sheet.paste(image.resize((tw, th), Image.Resampling.LANCZOS), (x, y + label_h))
    out = io.BytesIO()
    sheet.save(out, format="JPEG", quality=82)
    return out.getvalue()


def png_to_data_uri(png: bytes, max_width: Optional[int] = None, fmt: str = "JPEG") -> str:
    image = Image.open(io.BytesIO(png)).convert("RGB")
    if max_width and image.width > max_width:
        image = image.resize((max_width, int(image.height * max_width / image.width)), Image.Resampling.LANCZOS)
    out = io.BytesIO()
    image.save(out, format=fmt, quality=80)
    mime = "jpeg" if fmt == "JPEG" else fmt.lower()
    return f"data:image/{mime};base64," + base64.b64encode(out.getvalue()).decode("ascii")
