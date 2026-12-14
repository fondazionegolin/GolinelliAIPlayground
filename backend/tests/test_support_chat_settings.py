from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints import llm, teacher as routes
from app.schemas.support_chat import MARINO_ID, SupportChatSettings, SupportChatSettingsUpdate
from app.schemas.teacherbot import BotAvatarStyle
from app.services import avatar_persona


def test_marino_replaces_saved_custom_style_without_discarding_it(monkeypatch):
    monkeypatch.setattr(avatar_persona, "AVATAR_CUSTOMIZATION_ENABLED", False)
    style = BotAvatarStyle(mascot="fox", enabled=True)
    settings = SupportChatSettings(avatar_enabled=False, avatar_style=style)

    assert "Marino" in avatar_persona.support_avatar_instructions(settings)
    assert "Marino" in avatar_persona.bot_avatar_instructions(style)
    assert avatar_persona.bot_avatar_instructions(style.model_copy(update={"enabled": False})) == ""
    assert avatar_persona.bot_avatar_instructions(None) == ""
    assert settings.avatar_style.mascot == "fox"
    assert settings.avatar_enabled is False


@pytest.mark.asyncio
async def test_support_settings_preserve_legacy_prompt_and_saved_avatar_when_hidden():
    teacher = SimpleNamespace(
        id=uuid4(), tenant_id=uuid4(), support_chat_settings=None, support_chat_system_prompt="Rispondi in italiano.",
    )
    defaults = await routes.get_support_chat_settings(teacher)
    assert defaults.avatar_enabled is True
    assert defaults.avatar_style.model_id == MARINO_ID
    assert defaults.custom_prompt == "Rispondi in italiano."

    model_id = uuid4()
    asset = SimpleNamespace(
        storage_key=f"bot-avatars/{teacher.tenant_id}/{model_id}.glb", mime_type="model/gltf-binary",
        tenant_id=teacher.tenant_id, owner_teacher_id=teacher.id,
    )
    db = SimpleNamespace(get=AsyncMock(return_value=asset), commit=AsyncMock())
    settings = SupportChatSettingsUpdate(
        avatar_enabled=False, avatar_style={"model_id": model_id},
        live_voice_settings={"voice": "cedar", "style": "natural"}, custom_prompt=defaults.custom_prompt,
    )
    saved = await routes.update_support_chat_settings(settings, db, teacher)
    assert saved.avatar_enabled is False
    assert saved.avatar_style.model_id == model_id
    assert teacher.support_chat_settings["avatar_style"]["model_id"] == str(model_id)
    assert saved.custom_prompt == defaults.custom_prompt
    db.commit.assert_awaited_once()

    asset.owner_teacher_id = uuid4()
    settings.custom_prompt = "Non deve essere salvato."
    with pytest.raises(HTTPException) as error:
        await routes.update_support_chat_settings(settings, db, teacher)
    assert error.value.status_code == 404
    assert teacher.support_chat_system_prompt == defaults.custom_prompt
    db.commit.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize("automatic_turns", [False, True])
async def test_support_live_voice_uses_private_settings_without_a_teacherbot(monkeypatch, automatic_turns):
    teacher = SimpleNamespace(
        id=uuid4(), support_chat_system_prompt="Rispondi in italiano.",
        support_chat_settings={"avatar_enabled": False, "voice_engine": "elevenlabs", "live_voice_settings": {"voice": "cedar", "pace": "slow"}},
    )
    monkeypatch.setattr(llm.settings, "OPENAI_API_KEY", "fixture")
    monkeypatch.setattr(llm.settings, "ELEVENLABS_API_KEY", "fixture")
    mint = AsyncMock(return_value={"value": "fixture"})
    monkeypatch.setattr(llm, "_mint_realtime_voice_secret", mint)
    result = await llm.create_realtime_support_chat_session(llm.RealtimeSupportChatSessionRequest(
        language="en", history=[{"role": "user", "content": "Mi aiuti a scrivere una lezione?"}],
        automatic_turns=automatic_turns,
    ), teacher)
    instructions, voice, actor = mint.await_args.args
    assert instructions.startswith(teacher.support_chat_system_prompt)
    assert "Mi aiuti a scrivere una lezione?" in instructions
    assert "well-articulated" in instructions
    assert voice == "cedar"
    assert actor == str(teacher.id)
    assert mint.await_args.kwargs == {"text_only": True, "automatic_turns": automatic_turns}
    assert result["voice_engine"] == "elevenlabs"
