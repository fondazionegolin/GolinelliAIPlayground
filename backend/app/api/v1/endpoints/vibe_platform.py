"""Role-scoped APIs for managed Vibe Lab publications."""
import asyncio
import io
import json
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, File, HTTPException, Query, Response, UploadFile
from PIL import Image
from pydantic import ValidationError
from sqlalchemy import func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import StudentOrTeacher, get_student_or_teacher
from app.core.database import get_db
from app.core.permissions import teacher_can_access_session
from app.models.coding import CodingProject, CodingVersion
from app.models.enums import UserRole
from app.models.session import SessionStudent
from app.models.user import User
from app.models.vibe_platform import VibePlatform, VibePlatformAsset, VibePlatformEvent, VibePlatformMember, VibePlatformRecord, VibePlatformState
from app.schemas.vibe_platform import PlatformCollection, PlatformEventInput, PlatformMemberInput, PlatformPublishInput, PlatformRecordInput, PlatformSchema, PlatformSettings, PlatformStateInput
from app.services import vibe_attachments, vibe_gate, vibe_platform_contract, vibe_qa
from app.services.storage_service import storage_service

router = APIRouter()
Db = Annotated[AsyncSession, Depends(get_db)]
Actor = Annotated[StudentOrTeacher, Depends(get_student_or_teacher)]
EDITORS = frozenset({"owner", "editor"})
MANAGERS = EDITORS | {"reviewer"}
MAX_ASSET_BYTES = 10 * 1024 * 1024
MAX_ASSET_TOTAL = 128 * 1024 * 1024
StateKey = Annotated[str, Query(min_length=1, max_length=200, pattern=r"^[^\x00]+$")]


@dataclass(frozen=True)
class Access:
    key: str
    label: str
    role: str


def _identity(actor: StudentOrTeacher) -> tuple[str, str]:
    if actor.is_student:
        return f"student:{actor.student.id}", actor.student.nickname
    user = actor.teacher
    name = " ".join(p for p in (user.first_name, user.last_name) if p)
    return f"user:{user.id}", name or user.email


async def _access(db: AsyncSession, actor: StudentOrTeacher, platform_id: UUID, *, manage=False, write=False):
    query = select(VibePlatform).where(VibePlatform.id == platform_id)
    if write:
        query = query.with_for_update()
    platform = (await db.execute(query)).scalar_one_or_none()
    if platform is None:
        raise HTTPException(404, "Piattaforma non disponibile")
    key, label = _identity(actor)
    if actor.is_teacher:
        user = actor.teacher
        if platform.owner_user_id == user.id and user.tenant_id in (platform.tenant_id, None):
            return platform, Access(key, label, "owner")
        if user.tenant_id == platform.tenant_id:
            member = await db.get(VibePlatformMember, (platform.id, key))
            if member and ((manage and member.role in MANAGERS) or (not manage and platform.active)):
                return platform, Access(key, label, member.role)
    elif not manage and platform.active and platform.session_access:
        if actor.student.tenant_id == platform.tenant_id and actor.student.session_id == platform.session_id:
            return platform, Access(key, label, "participant")
    raise HTTPException(404, "Piattaforma non disponibile per questo accesso")


async def _project(db: AsyncSession, actor: StudentOrTeacher, project_id: UUID, *, lock=False):
    if not actor.is_teacher:
        raise HTTPException(403, "La pubblicazione è riservata al docente creatore")
    stmt = select(CodingProject).where(CodingProject.id == project_id, CodingProject.owner_user_id == actor.teacher.id)
    if lock:
        stmt = stmt.with_for_update()
    project = (await db.execute(stmt)).scalar_one_or_none()
    if project is None or actor.teacher.tenant_id not in (project.tenant_id, None):
        raise HTTPException(404, "Progetto non disponibile")
    return project


def _view(platform: VibePlatform, role: str):
    return {"id": platform.id, "title": platform.title, "role": role, "active": platform.active,
            "session_access": platform.session_access, "revision": platform.revision,
            "has_admin": bool(platform.admin_bundle_json), "session_id": platform.session_id,
            "project_id": platform.project_id if role in MANAGERS else None,
            "url_path": f"/vibe/{platform.id}", "admin_path": f"/teacher/vibe-platform/{platform.id}",
            "schema": platform.schema_json}


