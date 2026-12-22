import time
import socketio
from datetime import datetime, timedelta, timezone
from typing import Optional
from uuid import UUID
import json

from fastapi import HTTPException
from app.core.security import decode_token
from app.core.config import settings
from app.core.database import AsyncSessionLocal
from sqlalchemy import select
from app.services.avatar_service import safe_avatar_url
from app.models.session import SessionStudent, Session, Class, SessionModule
from app.models.invitation import ClassTeacher, SessionTeacher
from app.models.user import User
from app.models.enums import SessionStatus, UserRole
from app.models.session_canvas import SessionCanvas, normalize_canvas_key

sio = socketio.AsyncServer(
    async_mode="asgi",
    # Emits go through Redis so pool workers (which hold no socket connections)
    # can still reach the clients connected to the gateway process.
    client_manager=socketio.AsyncRedisManager(settings.REDIS_URL, write_only=settings.API_ROLE == "pool"),
    cors_allowed_origins=settings.all_cors_origins,
    # Per-packet logging of every client was a measurable CPU and log-volume cost.
    logger=settings.SOCKETIO_DEBUG_LOGS,
    engineio_logger=settings.SOCKETIO_DEBUG_LOGS,
    # Clients only send small control messages (files and documents go over HTTP): a packet above this closes that
    # client's connection instead of being parsed by the single gateway process. Default was 1 MB.
    max_http_buffer_size=512 * 1024,
)

socket_app = socketio.ASGIApp(sio, socketio_path="")

# In-memory state: lives in the gateway process only (nginx sends every socket there)
connected_users: dict[str, dict] = {}  # sid -> user info
session_presence: dict[str, set] = {}  # session_id -> set of sids
user_activities: dict[str, dict] = {}  # student_id -> activity info
subjective_view_states: dict[str, dict] = {}  # student_id -> latest collaborative UI state
subjective_observers: dict[str, dict[str, str]] = {}  # student_id -> {observer sid: teacher name}


def _observer_payload(student_id: str) -> dict:
    names = sorted(set((subjective_observers.get(student_id) or {}).values()))
    return {"active": bool(names), "teachers": names}


async def _announce_observers(student_id: str, to: Optional[str] = None) -> None:
    """Tell the student (all their tabs, or one sid) whether a teacher is watching their view."""
    await sio.emit("subjective_observer_changed", _observer_payload(student_id), room=to or f"subjective-student:{student_id}")
student_nicknames: dict[str, str] = {}  # student_id -> nickname
student_avatars: dict[str, str] = {}  # student_id -> avatar_url
student_accents: dict[str, str] = {}  # student_id -> ui_accent
teacher_accents: dict[str, str] = {}  # teacher_id -> ui_accent
voice_rooms: dict[str, dict] = {}  # session_id -> active voice room state

# Cache for session teacher IDs (session_id -> teacher_id)
# In production with multiple workers, this should be in Redis
session_teacher_cache: dict[str, str] = {}


def get_online_student_ids(session_id: str) -> list[str]:
    """Return unique, currently connected student IDs for a session."""
    student_ids: list[str] = []
    seen: set[str] = set()
    for sid in list(session_presence.get(str(session_id), set())):
        user = connected_users.get(sid)
        if not user or user.get("type") != "student" or user.get("subjective_observer"):
            continue
        student_id = str(user.get("id") or "")
        if student_id and student_id not in seen:
            seen.add(student_id)
            student_ids.append(student_id)
    return student_ids

async def get_session_teacher_id(session_id: str) -> Optional[str]:
    if session_id in session_teacher_cache:
        return session_teacher_cache[session_id]
        
    try:
        async with AsyncSessionLocal() as db:
            # Query session -> class -> teacher_id
            result = await db.execute(
                select(Class.teacher_id)
                .join(Session, Session.class_id == Class.id)
                .where(Session.id == session_id)
            )
            teacher_id = result.scalar_one_or_none()
            
            if teacher_id:
                teacher_id_str = str(teacher_id)
                session_teacher_cache[session_id] = teacher_id_str
                return teacher_id_str
    except Exception as e:
        print(f"[Gateway] Error fetching teacher for session {session_id}: {e}")
        
    return None


# Realtime handlers (cursors, drags) check access many times a second: a short TTL keeps the database out of that
# loop, at the cost of a revoked co-teacher keeping realtime access for at most this long.
ACCESS_CACHE_TTL = 60.0
_access_cache: dict[tuple, tuple[bool, float]] = {}


def _cached_access(key: tuple) -> Optional[bool]:
    hit = _access_cache.get(key)
    if hit and hit[1] > time.monotonic():
        return hit[0]
    _access_cache.pop(key, None)
    return None


def _remember_access(key: tuple, allowed: bool, ttl: float = ACCESS_CACHE_TTL) -> bool:
    if len(_access_cache) > 20000:
        _access_cache.clear()
    _access_cache[key] = (allowed, time.monotonic() + ttl)
    return allowed


async def can_user_access_session(user: dict, session_id: str) -> bool:
    if user.get("type") == "student":
        return str(user.get("session_id") or "") == str(session_id)
    cache_key = ("session", str(user.get("id")), str(session_id))
    cached = _cached_access(cache_key)
    if cached is not None:
        return cached
    allowed = await _query_session_access(user, session_id)
    return _remember_access(cache_key, allowed)


async def _query_session_access(user: dict, session_id: str) -> bool:
    try:
        async with AsyncSessionLocal() as db:
            teacher_id = user.get("id")
            tenant_id = user.get("tenant_id")
            if not teacher_id or not tenant_id:
                return False

            result = await db.execute(
                select(Session, Class)
                .join(Class, Session.class_id == Class.id)
                .where(Session.id == session_id)
            )
            row = result.first()
            if not row:
                return False

            session_obj, class_obj = row
            if str(class_obj.teacher_id) == str(teacher_id):
                return True

            class_member = await db.execute(
                select(ClassTeacher)
                .where(ClassTeacher.class_id == class_obj.id)
                .where(ClassTeacher.teacher_id == teacher_id)
            )
            if class_member.scalar_one_or_none():
                return True

            session_member = await db.execute(
                select(SessionTeacher)
                .where(SessionTeacher.session_id == session_obj.id)
                .where(SessionTeacher.teacher_id == teacher_id)
            )
            return session_member.scalar_one_or_none() is not None
    except Exception as e:
        print(f"[Gateway] can_user_access_session error for user {user.get('id')} session {session_id}: {e}")
        return False


async def student_owns_smart_canvas(db, student_id, canvas_key: str) -> bool:
    """A student always edits the smart board they created, whatever the classmates' edit flag says."""
    if not canvas_key.startswith("smart:") or not student_id:
        return False
    from app.models.smart_canvas import SmartCanvas
    try:
        board_id = canvas_key.split(":", 1)[1]
        owner = (await db.execute(select(SmartCanvas.owner_student_id).where(SmartCanvas.id == board_id))).scalar_one_or_none()
    except Exception:
        return False
    return owner is not None and str(owner) == str(student_id)


async def can_user_edit_canvas(user: dict, session_id: str, canvas_key: str | None = None) -> bool:
    """Realtime canvas mutations follow the same permission as the HTTP API."""
    if not await can_user_access_session(user, session_id):
        return False
    if user.get("type") == "teacher":
        return True
    key = normalize_canvas_key(canvas_key)
    cache_key = ("canvas-write", str(user.get("id")), str(session_id), key)
    cached = _cached_access(cache_key)
    if cached is not None:
        return cached
    # Short TTL: the teacher toggling «students can write» must take effect quickly.
    return _remember_access(cache_key, await _query_canvas_write(user, session_id, key), ttl=10.0)


async def _query_canvas_write(user: dict, session_id: str, key: str) -> bool:
    try:
        async with AsyncSessionLocal() as db:
            result = await db.execute(
                select(SessionCanvas.students_can_write)
                .where(SessionCanvas.session_id == session_id)
                .where(SessionCanvas.canvas_key == key)
            )
            if bool(result.scalar_one_or_none()):
                return True
            return await student_owns_smart_canvas(db, user.get("id"), key)
    except Exception as exc:
        print(f"[Gateway] canvas permission check failed for session {session_id}: {exc}")
        return False


async def get_session_status(session_id: str) -> Optional[SessionStatus]:
    try:
        async with AsyncSessionLocal() as db:
            result = await db.execute(
                select(Session.status).where(Session.id == session_id)
            )
            return result.scalar_one_or_none()
    except Exception as e:
        print(f"[Gateway] Error fetching session status for {session_id}: {e}")
        return None


