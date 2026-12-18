"""Preserve an original file alongside its editable draft."""

import asyncio
import hashlib
from uuid import UUID, uuid4

from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import StudentOrTeacher
from app.models.document_draft import DocumentDraft
from app.models.enums import OwnerType, Scope
from app.models.file import File
from app.services.document_conversion import import_document
from app.services.storage_service import storage_service


async def stage_document_import(
    db: AsyncSession, auth: StudentOrTeacher, filename: str, data: bytes, mime_type: str,
    session_id: UUID | None = None, *, csv_delimiter: str | None = None,
) -> tuple[DocumentDraft, File]:
    """Upload the source and stage both records for the caller's transaction."""
    owner = auth.student if auth.is_student else auth.teacher
    file_id = uuid4()
    storage_key = f"{owner.tenant_id}/documents/originals/{file_id}/{filename}"
    imported = await asyncio.to_thread(
        import_document, filename, data, mime_type, str(file_id), csv_delimiter=csv_delimiter,
    )
    ownership = {
        "tenant_id": owner.tenant_id,
        "owner_student_id": owner.id if auth.is_student else None,
        "owner_teacher_id": owner.id if auth.is_teacher else None,
        "session_id": auth.student.session_id if auth.is_student else session_id,
    }
    original = File(
        id=file_id,
        owner_type=OwnerType.STUDENT if auth.is_student else OwnerType.TEACHER,
        scope=Scope.USER,
        storage_key=storage_key,
        filename=filename,
        mime_type=mime_type,
        size_bytes=len(data),
        checksum_sha256=hashlib.sha256(data).hexdigest(),
        **ownership,
    )
    draft = DocumentDraft(
        id=uuid4(), title=imported.title, doc_type=imported.doc_type,
        content_json=imported.content_json, **ownership,
    )
    await asyncio.to_thread(storage_service.upload_file, storage_key, data, mime_type)
    db.add_all([original, draft])
    return draft, original
