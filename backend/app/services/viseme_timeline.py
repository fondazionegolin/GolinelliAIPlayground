"""Mouth shapes (visemes) from the per-character timings ElevenLabs returns with the audio.

Italian and English spelling is close enough to the sounds for a letter-level mapping to look right on a stylised
mascot. Output segments are `[start, end, code]` in seconds; the frontend maps each code to jaw opening / lip rounding.
"""
from __future__ import annotations

import unicodedata

VOWELS = {"a": "A", "e": "E", "i": "I", "o": "O", "u": "U", "y": "I", "w": "U"}
CLOSED = set("mbp")
TEETH = set("fv")
SILENT = set("h")
MAX_SEGMENTS = 4000


def _code(char: str) -> str:
    base = unicodedata.normalize("NFD", char.lower())[:1]
    if base in VOWELS:
        return VOWELS[base]
    if base in CLOSED:
        return "M"
    if base in TEETH:
        return "F"
    if base.isalpha() and base not in SILENT:
        return "C"
    return "X"  # space, punctuation, digits, silent letters: neutral/rest


def timeline(alignment: dict | None) -> list[list]:
    """`alignment` = {"characters": [...], "character_start_times_seconds": [...], "character_end_times_seconds": [...]}."""
    if not alignment:
        return []
    chars = alignment.get("characters") or []
    starts = alignment.get("character_start_times_seconds") or []
    ends = alignment.get("character_end_times_seconds") or []
    segments: list[list] = []
    for char, start, end in zip(chars, starts, ends):
        if not isinstance(char, str) or not isinstance(start, (int, float)) or not isinstance(end, (int, float)):
            continue
        code = _code(char)
        if segments and segments[-1][2] == code and start - segments[-1][1] < .02:
            segments[-1][1] = round(float(end), 3)
        else:
            segments.append([round(float(start), 3), round(float(end), 3), code])
    return segments[:MAX_SEGMENTS]
