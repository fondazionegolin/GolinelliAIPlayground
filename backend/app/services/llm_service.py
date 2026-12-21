from typing import Callable, Optional, AsyncGenerator
from dataclasses import dataclass
import httpx
import base64
import uuid
import re
import io
import asyncio
from pathlib import Path
import logging
from openai import AsyncOpenAI, BadRequestError as OpenAIBadRequestError
from anthropic import AsyncAnthropic
from PIL import Image, ImageOps

from app.core.config import settings
from app.services import load_simulation

logger = logging.getLogger(__name__)

DEFAULT_OPENAI_CHAT_MODEL = "gpt-5.6-luna"
# OpenAI families that take max_completion_tokens and no temperature (the gpt-6 family follows gpt-5).
REASONING_OPENAI_PREFIXES = ("gpt-5", "gpt-6", "o1", "o3", "o4")
# OpenRouter hosts that serve these open models at very low latency (measured 2026-12-18: whole short reply < 0.7 s).
FAST_OPENROUTER_HOSTS: dict[str, tuple[str, ...]] = {"openai/gpt-oss-120b": ("groq", "cerebras")}
LEGACY_OPENAI_CHAT_MODELS = {"gpt-5.4-mini", "gpt-5-mini", "gpt-5-nano"}
GENERATED_IMAGE_MAX_SIDE = 1280
GENERATED_IMAGE_WEBP_QUALITY = 82


def default_model_for(provider: Optional[str] = None) -> str:
    """Default chat model of ``provider`` (the platform default, set by the admin, when the provider is the default one)."""
    if provider in (None, "", settings.DEFAULT_LLM_PROVIDER):
        return settings.DEFAULT_LLM_MODEL
    return {"openai": DEFAULT_OPENAI_CHAT_MODEL, "anthropic": "claude-haiku-4-5-20251001", "deepseek": "deepseek-v4-flash", "openrouter": settings.OPENROUTER_DEFAULT_MODEL}.get(provider, settings.DEFAULT_LLM_MODEL)


def normalize_llm_model(provider: Optional[str], model: Optional[str]) -> Optional[str]:
    if (provider in (None, "openai")) and model in LEGACY_OPENAI_CHAT_MODELS:
        return default_model_for("openai")
    return model


@dataclass
class LLMResponse:
    content: str
    provider: str
    model: str
    prompt_tokens: int
    completion_tokens: int
    confidence_score: Optional[float] = None


def _save_optimized_generated_image_sync(image_bytes: bytes, upload_dir: Path) -> str:
    """Persist a generated image in a web-friendly format and return its public path."""
    upload_dir.mkdir(parents=True, exist_ok=True)
    try:
        with Image.open(io.BytesIO(image_bytes)) as image:
            image = ImageOps.exif_transpose(image)
            if max(image.size) > GENERATED_IMAGE_MAX_SIDE:
                image.thumbnail((GENERATED_IMAGE_MAX_SIDE, GENERATED_IMAGE_MAX_SIDE), Image.Resampling.LANCZOS)
            has_alpha = image.mode in ("RGBA", "LA") or (image.mode == "P" and "transparency" in image.info)
            if has_alpha:
                image = image.convert("RGBA")
            else:
                image = image.convert("RGB")
            filename = f"{uuid.uuid4()}.webp"
            file_path = upload_dir / filename
            image.save(
                file_path,
                format="WEBP",
                quality=GENERATED_IMAGE_WEBP_QUALITY,
                method=6,
            )
            return f"/uploads/generated/{filename}"
    except Exception:
        logger.exception("Failed to optimize generated image; saving original bytes")
        filename = f"{uuid.uuid4()}.png"
        file_path = upload_dir / filename
        file_path.write_bytes(image_bytes)
        return f"/uploads/generated/{filename}"


async def _save_optimized_generated_image(image_bytes: bytes, upload_dir: Path) -> str:
    return await asyncio.to_thread(_save_optimized_generated_image_sync, image_bytes, upload_dir)


# ── Web-search intent detection ──────────────────────────────────────────────
# Matches messages that clearly need fresh/real-time data.
_WEB_SEARCH_RE = re.compile(
    r'\b('
    # Explicit requests to go online
    r'internet|online|on-line|sul web|nel web|dal web|in rete|su google|wikipedia'
    r'|search the web|search online|look it up|look up online|browse the web'
    # Italian temporal references
    r'|oggi|adesso|attuale|attualmente|corrente|correntemente'
    r'|recente|recenti|recentemente'
    r'|ultimo|ultima|ultimi|ultime'
    r'|aggiornato|aggiornati|aggiornata|aggiornate'
    r'|questa settimana|questo mese'
    r"|quest'anno"
    r'|ieri|stanotte|stamattina|stasera'
    # English temporal references
    r'|today|right now|current|currently|recent|recently|latest|newest'
    r'|this week|this month|this year|yesterday|tonight'
    # Italian news/live-data topics
    r'|notizie|notizia|news|meteo|prezzo|prezzi|quotazione|quotazioni'
    r'|borsa|mercato|evento|eventi|partita|partite|risultato|risultati'
    r'|classifica|campionato|chi ha vinto|è uscito|è uscita|è disponibile'
    r'|aggiornamento|comunicato|annuncio|dichiarazione'
    # English news/live-data topics
    r'|weather|forecast|price|stock|market|score|standings|championship'
    r'|breaking|announcement|release date|launch|just released|just announced'
    # Recency-implying questions
    r'|chi è (il|la|i|le) (?:attuale|nuovo|nuova|corrente)'
    r'|qual è (il|la) (?:attuale|corrente|ultimo|ultima)'
    r'|who is the (?:current|new|latest)'
    r'|what is the (?:current|latest|new|recent)'
    r'|when (?:did|will|is|are|was)'
    # Explicit year references covering the near-present window
    r'|202[456789]'
    r')\b',
    re.IGNORECASE,
)


