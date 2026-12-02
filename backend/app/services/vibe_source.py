"""Vibe Lab source bundles: publish a project's code at a pinned version and import it as a new project elsewhere.

Typical use: a project built on dev.golinelli.ai is cloned into production. The bundle carries ONLY the code and the project
knowledge base (spec.md, description.md, design-system.md, reference files): no history, chat, collaborators or platform
data. Imports are fetched server side, only from allowed instances (no open fetcher), with size and path limits; files the
platform owns are regenerated, never taken from the bundle.
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlparse

import httpx

from app.core.config import settings

FORMAT = "golinelli.vibe-source"
FORMAT_VERSION = 1
MAX_FILES = 400
MAX_TOTAL_BYTES = 8 * 1024 * 1024
MAX_FILE_BYTES = 2 * 1024 * 1024
TOKEN_PATH = "/api/v1/coding/source/"

# Injected by the platform at generation/preview time: regenerated on import, never trusted from a bundle.
PLATFORM_OWNED = {"index.tsx", "index.ts", "index.jsx", "index.js", "main.tsx", "main.ts", "main.jsx", "main.js",
                  "golinelli-bridge.ts", "index.html", "public/index.html"}


def own_host() -> str:
    return (urlparse(settings.FRONTEND_URL).hostname or "").lower()


def allowed_hosts() -> set[str]:
    hosts = {h.strip().lower() for h in (settings.VIBE_SOURCE_ALLOWED_HOSTS or "").split(",") if h.strip()}
    if own_host():
        hosts.add(own_host())
    return hosts


def public_url(token: str) -> str:
    return settings.FRONTEND_URL.rstrip("/") + TOKEN_PATH + token


def parse_link(link: str) -> tuple[str, str]:
    """(host, token) from a source link; ValueError with an Italian message when it is not one."""
    parsed = urlparse((link or "").strip())
    if parsed.scheme != "https" and not (parsed.scheme == "http" and parsed.hostname in {"localhost", "127.0.0.1"}):
        raise ValueError("Il link deve iniziare con https://")
    host = (parsed.hostname or "").lower()
    if not parsed.path.startswith(TOKEN_PATH):
        raise ValueError("Non è un link di codice sorgente di Vibe Lab")
    token = parsed.path[len(TOKEN_PATH):].strip("/")
    if not token or len(token) > 64 or not token.replace("-", "").replace("_", "").isalnum():
        raise ValueError("Link di codice sorgente non valido")
    return host, token


def build_bundle(*, title: str, template_key: str, project_id: str, version_number: int, files: list[dict]) -> dict[str, Any]:
    clean = [{"path": str(f.get("path") or ""), "content": f.get("content") if isinstance(f.get("content"), str) else "",
              **({"language": f["language"]} if isinstance(f.get("language"), str) else {})}
             for f in files if str(f.get("path") or "") and str(f.get("path")) not in PLATFORM_OWNED]
    paths = {f["path"] for f in clean}
    return {
        "format": FORMAT, "format_version": FORMAT_VERSION,
        "title": title, "template_key": template_key,
        "source": {"instance": own_host(), "project_id": project_id, "version_number": version_number,
                   "exported_at": datetime.now(timezone.utc).isoformat()},
        "is_platform": "platform.json" in paths,
        "files": clean,
    }


def _safe_path(path: str) -> str:
    path = (path or "").replace("\\", "/").strip()
    parts = [p for p in path.split("/") if p not in ("", ".")]
    if not parts or any(p == ".." for p in parts) or path.startswith("/") or len(path) > 512 or "\x00" in path:
        raise ValueError(f"Percorso non valido nel pacchetto: {path[:80]}")
    return "/".join(parts)


def validate_bundle(data: Any) -> dict[str, Any]:
    """Checked, normalised bundle (title, template_key, files, is_platform, source); ValueError on anything suspicious."""
    if not isinstance(data, dict) or data.get("format") != FORMAT:
        raise ValueError("Il contenuto non è un codice sorgente di Vibe Lab")
    if int(data.get("format_version") or 0) > FORMAT_VERSION:
        raise ValueError("Il pacchetto viene da una versione più recente della piattaforma: aggiorna prima questa istanza")
    files = data.get("files")
    if not isinstance(files, list) or not files:
        raise ValueError("Il pacchetto non contiene file")
    if len(files) > MAX_FILES:
        raise ValueError(f"Troppi file nel pacchetto (massimo {MAX_FILES})")
    out: list[dict] = []
    total = 0
    seen: set[str] = set()
    for item in files:
        if not isinstance(item, dict) or not isinstance(item.get("content"), str):
            raise ValueError("File non valido nel pacchetto")
        path = _safe_path(str(item.get("path") or ""))
        if path in PLATFORM_OWNED or path in seen:
            continue
        size = len(item["content"].encode("utf-8"))
        if size > MAX_FILE_BYTES:
            raise ValueError(f"File troppo grande: {path}")
        total += size
        if total > MAX_TOTAL_BYTES:
            raise ValueError("Pacchetto troppo grande (massimo 8 MB)")
        seen.add(path)
        entry = {"path": path, "content": item["content"]}
        if isinstance(item.get("language"), str):
            entry["language"] = item["language"][:32]
        out.append(entry)
    title = str(data.get("title") or "Progetto importato").strip()[:200] or "Progetto importato"
    source = data.get("source") if isinstance(data.get("source"), dict) else {}
    return {"title": title, "template_key": str(data.get("template_key") or "vite-react")[:64], "files": out,
            "is_platform": any(f["path"] == "platform.json" for f in out),
            "source": {"instance": str(source.get("instance") or "")[:120], "version_number": source.get("version_number")}}


async def fetch_remote(link: str) -> dict[str, Any]:
    """Download a bundle from an allowed instance (https, no redirects, size-capped)."""
    host, _token = parse_link(link)
    if host not in allowed_hosts():
        raise ValueError(f"Questa istanza non accetta codice da {host}. Istanze ammesse: {', '.join(sorted(allowed_hosts()))}")
    try:
        async with httpx.AsyncClient(timeout=30, follow_redirects=False) as client:
            async with client.stream("GET", link.strip(), headers={"Accept": "application/json"}) as response:
                if response.status_code == 404:
                    raise ValueError("Link non trovato o disattivato da chi l'ha pubblicato")
                if response.status_code != 200:
                    raise ValueError(f"L'istanza di origine ha risposto {response.status_code}")
                chunks, size = [], 0
                async for chunk in response.aiter_bytes():
                    size += len(chunk)
                    if size > MAX_TOTAL_BYTES * 2:
                        raise ValueError("Pacchetto troppo grande")
                    chunks.append(chunk)
    except httpx.HTTPError as exc:
        raise ValueError(f"Impossibile raggiungere {host}: {type(exc).__name__}") from None
    try:
        return json.loads(b"".join(chunks))
    except ValueError:
        raise ValueError("Risposta non valida dall'istanza di origine") from None
