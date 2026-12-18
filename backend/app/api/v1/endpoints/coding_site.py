"""Persistence for ordinary (static) Vibe Lab pages: data, demo accounts and uploaded files.

The same handlers serve two places:

* the editor preview — `/coding/projects/{project_id}/...`, signed-in owner;
* the published page — `/coding/public/{publication_slug}/site/...`, anyone with the link (QR, class).

Every visitor gets their own *scope*, so a prototype remembers what each person did:
'' = owner workspace (editor preview, and the owner when opening the published link), 'student:<id>' / 'teacher:<id>' =
signed-in platform user, 'guest:<hash>' = anonymous device (random token kept by the host page), 'account:<id>' = demo
account registered inside the page with GolinelliAI.auth (wins over the others while logged in, on any device).
"""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import re
import time
from collections import defaultdict, deque
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Annotated, Any, Optional
from uuid import UUID

from fastapi import APIRouter, Cookie, Depends, File, Header, HTTPException, Request, Response, UploadFile
from fastapi.security import HTTPAuthorizationCredentials
from PIL import Image
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import StudentOrTeacher, get_student_or_teacher, security
from app.api.v1.endpoints.coding import (
    PROJECT_DATA_MAX_KEY_BYTES,
    PROJECT_DATA_MAX_KEYS,
    PROJECT_DATA_MAX_TOTAL_BYTES,
    SHARED_MAX_LIST_ITEMS,
    _get_accessible_project,
    _get_fork_metadata,
    _json_size_bytes,
    _shared_key,
    _shared_row,
    _write_shared,
)
from app.api.v1.endpoints.vibe_platform import _inspect_asset
from app.core.config import settings
from app.core.database import get_db
from app.core.security import create_access_token, decode_token, hash_password_async, verify_password_async
from app.models.coding import CodingProject, CodingProjectData, CodingPublication, CodingSiteAccount, CodingSiteFile
from app.services import vibe_attachments
from app.services.storage_service import storage_service

router = APIRouter()
public_files_router = APIRouter()

Db = Annotated[AsyncSession, Depends(get_db)]

SITE_MAX_PROJECT_BYTES = 25_000_000          # every scope together: a public link must not fill the database
SITE_MAX_ACCOUNTS = 300
SITE_FILE_MAX_BYTES = 8 * 1024 * 1024
SITE_FILES_MAX_BYTES = 60 * 1024 * 1024       # per project
SITE_FILES_MAX_COUNT = 400
SITE_FILES_PER_SCOPE = 60
ACCOUNT_TOKEN_DAYS = 60
_GUEST_TOKEN = re.compile(r"[A-Za-z0-9_-]{16,80}")
_USERNAME = re.compile(r"[^\s]{2,80}")


# ─── Rate limits (per worker, per client): enough for a real page, not for a script ─────────────────

_HITS: dict[tuple[str, str], deque] = defaultdict(deque)
_LIMITS = {"write": (600, 600), "auth": (30, 600), "upload": (60, 3600)}  # bucket → (max hits, window seconds)


def _client_key(request: Request) -> str:
    forwarded = (request.headers.get("x-forwarded-for") or "").split(",")[0].strip()
    host = forwarded or (request.client.host if request.client else "unknown")
    return hashlib.sha256(host.encode()).hexdigest()[:16]


def _rate(request: Request, bucket: str) -> None:
    limit, window = _LIMITS[bucket]
    hits = _HITS[(bucket, _client_key(request))]
    now = time.monotonic()
    while hits and now - hits[0] > window:
        hits.popleft()
    if len(hits) >= limit:
        raise HTTPException(429, "Troppe richieste da questo dispositivo: riprova tra qualche minuto.")
    hits.append(now)


# ─── Who is visiting ────────────────────────────────────────────────────────────────────────────

@dataclass
class SiteCtx:
    project: CodingProject
    scope: str
    name: str
    role: str                     # owner | student | teacher | guest | account
    account: CodingSiteAccount | None
    public: bool


