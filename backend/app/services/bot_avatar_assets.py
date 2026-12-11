import asyncio
import hashlib
import json
import logging
import struct
from uuid import UUID, uuid4

import httpx
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert

from app.core.config import settings
from app.core.database import AsyncSessionLocal
from app.models.enums import OwnerType, Scope
from app.models.file import File
from app.services.background_jobs import JobOwner
from app.services.glb_optimize import shrink_glb_textures
from app.services.meshy_service import MESHY_V2_URL
from app.services.storage_service import storage_service

logger = logging.getLogger(__name__)
MODEL = "meshy-t2.5"
MODEL_CREDITS = 15
RIG_CREDITS = 5
RIG_CHECK_CREDITS = 1
ACTION_CREDITS = 3
RIG_POLYCOUNT_ERROR = "Il modello ha troppe facce. Usa «Rimaglia», poi premi «Anima» sulla versione alleggerita."
# Meshy emits the clips in the order of action_ids.
DEFAULT_ACTIONS = {
    "biped": {"idle": 0, "talk": 37, "listening": 47, "wave": 28},
    "quadruped": {"idle": 1104, "talk": 1108, "walk": 1107},
}
MAX_ANIMATION_CREDITS = RIG_CHECK_CREDITS + RIG_CREDITS + ACTION_CREDITS * max(map(len, DEFAULT_ACTIONS.values()))
MAX_ASSET_BYTES = 35 * 1024 * 1024
# What one student downloads to see the mascot, after texture shrinking. Rigged avatars
# (15k polygons) stay near 1-2 MB; only raw high-poly 3D Lab meshes go past this.
CHAT_AVATAR_MAX_BYTES = 8 * 1024 * 1024
TOO_DETAILED_FOR_CHAT = "Modello troppo dettagliato per la chat: rimaglialo nel Lab 3D (30.000 poligoni o meno) e riprova."
ASSET_PREFIX = "bot-avatars/"
GLB_TYPE = "model/gltf-binary"
MARINO_ID = UUID("00000000-0000-4000-8000-000000000001")


async def avatar_file(db, model_id: UUID) -> File:
    asset = await db.get(File, model_id)
    if not asset or not asset.storage_key.startswith(ASSET_PREFIX) or asset.mime_type != GLB_TYPE:
        raise HTTPException(404, "Mascotte non disponibile")
    return asset


def owns_avatar(asset: File, tenant_id: UUID, *, teacher_id: UUID | None = None, student_id: UUID | None = None) -> bool:
    return asset.tenant_id == tenant_id and bool(
        (teacher_id and asset.owner_teacher_id == teacher_id)
        or (student_id and asset.owner_student_id == student_id)
    )


async def require_owned_avatar(db, style, tenant_id: UUID, **owner) -> None:
    if style and style.model_id and style.model_id != MARINO_ID:
        asset = await avatar_file(db, style.model_id)
        if not owns_avatar(asset, tenant_id, **owner):
            raise HTTPException(404, "Mascotte non disponibile")


def read_glb(data: bytes) -> tuple[dict, int]:
    magic, version, length, json_size, chunk = struct.unpack_from("<4sIII4s", data)
    if magic != b"glTF" or version != 2 or length != len(data) or chunk != b"JSON" or 20 + json_size > length:
        raise ValueError("Invalid GLB header")
    offset = 20 + json_size
    gltf = json.loads(data[20:offset])
    if any("uri" in entry and not entry["uri"].startswith("data:") for field in ("buffers", "images") for entry in gltf.get(field, [])):
        raise ValueError("External resource")
    return gltf, offset


def validate_rigged_glb(data: bytes) -> None:
    try:
        gltf, _ = read_glb(data)
        if not gltf.get("skins") or not any("skin" in node for node in gltf.get("nodes", [])):
            raise ValueError("Skin missing")
    except (ValueError, TypeError, AttributeError, struct.error) as error:
        raise HTTPException(502, "Meshy non ha restituito una mascotte riggata utilizzabile.") from error


