"""Integration of the agent loop and the job stream, without provider, credit or database calls."""
import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.api.v1.endpoints import solid_modeler as api


@pytest.mark.parametrize("repair", [True, False])
def test_agent_checks_claimed_completion_and_reports_unresolved_issues(monkeypatch, repair):
    actor = SimpleNamespace(is_student=False, teacher=SimpleNamespace(id="teacher", tenant_id="test"))
    monkeypatch.setattr(api, "AsyncSessionLocal", MagicMock())
    monkeypatch.setattr(api.model_selection, "resolve_scoped", AsyncMock(return_value=("demo", "cad")))
    monkeypatch.setattr(api.credit_service, "check_availability", AsyncMock(return_value=True))
    monkeypatch.setattr(api.credit_service, "calculate_cost_for_model", lambda *args: 0)
    monkeypatch.setattr(api, "safe_track_usage", AsyncMock())

    async def generate(messages, **kwargs):
        if len(messages) == 1:
            actions = [dict(op="add", id="base", kind="box", position=[0, 0, 10]),
                       dict(op="add", id="top", kind="box", position=[0, 0, 50])]
        else:
            assert "sospeso" in messages[-1]["content"] and "bbox_min" in messages[-1]["content"]
            actions = [dict(op="place", id="top", target="base", side="+z")] if repair else []
        return SimpleNamespace(provider="demo", model="cad", prompt_tokens=0, completion_tokens=0,
                               content=json.dumps(dict(actions=actions, done=True, message="Finito")))

    async def run_stream(*args, stream, progress_fn, **kwargs):
        state = api.background_jobs.ProgressState()
        events = []
        async for line in stream:
            event = json.loads(line)
            progress_fn(event, state)
            events.append(event)
        return events, state.label

    monkeypatch.setattr(api.llm_service, "generate", generate)
    monkeypatch.setattr(api.background_jobs, "start_stream_job", run_stream)
    monkeypatch.setattr(api.background_jobs, "stream_response", lambda job, _: job)
    request = api.AgentRequest(prompt="Due cubi sovrapposti", max_steps=2)
    events, label = asyncio.run(api.run_modeler_agent(request, actor))
    assert [event["type"] for event in events] == ["start", "thinking", "step", "thinking", "step", "done"]
    assert events[-1]["partial"] == (not repair)
    if repair:
        assert events[-1]["scene"][1]["position"] == [0, 0, 30]
        assert events[-1]["message"] == "Finito"
    else:
        assert "parziale" in label and "sospeso" in events[-1]["message"]
