import json
import math
import re
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

Key = Annotated[str, Field(pattern=r"^[a-z][a-z0-9_-]{0,47}$")]
Label = Annotated[str, Field(min_length=1, max_length=100)]
FieldKind = Literal["text", "long_text", "number", "boolean", "json", "image", "file"]
Role = Literal["editor", "reviewer", "participant", "viewer"]
FieldValue = str | int | float | bool | list | dict | None
TEXT_LIMITS = {"text": 400, "long_text": 16000}
JSON_LIMIT = 64000
IMAGE_DATA_LIMIT = 600_000
_IMAGE_DATA = re.compile(r"^data:image/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$")


class PlatformField(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key: Key
    label: Label
    type: FieldKind
    required: bool = False


class PlatformCollection(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key: Key
    label: Label
    mode: Literal["content", "personal", "community"]
    fields: list[PlatformField] = Field(min_length=1, max_length=30)

    @model_validator(mode="after")
    def distinct_fields(self):
        if len({field.key for field in self.fields}) != len(self.fields):
            raise ValueError("Chiavi dei campi duplicate")
        return self

    def validate_values(self, values: dict, *, complete: bool) -> dict:
        """Server rule for every write. Messages say what the field accepts, so the app (and the assistant fixing it) can act."""
        fields = {field.key: field for field in self.fields}
        unknown = values.keys() - fields.keys()
        if unknown:
            raise ValueError(f"Campi non dichiarati in platform.json: {', '.join(sorted(unknown))}")
        cleaned = {}
        text_total = 0
        for key, field in fields.items():
            value = values.get(key)
            if value is None or (isinstance(value, str) and not value.strip()):
                if complete and field.required:
                    raise ValueError(f"Campo obbligatorio: {field.label}")
                continue
            if field.type in TEXT_LIMITS:
                limit = TEXT_LIMITS[field.type]
                if not isinstance(value, str):
                    raise ValueError(f"{field.label} ({key}) è {field.type}: serve una stringa"
                                     + (" — per elenchi o oggetti (quiz, domande) usa type json" if isinstance(value, (list, dict)) else ""))
                if len(value) > limit:
                    if value.lstrip()[:1] in ("[", "{"):
                        hint = " — sono dati strutturati: usa type json e passa l'array/oggetto senza JSON.stringify"
                    elif value.startswith("data:"):
                        hint = " — è un'immagine: usa type image"
                    else:
                        hint = " — per testi lunghi usa long_text" if field.type == "text" else ""
                    raise ValueError(f"{field.label} ({key}) è {field.type}: massimo {limit} caratteri, ricevuti {len(value)}{hint}")
                text_total += len(value)
            elif field.type == "number":
                if type(value) not in {int, float} or abs(value) > 10**15 or not math.isfinite(value):
                    raise ValueError(f"{field.label} ({key}) è number: serve un numero")
            elif field.type == "boolean":
                if type(value) is not bool:
                    raise ValueError(f"{field.label} ({key}) è boolean: serve true o false")
            elif field.type == "json":
                if isinstance(value, str):
                    try:
                        value = json.loads(value)
                    except ValueError:
                        raise ValueError(f"{field.label} ({key}) è json: passa l'array o l'oggetto così com'è (senza JSON.stringify)") from None
                if not isinstance(value, (list, dict)):
                    raise ValueError(f"{field.label} ({key}) è json: serve un array o un oggetto")
                size = len(json.dumps(value, ensure_ascii=False))
                if size > JSON_LIMIT:
                    raise ValueError(f"{field.label} ({key}): dati troppo grandi ({size} caratteri, massimo {JSON_LIMIT})")
            elif field.type == "image" and isinstance(value, str) and value.startswith("data:"):
                if len(value) > IMAGE_DATA_LIMIT or not _IMAGE_DATA.match(value):
                    raise ValueError(f"{field.label} ({key}): immagine non valida o troppo grande (data URL PNG/JPEG/WebP fino a ~450 KB)")
            else:
                try:
                    value = str(UUID(value)) if isinstance(value, str) else None
                except ValueError:
                    value = None
                if value is None:
                    raise ValueError(f"{field.label} ({key}) è {field.type}: serve l'id restituito da upload"
                                     + (" oppure un data URL di immagine" if field.type == "image" else ""))
            cleaned[key] = value
        if text_total > 30000:
            raise ValueError("Record troppo lungo: dividi il testo in più record")
        return cleaned


class PlatformBot(BaseModel):
    """A teacherbot of the platform owner's library, usable in the page through GolinelliAI.teacherbot."""
    model_config = ConfigDict(extra="forbid")
    id: UUID
    label: Label


class PlatformSchema(BaseModel):
    model_config = ConfigDict(extra="forbid")
    collections: list[PlatformCollection] = Field(min_length=1, max_length=20)
    events: list[Key] = Field(default_factory=list, max_length=30)
    teacherbots: list[PlatformBot] = Field(default_factory=list, max_length=5)

    @model_validator(mode="after")
    def distinct_keys(self):
        if len({collection.key for collection in self.collections}) != len(self.collections) or len(set(self.events)) != len(self.events):
            raise ValueError("Chiavi di raccolta o evento duplicate")
        if len({bot.id for bot in self.teacherbots}) != len(self.teacherbots):
            raise ValueError("Teacherbot duplicati")
        return self


class PlatformBotMessage(BaseModel):
    content: str = Field(min_length=1, max_length=8000)
    conversation_id: UUID | None = None
    history: list[dict[str, Any]] = Field(default_factory=list, max_length=24)


class PlatformCanvasItem(BaseModel):
    question: str = Field(min_length=1, max_length=1000)
    answer: str | None = Field(default=None, max_length=1000)
    correct_answer: str | None = Field(default=None, max_length=1000)
    correct: bool | None = None
    note: str | None = Field(default=None, max_length=1000)


class PlatformCanvasInput(BaseModel):
    title: str = Field(min_length=1, max_length=160)
    intro: str | None = Field(default=None, max_length=2000)
    items: list[PlatformCanvasItem] = Field(default_factory=list, max_length=30)
    request_id: UUID


class PlatformPublishInput(BaseModel):
    session_id: UUID | None = None


class PlatformSettings(BaseModel):
    active: bool
    session_access: bool


class PlatformMemberInput(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    role: Role


class PlatformRecordInput(BaseModel):
    values: dict[Key, FieldValue] = Field(max_length=30)
    request_id: UUID
    # content collections: a new record saved by the teacher is live at once unless created as a draft
    draft: bool = False


class PlatformStateInput(BaseModel):
    value: Any = None


class PlatformEventInput(BaseModel):
    action: Key
    item: str | None = Field(default=None, max_length=100)
    value: FieldValue = None
    request_id: UUID

    @model_validator(mode="after")
    def bounded_value(self):
        if isinstance(self.value, str) and len(self.value) > 120:
            raise ValueError("Dettaglio evento troppo lungo")
        if type(self.value) in {int, float} and (abs(self.value) > 10**15 or not math.isfinite(self.value)):
            raise ValueError("Dettaglio evento non valido")
        return self
