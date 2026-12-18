#!/usr/bin/env python3
"""Publish (or update) the teacher «Novità» release with its guided tour.

Every teacher sees the welcome popup once at the next login; each item with a
`tour_step` becomes a step of the guided tour (steps are defined in
frontend/src/lib/whatsNewTour.ts). Re-running updates the texts in place and
keeps the publication date, so teachers who already saw it are not asked again;
pass --republish to show it again to everyone.

    docker compose -p dev_golinelli_ai exec api python scripts/publish_whats_new.py --dry-run
    docker compose -p dev_golinelli_ai exec api python scripts/publish_whats_new.py
"""
import argparse
import asyncio
import json
import os
import sys
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from sqlalchemy import select

from app.core.database import AsyncSessionLocal
from app.models.changelog import PlatformChangelogRelease
from app.models.enums import UserRole
from app.models.user import User
from app.services.update_mails import sync_release_draft

VERSION_LABEL = "2026.12-novita-docenti"
TITLE = "Come si lavora in piattaforma adesso"
SUMMARY = "Sei novità da provare subito: il tour apre ogni sezione e ti guida passo passo, mentre fai tu. Puoi iniziare da qualsiasi sezione."


def _teacher_item(tour_step: str, title: str, description: str) -> dict:
    return {"category": "new", "audience": "teacher", "tour_step": tour_step, "title": title, "description": description}


ITEMS = [
    _teacher_item(
        "support-call",
        "Chiama Marino, il tuo assistente",
        "Gli parli a voce e lui ti risponde gesticolando, a mani libere. Fai la tua prima chiamata.",
    ),
    _teacher_item(
        "support-create",
        "Dalla chat ai Documenti",
        "Chiedi a Marino una pagina interattiva, provala e trasformala in una dispensa modificabile, con formule, codice e box colorati.",
    ),
    _teacher_item(
        "presentations",
        "Presentazioni: prima i contenuti, poi lo stile",
        "Apri lo studio delle presentazioni: scaletta con anteprima delle slide, temi tuoi, layout e assistente per ogni slide.",
    ),
    _teacher_item(
        "smart-canvas",
        "Canvas intelligente",
        "Apri una lavagna, incolla un'immagine e fai etichettare le sue parti all'assistente. Poi scontorno e modello 3D.",
    ),
    _teacher_item(
        "calendar-calls",
        "Calendario condiviso e videochiamate",
        "Crea un evento con la classe o con i colleghi e aggiungi la videochiamata con link d'invito.",
    ),
    _teacher_item(
        "tasks",
        "Compiti: il tema in scrittura autenticata",
        "Crea un compito «Tema»: gli studenti scrivono solo da tastiera e la consegna sigilla il testo.",
    ),
]


async def publish(dry_run: bool, republish: bool) -> None:
    async with AsyncSessionLocal() as db:
        release = (await db.execute(
            select(PlatformChangelogRelease).where(PlatformChangelogRelease.version_label == VERSION_LABEL)
        )).scalar_one_or_none()
        if release is None:
            admin = (await db.execute(
                select(User).where(User.role == UserRole.ADMIN, User.tenant_id.is_not(None)).order_by(User.created_at).limit(1)
            )).scalar_one_or_none()
            if admin is None:
                raise SystemExit("No admin with a tenant: create one first (scripts/create_admin.py).")
            release = PlatformChangelogRelease(
                tenant_id=admin.tenant_id, created_by_admin_id=admin.id, version_label=VERSION_LABEL,
                title=TITLE, items_json=[],
            )
            db.add(release)
            action = "create"
        else:
            action = "update"
        release.title = TITLE
        release.summary = SUMMARY
        release.items_json = ITEMS
        release.is_published = True
        if release.published_at is None or republish:
            release.published_at = datetime.now(timezone.utc)
        print(f"{action} {VERSION_LABEL}: {len(ITEMS)} items, published_at={release.published_at.isoformat()}")
        if dry_run:
            print(json.dumps(ITEMS, ensure_ascii=False, indent=2))
            await db.rollback()
            return
        await db.flush()
        await sync_release_draft(db, release)
        await db.commit()
        print(f"release id {release.id}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--republish", action="store_true", help="new publication date: every teacher sees the popup again")
    args = parser.parse_args()
    asyncio.run(publish(args.dry_run, args.republish))