def _event(platform, access, action, *, object_key=None, object_id=None, details=None, source="server", request_id=None):
    return VibePlatformEvent(platform_id=platform.id, actor_key=access.key, actor_label=access.label,
                             role=access.role, action=action, source=source, object_key=object_key,
                             object_id=object_id, request_id=request_id, details_json=details or {}, revision=platform.revision)


async def _previous_request(db, platform, access, request_id):
    return (await db.execute(select(VibePlatformEvent).where(
        VibePlatformEvent.platform_id == platform.id, VibePlatformEvent.actor_key == access.key,
        VibePlatformEvent.request_id == request_id,
    ))).scalar_one_or_none()


def _collection(platform, key) -> PlatformCollection:
    for collection in platform.schema_json["collections"]:
        if collection["key"] == key:
            return PlatformCollection.model_validate(collection)
    raise HTTPException(404, "Raccolta non disponibile")


def _write_permission(collection, access, manage):
    if manage and access.role in EDITORS:
        return
    if not manage and access.role == "participant" and collection.mode in {"personal", "community"}:
        return
    raise HTTPException(403, "Modifica non consentita")


def _record_view(record, collection, access, manage):
    own = record.actor_key == access.key
    values = record.values_json if manage or (collection.mode != "content" and own) else record.published_json
    return {"id": record.id, "values": values, "published": record.published_json is not None,
            "draft_changed": bool(manage and record.published_json is not None and record.published_json != record.values_json),
            "own": own, "updated_at": record.updated_at, **({"author": record.actor_key} if manage else {})}


def _record_scope(platform, collection, access, manage):
    stmt = select(VibePlatformRecord).where(VibePlatformRecord.platform_id == platform.id,
                                           VibePlatformRecord.collection_key == collection.key)
    if manage:
        return stmt
    public = VibePlatformRecord.published_json.is_not(None)
    own = VibePlatformRecord.actor_key == access.key
    if collection.mode == "content":
        return stmt.where(public)
    if collection.mode == "community":
        return stmt.where(or_(own, public))
    return stmt.where(own)


async def _one_record(db, pid, key, record_id):
    result = await db.execute(select(VibePlatformRecord).where(
        VibePlatformRecord.platform_id == pid, VibePlatformRecord.collection_key == key,
        VibePlatformRecord.id == record_id,
    ))
    row = result.scalar_one_or_none()
    if row is None:
        raise HTTPException(404, "Record non disponibile")
    return row


async def _validate_values(db, platform, collection, access, values, *, complete, manage):
    try:
        values = collection.validate_values(values, complete=complete)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    for field in collection.fields:
        if field.type not in {"file", "image"} or field.key not in values:
            continue
        asset = await db.get(VibePlatformAsset, UUID(values[field.key]))
        if asset is None or asset.platform_id != platform.id or (not manage and asset.actor_key != access.key):
            raise HTTPException(422, f"File non disponibile: {field.label}")
        if field.type == "image" and not asset.media_type.startswith("image/"):
            raise HTTPException(422, f"È necessaria un'immagine: {field.label}")
    return values


def _platform_rules(files: list[dict]) -> None:
    """The generated apps must sit on the platform services: no own login, demo data or browser-only storage."""
    violations = vibe_platform_contract.rule_violations(files)
    if violations:
        path, _, message = violations[0]
        raise HTTPException(422, f"{path}: {message}")


def _publication_input(version: CodingVersion | None):
    files = (version.source_manifest_json or {}).get("files") or [] if version else []
    manifest = next((f["content"] for f in files if f.get("path") == "platform.json"), None)
    if not manifest:
        raise HTTPException(422, "Prepara il progetto come piattaforma per creare platform.json.")
    try:
        schema = PlatformSchema.model_validate_json(manifest)
    except ValidationError as exc:
        first = exc.errors(include_input=False)[0]
        raise HTTPException(422, f"platform.json: {'.'.join(map(str, first['loc']))} {first['msg']}") from exc
    runtime_files = [f for f in vibe_attachments.public_files(files) if f["path"] != "platform.json" and not f["path"].endswith(".md")]
    if not any(f["path"] in {"App.tsx", "App.jsx"} for f in runtime_files):
        raise HTTPException(422, "Serve un'app React generata per pubblicare la piattaforma.")
    issues = vibe_gate.unsafe_imports(runtime_files)
    if issues:
        raise HTTPException(422, issues[0].message)
    _platform_rules(runtime_files)
    return schema, runtime_files


