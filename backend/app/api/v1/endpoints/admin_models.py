"""Admin «Modelli»: LLM catalogue with prices, quality scores, new-model discovery and price proposals."""
import asyncio
import base64
from datetime import datetime, timezone
from io import BytesIO
from typing import Annotated, Literal
from uuid import UUID

import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_admin
from app.core.config import settings
from app.core.database import get_db
from app.core.pricing import USD_TO_EUR, credits_in_text, credits_label
from app.models.ai_model import AIModel, AIModelRole, AIModelScan
from app.models.user import User

from app.services import model_catalog, model_roles
from app.services import model_selection, openrouter
from app.services.model_selection import SCOPES, provider_keys

router = APIRouter()
Admin = Annotated[User, Depends(get_current_admin)]
Db = Annotated[AsyncSession, Depends(get_db)]


class ModelUpdate(BaseModel):
    model_config = ConfigDict(protected_namespaces=())

    display_name: str | None = Field(default=None, min_length=1, max_length=160)
    status: Literal["active", "available", "deprecated"] | None = None
    input_usd: float | None = Field(default=None, ge=0)
    output_usd: float | None = Field(default=None, ge=0)
    cached_input_usd: float | None = Field(default=None, ge=0)
    context_window: int | None = Field(default=None, ge=0)
    quality_score: float | None = Field(default=None, ge=0, le=100)
    quality_source: str | None = Field(default=None, max_length=200)
    notes: str | None = None
    offered: bool | None = None


class OfferedBulk(BaseModel):
    ids: list[UUID] = Field(min_length=1, max_length=2000)
    offered: bool


class ScopeBulk(BaseModel):
    ids: list[UUID] = Field(min_length=1, max_length=2000)
    scope: str = Field(min_length=1, max_length=40)
    enabled: bool


class RoleAssign(BaseModel):
    model_config = ConfigDict(protected_namespaces=())

    provider: Literal["openai", "anthropic", "deepseek", "openrouter", "gemini", "ollama", "elevenlabs", "runware"]
    model_id: str = Field(min_length=1, max_length=120)


class ModelCreate(ModelUpdate):
    kind: Literal["text", "video"] = "text"
    provider: Literal["openai", "anthropic", "deepseek", "openrouter", "gemini", "ollama", "elevenlabs", "runware"]
    model_id: str = Field(min_length=1, max_length=120)
    display_name: str = Field(min_length=1, max_length=160)


def _serialize(model: AIModel, video_options: dict | None = None) -> dict:
    blended = model_catalog.blended_usd(model.input_usd, model.output_usd)
    scopes = (["chat"] if model.offered else []) + [s for s in (model.scopes or []) if s in SCOPES and s != "chat"]
    video = (video_options or {}).get(model.model_id) if model.provider == "openrouter" else None
    note = credits_in_text(model.price_note)
    if video is not None:
        scopes = [model_selection.VIDEO_STUDIO_SCOPE] if model_selection.video_model_enabled(model) else []
        rates = sorted(set(openrouter.video_rates(video).values()))
        if rates:
            low, high = rates[0], rates[-1]
            note = f"≈ {credits_label(low)} al secondo" if low == high else f"≈ {credits_label(low)} – {credits_label(high)} al secondo"
    data = {
        "id": str(model.id), "kind": model.kind, "offered": model.offered,
        "scopes": scopes, "video_compatible": video is not None, "price_note": note,
        "provider": model.provider, "model_id": model.model_id, "display_name": model.display_name, "status": model.status,
        "input_usd": model.input_usd, "output_usd": model.output_usd, "cached_input_usd": model.cached_input_usd,
        "context_window": model.context_window, "quality_score": model.quality_score, "quality_source": model.quality_source,
        "pricing_url": model.pricing_url, "notes": model.notes, "blended_usd": blended,
        "value_score": round(model.quality_score / blended, 2) if model.quality_score and blended else None,
        "proposed_input_usd": model.proposed_input_usd, "proposed_output_usd": model.proposed_output_usd,
        "proposed_at": model.proposed_at, "price_checked_at": model.price_checked_at, "seen_in_api": model.seen_in_api,
        "is_new": not model.acknowledged, "first_seen_at": model.first_seen_at,
    }
    if video is not None and model.kind != "video":
        # A multimodal model keeps its catalogue entry and prices for text or images.
        data.update(kind="video", offered=False, is_new=False, input_usd=None, output_usd=None, cached_input_usd=None,
                    blended_usd=None, value_score=None, quality_score=None, quality_source=None, context_window=None,
                    proposed_input_usd=None, proposed_output_usd=None, proposed_at=None, video_alias=True)
    return data