def _needs_web_search(messages: list[dict]) -> bool:
    """Return True if the most recent user message likely needs real-time data."""
    for msg in reversed(messages):
        if msg.get('role') != 'user':
            continue
        content = msg.get('content', '')
        if isinstance(content, list):
            # multi-modal content: join text parts
            content = ' '.join(
                p.get('text', '') for p in content
                if isinstance(p, dict) and p.get('type') == 'text'
            )
        return bool(_WEB_SEARCH_RE.search(content or ''))
    return False


def _openai_supports_web_search(model: str) -> bool:
    """Reasoning models (o1/o3) cannot use web search; everything else can."""
    return not (model.startswith('o1') or model.startswith('o3'))


def _has_native_web_search(provider: str, model: str) -> bool:
    return provider == "anthropic" or (provider == "openai" and _openai_supports_web_search(model))


def _last_user_text(messages: list[dict]) -> str:
    for msg in reversed(messages):
        if msg.get('role') != 'user':
            continue
        content = msg.get('content', '')
        if isinstance(content, list):
            content = ' '.join(p.get('text', '') for p in content if isinstance(p, dict) and p.get('type') == 'text')
        return str(content or '')
    return ''


async def _with_search_results(system_prompt: Optional[str], messages: list[dict]) -> Optional[str]:
    """Providers without a built-in web search tool (DeepSeek, Gemini, OpenRouter, Ollama, OpenAI o-series) get
    fresh search results in the system prompt instead, so they can answer with sources rather than refusing."""
    from app.services.web_search_service import web_search_service

    query = re.sub(r'\s+', ' ', _last_user_text(messages)).strip()[:300]
    if not query:
        return system_prompt
    results = await web_search_service.search(query, num_results=5)
    if not results:
        return system_prompt
    sources = "\n".join(f"[{i}] {r.title} — {r.url}\n{r.snippet}" for i, r in enumerate(results, 1))
    block = (
        "\n\n[RISULTATI DI RICERCA WEB] Hai accesso a Internet tramite questa ricerca, eseguita ora per l'ultima "
        "domanda dell'utente. Usa questi risultati per rispondere, cita le fonti con il loro URL e non dire che non "
        "puoi accedere a Internet. Se i risultati non bastano, dillo.\n" + sources
    )
    return (system_prompt or "") + block


# Appended to every chat/generation system prompt. Many platform prompts are written in Italian and
# several say "rispondi in italiano"; without this the models answer in Italian even when the
# person writes to them in English.
LANGUAGE_RULE_MARKER = "[LANGUAGE POLICY]"
LANGUAGE_RULE = (
    f"\n\n{LANGUAGE_RULE_MARKER} Write all natural-language output (explanations, reasoning, chat replies, "
    "comments, UI text you generate) in the language the end user wrote in: use the language of the user's own "
    "words in their most recent message or brief, ignoring the platform's instruction scaffolding, which may be in "
    "Italian. If the user writes in English, reply in English even if these instructions say Italian. "
    "Fall back to Italian only when the user's language is unclear. Never translate code, identifiers, file "
    "paths, JSON keys or required output formats."
)


def with_language_rule(system_prompt: Optional[str]) -> str:
    base = system_prompt or ""
    return base if LANGUAGE_RULE_MARKER in base else base + LANGUAGE_RULE


# Appended to every multi-turn conversation (all chatbots: teacher support, student tutor, teacherbots, ...).
# Users often change task inside one chat; without this the model keeps editing or continuing the first piece of work.
FOCUS_RULE_MARKER = "[CONVERSATION FOCUS]"
FOCUS_RULE = (
    f"\n\n{FOCUS_RULE_MARKER} A single chat can move through several unrelated tasks. The user's most recent "
    "message defines the current task. When it starts something new (a different artifact, topic or goal), switch to "
    "it fully and do not carry over the content, format or constraints of earlier work unless the user asks for them. "
    "A follow-up without an explicit object ('change it', 'make it shorter', 'add a section', 'modificalo', "
    "'aggiungi...') refers to the most recent piece of work, never to an older one; when the user names an earlier "
    "piece explicitly, work on that one. Keep the earlier turns as background so you can return to them when the "
    "user refers back, and if it is genuinely unclear which piece of work is meant, ask one short question."
)


def with_conversation_rules(system_prompt: Optional[str], messages: list[dict]) -> str:
    """Language rule always; the focus rule only for real multi-turn chats (two or more user turns)."""
    base = with_language_rule(system_prompt)
    user_turns = sum(1 for m in messages if m.get("role") == "user")
    if user_turns < 2 or FOCUS_RULE_MARKER in base:
        return base
    return base + FOCUS_RULE


