#!/usr/bin/env python3
"""Builds the vector maps of the «Eserciziario» (public/geo/*.json) and the names the backend checks (geo_names.json).

Sources (download them into one folder, then run `python3 scripts/build_geo_data.py <folder>` from frontend/):
  - world-atlas@2.0.2 countries-50m.json (Natural Earth, public domain)       → npm pack world-atlas@2.0.2
  - i18n-iso-countries@7 langs/it.json, langs/en.json, codes.json (MIT)       → npm pack i18n-iso-countries@7
  - openpolis/geojson-italy topojson/limits_IT_regions.topo.json, limits_IT_provinces.topo.json
    (ISTAT administrative limits, CC-BY 4.0: keep the attribution «ISTAT» on the maps)

Every feature keeps its geometry and gets properties {"n": Italian name, "a": [other accepted names]}.
"""
from __future__ import annotations

import json
import re
import sys
import unicodedata
from pathlib import Path

FRONTEND = Path(__file__).resolve().parent.parent
OUT = FRONTEND / "public" / "geo"
BACKEND_NAMES = FRONTEND.parent / "backend" / "app" / "services" / "geo_names.json"

# Features of Natural Earth without an ISO code, and names schools use that the ISO list does not.
NO_ISO = {"Somaliland": "Somaliland", "Kosovo": "Kosovo", "N. Cyprus": "Cipro del Nord", "Indian Ocean Ter.": "Territori dell'Oceano Indiano",
          "Siachen Glacier": "Ghiacciaio del Siachen"}
EXTRA_COUNTRY = {
    "US": ["Stati Uniti", "USA", "America"], "GB": ["Gran Bretagna", "Inghilterra", "UK"], "RU": ["Federazione Russa"],
    "CZ": ["Cechia"], "NL": ["Olanda"], "MK": ["Macedonia"], "CD": ["Congo (RDC)", "Congo-Kinshasa"], "CG": ["Congo", "Congo-Brazzaville"],
    "VA": ["Vaticano", "Stato della Città del Vaticano"], "CI": ["Costa d’Avorio"], "MM": ["Birmania"], "SZ": ["Swaziland"],
    "TL": ["Timor Est"], "CV": ["Capo Verde"], "BA": ["Bosnia"], "KR": ["Corea"], "IR": ["Persia"], "LK": ["Ceylon"],
}
EXTRA_REGION = {"Valle d'Aosta/Vallée d'Aoste": ["Valle d'Aosta", "Val d'Aosta"], "Trentino-Alto Adige/Südtirol": ["Trentino-Alto Adige", "Trentino Alto Adige", "Trentino"],
                "Friuli-Venezia Giulia": ["Friuli Venezia Giulia", "Friuli"], "Emilia-Romagna": ["Emilia Romagna"]}
EXTRA_PROVINCE = {"Reggio di Calabria": ["Reggio Calabria"], "Reggio nell'Emilia": ["Reggio Emilia"], "Pesaro e Urbino": ["Pesaro-Urbino", "Pesaro"],
                  "Forlì-Cesena": ["Forlì"], "Massa-Carrara": ["Massa Carrara", "Massa"], "Monza e della Brianza": ["Monza e Brianza", "Monza"],
                  "Barletta-Andria-Trani": ["BAT", "Barletta"], "Verbano-Cusio-Ossola": ["Verbania"], "Sud Sardegna": ["Sud Sardegna"]}


def fold(name: str) -> str:
    """Same normalization as the frontend `lib/geoMap.ts` and the backend: case, accents and punctuation do not matter."""
    text = unicodedata.normalize("NFD", name).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", text.replace("’", "'")).strip()


def names_of(value) -> list[str]:
    return [value] if isinstance(value, str) else list(value or [])


def uniq(main: str, others: list[str]) -> list[str]:
    seen, out = {fold(main)}, []
    for other in others:
        if other and fold(other) not in seen:
            seen.add(fold(other))
            out.append(other)
    return out


def build(src: Path) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    langs = src / "i18n-iso-countries-7.14.0" / "package"
    italian = json.loads((langs / "langs" / "it.json").read_text())["countries"]
    english = json.loads((langs / "langs" / "en.json").read_text())["countries"]
    alpha2_of = {numeric: alpha2 for alpha2, _alpha3, numeric, _ in json.loads((langs / "codes.json").read_text())}

    world = json.loads((src / "world-atlas-2.0.2" / "package" / "countries-50m.json").read_text())
    del world["objects"]["land"]
    for geometry in world["objects"]["countries"]["geometries"]:
        source = geometry["properties"]["name"]
        alpha2 = alpha2_of.get(str(geometry.get("id") or ""))
        if alpha2:
            it_names, en_names = names_of(italian.get(alpha2)), names_of(english.get(alpha2))
            main = it_names[0] if it_names else source
            others = it_names[1:] + EXTRA_COUNTRY.get(alpha2, []) + en_names + [source, alpha2]
        else:
            main, others = NO_ISO.get(source, source), [source]
        geometry["properties"] = {"n": main, "a": uniq(main, others)}
    (OUT / "world.json").write_text(json.dumps(world, ensure_ascii=False, separators=(",", ":")))

    regions = json.loads((src / "limits_IT_regions.topo.json").read_text())
    for geometry in regions["objects"]["regions"]["geometries"]:
        source = geometry["properties"]["reg_name"]
        main = source.split("/")[0]
        geometry["properties"] = {"n": main, "a": uniq(main, source.split("/")[1:] + EXTRA_REGION.get(source, []) + [source])}
    (OUT / "italy-regions.json").write_text(json.dumps(regions, ensure_ascii=False, separators=(",", ":")))

    provinces = json.loads((src / "limits_IT_provinces.topo.json").read_text())
    for geometry in provinces["objects"]["provinces"]["geometries"]:
        props = geometry["properties"]
        source = props["prov_name"]
        main = source.split("/")[0]
        geometry["properties"] = {"n": main, "a": uniq(main, source.split("/")[1:] + EXTRA_PROVINCE.get(source, []) + [source, props["prov_acr"]]),
                                  "r": props["reg_name"].split("/")[0]}
    (OUT / "italy-provinces.json").write_text(json.dumps(provinces, ensure_ascii=False, separators=(",", ":")))

    def listing(topology: dict, key: str) -> list[list[str]]:
        return [[g["properties"]["n"], *g["properties"]["a"]] for g in topology["objects"][key]["geometries"]]

    BACKEND_NAMES.write_text(json.dumps({
        "world": listing(world, "countries"), "italy": listing(regions, "regions"), "italy-provinces": listing(provinces, "provinces"),
    }, ensure_ascii=False, indent=0))
    print("written", *(f"{p.name} {p.stat().st_size // 1024} KB" for p in sorted(OUT.glob("*.json"))), BACKEND_NAMES.name)


if __name__ == "__main__":
    build(Path(sys.argv[1]))