async def _get(db: AsyncSession, model_id: UUID) -> AIModel:
    model = await db.get(AIModel, model_id)
    if not model:
        raise HTTPException(status_code=404, detail="Modello non trovato")
    return model


async def _reapply(db: AsyncSession) -> None:
    model_catalog.apply_runtime_prices(list((await db.execute(select(AIModel))).scalars().all()))


async def _video_options() -> dict:
    if not settings.OPENROUTER_API_KEY:
        return {}
    try:
        async with httpx.AsyncClient(timeout=8) as client:
            return {item["id"]: item for item in await openrouter.video_catalog(client)}
    except (httpx.HTTPError, KeyError, ValueError) as exc:
        raise HTTPException(502, "Catalogo video OpenRouter non raggiungibile") from exc


@router.get("")
async def list_models(_: Admin, db: Db) -> dict:
    await model_catalog.seed_if_empty(db)
    video_options, video_error = {}, None
    try:
        video_options = await _video_options()
    except HTTPException as exc:
        video_error = exc.detail
    await model_catalog.sync_video_models(db, list(video_options.values()))
    models = (await db.execute(select(AIModel).order_by(AIModel.provider, desc(AIModel.input_usd)))).scalars().all()
    entries = [_serialize(m, video_options if m.kind == "video" else None) for m in models]
    entries.extend(_serialize(m, video_options) for m in models
                   if m.provider == "openrouter" and m.kind != "video" and m.model_id in video_options)
    last = (await db.execute(select(AIModelScan).order_by(desc(AIModelScan.ran_at)).limit(1))).scalar_one_or_none()
    return {
        "models": entries,
        "usd_to_eur": USD_TO_EUR,
        "last_scan": {"ran_at": last.ran_at, "trigger": last.trigger, "summary": last.summary_json} if last else None,
        "provider_keys": provider_keys(),
        "pricing_urls": model_catalog.PRICING_URLS,
        "video_error": video_error,
        "scopes": [
            {"id": s.id, "label": s.label, "group": s.group, "hint": s.hint, "providers": list(s.providers), "kind": "text",
             "default": dict(zip(("provider", "model_id"), model_selection.default_pair(s.id)))}
            for s in SCOPES.values() if s.id not in model_selection.ADMIN_HIDDEN_SCOPES
        ] + [{"id": model_selection.VIDEO_STUDIO_SCOPE, "label": "Video Studio · Clip", "group": "Video Studio", "kind": "video",
              "hint": "I modelli OpenRouter compatibili sono abilitati all'arrivo. Qui puoi decidere quali compaiono nel menu delle clip.",
              "providers": ["openrouter"], "default": None}],
    }


@router.post("/scan")
async def scan_models(_: Admin, db: Db) -> dict:
    return await model_catalog.run_scan(db, "manual")


def _priced(model: AIModel) -> bool:
    return model.input_usd is not None and model.output_usd is not None