async def _account_from(db: AsyncSession, project: CodingProject, token: str | None) -> CodingSiteAccount | None:
    if not token:
        return None
    payload = decode_token(token)
    if not payload or payload.get("type") != "site_account" or payload.get("pid") != str(project.id):
        return None
    try:
        account = await db.get(CodingSiteAccount, UUID(str(payload.get("sub"))))
    except (ValueError, TypeError):
        return None
    return account if account and account.project_id == project.id else None


def _guest_scope(token: str | None) -> str | None:
    if not token or not _GUEST_TOKEN.fullmatch(token):
        return None
    return "guest:" + hashlib.sha256(token.encode()).hexdigest()[:32]


async def _optional_actor(
    db: Db,
    credentials: Annotated[Optional[HTTPAuthorizationCredentials], Depends(security)] = None,
    student_token: Annotated[Optional[str], Header()] = None,
    access_token: Annotated[Optional[str], Cookie()] = None,
) -> StudentOrTeacher | None:
    if not (credentials or student_token or access_token):
        return None
    try:
        return await get_student_or_teacher(db, credentials, student_token, access_token)
    except HTTPException:
        return None  # an expired login on a public page just makes the visitor a guest


def _is_owner(project: CodingProject, actor: StudentOrTeacher) -> bool:
    if actor.is_student:
        return project.owner_student_id == actor.student.id
    return project.owner_user_id == actor.teacher.id


def _actor_name(actor: StudentOrTeacher) -> str:
    if actor.is_student:
        return actor.student.nickname or "Studente"
    teacher = actor.teacher
    return " ".join(p for p in (getattr(teacher, "first_name", None), getattr(teacher, "last_name", None)) if p) or "Docente"


def _with_account(ctx: SiteCtx, account: CodingSiteAccount | None) -> SiteCtx:
    if account is None:
        return ctx
    ctx.account = account
    ctx.scope = f"account:{account.id}"
    ctx.name = account.display_name or account.username
    ctx.role = "account"
    return ctx


async def editor_ctx(
    project_id: UUID,
    db: Db,
    actor: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)],
    x_site_account: Annotated[Optional[str], Header()] = None,
) -> SiteCtx:
    project = await _get_accessible_project(db, actor, project_id)
    ctx = SiteCtx(project, "", _actor_name(actor), "owner", None, False)
    return _with_account(ctx, await _account_from(db, project, x_site_account))


async def _published_project(db: AsyncSession, publication_slug: str) -> CodingProject:
    project = (await db.execute(
        select(CodingProject)
        .join(CodingPublication, CodingPublication.project_id == CodingProject.id)
        .where(CodingPublication.publication_slug == publication_slug, CodingPublication.status == "published")
        .limit(1)
    )).scalar_one_or_none()
    if project is None:
        raise HTTPException(404, "Pagina pubblicata non trovata")
    return project


async def public_ctx(
    publication_slug: str,
    db: Db,
    actor: Annotated[StudentOrTeacher | None, Depends(_optional_actor)],
    x_site_guest: Annotated[Optional[str], Header()] = None,
    x_site_account: Annotated[Optional[str], Header()] = None,
) -> SiteCtx:
    project = await _published_project(db, publication_slug)
    if actor is not None and _is_owner(project, actor):
        ctx = SiteCtx(project, "", _actor_name(actor), "owner", None, True)
    elif actor is not None:
        kind = "student" if actor.is_student else "teacher"
        ident = actor.student.id if actor.is_student else actor.teacher.id
        ctx = SiteCtx(project, f"{kind}:{ident}", _actor_name(actor), kind, None, True)
    else:
        scope = _guest_scope(x_site_guest)
        if scope is None:
            raise HTTPException(400, "Ricarica la pagina per salvare i dati.")
        ctx = SiteCtx(project, scope, "Ospite", "guest", None, True)
    return _with_account(ctx, await _account_from(db, project, x_site_account))


