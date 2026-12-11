from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from fastapi import HTTPException

from app.api.v1.endpoints import meshy


@pytest.mark.asyncio
@pytest.mark.parametrize('model_type', ['standard', 'smart-topology'])
async def test_avatar_generation_forces_rig_ready_geometry_and_budgets_animation(monkeypatch, model_type):
    calls = []

    def upstream(request):
        import json
        calls.append(json.loads(request.content))
        return httpx.Response(202, json={'id': 'generated'}, request=request)

    @asynccontextmanager
    async def client():
        async with httpx.AsyncClient(base_url='https://api.meshy.ai/', transport=httpx.MockTransport(upstream)) as value:
            yield value

    tenant, teacher = uuid4(), uuid4()
    actor = SimpleNamespace(is_student=False, teacher=SimpleNamespace(id=teacher, tenant_id=tenant))
    monkeypatch.setattr(meshy, '_check_key', lambda: None)
    monkeypatch.setattr(meshy, '_credit_context', AsyncMock(return_value=(tenant, {'teacher_id': teacher})))
    monkeypatch.setattr(meshy.bot_avatar_assets, 'meshy_client', client)
    monkeypatch.setattr(meshy, '_follow_meshy_task', AsyncMock(return_value='job'))
    available = AsyncMock(return_value=True)
    tracked = AsyncMock()
    monkeypatch.setattr(meshy.credit_service, 'check_availability', available)
    monkeypatch.setattr(meshy.credit_service, 'track_usage', tracked)
    result = await meshy._start_meshy_generation({
        'prompt': 'Un robot', 'as_avatar': True,
        'options': {'model_type': model_type, 'target_polycount': 3000, 'topology': 'quad', 'should_remesh': False},
    }, actor, object())
    payload = calls[0]
    assert payload['target_polycount'] == 10000 and payload['topology'] == 'triangle'
    assert payload['should_remesh'] is (model_type == 'standard')
    assert payload['pose_mode'] == 't-pose'
    generation = result['meshy_credits']
    assert available.await_args.kwargs['estimated_cost'] == round((generation + meshy.bot_avatar_assets.MAX_ANIMATION_CREDITS) * meshy.MESHY_CREDIT_EUR, 6)
    assert tracked.await_args.args[4] == generation * meshy.MESHY_CREDIT_EUR


@pytest.mark.asyncio
@pytest.mark.parametrize('rig_fails', [False, True])
async def test_avatar_job_automatically_rigs_and_keeps_static_model_on_failure(monkeypatch, rig_fails):
    owner = SimpleNamespace(tenant_id=uuid4(), user_id=uuid4(), student_id=None)
    actor = SimpleNamespace(is_student=False)
    monkeypatch.setattr(meshy.background_jobs.JobOwner, 'from_actor', lambda _: owner)
    start = AsyncMock(return_value=uuid4())
    monkeypatch.setattr(meshy.background_jobs, 'start_task_job', start)
    monkeypatch.setattr(meshy.bot_avatar_assets, 'wait_for_task', AsyncMock(return_value={'model_urls': {'glb': 'url'}}))
    monkeypatch.setattr(meshy.bot_avatar_assets, 'download_glb', AsyncMock(return_value=b'static'))
    monkeypatch.setattr(meshy.meshy_archive, 'archive', AsyncMock())
    save = AsyncMock(return_value=uuid4())
    monkeypatch.setattr(meshy.bot_avatar_assets, 'save_avatar', save)
    monkeypatch.setattr(meshy.credit_service, 'check_availability', AsyncMock(return_value=True))

    @asynccontextmanager
    async def client():
        yield object()

    @asynccontextmanager
    async def session():
        yield object()

    monkeypatch.setattr(meshy.bot_avatar_assets, 'meshy_client', client)
    monkeypatch.setattr(meshy, 'AsyncSessionLocal', session)
    animate = AsyncMock(side_effect=HTTPException(422, 'Personaggio non riggabile') if rig_fails else None,
                        return_value=(b'animated', 'biped'))
    monkeypatch.setattr(meshy.bot_avatar_assets, 'animate_model', animate)
    await meshy._follow_meshy_task(actor, 'text', 'source', 'Robot', as_avatar=True, credit_scope={'teacher_id': owner.user_id})
    ctx = SimpleNamespace(job_id=uuid4(), progress=AsyncMock())
    result = await start.await_args.kwargs['work'](ctx)
    animate.assert_awaited_once()
    assert save.await_args_list[0].kwargs['variant'] == 'static'
    if rig_fails:
        assert result['avatar_error'] == 'Personaggio non riggabile'
        assert save.await_count == 1
    else:
        assert 'avatar_error' not in result
        assert save.await_args_list[1].kwargs == {'source_id': ctx.job_id, 'variant': 'biped'}
