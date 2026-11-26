import math
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

Key = Annotated[str, Field(pattern=r"^[a-z][a-z0-9_-]{0,47}$")]
Label = Annotated[str, Field(min_length=1, max_length=100)]
FieldKind = Literal["text", "long_text", "number", "boolean", "image", "file"]
Role = Literal["editor", "reviewer", "participant", "viewer"]
FieldValue = str | int | float | bool | None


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
        fields = {field.key: field for field in self.fields}
        if values.keys() - fields.keys():
            raise ValueError("Campi sconosciuti nella raccolta")
        cleaned = {}
        for key, field in fields.items():
            value = values.get(key)
            if value is None or (isinstance(value, str) and not value.strip()):
                if complete and field.required:
                    raise ValueError(f"Campo obbligatorio: {field.label}")
                continue
            if field.type in {"text", "long_text"}:
                valid = isinstance(value, str) and len(value) <= (400 if field.type == "text" else 16000)
            elif field.type == "number":
                valid = type(value) in {int, float} and abs(value) <= 10**15 and math.isfinite(value)
            elif field.type == "boolean":
                valid = type(value) is bool
            else:
                try:
                    value = str(UUID(value)) if isinstance(value, str) else None
                except ValueError:
                    value = None
                valid = value is not None
            if not valid:
                raise ValueError(f"Valore non valido: {field.label}")
            cleaned[key] = value
        if sum(len(value) for value in cleaned.values() if isinstance(value, str)) > 30000:
            raise ValueError("Record troppo lungo")
        return cleaned


class PlatformSchema(BaseModel):
    model_config = ConfigDict(extra="forbid")
    collections: list[PlatformCollection] = Field(min_length=1, max_length=20)
    events: list[Key] = Field(default_factory=list, max_length=30)

    @model_validator(mode="after")
    def distinct_keys(self):
        if len({collection.key for collection in self.collections}) != len(self.collections) or len(set(self.events)) != len(self.events):
            raise ValueError("Chiavi di raccolta o evento duplicate")
        return self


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
