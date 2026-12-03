"""Small deterministic slide assets: functional line icons and a subtle paper grain.

Embedded PNGs work in the editor, Office and Google without external font/icon dependencies.
Icons are drawn from geometric primitives, never emoji or decorative AI illustrations.
"""
import base64
import io
import random
from functools import lru_cache

from PIL import Image, ImageDraw, ImageFilter

ICON_NAMES = ("book", "leaf", "flask", "lightbulb", "people", "target", "clock", "chart", "globe", "shield", "search", "code",
              "check", "question", "star", "heart", "gear", "calendar", "chat", "pencil", "warning", "flag", "atom", "rocket",
              "puzzle", "map", "music", "camera", "home", "sun", "brain", "hand")
_KEYWORDS = {
    "leaf": ("natura", "piant", "ambient", "clima", "ecolog", "energia", "sostenib", "fotosint"),
    "flask": ("scienz", "chimic", "esperiment", "laborator", "acqua", "ricerca"),
    "book": ("lettur", "libr", "stori", "impar", "formaz", "studio", "educaz"),
    "people": ("person", "grupp", "collabor", "societ", "comunit", "squadra"),
    "target": ("obiettiv", "scopo", "risultat", "strateg"),
    "clock": ("tempo", "durata", "fasi", "scadenz", "pianific"),
    "chart": ("dati", "crescit", "misur", "analisi", "statist", "econom"),
    "globe": ("mondo", "global", "terra", "geograf", "paes"),
    "shield": ("sicurezz", "protez", "diritt", "privacy", "etica"),
    "search": ("osserv", "esplor", "indag", "verific", "domand"),
    "code": ("codic", "program", "digital", "tecnolog", "algorit"),
    "lightbulb": ("idea", "creativ", "innov", "soluz", "luce"),
    "check": ("verifica", "corrett", "complet", "fatto", "requisit", "criteri"),
    "question": ("domand", "perché", "dubbi", "quesit", "chiediti"),
    "star": ("eccellen", "qualità", "punto di forza", "valore", "migliore"),
    "heart": ("salute", "cuore", "emozion", "benessere", "cura"),
    "gear": ("meccan", "process", "funzion", "sistema", "ingegner", "strument"),
    "calendar": ("calendar", "data", "giorn", "settiman", "mese", "anno", "agenda"),
    "chat": ("dialog", "discuss", "comunic", "confront", "convers", "linguagg"),
    "pencil": ("scriv", "esercit", "compit", "attività", "redig", "disegn"),
    "warning": ("rischi", "attenzion", "pericol", "errore", "limit"),
    "flag": ("traguard", "tappa", "milestone", "partenza", "arrivo"),
    "atom": ("atom", "fisic", "molecol", "particell", "energia nucleare"),
    "rocket": ("lancio", "spazio", "avvio", "accelera", "progett"),
    "puzzle": ("collega", "insieme", "integra", "pezz", "combina"),
    "map": ("mappa", "territor", "luogo", "percors", "viaggio"),
    "music": ("music", "suono", "canzon", "ritmo", "melodi"),
    "camera": ("foto", "immagin", "osservazione visiva", "video"),
    "home": ("casa", "famigli", "abitazion", "quotidian"),
    "sun": ("sole", "estate", "luce solare", "clima", "giorno"),
    "brain": ("mente", "pensier", "cervell", "memoria", "cognit", "apprendiment"),
    "hand": ("pratic", "manual", "fare", "aiut", "partecip"),
}


def icon_for(text: str, requested: str = "") -> str:
    if requested in ICON_NAMES:
        return requested
    lowered = text.lower()
    return next((key for key, words in _KEYWORDS.items() if any(word in lowered for word in words)), "lightbulb")


def _data_uri(image: Image.Image) -> str:
    output = io.BytesIO()
    image.save(output, format="PNG", optimize=True)
    return "data:image/png;base64," + base64.b64encode(output.getvalue()).decode("ascii")