async def _check_schema_update(db, platform, schema):
    old_collections = {item["key"]: item for item in platform.schema_json["collections"]}
    new_collections = {item.key: item for item in schema.collections}
    for key, old in old_collections.items():
        new = new_collections.get(key)
        new_fields = {field.key: field.type for field in new.fields} if new else {}
        compatible = new and old["mode"] == new.mode and all(new_fields.get(f["key"]) == f["type"] for f in old["fields"])
        rows = (await db.execute(select(VibePlatformRecord).where(
            VibePlatformRecord.platform_id == platform.id, VibePlatformRecord.collection_key == key,
        ))).scalars()
        for row in rows:
            if not compatible:
                raise HTTPException(409, f"La raccolta {old['label']} contiene dati. Conserva chiavi, tipi e visibilità.")
            try:
                new.validate_values(row.values_json, complete=new.mode == "personal")
                if row.published_json is not None:
                    new.validate_values(row.published_json, complete=True)
            except ValueError as exc:
                raise HTTPException(409, f"La raccolta {old['label']} contiene dati incompatibili: {exc}") from exc


@router.get("/projects/{project_id}")
async def project_platform(project_id: UUID, db: Db, actor: Actor):
    project = await _project(db, actor, project_id)
    platform = (await db.execute(select(VibePlatform).where(VibePlatform.project_id == project_id))).scalar_one_or_none()
    if not platform:
        return None
    # «outdated»: the project code moved on after the last publication, so the live apps still run the old bundle.
    outdated = False
    if project.current_version_id and project.current_version_id != platform.version_id:
        current = await db.get(CodingVersion, project.current_version_id)
        published = await db.get(CodingVersion, platform.version_id) if platform.version_id else None
        try:
            outdated = _publication_input(current) != _publication_input(published)
        except HTTPException:
            outdated = True
    return {**_view(platform, "owner"), "outdated": outdated}


@router.post("/projects/{project_id}/publish")
async def publish(project_id: UUID, db: Db, actor: Actor, body: PlatformPublishInput | None = None):
    project = await _project(db, actor, project_id)
    existing = (await db.execute(select(VibePlatform).where(VibePlatform.project_id == project_id))).scalar_one_or_none()
    session_id = (body.session_id if body else None) or (existing.session_id if existing else None) or project.session_id
    if session_id is None:
        raise HTTPException(422, {"code": "session_required", "message": "Scegli la sessione a cui pubblicare la piattaforma"})
    if not await teacher_can_access_session(db, actor.teacher, session_id):
        raise HTTPException(403, "Sessione non consentita")
    version = await db.get(CodingVersion, project.current_version_id) if project.current_version_id else None
    schema, files = _publication_input(version)
    has_admin = any(f["path"] in {"Admin.tsx", "Admin.jsx"} for f in files)
    version_id = version.id
    await db.commit()
    bundle = await vibe_qa.build_publication(files)
    if not bundle or not bundle.get("ok"):
        reason = bundle.get("reason") if bundle else None
        raise HTTPException(422 if bundle else 503, reason or "Build della piattaforma non disponibile")
    js, css = bundle.get("js"), bundle.get("css", "")
    if not isinstance(js, str) or not js or not isinstance(css, str) or len(js) + len(css) > 8_000_000:
        raise HTTPException(422, "Build della piattaforma troppo grande o non valida")
    admin_bundle = None
    if has_admin:
        built = await vibe_qa.build_publication(files, entry="Admin")
        if not built or not built.get("ok"):
            reason = built.get("reason") if built else None
            raise HTTPException(422 if built else 503, f"Pannello docente (Admin.tsx): {reason or 'build non disponibile'}")
        a_js, a_css = built.get("js"), built.get("css", "")
        if not isinstance(a_js, str) or not a_js or not isinstance(a_css, str) or len(a_js) + len(a_css) > 8_000_000:
            raise HTTPException(422, "Il pannello docente è troppo grande o non valido")
        admin_bundle = {"js": a_js, "css": a_css}
    project = await _project(db, actor, project_id, lock=True)
    if project.current_version_id != version_id:
        raise HTTPException(409, "Il progetto è cambiato durante la build. Ripubblica la versione corrente.")
    await db.refresh(version)
    current_schema, current_files = _publication_input(version)
    if current_schema != schema or current_files != files:
        raise HTTPException(409, "Il progetto è cambiato durante la build. Ripubblica la versione corrente.")
    platform = (await db.execute(select(VibePlatform).where(VibePlatform.project_id == project_id).with_for_update())).scalar_one_or_none()
    if platform:
        await _check_schema_update(db, platform, schema)
        platform.revision += 1
        platform.session_id = session_id
    else:
        platform = VibePlatform(project_id=project.id, tenant_id=project.tenant_id,
                                session_id=session_id, owner_user_id=actor.teacher.id)
        db.add(platform)
    platform.title = project.title
    platform.version_id = version_id
    platform.schema_json = schema.model_dump()
    platform.bundle_json = {"js": js, "css": css}
    platform.admin_bundle_json = admin_bundle
    await db.flush()
    db.add(_event(platform, Access(*_identity(actor), "owner"), "platform.publish"))
    await db.commit()
    return _view(platform, "owner")


