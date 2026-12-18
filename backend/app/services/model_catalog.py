"""LLM model catalogue: discovery of new models, official price checks, runtime price overrides.

Discovery uses each provider's authenticated ``/models`` endpoint (reliable). Prices have no API, so they are read
from the official pricing pages on a best-effort basis; whatever the parsers find is stored as a *proposal* that an
admin applies explicitly - billing never changes silently. A provider whose page cannot be parsed is reported, not guessed.
"""
from __future__ import annotations

import asyncio
import html as htmllib
import logging
import re
from datetime import datetime, timezone
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import AsyncSessionLocal
from app.core.pricing import PRICING_CATALOG, usd
from app.models.ai_model import AIModel, AIModelScan
from app.services import openrouter

logger = logging.getLogger(__name__)

PRICING_URLS = {
    "anthropic": "https://platform.claude.com/docs/en/about-claude/pricing",
    "openai": "https://developers.openai.com/api/docs/pricing",
    "deepseek": "https://api-docs.deepseek.com/quick_start/pricing",
    "openrouter": "https://openrouter.ai/models",
    "gemini": "https://ai.google.dev/gemini-api/docs/pricing",
    "ollama": "https://ollama.com/library",
    "elevenlabs": "https://elevenlabs.io/pricing/api",
    "runware": "https://runware.ai/audio-generation-api",
}
BROWSER_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36"
PRICE_EPSILON = 0.0005
SCAN_INTERVAL_SECONDS = 24 * 3600
OPENAI_CHAT_PREFIXES = ("gpt-", "o1", "o3", "o4", "chatgpt-")