@lru_cache(maxsize=256)
def icon_image(name: str, color: str) -> str:
    image = Image.new("RGBA", (192, 192))
    d = ImageDraw.Draw(image)
    # Coordinates use a 48-unit grid, rendered at 4x for clean edges.
    def line(points, width=2):
        d.line([(round(x * 4), round(y * 4)) for x, y in points], fill=color, width=round(width * 4), joint="curve")
    def oval(box):
        d.ellipse(tuple(round(v * 4) for v in box), outline=color, width=8)
    def rect(box):
        d.rounded_rectangle(tuple(round(v * 4) for v in box), radius=8, outline=color, width=8)
    if name == "book":
        line([(24, 12), (15, 9), (5, 11), (5, 37), (15, 35), (24, 38), (33, 35), (43, 37), (43, 11), (33, 9), (24, 12), (24, 38)])
        line([(10, 17), (18, 18)]); line([(30, 18), (38, 17)])
    elif name == "leaf":
        d.arc((24, 16, 176, 164), 0, 270, fill=color, width=8)
        line([(44, 5), (42, 29), (30, 40), (15, 39), (8, 31), (10, 19), (22, 10), (44, 5)])
        line([(6, 43), (33, 17)]); line([(17, 33), (17, 22)]); line([(24, 26), (35, 26)])
    elif name == "flask":
        line([(16, 5), (32, 5)]); line([(19, 5), (19, 19), (8, 38), (10, 43), (38, 43), (40, 38), (29, 19), (29, 5)])
        line([(14, 29), (34, 29)]); oval((22, 33, 25, 36))
    elif name == "people":
        oval((17, 5, 31, 19)); oval((3, 13, 13, 23)); oval((35, 13, 45, 23))
        d.arc((48, 96, 144, 200), 180, 360, fill=color, width=8)
        line([(12, 38), (12, 43), (36, 43), (36, 38)])
        d.arc((0, 108, 64, 180), 180, 300, fill=color, width=8)
        d.arc((128, 108, 192, 180), 240, 360, fill=color, width=8)
    elif name == "target":
        oval((5, 5, 43, 43)); oval((13, 13, 35, 35)); oval((21, 21, 27, 27))
        line([(24, 24), (42, 6)]); line([(33, 6), (42, 6), (42, 15)])
    elif name == "clock":
        oval((5, 5, 43, 43)); line([(24, 12), (24, 25), (33, 30)])
    elif name == "chart":
        line([(6, 6), (6, 42), (44, 42)]); line([(14, 36), (14, 26)]); line([(24, 36), (24, 20)]); line([(34, 36), (34, 10)])
        line([(12, 21), (23, 14), (32, 16), (42, 5)])
    elif name == "globe":
        oval((4, 4, 44, 44)); oval((15, 4, 33, 44)); line([(4, 24), (44, 24)]); line([(8, 12), (40, 12)]); line([(8, 36), (40, 36)])
    elif name == "shield":
        line([(24, 4), (42, 11), (40, 29), (34, 38), (24, 44), (14, 38), (8, 29), (6, 11), (24, 4)])
        line([(15, 24), (21, 30), (33, 17)])
    elif name == "search":
        oval((5, 5, 33, 33)); line([(29, 29), (43, 43)], 3)
    elif name == "code":
        line([(16, 12), (5, 24), (16, 36)]); line([(32, 12), (43, 24), (32, 36)]); line([(28, 7), (20, 41)])
    elif name == "check":
        oval((4, 4, 44, 44)); line([(14, 25), (21, 32), (34, 17)], 3)
    elif name == "question":
        oval((4, 4, 44, 44)); d.arc((68, 44, 124, 104), 200, 90, fill=color, width=8)
        line([(24, 26), (24, 31)]); oval((22.5, 35, 25.5, 38))
    elif name == "star":
        line([(24, 4), (30, 17), (44, 18), (33, 27), (37, 42), (24, 34), (11, 42), (15, 27), (4, 18), (18, 17), (24, 4)])
    elif name == "heart":
        line([(24, 42), (8, 26), (5, 17), (8, 9), (16, 6), (24, 13), (32, 6), (40, 9), (43, 17), (40, 26), (24, 42)])
    elif name == "gear":
        oval((15, 15, 33, 33)); oval((9, 9, 39, 39))
        for x0, y0, x1, y1 in ((24, 3, 24, 9), (24, 39, 24, 45), (3, 24, 9, 24), (39, 24, 45, 24),
                               (9, 9, 13, 13), (35, 35, 39, 39), (39, 9, 35, 13), (9, 39, 13, 35)):
            line([(x0, y0), (x1, y1)], 3)
    elif name == "calendar":
        rect((5, 9, 43, 43)); line([(5, 18), (43, 18)]); line([(15, 4), (15, 13)]); line([(33, 4), (33, 13)])
        for cx in (14, 24, 34):
            oval((cx - 1.5, 26, cx + 1.5, 29)); oval((cx - 1.5, 34, cx + 1.5, 37))
    elif name == "chat":
        rect((4, 6, 34, 28)); line([(12, 28), (10, 36), (20, 28)]); rect((20, 20, 44, 38)); line([(36, 38), (39, 44), (32, 38)])
    elif name == "pencil":
        line([(8, 40), (10, 31), (33, 8), (40, 15), (17, 38), (8, 40)]); line([(29, 12), (36, 19)])
    elif name == "warning":
        line([(24, 5), (44, 41), (4, 41), (24, 5)]); line([(24, 17), (24, 29)], 3); oval((22.5, 33, 25.5, 36))
    elif name == "flag":
        line([(9, 44), (9, 5)]); line([(9, 7), (39, 7), (32, 15), (39, 23), (9, 23)])
    elif name == "atom":
        oval((21, 21, 27, 27)); d.ellipse((16, 56, 176, 136), outline=color, width=7)
        rotated = Image.new("RGBA", (192, 192)); rd = ImageDraw.Draw(rotated)
        rd.ellipse((16, 56, 176, 136), outline=color, width=7)
        image.alpha_composite(rotated.rotate(60, resample=Image.Resampling.BICUBIC))
        image.alpha_composite(rotated.rotate(-60, resample=Image.Resampling.BICUBIC))
    elif name == "rocket":
        line([(24, 3), (32, 14), (32, 32), (16, 32), (16, 14), (24, 3)]); oval((20, 14, 28, 22))
        line([(16, 24), (8, 32), (8, 38), (16, 34)]); line([(32, 24), (40, 32), (40, 38), (32, 34)]); line([(20, 37), (24, 45), (28, 37)])
    elif name == "puzzle":
        line([(6, 14), (18, 14), (18, 10), (22, 6), (26, 10), (26, 14), (38, 14), (38, 26), (42, 26), (44, 30), (42, 34),
              (38, 34), (38, 44), (6, 44), (6, 14)])
    elif name == "map":
        line([(4, 10), (16, 5), (32, 10), (44, 5), (44, 38), (32, 43), (16, 38), (4, 43), (4, 10)]); line([(16, 5), (16, 38)]); line([(32, 10), (32, 43)])
    elif name == "music":
        line([(18, 36), (18, 8), (40, 4), (40, 32)]); oval((8, 32, 18, 42)); oval((30, 28, 40, 38)); line([(18, 15), (40, 11)])
    elif name == "camera":
        rect((4, 13, 44, 41)); line([(15, 13), (19, 7), (29, 7), (33, 13)]); oval((15, 18, 33, 36))
    elif name == "home":
        line([(4, 22), (24, 5), (44, 22)]); line([(9, 18), (9, 43), (39, 43), (39, 18)]); line([(19, 43), (19, 30), (29, 30), (29, 43)])
    elif name == "sun":
        oval((14, 14, 34, 34))
        for x0, y0, x1, y1 in ((24, 2, 24, 8), (24, 40, 24, 46), (2, 24, 8, 24), (40, 24, 46, 24),
                               (8, 8, 12, 12), (36, 36, 40, 40), (40, 8, 36, 12), (8, 40, 12, 36)):
            line([(x0, y0), (x1, y1)])
    elif name == "brain":
        d.arc((16, 24, 100, 120), 90, 300, fill=color, width=8); d.arc((24, 88, 100, 176), 60, 270, fill=color, width=8)
        d.arc((92, 24, 176, 120), 240, 90, fill=color, width=8); d.arc((92, 88, 168, 176), 270, 120, fill=color, width=8)
        line([(24, 8), (24, 42)])
    elif name == "hand":
        line([(12, 26), (12, 12), (16, 10), (18, 12), (18, 24)]); line([(18, 22), (18, 7), (22, 5), (25, 7), (25, 22)])
        line([(25, 22), (25, 9), (29, 7), (32, 9), (32, 24)]); line([(32, 22), (32, 14), (36, 12), (39, 14), (39, 30), (34, 42), (16, 42), (6, 30), (8, 26), (12, 28)])
    else:
        oval((11, 4, 37, 30)); line([(16, 28), (18, 35), (30, 35), (32, 28)])
        line([(18, 40), (30, 40)]); line([(21, 44), (27, 44)])
    return _data_uri(image.resize((96, 96), Image.Resampling.LANCZOS))