Ctx = Annotated[SiteCtx, Depends(editor_ctx)]
PublicCtx = Annotated[SiteCtx, Depends(public_ctx)]


# ─── Data (saveData / loadData / deleteData) ─────────────────────────────────────────────────────

class DataPut(BaseModel):
    value: Any = None


def _data_view(key: str, row: CodingProjectData | None) -> dict:
    return {"key": key, "value": row.value_json if row else None, "updated_at": row.updated_at.isoformat() if row and row.updated_at else None}


def _valid_key(key: str) -> str:
    key = key.strip()
    if not key or len(key) > 150:
        raise HTTPException(400, "Chiave dati non valida")
    return key


async def _data_row(db: AsyncSession, ctx: SiteCtx, key: str) -> CodingProjectData | None:
    return (await db.execute(select(CodingProjectData).where(
        CodingProjectData.project_id == ctx.project.id, CodingProjectData.scope == ctx.scope, CodingProjectData.key == key,
    ))).scalar_one_or_none()


async def _list_data(ctx: SiteCtx, db: AsyncSession) -> dict:
    rows = list((await db.execute(select(CodingProjectData).where(
        CodingProjectData.project_id == ctx.project.id, CodingProjectData.scope == ctx.scope,
        ~CodingProjectData.key.startswith("shared:"),
    ))).scalars())
    return {"items": [_data_view(r.key, r) for r in rows], "total_size_bytes": sum(r.size_bytes for r in rows),
            "max_size_bytes": PROJECT_DATA_MAX_TOTAL_BYTES}


async def _get_data(key: str, ctx: SiteCtx, db: AsyncSession) -> dict:
    key = _valid_key(key)
    return _data_view(key, await _data_row(db, ctx, key))


async def _put_data(key: str, body: DataPut, ctx: SiteCtx, db: AsyncSession) -> dict:
    key = _valid_key(key)
    if ctx.scope == "" and key.startswith("shared:"):
        raise HTTPException(400, "Chiave riservata")
    size = _json_size_bytes(body.value)
    if size > PROJECT_DATA_MAX_KEY_BYTES:
        raise HTTPException(413, "Dato troppo grande (massimo 200 KB per chiave): salva le immagini con GolinelliAI.files.upload")
    row = await _data_row(db, ctx, key)
    count, used = (await db.execute(
        select(func.count(CodingProjectData.id), func.coalesce(func.sum(CodingProjectData.size_bytes), 0))
        .where(CodingProjectData.project_id == ctx.project.id, CodingProjectData.scope == ctx.scope, CodingProjectData.key != key)
    )).one()
    if row is None and count >= PROJECT_DATA_MAX_KEYS:
        raise HTTPException(413, "Troppe chiavi salvate per questo utente")
    if used + size > PROJECT_DATA_MAX_TOTAL_BYTES:
        raise HTTPException(413, "Spazio dati di questo utente esaurito (2 MB)")
    if ctx.public:
        total = (await db.execute(select(func.coalesce(func.sum(CodingProjectData.size_bytes), 0))
                                  .where(CodingProjectData.project_id == ctx.project.id))).scalar_one()
        if total - (row.size_bytes if row else 0) + size > SITE_MAX_PROJECT_BYTES:
            raise HTTPException(413, "Spazio dati della pagina esaurito: chiedi all'autore di azzerare i dati demo")
    if row is None:
        row = CodingProjectData(project_id=ctx.project.id, scope=ctx.scope, key=key, value_json=body.value, size_bytes=size)
        db.add(row)
    else:
        row.value_json = body.value
        row.size_bytes = size
        row.updated_at = func.now()
    try:
        await db.commit()
    except IntegrityError:  # two tabs created the same key at once: the other write won, retry as an update
        await db.rollback()
        await db.refresh(ctx.project)  # the rollback expired it
        row = await _data_row(db, ctx, key)
        if row is None:
            raise HTTPException(409, "Salvataggio in conflitto: riprova") from None
        row.value_json = body.value
        row.size_bytes = size
        await db.commit()
    await db.refresh(row)
    return _data_view(key, row)