def _voice_participant_name(user_id: str, user_type: str) -> str:
    if user_type == "student":
        return student_nicknames.get(user_id, "Studente")
    return "Docente"


def _voice_call_key(call_id) -> str:
    return f"call:{call_id}"


def _voice_socket_room(key: str) -> str:
    """Socket room of a voice room key: `call:<id>` for invite-link calls, `session:<id>` otherwise."""
    key = str(key)
    return key if key.startswith("call:") else f"session:{key}"


def _voice_public_state(session_id: str) -> dict:
    """Public state of a voice room. `session_id` is the room key: a session id or `call:<id>`."""
    session_id = str(session_id)
    state = voice_rooms.get(session_id) or {}
    is_call = session_id.startswith("call:")
    queue_ids = state.get("queue", [])
    active_speaker_ids = state.get("active_speaker_ids")
    if active_speaker_ids is None:
        active_speaker_ids = [state.get("active_speaker_id")] if state.get("active_speaker_id") else []
    active_speaker_id = active_speaker_ids[0] if active_speaker_ids else None
    return {
        "session_id": None if is_call else session_id,
        "call_id": session_id.split(":", 1)[1] if is_call else None,
        "active": bool(state.get("active")),
        "teacher_id": state.get("teacher_id"),
        "spotlight": state.get("spotlight"),
        "recording": state.get("recording"),
        "active_speaker_id": active_speaker_id,
        "active_speaker": {
            "student_id": active_speaker_id,
            "nickname": student_nicknames.get(active_speaker_id, "Studente"),
            "avatar_url": student_avatars.get(active_speaker_id),
        } if active_speaker_id else None,
        "active_speaker_ids": active_speaker_ids,
        "active_speakers": [
            {
                "student_id": student_id,
                "nickname": student_nicknames.get(student_id, "Studente"),
                "avatar_url": student_avatars.get(student_id),
            }
            for student_id in active_speaker_ids
        ],
        "queue": [
            {
                "student_id": student_id,
                "nickname": student_nicknames.get(student_id, "Studente"),
                "avatar_url": student_avatars.get(student_id),
            }
            for student_id in queue_ids
        ],
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }


async def _broadcast_voice_state(session_id: str):
    await sio.emit("voice_room_state", _voice_public_state(session_id), room=_voice_socket_room(session_id))


async def _require_teacher_session_access(user: dict, session_id: str) -> Optional[dict]:
    if not user or user.get("type") != "teacher":
        return {"error": "Teacher access required"}
    if not session_id:
        return {"error": "Session ID required"}
    if not await can_user_access_session(user, session_id):
        return {"error": "Forbidden"}
    return None


async def is_private_chat_enabled(session_id: str) -> bool:
    try:
        async with AsyncSessionLocal() as db:
            result = await db.execute(
                select(SessionModule.is_enabled)
                .where(SessionModule.session_id == session_id)
                .where(SessionModule.module_key == "chat")
                .limit(1)
            )
            enabled = result.scalar_one_or_none()
            return True if enabled is None else bool(enabled)
    except Exception as e:
        print(f"[Gateway] Error fetching private chat state for {session_id}: {e}")
        return False


async def revoke_student_session_access(session_id: str, reason: str, revoked_status: str):
    student_sids = [
        sid for sid in list(session_presence.get(session_id, set()))
        if connected_users.get(sid, {}).get("type") == "student"
        and str(connected_users.get(sid, {}).get("session_id") or "") == str(session_id)
    ]

    for sid in student_sids:
        try:
            await sio.emit(
                "session_access_revoked",
                {
                    "session_id": session_id,
                    "status": revoked_status,
                    "reason": reason,
                },
                room=sid,
            )
            await sio.disconnect(sid)
        except Exception as e:
            print(f"[Gateway] Failed to revoke session access for sid {sid}: {e}")

# Helper to send teacher notification
async def notify_session_teacher(session_id: str, notification_data: dict, exclude_teacher_id: Optional[str] = None):
    """Notify every teacher who can collaborate in the session navbar."""
    teacher_ids: set[str] = set()
    try:
        async with AsyncSessionLocal() as db:
            row = (await db.execute(
                select(Session.class_id, Class.teacher_id)
                .join(Class, Session.class_id == Class.id)
                .where(Session.id == session_id)
            )).first()
            if row:
                class_id, owner_id = row
                teacher_ids.add(str(owner_id))
                teacher_ids.update(str(value) for value in (await db.execute(
                    select(ClassTeacher.teacher_id).where(ClassTeacher.class_id == class_id)
                )).scalars().all())
                teacher_ids.update(str(value) for value in (await db.execute(
                    select(SessionTeacher.teacher_id).where(SessionTeacher.session_id == session_id)
                )).scalars().all())
    except Exception as exc:
        print(f"[Gateway] Error resolving session teachers for {session_id}: {exc}")

    if not teacher_ids:
        owner_id = await get_session_teacher_id(session_id)
        if owner_id:
            teacher_ids.add(owner_id)

    if exclude_teacher_id:
        teacher_ids.discard(str(exclude_teacher_id))

    for teacher_id in teacher_ids:
        print(f"[Gateway] Sending notification to teacher {teacher_id} for session {session_id}")
        await sio.emit(
            "teacher_notification",
            notification_data,
            room=f"user:{teacher_id}"
        )


def get_user_from_token(token: str) -> Optional[dict]:
    payload = decode_token(token)
    if not payload:
        return None
    
    token_type = payload.get("type")
    if token_type == "student":
        return {
            "type": "student",
            "id": payload.get("sub"),
            "session_id": payload.get("session_id"),
            "nickname": payload.get("nickname"),
            "subjective_observer": bool(payload.get("subjective_observer")),
            "observer_teacher_id": payload.get("observer_teacher_id"),
            "observer_teacher_name": payload.get("observer_teacher_name") or "Il docente",
        }
    elif token_type == "access":
        return {
            "type": "teacher",
            "id": payload.get("sub"),
            "tenant_id": payload.get("tenant_id"),
        }
    return None


@sio.event
async def connect(sid, environ, auth):
    token = auth.get("token") if auth else None
    if not token:
        print(f"[Gateway] Connection rejected: no token provided for sid {sid}")
        return False

    user = get_user_from_token(token)
    if not user:
        print(f"[Gateway] Connection rejected: invalid token for sid {sid}")
        return False

    print(f"[Gateway] User connected: {user.get('id')} ({user.get('type')}) sid={sid}")
    connected_users[sid] = user
    
    # All users join their personal room for DMs
    user_id = user["id"]
    await sio.enter_room(sid, f"user:{user_id}")

    if user["type"] == "student":
        sender_is_class_owner = False
        session_id = user["session_id"]
        student_id = user["id"]
        nickname = user.get("nickname", "Studente")
        session_status = await get_session_status(session_id)
        if session_status != SessionStatus.ACTIVE:
            print(f"[Gateway] Connection rejected: student {student_id} session {session_id} not active ({session_status})")
            return False
        
        # Store nickname for later use
        student_nicknames[student_id] = nickname
        
        # Fetch and store avatar URL from database
        try:
            async with AsyncSessionLocal() as db:
                result = await db.execute(
                    select(SessionStudent).where(SessionStudent.id == student_id)
                )
                student_obj = result.scalar_one_or_none()
                if student_obj:
                    if student_obj.is_frozen:
                        print(f"[Gateway] Connection rejected: student {student_id} frozen")
                        return False
                    avatar = safe_avatar_url(student_obj.avatar_url)
                    if avatar:
                        student_avatars[student_id] = avatar
                    else:
                        student_avatars.pop(student_id, None)
                    if student_obj.ui_accent:
                        student_accents[student_id] = student_obj.ui_accent
        except Exception as e:
            print(f"Error fetching student avatar: {e}")

        if user.get("subjective_observer"):
            await sio.enter_room(sid, f"session:{session_id}")
            await sio.enter_room(sid, f"subjective-observer:{student_id}")
            subjective_observers.setdefault(student_id, {})[sid] = user.get("observer_teacher_name") or "Il docente"
            await _announce_observers(student_id)
            print(f"[Gateway] Teacher observer joined subjective view for student {student_id}")
            return True

        if session_id not in session_presence:
            session_presence[session_id] = set()
        # Whether this student already has a live connection in the session
        # (transport upgrade / reconnect / extra tab). Used to avoid notifying the
        # teacher more than once per real "entrata".
        already_present = any(
            connected_users.get(s, {}).get("id") == student_id
            for s in session_presence[session_id]
        )
        session_presence[session_id].add(sid)
        print(f"[Gateway] Student {student_id} added to session {session_id}, total: {len(session_presence[session_id])}")

        await sio.enter_room(sid, f"session:{session_id}")
        # Also join personal room for private messages
        await sio.enter_room(sid, f"student:{student_id}")
        await sio.enter_room(sid, f"subjective-student:{student_id}")
        if subjective_observers.get(student_id):
            await _announce_observers(student_id, to=sid)

        user.setdefault("presence_sessions", set()).add(session_id)

        # Notify others in session, once per student: extra tabs and reconnects
        # would otherwise rebroadcast to every socket of the session.
        if not already_present:
            await sio.emit(
                "presence_update",
                {
                    "student_id": student_id,
                    "nickname": nickname,
                    "avatar_url": student_avatars.get(student_id),
                    "ui_accent": student_accents.get(student_id),
                    "status": "online",
                    "last_seen_at": datetime.now(timezone.utc).isoformat(),
                },
                room=f"session:{session_id}",
                skip_sid=sid,
            )

        # Send the teacher notification only on the student's first connection,
        # so one "entrata" produces exactly one notification.
        if not already_present:
            await notify_session_teacher(
                session_id,
                {
                    "type": "student_joined",
                    "session_id": session_id,
                    "student_id": student_id,
                    "nickname": nickname,
                    "message": f"{nickname} è entrato nella sessione",
                    "timestamp": datetime.now(timezone.utc).isoformat(),
                }
            )
    else:
        teacher_id = user["id"]
        try:
            async with AsyncSessionLocal() as db:
                result = await db.execute(
                    select(User).where(User.id == teacher_id)
                )
                teacher_obj = result.scalar_one_or_none()
                if teacher_obj and teacher_obj.ui_accent:
                    teacher_accents[teacher_id] = teacher_obj.ui_accent
        except Exception as e:
            print(f"Error fetching teacher accent: {e}")
    
    return True