@router.get("/{platform_id}/admin")
async def admin(platform_id: UUID, db: Db, actor: Actor):
    platform, access = await _access(db, actor, platform_id, manage=True)
    members = (await db.execute(select(VibePlatformMember).where(VibePlatformMember.platform_id == platform_id)
                                .order_by(VibePlatformMember.label))).scalars()
    return {**_view(platform, access.role), "members": [
        {"key": row.actor_key, "role": row.role, "label": row.label} for row in members
    ]}


@router.put("/{platform_id}/settings")
async def settings(platform_id: UUID, body: PlatformSettings, db: Db, actor: Actor):
    platform, access = await _access(db, actor, platform_id, manage=True, write=True)
    if access.role != "owner":
        raise HTTPException(403, "Impostazioni riservate al creatore")
    platform.active, platform.session_access = body.active, body.session_access
    db.add(_event(platform, access, "platform.settings", details=body.model_dump()))
    await db.commit()
    return _view(platform, access.role)


@router.put("/{platform_id}/members")
async def member(platform_id: UUID, body: PlatformMemberInput, db: Db, actor: Actor):
    platform, access = await _access(db, actor, platform_id, manage=True, write=True)
    if access.role != "owner":
        raise HTTPException(403, "Inviti riservati al creatore")
    user = (await db.execute(select(User).where(
        func.lower(User.email) == body.email.strip().lower(), User.tenant_id == platform.tenant_id,
        User.is_active.is_(True), User.role.in_((UserRole.TEACHER, UserRole.ADMIN)),
    ))).scalar_one_or_none()
    if user is None or user.id == platform.owner_user_id:
        raise HTTPException(404, "Account Golinelli.ai dell'organizzazione non disponibile")
    key, label = _identity(StudentOrTeacher(teacher=user))
    row = await db.get(VibePlatformMember, (platform_id, key))
    if row is None:
        row = VibePlatformMember(platform_id=platform_id, actor_key=key, label=label)
        db.add(row)
    row.role = body.role
    db.add(_event(platform, access, "member.update", object_id=user.id, details={"role": body.role}))
    await db.commit()
    return {"key": key, "role": row.role, "label": row.label}


@router.delete("/{platform_id}/members/{key}", status_code=204)
async def remove_member(platform_id: UUID, key: str, db: Db, actor: Actor):
    platform, access = await _access(db, actor, platform_id, manage=True, write=True)
    if access.role != "owner":
        raise HTTPException(403, "Inviti riservati al creatore")
    row = await db.get(VibePlatformMember, (platform_id, key))
    if row:
        await db.delete(row)
        db.add(_event(platform, access, "member.remove", object_id=UUID(key.removeprefix("user:"))))
        await db.commit()
    return Response(status_code=204)


@router.post("/{platform_id}/launch")
async def launch(platform_id: UUID, request_id: UUID, db: Db, actor: Actor, admin: bool = False):
    platform, access = await _access(db, actor, platform_id, manage=admin)
    if not platform.active and access.role != "owner":
        raise HTTPException(404, "Piattaforma chiusa")
    if admin and not platform.admin_bundle_json:
        raise HTTPException(404, "Questa piattaforma non ha un pannello docente")
    if not admin:
        await db.execute(insert(VibePlatformEvent).values(
            platform_id=platform_id, actor_key=access.key, actor_label=access.label, role=access.role,
            action="platform.open", source="server", revision=platform.revision, request_id=request_id,
        ).on_conflict_do_nothing(constraint="uq_vibe_platform_event_request"))
        await db.commit()
    return {"id": platform.id, "title": platform.title, "role": access.role, "revision": platform.revision,
            "mode": "admin" if admin else "app", "has_admin": bool(platform.admin_bundle_json),
            "bundle": platform.admin_bundle_json if admin else platform.bundle_json,
            **({"admin_path": f"/teacher/vibe-platform/{platform.id}"} if access.role in MANAGERS else {})}


