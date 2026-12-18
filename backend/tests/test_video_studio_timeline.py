import copy
import io
import subprocess
import tempfile
import os
from types import SimpleNamespace
from uuid import uuid4

import pytest
from PIL import Image

from app.api.v1.endpoints import video_studio as ep
from app.services import openrouter, video_studio as vs


def _media(args: list[str], ext: str) -> bytes:
    with tempfile.TemporaryDirectory() as tmp:
        out = os.path.join(tmp, f"o.{ext}")
        subprocess.run(["ffmpeg", "-y", *args, out], capture_output=True, check=True)
        return open(out, "rb").read()


def video(secs: float) -> bytes:
    return _media(["-f", "lavfi", "-i", f"color=c=red:s=320x180:d={secs}", "-c:v", "libx264", "-pix_fmt", "yuv420p"], "mp4")


def voice(secs: float) -> bytes:
    return _media(["-f", "lavfi", "-i", f"sine=f=440:d={secs}"], "mp3")


def test_pricing_per_second_resolution_and_audio():
    veo = {"pricing_skus": {"duration_seconds_with_audio": "0.08", "duration_seconds_without_audio": "0.05",
                            "duration_seconds_with_audio_720p": "0.05", "duration_seconds_without_audio_720p": "0.03"}}
    assert openrouter.sku_usd_per_second(veo, "720p", False) == pytest.approx(0.03)
    assert openrouter.sku_usd_per_second(veo, "720p", True) == pytest.approx(0.05)
    cents = {"pricing_skus": {"cents_per_video_output_second_480p": "0.5", "cents_per_video_output_second_720p": "1"}}
    assert openrouter.sku_usd_per_second(cents, "720p", False) == pytest.approx(0.01)


def test_pricing_video_tokens_estimate():
    seedance = {"pricing_skus": {"video_tokens": "0.0000035", "video_tokens_without_audio": "0.0000035"}}
    usd = openrouter.sku_usd_per_second(seedance, "720p", False)
    assert usd == pytest.approx(0.0000035 * 1280 * 720 * 24 / 1024)


def test_duration_and_resolution_choice():
    assert openrouter.pick_duration([4, 6, 8], 5.2) == 6
    assert openrouter.pick_duration([4, 6, 8], 30) == 8
    assert openrouter.default_resolution(["480p", "720p", "1080p"]) == "720p"
    assert openrouter.default_resolution(["480p"]) == "480p"


def test_upload_is_normalised_with_thumbnail():
    data, thumb, duration = vs.normalise_upload(video(2))
    assert duration == pytest.approx(2.0, abs=0.2) and thumb[:2] == b"\xff\xd8"


@pytest.mark.asyncio
async def test_update_script_reorders_trims_and_splits_without_losing_media():
    shots = [{"id": "a", "n": 1, "title": "A", "narration": "uno", "visual": "v1", "motion": "", "entities": [],
              "video_key": "k/shot_a.mp4", "keyframe_key": "k/key_a.jpg", "clip_dur": 5.0, "audio_key": "k/voice_a.mp3", "audio_dur": 2.0},
             {"id": "b", "n": 2, "title": "B", "narration": "due", "visual": "v2", "motion": "", "entities": [],
              "video_key": "k/shot_b.mp4", "keyframe_key": "k/key_b.jpg", "clip_dur": 4.0}]
    project = SimpleNamespace(id=uuid4(), owner_id=uuid4(), script={"shots": copy.deepcopy(shots), "entities": []},
                              final_key="final", status="done",
                              title="t", style_key="flat_2d", aspect="16:9", language="it", target_shots=6,
                              phase_label=None, cost_usd=0, error=None, updated_at=None, source_text="", brief=None)

    class Db:
        async def get(self, *_): return project
        async def commit(self): pass
        async def refresh(self, *_): pass

    admin = SimpleNamespace(id=project.owner_id)
    incoming = copy.deepcopy(shots)
    incoming.reverse()                       # B first
    incoming[0].update(trim_in=0.5, trim_out=99)   # trim_out beyond the clip must be clamped
    incoming[1].update(trim_in=1.0, trim_out=3.0)
    incoming[1]["video_key"] = "evil/other.mp4"     # media keys are server-owned
    split = {**incoming[1], "id": "c", "clone_of": "a", "narration": "", "trim_in": 3.0, "trim_out": 5.0}
    incoming.append(split)
    out = await ep.update_script(project.id, ep.ScriptUpdate(script={"shots": incoming, "entities": []}), admin, Db())
    got = {s["id"]: s for s in out["script"]["shots"]}
    assert [s["id"] for s in out["script"]["shots"]] == ["b", "a", "c"]
    assert got["b"]["trim_out"] == 19.0 and got["b"]["trim_in"] == 0.5  # stretched up to clip + 15 s hold
    assert got["a"]["video_key"] == "k/shot_a.mp4" and got["a"]["audio_key"] == "k/voice_a.mp3"
    assert got["c"]["video_key"] == "k/shot_a.mp4" and "audio_key" not in got["c"]
    assert project.final_key is None




