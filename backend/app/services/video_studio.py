"""Video Studio pipeline: source text -> screenplay -> reference sheets + keyframes -> 5 s shots -> final cut.

Visual consistency strategy
  1. The LLM "director" writes a *style bible* and a cast of entities (characters, objects, settings),
     each with one locked, detailed visual description reused verbatim in every prompt.
  2. Recurring entities get reference images. Keyframes share those references and a style anchor,
     so individual frames can be generated concurrently without propagating drift.
  3. Each shot becomes a 5 s clip (animatic: slow camera move + narration caption, ffmpeg) and the
     clips are concatenated. OpenRouter animations are reviewed before they enter the timeline.
"""
import asyncio
import base64
import copy
import hashlib
import json
import logging
import os
import subprocess
import tempfile
import time
import uuid
import httpx
from typing import Any, Optional

from app.services.model_roles import is_overridden, model_for, pair_for
from app.core.config import settings
from app.core.database import AsyncSessionLocal
from app.core.pricing import PRICING_CATALOG, USD_TO_EUR, calculate_cost
from app.models.user import User
from app.models.video_project import VideoProject
from app.services import background_jobs, voice_lab, voice_lab_billing
from app.services.credit_service import credit_service
from app.services.json_extract import extract_json
from app.services.llm_service import llm_service
from app.services.storage_service import storage_service
from app.services import openrouter
from app.services.visual_comprehension import image_part

logger = logging.getLogger(__name__)

SHOT_SECONDS = 5
MAX_SHOTS = 12          # shots the director writes
MAX_TIMELINE = 40       # clips on the timeline (generated + uploaded)
IMAGE_CONCURRENCY = 3
TRANSITIONS = {  # ffmpeg xfade name -> Italian label ("none" = hard cut)
    "none": "Taglio netto", "fade": "Dissolvenza", "fadeblack": "Dissolvenza da nero", "fadewhite": "Dissolvenza da bianco",
    "wipeleft": "Tendina a sinistra", "wiperight": "Tendina a destra", "slideleft": "Scorrimento a sinistra",
    "slideright": "Scorrimento a destra", "circleopen": "Cerchio che si apre", "zoomin": "Zoom", "pixelize": "Pixel",
    "radial": "Radiale",
}
VOICE_CHARS_PER_SECOND = 14.0  # spoken Italian/English, used to size clips before the voice exists

STYLES: dict[str, dict] = {
    "flat_2d": {"label": "Illustrazione 2D piatta", "prompt": "flat 2D vector illustration, clean shapes, bold solid colors, minimal shading, friendly educational explainer style"},
    "watercolor": {"label": "Acquerello", "prompt": "soft watercolor illustration, visible paper texture, gentle color bleeding, hand-painted children's science book style"},
    "pixar_3d": {"label": "3D animato", "prompt": "stylized 3D animated film look, soft global illumination, rounded friendly shapes, vivid colors, subsurface scattering"},
    "paper_cutout": {"label": "Paper cut-out", "prompt": "layered paper cut-out collage, handmade craft look, soft drop shadows between layers, matte colors"},
    "scientific": {"label": "Illustrazione scientifica", "prompt": "scientific textbook illustration, precise labelled-diagram look, clean linework, muted natural palette on a light background"},
    "clay": {"label": "Claymation", "prompt": "claymation stop-motion look, handmade plasticine textures, soft studio lighting, shallow depth of field"},
    "documentary": {"label": "Documentario realistico", "prompt": "photorealistic nature-documentary cinematography, natural light, shallow depth of field, high detail"},
    "isometric": {"label": "Infografica isometrica", "prompt": "isometric 3D infographic style, clean geometric forms, pastel palette, soft shadows, white background"},
}

# gpt-image sizes (image) and delivered video size per aspect ratio.
ASPECTS = {
    "16:9": {"image": "1536x1024", "w": 1280, "h": 720},
    "9:16": {"image": "1024x1536", "w": 720, "h": 1280},
    "1:1": {"image": "1024x1024", "w": 960, "h": 960},
}
# gpt-image list prices (USD, 1536x1024 / 1024x1536) per quality; the API does not return a cost.
IMAGE_COST_BY_QUALITY = {"low": 0.016, "medium": 0.063, "high": 0.25}
IMAGE_COST_EST_USD = IMAGE_COST_BY_QUALITY["medium"]

_LANG = {"it": "italiano", "en": "English"}

DIRECTOR_SYSTEM = """You are a director and screenwriter of short educational documentary videos.
Turn the source material into a screenplay of visually-driven shots of exactly {seconds} seconds each.
The video is understood mainly through images: every shot must SHOW a concept (process, structure, cause/effect), not just a talking head.

Return ONLY a JSON object:
{{
  "title": "short video title",
  "logline": "one sentence on what the viewer will understand",
  "style_bible": "2-3 sentences, English: palette, lighting, camera language, mood. Applies to every shot.",
  "entities": [
    {{"id": "e1", "name": "...", "kind": "character|object|setting",
      "description": "English. ONE locked, concrete visual description (shape, colors, size, materials, distinctive marks). Reused verbatim in every shot, so be specific and visual."}}
  ],
  "shots": [
    {{"n": 1, "title": "...",
      "narration": "voice-over text in {language}, 1-2 short sentences that fit {seconds} seconds",
      "framing": "English. Shot size + camera angle, e.g. 'extreme wide establishing shot, eye level', 'close-up, low angle', 'macro detail', 'top-down overhead', 'cutaway cross-section'.",
      "visual": "English. The STILL composition at the first frame: what is where, foreground/background, which entities are present. No text/labels in the image.",
      "motion": "English. What moves during {seconds} seconds and how the camera moves. One simple action, no cuts.",
      "entities": ["e1"]}}
  ]
}}
Rules: exactly {n_shots} shots; at most 5 entities; keep the same entity ids across shots; one simple continuous action per shot;
make every first frame clearly distinguishable from the others: consecutive shots never share the same framing, and each shot changes
at least one of shot size, camera angle, location or main subject (alternate wide / medium / close-up / detail views, inside / outside, scale changes);
give every recurring subject one entity id and list it in every shot where it appears, including recurring locations;
lock clothing, proportions, markings and object geometry unless the story explicitly requires a change.
Prefer motion a short clip can animate reliably: one slow action or camera move, minimal occlusion and overlapping limbs,
no cuts, morphing or simultaneous complex movements. Never put readable text in images; scientifically accurate; level: {level}."""


def new_id() -> str:
    return uuid.uuid4().hex[:8]


def ensure_ids(script: dict) -> dict:
    """Legacy projects have no stable shot ids: derive them once from the shot number."""
    for shot in script.get("shots", []):
        shot.setdefault("id", f"s{shot.get('n')}")
    return script


def build_style_prefix(project: VideoProject) -> str:
    style = STYLES.get(project.style_key, STYLES["flat_2d"])["prompt"]
    bible = (project.script or {}).get("style_bible", "")
    return f"{style}. {bible}".strip()


