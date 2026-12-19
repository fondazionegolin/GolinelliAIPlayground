import asyncio
import json
from types import SimpleNamespace

from app.services import check_exercises, document_assist, workbook_plan
from app.services.docx_writer import html_to_docx


def _map(spec: dict) -> str:
    return f'<div data-type="doc-map"><pre data-part="spec">{json.dumps(spec, ensure_ascii=False)}</pre></div>'


def _exercise(spec: dict) -> str:
    return f'<div data-type="check-exercise"><pre data-part="spec">{json.dumps(spec, ensure_ascii=False)}</pre></div>'


def test_map_exercise_checks_names_and_coordinates():
    good = {"kind": "map", "base": "italy", "mode": "find", "targets": ["Lombardia", "Trentino-Alto Adige", "Friuli Venezia Giulia"]}
    assert check_exercises.spec_issues(good) == []
    assert check_exercises.spec_issues({**good, "targets": ["Lombardia", "Padania"]})[0].startswith("nomi che la mappa non conosce")
    world = {"kind": "map", "base": "europe", "mode": "name", "targets": ["Francia", "Regno Unito|Gran Bretagna", "Paesi Bassi"]}
    assert check_exercises.spec_issues(world) == []
    place = {"kind": "map", "base": "europe", "mode": "place", "places": [{"name": "Parigi", "at": [2.35, 48.86]}]}
    assert check_exercises.spec_issues(place) == []
    assert check_exercises.spec_issues({**place, "places": [{"name": "Parigi", "at": [48.86, 200]}]})
    assert check_exercises.spec_issues({"kind": "map", "base": "marte", "mode": "find", "targets": ["x"]})


def test_generated_maps_keep_only_what_the_map_can_draw():
    html = _map({"base": "italy", "title": "Il Po", "highlight": [{"name": "Lombardia"}, {"name": "Padania"}],
                 "points": [{"name": "Torino", "at": [7.69, 45.07]}, {"name": "Errore", "at": "qui"}],
                 "routes": [{"label": "Corso", "path": [[7.1, 44.7], [12.4, 44.9]]}, {"label": "rotto", "path": [[1, 2]]}]})
    repaired = check_exercises.repair_maps(html + ',' + _map({"base": "nessuna"}))
    spec = json.loads(repaired.split('data-part="spec">')[1].split("</pre>")[0])
    assert [h["name"] for h in spec["highlight"]] == ["Lombardia"]
    assert [p["name"] for p in spec["points"]] == ["Torino"]
    assert [r["label"] for r in spec["routes"]] == ["Corso"]
    assert repaired.count("doc-map") == 1


def test_maps_and_map_exercises_are_printable():
    html = _map({"base": "world", "title": "Viaggi di Colombo", "routes": [{"label": "1492", "path": [[-6.3, 37.2], [-75.5, 24.1]]}],
                 "caption": "Rotta del primo viaggio."}) + _exercise(
        {"kind": "map", "base": "europe", "mode": "place", "places": [{"name": "Lisbona", "at": [-9.14, 38.72]}]})
    printed = check_exercises.strip_doc_maps(check_exercises.strip_check_exercises(html))
    assert "doc-map" not in printed and "check-exercise" not in printed
    assert "Viaggi di Colombo" in printed and "1492" in printed and "Lisbona" in printed and "-9.14" not in printed
    assert html_to_docx(html, title="Mappe")[:2] == b"PK"


def test_sanitizer_keeps_maps_and_image_blocks():
    html = _map({"base": "italy"}) + '<div data-type="ai-image"><pre data-part="prompt">a volcano</pre><p>Il Vesuvio</p></div>'
    clean = document_assist.sanitize_document_html(html)
    assert 'data-type="doc-map"' in clean and 'data-type="ai-image"' in clean and 'data-part="prompt"' in clean


def test_brief_images_option_and_map_kind():
    brief = workbook_plan.normalize_brief({"topic": "Le regioni", "images": True, "kinds": ["map", "choice", "nope"]})
    assert brief["images"] is True and brief["kinds"] == ["map", "choice"]
    assert "Illustrazioni" in workbook_plan.brief_text(brief)
    assert document_assist.wants_images("Un eserciziario sui vulcani con immagini")
    assert not document_assist.wants_images("Un eserciziario sui vulcani senza immagini")


def _writer(section_html: str, seen: list[str]):
    async def generate(*, messages, system_prompt, **kwargs):
        seen.append(system_prompt)
        if "Progetta" in messages[0]["content"]:
            content = '{"title":"Vulcani","sections":[{"heading":"Capitolo 1","words":300},{"heading":"Capitolo 2","words":300}]}'
        else:
            content = section_html
        return SimpleNamespace(content=content, provider="x", model="y", prompt_tokens=1, completion_tokens=1)
    return generate


IMAGE_SECTION = ('<h2>Capitolo</h2><p>Spiegazione con parole sui vulcani.</p>'
                 '<div data-type="ai-image"><pre data-part="prompt">cross-section of a stratovolcano</pre><p>Sezione di un vulcano</p></div>'
                 '<div data-type="ai-image"><pre data-part="prompt">lava flow at night</pre><p>Colata</p></div>'
                 '<div data-type="ai-image"><pre data-part="prompt">a third picture over the limit</pre><p>Troppo</p></div>')


