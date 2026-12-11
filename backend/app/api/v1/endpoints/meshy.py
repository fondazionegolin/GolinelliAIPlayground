import asyncio
import hashlib
import logging
import re
from urllib.parse import quote, urlparse
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, Field, StringConstraints
from typing import Annotated, Optional
from uuid import UUID
import httpx

from app.services.model_roles import image_provider
from app.core.database import AsyncSessionLocal, get_db
from app.api.deps import StudentOrTeacher, get_student_or_teacher
from app.models.session import Class, Session, SessionModule
from app.services.meshy_service import meshy_service
from app.services import avatar_clip_library, avatar_face, background_jobs, bot_avatar_assets, meshy_archive
from app.services.storage_service import storage_service
from app.services.glb_optimize import shrink_glb_textures
from app.models.teacherbot import Teacherbot
from app.models.background_job import BackgroundJob
from app.models.file import File as StoredFile
from app.realtime.gateway import sio
from app.services.credit_service import credit_service
from app.core.config import settings
from app.core.pricing import MESHY_CREDIT_EUR
from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger(__name__)

router = APIRouter()

ALLOWED_PROXY_DOMAINS = {"assets.meshy.ai", "cdn.meshy.ai"}
MODULE_KEY = "models3d_ai"  # "AI 3D" session module, separate from the solid-modeler 3D Lab
ANIMATION_JOB = "meshy_avatar_animation"
REMESH_JOB = "meshy_remesh"
REMESH_CREDITS = 5


def _lab_route(actor: StudentOrTeacher) -> str:
    return "module:models3d_ai" if actor.is_student else "/teacher/ai-3d"


def _check_key():
    if not settings.MESHY_API_KEY:
        raise HTTPException(status_code=503, detail="3D generation not configured")


async def get_meshy_actor(
    actor: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> StudentOrTeacher:
    """Teachers always; students only while the 3D Lab is enabled for their session."""
    if actor.is_student:
        enabled = await db.scalar(
            select(SessionModule.is_enabled).where(
                SessionModule.session_id == actor.student.session_id,
                SessionModule.module_key == MODULE_KEY,
            )
        )
        if not enabled:
            raise HTTPException(status_code=403, detail="AI 3D non è attivo in questa sessione")
    return actor


async def _credit_context(db: AsyncSession, actor: StudentOrTeacher) -> tuple[object, dict]:
    if not actor.is_student:
        return actor.teacher.tenant_id, {"teacher_id": actor.teacher.id}
    row = (await db.execute(
        select(Session, Class)
        .join(Class, Session.class_id == Class.id)
        .where(Session.id == actor.student.session_id)
    )).first()
    if not row:
        raise HTTPException(status_code=404, detail="Sessione non trovata")
    session, class_obj = row
    return actor.student.tenant_id, {
        "teacher_id": class_obj.teacher_id,
        "class_id": session.class_id,
        "session_id": session.id,
        "student_id": actor.student.id,
    }


class MeshyAvatarRequest(BaseModel):
    instructions: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=600)]
    draft_key: Annotated[str, StringConstraints(max_length=100)] | None = None


@router.post("/avatar")
async def generate_avatar(
    body: MeshyAvatarRequest,
    actor: Annotated[StudentOrTeacher, Depends(get_meshy_actor)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    _check_key()
    tenant_id, scope = await _credit_context(db, actor)
    total = bot_avatar_assets.MODEL_CREDITS + bot_avatar_assets.RIG_CREDITS
    if not await credit_service.check_availability(db, tenant_id, total * MESHY_CREDIT_EUR, **scope):
        raise HTTPException(402, "Crediti insufficienti")
    owner = background_jobs.JobOwner.from_actor(actor)

    async def charge(stage: str, count: int):
        async with AsyncSessionLocal() as work_db:
            await credit_service.track_usage(work_db, tenant_id, "meshy", bot_avatar_assets.MODEL, count * MESHY_CREDIT_EUR,
                {"type": f"bot_avatar_{stage}", "meshy_credits": count, "service": "Mascotte 3D"}, **scope)

    async def work(ctx):
        try:
            data = await bot_avatar_assets.generate_rigged_avatar(body.instructions, ctx, charge)
        except httpx.HTTPStatusError as error:
            logger.warning("Meshy avatar request failed (%s)", error.response.status_code)
            if error.response.status_code == 402:
                raise HTTPException(402, "Crediti Meshy insufficienti per completare la mascotte.") from error
            if error.response.status_code == 429:
                raise HTTPException(429, "Meshy ha troppe generazioni in corso. Riprova tra poco.") from error
            raise HTTPException(502, "Meshy non ha accettato la generazione della mascotte. Riprova con una descrizione diversa.") from error
        return {"model_id": str(await bot_avatar_assets.save_avatar(data, owner, body.instructions))}

    route = "module:chatbot" if actor.is_student else (
        "/teacher/assistant" if body.draft_key == "teacher-support-assistant" else "/teacher/teacherbots"
    )
    job = await background_jobs.start_task_job(owner, kind="bot_avatar_meshy", title="Mascotte 3D con Meshy",
        route=route, resource_id=body.draft_key, expected_seconds=150, work=work)
    return {"job_id": str(job)}


@router.get("/avatar")
async def list_avatars(
    actor: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    owner = background_jobs.JobOwner.from_actor(actor)
    owner_filter = StoredFile.owner_student_id == owner.student_id if owner.student_id else StoredFile.owner_teacher_id == owner.user_id
    files = (await db.scalars(select(StoredFile).where(
        StoredFile.tenant_id == owner.tenant_id,
        owner_filter,
        StoredFile.storage_key.startswith(bot_avatar_assets.ASSET_PREFIX),
        StoredFile.mime_type == bot_avatar_assets.GLB_TYPE,
    ).order_by(StoredFile.created_at.desc()).limit(100))).all()
    return [{"id": str(asset.id), "name": asset.filename.removesuffix(".glb"), "created_at": asset.created_at} for asset in files]


@router.get("/avatar-library")
async def get_avatar_library(_actor: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)]):
    """Manifest of the shared body clips retargeted onto every Meshy avatar (null until built)."""
    return await asyncio.to_thread(avatar_clip_library.manifest)


def _glb_response(request: Request, storage_key: str, etag: str, cache_control: str):
    """Serve a stored GLB with an ETag: a browser that already has it gets a 304 without touching MinIO,
    otherwise the file is streamed in chunks instead of being held whole in the worker's memory."""
    headers = {"Cache-Control": cache_control, "ETag": etag}
    # nginx gzips GLBs and then weakens the ETag (W/"..."): browsers send that form back.
    if etag in [tag.strip().removeprefix("W/") for tag in request.headers.get("if-none-match", "").split(",")]:
        return Response(status_code=304, headers=headers)
    stream = storage_service.client.get_object(storage_service.bucket, storage_key)
    headers["Content-Length"] = str(stream.headers.get("Content-Length", ""))

    def chunks():
        try:
            yield from stream.stream(256 * 1024)
        finally:
            stream.close()
            stream.release_conn()

    if not headers["Content-Length"]:
        headers.pop("Content-Length")
    return StreamingResponse(chunks(), media_type=bot_avatar_assets.GLB_TYPE, headers=headers)


@router.get("/avatar-library/{index}")
async def get_avatar_library_part(index: int, request: Request, _actor: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)]):
    manifest = await asyncio.to_thread(avatar_clip_library.manifest)
    if not manifest or not any(part["index"] == index for part in manifest["parts"]):
        raise HTTPException(404, "Animazioni non disponibili")
    key = avatar_clip_library.part_key(index, manifest.get("version", 1))  # versioned key: its content never changes
    return await asyncio.to_thread(_glb_response, request, key, f'"{key.rsplit("/", 1)[-1]}"', "private, max-age=86400")