async def generate_script(project: VideoProject) -> dict:
    n_shots = int(max(2, min(MAX_SHOTS, project.target_shots or 6)))
    system = DIRECTOR_SYSTEM.format(
        seconds=SHOT_SECONDS,
        n_shots=n_shots,
        language=_LANG.get(project.language, project.language),
        level="clear for secondary-school students",
    )
    user = f"SOURCE MATERIAL:\n{(project.source_text or '')[:12000]}"
    if project.brief:
        user = f"DIRECTOR'S BRIEF (what to convey and how):\n{project.brief}\n\n{user}"
    provider, model = pair_for("video.script")
    resp = await llm_service.generate(
        [{"role": "user", "content": user}],
        system_prompt=system,
        provider=provider,
        model=model,
        temperature=0.6,
        max_tokens=6000,
        allow_web_search=False,
    )
    data = extract_json(resp.content)
    entities = [
        {"id": str(e["id"]), "name": str(e.get("name", "")), "kind": str(e.get("kind", "object")),
         "description": str(e.get("description", ""))}
        for e in (data.get("entities") or []) if e.get("id")
    ][:5]
    known = {e["id"] for e in entities}
    shots = []
    for i, s in enumerate(data.get("shots") or [], start=1):
        shots.append({
            "n": i,
            "id": new_id(),
            "title": str(s.get("title") or f"Shot {i}"),
            "narration": str(s.get("narration") or ""),
            "framing": str(s.get("framing") or ""),
            "visual": str(s.get("visual") or ""),
            "motion": str(s.get("motion") or ""),
            "entities": list(dict.fromkeys(str(e) for e in (s.get("entities") or []) if str(e) in known)),
            "status": "pending",
        })
    if not shots:
        raise ValueError("Lo script generato non contiene shot")
    return {
        "title": str(data.get("title") or project.title),
        "logline": str(data.get("logline") or ""),
        "style_bible": str(data.get("style_bible") or ""),
        "entities": entities,
        "shots": shots[:n_shots],
    }



INSERT_SYSTEM = """You are the director of a short educational video. The screenplay already exists; the user wants ONE new shot added.
Write that single shot so it fits the story: same tone, language, visual style and cast. It sits between the PREVIOUS and NEXT shots
(either may be missing) and must flow naturally from one to the other without repeating them.
Return ONLY a JSON object:
{{"title": "...", "narration": "voice-over in {language}, 1-2 short sentences that fit {seconds} seconds (empty string if the user wants no voice)",
 "framing": "English. Shot size + camera angle, different from the neighbouring shots.",
 "visual": "English. The STILL composition at the first frame: framing, what is where, which cast members are present. No text/labels in the image.",
 "motion": "English. What moves during {seconds} seconds and how the camera moves. One simple action, no cuts.",
 "entities": ["ids of the existing cast members that appear"]}}
Use only these entity ids: {ids}. Never put readable text in images."""


async def draft_shot(project: VideoProject, script: dict, prompt: str, position: int) -> dict:
    """LLM: turn the user's request into a shot that fits the existing screenplay at `position`."""
    shots = script.get("shots", [])
    entities = script.get("entities", [])

    def brief(sh: Optional[dict]) -> str:
        if not sh:
            return "(none)"
        return f"{sh.get('title', '')} | narration: {sh.get('narration', '')} | framing: {sh.get('framing', '')} | visual: {sh.get('visual', '')}"

    context = (
        f"VIDEO: {script.get('title', project.title)}\nLOGLINE: {script.get('logline', '')}\nSTYLE BIBLE: {script.get('style_bible', '')}\n"
        "CAST:\n" + "\n".join(f"- {e['id']} {e.get('name', '')}: {e.get('description', '')}" for e in entities)
        + f"\n\nPREVIOUS SHOT: {brief(shots[position - 1] if 0 < position <= len(shots) else None)}"
        + f"\nNEXT SHOT: {brief(shots[position] if 0 <= position < len(shots) else None)}"
        + f"\n\nUSER REQUEST FOR THE NEW SHOT:\n{prompt.strip()[:2000]}"
    )
    system = INSERT_SYSTEM.format(seconds=SHOT_SECONDS, language=_LANG.get(project.language, project.language),
                                  ids=", ".join(e["id"] for e in entities) or "(none)")
    provider, model = pair_for("video.script")
    resp = await llm_service.generate([{"role": "user", "content": context}], system_prompt=system,
                                      provider=provider, model=model,
                                      temperature=0.6, max_tokens=1200, allow_web_search=False)
    data = extract_json(resp.content)
    known = {e["id"] for e in entities}
    visual = str(data.get("visual") or "").strip()
    if not visual:
        raise ValueError("Non sono riuscito a scrivere la clip: riprova con una descrizione più precisa")
    return {
        "id": new_id(), "n": 0, "title": str(data.get("title") or "Nuova clip")[:120],
        "narration": str(data.get("narration") or ""), "framing": str(data.get("framing") or ""), "visual": visual, "motion": str(data.get("motion") or ""),
        "entities": [str(e) for e in (data.get("entities") or []) if str(e) in known], "status": "pending",
    }


async def run_insert_clip(project_id: uuid.UUID, shot_id: str, *, with_clip: bool = False) -> None:
    """Image (and, if asked, clip + voice) for ONE new shot. Other clips are left untouched."""
    if await run_storyboard(project_id, [shot_id]) and with_clip:
        await run_render(project_id, [shot_id], assemble=False)


# ── background runs ──────────────────────────────────────────────────────────

_running: set[uuid.UUID] = set()
_job_ctx: dict[uuid.UUID, background_jobs.JobContext] = {}
BUSY_STATUSES = ("storyboarding", "rendering", "scripting")


def is_running(project_id: uuid.UUID) -> bool:
    return project_id in _running


async def launch(project_id: uuid.UUID, coro_factory, *, owner: User, title: str, expected_seconds: float = 120,
                 description: Optional[str] = None) -> None:
    """Run a long step as a background job: survives page changes and shows in the navbar indicator."""
    _running.add(project_id)

    async def work(ctx: background_jobs.JobContext):
        _job_ctx[project_id] = ctx
        try:
            await coro_factory(project_id)
        except asyncio.CancelledError:
            def stop(p, s):
                p.status = "storyboard_ready" if any(x.get("keyframe_key") for x in s.get("shots", [])) else ("script_ready" if s.get("shots") else "draft")
                p.phase_label, p.error = None, "Operazione annullata"
            await asyncio.shield(_save(project_id, stop))
            raise
        except Exception as exc:
            await _save(project_id, lambda p, s: _failed(p, str(exc)))
            raise
        finally:
            _job_ctx.pop(project_id, None)
            _running.discard(project_id)
        async with AsyncSessionLocal() as db:
            project = await db.get(VideoProject, project_id)
            if project and project.error:
                raise RuntimeError(project.error)
        return {"project_id": str(project_id)}

    try:
        await background_jobs.start_task_job(
            background_jobs.JobOwner(tenant_id=owner.tenant_id, user_id=owner.id),
            kind="video_studio", title=title, description=description,
            route=f"/teacher/video-studio/{project_id}", resource_id=str(project_id),
            expected_seconds=expected_seconds, work=work)
    except Exception:
        _running.discard(project_id)
        raise