async def _set_scope(db: AsyncSession, ids: list[UUID], scope_id: str, enabled: bool) -> dict:
    if scope_id == model_selection.VIDEO_STUDIO_SCOPE:
        live = await _video_options() if enabled else {}
        rows = (await db.scalars(select(AIModel).where(AIModel.id.in_(ids)).order_by(AIModel.id).with_for_update())).all()
        skipped, changed = [], 0
        marker = model_selection.VIDEO_STUDIO_DISABLED
        for model in rows:
            if model.provider != "openrouter" or (enabled and (model.model_id not in live or model.status == "deprecated")):
                skipped.append(model.display_name)
                continue
            scopes = list(model.scopes or [])
            if enabled and marker in scopes:
                model.scopes = [s for s in scopes if s != marker]
                changed += 1
            elif not enabled and marker not in scopes:
                model.scopes = [*scopes, marker]
                changed += 1
            model.acknowledged = True
        await db.commit()
        return {"changed": changed, "skipped": skipped}

    scope = SCOPES.get(scope_id)
    if not scope or scope_id in model_selection.ADMIN_HIDDEN_SCOPES:
        raise HTTPException(status_code=404, detail="Sezione sconosciuta")
    rows = list((await db.execute(select(AIModel).where(AIModel.id.in_(ids)))).scalars().all())
    changed, skipped = 0, []
    for model in rows:
        if model.kind != "text":
            continue
        if enabled and (model.status == "deprecated" or not _priced(model) or (scope.providers and model.provider not in scope.providers)):
            skipped.append(model.display_name)  # unpriced calls would not be charged: activate it with a price first
            continue
        if enabled and model.status == "available":
            model.status = "active"
        if enabled:
            model.acknowledged = True
        if scope_id == "chat":
            if model.offered != enabled:
                model.offered, changed = enabled, changed + 1
            continue
        current = list(model.scopes or [])
        if enabled and scope_id not in current:
            model.scopes, changed = [*current, scope_id], changed + 1
        elif not enabled and scope_id in current:
            model.scopes, changed = [s for s in current if s != scope_id], changed + 1
    await db.commit()
    await _reapply(db)
    return {"changed": changed, "skipped": skipped}


@router.post("/offered")
async def set_offered(payload: OfferedBulk, _: Admin, db: Db) -> dict:
    """Show / hide several models in the chat selectors at once (teachers' chat, session default, student chatbot)."""
    return await _set_scope(db, payload.ids, "chat", payload.offered)


@router.post("/scopes")
async def set_scope(payload: ScopeBulk, _: Admin, db: Db) -> dict:
    """Add / remove several models from one section's model menu (Vibe Lab, AI 3D, Notebook, Canvas, Documenti, Agentic)."""
    return await _set_scope(db, payload.ids, payload.scope, payload.enabled)


@router.post("", status_code=201)
async def create_model(payload: ModelCreate, _: Admin, db: Db) -> dict:
    exists = (await db.execute(select(AIModel.id).where(AIModel.provider == payload.provider, AIModel.model_id == payload.model_id))).first()
    if exists:
        raise HTTPException(status_code=409, detail="Modello già presente")
    data = payload.model_dump(exclude_unset=True)
    model = AIModel(**{"status": "active", "pricing_url": model_catalog.PRICING_URLS[payload.provider], **data})
    db.add(model)
    await db.commit()
    await _reapply(db)
    return _serialize(model)


@router.patch("/{model_id}")
async def update_model(model_id: UUID, payload: ModelUpdate, _: Admin, db: Db) -> dict:
    model = await _get(db, model_id)
    for key, value in payload.model_dump(exclude_unset=True).items():
        setattr(model, key, value)
    if payload.offered and model.kind == "text" and model.status == "deprecated":
        await db.rollback()
        raise HTTPException(status_code=422, detail="Riattiva prima il modello dismesso")
    if payload.offered and model.kind == "text" and not _priced(model):
        await db.rollback()
        raise HTTPException(status_code=422, detail="Imposta prima il prezzo del modello: senza listino le chiamate non verrebbero addebitate")
    if payload.offered and model.kind == "text" and model.status == "available":
        model.status = "active"
    if {"input_usd", "output_usd"} & payload.model_fields_set:
        model.proposed_input_usd = model.proposed_output_usd = model.proposed_at = None
    model.acknowledged = True
    await db.commit()
    await _reapply(db)
    return _serialize(model)