@router.get("/{platform_id}/records/{key}")
async def list_records(platform_id: UUID, key: str, db: Db, actor: Actor, manage: bool = False,
                       offset: int = Query(0, ge=0, le=10000), limit: int = Query(50, ge=1, le=100)):
    platform, access = await _access(db, actor, platform_id, manage=manage)
    collection = _collection(platform, key)
    rows = (await db.execute(_record_scope(platform, collection, access, manage)
        .order_by(VibePlatformRecord.created_at.desc(), VibePlatformRecord.id.desc())
        .offset(offset).limit(limit + 1))).scalars().all()
    db.add(_event(platform, access, "records.read", object_key=key, details={"count": min(len(rows), limit)}))
    await db.commit()
    items = [_record_view(row, collection, access, manage) for row in rows[:limit]]
    if manage and items:
        # Readable author for the teacher panel (author is the technical key «student:<uuid>»).
        keys = {row.actor_key for row in rows[:limit]}
        names = dict((await db.execute(select(VibePlatformEvent.actor_key, func.max(VibePlatformEvent.actor_label))
            .where(VibePlatformEvent.platform_id == platform.id, VibePlatformEvent.actor_key.in_(keys))
            .group_by(VibePlatformEvent.actor_key))).all())
        for item in items:
            item["author_name"] = names.get(item.get("author")) or "—"
    return {"items": items, "has_more": len(rows) > limit}


@router.get("/{platform_id}/state")
async def load_state(platform_id: UUID, key: StateKey, db: Db, actor: Actor, response: Response):
    platform, access = await _access(db, actor, platform_id)
    row = await db.get(VibePlatformState, (platform.id, access.key, key))
    response.headers["Cache-Control"] = "no-store"
    return {"key": key, "value": row.value_json if row else None}


@router.put("/{platform_id}/state")
async def save_state(platform_id: UUID, key: StateKey, body: PlatformStateInput, db: Db, actor: Actor):
    try:
        size = len(json.dumps(body.value, ensure_ascii=False, allow_nan=False).encode("utf-8"))
    except (ValueError, RecursionError) as exc:
        raise HTTPException(422, "Valore di stato non valido") from exc
    if size > 200_000:
        raise HTTPException(413, "Valore di stato troppo grande")
    platform, access = await _access(db, actor, platform_id, write=True)
    state = VibePlatformState
    count, total = (await db.execute(select(func.count(state.key), func.coalesce(func.sum(state.size_bytes), 0)).where(
        state.platform_id == platform.id, state.actor_key == access.key, state.key != key,
    ))).one()
    if count >= 128 or total + size > 1_000_000:
        raise HTTPException(413, "Archivio personale pieno")
    row = await db.get(state, (platform.id, access.key, key))
    if row is None:
        row = state(platform_id=platform.id, actor_key=access.key, key=key)
        db.add(row)
    row.value_json = body.value
    row.size_bytes = size
    db.add(_event(platform, access, "state.save"))
    await db.commit()
    return {"key": key, "value": body.value}


@router.delete("/{platform_id}/state", status_code=204)
async def delete_state(platform_id: UUID, key: StateKey, db: Db, actor: Actor):
    platform, access = await _access(db, actor, platform_id, write=True)
    row = await db.get(VibePlatformState, (platform.id, access.key, key))
    if row is not None:
        await db.delete(row)
        db.add(_event(platform, access, "state.delete"))
        await db.commit()
    return Response(status_code=204)