# Official list prices read on 2026-10-07 (USD per 1M tokens): (provider, id, name, input, output, cached input, context).
# DeepSeek prices are the PEAK rate (off-peak is half) so budgets are never underestimated.
SEED: list[tuple[str, str, str, float, float, float | None, int | None]] = [
    ("anthropic", "claude-fable-5-1", "Claude Fable 5.1", 10, 50, 0.25, None),
    ("anthropic", "claude-fable-5", "Claude Fable 5", 10, 50, 1, None),
    ("anthropic", "claude-opus-5-5", "Claude Opus 5.5", 4, 20, 0.20, None),
    ("anthropic", "claude-opus-5", "Claude Opus 5", 5, 25, 0.50, None),
    ("anthropic", "claude-opus-4-8", "Claude Opus 4.8", 5, 25, 0.50, None),
    ("anthropic", "claude-opus-4-7", "Claude Opus 4.7", 5, 25, 0.50, None),
    ("anthropic", "claude-opus-4-6", "Claude Opus 4.6", 5, 25, 0.50, 1_000_000),
    ("anthropic", "claude-opus-4-5", "Claude Opus 4.5", 5, 25, 0.50, None),
    ("anthropic", "claude-sonnet-5-5", "Claude Sonnet 5.5", 2, 10, 0.20, None),
    ("anthropic", "claude-sonnet-5", "Claude Sonnet 5", 2, 10, 0.20, None),
    ("anthropic", "claude-sonnet-4-6", "Claude Sonnet 4.6", 3, 15, 0.30, 1_000_000),
    ("anthropic", "claude-sonnet-4-5", "Claude Sonnet 4.5", 3, 15, 0.30, None),
    ("anthropic", "claude-haiku-4-5-20251001", "Claude Haiku 4.5", 1, 5, 0.10, None),
    ("openai", "gpt-6-astra", "GPT-6 Astra", 10, 50, 1, None),
    ("openai", "gpt-6.1-sol", "GPT-6.1 Sol", 2, 10, 0.1, None),
    ("openai", "gpt-6-sol", "GPT-6 Sol", 2, 10, 0.2, None),
    ("openai", "gpt-6-luna", "GPT-6 Luna", 0.1, 0.5, 0.01, None),
    ("openai", "gpt-5.6-sol", "GPT-5.6 Sol", 4, 20, 0.4, 1_050_000),
    ("openai", "gpt-5.6-terra", "GPT-5.6 Terra", 2, 12, 0.2, 1_050_000),
    ("openai", "gpt-5.6-luna", "GPT-5.6 Luna", 0.2, 1.2, 0.02, 1_050_000),
    ("openai", "gpt-5.5", "GPT-5.5", 5, 30, 0.5, None),
    ("openai", "gpt-5.4", "GPT-5.4", 2.5, 15, 0.25, None),
    ("openai", "gpt-5.4-mini", "GPT-5.4 mini", 0.75, 4.5, 0.075, None),
    ("openai", "gpt-5.4-nano", "GPT-5.4 nano", 0.2, 1.25, 0.02, None),
    ("openai", "gpt-5.2", "GPT-5.2", 1.75, 14, 0.175, None),
    ("openai", "gpt-5.1", "GPT-5.1", 1.25, 10, 0.125, None),
    ("openai", "gpt-5", "GPT-5", 1.25, 10, 0.125, None),
    ("openai", "gpt-5-mini", "GPT-5 mini", 0.25, 2, 0.025, None),
    ("openai", "gpt-5-nano", "GPT-5 nano", 0.05, 0.4, 0.005, None),
    ("openai", "gpt-4.1", "GPT-4.1", 2, 8, 0.5, None),
    ("openai", "gpt-4.1-mini", "GPT-4.1 mini", 0.4, 1.6, 0.1, None),
    ("openai", "gpt-4.1-nano", "GPT-4.1 nano", 0.1, 0.4, 0.025, None),
    ("openai", "gpt-4o", "GPT-4o", 2.5, 10, 1.25, None),
    ("openai", "gpt-4o-mini", "GPT-4o mini", 0.15, 0.6, 0.075, None),
    ("openai", "o3", "o3", 2, 8, 0.5, None),
    ("openai", "o4-mini", "o4-mini", 1.1, 4.4, 0.275, None),
    ("deepseek", "deepseek-flash", "DeepSeek V4.1 Flash", 0.30, 1.20, 0.006, 1_000_000),
    ("deepseek", "deepseek-v4-flash", "DeepSeek V4 Flash (alias legacy → Flash)", 0.30, 1.20, 0.006, 1_000_000),
    ("deepseek", "deepseek-v4-pro", "DeepSeek V4 Pro", 1.32, 3.96, 0.044, 1_000_000),
]
# Non-text models: (provider, id, name, kind, USD per image or None, price note). Prices read from the OpenAI listing on 2026-10-07;
# per-image figures are the platform's historical estimates for a standard 1024px request.
SEED_OTHER: list[tuple[str, str, str, str, float | None, str]] = [
    ("openai", "gpt-image-2-2026-04-21", "GPT Image 2 (snapshot 2026-04-21)", "image", 0.020, "≈ $0.02 per immagine 1024px (stima)"),
    ("openai", "gpt-image-2", "GPT Image 2", "image", 0.020, "≈ $0.02 per immagine 1024px (stima)"),
    ("openai", "gpt-image-1.5", "GPT Image 1.5", "image", 0.034, "≈ $0.034 per immagine 1024px (stima)"),
    ("openai", "gpt-image-1", "GPT Image 1", "image", 0.040, "≈ $0.04 per immagine 1024px (stima)"),
    ("openai", "dall-e-3", "DALL·E 3", "image", 0.040, "≈ $0.04 per immagine 1024px"),
    ("openai", "gpt-realtime-2.1", "GPT Realtime 2.1", "realtime", None, "Audio $32 in / $64 out · testo $4 / $24 per 1M token"),
    ("openai", "gpt-realtime-2.1-mini", "GPT Realtime 2.1 mini", "realtime", None, "Audio $10 in / $20 out · testo $0.60 / $2.40 per 1M token"),
    ("openai", "gpt-realtime-2", "GPT Realtime 2", "realtime", None, "Audio $32 in / $64 out per 1M token"),
    ("openai", "gpt-realtime-mini", "GPT Realtime mini", "realtime", None, "vedi listino"),
    ("openai", "gpt-4o-mini-transcribe", "GPT-4o mini Transcribe", "transcribe", None, "≈ $0.003 al minuto"),
    ("openai", "gpt-4o-transcribe", "GPT-4o Transcribe", "transcribe", None, "vedi listino"),
    ("openai", "whisper-1", "Whisper", "transcribe", None, "≈ $0.006 al minuto"),
    ("openai", "gpt-live-transcribe", "GPT Live Transcribe", "transcribe", None, "≈ $0.017 al minuto"),
    ("elevenlabs", "eleven_multilingual_v2", "Eleven Multilingual v2", "tts", None, "≈ $0.08 per 1.000 caratteri"),
    ("elevenlabs", "eleven_v3", "Eleven v3", "tts", None, "≈ $0.08 per 1.000 caratteri"),
    ("elevenlabs", "eleven_flash_v2_5", "Eleven Flash v2.5", "tts", None, "≈ $0.04 per 1.000 caratteri"),
    ("elevenlabs", "eleven_turbo_v2_5", "Eleven Turbo v2.5", "tts", None, "≈ $0.04 per 1.000 caratteri"),
    ("elevenlabs", "scribe_v2", "Scribe v2", "transcribe", None, "Tariffa di trascrizione Audio Lab"),
    ("elevenlabs", "scribe_v3", "Scribe v3", "transcribe", None, "Tariffa di trascrizione Audio Lab"),
]
# ── image generators: price per image and blind-test strength ────────────────
# Elo of the Artificial Analysis text-to-image arena (AA-Image-T2I v2.1, read 2026-11-09). The platform compares every image
# model to GPT Image 2.5 Sunburst (max): `quality_score` = % of head-to-head votes the model would win against it
# (50 = as good, <50 worse). Prices: USD per ~1 MP image at the 1K tier, from the OpenRouter listing of 2026-11-09;
# token-billed models are converted with the tokens per 1K image measured by Artificial Analysis. OpenAI models are
# priced at max quality (the setting their Elo was measured at). Admin edits are never overwritten.
IMAGE_REFERENCE = ("GPT Image 2.5 Sunburst (max)", 1227)
IMAGE_BENCH_SOURCE = "Artificial Analysis T2I v2.1, Elo {elo} (letto 2026-11-09)"
# (provider, model id, display name, Elo or None, USD per image)
IMAGE_MODELS: list[tuple[str, str, str, int | None, float]] = [
    ("openrouter", "openai/gpt-image-2.6-sunburst", "GPT Image 2.6 Sunburst (OpenRouter)", 1259, 0.211),
    ("openrouter", "openai/gpt-image-2.6-flare", "GPT Image 2.6 Flare (OpenRouter)", 1228, 0.211),
    ("openrouter", "openai/gpt-image-2.5-sunburst", "GPT Image 2.5 Sunburst (OpenRouter)", 1227, 0.211),
    ("openrouter", "openai/gpt-image-2.5-flare", "GPT Image 2.5 Flare (OpenRouter)", 1208, 0.211),
    ("openrouter", "openai/gpt-image-2", "GPT Image 2 (OpenRouter)", 1188, 0.211),
    ("openrouter", "google/gemini-nano-banana-2.1", "Nano Banana 2.1", 1176, 0.0336),
    ("openrouter", "microsoft/mai-image-2.6", "MAI-Image-2.6", 1168, 0.0389),
    ("openrouter", "x-ai/grok-imagine-image-2.0", "Grok Imagine Image 2.0", 1166, 0.06),
    ("openrouter", "google/gemini-3.1-flash-image", "Nano Banana 2 (Gemini 3.1 Flash Image)", 1142, 0.074),
    ("openrouter", "google/gemini-3.1-flash-image-preview", "Nano Banana 2 preview", 1142, 0.067),
    ("openrouter", "microsoft/mai-image-2.6-flash", "MAI-Image-2.6 Flash", 1122, 0.0195),
    ("openrouter", "microsoft/mai-image-2.5", "MAI-Image-2.5", 1120, 0.0481),
    ("openrouter", "google/gemini-3-pro-image", "Nano Banana Pro (Gemini 3 Pro Image)", 1119, 0.134),
    ("openrouter", "google/gemini-3-pro-image-preview", "Nano Banana Pro preview", 1119, 0.067),
    ("openrouter", "black-forest-labs/flux-3-image", "FLUX 3 Image", 1117, 0.048),
    ("openrouter", "microsoft/mai-image-2.5-pro", "MAI-Image-2.5 Pro", 1116, 0.1085),
    ("openrouter", "google/gemini-3.1-flash-lite-image", "Nano Banana 2 Lite", 1109, 0.0336),
    ("openrouter", "bytedance-seed/seedream-5-0-pro", "Seedream 5.0 Pro", 1101, 0.045),
    ("openrouter", "qwen/qwen-image-3-pro", "Qwen-Image 3.0 Pro", 1095, 0.04),
    ("openrouter", "qwen/qwen-image-3", "Qwen-Image 3.0", 1073, 0.03),
    ("openrouter", "qwen/qwen-image-2.1-pro", "Qwen-Image 2.1 Pro", 1058, 0.046),
    ("openrouter", "black-forest-labs/flux-3-image-klein", "FLUX 3 Image Klein", 1043, 0.009),
    ("openrouter", "krea/krea-2-large", "Krea 2 Large", 1035, 0.06),
    ("openrouter", "bytedance-seed/seedream-4.5", "Seedream 4.5", 1030, 0.04),
    ("openrouter", "black-forest-labs/flux.2-flex", "FLUX.2 [flex]", 1028, 0.063),
    ("openrouter", "recraft/recraft-v4.1-utility", "Recraft V4.1 Utility", 1028, 0.035),
    ("openrouter", "qwen/qwen-image-2.1-turbo", "Qwen-Image 2.1 Turbo", 1027, 0.0184),
    ("openrouter", "black-forest-labs/flux.2-max", "FLUX.2 [max]", 1021, 0.073),
    ("openrouter", "krea/krea-2-medium-turbo", "Krea 2 Medium Turbo", 1020, 0.015),
    ("openrouter", "bytedance-seed/seedream-5-0-lite", "Seedream 5.0 Lite (2K)", 1019, 0.035),
    ("openrouter", "recraft/recraft-v4.1-utility-pro", "Recraft V4.1 Utility Pro", 1018, 0.21),
    ("openrouter", "krea/krea-2-medium", "Krea 2 Medium", 1014, 0.03),
    ("openrouter", "openai/gpt-image-1", "GPT Image 1 (OpenRouter)", 1014, 0.167),
    ("openrouter", "black-forest-labs/flux.2-pro", "FLUX.2 [pro]", 1003, 0.031),
    ("openrouter", "google/gemini-2.5-flash-image", "Nano Banana (Gemini 2.5 Flash Image)", 986, 0.0387),
    ("openrouter", "tencent/hy-image-v3.5-preview", "HunyuanImage 3.5 preview", 974, 0.024),
    ("openrouter", "recraft/recraft-v4.1-flash", "Recraft V4.1 Flash", 951, 0.007),
    ("openrouter", "openai/gpt-image-1-mini", "GPT Image 1 Mini (OpenRouter)", 937, 0.011),
    ("openrouter", "black-forest-labs/flux.2-klein-4b", "FLUX.2 [klein] 4B", 840, 0.015),
    # Not in the arena: priced, strength unknown.
    ("openrouter", "bytedance-seed/seedream-5-0-flash", "Seedream 5.0 Flash", None, 0.018),
    ("openrouter", "recraft/recraft-v4.1", "Recraft V4.1", None, 0.035),
    ("openrouter", "recraft/recraft-v4.1-pro", "Recraft V4.1 Pro", None, 0.21),
    ("openrouter", "recraft/recraft-v4.1-vector", "Recraft V4.1 Vector (SVG)", None, 0.08),
    ("openrouter", "sourceful/riverflow-v2.5-fast", "Riverflow 2.5 Fast", None, 0.019),
    ("openrouter", "sourceful/riverflow-v2.6-pro", "Riverflow 2.6 Pro", None, 0.13),
    ("openrouter", "krea/k3-edit", "Krea K3 Edit", None, 0.03),
    # Direct OpenAI ids (same models, billed by OpenAI).
    ("openai", "gpt-image-2.6-sunburst", "GPT Image 2.6 Sunburst", 1259, 0.211),
    ("openai", "gpt-image-2.6-flare", "GPT Image 2.6 Flare", 1228, 0.211),
    ("openai", "gpt-image-2.5-sunburst", "GPT Image 2.5 Sunburst", 1227, 0.211),
    ("openai", "gpt-image-2.5-flare", "GPT Image 2.5 Flare", 1208, 0.211),
    ("openai", "gpt-image-2", "GPT Image 2", 1188, 0.211),
    ("openai", "gpt-image-2-2026-04-21", "GPT Image 2 (snapshot 2026-04-21)", 1188, 0.211),
    ("openai", "gpt-image-1.5", "GPT Image 1.5", 1124, 0.133),
    ("openai", "gpt-image-1", "GPT Image 1", 1014, 0.167),
]


