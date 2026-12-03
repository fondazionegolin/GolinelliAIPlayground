"""User themes for slide decks: build a full theme spec from a deck, a PowerPoint file (its own theme XML first,
the painted slides as fallback), a picture or a logo (dominant palette; the logo itself goes on the slides).

A spec is what ``presentation_themes.custom_base`` reads: colors (background, surface, primary, accent, text,
muted, border), fonts (heading, body), motif, corners, type_scale, logo + logo_ratio, layouts (preferred).
Everything here is deterministic and free (no model calls)."""
from __future__ import annotations

import colorsys
import io
import re
import uuid
import zipfile
from collections import Counter
from pathlib import Path
from typing import Optional

from PIL import Image, ImageOps

from app.services.presentation_content import derive_theme
from app.services.presentation_themes import (
    MOTIFS, contrast_ratio, custom_base, is_dark, mix, readable_on, relative_luminance, theme_from_deck,
    theme_style, to_hex,
)

UPLOAD_ROOT = Path("/app/uploads")
THEME_ASSET_DIR = UPLOAD_ROOT / "themes"
MAX_IMAGE_BYTES = 8 * 1024 * 1024
MAX_PPTX_BYTES = 40 * 1024 * 1024


def normalize_spec(raw: object, name: Optional[str] = None) -> Optional[dict]:
    """A clean, storable spec (only the known keys, validated), or None when the palette is unusable."""
    if not isinstance(raw, dict):
        return None
    base = custom_base(raw)
    if base is None:
        return None
    spec = {
        "name": (name or base["name"]).strip()[:80] or "Tema personalizzato",
        "description": base["description"],
        "colors": dict(base["colors"]),
        "fonts": dict(base["fonts"]),
        "motif": base["motif"] if base["motif"] in MOTIFS else "none",
        "large_text": bool(raw.get("large_text")),
        **theme_style(raw),
    }
    if spec["logo"] and spec["logo"].startswith("/uploads/"):
        ratio = local_image_ratio(spec["logo"])
        if ratio:
            spec["logo_ratio"] = ratio
    return spec


def local_image_ratio(url: str) -> Optional[float]:
    """Width / height of an uploaded picture (None when it is not a readable local upload)."""
    path = (UPLOAD_ROOT / url[len("/uploads/"):]).resolve()
    if not str(path).startswith(str(UPLOAD_ROOT.resolve())) or not path.is_file():
        return None
    try:
        with Image.open(path) as image:
            return round(image.width / max(1, image.height), 3)
    except Exception:
        return None


# ── From a deck ──────────────────────────────────────────────────────────────

def _most_common(counter: Counter, default):
    return counter.most_common(1)[0][0] if counter else default


def spec_from_deck(slides: list[dict], deck_theme: Optional[dict], width: float, height: float, name: str = "") -> dict:
    """«Salva come tema»: the deck's theme when it has one (with its own options), else the look its slides paint
    (majority over the slides). Preferred layouts = the layouts the deck uses most."""
    layouts = Counter(str(s.get("layout")) for s in slides if isinstance(s, dict) and s.get("layout") and s.get("layout") != "cover")
    preferred = [key for key, _ in layouts.most_common(6)]
    resolved = theme_from_deck(deck_theme) if deck_theme else None
    if resolved:
        source = resolved.get("base") or resolved
        colors = {k: resolved["colors"][k] for k in ("background", "surface", "primary", "accent", "text", "muted", "border")}
        if resolved["id"] != "custom":
            from app.services.presentation_themes import THEMES_BY_ID
            source = THEMES_BY_ID.get(resolved["id"], {})
        fonts = (source.get("fonts") if isinstance(source.get("fonts"), dict) else None) or {"heading": "Inter", "body": "Inter"}
        spec = {
            "name": name or f"{resolved.get('name') or 'Tema'} (personalizzato)",
            "colors": colors, "fonts": {"heading": fonts.get("heading"), "body": fonts.get("body")},
            "motif": resolved.get("motif") or "none", **(resolved.get("style") or {}),
            "large_text": bool(resolved.get("options", {}).get("large_text")),
        }
        if preferred:
            spec["layouts"] = preferred
        return normalize_spec(spec, name or spec["name"]) or spec

    specs = [derive_theme(s, width, height) for s in slides[:12] if isinstance(s, dict) and s.get("blocks")]
    if not specs:
        return normalize_spec({"colors": {"background": "#FFFFFF", "text": "#111827"}}, name or "Tema della presentazione")
    votes = {key: Counter(spec["colors"][key] for spec in specs) for key in ("background", "text", "primary", "accent")}
    background = _most_common(votes["background"], "#FFFFFF")
    text = readable_on(background, [_most_common(votes["text"], "#111827")])
    brand = [c for c, _ in (votes["primary"] + votes["accent"]).most_common(4) if c not in (background, text)]
    primary = brand[0] if brand else text
    accent = brand[1] if len(brand) > 1 else primary
    spec = {
        "name": name or "Tema della presentazione",
        "colors": {"background": background, "text": text, "primary": primary, "accent": accent},
        "fonts": {"heading": _most_common(Counter(s["fonts"]["heading"] for s in specs), "Inter"),
                  "body": _most_common(Counter(s["fonts"]["body"] for s in specs), "Inter")},
        "motif": "none", "layouts": preferred,
    }
    return normalize_spec(spec, spec["name"])


