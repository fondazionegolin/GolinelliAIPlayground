import re
from typing import Literal

from pydantic import BaseModel, Field, field_validator

from app.schemas.teacherbot import BotAvatarStyle, BotLiveVoiceSettings
from uuid import UUID

MARINO_ID = UUID("00000000-0000-4000-8000-000000000001")


class SupportChatSettings(BaseModel):
    avatar_enabled: bool = True
    avatar_style: BotAvatarStyle | None = Field(default_factory=lambda: BotAvatarStyle(model_id=MARINO_ID))
    live_voice_settings: BotLiveVoiceSettings = Field(default_factory=BotLiveVoiceSettings)
    # "elevenlabs": the assistant answers in text and ElevenLabs speaks it, whose character timings drive the avatar's lips.
    voice_engine: Literal["openai", "elevenlabs"] = "openai"
    eleven_voice_id: str | None = None
    eleven_stability: float = Field(default=0.5, ge=0, le=1)
    eleven_similarity: float = Field(default=0.75, ge=0, le=1)
    interaction: Literal["concise", "balanced", "proactive"] = "balanced"

    @field_validator("eleven_voice_id")
    @classmethod
    def _voice_id(cls, value: str | None) -> str | None:
        if value and not re.fullmatch(r"[A-Za-z0-9_-]{1,120}", value):
            raise ValueError("Identificativo voce non valido")
        return value or None


class SupportChatSettingsUpdate(SupportChatSettings):
    custom_prompt: str | None


class SupportChatSettingsResponse(SupportChatSettingsUpdate):
    default_prompt: str
