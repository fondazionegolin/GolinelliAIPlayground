"""Weather forecasts for the assistants (Open-Meteo: free, no API key, ECMWF/ICON models, data CC BY 4.0).

When the teacher asks about the weather, the forecast for the named place (or the school's comune, else Bologna) is
fetched and handed to the model as data, so any model — including the fast voice model — answers with real figures
instead of a generic web search.
"""
from __future__ import annotations

import logging
import re
import time
from dataclasses import dataclass
from datetime import date
from typing import Optional

import httpx

logger = logging.getLogger(__name__)

GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search"
FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
DEFAULT_PLACE = "Bologna"
CACHE_TTL = 600.0

_WEATHER_RE = re.compile(
    r"\b(meteo|previsioni?|che tempo (?:fa|farà|fara|ha fatto)|tempo (?:fa|farà|fara)\b|piov\w*|pioggia|nev\w*|"
    r"temporal\w*|grandin\w*|temperatur\w*|quanti gradi|fa (?:freddo|caldo)|farà (?:freddo|caldo)|sole|soleggiat\w*|"
    r"nuvol\w*|vento|ombrello|nebbia|allerta meteo|weather|forecast|rain\w*|snow\w*)\b",
    re.IGNORECASE,
)
# A weather word alone is not enough for the vaguest ones («sole», «vento», «nebbia», «previsioni» di vendita…).
_STRONG_RE = re.compile(
    r"\b(meteo|che tempo|tempo fa|tempo farà|tempo fara|piove|pioverà|piovera|nevica|nevicherà|quanti gradi|"
    r"fa freddo|fa caldo|farà freddo|farà caldo|ombrello|weather|forecast)\b",
    re.IGNORECASE,
)
_PLACE_WORD = r"[A-ZÀ-ÖØ-Ý][\w'’À-ÿ-]+"
_PLACE_RE = re.compile(
    rf"\b(?:a|ad|di|da|in|su|per|sopra|verso|nei pressi di|vicino a)\s+({_PLACE_WORD}(?:\s+(?:{_PLACE_WORD}|di|del|della|sul|sulla|nell['’]\w+|in))*)"
)
_NOT_PLACES = {"Marino", "Ciao", "Oggi", "Domani", "Dopodomani", "Lunedì", "Martedì", "Mercoledì", "Giovedì",
               "Venerdì", "Sabato", "Domenica", "Natale", "Pasqua", "Capodanno", "VibeLab", "Vibe"}
# Official names the geocoder needs for common short forms.
_ALIASES = {"reggio emilia": "Reggio nell'Emilia", "reggio calabria": "Reggio Calabria", "bolzano": "Bolzano",
            "forli": "Forlì", "forlì": "Forlì", "pesaro": "Pesaro", "massa carrara": "Massa"}

# WMO weather interpretation codes.
_WMO = {
    0: "sereno", 1: "prevalentemente sereno", 2: "parzialmente nuvoloso", 3: "coperto", 45: "nebbia",
    48: "nebbia con brina", 51: "pioviggine leggera", 53: "pioviggine", 55: "pioviggine intensa",
    56: "pioviggine gelata", 57: "pioviggine gelata intensa", 61: "pioggia debole", 63: "pioggia", 65: "pioggia forte",
    66: "pioggia gelata", 67: "pioggia gelata forte", 71: "neve debole", 73: "neve", 75: "neve forte",
    77: "nevischio", 80: "rovesci deboli", 81: "rovesci", 82: "rovesci violenti", 85: "rovesci di neve",
    86: "rovesci di neve forti", 95: "temporale", 96: "temporale con grandine", 99: "temporale con grandine forte",
}
_DAYS = ["lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato", "domenica"]

_cache: dict[str, tuple[float, object]] = {}


@dataclass
class Place:
    name: str
    region: Optional[str]
    latitude: float
    longitude: float


def is_weather_request(text: str) -> bool:
    """True when the message asks about the weather (strong cue, or a weaker one with a time or place reference)."""
    text = text or ""
    if _STRONG_RE.search(text):
        return True
    return bool(_WEATHER_RE.search(text) and re.search(r"\b(oggi|domani|stasera|stanotte|weekend|fine settimana|"
                                                           r"settimana|giorni|ora|adesso|previst\w*)\b", text, re.I))


def place_in(text: str) -> Optional[str]:
    """Place named in the message («che tempo fa a Reggio Emilia domani?» → «Reggio Emilia»), if any."""
    for match in _PLACE_RE.finditer(text or ""):
        words = match.group(1).split()
        while words and (words[-1] in {"di", "del", "della", "sul", "sulla", "in"} or words[-1] in _NOT_PLACES):
            words.pop()
        if words and words[0] not in _NOT_PLACES:
            return " ".join(words)
    return None


