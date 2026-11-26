"""Managed publication regression on the development DB, rolled back after the test."""
import io
import json
import os
from uuid import uuid4

import pytest
from fastapi import HTTPException, Response, UploadFile
from PIL import Image

from app.api.deps import StudentOrTeacher
from app.api.v1.endpoints import vibe_platform as api
from app.models.coding import CodingVersion
from app.models.session import SessionStudent
from app.models.user import User
from app.models.enums import UserRole
from app.schemas.vibe_platform import PlatformEventInput, PlatformMemberInput, PlatformRecordInput, PlatformSettings, PlatformStateInput
from test_vibe_generation_database import isolated

pytestmark = [pytest.mark.asyncio, pytest.mark.skipif(os.getenv("VIBE_DB_TESTS") != "1", reason="Opt-in development database")]


async def test_platform_publication_content_access_and_activity(monkeypatch):
    files = {}
    monkeypatch.setattr(api.storage_service, "upload_file", lambda key, data, mime: files.update({key: data}))
    monkeypatch.setattr(api.storage_service, "download_file", files.__getitem__)
    schema = {
        "collections": [
            {"key": "materials", "label": "Materiali", "mode": "content", "fields": [
                {"key": "title", "label": "Titolo", "type": "text", "required": True},
                {"key": "picture", "label": "Immagine", "type": "image"},
            ]},
            {"key": "submissions", "label": "Consegne", "mode": "personal", "fields": [
                {"key": "answer", "label": "Risposta", "type": "text", "required": True},
            ]},
        ],
        "events": ["level_complete"],
    }
    version_files = [
        {"path": "App.tsx", "content": "export default function App(){return <h1>Piattaforma di prova</h1>}"},
        {"path": "platform.json", "content": json.dumps(schema)},
    ]
    async with isolated() as (db, owner, project):
        def student(nickname):
            return SessionStudent(tenant_id=project.tenant_id, session_id=project.session_id,
                                  nickname=nickname, join_token=str(uuid4()))

        first, second = student("Ada"), student("Bruno")
        other_teacher = User(tenant_id=project.tenant_id, email=f"{uuid4()}@example.invalid",
                             role=UserRole.TEACHER, is_active=True, is_verified=True)
        db.add_all([first, second, other_teacher])
        version = CodingVersion(project_id=project.id, version_number=1, source_manifest_json={"files": version_files})
        db.add(version)
        await db.flush()
        project.current_version_id = version.id
        await db.commit()

        info = await api.publish(project.id, db, owner)
        pid = info["id"]
        learner, classmate = StudentOrTeacher(student=first), StudentOrTeacher(student=second)
        not_owner = StudentOrTeacher(teacher=other_teacher)

        for actor in (learner, not_owner):
            with pytest.raises(HTTPException) as denied:
                await api.admin(pid, db, actor)
            assert denied.value.status_code == 404
        with pytest.raises(HTTPException):
            await api.launch(pid, uuid4(), db, not_owner)
        await api.member(pid, PlatformMemberInput(email=other_teacher.email, role="reviewer"), db, owner)
        assert (await api.admin(pid, db, not_owner))["role"] == "reviewer"
        with pytest.raises(HTTPException):
            await api.settings(pid, PlatformSettings(active=True, session_access=False), db, not_owner)

        image = io.BytesIO()
        Image.new("RGB", (8, 8), (42, 64, 112)).save(image, "PNG")
        image.seek(0)
        asset = await api.upload(pid, db, owner, UploadFile(file=image, filename="copertina.png"))
        values = {"title": "Prima lezione", "picture": str(asset["id"])}
        record = await api.create_record(pid, "materials", PlatformRecordInput(values=values, request_id=uuid4()), db, owner, True)
        assert (await api.list_records(pid, "materials", db, learner, False, 0, 50))["items"] == []
        with pytest.raises(HTTPException):
            await api.asset_file(pid, asset["id"], db, learner)

        await api.publish_record(pid, "materials", record["id"], db, owner, True)
        found = await api.list_records(pid, "materials", db, learner, False, 0, 50)
        assert [row["values"] for row in found["items"]] == [values]
        assert (await api.asset_file(pid, asset["id"], db, learner)).body.startswith(b"\x89PNG")
        await api.update_record(pid, "materials", record["id"],
                                PlatformRecordInput(values={"title": "Bozza nuova"}, request_id=uuid4()), db, owner, True)
        assert (await api.list_records(pid, "materials", db, learner, False, 0, 50))["items"][0]["values"] == values

        payload = PlatformRecordInput(values={"answer": "1/2"}, request_id=uuid4())
        saved = await api.create_record(pid, "submissions", payload, db, learner)
        assert (await api.create_record(pid, "submissions", payload, db, learner))["id"] == saved["id"]
        assert (await api.list_records(pid, "submissions", db, classmate, False, 0, 50))["items"] == []
        assert len((await api.list_records(pid, "submissions", db, not_owner, True, 0, 50))["items"]) == 1

        launch_id = uuid4()
        first_launch = await api.launch(pid, launch_id, db, learner)
        assert first_launch["role"] == "participant" and first_launch["bundle"]["js"]
        assert "admin_path" not in first_launch
        await api.launch(pid, launch_id, db, learner)
        await api.report_event(pid, PlatformEventInput(action="level_complete", value=10, request_id=uuid4()), db, learner)
        ledger = await api.events(pid, db, owner, None, None, 0, 50)
        assert len([entry for entry in ledger["items"] if entry["action"] == "platform.open"]) == 1
        assert any(entry["source"] == "app" and entry["details"]["value"] == 10 for entry in ledger["items"])
        activity = {entry["name"]: entry["opens"] for entry in await api.activity(pid, db, owner)}
        assert activity["Ada"] == 1 and activity["Bruno"] == 0

        assert (await api.launch(pid, uuid4(), db, owner))["admin_path"] == info["admin_path"]
        key = "corso/progresso"
        progress = {"lezione": 3}
        assert await api.save_state(pid, key, PlatformStateInput(value=progress), db, learner) == {"key": key, "value": progress}
        for actor in (classmate, owner, not_owner):
            assert (await api.load_state(pid, key, db, actor, Response()))["value"] is None

        updated = await api.publish(project.id, db, owner)
        assert updated["id"] == pid and updated["revision"] == 2
        assert (await api.load_state(pid, key, db, learner, Response()))["value"] == progress
        await api.delete_state(pid, key, db, learner)
        assert (await api.load_state(pid, key, db, learner, Response()))["value"] is None
        assert (await api.list_records(pid, "materials", db, learner, False, 0, 50))["items"][0]["values"] == values
        await api.settings(pid, PlatformSettings(active=False, session_access=True), db, owner)
        with pytest.raises(HTTPException):
            await api.launch(pid, uuid4(), db, learner)