async def _delete_data(key: str, ctx: SiteCtx, db: AsyncSession) -> None:
    row = await _data_row(db, ctx, _valid_key(key))
    if row is not None:
        await db.delete(row)
        await db.commit()


# ─── Demo accounts (GolinelliAI.auth) ────────────────────────────────────────────────────────────

class RegisterBody(BaseModel):
    username: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=1, max_length=200)
    name: str | None = Field(default=None, max_length=120)
    profile: dict | None = None


class LoginBody(BaseModel):
    username: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=1, max_length=200)


class ProfileBody(BaseModel):
    name: str | None = Field(default=None, max_length=120)
    profile: dict | None = None


def _clean_username(raw: str) -> str:
    username = raw.strip().lower()
    if not _USERNAME.fullmatch(username):
        raise HTTPException(422, "Nome utente: da 2 a 80 caratteri, senza spazi")
    return username


def _clean_profile(profile: dict | None) -> dict:
    profile = profile or {}
    if _json_size_bytes(profile) > 20_000:
        raise HTTPException(413, "Profilo troppo grande (massimo 20 KB): salva il resto con saveData")
    return profile


def _account_view(account: CodingSiteAccount) -> dict:
    return {"id": str(account.id), "username": account.username, "name": account.display_name or account.username,
            "profile": account.profile_json or {}, "created_at": account.created_at.isoformat() if account.created_at else None}


def _session(account: CodingSiteAccount) -> dict:
    token = create_access_token(str(account.id), token_type="site_account", expires_delta=timedelta(days=ACCOUNT_TOKEN_DAYS),
                                extra_claims={"pid": str(account.project_id)})
    return {"user": _account_view(account), "token": token}


async def _register(body: RegisterBody, ctx: SiteCtx, db: AsyncSession) -> dict:
    username = _clean_username(body.username)
    if len(body.password) < 4:
        raise HTTPException(422, "La password deve avere almeno 4 caratteri")
    count = (await db.execute(select(func.count(CodingSiteAccount.id)).where(CodingSiteAccount.project_id == ctx.project.id))).scalar_one()
    if count >= SITE_MAX_ACCOUNTS:
        raise HTTPException(413, "Numero massimo di account demo raggiunto")
    account = CodingSiteAccount(project_id=ctx.project.id, username=username, display_name=(body.name or "").strip()[:120],
                                password_hash=await hash_password_async(body.password), profile_json=_clean_profile(body.profile),
                                last_login_at=datetime.now(timezone.utc))
    db.add(account)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(409, "Nome utente già registrato: scegline un altro o accedi") from None
    await db.refresh(account)
    return _session(account)


async def _login(body: LoginBody, ctx: SiteCtx, db: AsyncSession) -> dict:
    username = body.username.strip().lower()
    account = (await db.execute(select(CodingSiteAccount).where(
        CodingSiteAccount.project_id == ctx.project.id, CodingSiteAccount.username == username,
    ))).scalar_one_or_none()
    if account is None or not await verify_password_async(body.password, account.password_hash):
        raise HTTPException(401, "Nome utente o password non corretti")
    account.last_login_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(account)
    return _session(account)


def _current(ctx: SiteCtx) -> dict:
    return {"user": _account_view(ctx.account) if ctx.account else None}


async def _update_profile(body: ProfileBody, ctx: SiteCtx, db: AsyncSession) -> dict:
    if ctx.account is None:
        raise HTTPException(400, "Nessun utente collegato: chiama prima auth.login")
    if body.name is not None:
        ctx.account.display_name = body.name.strip()[:120]
    if body.profile is not None:
        ctx.account.profile_json = _clean_profile({**(ctx.account.profile_json or {}), **body.profile})
    await db.commit()
    await db.refresh(ctx.account)
    return {"user": _account_view(ctx.account)}


