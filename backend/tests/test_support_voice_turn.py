"""Live voice turns of the support chat: short spoken prompt, no reasoning phase, cached ElevenLabs catalogue."""
import pytest

from app.services import teacher_agent, voice_lab


@pytest.mark.asyncio
async def test_voice_turn_uses_spoken_prompt_without_reasoning(monkeypatch):
    calls = []

    async def fake_stream(**kwargs):
        calls.append(kwargs)
        yield "Ciao."

    monkeypatch.setattr(teacher_agent.llm_service, "generate_stream", fake_stream)
    chunks = [c async for c in teacher_agent.generate_with_analytics_stream(
        [{"role": "user", "content": "ciao"}], "CTX", "openai", "gpt-5.6-luna", voice=True)]

    assert chunks == ["Ciao."]
    call = calls[0]
    assert call["thinking"] is False and call["max_tokens"] <= 600
    assert "CHIAMATA VOCALE" in call["system_prompt"] and "CTX" in call["system_prompt"]
    assert teacher_agent.QUIZ_FORMAT_SPEC not in call["system_prompt"]
    assert teacher_agent.SUPPORT_ARTIFACT_SPEC not in call["system_prompt"]


@pytest.mark.asyncio
async def test_text_turn_keeps_full_prompt(monkeypatch):
    calls = []

    async def fake_stream(**kwargs):
        calls.append(kwargs)
        yield "ok"

    monkeypatch.setattr(teacher_agent.llm_service, "generate_stream", fake_stream)
    [c async for c in teacher_agent.generate_with_analytics_stream(
        [{"role": "user", "content": "ciao"}], "CTX", "openai", "gpt-5.6-luna")]

    assert "thinking" not in calls[0]
    assert teacher_agent.QUIZ_FORMAT_SPEC in calls[0]["system_prompt"]


@pytest.mark.asyncio
async def test_catalogue_cache_and_refresh(monkeypatch):
    loads = []

    async def fake_voices():
        loads.append(1)
        return [{"voice_id": f"v{len(loads)}"}]

    monkeypatch.setattr(voice_lab, "account_voices", fake_voices)
    monkeypatch.setattr(voice_lab, "_CACHE", {})
    first = await voice_lab.cached_account_voices()
    assert await voice_lab.cached_account_voices() == first and len(loads) == 1
    assert await voice_lab.cached_account_voices(fresh=True) == [{"voice_id": "v2"}]


def test_voice_role_defaults_to_fast_hosted_model():
    from app.services import model_roles
    from app.services.llm_service import FAST_OPENROUTER_HOSTS

    provider, model = model_roles.default_of("chat.voice")
    assert (provider, model) == ("openrouter", "openai/gpt-oss-120b")
    assert FAST_OPENROUTER_HOSTS[model][0] in {"groq", "cerebras"}


def _guarded(chunks):
    guard = teacher_agent.SpokenRepeatGuard()
    out = "".join(guard.feed(chunk) for chunk in chunks)
    return out + guard.flush(), guard.stopped


def test_repeat_guard_drops_restarted_reply():
    text = "Ciao! Pronto a continuare la nostra chiacchierata su VibeLab e l’aperitivo di oggi.Ciao! Pronto a proseguire con VibeLab e l’aperitivo di oggi."
    out, stopped = _guarded([text[i:i + 7] for i in range(0, len(text), 7)])
    assert stopped
    assert out == "Ciao! Pronto a continuare la nostra chiacchierata su VibeLab e l’aperitivo di oggi."


def test_repeat_guard_keeps_normal_reply():
    text = "Puoi farli lavorare a coppie. Poi chiedi a ogni coppia una sola idea. Così parlano tutti, anche i più timidi"
    out, stopped = _guarded([text[i:i + 5] for i in range(0, len(text), 5)])
    assert not stopped and out == text