@router.post("/apply-all-proposals")
async def apply_all_proposals(_: Admin, db: Db) -> dict:
    models = (await db.execute(select(AIModel).where(AIModel.proposed_input_usd.is_not(None), AIModel.proposed_output_usd.is_not(None)))).scalars().all()
    now = datetime.now(timezone.utc)
    for model in models:
        model.input_usd, model.output_usd = model.proposed_input_usd, model.proposed_output_usd
        model.proposed_input_usd = model.proposed_output_usd = model.proposed_at = None
        model.price_checked_at = now
        if model.status == "available":
            model.status = "active"
        model.acknowledged = True
    await db.commit()
    await _reapply(db)
    return {"applied": len(models)}


@router.post("/{model_id}/apply-proposal")
async def apply_proposal(model_id: UUID, _: Admin, db: Db) -> dict:
    model = await _get(db, model_id)
    if model.proposed_input_usd is None or model.proposed_output_usd is None:
        raise HTTPException(status_code=409, detail="Nessuna proposta di prezzo da applicare")
    model.input_usd, model.output_usd = model.proposed_input_usd, model.proposed_output_usd
    model.proposed_input_usd = model.proposed_output_usd = model.proposed_at = None
    model.price_checked_at = datetime.now(timezone.utc)
    if model.status == "available":
        model.status = "active"
    model.acknowledged = True
    await db.commit()
    await _reapply(db)
    return _serialize(model)


@router.post("/{model_id}/dismiss-proposal")
async def dismiss_proposal(model_id: UUID, _: Admin, db: Db) -> dict:
    model = await _get(db, model_id)
    model.proposed_input_usd = model.proposed_output_usd = model.proposed_at = None
    await db.commit()
    return _serialize(model)


@router.post("/{model_id}/acknowledge")
async def acknowledge(model_id: UUID, _: Admin, db: Db) -> dict:
    model = await _get(db, model_id)
    model.acknowledged = True
    await db.commit()
    return _serialize(model)


# ── roles: which model each part of the platform uses ────────────────────────

def _provider_ready(provider: str) -> bool:
    return provider_keys().get(provider, False)


def _candidate(model: AIModel, recommended: set[str]) -> dict:
    data = _serialize(model)
    data.update(ready=_provider_ready(model.provider), recommended=model.model_id in recommended)
    return data


@router.get("/roles")
async def list_roles(_: Admin, db: Db) -> dict:
    await model_catalog.seed_if_empty(db)
    catalogue = list((await db.execute(select(AIModel).where(AIModel.status != "deprecated"))).scalars().all())
    rows = {row.role: row for row in (await db.execute(select(AIModelRole))).scalars().all()}
    by_key = {(m.provider, m.model_id): m for m in catalogue}
    roles = []
    for role in model_roles.ROLES.values():
        pool = [m for m in catalogue if role.accepts(m.provider, m.kind, m.model_id)]
        if role.kind == "image":  # strength vs GPT Image 2.5 per unit of price, among models at least 40% as strong
            scored = [m for m in pool if m.quality_score and m.quality_score >= 40 and m.input_usd and m.status != "deprecated"]
            best = sorted(scored, key=lambda m: m.quality_score / m.input_usd, reverse=True)[:2]
        else:
            scored = [m for m in pool if m.quality_score and m.blended_usd_value]
            best = sorted(scored, key=lambda m: m.quality_score / m.blended_usd_value, reverse=True)[:2]
        recommended = {m.model_id for m in best}
        provider, model = model_roles.pair_for(role.id)
        default_provider, default_model = model_roles.default_of(role.id)
        current = by_key.get((provider, model))
        row = rows.get(role.id)
        roles.append({
            "id": role.id, "group": role.group, "label": role.label, "description": role.description, "kind": role.kind, "where": list(role.where),
            "current": {"provider": provider, "model_id": model, "display_name": current.display_name if current else model, "model": _serialize(current) if current else None},
            "default": {"provider": default_provider, "model_id": default_model},
            "overridden": model_roles.is_overridden(role.id),
            "updated_by": row.updated_by if row else None, "updated_at": row.updated_at if row else None,
            "candidates": sorted((_candidate(m, recommended) for m in pool),
                                 key=(lambda c: (-(c["quality_score"] or -1), c["input_usd"] or 0)) if role.kind == "image" else (lambda c: (c["provider"], -(c["input_usd"] or 0)))),
        })
    return {"roles": roles, "fixed": model_roles.FIXED_MODELS}