async def wait_for_task(client: httpx.AsyncClient, ctx, task: str, phase: str, start: float, span: float) -> dict:
    try:
        async with asyncio.timeout(15 * 60):
            while True:
                try:
                    response = await client.get(f"tasks/{task}")
                    if response.status_code == 429 or response.status_code >= 500:
                        await asyncio.sleep(6)
                        continue
                    response.raise_for_status()
                    state = response.json()
                except httpx.TransportError:
                    await asyncio.sleep(6)
                    continue
                status = state.get("status")
                if status == "SUCCEEDED":
                    return state["output"]
                if status in {"FAILED", "CANCELED", "CANCELLED", "EXPIRED"}:
                    message = (state.get("task_error") or {}).get("message")
                    raise HTTPException(502, message or f"Meshy non ha completato la fase «{phase}».")
                await ctx.progress(start + span * float(state.get("progress") or 0) / 100, phase, force=True)
                await asyncio.sleep(5)
    except asyncio.CancelledError:
        try:
            await asyncio.shield(client.delete(f"tasks/{task}"))
        except httpx.HTTPError:
            logger.warning("Meshy avatar cancellation failed for task %s", task)
        raise
    except TimeoutError as error:
        raise HTTPException(504, f"Meshy non ha completato la fase «{phase}» in tempo.") from error


def meshy_client() -> httpx.AsyncClient:
    return httpx.AsyncClient(
        base_url=f"{MESHY_V2_URL}/", headers={"Authorization": f"Bearer {settings.MESHY_API_KEY}"}, timeout=45,
    )


# Meshy rigs stop at the wrist (no finger bones), so the hands keep the shape they are modelled with:
# ask for relaxed, slightly curled fingers instead of stiff spread hands.
RELAXED_HANDS = " Relaxed natural hands with fingers together and gently curled, not spread."
PROMPT_LIMIT = 600  # Meshy text-to-3d prompt length


def with_relaxed_hands(prompt: str) -> str:
    return prompt[:PROMPT_LIMIT - len(RELAXED_HANDS)].rstrip() + RELAXED_HANDS


async def generate_rigged_avatar(instructions: str, ctx, charge) -> bytes:
    prompt = (
        "Single stylized non-human biped mascot, textured full body, facing +Z, T-pose, two clearly separated arms "
        "and two legs, visible head and feet, no props, no floor. Character design: " + instructions
    )
    async with meshy_client() as client:
        await ctx.progress(.02, "Creo la mascotte 3D", force=True)
        created = await client.post("text-to-3d", json={
            "prompt": with_relaxed_hands(prompt), "ai_model": MODEL, "should_texture": True, "texture_model": "meshy-7",
            "texture_resolution": "2k", "target_polycount": 15000, "pose_mode": "t-pose", "target_formats": ["glb"],
        })
        created.raise_for_status()
        model_id = created.json()["id"]
        await wait_for_task(client, ctx, model_id, "Creo la mascotte 3D", .04, .62)
        await charge("generation", MODEL_CREDITS)
        await ctx.progress(.67, "Applico lo scheletro", force=True)
        rigged = await client.post("rigging", json={
            "input_task_id": model_id, "animation_type": "biped", "skeleton_template": "mixamo",
        })
        rigged.raise_for_status()
        result = await wait_for_task(client, ctx, rigged.json()["id"], "Applico lo scheletro", .68, .25)
        await charge("rigging", RIG_CREDITS)

    await ctx.progress(.94, "Salvo la mascotte", force=True)
    model = await download_glb(result.get("rigged_character_glb_url"))
    validate_rigged_glb(model)
    return model


async def animate_model(task_id: str, ctx, charge) -> tuple[bytes, str]:
    async with meshy_client() as client:
        await ctx.progress(.02, "Verifico se il modello può essere animato", force=True)
        checked = await client.post("rigging/check", json={"input_task_id": task_id})
        checked.raise_for_status()
        check = await wait_for_task(client, ctx, checked.json()["id"], "Verifico il modello", .03, .17)
        await charge("rigging_check", RIG_CHECK_CREDITS)
        rig_type = check.get("animation_type")
        if not check.get("riggable") or rig_type not in DEFAULT_ACTIONS:
            reasons = check.get("reasons") or []
            if any(reason.get("code") == "too_many_faces" for reason in reasons):
                raise HTTPException(422, RIG_POLYCOUNT_ERROR)
            raise HTTPException(422, "Meshy richiede un personaggio bipede o quadrupede, in piedi e con gli arti ben distinti.")
        if not check.get("animatable"):
            raise HTTPException(422, "Meshy ha riconosciuto il personaggio ma non può applicargli le animazioni.")

        payload = {"input_task_id": task_id, "animation_type": rig_type}
        if rig_type == "biped":
            payload["skeleton_template"] = "mixamo"
        await ctx.progress(.21, "Applico lo scheletro", force=True)
        rigged = await client.post("rigging", json=payload)
        rigged.raise_for_status()
        rig_id = rigged.json()["id"]
        await wait_for_task(client, ctx, rig_id, "Applico lo scheletro", .22, .35)
        await charge("rigging", RIG_CREDITS)

        actions = DEFAULT_ACTIONS[rig_type]
        await ctx.progress(.58, "Applico le animazioni", force=True)
        animated = await client.post("animations", json={"rig_task_id": rig_id, "action_ids": list(actions.values())})
        animated.raise_for_status()
        result = await wait_for_task(client, ctx, animated.json()["id"], "Applico le animazioni", .59, .34)
        await charge("animations", len(actions) * ACTION_CREDITS)

    await ctx.progress(.94, "Salvo l’avatar animato", force=True)
    data = await download_glb(result.get("animation_glb_url"))
    return name_animation_clips(data, list(actions)), rig_type


