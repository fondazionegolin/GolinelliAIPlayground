"""Persistence of ordinary Vibe Lab pages (data per visitor, demo accounts, uploaded files) on the development
PostgreSQL. Everything is rolled back; storage is replaced by a dict."""
import io
import os
from contextlib import asynccontextmanager
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException, UploadFile
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from app.api.deps import StudentOrTeacher
from app.api.v1.endpoints import coding_site as site
from app.core.config import settings
from app.models.coding import CodingProject, CodingPublication, CodingVersion
from app.models.enums import SessionStatus, UserRole
from app.models.session import Class, Session, SessionStudent
from app.models.tenant import Tenant
from app.models.user import User

pytestmark = [pytest.mark.asyncio, pytest.mark.skipif(os.getenv("DRIVE_DB_TESTS") != "1", reason="Development PostgreSQL only")]
engine = create_async_engine(settings.DATABASE_URL, poolclass=NullPool)


@asynccontextmanager
async def isolated(monkeypatch):
    stored: dict[str, bytes] = {}
    monkeypatch.setattr(site.storage_service, "upload_file", lambda key, data, media_type: stored.__setitem__(key, data))
    monkeypatch.setattr(site.storage_service, "download_file", lambda key: stored[key])
    monkeypatch.setattr(site.storage_service, "delete_file", lambda key: stored.pop(key, None))
    site._HITS.clear()
    async with engine.connect() as connection:
        transaction = await connection.begin()
        db = AsyncSession(bind=connection, expire_on_commit=False, join_transaction_mode="create_savepoint")
        try:
            tenant = Tenant(id=uuid4(), name="Site test", slug=f"site-{uuid4()}")
            db.add(tenant); await db.flush()
            teacher = User(id=uuid4(), tenant_id=tenant.id, email=f"{uuid4()}@example.invalid", role=UserRole.TEACHER, is_active=True, first_name="Ada")
            db.add(teacher); await db.flush()
            cls = Class(id=uuid4(), tenant_id=tenant.id, teacher_id=teacher.id, name="Class")
            db.add(cls); await db.flush()
            session = Session(id=uuid4(), tenant_id=tenant.id, class_id=cls.id, title="S", join_code=uuid4().hex[:5], status=SessionStatus.ACTIVE)
            db.add(session); await db.flush()
            student = SessionStudent(id=uuid4(), tenant_id=tenant.id, session_id=session.id, nickname="Marco", join_token=str(uuid4()))
            db.add(student); await db.flush()
            project = CodingProject(id=uuid4(), tenant_id=tenant.id, session_id=session.id, owner_user_id=teacher.id, title="Demo", slug="demo", status="generated")
            db.add(project); await db.flush()
            version = CodingVersion(id=uuid4(), project_id=project.id, version_number=1, created_by_actor_type="teacher",
                                    source_manifest_json={"files": [{"path": "App.tsx", "content": "export default () => null"}]})
            db.add(version); await db.flush()
            project.current_version_id = version.id
            slug = f"demo-{uuid4().hex[:8]}"
            db.add(CodingPublication(project_id=project.id, version_id=version.id, tenant_id=tenant.id, session_id=session.id,
                                     publication_slug=slug, url_path=f"/students/{slug}", status="published"))
            await db.flush()
            yield db, project, slug, teacher, student, stored
        finally:
            await db.close(); await transaction.rollback()


GUEST_A = "a" * 32
GUEST_B = "b" * 32


async def guest(db, slug, token, account=None):
    return await site.public_ctx(slug, db, None, token, account)


def png() -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (8, 8), (200, 30, 30)).save(out, format="PNG")
    return out.getvalue()


async def test_each_visitor_keeps_private_data_across_visits(monkeypatch):
    async with isolated(monkeypatch) as (db, project, slug, teacher, student, _):
        await site._put_data("notes", site.DataPut(value=["guest A"]), await guest(db, slug, GUEST_A), db)
        await site._put_data("notes", site.DataPut(value=["guest B"]), await guest(db, slug, GUEST_B), db)
        student_ctx = await site.public_ctx(slug, db, StudentOrTeacher(student=student), None, None)
        await site._put_data("notes", site.DataPut(value=["Marco"]), student_ctx, db)
        owner_editor = await site.editor_ctx(project.id, db, StudentOrTeacher(teacher=teacher), None)
        await site._put_data("notes", site.DataPut(value=["owner"]), owner_editor, db)

        # a later visit from the same device / user finds its own value, nobody else's
        assert (await site._get_data("notes", await guest(db, slug, GUEST_A), db))["value"] == ["guest A"]
        assert (await site._get_data("notes", await guest(db, slug, GUEST_B), db))["value"] == ["guest B"]
        assert (await site._get_data("notes", student_ctx, db))["value"] == ["Marco"]
        # the owner sees the same workspace in the editor preview and on the published link
        owner_public = await site.public_ctx(slug, db, StudentOrTeacher(teacher=teacher), None, None)
        assert owner_public.scope == "" and (await site._get_data("notes", owner_public, db))["value"] == ["owner"]
        assert (await site._get_data("missing", await guest(db, slug, GUEST_A), db))["value"] is None

        with pytest.raises(HTTPException) as no_token:
            await guest(db, slug, None)
        assert no_token.value.status_code == 400
        with pytest.raises(HTTPException):
            await site.public_ctx("not-published", db, None, GUEST_A, None)