async def _save_record(platform_id, key, body, db, actor, manage, record_id=None):
    platform, access = await _access(db, actor, platform_id, manage=manage, write=True)
    collection = _collection(platform, key)
    _write_permission(collection, access, manage)
    action = "record.update" if record_id else "record.create"
    previous = await _previous_request(db, platform, access, body.request_id)
    if previous:
        # a retry of a create made with a client-side id arrives as an update of that same id
        same_action = previous.action == action or (record_id and previous.action == "record.create" and previous.object_id == record_id)
        if not same_action or previous.object_key != key or (record_id and previous.object_id != record_id):
            raise HTTPException(409, "Identificativo richiesta già usato")
        row = await _one_record(db, platform_id, key, previous.object_id)
        return _record_view(row, collection, access, manage)
    values = await _validate_values(db, platform, collection, access, body.values, complete=collection.mode == "personal", manage=manage)
    new_id = None
    if record_id and await db.get(VibePlatformRecord, record_id) is None:
        # Generated apps often mint the id client-side (crypto.randomUUID) and save with it: create that record.
        new_id, record_id, action = record_id, None, "record.create"
    if record_id:
        row = await _one_record(db, platform_id, key, record_id)
        if not manage and row.actor_key != access.key:
            raise HTTPException(404, "Record non disponibile")
        row.values_json = values
        row.updated_at = datetime.now(timezone.utc)
    else:
        count = (await db.execute(select(func.count(VibePlatformRecord.id)).where(VibePlatformRecord.platform_id == platform_id))).scalar_one()
        if count >= 10000:
            raise HTTPException(413, "Limite di record della piattaforma raggiunto")
        row = VibePlatformRecord(platform_id=platform_id, collection_key=key, actor_key=access.key, values_json=values,
                                 **({"id": new_id} if new_id else {}))
        db.add(row)
        await db.flush()
    # Content: a new teacher record is live at once (unless created as a draft); editing a live record updates what
    # students see right away; a draft or a withdrawn record stays hidden until publish(coll, id, true).
    live = (not record_id and not body.draft) or (record_id and row.published_json is not None)
    if manage and collection.mode == "content" and live:
        try:
            row.published_json = await _validate_values(db, platform, collection, access, values, complete=True, manage=True)
        except HTTPException:
            pass
    db.add(_event(platform, access, action, object_key=key, object_id=row.id, request_id=body.request_id))
    await db.commit()
    await db.refresh(row)  # server-side updated_at: reading it lazily after commit fails in async
    return _record_view(row, collection, access, manage)


@router.post("/{platform_id}/records/{key}")
async def create_record(platform_id: UUID, key: str, body: PlatformRecordInput, db: Db, actor: Actor, manage: bool = False):
    return await _save_record(platform_id, key, body, db, actor, manage)


@router.put("/{platform_id}/records/{key}/{record_id}")
async def update_record(platform_id: UUID, key: str, record_id: UUID, body: PlatformRecordInput, db: Db, actor: Actor, manage: bool = False):
    return await _save_record(platform_id, key, body, db, actor, manage, record_id)


@router.put("/{platform_id}/records/{key}/{record_id}/publication")
async def publish_record(platform_id: UUID, key: str, record_id: UUID, db: Db, actor: Actor, visible: bool):
    platform, access = await _access(db, actor, platform_id, manage=True, write=True)
    collection = _collection(platform, key)
    _write_permission(collection, access, True)
    if collection.mode == "personal":
        raise HTTPException(422, "I record personali sono privati")
    row = await _one_record(db, platform_id, key, record_id)
    values = row.values_json
    row.published_json = await _validate_values(db, platform, collection, access, values, complete=True, manage=True) if visible else None
    row.updated_at = datetime.now(timezone.utc)
    db.add(_event(platform, access, "record.publish" if visible else "record.unpublish", object_key=key, object_id=row.id))
    await db.commit()
    return _record_view(row, collection, access, True)


@router.delete("/{platform_id}/records/{key}/{record_id}", status_code=204)
async def delete_record(platform_id: UUID, key: str, record_id: UUID, db: Db, actor: Actor, manage: bool = False):
    platform, access = await _access(db, actor, platform_id, manage=manage, write=True)
    collection = _collection(platform, key)
    _write_permission(collection, access, manage)
    row = await _one_record(db, platform_id, key, record_id)
    if not manage and (row.actor_key != access.key or row.published_json is not None):
        raise HTTPException(404, "Record non disponibile")
    db.add(_event(platform, access, "record.delete", object_key=key, object_id=row.id))
    await db.delete(row)
    await db.commit()
    return Response(status_code=204)


