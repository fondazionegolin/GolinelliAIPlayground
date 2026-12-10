from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.api.v1.endpoints import llm


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("preferences", "expected_voice", "delivery"),
    [
        ({"voice": "cedar", "style": "natural", "pace": "slow"}, "cedar", "well-articulated"),
        (None, None, "conversational pace"),
    ],
)
async def test_live_voice_honors_bot_settings_and_language_rules(monkeypatch, preferences, expected_voice, delivery):
    prompt = "Rispondi sempre e solo in italiano, anche durante il saluto."
    bot = SimpleNamespace(enable_live_voice=True, live_voice_settings=preferences, system_prompt=prompt)
    auth = SimpleNamespace(is_teacher=True, teacher=SimpleNamespace(id=uuid4()))
    mint = AsyncMock(return_value={"value": "fixture"})
    monkeypatch.setattr(llm.settings, "OPENAI_API_KEY", "fixture")
    monkeypatch.setattr(llm, "_load_voice_teacherbot", AsyncMock(return_value=bot))
    monkeypatch.setattr(llm, "_mint_realtime_voice_secret", mint)

    await llm.create_realtime_teacherbot_session(
        llm.RealtimeTeacherbotSessionRequest(
            teacherbot_id=uuid4(), language="en", voice="echo",
            history=[{"role": "user", "content": "Can you help me?"}],
        ),
        None, auth,
    )

    instructions, voice, _ = mint.await_args.args
    assert instructions.startswith(prompt)
    assert "follow the bot's language rules" in instructions
    assert "- Speak in English." not in instructions
    assert "Can you help me?" in instructions
    assert delivery in instructions
    assert voice == expected_voice


def test_oral_exam_keeps_its_explicit_language():
    assert "- Speak in English." in llm._build_interrogation_instructions(None, "en")
    assert "- Parla in italiano." in llm._build_interrogation_instructions(None, "it")
