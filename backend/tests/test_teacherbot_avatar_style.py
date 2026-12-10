from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.api.deps import StudentOrTeacher
from app.api.v1.endpoints import teacherbots
from app.schemas.teacherbot import BotAvatarStyle, BotAvatarStyleRequest


@pytest.mark.asyncio
@pytest.mark.parametrize("provider,model", [
    ("anthropic", "claude-haiku-5-5"),
    ("openai", "gpt-4o-mini"),
])
async def test_avatar_style_constrains_generation_and_preserves_existing_choices(monkeypatch, provider, model):
    teacher = SimpleNamespace(tenant_id=uuid4(), id=uuid4())
    allowed = AsyncMock(return_value=True)
    track_usage = AsyncMock()
    generate = AsyncMock(return_value=SimpleNamespace(
        content='{"head":"square","accessories":["visor"]}',
        provider=provider,
        model=model,
        prompt_tokens=200,
        completion_tokens=16,
    ))
    monkeypatch.setattr(teacherbots.credit_service, "check_availability", allowed)
    monkeypatch.setattr(teacherbots.credit_service, "track_usage", track_usage)
    monkeypatch.setattr(teacherbots.model_roles, "pair_for", lambda role: (provider, model))
    monkeypatch.setattr(teacherbots.llm_service, "generate", generate)

    current = BotAvatarStyle(body_color="#174440", eye_color="#fcaf61")
    body = BotAvatarStyleRequest(instructions="Aggiungi una visiera e rendi la testa quadrata", current=current)
    style = await teacherbots.style_bot_avatar(body, object(), StudentOrTeacher(teacher=teacher))

    options = generate.await_args.kwargs
    if provider == "anthropic":
        anthropic = options["anthropic_options"]
        assert anthropic["thinking"] == {"type": "disabled"}
        output_format = anthropic["output_config"]["format"]
        assert output_format["type"] == "json_schema"
        assert "square" in output_format["schema"]["properties"]["head"]["enum"]
    else:
        assert options["anthropic_options"] is None
    assert style.head == "square"
    assert style.accessories == ["visor"]
    assert style.body_color == current.body_color
    assert style.eye_color == current.eye_color
    track_usage.assert_awaited_once()
