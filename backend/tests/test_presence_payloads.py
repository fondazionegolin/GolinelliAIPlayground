"""Presence must stay cheap: no inline avatars on the wire, no rebroadcast on refresh."""
import base64
import io
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from PIL import Image

from app.realtime import gateway
from app.services import avatar_service


def _data_url(size=(1920, 1080), fmt="JPEG") -> str:
    buf = io.BytesIO()
    Image.new("RGB", size, (200, 30, 60)).save(buf, fmt)
    return f"data:image/{fmt.lower()};base64," + base64.b64encode(buf.getvalue()).decode()


def test_safe_avatar_url_drops_inline_and_oversized_values():
    assert avatar_service.safe_avatar_url("/api/v1/media/avatar/avatars/x.jpg") == "/api/v1/media/avatar/avatars/x.jpg"
    assert avatar_service.safe_avatar_url(_data_url((10, 10))) is None
    assert avatar_service.safe_avatar_url("https://x/" + "a" * 5000) is None
    assert avatar_service.safe_avatar_url(None) is None


def test_normalize_avatar_stores_a_small_thumbnail(monkeypatch):
    stored = {}
    monkeypatch.setattr(avatar_service.storage_service, "upload_file", lambda key, data, ct: stored.update(key=key, data=data, ct=ct))

    url = avatar_service.normalize_avatar_input(_data_url(), "students/abc")

    assert url == f"/api/v1/media/avatar/{stored['key']}"
    assert stored["key"].startswith("avatars/students/abc-") and stored["key"].endswith(".jpg")
    assert stored["ct"] == "image/jpeg"
    assert max(Image.open(io.BytesIO(stored["data"])).size) <= avatar_service.AVATAR_MAX_PX


def test_normalize_avatar_keeps_short_urls_and_rejects_garbage():
    assert avatar_service.normalize_avatar_input("", "students/abc") is None
    assert avatar_service.normalize_avatar_input("/api/v1/media/avatar/a.jpg", "students/abc") == "/api/v1/media/avatar/a.jpg"
    with pytest.raises(HTTPException):
        avatar_service.normalize_avatar_input("data:image/png;base64,bm90IGFuIGltYWdl", "students/abc")
    with pytest.raises(HTTPException):
        avatar_service.normalize_avatar_input("https://x/" + "a" * 5000, "students/abc")


@pytest.mark.asyncio
async def test_join_refresh_does_not_rebroadcast_and_lists_each_user_once(monkeypatch):
    session_id = "presence-test-session"
    student = {"id": "stu-1", "type": "student", "session_id": session_id, "nickname": "Ada"}
    emit = AsyncMock()
    monkeypatch.setattr(gateway.sio, "emit", emit)
    monkeypatch.setattr(gateway.sio, "enter_room", AsyncMock())
    monkeypatch.setattr(gateway, "can_user_access_session", AsyncMock(return_value=True))
    monkeypatch.setattr(gateway, "get_session_status", AsyncMock(return_value=gateway.SessionStatus.ACTIVE))
    gateway.connected_users["p-sid-1"] = dict(student)
    gateway.connected_users["p-sid-2"] = dict(student)
    try:
        first = await gateway.join_session("p-sid-1", {"session_id": session_id})
        assert emit.await_count == 1  # first sid of the student: announced
        await gateway.join_session("p-sid-1", {"session_id": session_id})  # periodic refresh
        await gateway.join_session("p-sid-2", {"session_id": session_id})  # second tab of the same student
        assert emit.await_count == 1
        second = await gateway.join_session("p-sid-2", {"session_id": session_id})
        assert [u["student_id"] for u in first["online_students"]] == ["stu-1"]
        assert [u["student_id"] for u in second["online_students"]] == ["stu-1"]
    finally:
        gateway.connected_users.pop("p-sid-1", None)
        gateway.connected_users.pop("p-sid-2", None)
        gateway.session_presence.pop(session_id, None)


@pytest.mark.asyncio
async def test_teacher_sid_leaves_presence_on_disconnect(monkeypatch):
    session_id = "presence-test-teacher"
    monkeypatch.setattr(gateway.sio, "emit", AsyncMock())
    monkeypatch.setattr(gateway.sio, "enter_room", AsyncMock())
    monkeypatch.setattr(gateway, "can_user_access_session", AsyncMock(return_value=True))
    gateway.connected_users["t-sid"] = {"id": "teacher-1", "type": "teacher"}
    try:
        await gateway.join_session("t-sid", {"session_id": session_id})
        assert "t-sid" in gateway.session_presence[session_id]
        await gateway.disconnect("t-sid")
        assert session_id not in gateway.session_presence
    finally:
        gateway.connected_users.pop("t-sid", None)
        gateway.session_presence.pop(session_id, None)