def image_win_rate(elo: float) -> int:
    """% of blind head-to-head votes won against the reference image model (50 = as good)."""
    return round(100 / (1 + 10 ** ((IMAGE_REFERENCE[1] - elo) / 400)))


# Music generators (role «audio.music»). input_usd = indicative USD per track (ElevenLabs: per minute).
MUSIC_MODELS: list[tuple[str, str, str, float, str]] = [
    ("elevenlabs", "music_v1", "ElevenLabs Music", 0.15, "$0.15 al minuto (tariffa API; l'abbonamento ElevenLabs ha un tetto mensile)"),
    ("openrouter", "google/lyria-3-clip-preview", "Google Lyria 3 Clip (30 s)", 0.04, "$0.04 a brano da 30 s (OpenRouter)"),
    ("openrouter", "google/lyria-3-pro-preview", "Google Lyria 3 Pro (brano completo)", 0.08, "$0.08 a brano, fino a ~3 min (OpenRouter)"),
    ("runware", "runware:ace-step@v1.5-xl-turbo", "ACE-Step 1.5 XL Turbo · open source, sperimentale", 0.002, "≈ $0.002 a brano, 30–300 s, anche con testo cantato (Runware)"),
    ("runware", "runware:ace-step@v1.5-turbo", "ACE-Step 1.5 Turbo · open source, sperimentale", 0.004, "≈ $0.004 a brano, 30–300 s (Runware)"),
    ("runware", "runware:ace-step@v1.5-xl-sft", "ACE-Step 1.5 XL SFT · open source, sperimentale", 0.008, "≈ $0.008 a brano da 1 min, 30–300 s (Runware)"),
]