async def _phase(project_id: uuid.UUID, label: str, fraction: Optional[float] = None) -> None:
    """Update the project's visible phase and the navbar job progress."""
    await _save(project_id, lambda p, s: setattr(p, "phase_label", label))
    ctx = _job_ctx.get(project_id)
    if ctx:
        await ctx.progress(fraction, label, force=True)


def reconcile_stale(project: VideoProject) -> bool:
    """A busy status with no live task means the server restarted mid-run: report it as interrupted."""
    if project.status in BUSY_STATUSES and project.id not in _running:
        has_images = any(x.get("keyframe_key") for x in (project.script or {}).get("shots", []))
        project.status = "storyboard_ready" if has_images else ("script_ready" if (project.script or {}).get("shots") else "draft")
        project.phase_label = None
        project.error = "Generazione interrotta (riavvio del server). Riavviala: ciò che era già pronto non viene rifatto né ripagato."
        return True
    return False


async def _save(project_id: uuid.UUID, mutate) -> None:
    """Re-load the project, apply mutate(project, script) to a fresh copy of the script and commit."""
    async with AsyncSessionLocal() as db:
        project = await db.get(VideoProject, project_id, with_for_update=True)
        if not project:
            return
        script = copy.deepcopy(project.script or {})
        ensure_ids(script)
        mutate(project, script)
        project.script = script  # reassign so JSONB change is detected
        await db.commit()


def _patch_shot(script: dict, shot_id: str, **fields) -> None:
    for sh in script.get("shots", []):
        if sh["id"] == shot_id:
            sh.update(fields)


async def _charge(project_id: uuid.UUID, provider: str, model: str, usd: float, detail: dict) -> None:
    """Add a real/estimated provider cost to the project and to the owner's credit budget."""
    if usd <= 0:
        return
    async with AsyncSessionLocal() as db:
        project = await db.get(VideoProject, project_id, with_for_update=True)
        if not project:
            return
        project.cost_usd = (project.cost_usd or 0) + usd
        owner = await db.get(User, project.owner_id)
        if owner and owner.tenant_id:
            await credit_service.track_usage(
                db, owner.tenant_id, provider, model, round(usd * USD_TO_EUR, 6),
                {"type": "video_studio", "service": "Video Studio", "project_id": str(project_id), **detail},
                teacher_id=owner.id,
            )
        await db.commit()


async def _put(key: str, data: bytes, content_type: str) -> None:
    await asyncio.to_thread(storage_service.upload_file, key, data, content_type)


async def _get(key: str) -> bytes:
    return await asyncio.to_thread(storage_service.download_file, key)


def image_cost_usd(quality: str | None = None, *, model: str | None = None) -> float:
    estimate = IMAGE_COST_BY_QUALITY.get(quality or settings.VIDEO_STUDIO_IMAGE_QUALITY, IMAGE_COST_EST_USD)
    if model is None:
        model = model_for("video.storyboard")
    price = PRICING_CATALOG.get(model)
    if price and price.per_image and is_overridden("video.storyboard"):
        return max(estimate, price.input_price / USD_TO_EUR)
    return estimate


def _image_size(aspect: str, model: str, *, sheet: bool = False) -> str:
    dims = ASPECTS.get(aspect, ASPECTS["16:9"])
    if sheet:
        return "1024x1024"
    if model.startswith("gpt-image-2"):
        return f"{dims['w']}x{dims['h']}"
    return dims["image"]


async def _gpt_image(model: str, prompt: str, size: str, refs: list[bytes], quality: Optional[str] = None) -> bytes:
    """Generate JPEG directly, using the edit endpoint for reference-guided frames."""
    client = llm_service.openai_client
    if client is None:
        raise RuntimeError("OPENAI_API_KEY non configurata")
    options = dict(model=model, prompt=prompt, n=1, size=size,
                   quality=quality or settings.VIDEO_STUDIO_IMAGE_QUALITY, output_format="jpeg", output_compression=92)
    if refs:
        files = [(f"ref{i}.jpg", data, "image/jpeg") for i, data in enumerate(refs[:8])]
        if options["model"] in {"gpt-image-1", "gpt-image-1.5"}:
            options["input_fidelity"] = "high"
        resp = await client.images.edit(image=files, **options)
    else:
        resp = await client.images.generate(**options)
    b64 = resp.data[0].b64_json
    if not b64:
        raise RuntimeError("Il modello immagine non ha restituito dati")
    return base64.b64decode(b64)


def sheet_entities(script: dict) -> set[str]:
    """Reference sheets only pay off for entities that recur: single-use ones live in the shot prompt."""
    counts: dict[str, int] = {}
    for shot in script.get("shots", []):
        for e in set(shot.get("entities", [])):
            counts[e] = counts.get(e, 0) + 1
    return {e for e, n in counts.items() if n >= 2}


def storyboard_cost(script: dict, targets: list[dict]) -> float:
    needed = {eid for sh in targets for eid in sh.get("entities", [])} & sheet_entities(script)
    sheets = sum(e["id"] in needed and not e.get("sheet_key") for e in script.get("entities", []))
    return len(targets) * image_cost_usd() + sheets * image_cost_usd("low")


def render_cost(script: dict, targets: list[dict], voice_targets: list[dict],
                durations: list[int], price_per_second: float) -> float:
    render = script.get("render_settings") or {}
    seconds = sum(render.get("duration") or openrouter.pick_duration(durations, estimate_clip_seconds(s.get("narration", "")))
                  for s in targets) if price_per_second else 0
    voice = script.get("voice") or {}
    chars = sum(len(text) for s in voice_targets if (text := (s.get("narration") or "").strip())
                and (not s.get("audio_key") or s.get("audio_sig") != voice_signature(voice["voice_id"], text))) if voice.get("voice_id") else 0
    return seconds * price_per_second + (voice_lab_billing.quote("tts", characters=chars, model=settings.VIDEO_STUDIO_TTS_MODEL)["usd"] if chars else 0.0)


def _failed(project: VideoProject, message: str) -> None:
    project.status, project.phase_label, project.error = "failed", None, message


async def _check_budget(project_id: uuid.UUID, cost_usd: float) -> None:
    if cost_usd <= 0:
        return
    async with AsyncSessionLocal() as db:
        project = await db.get(VideoProject, project_id)
        owner = await db.get(User, project.owner_id)
        if owner and owner.tenant_id and not await credit_service.check_availability(
                db, owner.tenant_id, cost_usd * USD_TO_EUR, teacher_id=owner.id):
            raise ValueError("Crediti insufficienti per completare il video")


