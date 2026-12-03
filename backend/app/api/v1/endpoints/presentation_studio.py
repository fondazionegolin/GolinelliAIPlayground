"""Presentation Studio API: outline (LLM) → style (templates) → deterministic render + quality pass.

See app.services.presentation_studio for the workflow rationale.
"""
import asyncio
import json
import logging
from uuid import UUID
from typing import Annotated, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Request, UploadFile, File, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import StudentOrTeacher, get_student_or_teacher
from app.api.v1.endpoints.llm import _extract_json_object, get_ui_language, safe_track_usage
from app.core.database import AsyncSessionLocal, get_db
from app.models.presentation_style import PresentationStyle
from app.models.presentation_theme import PresentationTheme
from app.models.session import Class, Session
from app.services import background_jobs, model_roles, model_selection
from app.services import presentation_agents as agents
from app.services import presentation_studio as studio
from app.services import presentation_styles as styles_service
from app.services.credit_service import credit_service
from app.services.education_level import get_school_grade_instruction
from app.services.environmental_impact import enrich_usage_with_environmental_impact
from app.services.llm_service import llm_service
from app.services.presentation_sources import MAX_SOURCE_BYTES, MAX_SOURCE_CHARS, MAX_SLIDES, extract_notes
from app.services.presentation_layouts import render_outline_slide
from app.services.presentation_quality import check_and_fix_slides
from app.services.presentation_themes import FONT_CHOICES, deck_theme_ref, resolve_theme, theme_catalog, theme_from_deck
from app.services import presentation_user_themes as user_themes

logger = logging.getLogger(__name__)
router = APIRouter()


class StudioBrief(BaseModel):
    topic: str = Field("", max_length=4000)
    audience: str = Field("", max_length=200)
    goal: str = Field("", max_length=400)
    tone: str = Field("", max_length=200)
    slide_count: int = Field(8, ge=0, le=MAX_SLIDES)  # 0 = the AI decides from the material
    density: Literal["essenziale", "bilanciata", "dettagliata"] = "bilanciata"
    # How much the deck speaks through pictures and diagrams (image budget + layout mix).
    visual: Literal["essenziale", "equilibrata", "visiva"] = "equilibrata"
    source_text: str = Field("", max_length=MAX_SOURCE_CHARS)


class OutlineRequest(BaseModel):
    brief: StudioBrief
    mode: Literal["create", "revise", "slide"] = "create"
    outline: Optional[dict] = None
    instruction: str = Field("", max_length=2000)
    slide_index: Optional[int] = None
    llm_provider: Optional[str] = Field(None, max_length=20)  # model picked in the Documenti menu (Admin → Modelli)
    llm_model: Optional[str] = Field(None, max_length=120)


class Dims(BaseModel):
    width: float = Field(960, ge=320, le=1920)
    height: float = Field(540, ge=240, le=1440)


class RenderRequest(BaseModel):
    outline: dict
    theme_id: str = "aula"
    options: dict = Field(default_factory=dict)
    format: Literal["16:9", "4:3"] = "16:9"
    dims: Dims = Field(default_factory=Dims)
    slide_indexes: Optional[list[int]] = None


class PreviewRequest(BaseModel):
    outline: dict
    theme_ids: list[str] = Field(default_factory=list, max_length=12)
    options: dict = Field(default_factory=dict)
    dims: Dims = Field(default_factory=Dims)
    slide_indexes: list[int] = Field(default_factory=lambda: [0, 1], max_length=4)


class RethemeRequest(BaseModel):
    slides: list[dict] = Field(max_length=200)
    theme_id: str = Field("aula", max_length=60)
    options: dict = Field(default_factory=dict)
    dims: Dims = Field(default_factory=Dims)
    # theme_id "custom": the deck's own custom spec (e.g. options changed on a theme saved in the deck).
    custom: Optional[dict] = None
    saved_id: Optional[str] = Field(None, max_length=64)


class ImageRequest(BaseModel):
    prompt: str = Field(min_length=2, max_length=1200)
    deck_title: str = Field("", max_length=200)
    slide_title: str = Field("", max_length=200)
    theme: Optional[dict] = None


class NewSlideRequest(BaseModel):
    description: str = Field("", max_length=800)
    deck_title: str = Field("", max_length=200)
    theme: Optional[dict] = None
    index: int = Field(0, ge=0, le=500)
    dims: Dims = Field(default_factory=Dims)
    # Title + short text of the neighbouring slides, so the new one fits the story.
    context: list[dict] = Field(default_factory=list, max_length=12)
    llm_provider: Optional[str] = None
    llm_model: Optional[str] = None


class QualityRequest(BaseModel):
    slides: list[dict] = Field(max_length=200)
    theme: Optional[dict] = None
    dims: Dims = Field(default_factory=Dims)
    fix: bool = False


@router.post("/source")
async def import_source(
    auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)],
    file: UploadFile = File(...),
):
    """Read source notes without invoking a model, creating a document or storing the upload."""
    data = await file.read(MAX_SOURCE_BYTES + 1)
    if len(data) > MAX_SOURCE_BYTES:
        raise HTTPException(413, "Il file supera il limite di 10 MB.")
    filename = (file.filename or "appunti.txt").replace("\\", "/").rsplit("/", 1)[-1]
    try:
        text = await extract_notes(data, filename)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except Exception as exc:
        logger.warning("Presentation source extraction failed: %s", type(exc).__name__)
        raise HTTPException(422, "Non è stato possibile leggere il file. Prova a esportarlo come Markdown o TXT.") from exc
    return {"filename": filename, "text": text, "char_count": len(text), "max_chars": MAX_SOURCE_CHARS}


async def _billing_context(db: AsyncSession, auth: StudentOrTeacher) -> dict:
    if not auth.is_student:
        return {"tenant_id": auth.teacher.tenant_id, "teacher_id": auth.teacher.id, "class_id": None,
                "session_id": None, "student_id": None, "school_grade": None}
    context = {"tenant_id": auth.student.tenant_id, "teacher_id": None, "class_id": None,
               "session_id": auth.student.session_id, "student_id": auth.student.id, "school_grade": None}
    row = (await db.execute(
        select(Session, Class).join(Class, Session.class_id == Class.id).where(Session.id == auth.student.session_id)
    )).first()
    if row:
        session_obj, class_obj = row
        context.update(teacher_id=class_obj.teacher_id, class_id=class_obj.id, session_id=session_obj.id,
                       school_grade=class_obj.school_grade)
    return context


def _outline_slide_count(outline: Optional[dict]) -> int:
    return len(outline.get("slides") or []) if isinstance(outline, dict) else 0