def _seed_music(rows: dict[tuple[str, str], AIModel], db: AsyncSession) -> bool:
    changed = False
    for provider, model_id, name, usd, note in MUSIC_MODELS:
        row = rows.get((provider, model_id))
        if row is None:
            db.add(AIModel(provider=provider, model_id=model_id, display_name=name, status="active", kind="music", input_usd=usd,
                           price_note=note, pricing_url=PRICING_URLS[provider], acknowledged=True))
            changed = True
        elif row.kind == "text" and not row.offered and not row.scopes:
            # The OpenRouter scan lists Lyria as a chat model: it only makes sense as a music generator.
            row.kind, row.display_name, row.input_usd, row.output_usd, row.cached_input_usd, row.price_note = "music", name, usd, None, None, note
            row.status = "active"
            changed = True
    return changed


def _seed_images(rows: dict[tuple[str, str], AIModel], db: AsyncSession) -> bool:
    changed = False
    for provider, model_id, name, elo, per_image in IMAGE_MODELS:
        note = f"≈ ${per_image:g} per immagine ~1 MP (stima 2026-11-09)"
        row = rows.get((provider, model_id))
        if row is None:
            db.add(AIModel(provider=provider, model_id=model_id, display_name=name, status="available", kind="image", input_usd=per_image,
                           price_note=note, pricing_url=PRICING_URLS[provider], quality_score=image_win_rate(elo) if elo else None,
                           quality_source=IMAGE_BENCH_SOURCE.format(elo=elo) if elo else None, acknowledged=True))
            changed = True
            continue
        if row.kind == "text" and provider == "openrouter" and not row.offered and not row.scopes:
            # Found by the chat scan, but these only make sense as image generators.
            row.kind, row.output_usd, row.cached_input_usd, row.input_usd, row.price_note = "image", None, None, per_image, note
            changed = True
        if row.kind != "image":
            continue
        if row.input_usd is None:
            row.input_usd, row.price_note = per_image, note
            changed = True
        if elo and row.quality_score is None:
            row.quality_score, row.quality_source = image_win_rate(elo), IMAGE_BENCH_SOURCE.format(elo=elo)
            changed = True
    return changed