async def run_storyboard(project_id: uuid.UUID, only_shots: Optional[list[str]] = None, *, complete: bool = False) -> bool:
    """Build recurring subject references and parallel keyframes anchored to one stable image."""
    async with AsyncSessionLocal() as db:
        project = await db.get(VideoProject, project_id)
        script = ensure_ids(copy.deepcopy(project.script))
        prefix = build_style_prefix(project)
        aspect = project.aspect
    base = f"video-studio/{project_id}"
    shots = [s for s in script["shots"] if s.get("source") != "upload"]
    targets = [s for s in shots if (s["id"] in only_shots if only_shots else not s.get("keyframe_key"))]
    if not targets:
        return True
    image_model = model_for("video.storyboard")
    sheet_usd = image_cost_usd("low", model=image_model)
    frame_usd = image_cost_usd(model=image_model)
    entities = {e["id"]: e for e in script.get("entities", [])}
    recurring = sheet_entities(script)
    needed = {eid for sh in targets for eid in sh.get("entities", [])}
    sheets = [e for eid, e in entities.items() if eid in recurring and eid in needed and not e.get("sheet_key")]
    total = len(sheets) + len(targets)
    completed = 0
    slots = asyncio.Semaphore(IMAGE_CONCURRENCY)
    phase_lock = asyncio.Lock()

    async def progress(label: str) -> None:
        nonlocal completed
        async with phase_lock:
            completed += 1
            ceiling = 0.55 if complete else 0.98
            await _phase(project_id, f"{label} · {completed}/{total}", ceiling * completed / total)

    async def generate_sheet(ent: dict) -> None:
        async with slots:
            hint = (
                "environment concept art, wide establishing view" if ent.get("kind") == "setting" else
                "one isolated subject, one full view on a plain neutral background"
            )
            image = await _gpt_image(image_model, f"{prefix}. {hint}. {ent['name']}: {ent['description']}. No text or labels.",
                                     _image_size(aspect, image_model, sheet=True), [], "low")
            key = f"{base}/sheet_{ent['id']}.jpg"
            await _put(key, image, "image/jpeg")
            await _charge(project_id, "openai", image_model, sheet_usd, {"step": "sheet"})
            ent.update(sheet_key=key, sheet_ver=int(time.time()))

            def apply(p, s):
                for e in s.get("entities", []):
                    if e["id"] == ent["id"]:
                        e.update(sheet_key=key, sheet_ver=ent["sheet_ver"])
            await _save(project_id, apply)
            await progress("Riferimenti visivi")

    order = [s["id"] for s in shots]

    def neighbours(shot: dict) -> str:
        i = order.index(shot["id"])
        near = [shots[j] for j in (i - 1, i + 1) if 0 <= j < len(shots)]
        return "\n".join(f"- {(n.get('framing') or '').strip()} {n.get('visual', '')[:240]}".strip() for n in near)

    async def generate_frame(shot: dict, anchor: Optional[bytes], references: dict[str, bytes]) -> bytes:
        async with slots:
            cast = [entities[e] for e in dict.fromkeys(shot.get("entities", [])) if e in entities]
            referenced = [e for e in cast if e["id"] in references][:7]
            refs = [references[e["id"]] for e in referenced]
            subject_map = ", ".join(f"image {i}: {e['name']}" for i, e in enumerate(referenced, start=1))
            descriptions = "\n".join(f"{e['name']}: {e['description']}" for e in cast)
            framing = (shot.get("framing") or "").strip()
            prompt = f"{prefix}\n"
            if framing:
                prompt += f"Camera framing (mandatory): {framing}\n"
            prompt += f"Composition: {shot['visual']}\nLocked subject designs:\n{descriptions}"
            if subject_map:
                prompt += (f"\nReference identities ({subject_map}). Match exact faces, clothes, proportions, markings and materials, "
                           "but pose and place them as this shot requires: the reference sheets are not a layout.")
            if anchor:
                refs.append(anchor)
                prompt += (
                    "\nThe last reference is ONLY a style sample (palette, line work, lighting, rendering). Do NOT copy its "
                    "composition, camera distance, angle, background layout or subject placement."
                )
            near = neighbours(shot)
            if near:
                prompt += f"\nThis frame must look clearly different from the neighbouring shots:\n{near}"
            prompt += "\nOne clean frame. Keep important details away from the edges. No text, labels, borders or duplicated subjects."
            for attempt in range(2):
                image = await _gpt_image(image_model, prompt, _image_size(aspect, image_model), refs)
                await _charge(project_id, "openai", image_model, frame_usd, {"step": "keyframe"})
                issue = await _review_visual(
                    project_id, [image, *refs], "keyframe_review",
                    "The first image is a new shot. Subsequent images are references for subject identity or film style. "
                    "Flag only conspicuous defects: malformed anatomy or objects, unintended duplicates, garbled text, substantial "
                    "changes in recurring subject identity or visual style, or a frame that nearly repeats the composition and "
                    "camera distance of the last reference instead of the requested framing. Different composition or pose is intentional. "
                    f"Expected framing: {shot.get('framing') or 'any'}. Expected scene: {shot['visual']}",
                )
                if not issue:
                    break
                if attempt:
                    raise ValueError(f"Immagine «{shot['title']}» da rivedere: {issue}")
                await _check_budget(project_id, image_cost_usd())
                prompt += f"\nFix this specific visual defect spotted by the reviewer: {issue}"
            key = f"{base}/key_{shot['id']}.jpg"
            await _put(key, image, "image/jpeg")

            def apply(p, s):
                for sh in s["shots"]:
                    if sh["id"] == shot["id"]:
                        sh.update(keyframe_key=key, keyframe_ver=int(time.time()), status="keyframe", error=None)
                        for stale in ("video_key", "video_ver", "clip_dur", "trim_in", "trim_out",
                                      "openrouter_job_id", "review_note", "clip_engine"):
                            sh.pop(stale, None)
                p.final_key = None
            await _save(project_id, apply)
            await progress("Immagini")
            return image

    async def finish_batch(*coroutines) -> None:
        # Keep successful siblings when one provider call fails, so a retry only fills the gaps.
        results = await asyncio.gather(*coroutines, return_exceptions=True)
        for result in results:
            if isinstance(result, BaseException):
                raise result

    try:
        if sheets:
            await _phase(project_id, f"Riferimenti visivi · 0/{total}", 0.04 if complete else 0.01)
            await finish_batch(*(generate_sheet(e) for e in sheets))
        reference_entities = [e for eid, e in entities.items() if eid in needed and e.get("sheet_key")]
        reference_data = await asyncio.gather(*(_get(e["sheet_key"]) for e in reference_entities))
        references = {e["id"]: data for e, data in zip(reference_entities, reference_data)}
        target_ids = {s["id"] for s in targets}
        anchor_key = next((s["keyframe_key"] for s in shots if s["id"] not in target_ids and s.get("keyframe_key")), None)
        if anchor_key:
            anchor = await _get(anchor_key)
        else:
            await _phase(project_id, "Prima immagine", None)
            anchor = await generate_frame(targets.pop(0), None, references)
        await finish_batch(*(generate_frame(s, anchor, references) for s in targets))
        next_status = "rendering" if complete else "storyboard_ready"
        await _save(project_id, lambda p, s: (setattr(p, "status", next_status), setattr(p, "phase_label", None), setattr(p, "error", None)))
        return True
    except Exception as exc:
        logger.exception("video studio storyboard failed")
        await _save(project_id, lambda p, s: _failed(p, str(exc) or exc.__class__.__name__))
        return False