def _me(ctx: SiteCtx) -> dict:
    key = ctx.scope.split(":", 1)[0] + ":" + hashlib.sha256(ctx.scope.encode()).hexdigest()[:12] if ctx.scope else "owner"
    return {"name": ctx.name, "role": ctx.role, "key": key, "account": _account_view(ctx.account) if ctx.account else None}


# ─── Files (GolinelliAI.files) ───────────────────────────────────────────────────────────────────

def _file_sig(file_id: UUID) -> str:
    return hmac.new(settings.SECRET_KEY.encode(), f"coding-site-file:{file_id}".encode(), hashlib.sha256).hexdigest()[:32]


def _file_key(project: CodingProject, file_id: UUID) -> str:
    return f"coding-sites/{project.tenant_id}/{project.id}/{file_id}"


def _file_view(row: CodingSiteFile) -> dict:
    # Signed, unguessable URL: works in <img src> inside the sandboxed page, where no login header can be sent.
    return {"id": str(row.id), "name": row.name, "media_type": row.media_type, "size_bytes": row.size_bytes,
            "url": f"/api/v1/coding/site-files/{row.id}/{_file_sig(row.id)}",
            "created_at": row.created_at.isoformat() if row.created_at else None}


async def _upload(file: UploadFile, ctx: SiteCtx, db: AsyncSession) -> dict:
    data = await file.read(SITE_FILE_MAX_BYTES + 1)
    if not data or len(data) > SITE_FILE_MAX_BYTES:
        raise HTTPException(413, "Scegli un file non vuoto fino a 8 MB")
    name = re.sub(r"[\x00-\x1f\x7f]+", "", vibe_attachments.clean_name(file.filename or "")) or "file"
    try:
        data, media_type = await asyncio.to_thread(_inspect_asset, data, name)
    except (ValueError, Image.DecompressionBombError) as exc:
        raise HTTPException(422, str(exc)) from exc
    count, used = (await db.execute(select(func.count(CodingSiteFile.id), func.coalesce(func.sum(CodingSiteFile.size_bytes), 0))
                                    .where(CodingSiteFile.project_id == ctx.project.id))).one()
    if count >= SITE_FILES_MAX_COUNT or used + len(data) > SITE_FILES_MAX_BYTES:
        raise HTTPException(413, "Archivio file della pagina pieno: chiedi all'autore di azzerare i dati demo")
    mine = (await db.execute(select(func.count(CodingSiteFile.id)).where(
        CodingSiteFile.project_id == ctx.project.id, CodingSiteFile.scope == ctx.scope))).scalar_one()
    if mine >= SITE_FILES_PER_SCOPE:
        raise HTTPException(413, "Hai caricato troppi file: eliminane qualcuno")
    row = CodingSiteFile(project_id=ctx.project.id, scope=ctx.scope, name=name[:255], media_type=media_type, size_bytes=len(data))
    db.add(row)
    await db.flush()
    key = _file_key(ctx.project, row.id)
    await asyncio.to_thread(storage_service.upload_file, key, data, media_type)
    try:
        await db.commit()
    except Exception:
        await asyncio.to_thread(storage_service.delete_file, key)
        raise
    await db.refresh(row)
    return _file_view(row)


async def _list_files(ctx: SiteCtx, db: AsyncSession) -> list[dict]:
    rows = (await db.execute(select(CodingSiteFile).where(
        CodingSiteFile.project_id == ctx.project.id, CodingSiteFile.scope == ctx.scope,
    ).order_by(CodingSiteFile.created_at))).scalars()
    return [_file_view(row) for row in rows]


async def _remove_file(file_id: UUID, ctx: SiteCtx, db: AsyncSession) -> None:
    row = await db.get(CodingSiteFile, file_id)
    if row is None or row.project_id != ctx.project.id or row.scope != ctx.scope:
        return
    await db.delete(row)
    await db.commit()
    await asyncio.to_thread(storage_service.delete_file, _file_key(ctx.project, file_id))