async def _smoke_test(provider: str, model: str, *, vision: bool = False) -> None:
    from app.services.llm_service import llm_service

    content = "Rispondi solo: ok"
    if vision:
        from PIL import Image
        from app.services.visual_comprehension import image_part

        png = BytesIO()
        Image.new("RGB", (64, 64), "white").save(png, "PNG")
        image = f"data:image/png;base64,{base64.b64encode(png.getvalue()).decode()}"
        content = [{"type": "text", "text": "Descrivi il colore dell'immagine con una parola."}, image_part(provider, image)]
    try:
        await asyncio.wait_for(llm_service.generate(messages=[{"role": "user", "content": content}], system_prompt="Test di raggiungibilità.",
                                                    provider=provider, model=model, max_tokens=64, allow_web_search=False), timeout=45)
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"Il modello {model} non risponde: {str(exc)[:200]}") from exc


@router.put("/roles/{role_id}")
async def assign_role(role_id: str, payload: RoleAssign, admin: Admin, db: Db) -> dict:
    role = model_roles.ROLES.get(role_id)
    if not role:
        raise HTTPException(status_code=404, detail="Ruolo sconosciuto")
    model = (await db.execute(select(AIModel).where(AIModel.provider == payload.provider, AIModel.model_id == payload.model_id))).scalar_one_or_none()
    if not model or model.status == "deprecated" or not role.accepts(model.provider, model.kind, model.model_id):
        raise HTTPException(status_code=422, detail="Modello non compatibile con questa funzione")
    if not _provider_ready(payload.provider):
        raise HTTPException(status_code=422, detail=f"Chiave API {payload.provider} non configurata")
    if role.kind == "text" and (model.input_usd is None or model.output_usd is None):
        raise HTTPException(status_code=422, detail="Imposta prima il prezzo del modello: senza listino le chiamate non verrebbero addebitate")
    if role.kind == "image" and model.input_usd is None:
        raise HTTPException(status_code=422, detail="Imposta prima il prezzo per immagine del modello")
    if role.kind == "text":
        await _smoke_test(payload.provider, payload.model_id, vision=role.id == "video.review")
    if role.kind == "tts":
        from app.services import voice_lab

        if not any(item["model_id"] == model.model_id and item["tts"] for item in await voice_lab.models()):
            raise HTTPException(422, "Modello di sintesi vocale non disponibile nell'account ElevenLabs")
    await model_roles.save_override(role_id, payload.provider, payload.model_id, admin.email)
    model.acknowledged = True
    if model.status == "available":
        model.status = "active"
    await db.commit()
    await _reapply(db)
    return await list_roles(admin, db)


@router.delete("/roles/{role_id}")
async def reset_role(role_id: str, admin: Admin, db: Db) -> dict:
    if role_id not in model_roles.ROLES:
        raise HTTPException(status_code=404, detail="Ruolo sconosciuto")
    await model_roles.reset_override(role_id)
    return await list_roles(admin, db)
