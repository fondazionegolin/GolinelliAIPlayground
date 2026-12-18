import struct
from unittest.mock import AsyncMock

import pytest

from app.services import smart_canvas
from app.services.canvas_live_voice import FRAME_BYTES, SpeechTurn


def test_speech_turn_keeps_lead_in_and_commits_on_pause():
    tracker = SpeechTurn()
    quiet = bytes(FRAME_BYTES)
    speech = struct.pack("<h", 1400) * (FRAME_BYTES // 2)

    for _ in range(10):
        assert tracker.feed(quiet) == ([], False)
    assert tracker.feed(speech) == ([quiet, quiet, quiet, speech], False)
    for _ in range(6):
        assert tracker.feed(quiet) == ([quiet], False)
    assert tracker.feed(quiet) == ([quiet], True)
    assert tracker.feed(quiet) == ([], False)


def test_continuous_speech_is_committed_without_waiting_for_a_pause():
    tracker = SpeechTurn()
    speech = struct.pack("<h", 1400) * (FRAME_BYTES // 2)

    for _ in range(119):
        assert tracker.feed(speech) == ([speech], False)
    assert tracker.feed(speech) == ([speech], True)
    assert tracker.feed(speech) == ([speech], False)


@pytest.mark.asyncio
async def test_voice_router_keeps_actions_in_both_listening_modes(monkeypatch):
    reply = smart_canvas.VoiceRoute(
        mode="command", intents=["image", "animation", "layout", "image"],
        request="Genera un'immagine e un'animazione del ciclo. Riordina gli elementi già presenti.",
    )
    model = AsyncMock(return_value=reply)
    monkeypatch.setattr(smart_canvas, "generate_validated", model)
    for commands_only in (True, False):
        route = await smart_canvas.route_voice("Vorrei vederlo illustrato e in movimento. Qui è tutto disordinato.",
                                              "Parliamo del ciclo dell'acqua.", commands_only, AsyncMock())
        assert route.mode == "command"
        assert route.intents == ["image", "animation", "layout"]
        assert route.request == reply.request
        assert "Parliamo del ciclo" in model.call_args.args[1]


@pytest.mark.asyncio
async def test_voice_router_only_annotates_narration_in_automatic_mode(monkeypatch):
    reply = smart_canvas.VoiceRoute(mode="notes", intents=["notes"], request="")
    monkeypatch.setattr(smart_canvas, "generate_validated", AsyncMock(return_value=reply))
    for commands_only, expected in ((True, "ignore"), (False, "notes")):
        route = await smart_canvas.route_voice("L'acqua evapora e poi si condensa.", "", commands_only, AsyncMock())
        assert route.mode == expected


@pytest.mark.asyncio
async def test_spoken_commands_use_chat_operations_while_narration_is_bounded(monkeypatch):
    reply = smart_canvas.CanvasReply(message="Aggiungo i supporti richiesti.", ops=[
        smart_canvas.CanvasOp(kind="illustration", id="image", x=0, y=0, brief="Ciclo dell'acqua", text="Il ciclo"),
        smart_canvas.CanvasOp(kind="animation", id="motion", x=500, y=0, brief="Le fasi del ciclo"),
        smart_canvas.CanvasOp(kind="update", target="n1", x=100, y=150),
        smart_canvas.CanvasOp(kind="board", id="template", x=0, y=400, text="Modello", board_columns=[
            smart_canvas.BoardColumnSpec(title="Mi piacciono", cards=["Minecraft", "Roblox"]),
            smart_canvas.BoardColumnSpec(title="Non mi piacciono", cards=["GTA"]),
        ]),
        smart_canvas.CanvasOp(kind="shape", id="step", x=40, y=500, text="Evaporazione"),
        smart_canvas.CanvasOp(kind="connect", from_id="n1", to_id="step"),
    ])
    model = AsyncMock(side_effect=lambda *args, **kwargs: reply.model_copy(deep=True))
    monkeypatch.setattr(smart_canvas, "generate_validated", model)
    args = (None, [], [smart_canvas.SceneItem(id="n1", type="shape")], [], [], [], "Organizza il ciclo.", AsyncMock())
    command = await smart_canvas.converse(*args, voice_mode="command", voice_intents=["image", "animation", "layout", "template", "flow"])
    assert [op.kind for op in command.ops] == ["illustration", "animation", "update", "board", "shape", "connect"]
    assert "image, animation, layout, template, flow" in model.call_args.args[1]
    notes = await smart_canvas.converse(*args, voice_mode="live")
    assert [op.kind for op in notes.ops] == ["board", "shape", "connect"]


@pytest.mark.asyncio
async def test_live_notes_append_to_existing_table_without_moving_it(monkeypatch):
    table = smart_canvas.SceneItem(id="n1", type="board", board_columns=[smart_canvas.SceneBoardColumn(id="likes", title="Mi piacciono")])
    reply = smart_canvas.CanvasReply(message="Aggiungo il post-it.", ops=[
        smart_canvas.CanvasOp(kind="update", target="n1", x=500, board_cards=[
            smart_canvas.BoardCardBatch(column_id="likes", cards=["Roblox"]),
            smart_canvas.BoardCardBatch(column_id="missing", cards=["GTA"]),
        ]),
        smart_canvas.CanvasOp(kind="update", target="n1", x=1000),
    ])
    model = AsyncMock(return_value=reply)
    monkeypatch.setattr(smart_canvas, "generate_validated", model)
    notes = await smart_canvas.converse(None, [], [table], [], [], [], "Aggiorna gli appunti.", AsyncMock(), voice_mode="live")
    assert [op.model_dump(exclude_none=True) for op in notes.ops] == [
        {"kind": "update", "target": "n1", "board_cards": [{"column_id": "likes", "cards": ["Roblox"]}]},
    ]
    assert '"likes": "Mi piacciono"' in model.call_args.args[1]