async def test_demo_account_survives_and_owns_its_data(monkeypatch):
    async with isolated(monkeypatch) as (db, project, slug, teacher, student, _):
        device = await guest(db, slug, GUEST_A)
        session = await site._register(site.RegisterBody(username=" Lucia ", password="segreta", name="Lucia R."), device, db)
        assert session["user"]["username"] == "lucia" and session["token"]
        with pytest.raises(HTTPException) as dup:
            await site._register(site.RegisterBody(username="lucia", password="altra1"), device, db)
        assert dup.value.status_code == 409
        with pytest.raises(HTTPException) as short:
            await site._register(site.RegisterBody(username="mario", password="123"), device, db)
        assert short.value.status_code == 422

        logged = await guest(db, slug, GUEST_A, session["token"])
        assert logged.role == "account" and logged.name == "Lucia R."
        await site._put_data("cart", site.DataPut(value={"items": 3}), logged, db)
        assert (await site._get_data("cart", device, db))["value"] is None  # the anonymous device keeps its own space

        # another device, next week: login again and the data is there
        with pytest.raises(HTTPException) as wrong:
            await site._login(site.LoginBody(username="lucia", password="sbagliata"), await guest(db, slug, GUEST_B), db)
        assert wrong.value.status_code == 401
        again = await site._login(site.LoginBody(username="LUCIA", password="segreta"), await guest(db, slug, GUEST_B), db)
        other_device = await guest(db, slug, GUEST_B, again["token"])
        assert (await site._get_data("cart", other_device, db))["value"] == {"items": 3}
        assert site._current(other_device)["user"]["name"] == "Lucia R."
        updated = await site._update_profile(site.ProfileBody(profile={"classe": "3B"}), other_device, db)
        assert updated["user"]["profile"] == {"classe": "3B"}

        # the token is bound to its page and the owner can also log into it from the editor preview
        await db.refresh(teacher); await db.refresh(project)  # the duplicate-name rollback expired them
        editor = await site.editor_ctx(project.id, db, StudentOrTeacher(teacher=teacher), again["token"])
        assert editor.scope == other_device.scope
        assert (await site._account_from(db, CodingProject(id=uuid4()), again["token"])) is None
        assert (await site._account_from(db, project, "garbage")) is None


async def test_files_upload_signed_url_and_reset(monkeypatch):
    async with isolated(monkeypatch) as (db, project, slug, teacher, student, stored):
        device = await guest(db, slug, GUEST_A)
        uploaded = await site._upload(UploadFile(io.BytesIO(png()), filename="foto.png"), device, db)
        assert uploaded["media_type"] == "image/png" and uploaded["url"].startswith("/api/v1/coding/site-files/")
        raw_id, sig = uploaded["url"].rsplit("/", 2)[-2:]
        file_id = UUID(raw_id)
        response = await site.site_file(file_id, sig, db)
        assert response.media_type == "image/png" and response.body[:4] == b"\x89PNG"
        with pytest.raises(HTTPException):
            await site.site_file(file_id, "0" * 32, db)
        with pytest.raises(HTTPException) as bad:
            await site._upload(UploadFile(io.BytesIO(b"MZ\x90\x00not allowed"), filename="x.exe"), device, db)
        assert bad.value.status_code == 422
        assert [f["id"] for f in await site._list_files(device, db)] == [uploaded["id"]]
        assert await site._list_files(await guest(db, slug, GUEST_B), db) == []

        await site._register(site.RegisterBody(username="anna", password="pass1"), device, db)
        await site._put_data("k", site.DataPut(value=1), device, db)
        owner = StudentOrTeacher(teacher=teacher)
        owner_ctx = await site.editor_ctx(project.id, db, owner, None)
        await site._put_data("mine", site.DataPut(value=1), owner_ctx, db)
        overview = await site.site_admin(project.id, db, owner)
        assert len(overview["accounts"]) == 1 and overview["visitors"] == 1 and overview["files"]["count"] == 1

        await site.site_admin_reset(project.id, site.ResetBody(), db, owner)
        overview = await site.site_admin(project.id, db, owner)
        assert overview["accounts"] == [] and overview["visitors"] == 0 and overview["files"]["count"] == 0
        assert stored == {}
        assert (await site._get_data("mine", owner_ctx, db))["value"] == 1  # the owner's own preview data stays


async def test_public_writes_are_rate_limited(monkeypatch):
    async with isolated(monkeypatch) as (db, project, slug, *_):
        monkeypatch.setitem(site._LIMITS, "auth", (2, 600))

        class Req:
            headers = {"x-forwarded-for": "203.0.113.9"}
            client = None

        site._rate(Req(), "auth"); site._rate(Req(), "auth")
        with pytest.raises(HTTPException) as limited:
            site._rate(Req(), "auth")
        assert limited.value.status_code == 429