@router.get("/templates")
async def list_templates(auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)]):
    return {
        "themes": theme_catalog(),
        "layouts": studio.layout_catalog(),
        "fonts": [key for key in FONT_CHOICES],
        "densities": {key: {"max_points": rule["max_points"], "max_words": rule["max_words"], "label": rule["label"]}
                      for key, rule in studio.DENSITY_RULES.items()},
    }


@router.post("/outline")
async def generate_outline(
    payload: OutlineRequest,
    http_request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)],
):
    """Write (mode=create), revise (mode=revise) or rewrite one slide of (mode=slide) the outline."""
    brief = payload.brief.model_dump()
    language = get_ui_language(http_request)
    billing = await _billing_context(db, auth)
    if not await credit_service.check_availability(
        db, billing["tenant_id"], 0.002, billing["teacher_id"], billing["class_id"], billing["session_id"], billing["student_id"]
    ):
        raise HTTPException(status_code=402, detail="Credit limit exceeded")

    grade_instruction = get_school_grade_instruction(billing["school_grade"]) if billing["school_grade"] else ""
    previous = studio.normalize_outline(payload.outline, brief["density"]) if _outline_slide_count(payload.outline) else None
    if payload.mode != "create" and not previous:
        raise HTTPException(status_code=400, detail="Serve la scaletta da modificare")
    if payload.mode == "slide" and (payload.slide_index is None or not 0 <= payload.slide_index < len(previous["slides"])):
        raise HTTPException(status_code=400, detail="Slide non valida")
    if payload.mode == "revise" and not payload.instruction.strip():
        raise HTTPException(status_code=400, detail="Scrivi cosa vuoi cambiare nella scaletta")

    if payload.mode == "create":
        prompt = studio.build_outline_prompt(brief, language, grade_instruction)
        max_tokens = 9000
    elif payload.mode == "revise":
        prompt = studio.build_revise_prompt(brief, previous, payload.instruction.strip(), language, grade_instruction)
        max_tokens = 9000
    else:
        prompt = studio.build_slide_prompt(brief, previous, payload.slide_index, payload.instruction.strip(), language, grade_instruction)
        max_tokens = 1800

    provider, model = await model_selection.resolve_scoped(db, "documents", payload.llm_provider, payload.llm_model)
    responses = []
    parsed: Optional[dict] = None
    last_error: Optional[Exception] = None
    if payload.mode == "create":
        usage = agents.UsageLog()

        async def generate(prompt, system, tokens, temperature):
            return await llm_service.generate(
                messages=[{"role": "user", "content": prompt}], system_prompt=system,
                provider=provider, model=model, temperature=temperature, max_tokens=tokens, allow_web_search=False,
            )

        try:
            async for event in agents.run_create_pipeline(brief, language, generate, usage, grade_instruction):
                if event["type"] == "done":
                    parsed = event["outline"]
        except Exception as exc:
            last_error = exc
        responses.extend(usage.responses)
    messages = [{"role": "user", "content": prompt}]
    for attempt in range(0 if payload.mode == "create" else 2):
        try:
            response = await llm_service.generate(
                messages=messages,
                system_prompt=studio.OUTLINE_SYSTEM_PROMPT,
                provider=provider,
                model=model,
                temperature=0.5 if attempt == 0 else 0.2,
                max_tokens=min(32000, max_tokens * (attempt + 1)),
                allow_web_search=False,
            )
            responses.append(response)
            candidate = _extract_json_object(response.content)
            if payload.mode == "slide":
                parsed = {**previous, "slides": [
                    studio.normalize_slide(candidate, brief["density"], keep_id=slide["id"]) if index == payload.slide_index else slide
                    for index, slide in enumerate(previous["slides"])
                ]}
            else:
                parsed = studio.normalize_outline(candidate, brief["density"], previous)
            break
        except Exception as exc:  # unparsable / empty: one stricter retry
            last_error = exc
            logger.warning("Presentation outline attempt %s failed: %s", attempt + 1, exc)
            messages = [{"role": "user", "content": prompt + "\n\nIMPORTANTE: rispondi esclusivamente con JSON valido e completo, senza testo prima o dopo."}]

    if responses:
        prompt_tokens = sum(r.prompt_tokens for r in responses)
        completion_tokens = sum(r.completion_tokens for r in responses)
        real_provider = responses[-1].provider or provider
        real_model = responses[-1].model or model
        await safe_track_usage(
            db, billing["tenant_id"], real_provider, real_model,
            credit_service.calculate_cost_for_model(real_provider, real_model, prompt_tokens, completion_tokens),
            enrich_usage_with_environmental_impact({
                "type": "presentation_outline",
                "mode": payload.mode,
                "prompt_tokens": prompt_tokens,
                "completion_tokens": completion_tokens,
                "total_tokens": prompt_tokens + completion_tokens,
            }, provider=real_provider, model=real_model),
            billing["teacher_id"], billing["class_id"], billing["session_id"], billing["student_id"],
            context="presentation_outline",
        )
    if parsed is None:
        logger.error("Presentation outline failed: %s", last_error)
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY,
                            detail="Non è stato possibile completare la scaletta. I materiali sono conservati: riprova la generazione.")
    return parsed


def _outline_stream_progress(event: dict, state: background_jobs.ProgressState) -> None:
    if isinstance(event.get("progress"), (int, float)):
        state.progress = float(event["progress"])
    if event.get("label"):
        state.label = str(event["label"])
    if event.get("type") == "error":
        state.label = str(event.get("detail") or "Errore")[:200]


