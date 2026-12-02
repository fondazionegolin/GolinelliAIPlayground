from pydantic_settings import BaseSettings
from typing import Optional
from functools import lru_cache


class Settings(BaseSettings):
    PROJECT_NAME: str = "EduAI Platform"
    VERSION: str = "1.0.0"
    API_V1_PREFIX: str = "/api/v1"
    
    # Database
    DATABASE_URL: str = "postgresql+asyncpg://eduai:eduai@localhost:5432/eduai"
    DATABASE_ECHO: bool = False
    # Per process: the multi-worker pool runs several processes, keep their total
    # below Postgres max_connections.
    DB_POOL_SIZE: int = 20
    DB_MAX_OVERFLOW: int = 10

    # Redis
    REDIS_URL: str = "redis://localhost:6379/0"

    # Process role. "gateway" (single process) owns the in-memory state: Socket.IO
    # connections, background jobs, the Toy LM queue. "pool" processes (several uvicorn
    # workers) only serve the stateless routes nginx sends them, and reach socket
    # clients through the Redis message queue.
    API_ROLE: str = "gateway"
    # Shared secret of the admin stress-test runner (app/loadtest). Empty = load-test headers ignored
    # (production): only with it set can a request ask for the simulated LLM (services/load_simulation.py).
    LOAD_TEST_SECRET: str = ""
    SOCKETIO_DEBUG_LOGS: bool = False

    # Public platform-health indicator. Set PLATFORM_HEALTH_OVERRIDE to
    # green/yellow/red during planned maintenance when automatic probes cannot
    # observe the host orchestration layer directly.
    PLATFORM_HEALTH_OVERRIDE: Optional[str] = None
    PLATFORM_HEALTH_MESSAGE: Optional[str] = None
    PLATFORM_GPU_REQUIRED: bool = False
    
    # JWT
    SECRET_KEY: str = "your-secret-key-change-in-production"
    ALGORITHM: str = "HS256"
    # Keep trusted browser sessions active for 30 days. Deployments can shorten
    # this window through ACCESS_TOKEN_EXPIRE_MINUTES when required.
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 60 * 24 * 30
    STUDENT_TOKEN_EXPIRE_HOURS: int = 24
    FEEDBACK_MCP_TOKEN_EXPIRE_DAYS: int = 180

    # Public OAuth web client ID; Google Workspace export uses short-lived browser tokens.
    GOOGLE_WORKSPACE_CLIENT_ID: str = ""
    
    # MinIO / S3
    MINIO_ENDPOINT: str = "localhost:9000"
    MINIO_ACCESS_KEY: str = "minioadmin"
    MINIO_SECRET_KEY: str = "minioadmin"
    MINIO_BUCKET: str = "eduai"
    MINIO_SECURE: bool = False
    
    # LLM Providers
    OPENAI_API_KEY: Optional[str] = None
    ANTHROPIC_API_KEY: Optional[str] = None
    DEEPSEEK_API_KEY: Optional[str] = None
    DEEPSEEK_BASE_URL: str = "https://api.deepseek.com"
    OPENROUTER_API_KEY: Optional[str] = None
    OPENROUTER_DEFAULT_MODEL: str = "openrouter/auto"
    GEMINI_API_KEY: Optional[str] = None
    OLLAMA_BASE_URL: str = "http://localhost:11434"
    GOLINELLI_IMAGE_API_KEY: Optional[str] = None
    GOLINELLI_IMAGE_API_URL: str = "https://image.golinelli.ai/api/v1"
    BFL_API_KEY: Optional[str] = None
    ELEVENLABS_API_KEY: Optional[str] = None
    ELEVENLABS_TTS_MODEL: str = "eleven_multilingual_v2"
    ELEVENLABS_COST_PER_1000_CHARS: float = 0.0  # Deprecated: standard rates live in voice_lab_billing.py
    MESHY_API_KEY: Optional[str] = None
    # Video Studio (admin testing): Runware API, https://runware.ai/docs
    RUNWARE_API_KEY: Optional[str] = None
    RUNWARE_IMAGE_MODEL: str = "google:nano-banana@2.1"
    # Background removal for smart-canvas cut-outs (verified 2026-12-02: BRIA RMBG 2.0, $0.0006 per image).
    RUNWARE_CUTOUT_MODEL: str = "runware:110@1"
    VIDEO_STUDIO_IMAGE_QUALITY: str = "medium"  # gpt-image quality: low | medium | high
    VIDEO_STUDIO_TTS_MODEL: str = "eleven_flash_v2_5"  # half the price of multilingual_v2, supports Italian
    RUNWARE_VIDEO_MODEL: str = "xai:grok-imagine@video-1.5-lite"
    OPENAI_IMAGE_MODEL: str = "gpt-image-2-2026-04-21"
    # Decisions API model for chat tool routing (image / slides / brochure / page)
    OPENAI_DECISIONS_MODEL: str = "gpt-6-luna"

    # OpenAI Realtime (voice interrogation chatbot — "interrogazione" profile)
    OPENAI_REALTIME_MODEL: str = "gpt-realtime-2.1-mini"
    OPENAI_REALTIME_VOICE: str = "marin"
    OPENAI_REALTIME_TRANSCRIBE_MODEL: str = "gpt-4o-mini-transcribe"
    # Teacherbot "inquiry" mode (investigative NPC interview). Must be a Realtime-API model (WebRTC /realtime/calls).
    # NOTE: gpt-live-1 is NOT usable here: it lives on the separate Live API (/v1/live/sessions).
    OPENAI_REALTIME_INQUIRY_MODEL: str = "gpt-realtime-2.1"
    # Cheap text LLM used to classify the student's intent each turn and to grade the final answer.
    INQUIRY_CLASSIFIER_PROVIDER: str = "openai"
    INQUIRY_CLASSIFIER_MODEL: str = ""
    INQUIRY_GENERATOR_MODEL: str = ""  # cast/clue drafting; empty = default chat model

    # Realtime voice (LiveKit)
    LIVEKIT_URL: Optional[str] = None
    LIVEKIT_API_KEY: Optional[str] = None
    LIVEKIT_API_SECRET: Optional[str] = None
    LIVEKIT_TOKEN_TTL_MINUTES: int = 90

    # External TURN server (coturn on turn.golinelli.ai)
    # TURN_HOST: hostname or IP of the coturn server (e.g. "turn.golinelli.ai")
    # TURN_PORT: TURNs/TLS port (default 5349); set to 3478 for plain UDP only
    # TURN_SECRET: must match coturn's `static-auth-secret` (use-auth-secret mode)
    # TURN_TTL_SECONDS: how long each generated credential is valid
    TURN_HOST: Optional[str] = None
    TURN_PORT: int = 5349
    TURN_SECRET: Optional[str] = None
    TURN_TTL_SECONDS: int = 86400
    
    # Default LLM settings
    DEFAULT_LLM_PROVIDER: str = "openai"
    DEFAULT_LLM_MODEL: str = "gpt-5.6-luna"

    # Coding Lab uses a stronger model for code/UI quality (overridable via env).
    CODING_LLM_PROVIDER: str = "anthropic"
    CODING_LLM_MODEL: str = "claude-sonnet-4-6"

    # Hardware compilation services
    PXT_COMPILER_URL: str = "http://pxt-compiler:8090"
    # Vibe Lab quality runner (Playwright + tsc). Empty = disabled: generation falls back to the static gate only.
    VIBE_QA_URL: str = ""
    # Instances whose Vibe Lab source links may be imported here (comma separated hosts). This instance is always allowed.
    VIBE_SOURCE_ALLOWED_HOSTS: str = "dev.golinelli.ai,playground.golinelli.ai"
    PXT_COMPILER_TIMEOUT_SECONDS: float = 180.0
    
    # Embedding
    EMBEDDING_MODEL: str = "text-embedding-3-small"
    EMBEDDING_DIMENSION: int = 1536
    
    # CORS
    CORS_ORIGINS: list[str] = [
        "http://localhost:3000",
        "http://localhost:5173",
        "http://localhost",
        "http://localhost:80",
        "https://playground.golinelli.ai",
        "http://playground.golinelli.ai",
        "https://golinelli.ai",
        "http://golinelli.ai",
        "https://dev.golinelli.ai",
        "http://dev.golinelli.ai",
    ]
    EXTRA_CORS_ORIGINS: list[str] = []  # Additional origins (e.g. staging URLs) via env var

    @property
    def all_cors_origins(self) -> list[str]:
        return self.CORS_ORIGINS + self.EXTRA_CORS_ORIGINS
    
    # Email SMTP (Google Workspace)
    SMTP_HOST: str = "smtp.gmail.com"
    SMTP_PORT: int = 587
    SMTP_USER: str = "a.saracino@fondazionegolinelli.it"
    SMTP_PASSWORD: str = ""  # App password from Google
    SMTP_FROM_EMAIL: str = "a.saracino@fondazionegolinelli.it"
    SMTP_FROM_NAME: str = "EduAI Platform"
    
    # Frontend URL for email links
    FRONTEND_URL: str = "https://playground.golinelli.ai"
    
    # Activation token expiry
    ACTIVATION_TOKEN_EXPIRE_HOURS: int = 72
    
    # File upload limits
    MAX_UPLOAD_SIZE_MB: int = 50
    DRIVE_MAX_UPLOAD_MB: int = 200
    DRIVE_QUOTA_MB: int = 10240
    OCR_MAX_UPLOAD_SIZE_MB: int = 20
    OCR_ENGINE: str = "auto"  # auto, paddle, trocr, tesseract
    OCR_LANGUAGE: str = "it"
    OCR_TROCR_MODEL: str = "microsoft/trocr-base-handwritten"
    ALLOWED_MIME_TYPES: list[str] = [
        "application/pdf",
        "application/msword",
        "text/markdown",
        "text/html",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "application/vnd.ms-powerpoint",
        "text/plain",
        "text/csv",
        "image/png",
        "image/jpeg",
        "image/gif",
        "image/webp",
        "application/json",
        "application/zip",
        "application/x-zip-compressed",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "application/vnd.ms-excel",
    ]
    
    class Config:
        env_file = ".env"
        case_sensitive = True


@lru_cache()
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