# Models offered in the users' model selectors until the admin changes it (the list the platform shipped with).
SEED_OFFERED = {"gpt-5.6-luna", "claude-haiku-4-5-20251001"}

# Third-party quality figures (Artificial Analysis Intelligence Index, read 2026-10-07): indicative, edit freely.
SEED_QUALITY = {"claude-opus-5-5": 58, "claude-sonnet-5-5": 56, "gpt-5.6-terra": 42, "deepseek-v4-pro": 36}
QUALITY_SOURCE = "Artificial Analysis Intelligence Index (2026-10-07, da verificare)"


def blended_usd(input_usd: float | None, output_usd: float | None) -> float | None:
    """Cost of a typical request mix (3 input tokens : 1 output token) per 1M tokens."""
    if input_usd is None or output_usd is None:
        return None
    return (3 * input_usd + output_usd) / 4


# ── runtime pricing ───────────────────────────────────────────────────────────

def apply_runtime_prices(models: list[AIModel]) -> int:
    """Make credit calculations follow the catalogue: DB prices replace the static ``PRICING_CATALOG`` entries."""
    applied = 0
    for model in models:
        if model.status == "deprecated":
            continue
        if model.kind == "text" and model.input_usd is not None and model.output_usd is not None:
            PRICING_CATALOG[model.model_id] = usd(model.input_usd, model.output_usd)
            applied += 1
        elif model.kind == "image" and model.input_usd is not None:
            PRICING_CATALOG[model.model_id] = usd(model.input_usd, 0.0, per_image=True)
            applied += 1
    return applied


async def seed_if_empty(db: AsyncSession) -> None:
    """Insert the catalogue entries that are missing (idempotent: existing rows and admin edits are never touched)."""
    all_rows = {(row.provider, row.model_id): row for row in (await db.execute(select(AIModel))).scalars().all()}
    existing = set(all_rows)
    checked = datetime(2026, 10, 7, tzinfo=timezone.utc)
    added = _seed_images(all_rows, db)
    added = _seed_music(all_rows, db) or added
    for provider, model_id, name, price_in, price_out, cached, context in SEED:
        if (provider, model_id) in existing:
            continue
        db.add(AIModel(provider=provider, model_id=model_id, display_name=name, status="active", kind="text", input_usd=price_in, output_usd=price_out,
                       cached_input_usd=cached, context_window=context, pricing_url=PRICING_URLS[provider], price_checked_at=checked,
                       quality_score=SEED_QUALITY.get(model_id), quality_source=QUALITY_SOURCE if model_id in SEED_QUALITY else None,
                       offered=model_id in SEED_OFFERED, acknowledged=True))
        added = True
    for provider, model_id, name, kind, per_image, note in SEED_OTHER:
        if (provider, model_id) in existing:
            continue
        db.add(AIModel(provider=provider, model_id=model_id, display_name=name, status="active", kind=kind, input_usd=per_image, price_note=note,
                       pricing_url=PRICING_URLS[provider], price_checked_at=checked, acknowledged=True))
        added = True
    # These providers used to be inserted directly into menus. Keep them in the
    # catalogue instead, so admins explicitly decide whether to offer them.
    for provider, model_id, name, price in [
        ("gemini", "gemini-3.8-flash", "Gemini 3.8 Flash", None),
        ("ollama", "mistral-nemo", "Mistral Nemo (locale)", 0.0),
        ("ollama", "mistral", "Mistral 7B (locale)", 0.0),
    ]:
        if (provider, model_id) not in existing:
            db.add(AIModel(provider=provider, model_id=model_id, display_name=name, kind="text", status="available",
                           input_usd=price, output_usd=price, offered=False, pricing_url=PRICING_URLS[provider]))
            added = True
    if added:
        await db.commit()