@router.post("/outline-stream")
async def stream_outline(
    payload: OutlineRequest,
    http_request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)],
):
    """Multi-agent outline (mode=create) or whole-outline revision (mode=revise), streamed as NDJSON.

    Runs as a background job so it survives page changes, and keeps bytes flowing so proxies
    (Cloudflare 524 after ~100 s of silence) never cut long-document generations.
    Events: phase / plan / slide / done / error (see app.services.presentation_agents).
    """
    if payload.mode == "slide":
        raise HTTPException(status_code=400, detail="Usa /outline per riscrivere una sola slide")
    brief = payload.brief.model_dump()
    language = get_ui_language(http_request)
    billing = await _billing_context(db, auth)
    if not await credit_service.check_availability(
        db, billing["tenant_id"], 0.01, billing["teacher_id"], billing["class_id"], billing["session_id"], billing["student_id"]
    ):
        raise HTTPException(status_code=402, detail="Credit limit exceeded")
    grade_instruction = get_school_grade_instruction(billing["school_grade"]) if billing["school_grade"] else ""
    previous = None
    if payload.mode == "revise":
        previous = studio.normalize_outline(payload.outline, brief["density"]) if _outline_slide_count(payload.outline) else None
        if not previous:
            raise HTTPException(status_code=400, detail="Serve la scaletta da modificare")
        if not payload.instruction.strip():
            raise HTTPException(status_code=400, detail="Scrivi cosa vuoi cambiare nella scaletta")
    elif not brief["topic"].strip() and not brief["source_text"].strip():
        raise HTTPException(status_code=400, detail="Descrivi l'argomento o incolla il materiale")
    provider, model = await model_selection.resolve_scoped(db, "documents", payload.llm_provider, payload.llm_model)

    usage = agents.UsageLog()

    async def generate(prompt: str, system: str, max_tokens: int, temperature: float):
        return await llm_service.generate(
            messages=[{"role": "user", "content": prompt}],
            system_prompt=system,
            provider=provider,
            model=model,
            temperature=temperature,
            max_tokens=max_tokens,
            allow_web_search=False,
        )

    async def bill() -> None:
        if not usage.responses:
            return
        real_provider = usage.responses[-1].provider or provider
        real_model = usage.responses[-1].model or model
        try:
            async with AsyncSessionLocal() as session:
                await safe_track_usage(
                    session, billing["tenant_id"], real_provider, real_model,
                    credit_service.calculate_cost_for_model(real_provider, real_model, usage.prompt_tokens, usage.completion_tokens),
                    enrich_usage_with_environmental_impact({
                        "type": "presentation_outline",
                        "mode": payload.mode,
                        "calls": len(usage.responses),
                        "prompt_tokens": usage.prompt_tokens,
                        "completion_tokens": usage.completion_tokens,
                        "total_tokens": usage.prompt_tokens + usage.completion_tokens,
                    }, provider=real_provider, model=real_model),
                    billing["teacher_id"], billing["class_id"], billing["session_id"], billing["student_id"],
                    context="presentation_outline",
                )
        except Exception:
            logger.exception("Presentation outline: usage tracking failed")

    async def stream():
        try:
            if payload.mode == "create":
                events = agents.run_create_pipeline(brief, language, generate, usage, grade_instruction)
            else:
                events = agents.run_revise(brief, previous, payload.instruction.strip(), language, generate, usage, grade_instruction)
            async for event in events:
                yield agents.event_line(event)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.exception("Presentation outline pipeline failed: %s", exc)
            yield agents.event_line({
                "type": "error",
                "detail": "Non è stato possibile completare la scaletta. I materiali sono conservati: riprova la generazione.",
            })
        finally:
            await asyncio.shield(bill())

    topic = (brief["topic"] or brief["source_text"]).strip()
    job_id = await background_jobs.start_stream_job(
        background_jobs.JobOwner.from_actor(auth),
        kind="presentation_outline",
        title="Presentazione con l'AI" if payload.mode == "create" else "Revisione della scaletta",
        description=topic[:300],
        route="module:documents" if auth.is_student else "/teacher/documents",
        stream=stream(),
        event_format="ndjson",
        progress_fn=_outline_stream_progress,
        expected_seconds=120.0 if len(brief["source_text"]) > 8000 else 60.0,
    )
    return background_jobs.stream_response(job_id, "application/x-ndjson")


@router.post("/preview")
async def preview_templates(
    payload: PreviewRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)],
):
    """Deterministic, free: render a few outline slides with several themes (catalogue or «user:<id>») for the gallery."""
    if not _outline_slide_count(payload.outline):
        raise HTTPException(status_code=400, detail="Scaletta vuota")
    outline = studio.normalize_outline(payload.outline, "dettagliata", payload.outline)
    theme_ids = payload.theme_ids or [t["id"] for t in theme_catalog()]
    previews = {}
    for theme_id in theme_ids:
        theme = await _requested_theme(db, auth, theme_id, payload.options, missing_ok=True)
        if theme is None:
            continue
        rendered = studio.render_outline(outline, theme_id, payload.options, payload.dims.width, payload.dims.height,
                                         payload.slide_indexes, theme=theme)
        previews[theme_id if theme_id.startswith("user:") else rendered["theme"]["id"]] = rendered["slides"]
    return {"previews": previews}


@router.post("/render")
async def render_presentation(
    payload: RenderRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)],
):
    """Deterministic, free: the approved outline + chosen theme → editable deck + quality report."""
    if not _outline_slide_count(payload.outline):
        raise HTTPException(status_code=400, detail="Scaletta vuota")
    # "dettagliata" = most permissive limits: the user already approved this text, don't trim it.
    outline = studio.normalize_outline(payload.outline, "dettagliata", payload.outline)
    theme = await _requested_theme(db, auth, payload.theme_id, payload.options)
    rendered = studio.render_outline(outline, payload.theme_id, payload.options, payload.dims.width, payload.dims.height,
                                     payload.slide_indexes, theme=theme)
    return {**rendered, "format": payload.format}


@router.post("/quality")
async def check_quality(payload: QualityRequest, auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)]):
    """Run the slide quality pass on arbitrary slides (optionally fixing them)."""
    slides = json.loads(json.dumps(payload.slides))  # deep copy: never mutate the request model
    issues = check_and_fix_slides(slides, payload.dims.width, payload.dims.height, theme_from_deck(payload.theme), fix=payload.fix)
    return {"issues": issues, "slides": slides if payload.fix else None}


@router.post("/retheme")
async def retheme_presentation(
    payload: RethemeRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)],
):
    """Deterministic, free: apply another theme (catalogue, «user:<id>» or the deck's own custom one) to a deck."""
    if payload.theme_id == "custom" and payload.custom:
        theme = resolve_theme("custom", payload.options, payload.custom)
        if payload.saved_id:
            theme["saved_id"] = payload.saved_id[:64]
    else:
        theme = await _requested_theme(db, auth, payload.theme_id, payload.options)
    slides, issues = studio.apply_theme(payload.slides, theme, payload.dims.width, payload.dims.height)
    return {"theme": deck_theme_ref(theme), "resolved_theme": theme, "slides": slides, "quality": issues}


@router.post("/images")
async def generate_slide_image(
    payload: ImageRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)],
):
    """One contextual illustration for a slide image slot, in a style consistent with the deck theme."""
    billing = await _billing_context(db, auth)
    if not await credit_service.check_availability(
        db, billing["tenant_id"], 0.02, billing["teacher_id"], billing["class_id"], billing["session_id"], billing["student_id"]
    ):
        raise HTTPException(status_code=402, detail="Credit limit exceeded")
    prompt = studio.slide_image_prompt(payload.prompt, payload.deck_title, payload.slide_title, theme_from_deck(payload.theme))
    provider, model = model_roles.pair_for("image.generation")
    try:
        image_url = await llm_service.generate_image(prompt, provider=model)
    except Exception as exc:
        logger.warning("Slide image generation failed: %s", exc)
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail="Immagine non generata: riprova.")
    cost = credit_service.calculate_cost_for_model(provider, model, 0, 0, image_count=1)
    await safe_track_usage(
        db, billing["tenant_id"], provider, model, cost,
        enrich_usage_with_environmental_impact({"type": "presentation_image", "prompt": payload.prompt, "image_count": 1},
                                               provider=provider, model=model),
        billing["teacher_id"], billing["class_id"], billing["session_id"], billing["student_id"],
        context="presentation_image",
    )
    return {"url": image_url}