@lru_cache(maxsize=1)
def paper_image() -> str:
    rng = random.Random(1729)
    image = Image.new("RGB", (480, 270))
    image.putdata([(max(0, min(255, 247 + n)), max(0, min(255, 241 + n)), max(0, min(255, 229 + n)))
                   for n in (rng.choice((-3, -2, -1, 0, 0, 1, 2, 3)) for _ in range(480 * 270))])
    return _data_uri(image.filter(ImageFilter.GaussianBlur(0.25)))


SHAPE_NAMES = ("chevron", "chevron_first", "arrow_right", "arrow_down", "triangle", "check_circle")


@lru_cache(maxsize=512)
def shape_image(name: str, color: str, width: int, height: int) -> str:
    """Filled decorative-but-functional shapes the editor has no native block for (process chevrons, arrows,
    pyramid tip), drawn at the block's own aspect ratio so they never look stretched."""
    width, height = max(8, min(int(width), 1600)), max(8, min(int(height), 1000))
    scale = 3
    W, H = width * scale, height * scale
    image = Image.new("RGBA", (W, H))
    d = ImageDraw.Draw(image)
    notch = min(W * 0.22, H * 0.5)
    if name == "chevron_first":
        d.polygon([(0, 0), (W - notch, 0), (W, H / 2), (W - notch, H), (0, H)], fill=color)
    elif name == "chevron":
        d.polygon([(0, 0), (W - notch, 0), (W, H / 2), (W - notch, H), (0, H), (notch, H / 2)], fill=color)
    elif name == "arrow_right":
        shaft = H * 0.3
        head = min(W * 0.45, H)
        d.polygon([(0, H / 2 - shaft / 2), (W - head, H / 2 - shaft / 2), (W - head, 0), (W, H / 2), (W - head, H),
                   (W - head, H / 2 + shaft / 2), (0, H / 2 + shaft / 2)], fill=color)
    elif name == "arrow_down":
        shaft = W * 0.3
        head = min(H * 0.45, W)
        d.polygon([(W / 2 - shaft / 2, 0), (W / 2 + shaft / 2, 0), (W / 2 + shaft / 2, H - head), (W, H - head), (W / 2, H),
                   (0, H - head), (W / 2 - shaft / 2, H - head)], fill=color)
    elif name == "triangle":
        d.polygon([(W / 2, 0), (W, H), (0, H)], fill=color)
    elif name == "check_circle":
        d.ellipse((0, 0, W - 1, H - 1), fill=color)
        d.line([(W * 0.28, H * 0.52), (W * 0.44, H * 0.68), (W * 0.74, H * 0.34)], fill="#FFFFFF", width=max(2, int(W * 0.1)), joint="curve")
    else:
        d.rectangle((0, 0, W, H), fill=color)
    return _data_uri(image.resize((width * 2, height * 2), Image.Resampling.LANCZOS))