@sio.event
async def disconnect(sid):
    user = connected_users.pop(sid, None)
    if not user:
        print(f"[Gateway] Disconnect: unknown sid {sid}")
        return

    print(f"[Gateway] User disconnected: {user.get('id')} ({user.get('type')}) sid={sid}")
    await _drop_canvas_viewer(sid)
    await _drop_resource_viewer(sid)
    for call_id in list((user.get("voice_calls") or {}).keys()):
        await _drop_voice_user(_voice_call_key(call_id), user["id"], unless_sid=sid)

    if user.get("subjective_observer"):
        watchers = subjective_observers.get(user["id"])
        if watchers is not None:
            watchers.pop(sid, None)
            if not watchers:
                subjective_observers.pop(user["id"], None)
                subjective_view_states.pop(user["id"], None)
            await _announce_observers(user["id"])
        return

    # Teachers join sessions through join_session: drop their sids too, or the
    # presence sets keep growing with dead sids for the lifetime of the process.
    for joined_session_id in user.get("presence_sessions") or ():
        sids = session_presence.get(joined_session_id)
        if sids is not None:
            sids.discard(sid)
            if not sids:
                session_presence.pop(joined_session_id, None)

    if user["type"] == "student":
        session_id = user["session_id"]
        if session_id in session_presence:
            session_presence[session_id].discard(sid)
            print(f"[Gateway] Student {user['id']} removed from session {session_id}, remaining: {len(session_presence[session_id])}")
        
        user_activities.pop(user["id"], None)
        nickname = student_nicknames.get(user["id"], "Studente")

        # Only treat this as a real "uscita" when the student has no other live
        # connection left (transport upgrade / extra tab), so one action = one notification.
        still_present = any(
            connected_users.get(s, {}).get("id") == user["id"]
            for s in session_presence.get(session_id, set())
        )

        if not still_present:
            await sio.emit(
                "presence_update",
                {
                    "student_id": user["id"],
                    "status": "offline",
                    "last_seen_at": datetime.now(timezone.utc).isoformat(),
                },
                room=f"session:{session_id}",
            )

            # Send teacher notification for student leave
            await notify_session_teacher(
                session_id,
                {
                    "type": "student_left",
                    "session_id": session_id,
                    "student_id": user["id"],
                    "nickname": nickname,
                    "message": f"{nickname} ha lasciato la sessione",
                    "timestamp": datetime.now(timezone.utc).isoformat(),
                }
            )

        voice_state = voice_rooms.get(session_id)
        if voice_state and voice_state.get("active"):
            queue = voice_state.get("queue", [])
            if user["id"] in queue:
                voice_state["queue"] = [student_id for student_id in queue if student_id != user["id"]]
            voice_state["active_speaker_ids"] = [
                student_id for student_id in voice_state.get("active_speaker_ids", []) if student_id != user["id"]
            ]
            if voice_state.get("active_speaker_id") == user["id"]:
                voice_state["active_speaker_id"] = None
            await _broadcast_voice_state(session_id)


@sio.event
async def join_session(sid, data):
    user = connected_users.get(sid)
    if not user:
        print(f"[Gateway] join_session failed: sid {sid} not authenticated")
        return {"error": "Not authenticated"}

    requested_session_id = data.get("session_id")
    session_id = user.get("session_id") if user.get("type") == "student" else requested_session_id
    if user.get("type") == "teacher" and not session_id:
        session_id = user.get("session_id")
    if not session_id:
        print(f"[Gateway] join_session failed: no session_id for user {user.get('id')}")
        return {"error": "Session ID required"}

    if not await can_user_access_session(user, session_id):
        print(f"[Gateway] join_session denied: user {user.get('id')} cannot access session {session_id}")
        return {"error": "Forbidden"}

    if user.get("type") == "student":
        session_status = await get_session_status(session_id)
        if session_status != SessionStatus.ACTIVE:
            print(f"[Gateway] join_session denied: student {user.get('id')} session {session_id} not active ({session_status})")
            return {"error": "Session unavailable"}

    if user.get("subjective_observer"):
        await sio.enter_room(sid, f"session:{session_id}")
        await sio.enter_room(sid, f"subjective-observer:{user['id']}")
        return {
            "session_id": session_id,
            "online_students": [],
            "voice_room": _voice_public_state(session_id),
            "subjective_state": subjective_view_states.get(user["id"]),
        }

    await sio.enter_room(sid, f"session:{session_id}")

    # Clients call join_session again every refresh: only a sid that is new to the
    # session, for a user with no other live sid there, is announced to the room.
    sids = session_presence.setdefault(session_id, set())
    first_join_of_sid = sid not in sids
    user_already_present = any(
        connected_users.get(s, {}).get("id") == user["id"] for s in sids if s != sid
    )
    sids.add(sid)
    user.setdefault("presence_sessions", set()).add(session_id)
    if first_join_of_sid:
        print(f"[Gateway] User {user.get('id')} ({user.get('type')}) joined session {session_id}, sids: {len(sids)}")

    user_role = user.get("type", "student")
    if first_join_of_sid and not user_already_present:
        nickname = student_nicknames.get(user["id"], user.get("nickname", "Studente")) if user_role == "student" else "Docente"
        avatar = student_avatars.get(user["id"]) if user_role == "student" else None
        accent = student_accents.get(user["id"]) if user_role == "student" else teacher_accents.get(user["id"])
        await sio.emit(
            "presence_update",
            {
                "student_id": user["id"],
                "nickname": nickname,
                "avatar_url": avatar,
                "ui_accent": accent,
                "status": "online",
                "role": user_role
            },
            room=f"session:{session_id}",
            skip_sid=sid,
        )

    # One entry per user, whatever the number of their sockets.
    online_by_id: dict[str, dict] = {}
    for s in sids:
        u = connected_users.get(s)
        if not u or u["id"] in online_by_id:
            continue
        role = u.get("type", "student")
        online_by_id[u["id"]] = {
            "student_id": u["id"],
            "nickname": student_nicknames.get(u["id"], u.get("nickname", "Studente")) if role == "student" else "Docente",
            "avatar_url": student_avatars.get(u["id"]) if role == "student" else None,
            "ui_accent": student_accents.get(u["id"]) if role == "student" else teacher_accents.get(u["id"]),
            "activity": user_activities.get(u["id"], {}) if role == "student" else None,
            "role": role
        }
    online_users = list(online_by_id.values())

    return {
        "session_id": session_id,
        "online_students": online_users, # Keep key for frontend compat, but contains all users
        "voice_room": _voice_public_state(session_id),
    }