@router.post("/new-slide")
async def new_slide(
    payload: NewSlideRequest,
    http_request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)],
):
    """One new slide in the deck's own theme. With a short description the model writes its content;
    without one it is an empty, themed slide (title + bullet layout) ready to be edited."""
    theme = theme_from_deck(payload.theme) or resolve_theme("aula", {})
    description = payload.description.strip()
    raw: dict = {"layout": "title_bullets", "title": "Nuova slide", "points": []}
    responses = []
    billing = await _billing_context(db, auth)
    if description:
        if not await credit_service.check_availability(
            db, billing["tenant_id"], 0.002, billing["teacher_id"], billing["class_id"], billing["session_id"], billing["student_id"]
        ):
            raise HTTPException(status_code=402, detail="Credit limit exceeded")
        language = get_ui_language(http_request)
        grade_instruction = get_school_grade_instruction(billing["school_grade"]) if billing["school_grade"] else ""
        neighbours = json.dumps(payload.context, ensure_ascii=False)[:6000]
        prompt = (
            f"Lingua dei contenuti: {language}\n{grade_instruction}\n"
            f"Presentazione: {payload.deck_title or 'senza titolo'}\n"
            f"Slide vicine (titolo e testo, nell'ordine; la nuova va in posizione {payload.index + 1}): {neighbours}\n\n"
            f"{studio.LAYOUT_GUIDE}\n"
            "Scrivi UNA nuova slide, coerente per tono, lessico e livello con le slide vicine e senza ripeterle. "
            "Non usare i layout cover, image_full e image_split. Usa SOLO ciò che serve a quanto richiesto.\n"
            f"Descrizione di ciò che deve contenere: {description}\n"
            f"Restituisci solo l'oggetto JSON della slide: {studio.SLIDE_SCHEMA}"
        )
        provider, model = await model_selection.resolve_scoped(db, "documents", payload.llm_provider, payload.llm_model)
        last_error: Optional[Exception] = None
        for attempt in range(2):
            try:
                response = await llm_service.generate(
                    messages=[{"role": "user", "content": prompt}], system_prompt=studio.OUTLINE_SYSTEM_PROMPT,
                    provider=provider, model=model, temperature=0.5 if attempt == 0 else 0.2,
                    max_tokens=1800, allow_web_search=False,
                )
                responses.append(response)
                raw = _extract_json_object(response.content)
                if raw.get("layout") in ("cover", "image_split", "image_full"):
                    raw["layout"] = "title_bullets"
                last_error = None
                break
            except Exception as exc:  # unparsable: one stricter retry
                last_error = exc
                prompt += "\n\nIMPORTANTE: rispondi esclusivamente con JSON valido, senza testo prima o dopo."
        if responses:
            prompt_tokens = sum(r.prompt_tokens for r in responses)
            completion_tokens = sum(r.completion_tokens for r in responses)
            real_provider = responses[-1].provider or provider
            real_model = responses[-1].model or model
            await safe_track_usage(
                db, billing["tenant_id"], real_provider, real_model,
                credit_service.calculate_cost_for_model(real_provider, real_model, prompt_tokens, completion_tokens),
                enrich_usage_with_environmental_impact({
                    "type": "presentation_new_slide", "prompt_tokens": prompt_tokens,
                    "completion_tokens": completion_tokens, "total_tokens": prompt_tokens + completion_tokens,
                }, provider=real_provider, model=real_model),
                billing["teacher_id"], billing["class_id"], billing["session_id"], billing["student_id"],
                context="presentation_new_slide",
            )
        if last_error is not None:
            logger.error("New slide failed: %s", last_error)
            raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail="Non è stato possibile scrivere la slide: riprova.")
    outline_slide = studio.normalize_slide(raw, "dettagliata")
    rendered = render_outline_slide(outline_slide, payload.index, payload.dims.width, payload.dims.height, theme)
    check_and_fix_slides([rendered], payload.dims.width, payload.dims.height, theme)
    return {"slide": rendered}


# ── Saved slide styles ───────────────────────────────────────────────────────

class StyleBody(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    style: dict


class ApplyStyleRequest(BaseModel):
    slides: list[dict] = Field(max_length=200)
    style: dict
    slide_ids: Optional[list[str]] = None  # None = whole deck
    theme: Optional[dict] = None
    dims: Dims = Field(default_factory=Dims)


def _style_owner_filter(auth: StudentOrTeacher):
    if auth.is_student:
        return PresentationStyle.owner_student_id == auth.student.id
    return PresentationStyle.owner_user_id == auth.teacher.id


def _style_out(row: PresentationStyle) -> dict:
    return {"id": str(row.id), "name": row.name, "style": row.style_json or {},
            "updated_at": row.updated_at.isoformat() if row.updated_at else None}


async def _own_style(db: AsyncSession, auth: StudentOrTeacher, style_id: str) -> PresentationStyle:
    try:
        key = UUID(style_id)
    except ValueError:
        raise HTTPException(status_code=404, detail="Stile non trovato")
    row = (await db.execute(select(PresentationStyle).where(PresentationStyle.id == key, _style_owner_filter(auth)))).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Stile non trovato")
    return row


@router.get("/styles")
async def list_styles(db: Annotated[AsyncSession, Depends(get_db)], auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)]):
    rows = (await db.execute(select(PresentationStyle).where(_style_owner_filter(auth)).order_by(PresentationStyle.updated_at.desc()).limit(100))).scalars().all()
    return {"styles": [_style_out(row) for row in rows], "fonts": styles_service.STYLE_PRESET_FONTS}


@router.post("/styles")
async def create_style(payload: StyleBody, db: Annotated[AsyncSession, Depends(get_db)], auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)]):
    style = styles_service.normalize_style(payload.style)
    if not style:
        raise HTTPException(status_code=422, detail="Lo stile è vuoto: scegli almeno uno sfondo, un colore o un carattere")
    tenant_id = auth.student.tenant_id if auth.is_student else auth.teacher.tenant_id
    row = PresentationStyle(tenant_id=tenant_id, name=payload.name.strip()[:120], style_json=style,
                            owner_student_id=auth.student.id if auth.is_student else None,
                            owner_user_id=None if auth.is_student else auth.teacher.id)
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return _style_out(row)