@public_files_router.get("/site-files/{file_id}/{sig}")
async def site_file(file_id: UUID, sig: str, db: Db):
    if not hmac.compare_digest(sig, _file_sig(file_id)):
        raise HTTPException(404, "File non disponibile")
    row = await db.get(CodingSiteFile, file_id)
    project = await db.get(CodingProject, row.project_id) if row else None
    if row is None or project is None:
        raise HTTPException(404, "File non disponibile")
    try:
        data = await asyncio.to_thread(storage_service.download_file, _file_key(project, row.id))
    except Exception:
        raise HTTPException(404, "File non disponibile") from None
    inline = row.media_type.startswith("image/") or row.media_type == "application/pdf"
    return Response(data, media_type=row.media_type, headers={
        "Content-Disposition": ("inline" if inline else "attachment"),
        "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "cross-origin", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    })


# ─── Routes: editor preview ──────────────────────────────────────────────────────────────────────

@router.get("/projects/{project_id}/data")
async def editor_list_data(ctx: Ctx, db: Db):
    return await _list_data(ctx, db)


@router.get("/projects/{project_id}/data/{key}")
async def editor_get_data(key: str, ctx: Ctx, db: Db):
    return await _get_data(key, ctx, db)


@router.put("/projects/{project_id}/data/{key}")
async def editor_put_data(key: str, body: DataPut, ctx: Ctx, db: Db):
    return await _put_data(key, body, ctx, db)


@router.delete("/projects/{project_id}/data/{key}", status_code=204)
async def editor_delete_data(key: str, ctx: Ctx, db: Db):
    await _delete_data(key, ctx, db)


@router.post("/projects/{project_id}/site/auth/register")
async def editor_register(body: RegisterBody, ctx: Ctx, db: Db):
    return await _register(body, ctx, db)


@router.post("/projects/{project_id}/site/auth/login")
async def editor_login(body: LoginBody, ctx: Ctx, db: Db):
    return await _login(body, ctx, db)


@router.get("/projects/{project_id}/site/auth/current")
async def editor_current(ctx: Ctx):
    return _current(ctx)


@router.patch("/projects/{project_id}/site/auth/profile")
async def editor_profile(body: ProfileBody, ctx: Ctx, db: Db):
    return await _update_profile(body, ctx, db)


@router.get("/projects/{project_id}/site/files")
async def editor_list_files(ctx: Ctx, db: Db):
    return await _list_files(ctx, db)


@router.post("/projects/{project_id}/site/files")
async def editor_upload(ctx: Ctx, db: Db, file: UploadFile = File(...)):
    return await _upload(file, ctx, db)


@router.delete("/projects/{project_id}/site/files/{file_id}", status_code=204)
async def editor_remove_file(file_id: UUID, ctx: Ctx, db: Db):
    await _remove_file(file_id, ctx, db)


# ─── Routes: published page (/students/{slug}) ───────────────────────────────────────────────────

P = "/public/{publication_slug}/site"


@router.get(P + "/me")
async def public_me(ctx: PublicCtx):
    return _me(ctx)


@router.get(P + "/data/{key}")
async def public_get_data(key: str, ctx: PublicCtx, db: Db):
    return await _get_data(key, ctx, db)


@router.put(P + "/data/{key}")
async def public_put_data(key: str, body: DataPut, request: Request, ctx: PublicCtx, db: Db):
    _rate(request, "write")
    return await _put_data(key, body, ctx, db)


@router.delete(P + "/data/{key}", status_code=204)
async def public_delete_data(key: str, request: Request, ctx: PublicCtx, db: Db):
    _rate(request, "write")
    await _delete_data(key, ctx, db)


async def _shared_root(db: AsyncSession, project: CodingProject) -> CodingProject:
    source_id = (await _get_fork_metadata(db, project)).get("source_project_id")
    if source_id:
        source = await db.get(CodingProject, UUID(str(source_id)))
        if source and source.session_id == project.session_id:
            return source
    return project


@router.get(P + "/shared/{key}")
async def public_get_shared(key: str, ctx: PublicCtx, db: Db):
    root = await _shared_root(db, ctx.project)
    row = await _shared_row(db, root.id, _shared_key(key))
    return {"key": key, "value": row.value_json if row else None, "updated_at": row.updated_at.isoformat() if row else None}


@router.put(P + "/shared/{key}")
async def public_put_shared(key: str, body: DataPut, request: Request, ctx: PublicCtx, db: Db):
    _rate(request, "write")
    root = await _shared_root(db, ctx.project)
    row = await _write_shared(db, root, _shared_key(key), body.value)
    return {"key": key, "value": row.value_json, "updated_at": row.updated_at.isoformat()}


@router.post(P + "/shared/{key}/append")
async def public_append_shared(key: str, body: DataPut, request: Request, ctx: PublicCtx, db: Db):
    _rate(request, "write")
    root = await _shared_root(db, ctx.project)
    full_key = _shared_key(key)
    row = (await db.execute(select(CodingProjectData).where(
        CodingProjectData.project_id == root.id, CodingProjectData.scope == "", CodingProjectData.key == full_key,
    ).with_for_update())).scalar_one_or_none()
    current = row.value_json if row and isinstance(row.value_json, list) else []
    item = body.value
    if isinstance(item, dict):
        item = {**item, "_by": ctx.name, "_at": time.time()}
    row = await _write_shared(db, root, full_key, (current + [item])[-SHARED_MAX_LIST_ITEMS:])
    return {"key": key, "value": row.value_json, "updated_at": row.updated_at.isoformat()}


@router.post(P + "/auth/register")
async def public_register(body: RegisterBody, request: Request, ctx: PublicCtx, db: Db):
    _rate(request, "auth")
    return await _register(body, ctx, db)


@router.post(P + "/auth/login")
async def public_login(body: LoginBody, request: Request, ctx: PublicCtx, db: Db):
    _rate(request, "auth")
    return await _login(body, ctx, db)


@router.get(P + "/auth/current")
async def public_current(ctx: PublicCtx):
    return _current(ctx)


@router.patch(P + "/auth/profile")
async def public_profile(body: ProfileBody, request: Request, ctx: PublicCtx, db: Db):
    _rate(request, "write")
    return await _update_profile(body, ctx, db)


@router.get(P + "/files")
async def public_list_files(ctx: PublicCtx, db: Db):
    return await _list_files(ctx, db)


@router.post(P + "/files")
async def public_upload(request: Request, ctx: PublicCtx, db: Db, file: UploadFile = File(...)):
    _rate(request, "upload")
    return await _upload(file, ctx, db)


@router.delete(P + "/files/{file_id}", status_code=204)
async def public_remove_file(file_id: UUID, request: Request, ctx: PublicCtx, db: Db):
    _rate(request, "write")
    await _remove_file(file_id, ctx, db)


# ─── Owner: demo data management ─────────────────────────────────────────────────────────────────

def _scope_label(scope: str) -> str:
    kind = scope.split(":", 1)[0] if scope else "owner"
    return {"owner": "Tu (anteprima)", "student": "Studente", "teacher": "Docente", "guest": "Ospite", "account": "Account demo"}.get(kind, kind)


@router.get("/projects/{project_id}/site-admin")
async def site_admin(project_id: UUID, db: Db, actor: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)]):
    project = await _get_accessible_project(db, actor, project_id)
    accounts = list((await db.execute(select(CodingSiteAccount).where(CodingSiteAccount.project_id == project.id)
                                      .order_by(CodingSiteAccount.created_at.desc()))).scalars())
    data = (await db.execute(
        select(CodingProjectData.scope, func.count(CodingProjectData.id), func.coalesce(func.sum(CodingProjectData.size_bytes), 0))
        .where(CodingProjectData.project_id == project.id, ~CodingProjectData.key.startswith("shared:"))
        .group_by(CodingProjectData.scope)
    )).all()
    files_count, files_bytes = (await db.execute(select(func.count(CodingSiteFile.id), func.coalesce(func.sum(CodingSiteFile.size_bytes), 0))
                                                 .where(CodingSiteFile.project_id == project.id))).one()
    shared_count = (await db.execute(select(func.count(CodingProjectData.id)).where(
        CodingProjectData.project_id == project.id, CodingProjectData.key.startswith("shared:")))).scalar_one()
    names = {f"account:{a.id}": a.display_name or a.username for a in accounts}
    visitors = [s for s, *_ in data if s]
    return {
        "accounts": [{**_account_view(a), "last_login_at": a.last_login_at.isoformat() if a.last_login_at else None} for a in accounts],
        "visitors": len(visitors),
        "scopes": [{"label": names.get(scope) or _scope_label(scope), "kind": _scope_label(scope), "keys": keys, "bytes": size}
                   for scope, keys, size in sorted(data, key=lambda r: (r[0] != "", -r[2]))][:100],
        "files": {"count": files_count, "bytes": files_bytes},
        "shared_keys": shared_count,
    }