@sio.event
async def heartbeat_activity(sid, data):
    user = connected_users.get(sid)
    if not user or user["type"] != "student" or user.get("subjective_observer"):
        return
    
    student_id = user["id"]
    session_id = user["session_id"]
    session_status = await get_session_status(session_id)
    if session_status != SessionStatus.ACTIVE:
        await sio.emit(
            "session_access_revoked",
            {
                "session_id": session_id,
                "status": session_status.value if session_status else "unavailable",
                "reason": "La sessione non è attualmente disponibile.",
            },
            room=sid,
        )
        await sio.disconnect(sid)
        return
    
    activity = {
        "module_key": data.get("module_key"),
        "step": data.get("step"),
        "context": data.get("context"),
        "last_event": datetime.now(timezone.utc).isoformat(),
    }
    user_activities[student_id] = activity
    
    await sio.emit(
        "activity_update",
        {
            "student_id": student_id,
            **activity,
        },
        room=f"session:{session_id}",
        skip_sid=sid,
    )


def _clean_subjective_state(data: dict) -> dict:
    module_key = data.get("module_key")
    if module_key is not None:
        module_key = str(module_key)[:64]
    raw_context = data.get("context")
    context: dict = {}
    if isinstance(raw_context, dict):
        for key, value in list(raw_context.items())[:32]:
            if not isinstance(key, str) or len(key) > 64:
                continue
            if isinstance(value, str):
                context[key] = value[:20000]
            elif isinstance(value, (bool, int, float)) or value is None:
                context[key] = value
    return {
        "module_key": module_key,
        "context": context,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }


@sio.event
async def student_view_state(sid, data):
    """Broadcast the student's current workspace to authorised subjective observers."""
    user = connected_users.get(sid)
    if not user or user.get("type") != "student" or user.get("subjective_observer"):
        return {"error": "Student access required"}

    if not subjective_observers.get(user["id"]):
        # Nobody is watching (old clients still publish on every keystroke): keep nothing in memory.
        subjective_view_states.pop(user["id"], None)
        return {"success": True, "observed": False}
    state = _clean_subjective_state(data or {})
    state["student_id"] = user["id"]
    subjective_view_states[user["id"]] = state
    await sio.emit("student_view_state", state, room=f"subjective-observer:{user['id']}")
    return {"success": True}


@sio.event
async def subjective_observer_status(sid, _data=None):
    """A student component that attached to an already-open socket asks again whether a teacher is watching."""
    user = connected_users.get(sid)
    if not user or user.get("type") != "student" or user.get("subjective_observer"):
        return {"error": "Student access required"}
    await _announce_observers(user["id"], to=sid)
    return {"success": True}


@sio.event
async def subjective_observer_ready(sid, _data=None):
    """Return cached state and ask the real student client for a fresh snapshot."""
    user = connected_users.get(sid)
    if not user or not user.get("subjective_observer"):
        return {"error": "Observer access required"}

    await sio.emit("subjective_state_requested", {}, room=f"subjective-student:{user['id']}")
    return {"success": True, "state": subjective_view_states.get(user["id"])}


@sio.event
async def subjective_command(sid, data):
    """Forward teacher edits/navigation to the observed student's browser."""
    user = connected_users.get(sid)
    if not user or not user.get("subjective_observer"):
        return {"error": "Observer access required"}

    command = _clean_subjective_state(data or {})
    command["student_id"] = user["id"]
    command["observer_teacher_id"] = user.get("observer_teacher_id")
    await sio.emit("subjective_command", command, room=f"subjective-student:{user['id']}")
    return {"success": True}


@sio.event
async def teacher_set_modules(sid, data):
    user = connected_users.get(sid)
    if not user or user["type"] != "teacher":
        return {"error": "Teacher access required"}
    
    session_id = data.get("session_id")
    modules = data.get("modules", [])
    
    # TODO: Persist to database
    
    await sio.emit(
        "modules_updated",
        {"modules": modules},
        room=f"session:{session_id}",
    )
    
    return {"success": True}


@sio.event
async def teacher_freeze_user(sid, data):
    user = connected_users.get(sid)
    if not user or user["type"] != "teacher":
        return {"error": "Teacher access required"}
    
    session_id = data.get("session_id")
    student_id = data.get("student_id")
    reason = data.get("reason", "Frozen by teacher")
    
    # TODO: Persist to database
    
    await sio.emit(
        "user_frozen",
        {
            "student_id": student_id,
            "reason": reason,
        },
        room=f"session:{session_id}",
    )
    
    return {"success": True}


@sio.event
async def teacher_unfreeze_user(sid, data):
    user = connected_users.get(sid)
    if not user or user["type"] != "teacher":
        return {"error": "Teacher access required"}
    
    session_id = data.get("session_id")
    student_id = data.get("student_id")
    
    # TODO: Persist to database
    
    await sio.emit(
        "user_unfrozen",
        {"student_id": student_id},
        room=f"session:{session_id}",
    )
    
    return {"success": True}


@sio.event
async def chat_public_message(sid, data):
    user = connected_users.get(sid)
    if not user:
        return {"error": "Not authenticated"}
    
    session_id = data.get("session_id") or user.get("session_id")
    text = data.get("text", "")
    attachments = data.get("attachments", [])
    reply_to_id = data.get("reply_to_id")
    reply_preview = data.get("reply_preview")
    sender_is_class_owner = False
    
    # Refresh sender metadata from DB for consistent cross-client rendering.
    if user["type"] == "student":
        sender_name = student_nicknames.get(user["id"], "Studente")
        sender_avatar_url = student_avatars.get(user["id"])
        sender_accent = student_accents.get(user["id"])
        try:
            async with AsyncSessionLocal() as db:
                result = await db.execute(select(SessionStudent).where(SessionStudent.id == user["id"]))
                student_obj = result.scalar_one_or_none()
                if student_obj:
                    sender_name = student_obj.nickname or sender_name
                    sender_avatar_url = safe_avatar_url(student_obj.avatar_url)
                    sender_accent = student_obj.ui_accent
                    student_nicknames[user["id"]] = sender_name
                    if sender_avatar_url:
                        student_avatars[user["id"]] = sender_avatar_url
                    if sender_accent:
                        student_accents[user["id"]] = sender_accent
        except Exception as e:
            print(f"[Gateway] Error refreshing student sender metadata: {e}")
    else:
        sender_name = "Docente"
        sender_avatar_url = None
        sender_accent = teacher_accents.get(user["id"])
        try:
            async with AsyncSessionLocal() as db:
                result = await db.execute(select(User).where(User.id == user["id"]))
                teacher_obj = result.scalar_one_or_none()
                if teacher_obj:
                    sender_name = f"{teacher_obj.first_name or ''} {teacher_obj.last_name or ''}".strip() or teacher_obj.email or "Docente"
                    sender_avatar_url = safe_avatar_url(teacher_obj.avatar_url)
                    sender_accent = teacher_obj.ui_accent
                    if sender_accent:
                        teacher_accents[user["id"]] = sender_accent
                owner_result = await db.execute(
                    select(Class.teacher_id)
                    .join(Session, Session.class_id == Class.id)
                    .where(Session.id == session_id)
                )
                sender_is_class_owner = str(owner_result.scalar_one_or_none() or "") == str(user["id"])
        except Exception as e:
            print(f"[Gateway] Error refreshing teacher sender metadata: {e}")
    
    # Note: Message persistence is handled by the API endpoint (sendSessionMessage)
    # which is called before this socket event. This socket event only broadcasts
    # the message in real-time. The API has already saved to database.
    
    import uuid
    message = {
        "id": str(uuid.uuid4()),
        "sender_type": user["type"].upper(),
        "sender_id": user["id"],
        "sender_name": sender_name,
        "sender_avatar_url": sender_avatar_url,
        "sender_is_class_owner": sender_is_class_owner,
        "sender_accent": sender_accent,
        "text": text,
        "attachments": attachments,
        "reply_to_id": reply_to_id,
        "reply_preview": reply_preview,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }

    await sio.emit(
        "chat_message",
        {
            "room_type": "PUBLIC",
            "session_id": session_id,
            "message": message,
        },
        room=f"session:{session_id}",
    )
    
    # Notify the session's teachers (owner + co-teachers). A teacher's own messages notify only the
    # *other* teachers, so co-teachers get the same chat badge/nudge as a student message produces.
    has_files = bool(attachments)
    preview = text[:100] + ("..." if len(text) > 100 else "")
    if has_files and not preview:
        preview = "📎 File condiviso"
    if user["type"] == "student":
        notification_message = f"{sender_name} ha inviato un messaggio nella chat di classe"
    else:
        notification_message = f"{sender_name} ha {'condiviso un file' if has_files else 'scritto'} nella chat di classe"
    await notify_session_teacher(
        session_id,
        {
            "type": "public_chat",
            "session_id": session_id,
            "student_id": user["id"] if user["type"] == "student" else None,
            "sender_id": user["id"],
            "nickname": sender_name,
            "message": notification_message,
            "preview": preview,
            "timestamp": datetime.now(timezone.utc).isoformat(),
        },
        exclude_teacher_id=user["id"] if user["type"] != "student" else None,
    )

    return {"success": True}