@router.put("/styles/{style_id}")
async def update_style(style_id: str, payload: StyleBody, db: Annotated[AsyncSession, Depends(get_db)], auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)]):
    row = await _own_style(db, auth, style_id)
    style = styles_service.normalize_style(payload.style)
    if not style:
        raise HTTPException(status_code=422, detail="Lo stile è vuoto: scegli almeno uno sfondo, un colore o un carattere")
    row.name = payload.name.strip()[:120]
    row.style_json = style
    await db.commit()
    await db.refresh(row)
    return _style_out(row)


@router.delete("/styles/{style_id}")
async def delete_style(style_id: str, db: Annotated[AsyncSession, Depends(get_db)], auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)]):
    row = await _own_style(db, auth, style_id)
    await db.delete(row)
    await db.commit()
    return {"ok": True}


@router.post("/apply-style")
async def apply_style(payload: ApplyStyleRequest, auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)]):
    """Deterministic and free: background / fonts / sizes / colours onto one slide, a selection or the deck."""
    style = styles_service.normalize_style(payload.style)
    if not style:
        raise HTTPException(status_code=422, detail="Lo stile è vuoto")
    slides, changed = styles_service.apply_style(payload.slides, style, payload.dims.width, payload.dims.height,
                                                theme_from_deck(payload.theme), payload.slide_ids)
    return {"slides": slides, "changed": changed, "style": style}


# ── Layout editor: previews, re-layout, picture bands ───────────────────────

class LayoutPreviewRequest(BaseModel):
    slide: dict
    index: int = Field(0, ge=0, le=500)
    theme: Optional[dict] = None
    dims: Dims = Field(default_factory=Dims)
    layouts: Optional[list[str]] = Field(None, max_length=80)


class SlideImageSpec(BaseModel):
    prompt: str = Field(min_length=2, max_length=1200)
    position: Literal["left", "right", "top", "full", "frame"] = "right"


class RelayoutRequest(BaseModel):
    slide: dict
    layout: Optional[str] = Field(None, max_length=40)
    index: int = Field(0, ge=0, le=500)
    theme: Optional[dict] = None
    dims: Dims = Field(default_factory=Dims)
    image: Optional[SlideImageSpec] = None
    adapt: bool = False
    deck_title: str = Field("", max_length=200)
    llm_provider: Optional[str] = Field(None, max_length=20)
    llm_model: Optional[str] = Field(None, max_length=120)


_IMAGE_SLOT_PREFIX = "golinelli-image-slot:"


@router.post("/layout-previews")
async def layout_previews(payload: LayoutPreviewRequest, auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)]):
    """Deterministic, free: the current slide's own content rendered in every layout, for the layout picker.
    Pictures travel once (``image_sources``); previews reference them by slot to keep the answer light."""
    from app.services.presentation_content import compact_content, slide_content, theme_for_slide
    from app.services.presentation_layouts import LAYOUT_CATEGORIES, LAYOUTS as ALL_LAYOUTS, fit_problems

    width, height = payload.dims.width, payload.dims.height
    theme = theme_for_slide(payload.theme, payload.slide, width, height)
    content = slide_content(payload.slide, width, height)
    sources = list(content.get("image_urls") or [])
    keys = [key for key in (payload.layouts or list(ALL_LAYOUTS)) if key in ALL_LAYOUTS]
    previews = []
    for key in keys:
        preview_content = dict(content)
        if ALL_LAYOUTS[key].get("image") and not preview_content["image_prompt"]:
            preview_content["image_prompt"] = content["title"] or "immagine"
        rendered = render_outline_slide({**preview_content, "layout": key, "id": "preview"}, payload.index, width, height, theme, strict=True)
        for block in rendered["blocks"]:
            if block.get("type") == "image" and block.get("content") in sources:
                block["content"] = _IMAGE_SLOT_PREFIX + str(sources.index(block["content"]))
        spec = ALL_LAYOUTS[key]
        previews.append({"id": key, "label": spec["label"], "category": spec.get("category", "testo"),
                         "image": bool(spec.get("image")), "problems": fit_problems(key, content), "blocks": rendered["blocks"]})
    return {
        "current": payload.slide.get("layout") if payload.slide.get("layout") in ALL_LAYOUTS and not payload.slide.get("customized") else None,
        "categories": LAYOUT_CATEGORIES,
        "content": compact_content(content),
        "image_sources": sources,
        "previews": previews,
        # The theme's favourite layouts lead «Consigliati» in the panel.
        "preferred": [key for key in ((theme.get("style") or {}).get("layouts") or []) if key in ALL_LAYOUTS],
    }


async def _adapt_content(db: AsyncSession, auth: StudentOrTeacher, billing: dict, *, content: dict, layout: str,
                         deck_title: str, language: str, provider_hint: Optional[str], model_hint: Optional[str]) -> dict:
    """One short call: rewrite the slide's content for the chosen layout (same meaning, the fields it needs)."""
    from app.services.presentation_content import compact_content
    from app.services.presentation_layouts import LAYOUTS as ALL_LAYOUTS

    if not await credit_service.check_availability(
        db, billing["tenant_id"], 0.002, billing["teacher_id"], billing["class_id"], billing["session_id"], billing["student_id"]
    ):
        raise HTTPException(status_code=402, detail="Credit limit exceeded")
    spec = ALL_LAYOUTS[layout]
    prompt = (
        f"Lingua dei contenuti: {language}\nPresentazione: {deck_title or 'senza titolo'}\n"
        f"Contenuto attuale della slide: {json.dumps(compact_content(content), ensure_ascii=False)[:6000]}\n\n"
        f"Nuovo layout: {layout} — {spec['guide']}\n"
        "Riscrivi il contenuto per questo layout: stesso significato e stesse informazioni, nei campi che il layout usa, "
        "rispettando il numero di elementi indicato; condensa o dividi le frasi, sposta nelle note ciò che non entra. "
        "Non inventare dati, numeri o citazioni che non ci sono.\n"
        f"Restituisci solo l'oggetto JSON della slide: {studio.SLIDE_SCHEMA}"
    )
    provider, model = await model_selection.resolve_scoped(db, "documents", provider_hint, model_hint)
    response = await llm_service.generate(messages=[{"role": "user", "content": prompt}], system_prompt=studio.OUTLINE_SYSTEM_PROMPT,
                                          provider=provider, model=model, temperature=0.3, max_tokens=2000, allow_web_search=False)
    real_provider, real_model = response.provider or provider, response.model or model
    await safe_track_usage(
        db, billing["tenant_id"], real_provider, real_model,
        credit_service.calculate_cost_for_model(real_provider, real_model, response.prompt_tokens, response.completion_tokens),
        enrich_usage_with_environmental_impact({
            "type": "presentation_relayout", "prompt_tokens": response.prompt_tokens, "completion_tokens": response.completion_tokens,
            "total_tokens": response.prompt_tokens + response.completion_tokens,
        }, provider=real_provider, model=real_model),
        billing["teacher_id"], billing["class_id"], billing["session_id"], billing["student_id"], context="presentation_relayout",
    )
    raw = _extract_json_object(response.content)
    adapted = studio.normalize_slide({**raw, "layout": layout}, "dettagliata")
    adapted["image_urls"] = content.get("image_urls") or []
    if not adapted.get("image_prompt"):
        adapted["image_prompt"] = content.get("image_prompt") or ""
    return adapted