def _ffmpeg(cmd: list[str], timeout: int = 300) -> None:
    proc = subprocess.run(cmd, capture_output=True, timeout=timeout)
    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg: {proc.stderr.decode(errors='ignore')[-400:]}")


def _probe(data: bytes) -> tuple[float, bool]:
    """(duration seconds, has audio stream) of a media blob."""
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "in.media")
        with open(path, "wb") as fh:
            fh.write(data)
        out = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration:stream=codec_type", "-of", "json", path],
            capture_output=True, timeout=60, check=True,
        )
    info = json.loads(out.stdout)
    duration = float(info.get("format", {}).get("duration") or 0)
    has_audio = any(s.get("codec_type") == "audio" for s in info.get("streams", []))
    return duration, has_audio


def _clip_from_image(image: bytes, width: int, height: int, zoom_in: bool, seconds: float) -> bytes:
    """Render a slow, eased camera move at higher sampling resolution to reduce jitter."""
    frames = max(2, round(seconds * 25))
    with tempfile.TemporaryDirectory() as tmp:
        img = os.path.join(tmp, "in.jpg")
        out = os.path.join(tmp, "out.mp4")
        with open(img, "wb") as fh:
            fh.write(image)
        direction = "-" if zoom_in else "+"
        zoom = f"1.035{direction}0.035*cos(PI*on/{frames - 1})"
        vf = (
            f"scale={width * 3}:{height * 3}:force_original_aspect_ratio=increase:flags=lanczos,crop={width * 3}:{height * 3},"
            f"zoompan=z='{zoom}':d={frames}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s={width}x{height}:fps=25"
        )
        cmd = ["ffmpeg", "-y", "-i", img, "-vf", vf, "-frames:v", str(frames),
               "-c:v", "libx264", "-preset", "fast", "-crf", "18", "-pix_fmt", "yuv420p", "-an", out]
        _ffmpeg(cmd)
        with open(out, "rb") as fh:
            return fh.read()


def estimate_clip_seconds(narration: str) -> float:
    return max(1.0, len((narration or "").strip()) / VOICE_CHARS_PER_SECOND + 0.6)


def _review_frames(clip: bytes) -> list[bytes]:
    """Decode the clip, taking four samples spread across its duration."""
    length, _ = _probe(clip)
    if not 0.3 <= length <= 65:
        raise ValueError("Durata della clip non valida")
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "clip.mp4")
        with open(path, "wb") as fh:
            fh.write(clip)
        _ffmpeg(["ffmpeg", "-v", "error", "-xerror", "-i", path, "-map", "0:v:0",
                 "-vf", f"fps={4 / length:.6f},scale=512:512:force_original_aspect_ratio=decrease",
                 "-an", os.path.join(tmp, "frame-%02d.jpg")], timeout=60)
        frames = sorted(name for name in os.listdir(tmp) if name.startswith("frame-"))
        if len(frames) < 3:
            raise ValueError("Fotogrammi insufficienti per la revisione")
        samples = []
        for name in frames[:4]:
            with open(os.path.join(tmp, name), "rb") as fh:
                samples.append(fh.read())
        return samples


async def _review_visual(project_id: uuid.UUID, frames: list[bytes], step: str, prompt: str) -> Optional[str]:
    provider, model = pair_for("video.review")
    if provider == "anthropic" and not llm_service.anthropic_client:
        provider, model = "openai", "gpt-4.1-mini"
    content = [{"type": "text", "text": prompt}]
    for frame in frames:
        content.append(image_part(provider, f"data:image/jpeg;base64,{base64.b64encode(frame).decode()}"))
    async with asyncio.timeout(45):
        response = await llm_service.generate(
            [{"role": "user", "content": content}], provider=provider, model=model,
            system_prompt='Review visuals. Return JSON only: {"ok": true or false, "issue": "short reason in Italian when false"}.',
            temperature=0, max_tokens=500, allow_web_search=False,
        )
    cost = calculate_cost(response.provider, response.model, response.prompt_tokens, response.completion_tokens)
    await _charge(project_id, response.provider, response.model, cost / USD_TO_EUR, {"step": step})
    verdict = extract_json(response.content)
    if not isinstance(verdict.get("ok"), bool):
        raise ValueError("Il revisore non ha restituito un esito valido.")
    if verdict["ok"]:
        return None
    return str(verdict.get("issue") or "La revisione ha rilevato artefatti visivi.")[:250]


async def review_clip(project_id: uuid.UUID, clip: bytes, image: bytes, shot: dict) -> Optional[str]:
    """Return a review note for unusable motion or material deviations from the source image."""
    try:
        frames = await asyncio.to_thread(_review_frames, clip)
    except (ValueError, RuntimeError, subprocess.SubprocessError) as exc:
        logger.info("Unreadable generated clip for %s: %s", project_id, exc)
        return "La clip generata presenta problemi di riproduzione."
    return await _review_visual(
        project_id, [image, *frames], "clip_review",
        "The first image is the approved source frame. The other images are successive frames of one clip. "
        "Flag only material defects: warped anatomy or geometry, shape or identity drift, duplicated subjects, "
        "abrupt changes in background or palette, stray text, severe blur, tearing or corrupted frames. "
        "Intentional motion and camera angle changes are acceptable. Expected motion: " + str(shot.get("motion", ""))[:1000],
    )


async def _render_settings(project_id: uuid.UUID) -> tuple[dict, str, dict]:
    async with AsyncSessionLocal() as db:
        project = await db.get(VideoProject, project_id)
        script = project.script or {}
        return script.get("render_settings") or {"provider": "local"}, project.aspect, ensure_ids(copy.deepcopy(script))


