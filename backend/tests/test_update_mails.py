import io
import os
import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException, UploadFile
from PIL import Image
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from app.api.v1.endpoints import admin_update_mails as routes
from app.core.config import settings
from app.models.changelog import PlatformChangelogRelease
from app.models.enums import UserRole
from app.models.tenant import Tenant
from app.models.update_mail import UpdateMail, UpdateMailDelivery
from app.models.user import User
from app.services import update_mails as mailer
from app.services.email_service import EmailService


def test_release_draft_preserves_all_categories_and_adds_relevant_activity():
    release = SimpleNamespace(title='Canvas & strumenti', version_label='2026.12', summary='Il riepilogo', items_json=[
        {'category': 'new', 'title': 'Canvas intelligente', 'description': 'Una mappa apribile', 'tour_step': 'smart-canvas'},
        {'category': 'improved', 'title': 'Tempi di caricamento', 'description': 'Apertura più rapida'},
        {'category': 'fixed', 'title': 'Correzione <editor>', 'description': 'Salvataggio'},
    ])
    subject, body = mailer.release_content(release)
    assert subject == 'Novità Golinelli.ai · Canvas & strumenti'
    assert all(text in body for text in ('Una mappa apribile', 'Apertura più rapida', 'Correzione &lt;editor&gt;', 'Attività pronte da provare', '/teacher/smart-canvas'))


def test_mail_render_keeps_only_registered_images_and_safe_links():
    mail_id, image_id = uuid.uuid4(), uuid.uuid4()
    valid = mailer.image_url(mail_id, image_id)
    raw = (f'<p><strong>Ciao</strong></p><img src="{valid}" width="500" alt="Canvas" onerror="danger()">'
           f'<img src="{mailer.image_url(uuid.uuid4(), image_id)}"><img src="https://example.com/pixel">'
           '<a href="javascript:danger()">Link</a><a href="/teacher">Apri</a><script>danger()</script>')
    body, used = mailer.clean_body(raw, mail_id, [{'id': str(image_id)}])
    assert used == {valid: str(image_id)}
    assert len(body.find_all('img')) == 1 and body.img['width'] == '500'
    html = mailer.message_html(str(body))
    assert 'danger' not in html and '<strong>Ciao</strong>' in html and settings.FRONTEND_URL in html


@pytest.mark.asyncio
async def test_smtp_includes_related_images_and_only_one_recipient(monkeypatch):
    service = EmailService()
    service.password = 'fixture'
    client = AsyncMock()
    client.__aenter__.return_value = client
    monkeypatch.setattr(service, '_client', lambda: client)
    monkeypatch.setattr(service, '_authenticate', AsyncMock())
    ok, _ = await service.send_email_result('teacher@example.org', 'Aggiornamento', '<img src="cid:section">', 'Testo', inline_images={'section': b'jpeg'})
    assert ok
    message = client.send_message.await_args.args[0]
    assert message['To'] == 'teacher@example.org' and not message['Bcc']
    plain, related = message.get_payload()
    assert plain.get_content_type() == 'text/plain'
    assert related.get_content_type() == 'multipart/related'
    assert related.get_payload()[1]['Content-ID'] == '<section>'