# ── From a PowerPoint file ──────────────────────────────────────────────────

def _xml_color(block: str) -> Optional[str]:
    match = re.search(r'<a:srgbClr val="([0-9A-Fa-f]{6})"', block) or re.search(r'<a:sysClr[^>]*lastClr="([0-9A-Fa-f]{6})"', block)
    return f"#{match.group(1).upper()}" if match else None


def pptx_theme_xml(data: bytes) -> Optional[dict]:
    """Colour scheme and fonts declared by the file's own theme (ppt/theme/theme1.xml)."""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            names = sorted(n for n in archive.namelist() if re.match(r"ppt/theme/theme\d+\.xml$", n))
            if not names:
                return None
            xml = archive.read(names[0]).decode("utf-8", "ignore")
    except (zipfile.BadZipFile, KeyError, OSError):
        return None
    colors = {}
    for key in ("dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3"):
        match = re.search(rf"<a:{key}>(.*?)</a:{key}>", xml, re.S)
        if match:
            colors[key] = _xml_color(match.group(1))
    fonts = {}
    for key, role in (("majorFont", "heading"), ("minorFont", "body")):
        match = re.search(rf'<a:{key}>\s*<a:latin typeface="([^"]{{1,60}})"', xml)
        if match and not match.group(1).startswith("+"):
            fonts[role] = match.group(1)
    name = re.search(r'<a:theme [^>]*name="([^"]{1,80})"', xml)
    return {"colors": colors, "fonts": fonts, "name": name.group(1) if name else ""}


def spec_from_pptx(data: bytes, filename: str) -> dict:
    """The slides' painted look (what the audience sees) refined with the file's declared theme colours/fonts."""
    from app.services.document_conversion import _run_libreoffice, _web_image
    from app.services.pptx_import import pptx_to_native

    declared = pptx_theme_xml(data) or {"colors": {}, "fonts": {}, "name": ""}
    painted: Optional[dict] = None
    try:
        native = pptx_to_native(data, _web_image, _run_libreoffice)
        slides = native.get("slides") or []
        width, height = (800, 600) if native.get("format") == "4:3" else (960, 540)
        painted = spec_from_deck(slides, None, width, height)
    except Exception:
        painted = None
    title = Path(filename).stem.replace("_", " ").replace("-", " ").strip()[:60] or "Tema da PowerPoint"
    colors = dict((painted or {}).get("colors") or {})
    xml = declared["colors"]
    if not colors:
        colors = {"background": xml.get("lt1") or "#FFFFFF", "text": xml.get("dk1") or "#111827"}
    background = colors.get("background") or "#FFFFFF"
    # Declared accents are the brand colours: use them when they read on the painted background.
    for role, key in (("primary", "accent1"), ("accent", "accent2")):
        candidate = xml.get(key)
        if candidate and contrast_ratio(candidate, background) >= 2.2:
            colors[role] = candidate
    fonts = {**((painted or {}).get("fonts") or {}), **declared["fonts"]}
    spec = {"name": declared["name"] or title, "colors": colors, "fonts": fonts or {"heading": "Inter", "body": "Inter"},
            "motif": "none", "layouts": (painted or {}).get("layouts") or []}
    return normalize_spec(spec, spec["name"]) or normalize_spec({"colors": {"background": "#FFFFFF", "text": "#111827"}}, title)


# ── From a picture or a logo ────────────────────────────────────────────────

def _saturation(rgb: tuple[int, int, int]) -> float:
    return colorsys.rgb_to_hls(*(c / 255 for c in rgb))[2]


def _hue(rgb: tuple[int, int, int]) -> float:
    return colorsys.rgb_to_hls(*(c / 255 for c in rgb))[0] * 360