async def run_clips(project_id: uuid.UUID, only_ids: Optional[list[str]] = None, *, complete: bool = False) -> list[str]:
    """One clip per generated shot from its keyframe. Returns the failure messages."""
    settings_, aspect, script = await _render_settings(project_id)
    dims = ASPECTS.get(aspect, ASPECTS["16:9"])
    base = f"video-studio/{project_id}"
    shots = [s for s in script.get("shots", [])
             if s.get("source") != "upload" and s.get("keyframe_key") and (not only_ids or s["id"] in only_ids)]
    if not only_ids:
        shots = [s for s in shots if not s.get("video_key")]
    failures: list[str] = []
    model_info: dict = {}
    if settings_["provider"] == "openrouter" and shots:
        async with httpx.AsyncClient(timeout=30) as client:
            model_info = next((m for m in await openrouter.video_catalog(client) if m["id"] == settings_["model"]), {})
        if not model_info:
            msg = "Il modello video non è più disponibile su OpenRouter"
            await _save(project_id, lambda p, s: [_patch_shot(s, sh["id"], status="failed", error=msg) for sh in shots])
            return [msg]
    for k, shot in enumerate(shots):
        sid = shot["id"]
        pos = [s["id"] for s in script["shots"]].index(sid) + 1
        label = f"Clip {k + 1}/{len(shots)}"
        progress = (0.56 if complete else 0.03) + (0.14 if complete else 0.67) * k / len(shots)
        await _phase(project_id, label, progress)
        try:
            image = await _get(shot["keyframe_key"])
            usd = 0.0
            review_note = None
            if settings_["provider"] == "openrouter":
                duration = settings_.get("duration") or openrouter.pick_duration(
                    model_info["supported_durations"], estimate_clip_seconds(shot.get("narration", "")))
                async with httpx.AsyncClient(timeout=120) as client:
                    job_id = shot.get("openrouter_job_id")
                    if not job_id:
                        job_id = await openrouter.submit_video(
                            client, model=settings_["model"],
                            prompt=(
                                f"{script.get('style_bible', '')}\n{shot.get('visual', '')}\n"
                                f"Action and camera: {shot.get('motion', '') or 'gentle natural movement of the main subject'}\n"
                                "Use the supplied image as the first frame and lock its character identities, anatomy, clothing, "
                                "objects, palette and lighting. Animate the described action clearly and continuously for the whole "
                                "clip: real subject motion, not a still image with a slight zoom. Avoid morphing, flickering, "
                                "extra limbs, new subjects, added text and cuts."
                            ),
                            image=image, duration=duration, aspect_ratio=aspect,
                            resolution=settings_.get("resolution"),
                            # Voice-over comes from ElevenLabs: do not pay for model-generated audio when optional.
                            generate_audio=False if model_info.get("generate_audio") and not settings_.get("model_audio") else None,
                        )
                        await _save(project_id, lambda p, s, sid=sid, job_id=job_id: _patch_shot(s, sid, openrouter_job_id=job_id))
                    clip, usd = await openrouter.wait_video(client, job_id)
                await _phase(project_id, f"Revisione video · {label}", progress)
                # The reviewer only flags: the user decides whether to keep, regenerate or switch model.
                review_note = await review_clip(project_id, clip, image, shot)
                engine = {"provider": "openrouter", "model": settings_["model"], "label": model_info.get("name") or settings_["model"],
                          "duration": duration, "resolution": settings_.get("resolution")}
            else:
                seconds = max(SHOT_SECONDS, estimate_clip_seconds(shot.get("narration", ""))) if script.get("voice") else SHOT_SECONDS
                clip = await asyncio.to_thread(_clip_from_image, image, dims["w"], dims["h"], pos % 2 == 1, seconds)
                engine = {"provider": "local", "label": "Movimento di camera"}
            length, _ = await asyncio.to_thread(_probe, clip)
            key = f"{base}/shot_{sid}.mp4"
            await _put(key, clip, "video/mp4")
            await _charge(project_id, "openrouter" if usd else "local", settings_.get("model") or "animatic", usd, {"step": "clip"})
            ver = int(time.time())

            def ok(p, s, sid=sid, key=key, ver=ver, length=round(length, 2), review_note=review_note, engine=engine):
                p.final_key = None
                for sh in s.get("shots", []):
                    if sh["id"] == sid:
                        sh.update(video_key=key, video_ver=ver, status="video", error=None,
                                  clip_dur=length, trim_in=0.0, trim_out=length, clip_engine=engine)
                        if review_note:
                            sh["review_note"] = review_note
                        else:
                            sh.pop("review_note", None)
                        sh.pop("openrouter_job_id", None)
            await _save(project_id, ok)
        except Exception as exc:  # noqa: BLE001
            logger.exception("video studio clip %s failed", sid)
            failures.append(f"clip {pos}: {exc}")

            def bad(p, s, sid=sid, msg=str(exc), terminal=isinstance(exc, openrouter.VideoJobFailed)):
                _patch_shot(s, sid, status="failed", error=msg)
                if terminal:
                    for sh in s.get("shots", []):
                        if sh["id"] == sid:
                            sh.pop("openrouter_job_id", None)
            await _save(project_id, bad)
    return failures


def voice_signature(voice_id: str, text: str, *, model: str | None = None) -> str:
    return hashlib.sha1(f"{voice_id}|{model or settings.VIDEO_STUDIO_TTS_MODEL}|{text.strip()}".encode()).hexdigest()[:16]


async def tts(text: str, voice_id: str, language: str, *, model: str) -> bytes:
    body: dict[str, Any] = {"text": text.strip(), "model_id": model,
                            "voice_settings": {"stability": 0.5, "similarity_boost": 0.75}}
    if model != "eleven_v3":
        body["voice_settings"]["use_speaker_boost"] = True
    if any(tag in model for tag in ("v2_5", "v3")):
        body["language_code"] = language
    resp = await voice_lab.request("POST", f"/v1/text-to-speech/{voice_lab.identifier(voice_id)}",
                                   params={"output_format": "mp3_44100_128"}, json=body)
    return voice_lab.audio(resp)


async def run_voice(project_id: uuid.UUID, only_ids: Optional[list[str]] = None) -> list[str]:
    """ElevenLabs voice-over for every shot whose narration/voice changed since its last audio."""
    async with AsyncSessionLocal() as db:
        project = await db.get(VideoProject, project_id)
        script = ensure_ids(copy.deepcopy(project.script or {}))
        language = project.language
    voice = script.get("voice") or {}
    if not voice.get("voice_id"):
        if any(sh.get("audio_key") for sh in script.get("shots", [])):  # voice-over switched off
            def strip(p, s):
                for sh in s.get("shots", []):
                    for k in ("audio_key", "audio_ver", "audio_dur", "audio_sig"):
                        sh.pop(k, None)
            await _save(project_id, strip)
        return []
    failures: list[str] = []
    model = settings.VIDEO_STUDIO_TTS_MODEL
    all_shots = script.get("shots", [])
    for i, shot in enumerate(all_shots, start=1):
        text = (shot.get("narration") or "").strip()
        sid = shot["id"]
        if only_ids and sid not in only_ids:
            continue
        if not text:
            if shot.get("audio_key"):
                await _save(project_id, lambda p, s, sid=sid: [sh.pop(k, None) for sh in s["shots"] if sh["id"] == sid
                                                              for k in ("audio_key", "audio_ver", "audio_dur", "audio_sig")])
            continue
        sig = voice_signature(voice["voice_id"], text, model=model)
        if shot.get("audio_key") and shot.get("audio_sig") == sig:
            continue
        await _phase(project_id, f"Voce {i}/{len(all_shots)}", 0.7 + 0.2 * (i - 1) / max(len(all_shots), 1))
        try:
            audio = await tts(text, voice["voice_id"], language, model=model)
            length, _ = await asyncio.to_thread(_probe, audio)
            key = f"video-studio/{project_id}/voice_{sid}.mp3"
            await _put(key, audio, "audio/mpeg")
            quote = voice_lab_billing.quote("tts", characters=len(text), model=model)
            await _charge(project_id, "elevenlabs", model, quote["usd"], {"step": "voice", "characters": len(text)})
            ver = int(time.time())
            await _save(project_id, lambda p, s, sid=sid, key=key, ver=ver, length=round(length, 2), sig=sig:
                        _patch_shot(s, sid, audio_key=key, audio_ver=ver, audio_dur=length, audio_sig=sig, audio_in=0.0, audio_out=length))
        except Exception as exc:  # noqa: BLE001
            logger.exception("video studio voice %s failed", sid)
            detail = exc.detail if hasattr(exc, "detail") else str(exc)
            failures.append(f"voce {i}: {detail}")
    return failures


