"""Draft, review and delivery helpers for admin changelog emails."""

import asyncio
import hashlib
import hmac
import io
import json
import logging
import uuid
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from html import escape
from urllib.parse import urlsplit

from bs4 import BeautifulSoup
from email_validator import EmailNotValidError, validate_email
from PIL import Image, ImageOps
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert

from app.core.config import settings
from app.core.database import AsyncSessionLocal
from app.models.enums import UserRole
from app.models.update_mail import UpdateMail, UpdateMailDelivery
from app.models.user import User
from app.services.document_assist import sanitize_document_html
from app.services.email_service import email_service
from app.services.storage_service import storage_service

logger = logging.getLogger(__name__)

IMAGE_LIMIT = 12
IMAGE_BYTES = 8 * 1024 * 1024
CATEGORIES = {'new': 'Novità', 'improved': 'Miglioramenti', 'fixed': 'Correzioni'}
EXAMPLES = {
    'smart-canvas': ('Canvas intelligente', 'Una mappa del ciclo dell’acqua', '/teacher/smart-canvas',
        'Crea una lavagna e detta «Organizza evaporazione, condensazione e precipitazione in un flusso». Chiedi alla classe di aggiungere una freccia che chiuda il ciclo e di spiegare che cosa rappresenta.', ('canvas', 'lavagna')),
    'presentations': ('Documenti', 'Tre slide per spiegare un fenomeno', '/teacher/documents',
        'Crea una presentazione con tre slide sulle fasi lunari: una domanda iniziale, un diagramma e una verifica. Fai scegliere alla classe il diagramma più chiaro e chiedi di motivare la scelta.', ('presentazion', 'slides', 'powerpoint')),
    'support-create': ('Supporto Docente', 'Una scheda di studio interattiva', '/teacher',
        'Chiedi a Marino «Crea una pagina interattiva sul ciclo dell’acqua per la seconda media, con tre domande finali». Provala, poi usa Converti per ricavarne una dispensa modificabile.', ('supporto docente', 'marino', 'support chat')),
    'support-call': ('Supporto Docente', 'Ripassare un concetto a voce', '/teacher',
        'Avvia Voce live con Marino e chiedigli «Fammi una domanda alla volta sulle fasi lunari e dammi un indizio dopo ogni tentativo». Concludi scrivendo due frasi che riassumano il ripasso.', ('voce live', 'voce interattiva')),
    'tasks': ('Compiti', 'Un tema breve con consegna autenticata', '/teacher/sessions',
        'In una sessione crea un compito Tema con la traccia «Una scelta che ha cambiato l’esito di una storia». Chiedi un paragrafo di 150 parole con un fatto del testo e una motivazione personale.', ('compiti', 'scrittura autenticata')),
    'calendar-calls': ('Calendario', 'Un ripasso a gruppi in videochiamata', '/teacher',
        'Crea un evento di venti minuti con videochiamata. Assegna a ogni gruppo un concetto da spiegare in un minuto e raccogli una domanda di ripasso per gruppo.', ('calendario', 'videochiamat')),
}


def release_examples(release) -> list[dict]:
    items = release.items_json or []
    steps = {item.get('tour_step') for item in items}
    titles = ' '.join(item.get('title', '') for item in items).lower()
    return [dict(section=section, title=title, path=path, activity=activity) for key, (section, title, path, activity, terms) in EXAMPLES.items()
            if key in steps or any(term in titles for term in terms)]


def example_html(example: dict) -> str:
    href = escape(settings.FRONTEND_URL.rstrip('/') + example['path'], quote=True)
    return (f'<h3>{escape(example["title"])}</h3><p>{escape(example["activity"])}</p>'
            f'<p><a href="{href}">Apri {escape(example["section"])}</a></p>')