@sio.event
async def chat_private_message(sid, data):
    user = connected_users.get(sid)
    if not user:
        return {"error": "Not authenticated"}
    
    target_id = data.get("target_id") or data.get("room_id")
    text = data.get("text", "")
    attachments = data.get("attachments", [])

    if not target_id:
        return {"error": "Target required"}

    session_id = user.get("session_id")
    if user["type"] == "student":
        if not session_id:
            return {"error": "Session unavailable"}
        if not await is_private_chat_enabled(session_id):
            return {"error": "Private chat disabled"}
        teacher_id = await get_session_teacher_id(session_id)
        if not teacher_id or str(target_id) != str(teacher_id):
            return {"error": "Students can only message the teacher privately"}
    else:
        try:
            async with AsyncSessionLocal() as db:
                result = await db.execute(
                    select(SessionStudent).where(SessionStudent.id == target_id)
                )
                target_student = result.scalar_one_or_none()
                if not target_student:
                    return {"error": "Student not found in session"}
                session_id = str(target_student.session_id)
        except Exception as e:
            print(f"[Gateway] Error validating DM target {target_id}: {e}")
            return {"error": "Unable to validate DM target"}
    
    # Refresh sender metadata from DB for consistent cross-client rendering.
    if user["type"] == "student":
        sender_name = student_nicknames.get(user["id"], "Studente")
        sender_avatar_url = student_avatars.get(user["id"])
        sender_accent = student_accents.get(user["id"])
        try:
            async with AsyncSessionLocal() as db:
                result = await db.execute(select(SessionStudent).where(SessionStudent.id == user["id"]))
                student_obj = result.scalar_one_or_none()
                if student_obj:
                    sender_name = student_obj.nickname or sender_name
                    sender_avatar_url = safe_avatar_url(student_obj.avatar_url)
                    sender_accent = student_obj.ui_accent
                    student_nicknames[user["id"]] = sender_name
                    if sender_avatar_url:
                        student_avatars[user["id"]] = sender_avatar_url
                    if sender_accent:
                        student_accents[user["id"]] = sender_accent
        except Exception as e:
            print(f"[Gateway] Error refreshing student DM sender metadata: {e}")
    else:
        sender_name = "Docente"
        sender_avatar_url = None  # TODO: Add teacher avatar support
        sender_accent = teacher_accents.get(user["id"])
        try:
            async with AsyncSessionLocal() as db:
                result = await db.execute(select(User).where(User.id == user["id"]))
                teacher_obj = result.scalar_one_or_none()
                if teacher_obj:
                    sender_accent = teacher_obj.ui_accent
                    if sender_accent:
                        teacher_accents[user["id"]] = sender_accent
        except Exception as e:
            print(f"[Gateway] Error refreshing teacher DM sender accent: {e}")
    
    message = {
        "id": f"dm-{datetime.utcnow().timestamp()}",
        "sender_type": user["type"].upper(),
        "sender_id": user["id"],
        "sender_name": sender_name,
        "sender_avatar_url": sender_avatar_url,
        "sender_accent": sender_accent,
        "text": text,
        "attachments": attachments,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "is_private": True,
    }
    
    # Send to target user's personal room
    await sio.emit(
        "chat_message",
        {
            "room_type": "DM",
            "target_id": target_id,
            "message": message,
        },
        room=f"user:{target_id}",
    )
    
    # Also send back to sender's other sessions/tabs
    await sio.emit(
        "chat_message",
        {
            "room_type": "DM",
            "target_id": target_id,
            "message": message,
        },
        room=f"user:{user['id']}",
    )
    
    # If target is a teacher (or student is messaging anyone), send notification if applicable
    # We can detect if target_id belongs to a teacher by checking connected_users
    is_target_teacher = False
    for u in connected_users.values():
        if u["id"] == target_id and u["type"] == "teacher":
            is_target_teacher = True
            break
            
    if is_target_teacher and user["type"] == "student":
        await notify_session_teacher(
            session_id,
            {
                "type": "private_message",
                "session_id": session_id,
                "student_id": user["id"],
                "nickname": sender_name,
                "message": f"{sender_name} ti ha inviato un messaggio privato",
                "preview": text[:50] + ("..." if len(text) > 50 else ""),
                "timestamp": datetime.now(timezone.utc).isoformat(),
            }
        )
    
    return {"success": True}


async def _voice_target(sid, data: dict, *, moderator: bool = False) -> tuple[Optional[str], Optional[dict], Optional[dict]]:
    """Resolve (voice room key, user, error) for a voice event.

    `call_id` targets an invite-link call (key `call:<id>`, the socket must have joined it via
    `voice_call_join`); otherwise the session voice room (students: their own session).
    """
    user = connected_users.get(sid)
    if not user:
        return None, None, {"error": "Not authenticated"}
    data = data or {}
    call_id = data.get("call_id")
    if call_id:
        role = (user.get("voice_calls") or {}).get(str(call_id))
        if not role:
            return None, user, {"error": "Forbidden"}
        if moderator and role != "moderator":
            return None, user, {"error": "Solo i docenti della classe possono gestire la chiamata"}
        return _voice_call_key(call_id), user, None

    session_id = user.get("session_id") if user.get("type") == "student" else data.get("session_id")
    if moderator:
        error = await _require_teacher_session_access(user, session_id)
        return (None, user, error) if error else (session_id, user, None)
    if not session_id:
        return None, user, {"error": "Session ID required"}
    if not await can_user_access_session(user, session_id):
        return None, user, {"error": "Forbidden"}
    return session_id, user, None


@sio.event
async def voice_get_state(sid, data):
    key, _user, error = await _voice_target(sid, data)
    if error:
        return error
    return _voice_public_state(key)


@sio.event
async def voice_call_join(sid, data):
    """Join the socket room of an invite-link call after checking the audience in the DB."""
    import uuid as _uuid
    from app.models.voice_call import VoiceCall
    from app.services.voice_calls import call_role

    user = connected_users.get(sid)
    if not user or user.get("subjective_observer"):
        return {"error": "Not authenticated"}
    try:
        call_id = _uuid.UUID(str((data or {}).get("call_id")))
    except (TypeError, ValueError):
        return {"error": "call_id required"}
    async with AsyncSessionLocal() as db:
        call = await db.get(VoiceCall, call_id)
        if not call:
            return {"error": "Videochiamata non trovata"}
        if user.get("type") == "student":
            role = await call_role(db, call, student_session_id=_uuid.UUID(str(user.get("session_id"))))
        else:
            teacher = await db.get(User, _uuid.UUID(str(user["id"])))
            role = await call_role(db, call, teacher=teacher) if teacher else None
    if not role:
        return {"error": "Forbidden"}
    user.setdefault("voice_calls", {})[str(call_id)] = role
    await sio.enter_room(sid, _voice_call_key(call_id))
    return {"role": role, **_voice_public_state(_voice_call_key(call_id))}


@sio.event
async def voice_call_leave(sid, data):
    user = connected_users.get(sid)
    call_id = str((data or {}).get("call_id") or "")
    if not user or not call_id:
        return {"success": True}
    (user.get("voice_calls") or {}).pop(call_id, None)
    await sio.leave_room(sid, _voice_call_key(call_id))
    await _drop_voice_user(_voice_call_key(call_id), user["id"])
    return {"success": True}


async def _drop_voice_user(key: str, user_id: str, *, unless_sid: Optional[str] = None) -> None:
    """Remove a user from a room's queue/floor unless they still have another socket in that call."""
    if key.startswith("call:"):
        call_id = key.split(":", 1)[1]
        for other_sid, other in connected_users.items():
            if other_sid != unless_sid and other.get("id") == user_id and call_id in (other.get("voice_calls") or {}):
                return
    state = voice_rooms.get(key)
    if not state:
        return
    before = (list(state.get("queue", [])), list(state.get("active_speaker_ids", [])))
    state["queue"] = [q for q in state.get("queue", []) if q != user_id]
    state["active_speaker_ids"] = [s for s in state.get("active_speaker_ids", []) if s != user_id]
    if state.get("active_speaker_id") == user_id:
        state["active_speaker_id"] = state["active_speaker_ids"][0] if state["active_speaker_ids"] else None
    if before != (state["queue"], state["active_speaker_ids"]):
        await _broadcast_voice_state(key)