def name_animation_clips(data: bytes, names: list[str]) -> bytes:
    validate_rigged_glb(data)
    gltf, offset = read_glb(data)
    clips = gltf.get("animations") or []
    if len(clips) != len(names) or any(not clip.get("channels") for clip in clips):
        raise HTTPException(502, "Meshy non ha restituito tutte le animazioni richieste.")
    for clip, name in zip(clips, names):
        clip["name"] = name
    chunk = json.dumps(gltf, separators=(",", ":")).encode()
    chunk += b" " * (-len(chunk) % 4)
    binary = data[offset:]
    return struct.pack("<4sIII4s", b"glTF", 2, 20 + len(chunk) + len(binary), len(chunk), b"JSON") + chunk + binary


async def download_glb(url: str | None) -> bytes:
    parsed = httpx.URL(url or "")
    if parsed.scheme != "https" or parsed.host not in {"assets.meshy.ai", "cdn.meshy.ai"} or parsed.port is not None:
        raise HTTPException(502, "Meshy non ha restituito un modello GLB.")
    data = bytearray()
    async with httpx.AsyncClient(timeout=65) as download:
        async with download.stream("GET", parsed) as response:
            response.raise_for_status()
            async for chunk in response.aiter_bytes():
                data.extend(chunk)
                if len(data) > MAX_ASSET_BYTES:
                    raise HTTPException(422, "Il modello è troppo grande per la chat.")
    return bytes(data)


async def save_avatar(
    data: bytes, owner: JobOwner, instructions: str, *, source_id: UUID | None = None, variant: str | None = None,
) -> UUID:
    if variant == "static":
        try:
            read_glb(data)
        except (ValueError, TypeError, AttributeError, struct.error) as error:
            raise HTTPException(502, "Il GLB di Meshy non può essere usato come avatar.") from error
    file_id = source_id or uuid4()
    key = f"{ASSET_PREFIX}{owner.tenant_id}/{file_id}.glb"
    if variant:
        key = f"{ASSET_PREFIX}{owner.tenant_id}/{file_id}/{variant}.glb"
    name = " ".join(instructions.replace("\0", "").split())[:90] or "Mascotte"
    # Every student who meets the mascot downloads it: 2048 px textures made it ~12 MB.
    data = await asyncio.to_thread(shrink_glb_textures, data)
    if len(data) > CHAT_AVATAR_MAX_BYTES:
        raise HTTPException(422, TOO_DETAILED_FOR_CHAT)
    await asyncio.to_thread(storage_service.upload_file, key, data, GLB_TYPE)
    try:
        async with AsyncSessionLocal() as db:
            statement = insert(File).values(
                id=file_id, tenant_id=owner.tenant_id, owner_type=OwnerType.TEACHER if owner.user_id else OwnerType.STUDENT,
                owner_teacher_id=owner.user_id, owner_student_id=owner.student_id, scope=Scope.USER, storage_key=key,
                filename=f"{name}.glb", mime_type=GLB_TYPE, size_bytes=len(data),
                checksum_sha256=hashlib.sha256(data).hexdigest(),
            )
            if source_id:
                # Preserve the ID referenced by chatbot settings when adding animations.
                statement = statement.on_conflict_do_update(
                    index_elements=[File.id],
                    set_={field: getattr(statement.excluded, field) for field in ("storage_key", "size_bytes", "checksum_sha256")},
                    where=(File.tenant_id == owner.tenant_id) & File.storage_key.endswith("/static.glb"),
                ) if variant in DEFAULT_ACTIONS else statement.on_conflict_do_nothing(index_elements=[File.id])
            await db.execute(statement)
            await db.commit()
    except BaseException:
        if await _not_saved(file_id):
            await asyncio.to_thread(storage_service.delete_file, key)
        raise
    return file_id


async def _not_saved(file_id: UUID) -> bool:
    try:
        async with AsyncSessionLocal() as db:
            return await db.scalar(select(File.id).where(File.id == file_id)) is None
    except Exception:
        logger.warning("Could not verify the stored avatar %s", file_id)
        return False