def shot(clip, trans="none", dur=0.6, audio=0.0, **extra):
    d = {"clip_dur": clip, "trim_in": 0, "trim_out": clip, "transition": trans, "transition_dur": dur, "video_key": "v"}
    if audio:
        d.update(audio_key="a", audio_dur=audio, audio_in=0, audio_out=audio)
    d.update(extra)
    return d


def test_layout_overlaps_transitions_and_never_overlaps_voices():
    lay = vs.layout([shot(4, audio=3), shot(4, "fade", 1.0, audio=3), shot(3)])
    assert [round(x["start"], 2) for x in lay] == [0, 3.0, 7.0]
    # voice 2 would start at 3.0 while voice 1 speaks until 3.0 -> starts right after it, no overlap
    assert lay[1]["audio_abs"] == pytest.approx(3.0)
    long_voice = vs.layout([shot(2, audio=5), shot(4, "fade", 1.0, audio=2)])
    assert long_voice[0]["dur"] == pytest.approx(5.0)          # clip held for its voice
    assert long_voice[1]["audio_abs"] >= 5.0                    # waits for the previous voice
    moved = vs.layout([shot(4, audio=2, audio_offset=1.5)])
    assert moved[0]["audio_abs"] == pytest.approx(1.5)


def test_final_cut_with_transition_voice_trim_and_hold():
    shots = [shot(4, audio=3), shot(3, "wipeleft", 1.0, audio=2, audio_in=0.5, audio_out=2.0)]
    lay = vs.layout(shots)
    segs = [vs._video_segment(video(5), s["trim_in"], s["trim_out"], pos["dur"], 640, 360) for s, pos in zip(shots, lay)]
    for seg, pos in zip(segs, lay):
        assert vs._probe(seg[0])[0] == pytest.approx(pos["dur"], abs=0.2)
    final = vs._final_cut(segs, [voice(3), voice(2)], shots, lay)
    duration, has_audio = vs._probe(final)
    assert has_audio and duration == pytest.approx(lay[-1]["start"] + lay[-1]["dur"], abs=0.3)


def test_stretched_clip_and_hard_cut_final_cut():
    shots = [shot(2, trim_out=5.0, clip_dur=2.0), shot(2)]
    lay = vs.layout(shots)
    segs = [vs._video_segment(video(2), 0, s["trim_out"], pos["dur"], 640, 360) for s, pos in zip(shots, lay)]
    final = vs._final_cut(segs, [None, None], shots, lay)
    assert vs._probe(final)[0] == pytest.approx(7.0, abs=0.3)


@pytest.mark.asyncio
async def test_generate_video_resumes_after_partial_storyboard(monkeypatch):
    user = SimpleNamespace(id=uuid4(), tenant_id=None)
    project = SimpleNamespace(id=uuid4(), owner_id=user.id, title="Nuovo video", script={}, aspect="16:9",
                              source_text="", brief="Un breve video didattico sul ciclo dell'acqua per la prima media.",
                              style_key="flat_2d", target_shots=3, language="it", status="draft",
                              phase_label=None, error=None, final_key=None, cost_usd=0, updated_at=None)

    class Db:
        async def __aenter__(self): return self
        async def __aexit__(self, *exc): pass
        async def get(self, model, *_args, **_kwargs): return project if model == vs.VideoProject else user
        async def commit(self): pass
        async def refresh(self, *_): pass

    assets = {}
    generated = []
    written = []
    reviews = []
    jobs = []
    buf = io.BytesIO()
    Image.new("RGB", (640, 368), (5, 120, 225)).save(buf, "JPEG")

    async def screenplay(_project):
        written.append(True)
        return {
            "title": "Ciclo dell'acqua", "style_bible": "Blue watercolour",
            "entities": [{"id": "drop", "name": "Drop", "kind": "character", "description": "Blue drop"}],
            "shots": [{"id": sid, "n": idx, "title": sid, "visual": f"Scene {sid}", "narration": "",
                       "motion": "Slow zoom", "entities": ["drop"]} for idx, sid in enumerate("abc", 1)],
        }

    async def image(model, prompt, size, refs, quality=None):
        assert model == "gpt-image-2-2026-04-21"
        kind = prompt.split("Composition: Scene ")[-1][0] if "Composition: Scene " in prompt else "reference"
        generated.append(kind)
        assert size == ("1024x1024" if kind == "reference" else "1280x720")
        assert len(refs) == {"reference": 0, "a": 1, "b": 2, "c": 2}[kind]
        if kind == "c" and generated.count("c") == 1:
            raise RuntimeError("Image provider unavailable")
        return buf.getvalue()

    async def put(key, data, _content_type):
        assets[key] = data

    async def get(key):
        return assets[key]

    async def review(_project_id, refs, step, prompt):
        reviews.append((step, len(refs)))
        return "Artefatto da correggere" if "Scene b" in prompt and reviews.count(("keyframe_review", 3)) == 1 else None

    async def launch(project_id, task, **_kwargs):
        jobs.append(project_id)
        await task(project_id)

    monkeypatch.setattr(ep.settings, "OPENAI_API_KEY", "mock")
    monkeypatch.setattr(vs, "model_for", lambda role: "gpt-image-2-2026-04-21")
    monkeypatch.setattr(vs, "AsyncSessionLocal", Db)
    monkeypatch.setattr(vs, "generate_script", screenplay)
    monkeypatch.setattr(vs, "_gpt_image", image)
    monkeypatch.setattr(vs, "_review_visual", review)
    monkeypatch.setattr(vs, "_put", put)
    monkeypatch.setattr(vs, "_get", get)
    monkeypatch.setattr(vs, "launch", launch)

    result = await ep.generate_video(project.id, ep.VideoGeneration(), user, Db())
    assert result["status"] == "failed"
    assert not result["has_final"]
    assert [shot["id"] for shot in result["script"]["shots"] if shot.get("keyframe_key")] == ["a", "b"]

    result = await ep.generate_video(project.id, ep.VideoGeneration(), user, Db())
    assert result["has_final"] and result["status"] == "done"
    assert len(written) == 1 and len(jobs) == 2
    assert sorted(generated) == ["a", "b", "b", "c", "c", "reference"]
    assert vs._probe(assets[project.final_key])[0] == pytest.approx(15.0, abs=0.2)
    assert len(vs._review_frames(assets[project.final_key])) == 4


