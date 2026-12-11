from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints import llm
from app.services import call_tts, voice_lab_billing


@pytest.mark.asyncio
async def test_student_speech_uses_session_credit_scope(monkeypatch):
    student = SimpleNamespace(id=uuid4(), tenant_id=uuid4(), session_id=uuid4())
    auth = SimpleNamespace(is_student=True, student=student)
    session = SimpleNamespace(id=student.session_id)
    class_ = SimpleNamespace(id=uuid4())
    teacher = SimpleNamespace(id=uuid4(), tenant_id=student.tenant_id)
    db = SimpleNamespace(execute=AsyncMock(return_value=SimpleNamespace(first=lambda: (session, class_, teacher))))
    monkeypatch.setattr(llm, '_load_voice_teacherbot', AsyncMock(return_value=SimpleNamespace(enable_live_voice=True)))
    synth = AsyncMock(return_value=SimpleNamespace(audio=b'audio', alignment={}))
    monkeypatch.setattr(call_tts, 'synthesize_timed', synth)
    result = await llm.synthesize_student_teacherbot_speech(
        llm.TeacherbotSpeechRequest(teacherbot_id=uuid4(), text='Ciao', language='it'), db, auth,
    )
    assert result['audio'] == 'YXVkaW8='
    assert synth.await_args.kwargs == {'class_id': class_.id, 'session_id': session.id, 'student_id': student.id}


@pytest.mark.asyncio
async def test_student_speech_rejects_disabled_bot(monkeypatch):
    auth = SimpleNamespace(is_student=True, student=SimpleNamespace())
    monkeypatch.setattr(llm, '_load_voice_teacherbot', AsyncMock(return_value=SimpleNamespace(enable_live_voice=False)))
    with pytest.raises(HTTPException) as exc:
        await llm.synthesize_student_teacherbot_speech(
            llm.TeacherbotSpeechRequest(teacherbot_id=uuid4(), text='Ciao'), None, auth,
        )
    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_speech_reservation_checks_and_records_student_limits(monkeypatch):
    teacher = SimpleNamespace(id=uuid4(), tenant_id=uuid4())
    scope = {'teacher_id': teacher.id, 'class_id': uuid4(), 'session_id': uuid4(), 'student_id': uuid4()}
    service = voice_lab_billing.credit_service
    limits = AsyncMock(return_value=[])
    available = AsyncMock(return_value=True)
    track = AsyncMock(return_value='transaction')
    monkeypatch.setattr(service, 'get_applicable_limits', limits)
    monkeypatch.setattr(service, 'check_availability', available)
    monkeypatch.setattr(service, 'track_usage', track)
    result = await voice_lab_billing.reserve(None, teacher, {'cost': 0.1, 'action': 'tts'}, 'voice',
                                             class_id=scope['class_id'], session_id=scope['session_id'], student_id=scope['student_id'])
    assert result == 'transaction'
    assert limits.await_args.kwargs == scope
    assert available.await_args.kwargs == scope
    assert track.await_args.kwargs == scope