def release_content(release) -> tuple[str, str]:
    subject = ' '.join(f'Novità Golinelli.ai · {release.title}'.split())[:200]
    body = [f'<h1>{escape(release.title)}</h1>', f'<p>Aggiornamento {escape(release.version_label)}</p>']
    if release.summary:
        body.extend(f'<p>{escape(part)}</p>' for part in release.summary.splitlines() if part.strip())
    for key, label in CATEGORIES.items():
        items = [item for item in (release.items_json or []) if (item.get('category') or 'improved') == key]
        if items:
            body.extend([f'<h2>{label}</h2>', '<ul>'])
            for item in items:
                title = escape(item.get('title', ''))
                detail = escape(item.get('description', '')).replace('\n', '<br>')
                body.append(f'<li><p><strong>{title}</strong>{f"<br>{detail}" if detail and detail != title else ""}</p></li>')
            body.append('</ul>')
    examples = release_examples(release)
    if examples:
        body.extend(['<h2>Attività pronte da provare</h2>', *(example_html(example) for example in examples)])
    return subject, ''.join(body)


async def sync_release_draft(db, release):
    if not release.is_published:
        return
    subject, body = release_content(release)
    statement = insert(UpdateMail).values(tenant_id=release.tenant_id, release_id=release.id, subject=subject, body_html=body)
    await db.execute(statement.on_conflict_do_update(
        index_elements=[UpdateMail.release_id],
        set_={'subject': subject, 'body_html': body, 'revision': UpdateMail.revision + 1, 'updated_at': datetime.now(timezone.utc)},
        where=UpdateMail.approved_at.is_(None) & UpdateMail.edited.is_(False)
            & (UpdateMail.subject.is_distinct_from(subject) | UpdateMail.body_html.is_distinct_from(body)),
    ))


def normalize_email(value: str | None) -> str | None:
    try:
        return validate_email((value or '').strip(), check_deliverability=False, allow_smtputf8=False).ascii_email.casefold()
    except EmailNotValidError:
        return None


async def directory(db) -> list[dict]:
    users = await db.execute(select(User.id, User.email, User.first_name, User.last_name, User.institution).where(
        User.role == UserRole.TEACHER, User.is_active.is_(True), User.is_verified.is_(True), User.email.is_not(None),
    ).order_by(User.created_at, User.id))
    seen = set()
    recipients = []
    for user in users:
        email = normalize_email(user.email)
        if not email or email in seen:
            continue
        seen.add(email)
        name = ' '.join(filter(None, (user.first_name, user.last_name)))
        recipients.append(dict(id=str(user.id), email=email, name=name, institution=user.institution))
    return sorted(recipients, key=lambda row: (row['name'].casefold(), row['email']))


def audience_token(admin_id: uuid.UUID, recipients: list[dict], mail: UpdateMail | None = None) -> str:
    scope = [str(mail.id), mail.revision] if mail else ['directory']
    payload = json.dumps([*scope, str(admin_id), sorted((row['id'], row['email']) for row in recipients)])
    return hmac.new(settings.SECRET_KEY.encode(), payload.encode(), hashlib.sha256).hexdigest()


def image_url(mail_id, image_id) -> str:
    return f'{settings.API_V1_PREFIX}/admin/update-mails/{mail_id}/images/{image_id}'


def image_key(mail_id, image_id) -> str:
    return f'update-mail/{mail_id}/{image_id}.jpg'


def clean_body(raw: str, mail_id: uuid.UUID, images: list[dict]):
    soup = BeautifulSoup(sanitize_document_html(raw), 'html.parser')
    refs = {image_url(mail_id, image['id']): image['id'] for image in images}
    used = {}
    for tag in soup.find_all('img'):
        source = tag.get('src')
        if source not in refs:
            tag.decompose()
            continue
        used[source] = refs[source]
        try:
            width = max(80, min(int(tag['width']), 600)) if tag.get('width') else None
        except (ValueError, TypeError):
            width = None
        tag.attrs = {'src': source, 'alt': tag.get('alt', '')[:300], 'style': 'max-width:100%;height:auto;display:block;margin:12px 0'}
        if width is not None:
            tag['width'] = str(width)
    for link in soup.find_all('a'):
        href = link.get('href', '')
        try:
            parsed = urlsplit(href)
        except ValueError:
            parsed = None
        if href.startswith('/') and not href.startswith('//'):
            link['href'] = settings.FRONTEND_URL.rstrip('/') + href
        elif not parsed or not (parsed.scheme in {'https', 'http'} and parsed.netloc or parsed.scheme == 'mailto' and parsed.path):
            link.attrs.pop('href', None)
    return soup, used