async def load_runtime_prices() -> None:
    """Startup hook: load stored prices into the live pricing table."""
    try:
        async with AsyncSessionLocal() as db:
            await seed_if_empty(db)
            count = apply_runtime_prices(list((await db.execute(select(AIModel))).scalars().all()))
        logger.info("Model catalogue: %s prices applied to the runtime pricing table", count)
    except Exception:  # catalogue is optional: never block startup (e.g. migration not applied yet)
        logger.warning("Model catalogue could not be loaded", exc_info=True)


async def sync_video_models(db: AsyncSession, live: list[dict]) -> None:
    """Make compatible OpenRouter models manageable before the first full catalogue scan."""
    if not live:
        return
    known = set(await db.scalars(select(AIModel.model_id).where(AIModel.provider == "openrouter")))
    entries = [
        {"provider": "openrouter", "model_id": item["id"], "display_name": item.get("name") or item["id"],
         "kind": "video", "status": "available", "pricing_url": PRICING_URLS["openrouter"], "seen_in_api": True,
         "acknowledged": False}
        for item in live if item["id"] not in known
    ]
    if entries:
        await db.execute(insert(AIModel).values(entries).on_conflict_do_nothing(constraint="uq_ai_models_provider_model"))
        await db.commit()


# ── discovery ─────────────────────────────────────────────────────────────────

def _openai_kind(model_id: str) -> str | None:
    """Catalogue kind of an OpenAI model id, or None for models the platform has no use for."""
    if any(word in model_id for word in ("embedding", "moderation", "tts", "diarize", "codex", "search", "instruct")):
        return None
    if "transcribe" in model_id or model_id.startswith("whisper"):
        return "transcribe"
    if "realtime" in model_id or model_id.startswith("gpt-live"):
        return "realtime"
    if "image" in model_id or model_id.startswith("dall-e"):
        return "image"
    if model_id.startswith(OPENAI_CHAT_PREFIXES) and "audio" not in model_id:
        return "text"
    return None


