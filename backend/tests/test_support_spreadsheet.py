import csv
import io
import json
import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import HTTPException

from app.api.deps import StudentOrTeacher
from app.models.llm import TeacherConversationMessage
from app.services import platform_handoff, tool_router
from app.services.document_import import storage_service


@pytest.mark.asyncio
@pytest.mark.parametrize("prompt,title,rows", [
    (
        "Crea una tabella in Documenti", "Gita",
        [["Attività", "Spese"], ['Riga, "con virgolette"\ne accento è', "10"], ["Totale", "=SUM(B2:B2)"]],
    ),
    (
        "Voglio una tabella con abstract e testo approfondito per un hackathon di sette giorni", "Hackathon",
        [
            ["Abstract", "Testo approfondito"],
            ["Sette giorni per trasformare un'idea in un prototipo.", 'I team definiscono la sfida, raccolgono idee e lavorano al "prototipo".\nL’ultima giornata è dedicata alla presentazione.'],
        ],
    ),
])
async def test_support_handoff_saves_csv_and_editable_draft(monkeypatch, prompt, title, rows):
    teacher = SimpleNamespace(tenant_id=uuid.uuid4(), id=uuid.uuid4())
    actor = StudentOrTeacher(teacher=teacher)
    conversation = SimpleNamespace(tenant_id=teacher.tenant_id, id=uuid.uuid4())
    csv_upload = Mock()
    monkeypatch.setattr(storage_service, "upload_file", csv_upload)
    generate = AsyncMock(return_value=SimpleNamespace(
        content=json.dumps({"title": title, "rows": rows}),
        provider="openai", model="test-model", prompt_tokens=12, completion_tokens=30,
    ))
    monkeypatch.setattr(platform_handoff.llm_service, "generate", generate)
    monkeypatch.setattr(platform_handoff.credit_service, "check_availability", AsyncMock(return_value=True))
    monkeypatch.setattr(platform_handoff.credit_service, "track_usage", AsyncMock())

    async def refresh(message):
        message.id = uuid.uuid4()
        message.created_at = platform_handoff.datetime.now(platform_handoff.timezone.utc)

    db = SimpleNamespace(
        scalar=AsyncMock(return_value=conversation), add=Mock(), add_all=Mock(),
        commit=AsyncMock(), flush=AsyncMock(), refresh=refresh,
    )
    decision = await tool_router.decide_tool(prompt, allowed=["document", "spreadsheet"])
    result = await platform_handoff.plan_handoff(
        db, actor, target=decision["tool"], prompt=prompt,
        conversation_id=conversation.id, materials=[{"name": "Programma.txt", "text": "Materiale allegato dal docente"}],
    )
    original, draft = db.add_all.call_args.args[0]
    _, csv_bytes, mime_type = csv_upload.call_args.args
    assert mime_type == "text/csv" and original.filename == f"{title}.csv"
    assert list(csv.reader(io.StringIO(csv_bytes.decode("utf-8-sig"), newline=""))) == rows
    assert draft.doc_type == "sheet" and draft.owner_teacher_id == teacher.id
    assert json.loads(draft.content_json)["data"] == rows
    handoff = result["handoff"]
    assert handoff["route"] == "/teacher/documents" and handoff["draft_id"] == str(draft.id)
    assert handoff["source_file_id"] == str(original.id)
    assistant = db.add.call_args.args[0]
    assert isinstance(assistant, TeacherConversationMessage)
    assert assistant.attachments_json["handoff"] == handoff == result["assistant_message"]["handoff"]
    db.commit.assert_awaited_once()
    assert "Materiale allegato dal docente" in generate.call_args.kwargs["messages"][0]["content"]


@pytest.mark.asyncio
async def test_support_handoff_rejects_empty_generation_without_saving(monkeypatch):
    teacher = SimpleNamespace(tenant_id=uuid.uuid4(), id=uuid.uuid4())
    monkeypatch.setattr(platform_handoff.credit_service, "check_availability", AsyncMock(return_value=True))
    monkeypatch.setattr(platform_handoff, "_plan_with_llm", AsyncMock(return_value={"rows": [[""]]}))
    import_draft = AsyncMock()
    monkeypatch.setattr(platform_handoff, "stage_document_import", import_draft)

    with pytest.raises(HTTPException) as error:
        await platform_handoff.plan_handoff(Mock(), StudentOrTeacher(teacher=teacher), target="spreadsheet", prompt="Crea una tabella")

    assert error.value.status_code == 502
    import_draft.assert_not_awaited()