@router.post("/relayout")
async def relayout(
    payload: RelayoutRequest,
    http_request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)],
):
    """Same slide, another arrangement. Deterministic and free, unless ``adapt`` asks the model to rewrite the
    content for the layout. With ``image`` the slide makes room for a picture in that band (generated by the
    editor as soon as the slide comes back: the slot is flagged ``autoGenerate``)."""
    from app.services.presentation_content import relayout_slide, slide_content, theme_for_slide
    from app.services.presentation_layouts import LAYOUTS as ALL_LAYOUTS, fit_problems
    from app.services.presentation_slide_agent import IMAGE_POSITIONS

    width, height = payload.dims.width, payload.dims.height
    layout = IMAGE_POSITIONS[payload.image.position] if payload.image else payload.layout
    if layout not in ALL_LAYOUTS:
        raise HTTPException(status_code=400, detail="Layout sconosciuto")
    theme = theme_for_slide(payload.theme, payload.slide, width, height)
    content = slide_content(payload.slide, width, height)
    if payload.image:
        content["image_prompt"] = payload.image.prompt.strip()[:400]
        content["image_urls"] = []
    adapted = False
    if payload.adapt:
        billing = await _billing_context(db, auth)
        try:
            content = await _adapt_content(db, auth, billing, content=content, layout=layout, deck_title=payload.deck_title,
                                           language=get_ui_language(http_request), provider_hint=payload.llm_provider,
                                           model_hint=payload.llm_model)
            adapted = True
        except HTTPException:
            raise
        except Exception as exc:
            logger.warning("Relayout adapt failed: %s", exc)
            raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail="Non sono riuscito ad adattare il testo: riprova.")
    slide, problems = relayout_slide(payload.slide, layout, index=payload.index, width=width, height=height, theme=theme, content=content)
    if payload.image:
        for block in slide["blocks"]:
            if block.get("type") == "image" and not block.get("assetRole") and "placehold.co" in str(block.get("content") or ""):
                block["autoGenerate"] = True
                break
    if adapted:
        slide["speakerNotes"] = "\n".join(filter(None, [str(payload.slide.get("speakerNotes") or "").strip(),
                                                        str(content.get("notes") or "").strip()]))[:3000]
    check_and_fix_slides([slide], width, height, theme)
    return {"slide": slide, "layout": layout, "problems": fit_problems(layout, content) if not adapted else [], "adapted": adapted}


# ── Slide agent: plan → apply → look → fix (streamed) ───────────────────────

class AgentRequest(BaseModel):
    prompt: str = Field(min_length=1, max_length=4000)
    title: str = Field("", max_length=200)
    slides: list[dict] = Field(max_length=120)
    theme: Optional[dict] = None
    dims: Dims = Field(default_factory=Dims)
    scope: Literal["slide", "selection", "deck"] = "deck"
    current_slide_id: Optional[str] = Field(None, max_length=80)
    selected_slide_ids: list[str] = Field(default_factory=list, max_length=120)
    history: list[dict] = Field(default_factory=list, max_length=12)
    rounds: int = Field(3, ge=1, le=3)
    llm_provider: Optional[str] = Field(None, max_length=20)
    llm_model: Optional[str] = Field(None, max_length=120)


def _agent_progress(event: dict, state: background_jobs.ProgressState) -> None:
    if isinstance(event.get("progress"), (int, float)):
        state.progress = float(event["progress"])
    if event.get("label"):
        state.label = str(event["label"])[:200]
    if event.get("type") == "error":
        state.label = str(event.get("detail") or "Errore")[:200]


@router.post("/agent-stream")
async def slide_agent_stream(
    payload: AgentRequest,
    http_request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)],
):
    """The slide agent (see app.services.presentation_slide_agent), streamed as NDJSON from a background job.
    Events: step / plan / applied / review (with a preview of what the critic saw) / done (patch) / error."""
    from app.services import presentation_slide_agent as slide_agent
    from app.services.visual_comprehension import image_part

    if not payload.slides:
        raise HTTPException(status_code=400, detail="La presentazione è vuota")
    billing = await _billing_context(db, auth)
    if not await credit_service.check_availability(
        db, billing["tenant_id"], 0.01, billing["teacher_id"], billing["class_id"], billing["session_id"], billing["student_id"]
    ):
        raise HTTPException(status_code=402, detail="Credit limit exceeded")
    language = get_ui_language(http_request)
    provider, model = await model_selection.resolve_scoped(db, "documents", payload.llm_provider, payload.llm_model)
    critic_provider, critic_model = model_roles.pair_for("presentations.critic")
    usage = slide_agent.Usage()

    async def director(prompt: str, system: str, max_tokens: int):
        response = await asyncio.wait_for(llm_service.generate(
            messages=[{"role": "user", "content": prompt}], system_prompt=system, provider=provider, model=model,
            temperature=0.3, max_tokens=max_tokens, allow_web_search=False,
        ), timeout=180)
        usage.add(response, provider, model)
        return response

    async def critic(prompt: str, system: str, image: str):
        response = await asyncio.wait_for(llm_service.generate(
            messages=[{"role": "user", "content": [{"type": "text", "text": prompt}, image_part(critic_provider, image)]}],
            system_prompt=system, provider=critic_provider, model=critic_model, temperature=0.2, max_tokens=1800,
            allow_web_search=False,
        ), timeout=120)
        usage.add(response, critic_provider, critic_model)
        return response

    async def bill() -> None:
        groups: dict[tuple[str, str], list[int]] = {}
        for prov, mod, prompt_tokens, completion_tokens in usage.calls:
            totals = groups.setdefault((prov, mod), [0, 0, 0])
            totals[0] += prompt_tokens
            totals[1] += completion_tokens
            totals[2] += 1
        try:
            async with AsyncSessionLocal() as session:
                for (prov, mod), (prompt_tokens, completion_tokens, calls) in groups.items():
                    await safe_track_usage(
                        session, billing["tenant_id"], prov, mod,
                        credit_service.calculate_cost_for_model(prov, mod, prompt_tokens, completion_tokens),
                        enrich_usage_with_environmental_impact({
                            "type": "presentation_agent", "calls": calls, "prompt_tokens": prompt_tokens,
                            "completion_tokens": completion_tokens, "total_tokens": prompt_tokens + completion_tokens,
                        }, provider=prov, model=mod),
                        billing["teacher_id"], billing["class_id"], billing["session_id"], billing["student_id"],
                        context="presentation_agent",
                    )
        except Exception:
            logger.exception("Slide agent: usage tracking failed")

    async def stream():
        try:
            async for event in slide_agent.run_agent(
                request=payload.prompt.strip(), title=payload.title, slides=payload.slides, theme=payload.theme,
                width=payload.dims.width, height=payload.dims.height, scope=payload.scope,
                current_id=payload.current_slide_id, selected_ids=payload.selected_slide_ids,
                history=[h for h in payload.history if isinstance(h, dict)], language=language,
                director=director, critic=critic, usage=usage, rounds=payload.rounds,
            ):
                yield slide_agent.event_line(event)
        except asyncio.CancelledError:
            raise
        except ValueError as exc:
            yield slide_agent.event_line({"type": "error", "detail": str(exc)[:300]})
        except Exception as exc:
            logger.exception("Slide agent failed: %s", exc)
            yield slide_agent.event_line({"type": "error", "detail": "L'assistente non è riuscito a completare la modifica: riprova."})
        finally:
            await asyncio.shield(bill())

    job_id = await background_jobs.start_stream_job(
        background_jobs.JobOwner.from_actor(auth),
        kind="presentation_agent",
        title="Assistente presentazione",
        description=payload.prompt.strip()[:300],
        route="module:documents" if auth.is_student else "/teacher/documents",
        stream=stream(),
        event_format="ndjson",
        progress_fn=_agent_progress,
        expected_seconds=90.0 if payload.scope == "deck" else 45.0,
    )
    return background_jobs.stream_response(job_id, "application/x-ndjson")