async def _discover(client: httpx.AsyncClient, provider: str) -> list[dict[str, Any]]:
    if provider == "openrouter" and settings.OPENROUTER_API_KEY:
        return await openrouter.discover(client)
    if provider == "anthropic" and settings.ANTHROPIC_API_KEY:
        response = await client.get("https://api.anthropic.com/v1/models", params={"limit": 1000},
                                    headers={"x-api-key": settings.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01"})
        response.raise_for_status()
        return [{"id": item["id"], "name": item.get("display_name") or item["id"]} for item in response.json().get("data", [])]
    if provider == "openai" and settings.OPENAI_API_KEY:
        response = await client.get("https://api.openai.com/v1/models", headers={"Authorization": f"Bearer {settings.OPENAI_API_KEY}"})
        response.raise_for_status()
        found = []
        for item in response.json().get("data", []):
            kind = _openai_kind(item["id"])
            if kind and not re.search(r"-\d{4}-\d{2}-\d{2}$", item["id"]):
                found.append({"id": item["id"], "name": item["id"], "kind": kind})
        return found
    if provider == "deepseek" and settings.DEEPSEEK_API_KEY:
        response = await client.get(f"{settings.DEEPSEEK_BASE_URL.rstrip('/')}/models", headers={"Authorization": f"Bearer {settings.DEEPSEEK_API_KEY}"})
        response.raise_for_status()
        return [{"id": item["id"], "name": item["id"]} for item in response.json().get("data", [])]
    raise LookupError("chiave API non configurata")


# ── official pricing pages ────────────────────────────────────────────────────

def _page_text(raw: str) -> str:
    cleaned = re.sub(r"<script.*?</script>|<style.*?</style>", "", raw, flags=re.S)
    return re.sub(r"\s+", " ", htmllib.unescape(re.sub(r"<[^>]+>", "|", cleaned)))


def _slug(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def parse_anthropic(raw: str) -> dict[str, tuple[float, float]]:
    """{slug of the displayed name: (input, output)} from the first pricing table («Claude Opus 4.8 | $5 | $25 | …»)."""
    text = _page_text(raw)
    prices: dict[str, tuple[float, float]] = {}
    start = text.find("Base input tokens")
    # Column order in the page: name | input | output | 5m cache write | 1h cache write | cache hit.
    # Rows may carry a tagline between the name and the first price, and a tier note after a price
    # («$0.10 / MTok for prompts up to 100,000 tokens $0.50 / MTok»). Budgets are never underestimated, so when a row
    # has a long-prompt tier («… for prompts over 100,000 tokens $0.50 / MTok … $2.50 / MTok») the higher prices win.
    body = text[max(start, 0):]
    for match in re.finditer(r"(Claude [A-Z][A-Za-z]+ [\d.]+)[^$]{0,140}?\$([\d.]+)[| /]*MTok[^$]{0,60}\$([\d.]+)[| /]*MTok", body):
        slug = _slug(match.group(1))
        if slug in prices:
            continue
        price_in, price_out = float(match.group(2)), float(match.group(3))
        row_tail = body[match.end():match.end() + 420].split("Claude ")[0]  # never read into the next model's row
        tier = re.search(r"\$([\d.]+)[| /]*MTok[| ]*for prompts over[^$]{0,40}\$([\d.]+)[| /]*MTok", row_tail)
        if tier:
            price_in, price_out = max(price_in, float(tier.group(1))), max(price_out, float(tier.group(2)))
        prices[slug] = (price_in, price_out)
    return prices


def parse_openai(raw: str) -> dict[str, tuple[float, float]]:
    """{model id: (input, output)} from the embedded standard-tier table: cells are [name, input, cached, …, output]."""
    page = htmllib.unescape(raw)
    start = page.find('"tier":[0,"standard"]')
    if start < 0:
        return {}
    segment = page[start:start + 120000]
    end = segment.find('"tier":', 20)
    segment = segment[:end] if end > 0 else segment
    prices: dict[str, tuple[float, float]] = {}
    for row in re.findall(r'\[1,\[(\[0,"[^"]*"\](?:,\[0,(?:"[^"]*"|[\d.]+)\])+)\]\]', segment):
        cells = [cell.strip('"') for cell in re.findall(r'\[0,("[^"]*"|[\d.]+)\]', row)]
        name = re.sub(r"\s*\(.*\)$", "", cells[0]).strip()
        try:
            prices[name] = (float(cells[1]), float(cells[-1]))
        except ValueError:
            continue
    return prices


def parse_deepseek(raw: str) -> dict[str, tuple[float, float]]:
    """Peak-rate (higher) cache-miss input and output price; both listed models share one table."""
    text = _page_text(raw)
    names = re.search(r"MODEL\s*\|+\s*(deepseek-[\w-]+)[| ]*(?:\(\d\))?[| ]*(deepseek-[\w-]+)", text)
    miss = re.search(r"CACHE MISS\)?[| ]+OFF-PEAK[| ]+\$([\d.]+)[| ]+\$([\d.]+)[| ]+PEAK[| ]+\$([\d.]+)[| ]+\$([\d.]+)", text)
    out = re.search(r"OUTPUT TOKENS[| ]+OFF-PEAK[| ]+\$([\d.]+)[| ]+\$([\d.]+)[| ]+PEAK[| ]+\$([\d.]+)[| ]+\$([\d.]+)", text)
    if not (names and miss and out):
        return {}
    first, second = names.group(1), names.group(2)
    prices = {first: (float(miss.group(3)), float(out.group(3))), second: (float(miss.group(4)), float(out.group(4)))}
    if first == "deepseek-flash":
        prices["deepseek-v4-flash"] = prices[first]  # documented legacy alias, billed at the Flash price
    return prices


PARSERS = {"anthropic": parse_anthropic, "openai": parse_openai, "deepseek": parse_deepseek}


def _lookup(provider: str, model: AIModel, prices: dict[str, tuple[float, float]]) -> tuple[float, float] | None:
    if provider != "anthropic":
        return prices.get(model.model_id)
    # Anthropic's page shows display names: match them to the id («claude-opus-4-8» ← «Claude Opus 4.8»).
    for slug, value in prices.items():
        if model.model_id == slug or model.model_id.startswith(slug + "-2") or _slug(model.display_name) == slug:
            return value
    return None


# ── scan ──────────────────────────────────────────────────────────────────────

async def run_scan(db: AsyncSession, trigger: str = "manual") -> dict[str, Any]:
    await seed_if_empty(db)
    now = datetime.now(timezone.utc)
    summary: dict[str, Any] = {"new_models": [], "price_changes": [], "not_in_api": [], "errors": {}, "pricing_unverified": [], "providers": {}}
    models = list((await db.execute(select(AIModel))).scalars().all())
    by_key = {(m.provider, m.model_id): m for m in models}

    async with httpx.AsyncClient(timeout=25, follow_redirects=True) as client:
        for provider in PRICING_URLS:
            if provider in {"gemini", "ollama", "elevenlabs", "runware"}:
                continue  # manually priced catalogue entries; no pricing parser
            discovered = []
            # 1) discovery of released models
            try:
                discovered = await _discover(client, provider)
                summary["providers"][provider] = {"discovered": len(discovered)}
                seen = {item["id"] for item in discovered}
                # Undated aliases (claude-opus-4-5) are accepted by the API in place of the dated id (claude-opus-4-5-20251101).
                if provider != "openrouter":
                    seen |= {m.model_id for m in models if m.provider == provider and any(found.startswith(m.model_id + "-20") for found in seen)}
                for item in discovered:
                    if (provider, item["id"]) not in by_key and (provider == "openrouter" or not any(m.provider == provider and item["id"].startswith(m.model_id + "-20") for m in models)):
                        model = AIModel(provider=provider, model_id=item["id"], display_name=item["name"], status="available", kind=item.get("kind", "text"),
                                        pricing_url=PRICING_URLS[provider], acknowledged=False)
                        db.add(model)
                        by_key[(provider, item["id"])] = model
                        models.append(model)
                        summary["new_models"].append({"provider": provider, "model_id": item["id"], "name": item["name"]})
                    if provider == "openrouter":
                        model = by_key[(provider, item["id"])]
                        model.context_window = item.get("context_window")
                        if model.kind == "video":
                            model.price_note = item.get("price_note")
                for model in models:
                    if model.provider == provider:
                        model.seen_in_api = model.model_id in seen
                        if not model.seen_in_api and model.status == "active":
                            summary["not_in_api"].append({"provider": provider, "model_id": model.model_id})
            except LookupError as exc:
                summary["errors"][provider] = f"Scoperta modelli non eseguita: {exc}"
            except Exception as exc:
                logger.warning("Model discovery failed for %s", provider, exc_info=True)
                summary["errors"][provider] = f"Scoperta modelli fallita: {type(exc).__name__}"
            # 2) official price check
            try:
                if provider == "openrouter":
                    prices = {item["id"]: (item["input_usd"], item["output_usd"]) for item in discovered
                              if item.get("kind") == "text" and item.get("input_usd") is not None and item.get("output_usd") is not None}
                else:
                    page = await client.get(PRICING_URLS[provider], headers={"User-Agent": BROWSER_UA, "Accept-Language": "en"})
                    page.raise_for_status()
                    prices = PARSERS[provider](page.text)
                if not prices:
                    raise ValueError("tabella prezzi non riconosciuta")
                for model in models:
                    if model.provider != provider or model.kind != "text":
                        continue
                    found = _lookup(provider, model, prices)
                    if not found:
                        continue
                    model.price_checked_at = now
                    changed = model.input_usd is None or model.output_usd is None or abs(model.input_usd - found[0]) > PRICE_EPSILON or abs(model.output_usd - found[1]) > PRICE_EPSILON
                    if changed and model.input_usd is None and model.output_usd is None:
                        # A model that has no price yet is not billed at all: take the official price straight away.
                        # Changes to an existing price stay proposals, so billing never moves silently.
                        model.input_usd, model.output_usd = found
                        model.proposed_input_usd = model.proposed_output_usd = model.proposed_at = None
                        summary.setdefault("auto_priced", []).append({"provider": provider, "model_id": model.model_id, "new": list(found)})
                    elif changed:
                        model.proposed_input_usd, model.proposed_output_usd, model.proposed_at = found[0], found[1], now
                        summary["price_changes"].append({"provider": provider, "model_id": model.model_id, "old": [model.input_usd, model.output_usd], "new": list(found)})
                    else:
                        model.proposed_input_usd = model.proposed_output_usd = model.proposed_at = None
                summary["providers"].setdefault(provider, {})["prices_read"] = len(prices)
            except Exception as exc:
                logger.warning("Pricing page check failed for %s", provider, exc_info=True)
                summary["pricing_unverified"].append(provider)
                summary["errors"].setdefault(provider, f"Prezzi non verificabili automaticamente ({type(exc).__name__}: {exc})")

    db.add(AIModelScan(trigger=trigger, summary_json=summary))
    await db.commit()
    apply_runtime_prices(models)
    return summary


async def scan_loop() -> None:
    """Daily scheduled scan (first run a few minutes after startup)."""
    await asyncio.sleep(300)
    while True:
        try:
            if any((settings.ANTHROPIC_API_KEY, settings.OPENAI_API_KEY, settings.DEEPSEEK_API_KEY, settings.OPENROUTER_API_KEY)):
                async with AsyncSessionLocal() as db:
                    await run_scan(db, "scheduled")
        except Exception:
            logger.warning("Scheduled model scan failed", exc_info=True)
        await asyncio.sleep(SCAN_INTERVAL_SECONDS)
