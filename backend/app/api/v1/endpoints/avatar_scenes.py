"""Procedural companion scenes, shared without storing conversation text."""
import asyncio
import math
import re
from dataclasses import dataclass
from typing import Annotated, Callable, Literal

import httpx
from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import StudentOrTeacher, get_student_or_teacher
from app.core.config import settings
from app.core.database import AsyncSessionLocal, get_db
from app.models.platform_setting import PlatformSetting
from app.models.background_job import BackgroundJob
from app.services.background_jobs import JobOwner, start_task_job
from app.services.tool_router import DECISIONS_URL

router = APIRouter()
KEY = 'companion_scene_juggling_v1'
SceneKind = Literal['juggle', 'paint']


class SceneRequest(BaseModel):
    text: str = Field(min_length=1, max_length=1500)
    avatar_active: bool = True


_DIRECT_JUGGLING = re.compile(
    r"(?:(?:ciao|salve|ehi)\s+)?(?:marino\s+)?(?:dai\s+|per favore\s+)?"
    r"(?:(?:sai|puoi|potresti|riesci a|(?:sei|saresti) in grado di|impara a|prova a|ti va di) fare|"
    r"fai|fa|fammi vedere|mostrami|fai vedere) "
    r"(?:(?:il|un|la) )?(?:tuo )?(?:giocolier[ea]|goliere|giocoleria|numero di giocoleria)"
    r"(?: dai| per favore| adesso| ora| di nuovo| un po)*",
)
_DIRECT_BALL_TOSS = re.compile(
    r"(?:(?:ciao|salve|ehi) )?(?:marino )?(?:dai |per favore )?"
    r"(?:(?:puoi|sai|potresti|prova a|impara a) (?:lanciare|far saltare)|lancia|fai saltare)"
    r" (?:(?:le|delle|tre) )?palline(?: dai| per favore| adesso| ora| di nuovo)*",
)
_DIRECT_PAINTING = re.compile(
    r"(?:(?:ciao|salve|ehi) )?(?:marino )?(?:dai |per favore )?"
    r"(?:(?:sai|puoi|potresti|riesci a|(?:sei|saresti) in grado di|impara a|prova a|ti va di) dipingere|"
    r"dipingi|mostrami come dipingi|fammi vedere come dipingi)"
    r"(?: un quadro| sulla tela| sul cavalletto)?(?: dai| per favore| adesso| ora| di nuovo| un po)*",
)


async def classify_scene(text: str) -> SceneKind | None:
    # Explicit requests must keep working even if Decisions gives a low-confidence answer.
    normalized = " ".join(re.sub(r"[^\w]+", " ", text.casefold()).split())
    if _DIRECT_JUGGLING.fullmatch(normalized) or _DIRECT_BALL_TOSS.fullmatch(normalized):
        return 'juggle'
    if re.fullmatch(
        r"(?:marino[,!\s]+)?(?:(?:can|could)\s+you\s+)?juggle(?:\s+(?:three\s+)?balls)?[?!.\s]*",
        text.strip(), re.I,
    ):
        return 'juggle'
    if _DIRECT_PAINTING.fullmatch(normalized) or re.fullmatch(
        r'(?:marino )?(?:learn to paint|(?:can|could) you paint|please paint|paint)', normalized,
    ):
        return 'paint'
    if not settings.OPENAI_API_KEY:
        return None
    payload = {
        'model': settings.OPENAI_DECISIONS_MODEL,
        'input': text,
        'questions': [{'type': 'choice', 'name': 'scene',
            'instructions': 'Does the user ask the avatar to learn or show one of these actions on screen? '
                            'Choose none for requests to teach the user, discuss a topic or create an image as a deliverable.',
            'choices': [{'value': 'juggling', 'description': 'The companion is asked to learn or perform juggling.'},
                        {'value': 'paint', 'description': 'The companion is asked to learn to paint or demonstrate painting with a brush.'},
                        {'value': 'none', 'description': 'Any other request.'}]}],
    }
    try:
        async with httpx.AsyncClient(timeout=4) as client:
            response = await client.post(DECISIONS_URL, headers={'Authorization': f'Bearer {settings.OPENAI_API_KEY}'}, json=payload)
            response.raise_for_status()
            answer = next((a for a in response.json().get('answers', []) if a.get('name') == 'scene'), {})
            if float(answer.get('confidence') or 0) >= .6:
                choice = answer.get('choice')
                if choice == 'juggling':
                    return 'juggle'
                if choice == 'paint':
                    return 'paint'
    except (httpx.HTTPError, ValueError, TypeError):
        pass
    return None


def make_juggling_scene() -> dict:
    # Generate reusable trajectories, with no user-provided text in the shared scene.
    frames = []
    for index in range(72):
        phase = index / 72 * 2 * math.pi
        frames.append([round(math.sin(phase), 5), round((1 + math.cos(2 * phase)) / 2, 5)])
    return {'version': 1, 'kind': 'juggle', 'frames': frames}


def make_painting_scene() -> dict:
    # A short brush sequence. Times and horizontal directions are also used to reveal the marks on the canvas.
    strokes = [
        {'start': round(.28 + index * .65, 2), 'duration': .48, 'color': color,
         'angle': round(.15 * math.sin(index * 2.4), 3), 'reverse': index % 2 == 1}
        for index, color in enumerate((1, 0, 2, 1, 3, 0, 2))
    ]
    return {'version': 1, 'kind': 'paint', 'strokes': strokes}


@dataclass(frozen=True)
class SceneDefinition:
    key: str
    resource_id: str
    title: str
    build: Callable[[], dict]


SCENES = {
    'juggle': SceneDefinition(KEY, 'juggling', 'Marino giocoliere', make_juggling_scene),
    'paint': SceneDefinition('companion_scene_painting_v1', 'painting', 'Marino pittore', make_painting_scene),
}


@router.post('/resolve')
async def resolve_scene(body: SceneRequest, db: Annotated[AsyncSession, Depends(get_db)],
                        actor: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)]):
    kind = await classify_scene(body.text)
    if kind is None:
        return {'status': 'unmatched'}
    if not body.avatar_active:
        return {'status': 'inactive'}
    definition = SCENES[kind]
    existing = await db.get(PlatformSetting, definition.key)
    if existing:
        return {'status': 'ready', 'scene': existing.value}
    owner_filter = (BackgroundJob.owner_student_id == actor.student.id if actor.is_student
                    else BackgroundJob.owner_user_id == actor.teacher.id)
    running = (await db.execute(select(BackgroundJob).where(owner_filter, BackgroundJob.kind == 'companion_scene',
                                                            BackgroundJob.resource_id == definition.resource_id,
                                                            BackgroundJob.status == 'running').limit(1))).scalar_one_or_none()
    if running:
        return {'status': 'working', 'job_id': str(running.id), 'kind': kind}

    async def work(ctx):
        await ctx.progress(.2, 'Preparo i movimenti', force=True)
        scene = await asyncio.to_thread(definition.build)
        async with AsyncSessionLocal() as session:
            await session.execute(insert(PlatformSetting).values(key=definition.key, value=scene).on_conflict_do_nothing(index_elements=['key']))
            await session.commit()
        await ctx.progress(1, 'Hai aggiunto un nuovo status per Marino', force=True)
        return {'scene': scene}

    job = await start_task_job(JobOwner.from_actor(actor), kind='companion_scene', title=definition.title, work=work,
                               description='Preparo una nuova scena per Marino', route='/teacher/assistant',
                               resource_id=definition.resource_id)
    return {'status': 'working', 'job_id': str(job), 'started': True, 'kind': kind}