MAX_HOLD = 15.0  # seconds a clip may be stretched past its end (last frame held)


def layout(shots: list[dict]) -> list[dict]:
    """Where every clip and voice-over sits on the output timeline.

    Mirrors `layoutShots` in the frontend (usePlayback.ts): keep both in sync.
    A transition overlaps a clip with the previous one; a voice-over starts with its clip unless the previous
    voice is still speaking (then it waits, never overlapping) or the user moved it (`audio_offset`).
    A clip is held on its last frame as long as its voice-over needs.
    """
    out: list[dict] = []
    prev_end = prev_audio_end = prev_dur = 0.0
    for i, shot in enumerate(shots):
        clip_len = max(0.2, float(shot.get("trim_out") or shot.get("clip_dur") or 0) - float(shot.get("trim_in") or 0))
        a_len = 0.0
        if shot.get("audio_key"):
            a_len = max(0.2, float(shot.get("audio_out") or shot.get("audio_dur") or 0) - float(shot.get("audio_in") or 0))
        overlap = 0.0
        if i and shot.get("transition") in TRANSITIONS and shot.get("transition") != "none":
            overlap = max(0.2, min(float(shot.get("transition_dur") or 0.6), prev_dur * 0.9, clip_len * 0.9))
        start = prev_end - overlap if i else 0.0
        if shot.get("audio_offset") is not None:
            audio_abs = max(0.0, start + float(shot["audio_offset"]))
        else:
            audio_abs = max(start, prev_audio_end)
        duration = max(clip_len, audio_abs - start + a_len if a_len else 0.0)
        out.append({"start": start, "dur": duration, "overlap": overlap, "clip_len": clip_len,
                    "audio_abs": audio_abs, "audio_len": a_len})
        prev_end, prev_dur = start + duration, duration
        if a_len:
            prev_audio_end = audio_abs + a_len
    return out


