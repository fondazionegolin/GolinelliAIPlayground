from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints import admin_models, agentic, coding
from app.models.ai_model import AIModel
from app.services import agentic_runtime, model_selection


def _db(rows):
    return SimpleNamespace(execute=AsyncMock(return_value=SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: rows))), commit=AsyncMock())


@pytest.mark.asyncio
async def test_section_choice_must_be_enabled_for_that_section(monkeypatch):
    enabled = SimpleNamespace(provider="openrouter", model_id="qwen/coder")
    monkeypatch.setattr(model_selection, "scoped_models", AsyncMock(return_value=[enabled]))
    monkeypatch.setattr(model_selection, "default_pair", lambda scope: ("anthropic", "claude-default"))
    assert await model_selection.resolve_scoped(None, "notebook", "openrouter", "qwen/coder") == ("openrouter", "qwen/coder")
    assert await model_selection.resolve_scoped(None, "notebook", None, None) == ("anthropic", "claude-default")
    assert await model_selection.resolve_scoped(None, "notebook", "anthropic", "claude-default") == ("anthropic", "claude-default")
    with pytest.raises(HTTPException) as error:
        await model_selection.resolve_scoped(None, "notebook", "openai", "gpt-hidden")
    assert error.value.status_code == 422


@pytest.mark.asyncio
async def test_vibelab_ignores_stored_choice_and_uses_admin_roles(monkeypatch):
    # The Vibe Lab model selector was removed: generation always follows the admin roles (architect per audience).
    from app.services import model_roles
    monkeypatch.setattr(model_roles, "pair_for", lambda role: ("role", role))
    for choice in ("deepseek|deepseek-v4-pro", "deepseek-pro", "openai|gpt-off", ""):
        assert await coding._resolve_vibelab_model(None, choice, is_student=True) == ("role", "coding.student")
        assert await coding._resolve_vibelab_model(None, choice, is_student=False) == ("role", "coding.teacher")


@pytest.mark.asyncio
async def test_admin_scope_toggle_keeps_chat_on_offered_and_respects_section_providers(monkeypatch):
    monkeypatch.setattr(admin_models, "_reapply", AsyncMock())
    row = AIModel(id=uuid4(), provider="deepseek", model_id="m", display_name="DS", kind="text", status="available", input_usd=1, output_usd=2, offered=False, scopes=[])
    db = _db([row])
    assert await admin_models._set_scope(db, [row.id], "documents", True) == {"changed": 1, "skipped": []}
    assert row.scopes == ["documents"] and row.status == "active" and not row.offered
    assert await admin_models._set_scope(db, [row.id], "chat", True) == {"changed": 1, "skipped": []}
    assert row.offered and row.scopes == ["documents"]
    # The canvas reads images: only OpenAI / Anthropic models may be enabled there.
    assert await admin_models._set_scope(db, [row.id], "canvas", True) == {"changed": 0, "skipped": ["DS"]}
    assert await admin_models._set_scope(db, [row.id], "documents", False) == {"changed": 1, "skipped": []}
    assert row.scopes == []
    with pytest.raises(HTTPException):
        await admin_models._set_scope(db, [row.id], "unknown", True)


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["video", "text"])
async def test_video_scope_persists_teacher_availability_without_touching_chat(monkeypatch, kind):
    option = {"id": "vendor/video", "supported_durations": [5]}
    row = AIModel(id=uuid4(), provider="openrouter", model_id=option["id"], kind=kind,
                  status="active", display_name="Video", offered=kind == "text", scopes=[])
    db = SimpleNamespace(scalars=AsyncMock(return_value=SimpleNamespace(all=lambda: [row])), commit=AsyncMock())
    monkeypatch.setattr(admin_models, "_video_options", AsyncMock(return_value={row.model_id: option}))
    scope = model_selection.VIDEO_STUDIO_SCOPE
    video_entry = admin_models._serialize(row, {row.model_id: option})
    assert video_entry["kind"] == "video" and video_entry["scopes"] == [scope]
    assert await admin_models._set_scope(db, [row.id], scope, False) == {"changed": 1, "skipped": []}
    assert not model_selection.video_model_enabled(row)
    assert admin_models._serialize(row, {row.model_id: option})["scopes"] == []
    assert await admin_models._set_scope(db, [row.id], scope, False) == {"changed": 0, "skipped": []}
    assert await admin_models._set_scope(db, [row.id], scope, True) == {"changed": 1, "skipped": []}
    assert model_selection.video_model_enabled(row) and row.offered == (kind == "text")
    assert admin_models._serialize(row)["scopes"] == (["chat"] if kind == "text" else [])


def test_video_roles_keep_shared_defaults_and_allow_independent_overrides(monkeypatch):
    from app.services import model_roles

    overrides = {"chat.default": ("anthropic", "claude-example"), "image.generation": ("openrouter", "vendor/image")}
    monkeypatch.setattr(model_roles, "_overrides", overrides)
    assert model_roles.pair_for("video.script") == ("anthropic", "claude-example")
    assert model_roles.provider_for("video.storyboard") == "openai"
    overrides["video.script"] = ("openai", "gpt-example")
    assert model_roles.pair_for("video.script") == ("openai", "gpt-example")
    assert model_roles.default_of("video.script") == ("anthropic", "claude-example")
    assert not model_roles.ROLES["video.storyboard"].accepts("openai", "image", "dall-e-3")


def test_agentic_nodes_offer_only_enabled_models(monkeypatch):
    monkeypatch.setattr(model_selection, "_cache", {"agentic": [("openrouter", "qwen/q3", "Qwen 3")]})
    models = agentic_runtime.configured_models()
    assert models == [{"provider": "openrouter", "model": "qwen/q3", "name": "Qwen 3"}]
    assert agentic_runtime._pick_model("ai.transform", {"model": "openrouter|qwen/q3"}) == ("openrouter", "qwen/q3")
    with pytest.raises(ValueError):
        agentic_runtime._pick_model("ai.transform", {"model": "openai|gpt-off"})
    node = agentic._with_model_menu({"params": [{"name": "provider"}, {"name": "model", "type": "STRING"}, {"name": "rows"}]}, models)
    assert [p["name"] for p in node["params"]] == ["model", "rows"]
    assert node["params"][0]["type"] == "SELECT" and node["params"][0]["options"] == ["", "openrouter|qwen/q3"]