def dominant_colors(image: Image.Image, count: int = 8) -> list[tuple[tuple[int, int, int], int]]:
    """Most frequent colours (opaque pixels only), most frequent first."""
    rgba = image.convert("RGBA")
    rgba.thumbnail((160, 160))
    pixels = [p[:3] for p in rgba.getdata() if p[3] >= 200]
    if not pixels:
        return []
    flat = Image.new("RGB", (len(pixels), 1))
    flat.putdata(pixels)
    quantized = flat.quantize(colors=count, method=Image.Quantize.MEDIANCUT)
    palette = quantized.getpalette() or []
    counts = sorted(quantized.getcolors() or [], reverse=True)
    return [((palette[i * 3], palette[i * 3 + 1], palette[i * 3 + 2]), n) for n, i in counts]


def _crop_logo(image: Image.Image) -> Image.Image:
    """Trim transparent (or flat white) margins so the logo's box is the logo."""
    rgba = image.convert("RGBA")
    box = rgba.getchannel("A").getbbox()
    if box and box != (0, 0, rgba.width, rgba.height):
        return rgba.crop(box)
    inverted = ImageOps.invert(rgba.convert("RGB"))
    box = inverted.point(lambda v: 255 if v > 18 else 0).getbbox()
    return rgba.crop(box) if box else rgba


def save_logo(image: Image.Image) -> tuple[str, float]:
    THEME_ASSET_DIR.mkdir(parents=True, exist_ok=True)
    logo = _crop_logo(image)
    logo.thumbnail((900, 900))
    path = THEME_ASSET_DIR / f"{uuid.uuid4()}.png"
    logo.save(path, format="PNG", optimize=True)
    return f"/uploads/themes/{path.name}", round(logo.width / max(1, logo.height), 3)


def spec_from_image(data: bytes, filename: str, *, as_logo: bool) -> dict:
    """Palette of a picture (a moodboard, a slide screenshot, a poster) or of a logo. A logo also goes on the slides
    (top-right corner) and keeps a light background; a picture lends its overall brightness to the background."""
    if len(data) > MAX_IMAGE_BYTES:
        raise ValueError("L'immagine supera 8 MB.")
    try:
        image = Image.open(io.BytesIO(data))
        image.load()
        image = ImageOps.exif_transpose(image)
    except Exception as exc:
        raise ValueError("Non riesco a leggere l'immagine: usa PNG, JPG o WebP.") from exc
    colors = dominant_colors(_crop_logo(image) if as_logo else image)
    if not colors:
        raise ValueError("L'immagine non ha colori leggibili.")
    total = sum(n for _, n in colors)
    vivid = [rgb for rgb, n in colors if _saturation(rgb) >= 0.28 and 0.08 <= relative_luminance(to_hex(rgb)) <= 0.8]
    darks = [rgb for rgb, _ in colors if relative_luminance(to_hex(rgb)) < 0.06]
    primary = to_hex(vivid[0]) if vivid else to_hex(min((rgb for rgb, _ in colors), key=lambda c: relative_luminance(to_hex(c))))
    accent = next((to_hex(rgb) for rgb in vivid[1:] if abs(_hue(rgb) - _hue(vivid[0])) % 360 >= 28), None)
    accent = accent or mix(primary, "#FFFFFF", 0.35)

    if as_logo:
        background = "#FFFFFF"
    else:
        average = sum(relative_luminance(to_hex(rgb)) * n for rgb, n in colors) / max(1, total)
        background = mix("#0B1020", primary, 0.18) if average < 0.18 else mix("#FFFFFF", primary, 0.05)
    text = to_hex(darks[0]) if darks and not is_dark(background) else ("#F8FAFC" if is_dark(background) else mix("#0F172A", primary, 0.12))
    text = readable_on(background, [text])
    stem = Path(filename).stem.replace("_", " ").replace("-", " ").strip()[:50]
    spec = {
        "name": f"{stem or 'Tema'}" + (" (logo)" if as_logo else ""),
        "colors": {"background": background, "text": text, "primary": primary, "accent": accent},
        "fonts": {"heading": "Plus Jakarta Sans", "body": "Inter"},
        "motif": "bar" if as_logo else "underline", "corners": "soft",
    }
    if as_logo:
        spec["logo"], spec["logo_ratio"] = save_logo(image)
    normalized = normalize_spec(spec, spec["name"])
    if normalized is None:
        raise ValueError("Non riesco a ricavare una palette leggibile da questa immagine.")
    return normalized


def spec_from_file(data: bytes, filename: str, kind: str) -> dict:
    ext = Path(filename or "").suffix.lower()
    if kind == "pptx" or ext in {".pptx", ".potx"}:
        if len(data) > MAX_PPTX_BYTES:
            raise ValueError("Il file supera 40 MB.")
        if not zipfile.is_zipfile(io.BytesIO(data)):
            raise ValueError("Il file non è un PowerPoint (.pptx) valido.")
        return spec_from_pptx(data, filename)
    return spec_from_image(data, filename, as_logo=kind == "logo")