# ── User themes: full themes saved by teachers / students, shareable ────────

THEME_VISIBILITY = ("private", "colleagues", "school")


class ThemeBody(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    spec: dict
    visibility: Literal["private", "colleagues", "school"] = "private"
    shared_user_ids: list[str] = Field(default_factory=list, max_length=200)


class DeriveThemeRequest(BaseModel):
    slides: list[dict] = Field(max_length=200)
    theme: Optional[dict] = None
    dims: Dims = Field(default_factory=Dims)
    name: str = Field("", max_length=80)


def _actor_tenant(auth: StudentOrTeacher):
    return auth.student.tenant_id if auth.is_student else auth.teacher.tenant_id


def _theme_owned_by(auth: StudentOrTeacher):
    if auth.is_student:
        return PresentationTheme.owner_student_id == auth.student.id
    return PresentationTheme.owner_user_id == auth.teacher.id


def _theme_visible_to(auth: StudentOrTeacher):
    """Own themes, the school's, and (teachers) those shared with them by name."""
    from sqlalchemy import and_, or_
    shared = [and_(PresentationTheme.tenant_id == _actor_tenant(auth), PresentationTheme.visibility == "school")]
    if not auth.is_student:
        shared.append(and_(PresentationTheme.visibility == "colleagues",
                           PresentationTheme.shared_user_ids.contains([str(auth.teacher.id)])))
    return or_(_theme_owned_by(auth), *shared)


def _is_theme_owner(row: PresentationTheme, auth: StudentOrTeacher) -> bool:
    return row.owner_student_id == auth.student.id if auth.is_student else row.owner_user_id == auth.teacher.id


async def _owner_names(db: AsyncSession, rows: list[PresentationTheme]) -> dict:
    from app.models.user import User
    ids = {row.owner_user_id for row in rows if row.owner_user_id}
    if not ids:
        return {}
    users = (await db.execute(select(User).where(User.id.in_(ids)))).scalars().all()
    return {u.id: (" ".join(p for p in (u.first_name, u.last_name) if p) or u.email) for u in users}


def _theme_out(row: PresentationTheme, auth: StudentOrTeacher, owners: dict) -> dict:
    mine = _is_theme_owner(row, auth)
    spec = row.spec_json or {}
    resolved = resolve_theme("custom", {}, spec)
    resolved["saved_id"] = str(row.id)
    return {
        "id": str(row.id), "theme_id": f"user:{row.id}", "name": row.name, "spec": spec, "resolved": resolved,
        "deck_theme": deck_theme_ref(resolved), "mine": mine, "visibility": row.visibility,
        "shared_user_ids": list(row.shared_user_ids or []) if mine else [],
        "owner_name": None if mine else owners.get(row.owner_user_id) or "Studente",
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


async def _requested_theme(db: AsyncSession, auth: StudentOrTeacher, theme_id: str, options: Optional[dict], *,
                           missing_ok: bool = False) -> Optional[dict]:
    """A catalogue theme id, or «user:<uuid>» for a saved theme the caller can see."""
    if not str(theme_id or "").startswith("user:"):
        return resolve_theme(theme_id, options)
    row = await _visible_theme(db, auth, theme_id[5:])
    if row is None:
        if missing_ok:
            return None
        raise HTTPException(status_code=404, detail="Tema non trovato")
    theme = resolve_theme("custom", options, row.spec_json or {})
    theme["saved_id"] = str(row.id)
    return theme


async def _visible_theme(db: AsyncSession, auth: StudentOrTeacher, theme_id: str) -> Optional[PresentationTheme]:
    try:
        key = UUID(str(theme_id))
    except ValueError:
        return None
    return (await db.execute(select(PresentationTheme).where(PresentationTheme.id == key, _theme_visible_to(auth)))).scalar_one_or_none()


def _clean_share(payload: ThemeBody, auth: StudentOrTeacher) -> tuple[str, list[str]]:
    if auth.is_student:
        return "private", []  # students keep their themes to themselves
    ids = []
    for raw in payload.shared_user_ids:
        try:
            ids.append(str(UUID(raw)))
        except ValueError:
            continue
    ids = [i for i in dict.fromkeys(ids) if i != str(auth.teacher.id)]
    visibility = payload.visibility if payload.visibility in THEME_VISIBILITY else "private"
    if visibility == "colleagues" and not ids:
        visibility = "private"
    return visibility, ids if visibility == "colleagues" else []


@router.get("/themes")
async def list_user_themes(db: Annotated[AsyncSession, Depends(get_db)], auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)]):
    rows = (await db.execute(select(PresentationTheme).where(_theme_visible_to(auth))
                             .order_by(PresentationTheme.updated_at.desc()).limit(200))).scalars().all()
    owners = await _owner_names(db, list(rows))
    items = [_theme_out(row, auth, owners) for row in rows]
    return {"mine": [t for t in items if t["mine"]], "shared": [t for t in items if not t["mine"]],
            "fonts": sorted({*FONT_CHOICES_FAMILIES, *[f for t in items for f in (t["spec"].get("fonts") or {}).values() if f]}),
            "can_share": not auth.is_student}