@router.post("/{platform_id}/events", status_code=204)
async def report_event(platform_id: UUID, body: PlatformEventInput, db: Db, actor: Actor):
    platform, access = await _access(db, actor, platform_id)
    if body.action not in platform.schema_json["events"]:
        raise HTTPException(422, "Evento non previsto per questa piattaforma")
    event = _event(platform, access, body.action, source="app", request_id=body.request_id,
                   details={"item": body.item, "value": body.value})
    await db.execute(insert(VibePlatformEvent).values(
        platform_id=platform.id, actor_key=access.key, actor_label=access.label, role=event.role,
        action=event.action, source=event.source, request_id=event.request_id, details_json=event.details_json,
        revision=event.revision,
    ).on_conflict_do_nothing(constraint="uq_vibe_platform_event_request"))
    await db.commit()
    return Response(status_code=204)


@router.get("/{platform_id}/events")
async def events(platform_id: UUID, db: Db, actor: Actor, person: str | None = Query(None, max_length=48),
                 action: str | None = Query(None, max_length=64), offset: int = Query(0, ge=0),
                 limit: int = Query(50, ge=1, le=100)):
    await _access(db, actor, platform_id, manage=True)
    stmt = select(VibePlatformEvent).where(VibePlatformEvent.platform_id == platform_id)
    if person:
        stmt = stmt.where(VibePlatformEvent.actor_key == person)
    if action:
        stmt = stmt.where(VibePlatformEvent.action == action)
    rows = (await db.execute(stmt.order_by(VibePlatformEvent.created_at.desc(), VibePlatformEvent.id.desc())
                            .offset(offset).limit(limit + 1))).scalars().all()
    return {"items": [{"id": row.id, "actor": row.actor_key, "name": row.actor_label, "role": row.role, "action": row.action,
                       "source": row.source, "object_key": row.object_key, "object_id": row.object_id,
                       "details": row.details_json, "revision": row.revision, "at": row.created_at}
                      for row in rows[:limit]], "has_more": len(rows) > limit}


@router.get("/{platform_id}/activity")
async def activity(platform_id: UUID, db: Db, actor: Actor):
    platform, _ = await _access(db, actor, platform_id, manage=True)
    event = VibePlatformEvent
    grouped = (await db.execute(select(event.actor_key, func.max(event.actor_label),
        func.count().filter(event.action == "platform.open"), func.count(), func.max(event.created_at))
        .where(event.platform_id == platform_id).group_by(event.actor_key))).all()
    people = {key: {"key": key, "name": name, "opens": opens, "events": total, "last_at": last}
              for key, name, opens, total, last in grouped}
    if platform.session_access:
        students = (await db.execute(select(SessionStudent.id, SessionStudent.nickname).where(
            SessionStudent.session_id == platform.session_id, SessionStudent.tenant_id == platform.tenant_id,
        ))).all()
        for student_id, name in students:
            key = f"student:{student_id}"
            people.setdefault(key, {"key": key, "name": name, "opens": 0, "events": 0, "last_at": None})["name"] = name
    return sorted(people.values(), key=lambda person: person["name"].casefold())


def _storage_key(platform, asset):
    return f"vibe-platforms/{platform.tenant_id}/{platform.id}/{asset.id}"


def _asset_view(asset):
    return {"id": asset.id, "name": asset.name, "media_type": asset.media_type, "size_bytes": asset.size_bytes}


def _inspect_asset(data: bytes, name: str):
    if data.startswith(b"%PDF-"):
        return data, "application/pdf"
    try:
        with Image.open(io.BytesIO(data)) as image:
            format = image.format
            if format not in {"JPEG", "PNG", "WEBP"} or image.width * image.height > 16_000_000:
                raise ValueError("Immagine troppo grande o non supportata")
            output = io.BytesIO()
            image.convert("RGB" if format == "JPEG" else "RGBA").save(output, format=format)
            normalized = output.getvalue()
        if len(normalized) > MAX_ASSET_BYTES:
            raise ValueError("Il file elaborato supera 10 MB")
        return normalized, f"image/{format.lower()}"
    except OSError:
        if name.lower().endswith((".txt", ".csv")):
            try:
                data.decode("utf-8")
                if b"\x00" not in data:
                    return data, "text/plain"
            except UnicodeDecodeError:
                pass
        raise ValueError("Formato supportato: PNG, JPEG, WebP, PDF e testo UTF-8") from None