@router.delete("/projects/{project_id}/site-admin/accounts/{account_id}", status_code=204)
async def site_admin_delete_account(project_id: UUID, account_id: UUID, db: Db,
                                    actor: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)]):
    project = await _get_accessible_project(db, actor, project_id)
    account = await db.get(CodingSiteAccount, account_id)
    if account is None or account.project_id != project.id:
        return
    await _wipe(db, project, scopes=[f"account:{account.id}"], shared=False)
    await db.delete(account)
    await db.commit()


class ResetBody(BaseModel):
    shared: bool = True        # also the state shared by everyone (polls, boards…)
    owner: bool = False        # also the owner's own preview data


async def _wipe(db: AsyncSession, project: CodingProject, *, scopes: list[str] | None, shared: bool, owner: bool = False) -> None:
    """Delete visitor data/files; scopes=None means every visitor scope."""
    data = delete(CodingProjectData).where(CodingProjectData.project_id == project.id)
    files = select(CodingSiteFile).where(CodingSiteFile.project_id == project.id)
    if scopes is not None:
        data = data.where(CodingProjectData.scope.in_(scopes))
        files = files.where(CodingSiteFile.scope.in_(scopes))
    else:
        visitor_rows = CodingProjectData.scope != ""
        owner_rows = (CodingProjectData.scope == "") & ~CodingProjectData.key.startswith("shared:")
        shared_rows = (CodingProjectData.scope == "") & CodingProjectData.key.startswith("shared:")
        condition = visitor_rows
        if owner:
            condition = condition | owner_rows
        if shared:
            condition = condition | shared_rows
        data = data.where(condition)
        if not owner:
            files = files.where(CodingSiteFile.scope != "")
    await db.execute(data)
    rows = list((await db.execute(files)).scalars())
    for row in rows:
        await db.delete(row)
    await db.flush()
    for row in rows:
        try:
            await asyncio.to_thread(storage_service.delete_file, _file_key(project, row.id))
        except Exception:
            pass


@router.post("/projects/{project_id}/site-admin/reset")
async def site_admin_reset(project_id: UUID, body: ResetBody, db: Db,
                           actor: Annotated[StudentOrTeacher, Depends(get_student_or_teacher)]):
    """Start the demo over: every visitor's data and files, every demo account (and optionally shared/owner data)."""
    project = await _get_accessible_project(db, actor, project_id)
    await _wipe(db, project, scopes=None, shared=body.shared, owner=body.owner)
    await db.execute(delete(CodingSiteAccount).where(CodingSiteAccount.project_id == project.id))
    await db.commit()
    return {"ok": True}