FONT_CHOICES_FAMILIES = ("Inter", "Plus Jakarta Sans", "Lexend", "Georgia", "Montserrat", "Poppins", "Lora", "Merriweather",
                         "Nunito", "Roboto", "Open Sans", "Source Sans 3", "Playfair Display", "Atkinson Hyperlegible")


@router.post("/themes")
async def create_user_theme(payload: ThemeBody, db: Annotated[AsyncSession, Depends(get_db)], auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)]):
    spec = await asyncio.to_thread(user_themes.normalize_spec, payload.spec, payload.name)
    if spec is None:
        raise HTTPException(status_code=422, detail="Il tema ha bisogno almeno di un colore di sfondo e di uno per il testo")
    visibility, shared = _clean_share(payload, auth)
    row = PresentationTheme(tenant_id=_actor_tenant(auth), name=spec["name"], spec_json=spec, visibility=visibility,
                            shared_user_ids=shared, owner_student_id=auth.student.id if auth.is_student else None,
                            owner_user_id=None if auth.is_student else auth.teacher.id)
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return _theme_out(row, auth, {})


@router.put("/themes/{theme_id}")
async def update_user_theme(theme_id: str, payload: ThemeBody, db: Annotated[AsyncSession, Depends(get_db)],
                            auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)]):
    row = await _visible_theme(db, auth, theme_id)
    if row is None or not _is_theme_owner(row, auth):
        raise HTTPException(status_code=404, detail="Tema non trovato")
    spec = await asyncio.to_thread(user_themes.normalize_spec, payload.spec, payload.name)
    if spec is None:
        raise HTTPException(status_code=422, detail="Il tema ha bisogno almeno di un colore di sfondo e di uno per il testo")
    row.name, row.spec_json = spec["name"], spec
    row.visibility, row.shared_user_ids = _clean_share(payload, auth)
    await db.commit()
    await db.refresh(row)
    return _theme_out(row, auth, {})


@router.delete("/themes/{theme_id}")
async def delete_user_theme(theme_id: str, db: Annotated[AsyncSession, Depends(get_db)], auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)]):
    row = await _visible_theme(db, auth, theme_id)
    if row is None or not _is_theme_owner(row, auth):
        raise HTTPException(status_code=404, detail="Tema non trovato")
    await db.delete(row)
    await db.commit()
    return {"ok": True}


@router.post("/themes/derive")
async def derive_user_theme(payload: DeriveThemeRequest, auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)]):
    """«Salva come tema»: a draft spec from the open deck (not saved yet: the user reviews it in the editor)."""
    spec = await asyncio.to_thread(user_themes.spec_from_deck, payload.slides, payload.theme, payload.dims.width,
                                   payload.dims.height, payload.name.strip())
    return {"spec": spec, "resolved": resolve_theme("custom", {}, spec)}


@router.post("/themes/from-file")
async def theme_from_file(
    auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)],
    file: UploadFile = File(...),
    kind: Literal["pptx", "image", "logo"] = "image",
):
    """A draft spec from a PowerPoint (its theme + painted slides), a picture (palette) or a logo (palette + the
    logo itself on the slides). Free and deterministic; nothing is saved until the user confirms."""
    data = await file.read(user_themes.MAX_PPTX_BYTES + 1)
    try:
        spec = await asyncio.to_thread(user_themes.spec_from_file, data, file.filename or "tema", kind)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        logger.warning("Theme from file failed: %s", type(exc).__name__)
        raise HTTPException(status_code=422, detail="Non riesco a ricavare un tema da questo file.") from exc
    return {"spec": spec, "resolved": resolve_theme("custom", {}, spec)}


@router.get("/themes/colleagues")
async def theme_share_colleagues(db: Annotated[AsyncSession, Depends(get_db)], auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)]):
    """Colleagues of the school a teacher can share a theme with."""
    if auth.is_student:
        return {"teachers": []}
    from app.services.calendar_service import share_targets
    return {"teachers": (await share_targets(db, auth.teacher))["teachers"]}


class ThemePreviewRequest(BaseModel):
    spec: dict
    dims: Dims = Field(default_factory=Dims)
    title: str = Field("", max_length=140)


_THEME_SAMPLE = [
    {"layout": "cover", "title": "La fotosintesi", "subtitle": "Come le piante trasformano la luce in energia"},
    {"layout": "title_bullets", "title": "Che cosa serve", "points": ["Luce del sole", "Acqua dalle radici", "Anidride carbonica dall'aria"]},
    {"layout": "cards", "title": "Le due fasi", "points": ["Fase luminosa: cattura l'energia", "Ciclo di Calvin: produce zuccheri"]},
    {"layout": "timeline", "title": "Una giornata", "points": ["Alba: si accende", "Mezzogiorno: massimo", "Sera: rallenta"]},
]


@router.post("/themes/preview")
async def preview_theme_spec(payload: ThemePreviewRequest, auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)]):
    """Four sample slides drawn with an unsaved spec (the theme editor's live preview). Free and deterministic."""
    spec = user_themes.normalize_spec(payload.spec)
    if spec is None:
        raise HTTPException(status_code=422, detail="Servono almeno il colore di sfondo e quello del testo")
    theme = resolve_theme("custom", {}, spec)
    sample = [dict(item) for item in _THEME_SAMPLE]
    if payload.title.strip():
        sample[0]["title"] = payload.title.strip()
    slides = [render_outline_slide(item, index, payload.dims.width, payload.dims.height, theme) for index, item in enumerate(sample)]
    return {"slides": slides, "resolved": theme, "spec": spec}


@router.post("/themes/logo")
async def upload_theme_logo(
    auth: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)],
    file: UploadFile = File(...),
):
    """Store a logo for a theme (margins trimmed): returns its URL and proportions."""
    data = await file.read(user_themes.MAX_IMAGE_BYTES + 1)
    if len(data) > user_themes.MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Il logo supera 8 MB.")
    try:
        from PIL import Image
        import io as _io

        def _store():
            image = Image.open(_io.BytesIO(data))
            image.load()
            return user_themes.save_logo(image)

        url, ratio = await asyncio.to_thread(_store)
    except Exception as exc:
        raise HTTPException(status_code=422, detail="Non riesco a leggere il logo: usa PNG, JPG, WebP o SVG convertito in PNG.") from exc
    return {"logo": url, "logo_ratio": ratio}