async def end_voice_call(call_id: str, reason: str = "ended") -> None:
    """Close a call's live room (link disabled / call deleted): everyone in it is told and dropped."""
    key = _voice_call_key(call_id)
    if (voice_rooms.get(key) or {}).get("active") or reason == "deleted":
        voice_rooms[key] = {"active": False, "queue": [], "active_speaker_ids": [], "active_speaker_id": None,
                            "ended_at": datetime.now(timezone.utc).isoformat()}
        await _broadcast_voice_state(key)
    await sio.emit("voice_call_closed", {"call_id": call_id, "reason": reason}, room=key)
    for user in connected_users.values():
        calls = user.get("voice_calls") or {}
        if call_id in calls and calls[call_id] != "moderator" or reason == "deleted":
            calls.pop(call_id, None)


async def _mark_call_started(key: str) -> None:
    if not key.startswith("call:"):
        return
    try:
        import uuid as _uuid
        from app.models.voice_call import VoiceCall
        async with AsyncSessionLocal() as db:
            call = await db.get(VoiceCall, _uuid.UUID(key.split(":", 1)[1]))
            if call:
                now = datetime.now(timezone.utc)
                # Restarting within a few minutes (dropped connection, misclick) does not re-announce.
                announce = not call.last_started_at or now - call.last_started_at > timedelta(minutes=10)
                call.last_started_at = now
                await db.commit()
                if announce:
                    from app.services.voice_calls import announce_started
                    await announce_started(db, call)
    except Exception as exc:  # pragma: no cover - bookkeeping only
        print(f"[Gateway] could not mark call started: {exc}")


@sio.event
async def voice_room_start(sid, data):
    key, user, error = await _voice_target(sid, data, moderator=True)
    if error:
        return error

    voice_rooms[key] = {
        "active": True,
        "teacher_id": user["id"],
        "active_speaker_id": None,
        "active_speaker_ids": [],
        "queue": [],
        "started_at": datetime.now(timezone.utc).isoformat(),
    }
    await _broadcast_voice_state(key)
    await _mark_call_started(key)
    return {"success": True, **_voice_public_state(key)}


@sio.event
async def voice_room_end(sid, data):
    key, user, error = await _voice_target(sid, data, moderator=True)
    if error:
        return error

    voice_rooms[key] = {
        "active": False,
        "teacher_id": user["id"],
        "active_speaker_id": None,
        "active_speaker_ids": [],
        "queue": [],
        "ended_at": datetime.now(timezone.utc).isoformat(),
    }
    await _broadcast_voice_state(key)
    return {"success": True, **_voice_public_state(key)}


@sio.event
async def voice_set_spotlight(sid, data):
    """A moderator puts one tile (participant identity + track source) at the centre for everyone; null clears it."""
    key, _user, error = await _voice_target(sid, data, moderator=True)
    if error:
        return error
    state = voice_rooms.get(key)
    if not state or not state.get("active"):
        return {"error": "Voice room is not active"}
    identity = (data or {}).get("identity")
    state["spotlight"] = {
        "identity": str(identity)[:200],
        "source": "screen" if (data or {}).get("source") == "screen" else "camera",
        "name": str((data or {}).get("name") or "")[:120],
    } if identity else None
    await _broadcast_voice_state(key)
    return {"success": True, **_voice_public_state(key)}


@sio.event
async def voice_request_speak(sid, data):
    key, user, error = await _voice_target(sid, data)
    if error:
        return error
    if user.get("type") != "student":
        return {"error": "Student access required"}

    state = voice_rooms.get(key)
    if not state or not state.get("active"):
        return {"error": "Voice room is not active"}

    queue = state.setdefault("queue", [])
    active_speaker_ids = state.setdefault("active_speaker_ids", [])
    student_id = user["id"]
    if student_id not in active_speaker_ids and student_id not in queue:
        queue.append(student_id)
    await _broadcast_voice_state(key)
    return {"success": True, **_voice_public_state(key)}


@sio.event
async def voice_cancel_request(sid, data):
    key, user, error = await _voice_target(sid, data)
    if error:
        return error
    if user.get("type") != "student":
        return {"error": "Student access required"}

    state = voice_rooms.get(key)
    if not state:
        return {"success": True}

    student_id = user["id"]
    state["queue"] = [queued_id for queued_id in state.get("queue", []) if queued_id != student_id]
    state["active_speaker_ids"] = [
        speaker_id for speaker_id in state.get("active_speaker_ids", []) if speaker_id != student_id
    ]
    if state.get("active_speaker_id") == student_id:
        state["active_speaker_id"] = None
    await _broadcast_voice_state(key)
    return {"success": True, **_voice_public_state(key)}


@sio.event
async def voice_grant_speaker(sid, data):
    key, _user, error = await _voice_target(sid, data, moderator=True)
    if error:
        return error
    student_id = (data or {}).get("student_id")
    if not student_id:
        return {"error": "student_id required"}

    state = voice_rooms.get(key)
    if not state or not state.get("active"):
        return {"error": "Voice room is not active"}

    active_speaker_ids = state.setdefault("active_speaker_ids", [])
    if student_id not in active_speaker_ids:
        active_speaker_ids.append(student_id)
    state["active_speaker_id"] = active_speaker_ids[0] if active_speaker_ids else None
    state["queue"] = [queued_id for queued_id in state.get("queue", []) if queued_id != student_id]
    await _broadcast_voice_state(key)
    return {"success": True, **_voice_public_state(key)}


@sio.event
async def voice_revoke_speaker(sid, data):
    key, _user, error = await _voice_target(sid, data, moderator=True)
    if error:
        return error

    state = voice_rooms.get(key)
    if not state:
        return {"success": True}

    student_id = (data or {}).get("student_id")
    if student_id:
        state["active_speaker_ids"] = [
            speaker_id for speaker_id in state.get("active_speaker_ids", []) if speaker_id != student_id
        ]
    else:
        state["active_speaker_ids"] = []
    state["active_speaker_id"] = state["active_speaker_ids"][0] if state.get("active_speaker_ids") else None
    await _broadcast_voice_state(key)
    return {"success": True, **_voice_public_state(key)}


@sio.event
async def llm_prompt_submitted(sid, data):
    user = connected_users.get(sid)
    if not user or user["type"] != "student":
        return
    
    session_id = user["session_id"]
    
    await sio.emit(
        "llm_user_prompt_submitted",
        {
            "student_id": user["id"],
            "conversation_id": data.get("conversation_id"),
            "preview": data.get("preview", "")[:200],
        },
        room=f"session:{session_id}",
        skip_sid=sid,
    )


@sio.event
async def teacher_publish_task(sid, data):
    """Teacher publishes a task - notify all students in session"""
    user = connected_users.get(sid)
    if not user or user["type"] != "teacher":
        return {"error": "Teacher access required"}
    
    session_id = data.get("session_id")
    task_id = data.get("task_id")
    title = data.get("title")
    task_type = data.get("task_type", "exercise")
    
    await sio.emit(
        "task_published",
        {
            "task_id": task_id,
            "title": title,
            "task_type": task_type,
        },
        room=f"session:{session_id}",
    )
    
    # Also send as chat message
    await sio.emit(
        "chat_message",
        {
            "room_type": "PUBLIC",
            "session_id": session_id,
            "message": {
                "sender_type": "TEACHER",
                "sender_id": user["id"],
                "sender_name": "Docente",
                "sender_accent": teacher_accents.get(user["id"]),
                "text": f"📋 Nuovo compito assegnato: {title}",
                "created_at": datetime.now(timezone.utc).isoformat(),
                "is_notification": True,
                "notification_type": task_type,
                "notification_data": {"task_id": task_id, "title": title},
            },
        },
        room=f"session:{session_id}",
    )
    
    return {"success": True}


@sio.event
async def teacher_upload_document(sid, data):
    """Teacher uploads a document - notify all students in session"""
    user = connected_users.get(sid)
    if not user or user["type"] != "teacher":
        return {"error": "Teacher access required"}
    
    session_id = data.get("session_id")
    document_id = data.get("document_id")
    filename = data.get("filename")
    
    await sio.emit(
        "document_uploaded",
        {
            "document_id": document_id,
            "filename": filename,
        },
        room=f"session:{session_id}",
    )
    
    # Also send as chat message
    await sio.emit(
        "chat_message",
        {
            "room_type": "PUBLIC",
            "session_id": session_id,
            "message": {
                "sender_type": "TEACHER",
                "sender_id": user["id"],
                "sender_name": "Docente",
                "sender_accent": teacher_accents.get(user["id"]),
                "text": f"📄 Nuovo documento caricato: {filename}",
                "created_at": datetime.now(timezone.utc).isoformat(),
                "is_notification": True,
                "notification_type": "document",
                "notification_data": {"document_id": document_id, "filename": filename},
            },
        },
        room=f"session:{session_id}",
    )
    
    return {"success": True}