@pytest.mark.asyncio
@pytest.mark.skipif(os.getenv('UPDATE_MAIL_DB_TESTS') != '1', reason='Development PostgreSQL only')
async def test_approval_excludes_recipients_rejects_stale_review_and_queues_once(monkeypatch):
    # The outer transaction prevents the live worker from seeing any fixture deliveries.
    engine = create_async_engine(settings.DATABASE_URL, poolclass=NullPool)
    sent = AsyncMock(side_effect=AssertionError('The approval endpoint must never open SMTP'))
    monkeypatch.setattr(routes.email_service, 'send_email_result', sent)
    monkeypatch.setattr(routes.email_service, 'password', 'fixture')
    objects = {}
    monkeypatch.setattr(mailer.storage_service, 'upload_file', lambda key, data, mime: objects.__setitem__(key, data))
    monkeypatch.setattr(mailer.storage_service, 'download_file', lambda key: objects[key])
    try:
        async with engine.connect() as conn:
            outer = await conn.begin()
            async with AsyncSession(bind=conn, join_transaction_mode='create_savepoint', expire_on_commit=False) as db:
                try:
                    tenant = Tenant(name='Mail test', slug=f'mail-test-{uuid.uuid4()}')
                    db.add(tenant)
                    await db.flush()
                    admin = User(tenant_id=tenant.id, role=UserRole.ADMIN, is_verified=True, email='admin@example.org')
                    first = User(tenant_id=tenant.id, role=UserRole.TEACHER, is_verified=True, email=f'{uuid.uuid4()}@example.org')
                    second = User(tenant_id=tenant.id, role=UserRole.TEACHER, is_verified=True, email=f'{uuid.uuid4()}@example.org')
                    db.add_all([admin, first, second])
                    await db.flush()
                    selected = [{'id': str(u.id), 'email': u.email} for u in (first, second)]
                    async def directory(_db):
                        return list(selected)
                    monkeypatch.setattr(mailer, 'directory', directory)
                    release = PlatformChangelogRelease(tenant_id=tenant.id, title='Aggiornamento', version_label='test-mail', is_published=True,
                                                        items_json=[{'category': 'new', 'title': 'Canvas intelligente', 'description': 'Novità'}])
                    db.add(release)
                    await db.flush()
                    await mailer.sync_release_draft(db, release)
                    await mailer.sync_release_draft(db, release)
                    draft = (await db.scalars(select(UpdateMail).where(UpdateMail.release_id == release.id))).one()
                    picture = io.BytesIO()
                    Image.new('RGB', (32, 24), '#eaf2fe').save(picture, format='PNG')
                    picture.seek(0)
                    asset = await routes.upload_image(draft.id, db, admin, UploadFile(file=picture, filename='canvas.png'))
                    image_id = uuid.UUID(asset['src'].rsplit('/', 1)[-1])
                    assert (await routes.read_image(draft.id, image_id, db, admin)).media_type == 'image/jpeg'
                    await routes.save_mail(draft.id, routes.DraftBody(revision=draft.revision, subject='Novità pronte', body_html=f'<p>Bozza rivista</p><img src="{asset["src"]}">'), db, admin)
                    release.title = 'Titolo cambiato'
                    await mailer.sync_release_draft(db, release)
                    assert draft.subject == 'Novità pronte'
                    directory_token = (await routes.list_directory(db, admin))['token']
                    exclude = [second.id]
                    answer = await routes.review_mail(draft.id, routes.DirectoryReviewBody(revision=draft.revision, excluded_ids=exclude, directory_token=directory_token), db, admin)
                    assert answer['count'] == 1 and answer['total'] == 2
                    assert draft.excluded_ids == [str(second.id)] and draft.approved_at is None
                    send = routes.SendBody(revision=draft.revision, excluded_ids=exclude, token=answer['token'])
                    selected[0] = {**selected[0], 'email': 'updated@example.org'}
                    with pytest.raises(HTTPException) as stale:
                        await routes.approve_mail(draft.id, send, db, admin)
                    assert stale.value.status_code == 409
                    selected[0] = {'id': str(first.id), 'email': first.email}
                    assert (await routes.approve_mail(draft.id, send, db, admin))['queued'] == 1
                    with pytest.raises(HTTPException) as duplicate:
                        await routes.approve_mail(draft.id, send, db, admin)
                    assert duplicate.value.status_code == 409
                    delivery = (await db.scalars(select(UpdateMailDelivery).where(UpdateMailDelivery.mail_id == draft.id))).one()
                    assert delivery.email == first.email and delivery.state == 'queued'
                    assert (await routes.get_mail(draft.id, db, admin))['counts'] == {'queued': 1}
                    sent.assert_not_awaited()
                finally:
                    await outer.rollback()
    finally:
        mailer.image_data.cache_clear()
        await engine.dispose()