def message_html(body: str) -> str:
    return ('<!doctype html><html lang="it"><head><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width, initial-scale=1"></head>'
            '<body style="margin:0;padding:16px;background:#f1f3f5">'
            '<table role="presentation" align="center" width="100%" cellpadding="0" cellspacing="0" '
            'style="max-width:640px;margin:auto;background:#fff"><tr><td '
            'style="padding:28px;font:16px/1.6 Arial,sans-serif;color:#20242a">'
            '<p style="margin:0 0 20px;font-size:17px;font-weight:bold">Golinelli.ai</p>'
            + body + '</td></tr></table></body></html>')


def encode_image(raw: bytes) -> bytes:
    with Image.open(io.BytesIO(raw)) as source:
        if source.format not in {'PNG', 'JPEG', 'WEBP', 'GIF'} or source.width * source.height > 25_000_000:
            raise ValueError('Formato o dimensioni immagine non supportati.')
        image = ImageOps.exif_transpose(source)
        image.thumbnail((1600, 1600))
        image = image.convert('RGBA')
        result = Image.new('RGB', image.size, 'white')
        result.paste(image, mask=image.getchannel('A'))
        buffer = io.BytesIO()
        result.save(buffer, 'JPEG', quality=86, optimize=True)
        return buffer.getvalue()


@lru_cache(maxsize=24)
def image_data(mail_id, image_id):
    return storage_service.download_file(image_key(mail_id, image_id))


async def deliver_next() -> bool:
    async with AsyncSessionLocal() as db:
        row = await db.scalar(select(UpdateMailDelivery).where(UpdateMailDelivery.state == 'queued')
                              .order_by(UpdateMailDelivery.updated_at, UpdateMailDelivery.id).limit(1).with_for_update(skip_locked=True))
        if not row:
            return False
        mail = await db.get(UpdateMail, row.mail_id)
        user = await db.get(User, row.recipient_id) if row.recipient_id else None
        if (not user or not user.is_active or not user.is_verified or user.role != UserRole.TEACHER
                or normalize_email(user.email) != row.email):
            row.state, row.error = 'skipped', 'Il destinatario non è più attivo o ha cambiato indirizzo.'
            await db.commit()
            return True
        job_id, mail_id, address = row.id, mail.id, row.email
        subject, body, images = mail.subject, mail.body_html, mail.images
        row.state = 'sending'
        await db.commit()
    try:
        soup, used = clean_body(body, mail_id, images)
        plain = soup.get_text('\n', strip=True)
        attachments = {}
        for tag in soup.find_all('img'):
            source = tag['src']
            image_id = used[source]
            cid = f'{image_id}@golinelli.ai'
            if cid not in attachments:
                attachments[cid] = await asyncio.to_thread(image_data, mail_id, image_id)
            tag['src'] = f'cid:{cid}'
        ok, error = await email_service.send_email_result(address, subject, message_html(str(soup)), plain, inline_images=attachments)
    except Exception:
        logger.exception('Could not render update mail delivery %s', job_id)
        ok, error = False, 'Impossibile preparare la mail o le immagini.'
    async with AsyncSessionLocal() as db:
        await db.execute(update(UpdateMailDelivery).where(UpdateMailDelivery.id == job_id, UpdateMailDelivery.state == 'sending')
                         .values(state='sent' if ok else 'failed', error=error))
        await db.commit()
    return True


async def delivery_loop():
    while True:
        try:
            async with AsyncSessionLocal() as db:
                await db.execute(update(UpdateMailDelivery).where(
                    UpdateMailDelivery.state == 'sending',
                    UpdateMailDelivery.updated_at < datetime.now(timezone.utc) - timedelta(minutes=10),
                ).values(state='uncertain', error='Invio interrotto. Verifica la consegna prima di un nuovo invio.'))
                await db.commit()
            while await deliver_next():
                await asyncio.sleep(0.25)
        except Exception:
            logger.exception('Could not process update mail queue')
        await asyncio.sleep(5)