@router.get("/{platform_id}/assets")
async def assets(platform_id: UUID, db: Db, actor: Actor):
    await _access(db, actor, platform_id, manage=True)
    rows = (await db.execute(select(VibePlatformAsset).where(VibePlatformAsset.platform_id == platform_id)
                            .order_by(VibePlatformAsset.name, VibePlatformAsset.id).limit(1000))).scalars()
    return [_asset_view(row) for row in rows]


@router.post("/{platform_id}/assets")
async def upload(platform_id: UUID, db: Db, actor: Actor, file: UploadFile = File(...), collection: str | None = None):
    manage = collection is None
    platform, access = await _access(db, actor, platform_id, manage=manage)
    if manage:
        if access.role not in EDITORS:
            raise HTTPException(403, "Caricamento non consentito")
    else:
        definition = _collection(platform, collection)
        _write_permission(definition, access, False)
        if not any(field.type in {"file", "image"} for field in definition.fields):
            raise HTTPException(422, "La raccolta non accetta allegati")
    data = await file.read(MAX_ASSET_BYTES + 1)
    if not data or len(data) > MAX_ASSET_BYTES:
        raise HTTPException(413, "Scegli un file non vuoto fino a 10 MB")
    name = re.sub(r"[\x00-\x1f\x7f]+", "", vibe_attachments.clean_name(file.filename or "")) or "allegato"
    try:
        data, media_type = await asyncio.to_thread(_inspect_asset, data, name)
    except (ValueError, Image.DecompressionBombError) as exc:
        raise HTTPException(422, str(exc)) from exc
    platform, access = await _access(db, actor, platform_id, manage=manage, write=True)
    if (manage and access.role not in EDITORS) or (not manage and access.role != "participant"):
        raise HTTPException(403, "Caricamento non consentito")
    count, size = (await db.execute(select(func.count(VibePlatformAsset.id), func.coalesce(func.sum(VibePlatformAsset.size_bytes), 0))
                                   .where(VibePlatformAsset.platform_id == platform_id))).one()
    if size + len(data) > MAX_ASSET_TOTAL or count >= 1000:
        raise HTTPException(413, "Archivio della piattaforma pieno")
    asset = VibePlatformAsset(platform_id=platform_id, actor_key=access.key, name=name, media_type=media_type, size_bytes=len(data))
    db.add(asset)
    await db.flush()
    key = _storage_key(platform, asset)
    await asyncio.to_thread(storage_service.upload_file, key, data, media_type)
    try:
        db.add(_event(platform, access, "asset.upload", object_key=collection, object_id=asset.id))
        await db.commit()
    except Exception:
        await asyncio.to_thread(storage_service.delete_file, key)
        raise
    return _asset_view(asset)


async def _asset_visible(db, platform, access, asset):
    if asset.actor_key == access.key:
        return True
    for item in platform.schema_json["collections"]:
        collection = PlatformCollection.model_validate(item)
        for field in collection.fields:
            if field.type not in {"file", "image"}:
                continue
            match = {field.key: str(asset.id)}
            own = VibePlatformRecord.actor_key == access.key
            published = VibePlatformRecord.published_json.contains(match)
            private = own & VibePlatformRecord.values_json.contains(match)
            allowed = published if collection.mode == "content" else private
            if collection.mode == "community":
                allowed = or_(private, published & ~own)
            query = _record_scope(platform, collection, access, False).where(allowed)
            if (await db.execute(query.with_only_columns(VibePlatformRecord.id).limit(1))).scalar_one_or_none():
                return True
    return False


@router.get("/{platform_id}/assets/{asset_id}/file")
async def asset_file(platform_id: UUID, asset_id: UUID, db: Db, actor: Actor, manage: bool = False):
    platform, access = await _access(db, actor, platform_id, manage=manage)
    asset = await db.get(VibePlatformAsset, asset_id)
    if asset is None or asset.platform_id != platform_id or (not manage and not await _asset_visible(db, platform, access, asset)):
        raise HTTPException(404, "File non disponibile")
    data = await asyncio.to_thread(storage_service.download_file, _storage_key(platform, asset))
    db.add(_event(platform, access, "asset.open", object_id=asset.id))
    await db.commit()
    return Response(data, media_type=asset.media_type, headers={
        "Content-Disposition": "attachment", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    })
