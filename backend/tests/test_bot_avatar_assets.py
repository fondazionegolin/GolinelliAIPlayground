import json
import struct
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi import HTTPException

from app.services import bot_avatar_assets


def glb(content):
    chunk = json.dumps(content).encode()
    chunk += b" " * (-len(chunk) % 4)
    return struct.pack("<4sIII4s", b"glTF", 2, 20 + len(chunk), len(chunk), b"JSON") + chunk


def test_avatar_asset_must_be_rigged_and_self_contained():
    valid = {"skins": [{"joints": [0]}], "nodes": [{"skin": 0}]}
    bot_avatar_assets.validate_rigged_glb(glb(valid))
    for data in ({}, {**valid, "images": [{"uri": "https://example.invalid/texture.png"}]}):
        with pytest.raises(HTTPException, match="mascotte riggata"):
            bot_avatar_assets.validate_rigged_glb(glb(data))


@pytest.mark.asyncio
async def test_meshy_avatar_generates_a_textured_t_pose_and_applies_the_mixamo_rig(monkeypatch):
    model = glb({"skins": [{"joints": [0]}], "nodes": [{"skin": 0}]})
    submissions = []

    def upstream(request):
        path = request.url.path
        if request.method == "POST":
            payload = json.loads(request.content)
            submissions.append((path, payload))
            return httpx.Response(202, json={"id": "rig" if path.endswith("rigging") else "geometry"})
        if path.endswith("/tasks/geometry"):
            return httpx.Response(200, json={"status": "SUCCEEDED", "output": {}})
        if path.endswith("/tasks/rig"):
            return httpx.Response(200, json={"status": "SUCCEEDED", "output": {
                "rigged_character_glb_url": "https://assets.meshy.ai/rig.glb",
            }})
        assert request.url.host == "assets.meshy.ai"
        assert "Authorization" not in request.headers
        return httpx.Response(200, content=model)

    real_client = httpx.AsyncClient
    monkeypatch.setattr(bot_avatar_assets.httpx, "AsyncClient", lambda **kwargs: real_client(transport=httpx.MockTransport(upstream), **kwargs))
    charge = AsyncMock()
    progress = AsyncMock()
    assert await bot_avatar_assets.generate_rigged_avatar("Un geco con una tuta verde", progress, charge) == model
    assert submissions[0][1]["pose_mode"] == "t-pose"
    assert submissions[0][1]["should_texture"] is True
    assert submissions[1][1] == {"input_task_id": "geometry", "animation_type": "biped", "skeleton_template": "mixamo"}
    assert [call.args for call in charge.await_args_list] == [("generation", 15), ("rigging", 5)]


@pytest.mark.asyncio
@pytest.mark.parametrize("rig_type", ["biped", "quadruped"])
async def test_meshy_model_exports_the_default_animations_for_its_rig(monkeypatch, rig_type):
    actions = bot_avatar_assets.DEFAULT_ACTIONS[rig_type]
    original_model = glb({
        "skins": [{"joints": [0]}],
        "nodes": [{"skin": 0}],
        "animations": [{"name": f"Meshy_{action}", "channels": [{"sampler": 0}]} for action in actions.values()],
    })
    binary = struct.pack("<I4s4s", 4, b"BIN\0", b"data")
    original_model = original_model[:8] + struct.pack("<I", len(original_model) + len(binary)) + original_model[12:] + binary
    expected_rig = {"input_task_id": "source", "animation_type": rig_type}
    if rig_type == "biped":
        expected_rig["skeleton_template"] = "mixamo"
    outputs = {
        "check": {"animation_type": rig_type, "riggable": True, "animatable": True},
        "rig": {},
        "animation": {"animation_glb_url": "https://assets.meshy.ai/animated.glb"},
    }
    submissions = {
        "rigging/check": ("check", {"input_task_id": "source"}),
        "rigging": ("rig", expected_rig),
        "animations": ("animation", {"rig_task_id": "rig", "action_ids": list(actions.values())}),
    }

    def upstream(request):
        path = request.url.path.removeprefix("/openapi/v2/")
        if request.method == "POST":
            task_id, expected = submissions.pop(path)
            assert json.loads(request.content) == expected
            return httpx.Response(202, json={"id": task_id})
        if path.startswith("tasks/"):
            return httpx.Response(200, json={"status": "SUCCEEDED", "output": outputs[path.split("/")[1]]})
        assert request.url.host == "assets.meshy.ai" and "Authorization" not in request.headers
        return httpx.Response(200, content=original_model)

    real_client = httpx.AsyncClient
    monkeypatch.setattr(bot_avatar_assets.httpx, "AsyncClient", lambda **kwargs: real_client(transport=httpx.MockTransport(upstream), **kwargs))
    charge = AsyncMock()
    model, variant = await bot_avatar_assets.animate_model("source", AsyncMock(), charge)
    exported, offset = bot_avatar_assets.read_glb(model)
    assert variant == rig_type and not submissions
    assert [clip["name"] for clip in exported["animations"]] == list(actions)
    assert model[offset:] == binary
    assert [call.args for call in charge.await_args_list] == [("rigging_check", 1), ("rigging", 5), ("animations", 3 * len(actions))]


def test_avatar_prompts_ask_for_relaxed_hands_within_meshy_limit():
    short = bot_avatar_assets.with_relaxed_hands("Un geco con una tuta verde")
    assert short.startswith("Un geco") and short.endswith(bot_avatar_assets.RELAXED_HANDS)
    long = bot_avatar_assets.with_relaxed_hands("x" * 900)
    assert len(long) <= bot_avatar_assets.PROMPT_LIMIT and long.endswith(bot_avatar_assets.RELAXED_HANDS)