@router.get("/avatar/{model_id}")
async def get_avatar(
    model_id: UUID,
    request: Request,
    actor: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    asset = await bot_avatar_assets.avatar_file(db, model_id)
    owner = background_jobs.JobOwner.from_actor(actor)
    if not bot_avatar_assets.owns_avatar(asset, owner.tenant_id, teacher_id=owner.user_id, student_id=owner.student_id):
        from app.api.v1.endpoints.llm import _load_voice_teacherbot

        bot_ids = (await db.scalars(select(Teacherbot.id).where(Teacherbot.avatar_style["model_id"].astext == str(model_id)))).all()
        for bot_id in bot_ids:
            try:
                await _load_voice_teacherbot(db, actor, bot_id)
            except HTTPException as error:
                if error.status_code != 404:
                    raise
            else:
                break
        else:
            raise HTTPException(404, "Mascotte non disponibile")
    # The face step rewrites the GLB in place: revalidate every time, the checksum is the version.
    return await asyncio.to_thread(
        _glb_response, request, asset.storage_key, f'"{asset.checksum_sha256}"', "private, no-cache",
    )


async def _own_avatar_file(db: AsyncSession, actor: StudentOrTeacher, model_id: UUID) -> StoredFile:
    asset = await bot_avatar_assets.avatar_file(db, model_id)
    owner = background_jobs.JobOwner.from_actor(actor)
    if not bot_avatar_assets.owns_avatar(asset, owner.tenant_id, teacher_id=owner.user_id, student_id=owner.student_id):
        raise HTTPException(404, "Mascotte non disponibile")
    return asset


class AvatarFaceRequest(BaseModel):
    image: str = Field(max_length=6_000_000)
    frame: avatar_face.Frame


@router.post("/avatar/{model_id}/face")
async def detect_avatar_face(
    model_id: UUID,
    body: AvatarFaceRequest,
    actor: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Locate the avatar's eyes and mouth (front render sent by the browser) and store them inside the GLB."""
    asset = await _own_avatar_file(db, actor, model_id)
    tenant_id, scope = await _credit_context(db, actor)
    if not await credit_service.check_availability(db, tenant_id, 0.01, **scope):
        raise HTTPException(402, "Crediti insufficienti")

    async def on_usage(response, stage):
        cost = credit_service.calculate_cost_for_model(response.provider, response.model, response.prompt_tokens, response.completion_tokens)
        async with AsyncSessionLocal() as work_db:
            await credit_service.track_usage(work_db, tenant_id, response.provider, response.model, cost,
                                             {"type": "avatar_face", "service": "Mascotte 3D", "prompt_tokens": response.prompt_tokens,
                                              "completion_tokens": response.completion_tokens}, **scope)

    try:
        face = await avatar_face.locate(body.image, body.frame, on_usage)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    data = await asyncio.to_thread(storage_service.download_file, asset.storage_key)
    try:
        result = avatar_face.store(data, face)
    except ValueError as error:
        raise HTTPException(422, "Il modello non è un GLB valido.") from error
    result = await asyncio.to_thread(shrink_glb_textures, result)  # no-op once already shrunk
    await asyncio.to_thread(storage_service.upload_file, asset.storage_key, result, bot_avatar_assets.GLB_TYPE)
    asset.size_bytes = len(result)
    asset.checksum_sha256 = hashlib.sha256(result).hexdigest()
    await db.commit()
    return face


async def _owned_generation(db: AsyncSession, owner: background_jobs.JobOwner, task_id: str) -> BackgroundJob | None:
    actor_filter = (
        BackgroundJob.owner_student_id == owner.student_id if owner.student_id
        else BackgroundJob.owner_user_id == owner.user_id
    )
    return await db.scalar(select(BackgroundJob).where(
        BackgroundJob.tenant_id == owner.tenant_id,
        actor_filter,
        or_(
            and_(BackgroundJob.kind.in_(("meshy_text_to_3d", "meshy_image_to_3d")), BackgroundJob.resource_id == task_id),
            and_(BackgroundJob.kind == REMESH_JOB, BackgroundJob.result_json["task_id"].astext == task_id),
        ),
        BackgroundJob.status == "succeeded",
    ).order_by(BackgroundJob.created_at.desc()).limit(1))


async def _lab_avatar(db: AsyncSession, source: BackgroundJob) -> tuple[StoredFile | None, str | None]:
    asset = await db.get(StoredFile, source.id, populate_existing=True)
    if not asset:
        return None, None
    variant = asset.storage_key.rsplit("/", 1)[-1].removesuffix(".glb")
    return asset, variant if variant in bot_avatar_assets.DEFAULT_ACTIONS else None


async def _latest_model_job(db: AsyncSession, source_id: UUID, kind: str) -> BackgroundJob | None:
    return await db.scalar(select(BackgroundJob).where(
        BackgroundJob.kind == kind,
        BackgroundJob.resource_id == str(source_id),
    ).order_by(BackgroundJob.created_at.desc()).limit(1))


def _asset_route(actor: StudentOrTeacher, task_id: str) -> str:
    route = _lab_route(actor)
    return route if actor.is_student else f"{route}?asset={quote(task_id, safe='')}"


@router.get("/models/{task_id}/avatar")
async def get_model_avatar(
    task_id: str,
    actor: Annotated[StudentOrTeacher, Depends(get_meshy_actor)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    source = await _owned_generation(db, background_jobs.JobOwner.from_actor(actor), task_id)
    if not source:
        return {"available": False}
    asset, rig_type = await _lab_avatar(db, source)
    job = await _latest_model_job(db, source.id, ANIMATION_JOB)
    animation = background_jobs.serialize(job) if job else None
    if animation and animation["error"] == "Il modello ha troppe facce. Rigeneralo con la rimagliatura attiva.":
        animation["error"] = bot_avatar_assets.RIG_POLYCOUNT_ERROR
    remesh = await _latest_model_job(db, source.id, REMESH_JOB)
    return {
        "available": True,
        "model_id": str(asset.id) if asset else None,
        "clips": list(bot_avatar_assets.DEFAULT_ACTIONS[rig_type]) if rig_type else [],
        "job": animation,
        "remesh_job": background_jobs.serialize(remesh) if remesh else None,
        "avatar_error": (source.result_json or {}).get("avatar_error") if not rig_type else None,
    }


@router.post("/models/{task_id}/animate")
async def animate_model(
    task_id: str,
    actor: Annotated[StudentOrTeacher, Depends(get_meshy_actor)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    _check_key()
    owner = background_jobs.JobOwner.from_actor(actor)
    source = await _owned_generation(db, owner, task_id)
    if not source:
        raise HTTPException(404, "Modello Meshy non disponibile.")
    source_id, description = source.id, source.description or "Modello 3D"
    tenant_id, scope = await _credit_context(db, actor)
    _, rig_type = await _lab_avatar(db, source)
    if rig_type:
        return {"job_id": None}
    current = await _latest_model_job(db, source_id, ANIMATION_JOB)
    if current and current.status == "running":
        return {"job_id": str(current.id)}
    if not await credit_service.check_availability(
        db, tenant_id, bot_avatar_assets.MAX_ANIMATION_CREDITS * MESHY_CREDIT_EUR, **scope,
    ):
        raise HTTPException(402, "Crediti insufficienti per il rigging e le animazioni.")

    # Serialize submissions for this model across requests and workers.
    await db.execute(select(func.pg_advisory_xact_lock(int.from_bytes(source_id.bytes[:8], "big", signed=True))))
    _, rig_type = await _lab_avatar(db, source)
    if rig_type:
        return {"job_id": None}
    current = await _latest_model_job(db, source_id, ANIMATION_JOB)
    if current and current.status == "running":
        return {"job_id": str(current.id)}

    async def charge(stage: str, count: int):
        async with AsyncSessionLocal() as work_db:
            await credit_service.track_usage(
                work_db, tenant_id, "meshy", "meshy-animation", count * MESHY_CREDIT_EUR,
                {"type": stage, "meshy_credits": count, "service": "AI 3D", "source_task_id": task_id}, **scope,
            )

    async def work(ctx):
        try:
            model, variant = await bot_avatar_assets.animate_model(task_id, ctx, charge)
            model_id = await bot_avatar_assets.save_avatar(model, owner, description, source_id=source_id, variant=variant)
        except httpx.HTTPStatusError as error:
            status = error.response.status_code
            logger.warning("Meshy animation request failed (%s)", status)
            if status == 402:
                raise HTTPException(402, "Crediti Meshy insufficienti per completare le animazioni.") from error
            if status == 429:
                raise HTTPException(429, "Meshy ha troppe richieste in corso. Riprova tra poco.") from error
            if status == 404:
                raise HTTPException(404, "Il modello o il rig non è più disponibile su Meshy.") from error
            raise HTTPException(502, "Meshy non ha accettato il modello per l’animazione.") from error
        return {"model_id": str(model_id)}

    job_id = await background_jobs.start_task_job(
        owner, kind=ANIMATION_JOB, title="Rigging e animazioni con Meshy",
        description=description, route=_asset_route(actor, task_id), resource_id=str(source_id), expected_seconds=150, work=work,
    )
    return {"job_id": str(job_id)}


class MeshyRemeshRequest(BaseModel):
    target_polycount: int = Field(default=30_000, ge=100, le=300_000, strict=True)


@router.post("/models/{task_id}/remesh")
async def remesh_model(
    task_id: str,
    body: MeshyRemeshRequest,
    actor: Annotated[StudentOrTeacher, Depends(get_meshy_actor)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    _check_key()
    owner = background_jobs.JobOwner.from_actor(actor)
    source = await _owned_generation(db, owner, task_id)
    if not source:
        raise HTTPException(404, "Modello Meshy non disponibile.")
    source_id = source.id
    description = (source.description or "Modello 3D").rsplit(" · Rimagliato", 1)[0]
    target_label = format(body.target_polycount, ",").replace(",", ".")
    description = f"{description} · Rimagliato (~{target_label} triangoli)"
    tenant_id, scope = await _credit_context(db, actor)
    cost = REMESH_CREDITS * MESHY_CREDIT_EUR
    current = await _latest_model_job(db, source_id, REMESH_JOB)
    if current and current.status == "running":
        return {"job_id": str(current.id)}
    if not await credit_service.check_availability(db, tenant_id, cost, **scope):
        raise HTTPException(402, "Crediti insufficienti per la rimagliatura.")

    await db.execute(select(func.pg_advisory_xact_lock(int.from_bytes(source_id.bytes[:8], "big", signed=True))))
    current = await _latest_model_job(db, source_id, REMESH_JOB)
    if current and current.status == "running":
        return {"job_id": str(current.id)}

    async def work(ctx):
        try:
            await ctx.progress(.02, "Avvio la rimagliatura", force=True)
            async with bot_avatar_assets.meshy_client() as client:
                created = await client.post("remesh", json={
                    "input_task_id": task_id, "topology": "triangle",
                    "target_polycount": body.target_polycount, "target_formats": ["glb"],
                })
                created.raise_for_status()
                remesh_id = created.json()["id"]
                output = await bot_avatar_assets.wait_for_task(client, ctx, remesh_id, "Riduco il numero di triangoli", .03, .94)
        except httpx.HTTPStatusError as error:
            status = error.response.status_code
            if status == 402:
                raise HTTPException(402, "Crediti Meshy insufficienti per la rimagliatura.") from error
            if status == 429:
                raise HTTPException(429, "Meshy ha troppe richieste in corso. Riprova tra poco.") from error
            if status == 404:
                raise HTTPException(404, "Il modello sorgente non è più disponibile su Meshy.") from error
            if status == 400:
                try:
                    detail = error.response.json()
                except ValueError:
                    detail = {}
                if isinstance(detail, dict) and detail.get("code") in ("input_task_expired", "input_task_not_found"):
                    raise HTTPException(404, "Il modello sorgente non è più disponibile su Meshy.") from error
            logger.warning("Meshy remesh request failed (%s)", status)
            raise HTTPException(502, "Meshy non ha accettato il modello per la rimagliatura.") from error

        async with AsyncSessionLocal() as work_db:
            await credit_service.track_usage(
                work_db, tenant_id, "meshy", "meshy-remesh", cost,
                {"type": "remesh", "meshy_credits": REMESH_CREDITS, "service": "AI 3D",
                 "source_task_id": task_id, "target_polycount": body.target_polycount}, **scope,
            )
        model_urls = output.get("model_urls") or {}
        if not model_urls.get("glb"):
            raise HTTPException(502, "Meshy non ha restituito il GLB rimagliato.")
        await meshy_archive.archive([*model_urls.values(), output.get("thumbnail_url")])
        return {
            "task_id": remesh_id, "model_urls": model_urls, "thumbnail_url": output.get("thumbnail_url"),
            "target_polycount": body.target_polycount,
        }

    job_id = await background_jobs.start_task_job(
        owner, kind=REMESH_JOB, title="Rimagliatura con Meshy", description=description,
        route=_asset_route(actor, task_id), resource_id=str(source_id), expected_seconds=90, work=work,
    )
    return {"job_id": str(job_id)}


# ── Asset proxy (no auth — URL is signed and validated to meshy.ai) ──────────

@router.get("/proxy-asset")
async def proxy_meshy_asset(url: str):
    """Proxy Meshy CDN assets to add CORS headers for model-viewer. Serves our own copy first: Meshy links expire."""
    parsed = urlparse(url)
    if parsed.netloc not in ALLOWED_PROXY_DOMAINS:
        raise HTTPException(status_code=400, detail="URL not allowed")

    ext = url.split("?")[0].rsplit(".", 1)[-1].lower()
    content_type = {
        "glb": "model/gltf-binary",
        "fbx": "application/octet-stream",
        "obj": "text/plain",
        "usdz": "model/vnd.usdz+zip",
        # Thumbnails: an image served as octet-stream is dropped by the browser (OpaqueResponseBlocking).
        "png": "image/png",
        "jpg": "image/jpeg",
        "jpeg": "image/jpeg",
        "webp": "image/webp",
    }.get(ext, "application/octet-stream")
    headers = {"Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=3600"}

    stored = await meshy_archive.fetch_stored(url)
    if stored is not None:
        return Response(stored, media_type=content_type, headers=headers)

    client = httpx.AsyncClient(timeout=120.0, follow_redirects=True)
    try:
        upstream = await client.send(client.build_request("GET", url), stream=True)
    except httpx.HTTPError:
        await client.aclose()
        raise HTTPException(status_code=502, detail="Meshy non raggiungibile")
    if upstream.status_code != 200:
        await upstream.aclose()
        await client.aclose()
        raise HTTPException(status_code=404, detail="Il file non è più disponibile su Meshy")

    async def stream():
        try:
            async for chunk in upstream.aiter_bytes(chunk_size=65536):
                yield chunk
        finally:
            await upstream.aclose()
            await client.aclose()

    return StreamingResponse(stream(), media_type=content_type, headers=headers)


# ── Text-to-Image ──────────────────────────────────────────────────────────────

@router.post("/text-to-image")
async def generate_image(
    request: dict,
    actor: Annotated[StudentOrTeacher, Depends(get_meshy_actor)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    if not settings.OPENAI_API_KEY:
        raise HTTPException(status_code=503, detail="Image generation not configured")

    prompt = request.get("prompt", "").strip()
    if not prompt:
        raise HTTPException(status_code=400, detail="Prompt required")

    tenant_id, credit_scope = await _credit_context(db, actor)
    estimated_cost = credit_service.calculate_cost_for_model(image_provider(), settings.OPENAI_IMAGE_MODEL, 0, 0, image_count=1)
    allowed = await credit_service.check_availability(
        db,
        tenant_id,
        estimated_cost=estimated_cost,
        **credit_scope,
    )
    if not allowed:
        raise HTTPException(status_code=402, detail="Crediti insufficienti")

    try:
        result = await meshy_service.generate_image(
            prompt=prompt,
            size=request.get("size", "1024x1024"),
            quality=request.get("quality", "standard"),
            style=request.get("style", "natural"),
        )
        await credit_service.track_usage(
            db,
            tenant_id,
            "openai",
            settings.OPENAI_IMAGE_MODEL,
            estimated_cost,
            {
                "image_count": 1,
                "type": "meshy_lab_text_to_image",
                "service": "3D Lab",
                "size": request.get("size", "1024x1024"),
                "quality": request.get("quality", "standard"),
            },
            **credit_scope,
        )
        return result
    except Exception as e:
        logger.error(f"OpenAI image generation error: {e}")
        raise HTTPException(status_code=500, detail=str(e))


MESHY_POLL_SECONDS = 5
MESHY_MAX_WAIT_SECONDS = 25 * 60


async def _follow_meshy_task(
    actor: StudentOrTeacher, mode: str, task_id: str, description: str, *, as_avatar: bool = False, credit_scope: dict | None = None,
) -> str:
    """Watch a Meshy task server-side as a background job, so the 3D Lab can show progress in the
    navbar and pick the task up again after the user changes page or reloads."""
    owner = background_jobs.JobOwner.from_actor(actor)
    scope = credit_scope or {}
    fetch = meshy_service.get_text_to_3d_status if mode == "text" else meshy_service.get_image_to_3d_status

    class AvatarProgress:
        def __init__(self, ctx):
            self.ctx = ctx

        async def progress(self, value, label, **kwargs):
            await self.ctx.progress(.60 + .36 * value if value is not None else None, label, **kwargs)

    async def work(ctx: background_jobs.JobContext) -> dict:
        if as_avatar:
            async with bot_avatar_assets.meshy_client() as client:
                output = await bot_avatar_assets.wait_for_task(client, ctx, task_id, "Creo l’avatar 3D", .02, .53)
            result = {
                "mode": mode, "task_id": task_id, "status": "SUCCEEDED",
                "model_urls": output.get("model_urls"), "thumbnail_url": output.get("thumbnail_url"),
            }
            await ctx.progress(.56, "Salvo il modello nella libreria", force=True)
            await meshy_archive.archive([*(result["model_urls"] or {}).values(), result["thumbnail_url"]])
            try:
                model = await bot_avatar_assets.download_glb((result["model_urls"] or {}).get("glb"))
                await bot_avatar_assets.save_avatar(model, owner, description, source_id=ctx.job_id, variant="static")
            except Exception as error:
                logger.warning("Could not save Meshy model %s in avatar library", task_id)
                result["avatar_error"] = (
                    error.detail if isinstance(error, HTTPException)
                    else "Modello generato. Il salvataggio nella libreria avatar non è riuscito."
                )
                # A raw mesh too heavy for the chat may still become a lighter rigged avatar.
                if not (isinstance(error, HTTPException) and error.detail == bot_avatar_assets.TOO_DETAILED_FOR_CHAT):
                    return result

            async def charge(stage: str, count: int):
                async with AsyncSessionLocal() as work_db:
                    await credit_service.track_usage(
                        work_db, owner.tenant_id, "meshy", "meshy-animation", count * MESHY_CREDIT_EUR,
                        {"type": stage, "meshy_credits": count, "service": "AI 3D", "source_task_id": task_id}, **scope,
                    )

            try:
                async with AsyncSessionLocal() as work_db:
                    if not await credit_service.check_availability(
                        work_db, owner.tenant_id, bot_avatar_assets.MAX_ANIMATION_CREDITS * MESHY_CREDIT_EUR, **scope,
                    ):
                        raise HTTPException(402, "Crediti insufficienti per il rigging e le animazioni.")
                model, variant = await bot_avatar_assets.animate_model(task_id, AvatarProgress(ctx), charge)
                await bot_avatar_assets.save_avatar(model, owner, description, source_id=ctx.job_id, variant=variant)
                result.pop("avatar_error", None)
            except Exception as error:
                logger.warning("Automatic rigging for Meshy model %s failed: %s", task_id, error)
                result["avatar_error"] = (
                    error.detail if isinstance(error, HTTPException)
                    else "Modello creato, ma rigging automatico non riuscito. Puoi riprovare con Anima."
                )
            return result
        waited = 0.0
        last: dict = {}
        last_progress: float | None = None
        unchanged_for = 0.0
        try:
            while waited < MESHY_MAX_WAIT_SECONDS:
                try:
                    last = await fetch(task_id) or {}
                except Exception as exc:
                    logger.warning("Meshy poll failed for %s: %s", task_id, exc)
                state = str(last.get("status") or "").upper()
                progress = last.get("progress")
                if state == "SUCCEEDED":
                    break
                if state in ("FAILED", "EXPIRED", "CANCELED"):
                    message = (last.get("task_error") or {}).get("message") if isinstance(last.get("task_error"), dict) else None
                    raise RuntimeError(message or f"Meshy: generazione {state.lower()}")
                if isinstance(progress, (int, float)):
                    unchanged_for = unchanged_for + MESHY_POLL_SECONDS if progress == last_progress else 0.0
                    last_progress = float(progress)
                    # Meshy often sits on one percentage for minutes while it refines geometry and
                    # textures: say so, instead of looking stuck.
                    phase = "rifinisce geometria e texture, può richiedere qualche minuto" if unchanged_for >= 20 else "sta modellando"
                    label = f"Meshy {phase} · {int(progress)}%"
                else:
                    label = "In coda su Meshy…"
                await ctx.progress(float(progress) / 100 if isinstance(progress, (int, float)) else None, label, force=True)
                await asyncio.sleep(MESHY_POLL_SECONDS)
                waited += MESHY_POLL_SECONDS
            else:
                raise RuntimeError("Meshy non ha completato il modello in tempo")
        except asyncio.CancelledError:
            # Interrupted by the user: stop the task on Meshy too.
            try:
                await asyncio.shield(meshy_service.delete_task(mode, task_id))
            except Exception as exc:
                logger.warning("Meshy delete failed for %s: %s", task_id, exc)
            raise
        await meshy_archive.archive([*(last.get("model_urls") or {}).values(), last.get("thumbnail_url")])
        return {
            "mode": mode,
            "task_id": task_id,
            "status": last.get("status"),
            "model_urls": last.get("model_urls"),
            "thumbnail_url": last.get("thumbnail_url"),
        }

    job_id = await background_jobs.start_task_job(
        owner,
        kind=f"meshy_{mode}_to_3d",
        title="Modello 3D con Meshy" + (" da testo" if mode == "text" else " da immagine"),
        description=description,
        route=_lab_route(actor),
        resource_id=task_id,
        expected_seconds=(300.0 if mode == "text" else 450.0) if as_avatar else (150.0 if mode == "text" else 300.0),
        work=work,
    )
    return str(job_id)


MESHY_STANDARD_MODELS = {"meshy-6-lite", "meshy-6", "meshy-7.1", "latest"}
MESHY_FORMATS = {"glb", "obj", "fbx", "stl", "usdz", "3mf"}


def _choice(request: dict, key: str, allowed: set, default):
    value = request.get(key, default)
    if value not in allowed:
        raise HTTPException(status_code=400, detail=f"Opzione Meshy non valida: {key}")
    return value


def _mesh_options(request: dict, *, has_image: bool) -> dict:
    """Validate the supported Meshy API options and normalize incompatible combinations."""
    raw = request.get("options") if isinstance(request.get("options"), dict) else request
    model_type = _choice(raw, "model_type", {"standard", "smart-topology"}, "standard")
    ai_model = "meshy-t2" if model_type == "smart-topology" else _choice(
        raw, "ai_model", MESHY_STANDARD_MODELS, "meshy-7.1"
    )
    geometry_resolution = _choice(raw, "geometry_resolution", {"standard", "2k", "4k"}, "standard")
    if geometry_resolution != "standard" and ai_model not in {"meshy-7.1", "latest"}:
        raise HTTPException(status_code=400, detail="La geometria 2K/4K richiede Meshy 7.1")

    should_remesh = bool(raw.get("should_remesh", False)) and model_type == "standard"
    topology = _choice(raw, "topology", {"triangle", "quad"}, "triangle")
    try:
        target_polycount = int(raw.get("target_polycount", 4000 if model_type == "smart-topology" else 30000))
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="target_polycount non valido")
    max_polycount = 15000 if model_type == "smart-topology" else 300000
    if not 100 <= target_polycount <= max_polycount:
        raise HTTPException(status_code=400, detail=f"target_polycount deve essere tra 100 e {max_polycount}")

    formats = raw.get("target_formats", ["glb", "obj", "fbx", "stl", "usdz"])
    if not isinstance(formats, list) or not formats or any(value not in MESHY_FORMATS for value in formats):
        raise HTTPException(status_code=400, detail="target_formats non valido")
    pose_mode = _choice(raw, "pose_mode", {"", "a-pose", "t-pose"}, "")

    options = {
        "ai_model": ai_model,
        "model_type": model_type,
        "geometry_resolution": geometry_resolution,
        "should_remesh": should_remesh,
        "topology": "triangle" if model_type == "smart-topology" else topology,
        "target_polycount": target_polycount,
        "pose_mode": pose_mode,
        "target_formats": formats,
        "auto_size": bool(raw.get("auto_size", False)),
        "alpha_thumbnail": bool(raw.get("alpha_thumbnail", False)),
    }
    if has_image:
        should_texture = bool(raw.get("should_texture", True))
        texture_resolution = _choice(raw, "texture_resolution", {"2k", "4k", "8k"}, "2k")
        if ai_model == "meshy-6-lite" and texture_resolution != "2k":
            raise HTTPException(status_code=400, detail="Meshy 6 Lite supporta solo texture 2K")
        options.update({
            "texture_prompt": str(request.get("prompt") or "").strip() or None,
            "should_texture": should_texture,
            "enable_pbr": bool(raw.get("enable_pbr", True)) and should_texture,
            "texture_resolution": texture_resolution,
            "image_enhancement": bool(raw.get("image_enhancement", True)),
        })
    return options


def _meshy_credit_cost(options: dict, *, has_image: bool) -> int:
    model = options["ai_model"]
    base = 5 if model in {"meshy-6-lite", "meshy-t2"} else 20
    if has_image and options.get("should_texture"):
        base += 15 if options.get("texture_resolution") == "8k" else 10
    if options.get("geometry_resolution") in {"2k", "4k"}:
        base += 5
    return base


async def _start_meshy_generation(request: dict, actor: StudentOrTeacher, db: AsyncSession) -> dict:
    _check_key()
    prompt = str(request.get("prompt") or "").strip()
    image_data = str(request.get("image_data") or "").strip()
    has_image = bool(image_data)
    if not prompt and not has_image:
        raise HTTPException(status_code=400, detail="Inserisci un testo o un'immagine di riferimento")
    if len(prompt) > 800:
        raise HTTPException(status_code=400, detail="Il testo può contenere al massimo 800 caratteri")

    as_avatar = request.get("as_avatar") is True
    options = _mesh_options(request, has_image=has_image)
    if as_avatar:
        options["target_formats"] = list(dict.fromkeys(["glb", *options["target_formats"]]))
        options["target_polycount"] = 10_000
        options["topology"] = "triangle"
        options["should_remesh"] = options["model_type"] == "standard"
        options["pose_mode"] = options["pose_mode"] or "t-pose"
    actual_model = options["ai_model"]
    meshy_credit_cost = _meshy_credit_cost(options, has_image=has_image) + (10 if as_avatar and not has_image else 0)
    estimated_cost = round((meshy_credit_cost + (bot_avatar_assets.MAX_ANIMATION_CREDITS if as_avatar else 0)) * MESHY_CREDIT_EUR, 6)
    tenant_id, credit_scope = await _credit_context(db, actor)
    if not await credit_service.check_availability(db, tenant_id, estimated_cost=estimated_cost, **credit_scope):
        raise HTTPException(status_code=402, detail="Crediti insufficienti")

    try:
        if as_avatar:
            mode = "image" if has_image else "text"
            payload = {key: value for key, value in options.items() if key != "model_type" and value is not None}
            if options["model_type"] == "standard" and not options["should_remesh"]:
                payload.pop("target_polycount", None)
                payload.pop("topology", None)
            if not payload.get("pose_mode"):
                payload.pop("pose_mode", None)
            if has_image:
                mime = request.get("image_mime", "image/jpeg")
                if mime not in ("image/jpeg", "image/png", "image/webp"):
                    raise HTTPException(400, "Formato dell’immagine di riferimento non supportato.")
                payload["image_url"] = f"data:{mime};base64,{image_data}"
            else:
                payload.update(prompt=bot_avatar_assets.with_relaxed_hands(prompt), should_texture=True)
            if payload["should_texture"]:
                payload["texture_model"] = "meshy-7"
            payload.pop("alpha_thumbnail", None)  # v1-only parameter: the v2 API rejects it
            async with bot_avatar_assets.meshy_client() as client:
                for _ in range(4):
                    created = await client.post(f"{mode}-to-3d", json=payload)
                    unknown = re.search(r'Unknown parameter \\?"(\w+)\\?"', created.text) if created.status_code == 400 else None
                    if not unknown or unknown.group(1) not in payload:
                        break
                    if unknown.group(1) in {"should_remesh", "target_polycount", "topology"}:
                        break
                    logger.warning("Meshy v2 rejected parameter %s: retrying without it", unknown.group(1))
                    payload.pop(unknown.group(1))
                created.raise_for_status()
                task_id = created.json()["id"]
        elif has_image:
            task_id = await meshy_service.start_image_to_3d(
                image_data=image_data,
                image_mime=request.get("image_mime", "image/jpeg"),
                **options,
            )
            mode = "image"
        else:
            task_id = await meshy_service.start_text_to_3d(prompt=prompt, **options)
            mode = "text"
        await credit_service.track_usage(
            db, tenant_id, "meshy", actual_model, meshy_credit_cost * MESHY_CREDIT_EUR,
            {
                "image_count": 1,
                "type": f"{mode}_to_3d",
                "service": "3D Lab",
                "meshy_credits": meshy_credit_cost,
                "ai_model": actual_model,
                **{key: value for key, value in options.items() if key != "texture_prompt"},
            },
            **credit_scope,
        )
    except httpx.HTTPStatusError as exc:
        logger.error("Meshy generation error: %s %s", exc.response.status_code, exc.response.text)
        upstream = exc.response.status_code
        # 5xx answers are replaced by Cloudflare's own error page: report Meshy's refusals as client errors.
        if upstream == 402:
            raise HTTPException(status_code=402, detail="Crediti Meshy insufficienti.")
        if upstream == 429:
            raise HTTPException(status_code=429, detail="Meshy ha troppe richieste in corso. Riprova tra poco.")
        if 400 <= upstream < 500:
            try:
                message = exc.response.json().get("message")
            except ValueError:
                message = None
            raise HTTPException(status_code=422, detail=f"Meshy ha rifiutato la richiesta: {message or 'parametri non validi'}")
        raise HTTPException(status_code=503, detail="Meshy non risponde. Riprova tra poco.")
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Meshy generation error: %s", exc)
        raise HTTPException(status_code=500, detail=str(exc))

    description = prompt or "Modello 3D da immagine"
    job_id = await _follow_meshy_task(actor, mode, task_id, description, as_avatar=as_avatar, credit_scope=credit_scope)
    return {"task_id": task_id, "job_id": job_id, "task_type": mode, "ai_model": actual_model, "meshy_credits": meshy_credit_cost}


@router.post("/generate-3d")
async def generate_3d(
    request: dict,
    actor: Annotated[StudentOrTeacher, Depends(get_meshy_actor)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    return await _start_meshy_generation(request, actor, db)


# ── Text-to-3D (v2) ────────────────────────────────────────────────────────

@router.post("/text-to-3d")
async def start_text_to_3d(
    request: dict,
    actor: Annotated[StudentOrTeacher, Depends(get_meshy_actor)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    payload = dict(request)
    payload.pop("image_data", None)
    return await _start_meshy_generation(payload, actor, db)


@router.get("/text-to-3d/{task_id}")
async def get_text_to_3d_status(
    task_id: str,
    actor: Annotated[StudentOrTeacher, Depends(get_meshy_actor)],
):
    _check_key()
    try:
        return await meshy_service.get_text_to_3d_status(task_id)
    except httpx.HTTPStatusError:
        raise HTTPException(status_code=502, detail="Failed to fetch task status")
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# ── Image-to-3D (v1) ───────────────────────────────────────────────────────

@router.post("/image-to-3d")
async def start_image_to_3d(
    request: dict,
    actor: Annotated[StudentOrTeacher, Depends(get_meshy_actor)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    return await _start_meshy_generation(request, actor, db)


@router.get("/image-to-3d/{task_id}")
async def get_image_to_3d_status(
    task_id: str,
    actor: Annotated[StudentOrTeacher, Depends(get_meshy_actor)],
):
    _check_key()
    try:
        return await meshy_service.get_image_to_3d_status(task_id)
    except httpx.HTTPStatusError:
        raise HTTPException(status_code=502, detail="Failed to fetch task status")
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# ── Share a generated model in the class chat ─────────────────────────────

MAX_SHARED_MODEL_BYTES = 40 * 1024 * 1024


async def _download_meshy_asset(client: httpx.AsyncClient, url: Optional[str], max_bytes: int) -> Optional[bytes]:
    if not url or urlparse(url).netloc not in ALLOWED_PROXY_DOMAINS:
        return None
    try:
        resp = await client.get(url)
        if resp.status_code != 200 or len(resp.content) > max_bytes:
            return None
        return resp.content
    except Exception as exc:
        logger.warning("Meshy asset download failed: %s", exc)
        return None


@router.post("/share-to-chat")
async def share_model_to_chat(
    request: dict,
    actor: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Post a generated 3D model in the session's class chat.

    Meshy asset links are signed, expire and are blocked by browsers when embedded cross-origin, so
    the preview image and the GLB are copied into the chat's own storage first; the message is then
    saved and broadcast live like one sent from the chat panel."""
    from pathlib import Path
    import hashlib
    import uuid as _uuid
    from datetime import datetime as _dt
    from app.api.v1.endpoints.chat import get_or_create_public_room, _teacher_display_name
    from app.core.permissions import teacher_can_access_session
    from app.models.chat import ChatMessage
    from app.models.enums import OwnerType, Scope, SenderType
    from app.models.file import File as FileModel

    try:
        session_id = _uuid.UUID(str(request.get("session_id") or ""))
    except ValueError:
        raise HTTPException(status_code=400, detail="Sessione non valida")
    if actor.is_student:
        if actor.student.session_id != session_id:
            raise HTTPException(status_code=403, detail="Sessione non consentita")
    elif not await teacher_can_access_session(db, actor.teacher, session_id):
        raise HTTPException(status_code=404, detail="Sessione non trovata")

    label = str(request.get("label") or "Modello 3D").strip()[:120] or "Modello 3D"
    async with httpx.AsyncClient(timeout=90.0, follow_redirects=True) as client:
        thumbnail = await _download_meshy_asset(client, request.get("thumbnail_url"), 8 * 1024 * 1024)
        model = await _download_meshy_asset(client, request.get("glb_url"), MAX_SHARED_MODEL_BYTES)
    if not thumbnail and not model:
        raise HTTPException(status_code=502, detail="Impossibile recuperare il modello da Meshy: rigeneralo o riprova")

    tenant_id = actor.student.tenant_id if actor.is_student else actor.teacher.tenant_id
    upload_dir = Path("uploads/chat") / str(session_id)
    upload_dir.mkdir(parents=True, exist_ok=True)
    safe_name = "".join(ch if ch.isalnum() or ch in " -_" else "_" for ch in label).strip()[:60] or "modello"
    attachments: list[dict] = []
    for data, ext, mime, kind, filename in (
        (thumbnail, "png", "image/png", "image", f"{safe_name}.png"),
        (model, "glb", "model/gltf-binary", "model/gltf-binary", f"{safe_name}.glb"),
    ):
        if not data:
            continue
        stored = f"{_uuid.uuid4()}.{ext}"
        (upload_dir / stored).write_bytes(data)
        url = f"/uploads/chat/{session_id}/{stored}"
        attachments.append({"url": url, "type": kind, "filename": filename})
        db.add(FileModel(
            tenant_id=tenant_id,
            owner_type=OwnerType.STUDENT if actor.is_student else OwnerType.TEACHER,
            owner_student_id=actor.student.id if actor.is_student else None,
            owner_teacher_id=None if actor.is_student else actor.teacher.id,
            scope=Scope.SESSION,
            session_id=session_id,
            storage_key=f"chat/{session_id}/{stored}",
            filename=filename,
            mime_type=mime,
            size_bytes=len(data),
            checksum_sha256=hashlib.sha256(data).hexdigest(),
        ))

    room = await get_or_create_public_room(db, session_id, tenant_id)
    text = f"🧊 Modello 3D: \"{label}\""
    message = ChatMessage(
        tenant_id=tenant_id,
        session_id=session_id,
        room_id=room.id,
        sender_type=SenderType.STUDENT if actor.is_student else SenderType.TEACHER,
        sender_student_id=actor.student.id if actor.is_student else None,
        sender_teacher_id=None if actor.is_student else actor.teacher.id,
        message_text=text,
        attachments=attachments,
    )
    db.add(message)
    owner_id = (await db.execute(
        select(Class.teacher_id).join(Session, Session.class_id == Class.id).where(Session.id == session_id)
    )).scalar_one_or_none()
    await db.commit()
    await db.refresh(message)

    if actor.is_student:
        sender_id, sender_name = actor.student.id, actor.student.nickname
        avatar, accent = actor.student.avatar_url, actor.student.ui_accent
    else:
        sender_id, sender_name = actor.teacher.id, _teacher_display_name(actor.teacher)
        avatar, accent = actor.teacher.avatar_url, actor.teacher.ui_accent
    payload = {
        "id": str(message.id),
        "sender_type": "STUDENT" if actor.is_student else "TEACHER",
        "sender_id": str(sender_id),
        "sender_name": sender_name,
        "sender_avatar_url": avatar,
        "sender_is_class_owner": bool(not actor.is_student and owner_id == actor.teacher.id),
        "sender_accent": accent,
        "text": text,
        "attachments": attachments,
        "reply_to_id": None,
        "reply_preview": None,
        "created_at": (message.created_at or _dt.utcnow()).isoformat(),
    }
    await sio.emit(
        "chat_message",
        {"room_type": "PUBLIC", "session_id": str(session_id), "message": payload},
        room=f"session:{session_id}",
    )
    return {"message_id": str(message.id), "attachments": attachments}