def _video_segment(video: bytes, trim_in: float, trim_out: float, duration: float, width: int, height: int) -> tuple[bytes, bool]:
    """One clip as a normalised mp4 of exactly `duration` s (last frame held when stretched).
    Keeps the clip's own sound (uploads) when it has any. Returns (mp4, has_audio)."""
    source_len, has_audio = _probe(video)
    real = max(0.2, min(trim_out - trim_in, source_len - trim_in, duration))
    hold = max(0.0, duration - real)
    with tempfile.TemporaryDirectory() as tmp:
        v_path, out = os.path.join(tmp, "v.mp4"), os.path.join(tmp, "out.mp4")
        with open(v_path, "wb") as fh:
            fh.write(video)
        vf = (f"scale={width}:{height}:force_original_aspect_ratio=decrease,"
              f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=25")
        if hold > 0:
            vf += f",tpad=stop_mode=clone:stop_duration={hold + 0.05:.3f}"
        cmd = ["ffmpeg", "-y", "-ss", f"{trim_in:.3f}", "-t", f"{real:.3f}", "-i", v_path, "-vf", vf,
               "-t", f"{duration:.3f}", "-c:v", "libx264", "-preset", "fast", "-crf", "21", "-pix_fmt", "yuv420p", "-r", "25"]
        if has_audio:
            cmd += ["-af", "aresample=44100,aformat=channel_layouts=stereo", "-c:a", "aac", "-b:a", "160k", "-ar", "44100", "-ac", "2"]
        else:
            cmd += ["-an"]
        _ffmpeg(cmd + [out], 600)
        with open(out, "rb") as fh:
            return fh.read(), has_audio


def _final_cut(segments: list[tuple[bytes, bool]], voices: list[Optional[bytes]], shots: list[dict], lay: list[dict]) -> bytes:
    """Video: xfade for transitions, hard cuts otherwise. Audio: every voice-over (trimmed, faded) and every
    clip's own sound positioned on the output timeline, then mixed: transitions never merge two voices."""
    with tempfile.TemporaryDirectory() as tmp:
        cmd = ["ffmpeg", "-y"]
        for i, (data, _) in enumerate(segments):
            path = os.path.join(tmp, f"s{i}.mp4")
            with open(path, "wb") as fh:
                fh.write(data)
            cmd += ["-i", path]
        n = len(segments)
        voice_input: dict[int, int] = {}
        for i, voice in enumerate(voices):
            if voice is not None:
                path = os.path.join(tmp, f"v{i}.mp3")
                with open(path, "wb") as fh:
                    fh.write(voice)
                voice_input[i] = n + len(voice_input)
                cmd += ["-i", path]
        silence = n + len(voice_input)
        cmd += ["-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo"]

        norm = "settb=AVTB,setpts=PTS-STARTPTS,fps=25,format=yuv420p,setsar=1"
        parts = [f"[{i}:v]{norm}[n{i}]" for i in range(n)]
        label = "n0"
        for i in range(1, n):
            out = f"v{i}"
            if lay[i]["overlap"] > 0:
                parts.append(f"[{label}][n{i}]xfade=transition={shots[i]['transition']}:duration={lay[i]['overlap']:.3f}:offset={lay[i]['start']:.3f}[{out}]")
            else:
                parts.append(f"[{label}][n{i}]concat=n=2:v=1:a=0[{out}]")
            label = out
        video_end = lay[-1]["start"] + lay[-1]["dur"]
        audio_end = max([x["audio_abs"] + x["audio_len"] for x in lay] + [0.0])
        total = max(video_end, audio_end)
        if total > video_end + 0.01:  # a voice-over placed past the last clip: hold the final frame
            parts.append(f"[{label}]tpad=stop_mode=clone:stop_duration={total - video_end + 0.05:.3f}[vend]")
            label = "vend"

        mix = [f"[{silence}:a]atrim=0:{total:.3f}[sil]"]
        names = ["[sil]"]
        for i, (_, has_audio) in enumerate(segments):
            if has_audio:
                ms = int(lay[i]["start"] * 1000)
                dur = lay[i]["dur"]
                mix.append(f"[{i}:a]afade=t=in:st=0:d=0.05,afade=t=out:st={max(0.0, dur - 0.15):.3f}:d=0.15,adelay={ms}|{ms}[c{i}]")
                names.append(f"[c{i}]")
        for i, idx in voice_input.items():
            a_in = float(shots[i].get("audio_in") or 0)
            length = lay[i]["audio_len"]
            ms = int(lay[i]["audio_abs"] * 1000)
            fade_in, fade_out = min(0.08, length / 3), min(0.25, length / 3)
            mix.append(f"[{idx}:a]aresample=44100,aformat=channel_layouts=stereo,atrim=start={a_in:.3f}:end={a_in + length:.3f},"
                       f"asetpts=PTS-STARTPTS,afade=t=in:st=0:d={fade_in:.3f},afade=t=out:st={max(0.0, length - fade_out):.3f}:d={fade_out:.3f},"
                       f"adelay={ms}|{ms}[w{i}]")
            names.append(f"[w{i}]")
        mix.append(f"{''.join(names)}amix=inputs={len(names)}:normalize=0:duration=first[aout]")
        out_path = os.path.join(tmp, "out.mp4")
        cmd += ["-filter_complex", ";".join(parts + mix), "-map", f"[{label}]", "-map", "[aout]", "-t", f"{total:.3f}",
                "-c:v", "libx264", "-preset", "fast", "-crf", "20", "-pix_fmt", "yuv420p", "-r", "25",
                "-c:a", "aac", "-b:a", "160k", "-ar", "44100", "-ac", "2", "-movflags", "+faststart", out_path]
        _ffmpeg(cmd, 1800)
        with open(out_path, "rb") as fh:
            return fh.read()


async def run_assemble(project_id: uuid.UUID) -> None:
    """Final cut honouring the timeline: order, trims, transitions, and the voice-over track."""
    async with AsyncSessionLocal() as db:
        project = await db.get(VideoProject, project_id)
        shots = [s for s in ensure_ids(copy.deepcopy(project.script or {})).get("shots", []) if s.get("video_key")]
        dims = ASPECTS.get(project.aspect, ASPECTS["16:9"])
    if not shots:
        await _save(project_id, lambda p, s: (setattr(p, "error", "Nessuna clip da montare"), setattr(p, "status", "storyboard_ready"), setattr(p, "phase_label", None)))
        return
    try:
        await _save(project_id, lambda p, s: setattr(p, "status", "rendering"))
        await _phase(project_id, "Montaggio finale", 0.92)
        videos = [await _get(sh["video_key"]) for sh in shots]
        for sh, video in zip(shots, videos):  # trims are stored against the real clip length
            clip_dur = float(sh.get("clip_dur") or 0) or (await asyncio.to_thread(_probe, video))[0]
            sh["clip_dur"] = clip_dur
            t_in = max(0.0, min(float(sh.get("trim_in") or 0), clip_dur - 0.2))
            sh["trim_in"] = t_in
            sh["trim_out"] = max(t_in + 0.2, min(float(sh.get("trim_out") or clip_dur), clip_dur + MAX_HOLD))
            if sh.get("audio_key"):
                a_dur = float(sh.get("audio_dur") or 0)
                a_in = max(0.0, min(float(sh.get("audio_in") or 0), max(a_dur - 0.2, 0)))
                sh["audio_in"] = a_in
                sh["audio_out"] = max(a_in + 0.2, min(float(sh.get("audio_out") or a_dur), a_dur or 1e9))
        lay = layout(shots)
        segments = [await asyncio.to_thread(_video_segment, v, sh["trim_in"], sh["trim_out"], pos["dur"], dims["w"], dims["h"])
                    for v, sh, pos in zip(videos, shots, lay)]
        voices = [await _get(sh["audio_key"]) if sh.get("audio_key") else None for sh in shots]
        final = await asyncio.to_thread(_final_cut, segments, voices, shots, lay)
        key = f"video-studio/{project_id}/final.mp4"
        await _put(key, final, "video/mp4")

        def done(p, s):
            p.final_key, p.status, p.phase_label, p.error = key, "done", None, None
        await _save(project_id, done)
    except Exception as exc:  # noqa: BLE001
        logger.exception("video studio assemble failed")
        msg = str(exc)

        def fail(p, s):
            p.status, p.phase_label, p.error = "failed", None, msg
        await _save(project_id, fail)


async def run_render(project_id: uuid.UUID, only_ids: Optional[list[str]] = None, *, complete: bool = False,
                     assemble: bool = True) -> None:
    """Clips -> voice-over -> (optionally) final cut. Stops before the cut if any clip or voice line failed.

    Clip-by-clip generation passes assemble=False: the user previews the clip on the timeline and exports later.
    """
    failures: list[str] = []
    try:
        failures += await run_clips(project_id, only_ids, complete=complete)
        failures += await run_voice(project_id, only_ids)
    except Exception as exc:  # noqa: BLE001
        logger.exception("video studio render failed")
        failures.append(str(exc))
    if failures or not assemble:
        msg = "; ".join(failures)[:900] or None
        await _save(project_id, lambda p, s: (setattr(p, "status", "storyboard_ready"), setattr(p, "error", msg), setattr(p, "phase_label", None)))
        return
    await run_assemble(project_id)


async def run_export(project_id: uuid.UUID) -> None:
    """Missing voice-over lines, then the final cut of the timeline as it is."""
    failures = await run_voice(project_id)
    if failures:
        msg = "; ".join(failures)[:900]
        await _save(project_id, lambda p, s: (setattr(p, "status", "storyboard_ready"), setattr(p, "error", msg), setattr(p, "phase_label", None)))
        return
    await run_assemble(project_id)


async def run_complete(project_id: uuid.UUID, *, screenplay_options: Optional[dict], durations: list[int], price_per_second: float) -> None:
    """Write or resume the screenplay, then generate missing assets and export in the same job."""
    if screenplay_options is not None:
        await _phase(project_id, "Scrivo la sceneggiatura", 0.02)
        async with AsyncSessionLocal() as db:
            project = await db.get(VideoProject, project_id)
        screenplay = await generate_script(project)

        def apply(p, script):
            script.clear()
            script.update(screenplay, **screenplay_options)
            if p.title in ("Nuovo video", ""):
                p.title = screenplay["title"][:200]
            p.status, p.final_key = "storyboarding", None
        await _save(project_id, apply)
    async with AsyncSessionLocal() as db:
        project = await db.get(VideoProject, project_id)
        script = project.script
        shots = script["shots"]
        missing_images = [s for s in shots if s.get("source") != "upload" and not s.get("keyframe_key")]
        missing_clips = [s for s in shots if s.get("source") != "upload" and not s.get("video_key")]
        cost = storyboard_cost(script, missing_images) + render_cost(script, missing_clips, shots, durations, price_per_second)
    await _check_budget(project_id, cost)
    if await run_storyboard(project_id, complete=True):
        await run_render(project_id, complete=True)


def normalise_upload(data: bytes) -> tuple[bytes, bytes, float]:
    """Uploaded clip -> (h264 mp4 <= 1280 px wide, jpeg thumbnail, duration)."""
    with tempfile.TemporaryDirectory() as tmp:
        src, out, thumb = (os.path.join(tmp, n) for n in ("src.media", "out.mp4", "thumb.jpg"))
        with open(src, "wb") as fh:
            fh.write(data)
        _ffmpeg(["ffmpeg", "-y", "-i", src, "-map", "0:v:0", "-map", "0:a:0?",
                 "-vf", "scale='min(1280,iw)':-2,fps=25", "-c:v", "libx264", "-preset", "fast", "-crf", "22",
                 "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-ar", "44100", "-ac", "2",
                 "-movflags", "+faststart", out], 900)
        with open(out, "rb") as fh:
            video = fh.read()
        duration, _ = _probe(video)
        _ffmpeg(["ffmpeg", "-y", "-ss", f"{min(0.5, duration / 2):.2f}", "-i", out, "-frames:v", "1", "-q:v", "3", thumb], 60)
        with open(thumb, "rb") as fh:
            return video, fh.read(), duration