class LLMService:
    def __init__(self):
        self.openai_client = None
        self.anthropic_client = None
        self.deepseek_client = None
        self.openrouter_client = None
        if settings.OPENROUTER_API_KEY:
            from app.services.openrouter import BASE_URL
            self.openrouter_client = AsyncOpenAI(api_key=settings.OPENROUTER_API_KEY, base_url=BASE_URL)
        
        if settings.OPENAI_API_KEY:
            self.openai_client = AsyncOpenAI(api_key=settings.OPENAI_API_KEY)
        
        if settings.ANTHROPIC_API_KEY:
            self.anthropic_client = AsyncAnthropic(api_key=settings.ANTHROPIC_API_KEY)

        if settings.DEEPSEEK_API_KEY:
            self.deepseek_client = AsyncOpenAI(
                api_key=settings.DEEPSEEK_API_KEY,
                base_url=settings.DEEPSEEK_BASE_URL,
            )

        self.gemini_client = None
        if settings.GEMINI_API_KEY:
            self.gemini_client = AsyncOpenAI(
                api_key=settings.GEMINI_API_KEY,
                base_url="https://generativelanguage.googleapis.com/v1beta/openai/",
            )
    
    async def generate(
        self,
        messages: list[dict],
        system_prompt: Optional[str] = None,
        provider: Optional[str] = None,
        model: Optional[str] = None,
        temperature: float = 0.7,
        max_tokens: int = 2048,
        allow_web_search: bool = True,
        anthropic_options: Optional[dict] = None,
    ) -> LLMResponse:
        """``anthropic_options`` (e.g. ``thinking``, ``output_config``) is forwarded to Anthropic only."""
        sim = load_simulation.active()
        if sim is not None:  # admin stress test: no provider call, realistic timing
            text = await load_simulation.complete(messages, system_prompt, sim)
            return LLMResponse(content=text, provider=provider or settings.DEFAULT_LLM_PROVIDER, model=model or "",
                               prompt_tokens=sum(len(str(m.get("content", ""))) for m in messages) // 4, completion_tokens=len(text) // 4)
        system_prompt = with_conversation_rules(system_prompt, messages)
        provider = provider or settings.DEFAULT_LLM_PROVIDER
        model = model or default_model_for(provider)
        model = normalize_llm_model(provider, model) or model
        use_web_search = allow_web_search and _needs_web_search(messages)
        if use_web_search:
            logger.info("Web search enabled for %s/%s", provider, model)
            if not _has_native_web_search(provider, model):
                system_prompt = await _with_search_results(system_prompt, messages)

        if provider == "openai":
            return await self._generate_openai(messages, system_prompt, model, temperature, max_tokens, use_web_search)
        elif provider == "anthropic":
            return await self._generate_anthropic(messages, system_prompt, model, temperature, max_tokens, use_web_search,
                                                  options=anthropic_options)
        elif provider == "deepseek":
            return await self._generate_deepseek(messages, system_prompt, model, temperature, max_tokens)
        elif provider == "gemini":
            return await self._generate_gemini(messages, system_prompt, model, temperature, max_tokens)
        elif provider == "openrouter":
            return await self._generate_openrouter(messages, system_prompt, model, temperature, max_tokens)
        elif provider == "ollama":
            return await self._generate_ollama(messages, system_prompt, model, temperature, max_tokens)
        else:
            raise ValueError(f"Unknown provider: {provider}")
    
    async def _generate_openai(
        self,
        messages: list[dict],
        system_prompt: Optional[str],
        model: str,
        temperature: float,
        max_tokens: int,
        use_web_search: bool = False,
    ) -> LLMResponse:
        if not self.openai_client:
            raise RuntimeError("OpenAI client not configured")

        formatted_messages = []
        if system_prompt:
            formatted_messages.append({"role": "system", "content": system_prompt})
        formatted_messages.extend(messages)

        # Search-preview models have been retired. Keep the configured model and
        # invoke the first-party web_search tool through the Responses API.
        if use_web_search and _openai_supports_web_search(model):
            response = await self.openai_client.responses.create(
                model=model,
                instructions=system_prompt,
                input=messages,
                tools=[{"type": "web_search"}],
                max_output_tokens=max_tokens,
            )
            usage = response.usage
            content = response.output_text or ""
            if not content.strip():
                incomplete_reason = getattr(getattr(response, "incomplete_details", None), "reason", None)
                suffix = f": {incomplete_reason}" if incomplete_reason else ""
                raise RuntimeError(f"OpenAI web search returned no text{suffix}")
            return LLMResponse(
                content=content,
                provider="openai",
                model=model,
                prompt_tokens=getattr(usage, "input_tokens", 0) or 0,
                completion_tokens=getattr(usage, "output_tokens", 0) or 0,
            )

        is_o_series = model.startswith(REASONING_OPENAI_PREFIXES)

        if is_o_series:
            response = await self.openai_client.chat.completions.create(
                model=model,
                messages=formatted_messages,
                max_completion_tokens=max_tokens,
            )
        else:
            response = await self.openai_client.chat.completions.create(
                model=model,
                messages=formatted_messages,
                temperature=temperature,
                max_tokens=max_tokens,
            )

        return LLMResponse(
            content=response.choices[0].message.content or "",
            provider="openai",
            model=model,
            prompt_tokens=response.usage.prompt_tokens,
            completion_tokens=response.usage.completion_tokens,
        )
    
    async def _generate_anthropic(
        self,
        messages: list[dict],
        system_prompt: Optional[str],
        model: str,
        temperature: float,
        max_tokens: int,
        use_web_search: bool = False,
        options: Optional[dict] = None,
    ) -> LLMResponse:
        if not self.anthropic_client:
            raise RuntimeError("Anthropic client not configured")

        # Anthropic SDK 1.x no longer accepts sampling parameters for current
        # models. Keep the argument in our provider-neutral interface, but do
        # not forward it to messages.create().
        _ = temperature
        kwargs: dict = dict(options or {})
        if use_web_search:
            kwargs["tools"] = [{"type": "web_search_20260209", "name": "web_search", "max_uses": 3, "allowed_callers": ["direct"]}]

        response = await self.anthropic_client.messages.create(
            model=model,
            system=system_prompt or "",
            messages=messages,
            max_tokens=max_tokens,
            **kwargs,
        )

        # With web search the response contains tool_use + web_search_tool_result blocks
        # in addition to text blocks — extract only the text.
        text_content = ' '.join(
            block.text for block in response.content
            if hasattr(block, 'text') and getattr(block, 'type', '') == 'text'
        )

        return LLMResponse(
            content=text_content,
            provider="anthropic",
            model=model,
            prompt_tokens=response.usage.input_tokens,
            completion_tokens=response.usage.output_tokens,
        )
    
    async def _generate_ollama(
        self,
        messages: list[dict],
        system_prompt: Optional[str],
        model: str,
        temperature: float,
        max_tokens: int,
    ) -> LLMResponse:
        formatted_messages = []
        if system_prompt:
            formatted_messages.append({"role": "system", "content": system_prompt})
        formatted_messages.extend(messages)

        resolved_model = await self._resolve_ollama_model_name(model)
        
        async with httpx.AsyncClient() as client:
            response = await client.post(
                f"{settings.OLLAMA_BASE_URL}/api/chat",
                json={
                    "model": resolved_model,
                    "messages": formatted_messages,
                    "options": {
                        "temperature": temperature,
                        "num_predict": max_tokens,
                    },
                    "stream": False,
                },
                timeout=120.0,
            )
            response.raise_for_status()
            data = response.json()
        
        return LLMResponse(
            content=data["message"]["content"],
            provider="ollama",
            model=resolved_model,
            prompt_tokens=data.get("prompt_eval_count", 0),
            completion_tokens=data.get("eval_count", 0),
        )

    async def _generate_deepseek(
        self,
        messages: list[dict],
        system_prompt: Optional[str],
        model: str,
        temperature: float,
        max_tokens: int,
    ) -> LLMResponse:
        if not self.deepseek_client:
            raise RuntimeError("DeepSeek client not configured")

        formatted_messages = []
        if system_prompt:
            formatted_messages.append({"role": "system", "content": system_prompt})
        formatted_messages.extend(messages)

        response = await self.deepseek_client.chat.completions.create(
            model=model,
            messages=formatted_messages,
            temperature=temperature,
            max_tokens=max_tokens,
        )

        usage = response.usage
        return LLMResponse(
            content=response.choices[0].message.content,
            provider="deepseek",
            model=model,
            prompt_tokens=usage.prompt_tokens if usage else 0,
            completion_tokens=usage.completion_tokens if usage else 0,
        )

    async def _generate_gemini(
        self,
        messages: list[dict],
        system_prompt: Optional[str],
        model: str,
        temperature: float,
        max_tokens: int,
    ) -> LLMResponse:
        if not self.gemini_client:
            raise RuntimeError("Gemini client not configured")

        formatted_messages = []
        if system_prompt:
            formatted_messages.append({"role": "system", "content": system_prompt})
        formatted_messages.extend(messages)

        response = await self.gemini_client.chat.completions.create(
            model=model,
            messages=formatted_messages,
            temperature=temperature,
            max_tokens=max_tokens,
        )

        usage = response.usage
        return LLMResponse(
            content=response.choices[0].message.content,
            provider="gemini",
            model=model,
            prompt_tokens=usage.prompt_tokens if usage else 0,
            completion_tokens=usage.completion_tokens if usage else 0,
        )

    async def _generate_openrouter(self, messages, system_prompt, model, temperature, max_tokens) -> LLMResponse:
        if not self.openrouter_client:
            raise RuntimeError("OPENROUTER_API_KEY non configurata nel file .env")
        formatted = ([{"role": "system", "content": system_prompt}] if system_prompt else []) + messages
        response = await self.openrouter_client.chat.completions.create(
            model=model, messages=formatted, temperature=temperature, max_tokens=max_tokens,
        )
        if not response.choices or not response.choices[0].message.content:
            raise RuntimeError("OpenRouter non ha restituito una risposta testuale")
        usage = response.usage
        return LLMResponse(content=response.choices[0].message.content, provider="openrouter", model=model,
                           prompt_tokens=usage.prompt_tokens if usage else 0,
                           completion_tokens=usage.completion_tokens if usage else 0)

    async def _stream_openrouter(self, messages, system_prompt, model, temperature, max_tokens, reasoning_sink=None, thinking=None):
        if not self.openrouter_client:
            raise RuntimeError("OPENROUTER_API_KEY non configurata nel file .env")
        formatted = ([{"role": "system", "content": system_prompt}] if system_prompt else []) + messages
        # Reasoning models on OpenRouter (GLM, Qwen, ...) spend max_tokens on hidden thinking and can
        # finish with zero answer text. thinking=False asks for minimal effort (some models refuse to
        # fully disable reasoning, so "low" rather than "enabled: false").
        extras = [{"reasoning": {"effort": "low"}}, {}] if thinking is False else [{"reasoning": {"effort": "high"}}, {}] if thinking is True else [{}]
        if fast_hosts := FAST_OPENROUTER_HOSTS.get(model):
            # Same model, served by low-latency inference hardware first (others stay as fallback).
            extras = [{**extra, "provider": {"order": list(fast_hosts), "allow_fallbacks": True}} for extra in extras]
        stream = None
        for i, extra in enumerate(extras):
            try:
                stream = await self.openrouter_client.chat.completions.create(
                    model=model, messages=formatted, temperature=temperature, max_tokens=max_tokens,
                    stream=True, **({"extra_body": extra} if extra else {}),
                )
                break
            except Exception as exc:
                if i == len(extras) - 1:
                    raise
                logger.info("openrouter %s rejected reasoning option (%s); retrying without", model, exc)
        emitted = False
        finish = None
        try:
            async for chunk in stream:
                if not chunk.choices:
                    continue
                choice = chunk.choices[0]
                delta = choice.delta
                if getattr(choice, "finish_reason", None):
                    finish = choice.finish_reason
                reasoning = getattr(delta, "reasoning", None) or (getattr(delta, "model_extra", None) or {}).get("reasoning")
                if reasoning and reasoning_sink:
                    reasoning_sink(reasoning)
                if delta.content:
                    emitted = True
                    yield delta.content
        finally:
            await stream.close()
        if finish == "length":
            logger.warning("openrouter %s hit max_tokens (emitted_text=%s)", model, emitted)
        if not emitted:
            raise RuntimeError(f"OpenRouter {model} returned no answer text (finish_reason={finish}); the reasoning budget probably consumed max_tokens")

    async def _resolve_ollama_model_name(self, model: str) -> str:
        """Resolve short model aliases (e.g. mistral-nemo) to installed Ollama tags."""
        try:
            async with httpx.AsyncClient() as client:
                response = await client.get(
                    f"{settings.OLLAMA_BASE_URL}/api/tags",
                    timeout=10.0,
                )
                response.raise_for_status()
                data = response.json()
        except Exception as exc:
            logger.warning("Ollama model resolution skipped for '%s': %s", model, exc)
            return model

        installed = [m.get("name", "") for m in data.get("models", []) if m.get("name")]
        if not installed:
            return model

        if model in installed:
            return model

        if ":" not in model:
            latest_candidate = f"{model}:latest"
            if latest_candidate in installed:
                return latest_candidate
            for installed_model in installed:
                if installed_model.startswith(f"{model}:"):
                    return installed_model

        return model
    
    async def generate_stream(
        self,
        messages: list[dict],
        system_prompt: Optional[str] = None,
        provider: Optional[str] = None,
        model: Optional[str] = None,
        temperature: float = 0.7,
        max_tokens: int = 2048,
        allow_web_search: bool = True,
        reasoning_sink: Optional[Callable[[str], None]] = None,
        thinking: Optional[bool] = None,
    ) -> AsyncGenerator[str, None]:
        """Yield answer text chunks. `thinking=False` turns off the hidden thinking phase of
        DeepSeek reasoning models (ignored by other providers). `reasoning_sink`, when given, receives the model's hidden
        thinking text (DeepSeek reasoning models) so callers can show progress during long,
        otherwise silent thinking phases."""
        sim = load_simulation.active()
        if sim is not None:  # admin stress test: no provider call, realistic timing
            async for chunk in load_simulation.stream(messages, system_prompt, sim):
                yield chunk
            return
        system_prompt = with_conversation_rules(system_prompt, messages)
        provider = provider or settings.DEFAULT_LLM_PROVIDER
        model = model or default_model_for(provider)
        use_web_search = allow_web_search and _needs_web_search(messages)
        if use_web_search:
            logger.info("Web search enabled (stream) for %s/%s", provider, model)
            if not _has_native_web_search(provider, model):
                system_prompt = await _with_search_results(system_prompt, messages)

        if provider == "openai":
            source = self._stream_openai(messages, system_prompt, model, temperature, max_tokens, use_web_search, thinking)
        elif provider == "anthropic":
            source = self._stream_anthropic(messages, system_prompt, model, temperature, max_tokens, use_web_search)
        elif provider == "deepseek":
            source = self._stream_deepseek(messages, system_prompt, model, temperature, max_tokens, reasoning_sink, thinking)
        elif provider == "gemini":
            source = self._stream_gemini(messages, system_prompt, model, temperature, max_tokens)
        elif provider == "openrouter":
            source = self._stream_openrouter(messages, system_prompt, model, temperature, max_tokens, reasoning_sink, thinking)
        else:
            response = await self.generate(messages, system_prompt, provider, model, temperature, max_tokens)
            yield response.content
            return
        try:
            async for chunk in source:
                yield chunk
        finally:
            # Closing the outer iterator must close the provider immediately, including when a
            # caller abandons a stream between chunks rather than cancelling an in-flight read.
            await source.aclose()

    async def _stream_openai(
        self,
        messages: list[dict],
        system_prompt: Optional[str],
        model: str,
        temperature: float,
        max_tokens: int,
        use_web_search: bool = False,
        thinking: Optional[bool] = None,
    ) -> AsyncGenerator[str, None]:
        if not self.openai_client:
            raise RuntimeError("OpenAI client not configured")

        formatted_messages = []
        if system_prompt:
            formatted_messages.append({"role": "system", "content": system_prompt})
        formatted_messages.extend(messages)

        if use_web_search and _openai_supports_web_search(model):
            stream = await self.openai_client.responses.create(
                model=model,
                instructions=system_prompt,
                input=messages,
                tools=[{"type": "web_search"}],
                max_output_tokens=max_tokens,
                stream=True,
            )
            emitted_text = False
            try:
                async for event in stream:
                    if event.type == "response.output_text.delta":
                        emitted_text = True
                        yield event.delta
            finally:
                await stream.close()
            if not emitted_text:
                raise RuntimeError("OpenAI web search returned no text")
            return

        is_o_series = model.startswith(REASONING_OPENAI_PREFIXES)

        if is_o_series:
            request = {"model": model, "messages": formatted_messages, "max_completion_tokens": max_tokens, "stream": True}
            if thinking is False:
                # Live voice: no silent reasoning before the first word. Not every model accepts "none".
                try:
                    stream = await self.openai_client.chat.completions.create(**request, reasoning_effort="none")
                except OpenAIBadRequestError as exc:
                    if "reasoning_effort" not in str(exc):
                        raise
                    stream = await self.openai_client.chat.completions.create(**request)
            else:
                stream = await self.openai_client.chat.completions.create(**request)
        else:
            stream = await self.openai_client.chat.completions.create(
                model=model,
                messages=formatted_messages,
                temperature=temperature,
                max_tokens=max_tokens,
                stream=True,
            )

        try:
            async for chunk in stream:
                if chunk.choices and chunk.choices[0].delta and chunk.choices[0].delta.content:
                    yield chunk.choices[0].delta.content
        finally:
            await stream.close()

    
    async def _stream_anthropic(
        self,
        messages: list[dict],
        system_prompt: Optional[str],
        model: str,
        temperature: float,
        max_tokens: int,
        use_web_search: bool = False,
    ) -> AsyncGenerator[str, None]:
        if not self.anthropic_client:
            raise RuntimeError("Anthropic client not configured")

        # See _generate_anthropic: messages.stream() uses the same SDK 1.x
        # request shape and rejects temperature as an unexpected keyword.
        _ = temperature
        kwargs: dict = {}
        if use_web_search:
            kwargs["tools"] = [{"type": "web_search_20260209", "name": "web_search", "max_uses": 3, "allowed_callers": ["direct"]}]

        async with self.anthropic_client.messages.stream(
            model=model,
            system=system_prompt or "",
            messages=messages,
            max_tokens=max_tokens,
            **kwargs,
        ) as stream:
            # .text_stream filters out tool-use / web-search-result blocks automatically
            async for text in stream.text_stream:
                yield text

    async def _stream_deepseek(
        self,
        messages: list[dict],
        system_prompt: Optional[str],
        model: str,
        temperature: float,
        max_tokens: int,
        reasoning_sink: Optional[Callable[[str], None]] = None,
        thinking: Optional[bool] = None,
    ) -> AsyncGenerator[str, None]:
        if not self.deepseek_client:
            raise RuntimeError("DeepSeek client not configured")

        formatted_messages = []
        if system_prompt:
            formatted_messages.append({"role": "system", "content": system_prompt})
        formatted_messages.extend(messages)

        stream = await self.deepseek_client.chat.completions.create(
            model=model,
            messages=formatted_messages,
            temperature=temperature,
            max_tokens=max_tokens,
            stream=True,
            **({"extra_body": {"thinking": {"type": "disabled"}}} if thinking is False else {}),
        )

        try:
            async for chunk in stream:
                delta = chunk.choices[0].delta if chunk.choices else None
                if not delta:
                    continue
                thinking = getattr(delta, "reasoning_content", None)
                if thinking and reasoning_sink:
                    reasoning_sink(thinking)
                if delta.content:
                    yield delta.content
        finally:
            await stream.close()


    async def _stream_gemini(
        self,
        messages: list[dict],
        system_prompt: Optional[str],
        model: str,
        temperature: float,
        max_tokens: int,
    ) -> AsyncGenerator[str, None]:
        if not self.gemini_client:
            raise RuntimeError("Gemini client not configured")

        formatted_messages = []
        if system_prompt:
            formatted_messages.append({"role": "system", "content": system_prompt})
        formatted_messages.extend(messages)

        stream = await self.gemini_client.chat.completions.create(
            model=model,
            messages=formatted_messages,
            temperature=temperature,
            max_tokens=max_tokens,
            stream=True,
        )

        try:
            async for chunk in stream:
                if chunk.choices and chunk.choices[0].delta and chunk.choices[0].delta.content:
                    yield chunk.choices[0].delta.content
        finally:
            await stream.close()


    async def compute_embeddings(self, texts: list[str]) -> list[list[float]]:
        if not self.openai_client:
            raise RuntimeError("OpenAI client not configured for embeddings")
        
        response = await self.openai_client.embeddings.create(
            model=settings.EMBEDDING_MODEL,
            input=texts,
        )
        
        return [item.embedding for item in response.data]
    
    async def generate_image(
        self,
        prompt: str,
        size: str = "1024x1024",
        quality: str = "standard",
        style: str = "vivid",
        provider: Optional[str] = None,
        image_base64: Optional[str] = None, # For image-to-image
        strength: float = 0.8,
    ) -> str:
        """Generate an image using BFL (Flux), DALL-E 3 or Golinelli API"""
        provider = provider or settings.OPENAI_IMAGE_MODEL
        if "/" in provider:  # OpenRouter slug chosen in Admin → Modelli (vendor/model)
            return await self._generate_image_openrouter(prompt, size, provider, image_base64)

        # BFL Models
        bfl_models = [
            "flux-pro-1.1", "flux-pro", "flux-dev", "flux-schnell", 
            "flux-pro-1.1-ultra", "flux-pro-fill", "flux-pro-canny", 
            "flux-pro-depth", "flux-pro-redaction",
            "flux-2-pro", "flux-2-dev", "flux-2-klein", "flux-2-max", "flux-2-flex"
        ]
        
        is_gpt_image = provider.startswith("gpt-image") or provider == settings.OPENAI_IMAGE_MODEL

        # Image-to-image: only gpt-image (images.edit) and FLUX.2 (input_image) really edit a
        # source picture. dall-e / schnell / sdxl ignore it, so route those to the OpenAI editor.
        if image_base64 and not is_gpt_image and not provider.startswith("flux-2"):
            provider = settings.OPENAI_IMAGE_MODEL
            is_gpt_image = True

        if provider in bfl_models or provider.startswith("flux-"):
            return await self._generate_image_bfl(prompt, size, model=provider, image_base64=image_base64, strength=strength)
        
        golinelli_models = ["sdxl", "sd-turbo"]
        if provider in golinelli_models:
            return await self._generate_image_flux(prompt, size, model=provider)
        
        if provider == "dall-e":
            return await self._generate_image_dalle(prompt, size, quality, style)

        if is_gpt_image:
            if image_base64:
                return await self._edit_image_gpt_image(prompt, image_base64, size, model=provider)
            return await self._generate_image_gpt_image_1(prompt, size, model=provider)

        # Fallback to BFL schnell
        return await self._generate_image_bfl(prompt, size, model="flux-schnell")

    async def _generate_image_openrouter(self, prompt: str, size: str, model: str, image_base64: Optional[str] = None) -> str:
        """One image from an OpenRouter image model (optionally from a source picture), saved locally like the others."""
        import base64 as _base64
        from app.services import openrouter

        refs = [_base64.b64decode(image_base64)] if image_base64 else None
        data, _mime, _cost = await openrouter.generate_image(model, prompt, size, references=refs)
        return await _save_optimized_generated_image(data, Path("/app/uploads/generated"))

    async def _generate_image_bfl(
        self,
        prompt: str,
        size: str = "1024x1024",
        model: str = "flux-schnell",
        image_base64: Optional[str] = None,
        strength: float = 0.8,
    ) -> str:
        """Generate an image using Black Forest Labs API (asynchronous)"""
        if not settings.BFL_API_KEY:
            # Fallback to Golinelli if BFL key missing
            logger.warning("BFL_API_KEY not configured, falling back to Golinelli API")
            return await self._generate_image_flux(prompt, size, model="flux-schnell")

        # Map frontend model names to BFL endpoint names
        model_map = {
            "flux-pro-1.1": "flux-pro-1.1",
            "flux-pro": "flux-pro-1.0",
            "flux-dev": "flux-dev",
            "flux-schnell": "flux-schnell",
            "flux-pro-1.1-ultra": "flux-pro-1.1-ultra",
            "flux-2-pro": "flux-2-pro",
            "flux-2-dev": "flux-2-dev",
            "flux-2-klein": "flux-2-klein",
            "flux-2-max": "flux-2-max",
            "flux-2-flex": "flux-2-flex",
        }
        bfl_model = model_map.get(model, model)
        
        # Handle image-to-image if image_base64 is provided
        # Note: In a real implementation, we'd check which BFL models support img2img.
        # Usually, it involves a different endpoint or extra params.
        # For simplicity, we use the requested model.
        
        endpoint = f"https://api.bfl.ml/v1/{bfl_model}"
        
        # Parse size
        try:
            width, height = map(int, size.split("x"))
        except:
            width, height = 1024, 1024

        payload = {
            "prompt": prompt,
            "width": width,
            "height": height,
        }
        
        if image_base64:
            if bfl_model.startswith("flux-2"):
                payload["input_image"] = image_base64
            else:
                payload["image"] = image_base64
                payload["strength"] = strength

        async with httpx.AsyncClient(timeout=120.0) as client:
            # 1. Post request
            logger.info(f"BFL Request: endpoint={endpoint}, payload_keys={list(payload.keys())}")
            response = await client.post(
                endpoint,
                headers={
                    "X-Key": settings.BFL_API_KEY,
                    "Content-Type": "application/json",
                },
                json=payload,
            )
            
            if response.status_code != 200:
                logger.error(f"BFL Error Response: {response.status_code} - {response.text}")
                raise RuntimeError(f"BFL image generation request failed: {response.text}")
            
            data = response.json()
            request_id = data.get("id")
            logger.info(f"BFL Request success: id={request_id}")
            if not request_id:
                raise RuntimeError(f"BFL API did not return a request ID: {data}")

            # 2. Poll for results
            import asyncio
            max_retries = 60
            for i in range(max_retries):
                await asyncio.sleep(2.0) # Wait 2 seconds between polls
                
                status_response = await client.get(
                    "https://api.bfl.ml/v1/get_result",
                    headers={"X-Key": settings.BFL_API_KEY},
                    params={"id": request_id}
                )
                
                if status_response.status_code != 200:
                    logger.warning(f"BFL Poll Error: {status_response.status_code}")
                    continue # Try again
                
                status_data = status_response.json()
                status = status_data.get("status")
                
                if status == "Ready":
                    logger.info(f"BFL Result Ready: {request_id}")
                    result_url = status_data.get("result", {}).get("sample")
                    if not result_url:
                        raise RuntimeError("BFL result ready but no sample URL found")
                    
                    # Download and save locally for persistence
                    return await self._download_and_save_image(result_url)
                elif status == "Failed":
                    logger.error(f"BFL Generation Failed: {status_data}")
                    raise RuntimeError(f"BFL generation failed: {status_data.get('error', 'Unknown error')}")
                
                # Still processing...
            
            raise TimeoutError("BFL image generation timed out")

    async def _download_and_save_image(self, url: str) -> str:
        """Download image from URL and save locally"""
        try:
            async with httpx.AsyncClient(timeout=60.0) as client:
                img_response = await client.get(url)
                if img_response.status_code == 200:
                    upload_dir = Path("/app/uploads/generated")
                    upload_dir.mkdir(parents=True, exist_ok=True)
                    
                    return await _save_optimized_generated_image(img_response.content, upload_dir)
        except Exception as e:
            logger.error(f"Failed to save image locally: {e}")
        return url

    async def _generate_image_dalle(
        self,
        prompt: str,
        size: str = "1024x1024",
        quality: str = "standard",
        style: str = "vivid",
    ) -> str:
        """Generate an image using DALL-E 3 and save locally for persistence"""
        if not self.openai_client:
            raise RuntimeError("OpenAI client not configured for image generation")
        
        response = await self.openai_client.images.generate(
            model="dall-e-3",
            prompt=prompt,
            size=size,
            quality=quality,
            style=style,
            n=1,
        )
        
        temp_url = response.data[0].url
        
        # Download and save the image locally for persistence
        try:
            async with httpx.AsyncClient(timeout=60.0) as client:
                img_response = await client.get(temp_url)
                if img_response.status_code == 200:
                    # Save to uploads/generated directory
                    upload_dir = Path("/app/uploads/generated")
                    upload_dir.mkdir(parents=True, exist_ok=True)
                    
                    return await _save_optimized_generated_image(img_response.content, upload_dir)
        except Exception as e:
            print(f"Failed to save DALL-E image locally: {e}")
        
        # Fallback to temporary URL if saving fails
        return temp_url
    
    async def _generate_image_gpt_image_1(
        self,
        prompt: str,
        size: str = "1024x1024",
        model: Optional[str] = None,
    ) -> str:
        """Generate an image using GPT-Image-1/2 (OpenAI). Returns b64_json, saved locally."""
        model = model or settings.OPENAI_IMAGE_MODEL
        if not self.openai_client:
            raise RuntimeError("OpenAI client not configured for image generation")

        # gpt-image-1/2 supported sizes
        valid_sizes = {"1024x1024", "1536x1024", "1024x1536"}
        gpt_size = size if size in valid_sizes else "1024x1024"

        response = await self.openai_client.images.generate(
            model=model,
            prompt=prompt,
            n=1,
            size=gpt_size,
        )

        # gpt-image-1/2 returns base64 encoded PNG
        b64_data = response.data[0].b64_json
        if not b64_data:
            raise RuntimeError(f"{model} returned no image data")

        try:
            import base64 as _base64
            upload_dir = Path("/app/uploads/generated")
            upload_dir.mkdir(parents=True, exist_ok=True)
            img_bytes = _base64.b64decode(b64_data)
            return await _save_optimized_generated_image(img_bytes, upload_dir)
        except Exception as e:
            logger.error(f"Failed to save GPT-Image-1 result: {e}")
            return f"data:image/png;base64,{b64_data}"

    async def _edit_image_gpt_image(
        self,
        prompt: str,
        image_base64: str,
        size: str = "1024x1024",
        model: Optional[str] = None,
    ) -> str:
        """Edit an uploaded picture with gpt-image (images.edit). Saved locally like generations."""
        import base64 as _base64

        model = model or settings.OPENAI_IMAGE_MODEL
        if not self.openai_client:
            raise RuntimeError("OpenAI client not configured for image editing")

        raw = _base64.b64decode(image_base64)
        # Normalise to PNG: uploads can be any size/format and EXIF-rotated.
        def _to_png(data: bytes) -> bytes:
            with Image.open(io.BytesIO(data)) as im:
                im = ImageOps.exif_transpose(im)
                if max(im.size) > 2048:
                    im.thumbnail((2048, 2048), Image.Resampling.LANCZOS)
                out = io.BytesIO()
                im.convert("RGBA" if im.mode in ("RGBA", "LA", "P") else "RGB").save(out, format="PNG")
                return out.getvalue()

        png_bytes = await asyncio.to_thread(_to_png, raw)

        valid_sizes = {"1024x1024", "1536x1024", "1024x1536"}
        response = await self.openai_client.images.edit(
            model=model,
            image=("source.png", png_bytes, "image/png"),
            prompt=prompt,
            n=1,
            size=size if size in valid_sizes else "auto",
        )
        b64_data = response.data[0].b64_json
        if not b64_data:
            raise RuntimeError(f"{model} returned no edited image")
        upload_dir = Path("/app/uploads/generated")
        return await _save_optimized_generated_image(_base64.b64decode(b64_data), upload_dir)

    async def _generate_image_flux(
        self,
        prompt: str,
        size: str = "1024x1024",
        model: str = "sdxl",
    ) -> str:
        """Generate an image using Golinelli image API (SDXL, SD-Turbo, or FLUX models) and save locally"""
        # Parse size
        try:
            width, height = map(int, size.split("x"))
        except:
            width, height = 1024, 1024
        
        # Model-specific settings
        model_configs = {
            "flux-schnell": {"steps": 4, "max_size": 1024},
            "flux-dev": {"steps": 28, "max_size": 1024},
            "sdxl": {"steps": 30, "max_size": 1024},
            "sd-turbo": {"steps": 1, "max_size": 512},
        }
        config = model_configs.get(model, {"steps": 4, "max_size": 1024})
        
        async with httpx.AsyncClient(timeout=120.0) as client:
            response = await client.post(
                f"{settings.GOLINELLI_IMAGE_API_URL}/generate/text2img",
                headers={
                    "X-API-Key": settings.GOLINELLI_IMAGE_API_KEY or "",
                    "Content-Type": "application/json",
                },
                json={
                    "model": model,
                    "prompt": prompt,
                    "width": min(width, config["max_size"]),
                    "height": min(height, config["max_size"]),
                    "steps": config["steps"],
                    "output_format": "png",
                },
            )
            
            if response.status_code != 200:
                raise RuntimeError(f"Flux image generation failed: {response.text}")
            
            data = response.json()
            if not data.get("success"):
                raise RuntimeError(f"Flux image generation failed: {data.get('error', 'Unknown error')}")
            
            # Get base64 image data
            base64_image = data.get("image", "")
            
            # Save to file for persistence
            try:
                # Remove data URL prefix if present
                if base64_image.startswith("data:"):
                    base64_image = base64_image.split(",", 1)[1]
                
                image_bytes = base64.b64decode(base64_image)
                
                upload_dir = Path("/app/uploads/generated")
                upload_dir.mkdir(parents=True, exist_ok=True)
                
                return await _save_optimized_generated_image(image_bytes, upload_dir)
            except Exception as e:
                print(f"Failed to save Flux image locally: {e}")
                # Fallback to base64 data URL
                if not base64_image.startswith("data:"):
                    base64_image = f"data:image/png;base64,{base64_image}"
                return base64_image


llm_service = LLMService()