def test_writers_place_illustrations_that_get_generated():
    seen: list[str] = []
    prompts: list[str] = []

    async def make_image(prompt: str, size: str = "1024x1024") -> str:
        prompts.append(prompt)
        if "lava" in prompt:
            raise RuntimeError("provider down")
        return "/uploads/generated/vulcano.webp"

    async def run():
        usage = document_assist.WriteResult(html="", words=0)
        events = [e async for e in document_assist.generate_document_stream(
            generate=_writer(IMAGE_SECTION, seen), brief="Eserciziario sui vulcani", usage=usage, images=True, make_image=make_image)]
        return events, usage

    events, usage = asyncio.run(run())
    assert all("ILLUSTRAZIONI" in prompt for prompt in seen[1:])
    sections = [e["html"] for e in events if e["type"] == "section"]
    assert all('<img alt="Sezione di un vulcano"' in html or 'src="/uploads/generated/vulcano.webp"' in html for html in sections)
    assert all("ai-image" not in html and "Colata" not in html and "Troppo" not in html for html in sections)
    assert usage.images == 2  # one per section: the failed one is dropped, the third is over the per-section limit
    assert all(prompt.startswith(document_assist.IMAGE_STYLE) for prompt in prompts) and len(prompts) == 4


def test_without_images_the_blocks_disappear_and_no_rules_are_sent():
    seen: list[str] = []

    async def run():
        return [e async for e in document_assist.generate_document_stream(generate=_writer(IMAGE_SECTION, seen), brief="Eserciziario sui vulcani")]

    events = asyncio.run(run())
    assert not any("ILLUSTRAZIONI" in prompt for prompt in seen)
    assert all("ai-image" not in e["html"] and "<img" not in e["html"] for e in events if e["type"] == "section")
    assert all("MAPPE" in prompt for prompt in seen[1:])  # workbooks can always draw maps


def test_side_pictures_float_in_the_paragraph_they_illustrate():
    long_text = " ".join(["Il basalto è una roccia vulcanica scura e compatta."] * 8)
    section = ('<h2>Capitolo</h2><div data-type="ai-image" data-layout="side"><pre data-part="prompt">a piece of basalt rock</pre>'
               f'<p>Basalto</p></div><p>{long_text}</p>'
               '<div data-type="ai-image" data-layout="side"><pre data-part="prompt">obsidian</pre><p>Ossidiana</p></div><p>Breve.</p>')
    sizes: list[str] = []

    async def make_image(prompt: str, size: str = "1024x1024") -> str:
        sizes.append(size)
        return "/uploads/generated/x.webp"

    async def run():
        return [e async for e in document_assist.generate_document_stream(
            generate=_writer(section, []), brief="Eserciziario sulle rocce", images=True, make_image=make_image)]

    html = next(e["html"] for e in asyncio.run(run()) if e["type"] == "section")
    assert '<p><img alt="Basalto" data-layout="side"' in html and "Il basalto" in html.split('data-layout="side"')[1][:400]
    assert 'data-layout="wide"' in html and "<em>Ossidiana</em>" in html  # no long paragraph after it: full width instead
    assert sorted(sizes) == ["1024x1024", "1024x1024", "1536x1024", "1536x1024"]


def _task(title: str, text: str) -> str:
    return f'<div data-callout="exercise"><p><strong>{title}</strong></p><p>{text}</p></div>'


def test_tasks_that_give_the_answer_away_are_caught_and_rewritten():
    flags = {"kind": "choice", "options": ["🇮🇹 — Italia", "🇫🇷 — Francia", "🇩🇪 — Spagna", "🇪🇸 — Germania"], "correct": [0, 1]}
    leaking = _task("Esercizio 1 · Tricolori europei",
                    "Seleziona le due coppie in cui la bandiera e lo Stato corrispondono: una per l’Italia e una per la Francia.")
    html = leaking + _exercise(flags)
    broken = check_exercises.broken_specs(html)
    assert len(broken) == 1 and "nomina proprio le risposte giuste" in broken[0][2][0]
    fine = _task("Esercizio 1 · Tricolori europei", "Seleziona le coppie in cui bandiera e Stato corrispondono.")
    assert check_exercises.broken_specs(fine + _exercise(flags)) == []
    same_names = {"kind": "choice", "options": ["A: Svizzera; B: Svezia", "A: Svezia; B: Svizzera"], "correct": [0]}
    assert check_exercises.broken_specs(_task("Esercizio 2", "Abbina Svizzera e Svezia alle bandiere.") + _exercise(same_names)) == []
    assert check_exercises.leak_issues("Indovina la parola: fotosintesi", {"kind": "hangman", "word": "fotosintesi"})
    assert check_exercises.leak_issues("Scrivi il nome", {"kind": "crossword", "words": [{"answer": "lava", "clue": "La lava fusa"}]})

    spec_text = broken[0][1]
    fixed = check_exercises.replace_specs(html, {spec_text: {**flags, "_task": "Seleziona le coppie in cui bandiera e Stato corrispondono."}})
    assert "una per l’Italia" not in fixed and "Tricolori europei" in fixed and check_exercises.broken_specs(fixed) == []
    still = check_exercises.replace_specs(html, {spec_text: {**flags, "_task": "Scegli Italia e Francia."}})
    assert still == html or "una per l’Italia" in still  # a rewrite that still leaks is refused


def test_exercises_are_numbered_in_reading_order_across_sections():
    first, after = check_exercises.renumber_exercises(
        _task("Esercizio 3 · Primo", "a") + _task("Esercizio 2 · Secondo", "b") + _task("Competenze", "c"), 1)
    second, last = check_exercises.renumber_exercises(_task("Esercizio 1 · Terzo", "d") + _task("Exercise 7: Quarto", "e"), after)
    assert "Esercizio 1 · Primo" in first and "Esercizio 2 · Secondo" in first and "Competenze" in first
    assert "Esercizio 3 · Terzo" in second and "Exercise 4: Quarto" in second and last == 5
