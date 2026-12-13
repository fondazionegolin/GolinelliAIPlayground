import math
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.api.v1.endpoints import avatar_scenes
from app.api.v1.endpoints.avatar_scenes import SceneRequest, classify_scene, make_juggling_scene, make_painting_scene


@pytest.mark.asyncio
async def test_juggling_fallback_recognises_direct_request(monkeypatch):
    monkeypatch.setattr('app.api.v1.endpoints.avatar_scenes.settings.OPENAI_API_KEY', '')
    for prompt in (
        'Marino, fai il giocoliere?',
        'Ciao Marino, sei in grado di fare il giocoliere?',
        'Marino, fai il tuo goliere, dai.',
        'marino impara a fare il giocoliere',
    ):
        assert await classify_scene(prompt) == 'juggle'
    assert not await classify_scene('Prepara una presentazione')
    assert not await classify_scene('Ciao Marino, fammi una presentazione sulla giocoleria')
    assert not await classify_scene('Marino, insegnami a fare il giocoliere')


@pytest.mark.asyncio
async def test_painting_commands_stay_separate_from_images_and_lessons(monkeypatch):
    monkeypatch.setattr(avatar_scenes.settings, 'OPENAI_API_KEY', '')
    for prompt in ('impara a dipingere', 'Marino, dipingi un quadro', 'Marino, fammi vedere come dipingi'):
        assert await classify_scene(prompt) == 'paint'
    assert await classify_scene('Genera un’immagine di Marino che dipinge') is None
    assert await classify_scene('Marino, insegnami a dipingere') is None


@pytest.mark.asyncio
async def test_chat_command_resolves_started_pending_ready_and_inactive(monkeypatch):
    start = AsyncMock(return_value=uuid4())
    monkeypatch.setattr(avatar_scenes, 'start_task_job', start)
    actor = SimpleNamespace(is_student=False, teacher=SimpleNamespace(id=uuid4(), tenant_id=uuid4()))
    scene = make_juggling_scene()

    async def resolve(text, *rows, active=True):
        existing, *jobs = rows or (None,)
        db = SimpleNamespace(
            get=AsyncMock(return_value=existing),
            execute=AsyncMock(side_effect=[SimpleNamespace(scalar_one_or_none=lambda row=row: row) for row in jobs]),
        )
        return await avatar_scenes.resolve_scene(SceneRequest(text=text, avatar_active=active), db, actor)

    assert await resolve('Ciao Marino, sei in grado di fare il giocoliere?', None, None) == {
        'status': 'working', 'job_id': str(start.return_value), 'started': True, 'kind': 'juggle',
    }
    assert await resolve('marino impara a fare il giocoliere', None, SimpleNamespace(id=start.return_value)) == {
        'status': 'working', 'job_id': str(start.return_value), 'kind': 'juggle',
    }
    assert await resolve('Marino, fai il tuo goliere, dai.', SimpleNamespace(value=scene)) == {
        'status': 'ready', 'scene': scene,
    }
    assert await resolve('Marino, fai il tuo goliere, dai.', active=False) == {'status': 'inactive'}
    start.assert_awaited_once()


@pytest.mark.asyncio
async def test_painting_uses_its_own_background_job_and_shared_record(monkeypatch):
    start = AsyncMock(return_value=uuid4())
    monkeypatch.setattr(avatar_scenes, 'start_task_job', start)
    actor = SimpleNamespace(is_student=False, teacher=SimpleNamespace(id=uuid4(), tenant_id=uuid4()))
    db = SimpleNamespace(get=AsyncMock(return_value=None), execute=AsyncMock(
        return_value=SimpleNamespace(scalar_one_or_none=lambda: None),
    ))
    result = await avatar_scenes.resolve_scene(SceneRequest(text='impara a dipingere'), db, actor)
    assert result['kind'] == 'paint'
    assert start.await_args.kwargs['resource_id'] == 'painting'
    assert start.await_args.kwargs['title'] == 'Marino pittore'
    db.get.assert_awaited_once_with(avatar_scenes.PlatformSetting, 'companion_scene_painting_v1')
    db.get.return_value = SimpleNamespace(value=make_painting_scene())
    assert (await avatar_scenes.resolve_scene(SceneRequest(text='Marino, dipingi'), db, actor))['scene'] == db.get.return_value.value
    start.assert_awaited_once()


def test_scene_trajectory_is_bounded_and_contains_no_conversation():
    scene = make_juggling_scene()
    assert scene['kind'] == 'juggle'
    assert len(scene['frames']) == 72
    assert all(-1 <= x <= 1 and 0 <= y <= 1 for x, y in scene['frames'])
    assert math.dist(scene['frames'][0], scene['frames'][-1]) < .1
    assert set(scene) == {'version', 'kind', 'frames'}