@sio.event
async def teacher_broadcast_message(sid, data):
    """Teacher sends a broadcast message to all students"""
    user = connected_users.get(sid)
    if not user or user["type"] != "teacher":
        return {"error": "Teacher access required"}
    
    session_id = data.get("session_id")
    text = data.get("text", "")
    
    message = {
        "sender_type": "TEACHER",
        "sender_id": user["id"],
        "sender_name": "Docente",
        "sender_accent": teacher_accents.get(user["id"]),
        "text": text,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    
    await sio.emit(
        "chat_message",
        {
            "room_type": "PUBLIC",
            "session_id": session_id,
            "message": message,
        },
        room=f"session:{session_id}",
    )
    
    return {"success": True}


def _canvas_room(session_id, canvas_key: str) -> str:
    """Only the sockets that have this board open (see canvas_presence) get its cursors and drags."""
    return f"canvas:{session_id}:{canvas_key}"


@sio.event
async def canvas_item_lock(sid, data):
    user = connected_users.get(sid)
    if not user:
        return {"error": "Not authenticated"}

    session_id = data.get("session_id")
    item_id = data.get("item_id")
    canvas_key = normalize_canvas_key(data.get("canvas_key"))
    if not session_id or not item_id:
        return {"error": "session_id and item_id required"}

    if not await can_user_edit_canvas(user, session_id, canvas_key):
        return {"error": "Forbidden"}

    await sio.emit(
        "canvas_item_lock",
        {
            "session_id": session_id,
            "canvas_key": canvas_key,
            "item_id": item_id,
            "user_id": user.get("id"),
            "user_type": user.get("type"),
        },
        room=_canvas_room(session_id, canvas_key),
        skip_sid=sid,
    )
    return {"success": True}


@sio.event
async def canvas_item_unlock(sid, data):
    user = connected_users.get(sid)
    if not user:
        return {"error": "Not authenticated"}

    session_id = data.get("session_id")
    item_id = data.get("item_id")
    canvas_key = normalize_canvas_key(data.get("canvas_key"))
    if not session_id or not item_id:
        return {"error": "session_id and item_id required"}

    if not await can_user_access_session(user, session_id):
        return {"error": "Forbidden"}

    await sio.emit(
        "canvas_item_unlock",
        {
            "session_id": session_id,
            "canvas_key": canvas_key,
            "item_id": item_id,
            "user_id": user.get("id"),
            "user_type": user.get("type"),
        },
        room=_canvas_room(session_id, canvas_key),
        skip_sid=sid,
    )
    return {"success": True}


@sio.event
async def canvas_item_transform(sid, data):
    """Relay lightweight in-progress transforms without persisting the canvas.

    The authoritative document is still written through the versioned HTTP
    endpoint when the gesture ends. This event only keeps collaborators' views
    visually in sync while an item is moving or being resized.
    """
    user = connected_users.get(sid)
    if not user:
        return {"error": "Not authenticated"}

    session_id = data.get("session_id")
    item_id = data.get("item_id")
    canvas_key = normalize_canvas_key(data.get("canvas_key"))
    transform = data.get("transform")
    if not session_id or not item_id or not isinstance(transform, dict):
        return {"error": "session_id, item_id and transform required"}
    if not await can_user_edit_canvas(user, session_id, canvas_key):
        return {"error": "Forbidden"}

    allowed = {}
    for key in ("x", "y", "w", "h"):
        value = transform.get(key)
        if isinstance(value, (int, float)):
            if key in ("x", "y"):
                allowed[key] = max(-100000.0, min(float(value), 100000.0))
            else:
                allowed[key] = max(0.0, min(float(value), 10000.0))
    if not allowed:
        return {"error": "No valid transform values"}

    await sio.emit(
        "canvas_item_transform",
        {
            "session_id": session_id,
            "canvas_key": canvas_key,
            "item_id": item_id,
            "user_id": user.get("id"),
            "transform": allowed,
        },
        room=_canvas_room(session_id, canvas_key),
        skip_sid=sid,
    )
    return {"success": True}


@sio.event
async def canvas_cursor(sid, data):
    """Broadcast an ephemeral collaborator cursor; no document state is mutated."""
    user = connected_users.get(sid)
    if not user:
        return {"error": "Not authenticated"}

    session_id = data.get("session_id")
    canvas_key = normalize_canvas_key(data.get("canvas_key"))
    if not session_id or not await can_user_access_session(user, session_id):
        return {"error": "Forbidden"}

    active = data.get("active") is not False
    payload = {
        "session_id": str(session_id),
        "canvas_key": canvas_key,
        "user_id": str(user.get("id") or ""),
        "user_type": str(user.get("type") or ""),
        "label": user.get("nickname") or ("Docente" if user.get("type") == "teacher" else "Studente"),
        "active": active,
    }
    if active:
        try:
            payload["x"] = max(-100000.0, min(float(data.get("x")), 100000.0))
            payload["y"] = max(-100000.0, min(float(data.get("y")), 100000.0))
        except (TypeError, ValueError):
            return {"error": "Valid cursor coordinates required"}

    await sio.emit("canvas_cursor", payload, room=_canvas_room(session_id, canvas_key), skip_sid=sid)
    return {"success": True}


@sio.event
async def canvas_summon(sid, data):
    """The teacher calls everyone on a board to a point of it ("richiama qui"); students just pan there."""
    user = connected_users.get(sid)
    if not user or user.get("type") != "teacher":
        return {"error": "Forbidden"}
    session_id = data.get("session_id")
    canvas_key = normalize_canvas_key(data.get("canvas_key"))
    if not session_id or not await can_user_access_session(user, session_id):
        return {"error": "Forbidden"}
    try:
        x = max(-100000.0, min(float(data.get("x")), 100000.0))
        y = max(-100000.0, min(float(data.get("y")), 100000.0))
    except (TypeError, ValueError):
        return {"error": "Valid coordinates required"}
    await sio.emit(
        "canvas_summon",
        {"session_id": str(session_id), "canvas_key": canvas_key, "x": x, "y": y, "user_id": str(user.get("id") or ""),
         "label": user.get("nickname") or "Docente"},
        room=f"session:{session_id}",
        skip_sid=sid,
    )
    return {"success": True}


# ─── Board presence ────────────────────────────────────────────────────────────
# Who has a given collaborative board open right now (not everyone online in the session).
# Clients announce "here" when they open a board and every ~20 s while it stays open, "left" when they close it;
# a dropped connection is cleaned up in disconnect(). Entries without a heartbeat expire.
CANVAS_PRESENCE_TTL = 60
canvas_viewers: dict[tuple[str, str], dict[str, dict]] = {}  # (session_id, canvas_key) -> {sid: viewer}
teacher_profiles: dict[str, tuple[str, Optional[str]]] = {}  # teacher_id -> (name, avatar_url)


async def _canvas_viewer(user: dict) -> dict:
    if user.get("type") == "student":
        return {"id": str(user["id"]), "name": student_nicknames.get(user["id"]) or user.get("nickname") or "Studente",
                "role": "student", "avatar_url": student_avatars.get(user["id"])}
    teacher_id = str(user.get("id") or "")
    if teacher_id not in teacher_profiles:
        name, avatar = "Docente", None
        try:
            async with AsyncSessionLocal() as db:
                teacher = (await db.execute(select(User).where(User.id == teacher_id))).scalar_one_or_none()
                if teacher:
                    name = f"{teacher.first_name or ''} {teacher.last_name or ''}".strip() or teacher.email or "Docente"
                    avatar = teacher.avatar_url
        except Exception as e:
            print(f"[Gateway] canvas viewer lookup failed: {e}")
        teacher_profiles[teacher_id] = (name, avatar)
    name, avatar = teacher_profiles[teacher_id]
    return {"id": teacher_id, "name": name, "role": "teacher", "avatar_url": avatar}


def _canvas_viewer_list(key: tuple[str, str]) -> list[dict]:
    viewers = canvas_viewers.get(key) or {}
    now = datetime.now(timezone.utc).timestamp()
    for stale in [sid for sid, v in viewers.items() if now - v["seen"] > CANVAS_PRESENCE_TTL or sid not in connected_users]:
        viewers.pop(stale, None)
    if not viewers:
        canvas_viewers.pop(key, None)
    unique: dict[str, dict] = {}
    for v in viewers.values():
        unique[v["id"]] = {k: v[k] for k in ("id", "name", "role", "avatar_url")}
    return list(unique.values())


async def _broadcast_canvas_viewers(key: tuple[str, str]) -> None:
    await sio.emit("canvas_presence", {"session_id": key[0], "canvas_key": key[1], "viewers": _canvas_viewer_list(key)},
                   room=f"session:{key[0]}")


async def _drop_canvas_viewer(sid: str) -> None:
    for key in [k for k, viewers in canvas_viewers.items() if sid in viewers]:
        canvas_viewers[key].pop(sid, None)
        await _broadcast_canvas_viewers(key)


@sio.event
async def canvas_presence(sid, data):
    """A participant opened ("here", also as heartbeat) or closed ("left") a board; everyone in the session gets the list."""
    user = connected_users.get(sid)
    if not user:
        return {"error": "Not authenticated"}
    session_id = str((data or {}).get("session_id") or "")
    canvas_key = normalize_canvas_key((data or {}).get("canvas_key"))
    if not session_id:
        return {"error": "session_id required"}
    key = (session_id, canvas_key)
    if (data or {}).get("state") == "left":
        if key in canvas_viewers:
            canvas_viewers[key].pop(sid, None)
        await sio.leave_room(sid, _canvas_room(session_id, canvas_key))
        await _broadcast_canvas_viewers(key)
        return {"success": True}
    known = canvas_viewers.get(key, {}).get(sid)
    if not known and not await can_user_access_session(user, session_id):
        return {"error": "Forbidden"}
    viewer = known or await _canvas_viewer(user)
    canvas_viewers.setdefault(key, {})[sid] = {**viewer, "seen": datetime.now(timezone.utc).timestamp()}
    if not known:
        await sio.enter_room(sid, f"session:{session_id}")  # teachers' sockets are not in the room by default
        await sio.enter_room(sid, _canvas_room(session_id, canvas_key))
        await _broadcast_canvas_viewers(key)
    return {"success": True, "viewers": _canvas_viewer_list(key)}


# ─── Presence on any shareable resource (boards, documents, 3D projects) ───────
# Same idea as the canvas presence, keyed by (kind, id): the room only receives the list after an access check,
# so names never reach people who cannot open the resource.
RESOURCE_KINDS = ("board", "document", "model3d")
resource_viewers: dict[tuple[str, str], dict[str, dict]] = {}


async def _can_access_resource(user: dict, kind: str, resource_id: str) -> bool:
    try:
        rid = UUID(resource_id)
    except (ValueError, TypeError):
        return False
    is_student = user.get("type") == "student"
    uid = str(user.get("id") or "")
    try:
        async with AsyncSessionLocal() as db:
            if kind == "board":
                from app.api.deps import StudentOrTeacher
                from app.api.v1.endpoints.boards import _get_board_for_actor
                if is_student:
                    student = await db.get(SessionStudent, UUID(uid))
                    if not student or student.is_frozen or str(student.session_id) != user.get("session_id"):
                        return False
                    session_status = await db.scalar(select(Session.status).where(Session.id == student.session_id))
                    if session_status != SessionStatus.ACTIVE:
                        return False
                    actor = StudentOrTeacher(student=student)
                else:
                    teacher = await db.get(User, UUID(uid))
                    if not teacher or not teacher.is_active or teacher.role not in (UserRole.TEACHER, UserRole.ADMIN):
                        return False
                    actor = StudentOrTeacher(teacher=teacher)
                await _get_board_for_actor(db, str(rid), actor)
                return True
            if kind == "document":
                from app.models.document_draft import DocumentDraft
                draft = (await db.execute(select(DocumentDraft).where(DocumentDraft.id == rid))).scalar_one_or_none()
                if draft is None:
                    return False
                if str((draft.owner_student_id if is_student else draft.owner_teacher_id) or "") == uid:
                    return True
                return bool(draft.session_id) and await can_user_access_session(user, str(draft.session_id))
            if kind == "model3d":
                from app.models.solid_model import SolidModel
                model = (await db.execute(select(SolidModel.owner_id, SolidModel.owner_student_id, SolidModel.tenant_id, SolidModel.shared_class_ids)
                                          .where(SolidModel.id == rid))).first()
                if model is None:
                    return False
                if uid in {str(model.owner_id or ""), str(model.owner_student_id or "")}:
                    return True
                return bool(model.shared_class_ids) and str(model.tenant_id) == str(user.get("tenant_id") or "")
    except HTTPException:
        return False
    except Exception as e:
        print(f"[Gateway] resource access check failed: {e}")
    return False


def _resource_viewer_list(key: tuple[str, str]) -> list[dict]:
    viewers = resource_viewers.get(key) or {}
    now = datetime.now(timezone.utc).timestamp()
    for stale in [sid for sid, v in viewers.items() if now - v["seen"] > CANVAS_PRESENCE_TTL or sid not in connected_users]:
        viewers.pop(stale, None)
    if not viewers:
        resource_viewers.pop(key, None)
    unique: dict[str, dict] = {}
    for v in viewers.values():
        unique[v["id"]] = {k: v[k] for k in ("id", "name", "role", "avatar_url")}
    return list(unique.values())


async def _broadcast_resource_viewers(key: tuple[str, str]) -> None:
    await sio.emit("resource_presence", {"kind": key[0], "id": key[1], "viewers": _resource_viewer_list(key)}, room=f"res:{key[0]}:{key[1]}")


async def _drop_resource_viewer(sid: str) -> None:
    for key in [k for k, viewers in resource_viewers.items() if sid in viewers]:
        resource_viewers[key].pop(sid, None)
        await _broadcast_resource_viewers(key)
        try:
            await sio.leave_room(sid, f"res:{key[0]}:{key[1]}")
        except Exception:
            pass


@sio.event
async def resource_presence(sid, data):
    """A participant opened ("here", also the heartbeat) or closed ("left") a shared resource."""
    user = connected_users.get(sid)
    if not user:
        return {"error": "Not authenticated"}
    kind = str((data or {}).get("kind") or "")
    resource_id = str((data or {}).get("id") or "")
    if kind not in RESOURCE_KINDS or not resource_id:
        return {"error": "Invalid resource"}
    key = (kind, resource_id)
    room = f"res:{kind}:{resource_id}"
    if (data or {}).get("state") == "left":
        if key in resource_viewers:
            resource_viewers[key].pop(sid, None)
        await _broadcast_resource_viewers(key)
        await sio.leave_room(sid, room)
        return {"success": True}
    known = resource_viewers.get(key, {}).get(sid)
    if (kind == "board" or not known) and not await _can_access_resource(user, kind, resource_id):
        resource_viewers.get(key, {}).pop(sid, None)
        await sio.leave_room(sid, room)
        if known:
            await _broadcast_resource_viewers(key)
        return {"error": "Forbidden"}
    known = resource_viewers.get(key, {}).get(sid)
    viewer = known or await _canvas_viewer(user)
    resource_viewers.setdefault(key, {})[sid] = {**viewer, "seen": datetime.now(timezone.utc).timestamp()}
    if not known:
        await sio.enter_room(sid, room)
        await _broadcast_resource_viewers(key)
    return {"success": True, "viewers": _resource_viewer_list(key)}


async def broadcast_board_updated(board_id: UUID, *, settings_changed: bool = False) -> None:
    # Keep the event independent of each viewer's permissions. The API serves the current state.
    await sio.emit(
        "board_updated",
        {"board_id": str(board_id), "settings_changed": settings_changed},
        room=f"res:board:{board_id}",
    )


# Helper function to broadcast from API endpoints
async def broadcast_to_session(session_id: str, event: str, data: dict):
    """Broadcast an event to all users in a session"""
    await sio.emit(event, data, room=f"session:{session_id}")


async def notify_teacher_content_alert(
    session_id: str,
    alert_id: str,
    student_id: str,
    nickname: str,
    alert_type: str,
    risk_score: float,
    preview: str,
):
    """Emit a content_alert notification to the teacher of the given session."""
    _ALERT_LABELS = {
        "vulgar": "contenuto volgare",
        "sexual": "contenuto sessuale",
        "offensive": "contenuto offensivo",
        "threatening": "contenuto minaccioso",
        "pii_detected": "dati personali rilevati",
    }
    label = _ALERT_LABELS.get(alert_type, alert_type)
    await notify_session_teacher(
        session_id,
        {
            "type": "content_alert",
            "alert_id": alert_id,
            "session_id": session_id,
            "student_id": student_id,
            "nickname": nickname,
            "alert_type": alert_type,
            "risk_score": risk_score,
            "message": f"⚠️ Allarme sicurezza: {nickname} — {label}",
            "preview": preview[:120] + ("..." if len(preview) > 120 else ""),
            "timestamp": datetime.now(timezone.utc).isoformat(),
        },
    )