@pytest.mark.asyncio
async def test_single_clip_render_keeps_other_clips_and_skips_the_cut(monkeypatch):
    user = SimpleNamespace(id=uuid4(), tenant_id=None)
    shots = [{"id": sid, "n": i, "title": sid, "narration": "", "visual": f"v{sid}", "motion": "m", "entities": [],
              "keyframe_key": f"k/key_{sid}.jpg", "video_key": f"k/shot_{sid}.mp4", "clip_dur": 5.0,
              "clip_engine": {"provider": "openrouter", "model": "x/video", "label": "X"}} for i, sid in enumerate("ab", 1)]
    project = SimpleNamespace(id=uuid4(), owner_id=user.id, title="t", script={"shots": shots, "entities": [],
                              "render_settings": {"provider": "openrouter", "model": "x/video"}}, aspect="16:9",
                              source_text="", brief="", style_key="flat_2d", target_shots=2, language="it", status="done",
                              phase_label=None, error=None, final_key="final", cost_usd=0, updated_at=None)

    class Db:
        async def get(self, *_args, **_kwargs): return project
        async def commit(self): pass
        async def refresh(self, *_): pass

    calls = []

    async def run_render(pid, only_ids=None, *, complete=False, assemble=True):
        calls.append((only_ids, assemble))

    async def launch(project_id, task, **_kwargs):
        await task(project_id)

    monkeypatch.setattr(vs, "run_render", run_render)
    monkeypatch.setattr(vs, "launch", launch)
    await ep.start_render(project.id, ep.RenderSelection(shots=["a"], provider="local"), user, Db())
    assert calls == [(["a"], False)]
    # switching engine never wipes clips the user already has
    assert all(s.get("video_key") for s in project.script["shots"])

    with pytest.raises(ep.HTTPException):  # export needs every clip
        project.script["shots"][1].pop("video_key")
        await ep.start_assemble(project.id, user, Db())


def test_director_and_keyframe_prompt_ask_for_distinct_frames():
    assert "framing" in vs.DIRECTOR_SYSTEM and "clearly distinguishable" in vs.DIRECTOR_SYSTEM
    src = open(vs.__file__).read()
    assert "Do NOT copy its" in src and "Camera framing (mandatory)" in src


@pytest.mark.asyncio
async def test_video_catalogue_and_render_reject_admin_disabled_models(monkeypatch):
    from unittest.mock import AsyncMock

    from app.api.v1.endpoints import video_studio as ep

    enabled = {"id": "vendor/enabled", "supported_durations": [5]}
    disabled = {"id": "vendor/disabled", "supported_durations": [5]}
    monkeypatch.setattr(ep.settings, "OPENROUTER_API_KEY", "mock")
    monkeypatch.setattr(ep, "_video_catalog", AsyncMock(return_value=[enabled, disabled]))
    monkeypatch.setattr(ep.model_selection, "blocked_video_models", AsyncMock(return_value={disabled["id"]}))
    assert [m["id"] for m in await ep.list_video_models(None, None)] == [enabled["id"]]
    assert await ep._require_video_model(None, enabled["id"]) == enabled
    with pytest.raises(ep.HTTPException, match="disabilitato"):
        await ep._require_video_model(None, disabled["id"])
    with pytest.raises(ep.HTTPException, match="non disponibile"):
        await ep._require_video_model(None, "vendor/unknown")