async def _get(url: str, params: dict) -> dict:
    key = url + repr(sorted(params.items()))
    hit = _cache.get(key)
    if hit and time.monotonic() - hit[0] < CACHE_TTL:
        return hit[1]  # type: ignore[return-value]
    async with httpx.AsyncClient(timeout=6.0) as client:
        response = await client.get(url, params=params)
        response.raise_for_status()
        data = response.json()
    _cache[key] = (time.monotonic(), data)
    return data


async def geocode(name: str) -> Optional[Place]:
    """Most populated Italian match first, then anywhere (the geocoder only matches whole official names)."""
    candidates = [_ALIASES.get(name.lower(), name)]
    if " " in name:
        candidates.append(name.split()[0])
    for candidate in candidates:
        for country in ("IT", None):
            params = {"name": candidate, "count": 5, "language": "it", "format": "json"}
            if country:
                params["countryCode"] = country
            results = (await _get(GEOCODING_URL, params)).get("results") or []
            if candidate != name and " " in name:  # first word only: keep matches that fit the rest of the name
                rest = name.split(maxsplit=1)[1].lower()
                results = [r for r in results if rest in f"{r.get('name', '')} {r.get('admin1', '')} {r.get('admin2', '')}".lower()]
            if results:
                best = max(results, key=lambda r: r.get("population") or 0)
                return Place(best["name"], best.get("admin1"), best["latitude"], best["longitude"])
    return None


async def school_comune(db, teacher) -> Optional[str]:
    """Comune of the teacher's school (MIM registry), the natural default place."""
    from sqlalchemy import select
    from app.models.school_onboarding import ItalianSchool
    from app.models.tenant import Tenant

    try:
        return (await db.execute(
            select(ItalianSchool.comune).join(Tenant, Tenant.mechanographic_code == ItalianSchool.code)
            .where(Tenant.id == teacher.tenant_id)
        )).scalar_one_or_none()
    except Exception:  # no registry match: the default place is used
        logger.debug("school comune lookup failed", exc_info=True)
        return None


def _describe(place: Place, data: dict, assumed: bool) -> str:
    current = data.get("current") or {}
    daily = data.get("daily") or {}
    where = f"{place.name}{f' ({place.region})' if place.region else ''}"
    lines = [f"[DATI METEO IN TEMPO REALE — Open-Meteo] Località: {where}."]
    if assumed:
        lines.append("La località non era indicata: è quella della scuola (o Bologna). Dillo e offri un'altra città.")
    if current:
        lines.append(
            f"Adesso ({str(current.get('time', '')).replace('T', ' ')}): {_WMO.get(current.get('weather_code'), 'n.d.')}, "
            f"{current.get('temperature_2m')} °C (percepiti {current.get('apparent_temperature')} °C), "
            f"umidità {current.get('relative_humidity_2m')}%, vento {current.get('wind_speed_10m')} km/h, "
            f"precipitazioni {current.get('precipitation')} mm."
        )
    for index, day in enumerate(daily.get("time") or []):
        label = "oggi" if index == 0 else "domani" if index == 1 else _DAYS[date.fromisoformat(day).weekday()]

        def value(field: str):
            values = daily.get(field) or []
            return values[index] if index < len(values) else None

        lines.append(
            f"- {label} {day}: {_WMO.get(value('weather_code'), 'n.d.')}, min {value('temperature_2m_min')} °C, "
            f"max {value('temperature_2m_max')} °C, probabilità di pioggia {value('precipitation_probability_max')}%, "
            f"precipitazioni {value('precipitation_sum')} mm, vento fino a {value('wind_speed_10m_max')} km/h."
        )
    lines.append("Usa solo questi dati per il meteo, arrotonda i numeri e cita la fonte (Open-Meteo).")
    return "\n".join(lines)


async def forecast_block(db, teacher, text: str) -> Optional[str]:
    """Context block with the forecast asked for in ``text``; None when it is not a weather request or on failure."""
    if not is_weather_request(text):
        return None
    named = place_in(text)
    try:
        place = await geocode(named) if named else None
        assumed = place is None
        if place is None:
            place = await geocode(await school_comune(db, teacher) or DEFAULT_PLACE) or await geocode(DEFAULT_PLACE)
        if place is None:
            return None
        data = await _get(FORECAST_URL, {
            "latitude": round(place.latitude, 3), "longitude": round(place.longitude, 3), "timezone": "Europe/Rome",
            "forecast_days": 7, "wind_speed_unit": "kmh",
            "current": "temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m",
            "daily": "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,"
                     "precipitation_sum,wind_speed_10m_max",
        })
    except (httpx.HTTPError, ValueError, KeyError) as exc:
        logger.warning("Open-Meteo forecast failed: %s", exc)
        return None
    block = _describe(place, data, assumed)
    if named and assumed:
        block = f"Non ho trovato la località «{named}»: lo dici al docente.\n" + block
    return block
