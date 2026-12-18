import asyncio
from types import SimpleNamespace

from app.services import document_assist, workbook_plan

ANSWER = ('<div data-callout="exercise"><p><strong>Esercizio 1</strong></p><p>Risolvi 2x = 6.</p></div>'
          '<div data-type="check-exercise"><pre data-part="spec">{"kind":"answer","fields":[{"label":"x =","answer":"3",'
          '"type":"equation","equation":"2x=6"}]}</pre></div>')

PROPOSAL = '''```json
{"title":"Equazioni","subtitle":"Primo grado","chapters":[
 {"title":"Capitolo 1 · Principi di equivalenza","lesson":["Cos'è un'equazione","Primo principio"],
  "exercises":[{"kind":"answer","task":"Risolvi 2x = 6"},{"kind":"magic","task":"ignorato"},{"kind":"python_exercise","task":"Scrivi una funzione"}],"check":true},
 {"title":"Problemi","lesson":["Dal testo all'equazione"],"exercises":[{"kind":"choice","task":"Scegli l'equazione giusta"}],"check":false},
]}
```'''


def test_brief_is_clamped_and_described():
    brief = workbook_plan.normalize_brief({"topic": "Equazioni", "chapters": 99, "exercises": "3", "kinds": ["answer", "nope"], "lesson": "breve"})
    assert brief["chapters"] == workbook_plan.MAX_CHAPTERS and brief["exercises"] == 3 and brief["kinds"] == ["answer"]
    text = workbook_plan.brief_text(brief)
    assert "Esercizi per capitolo (esclusa la verifica finale): 3" in text and "answer (" in text and "brevi" in text
    assert "scegli tu, da 3 a 6" in workbook_plan.brief_text(workbook_plan.normalize_brief({"topic": "x", "chapters": 0}))


def test_proposal_is_normalized():
    brief = workbook_plan.normalize_brief({"topic": "Equazioni"})
    plan = workbook_plan.apply_response("create", PROPOSAL, brief)
    assert plan and plan["title"] == "Equazioni" and len(plan["chapters"]) == 2
    first, second = plan["chapters"]
    assert first["title"] == "Principi di equivalenza"  # «Capitolo N ·» is added when writing
    assert [e["kind"] for e in first["exercises"]] == ["answer", "python"]
    assert first["check"] is True and second["check"] is False
    assert all(e["id"] for e in first["exercises"]) and first["id"] != second["id"]


def test_only_allowed_kinds_and_chapter_rewrite():
    brief = workbook_plan.normalize_brief({"topic": "Equazioni", "kinds": ["choice"]})
    plan = workbook_plan.apply_response("create", PROPOSAL, brief)
    assert {e["kind"] for c in plan["chapters"] for e in c["exercises"]} == {"choice"}
    rewritten = workbook_plan.apply_response(
        "chapter", '{"title":"Problemi difficili","lesson":["Età"],"exercises":[{"kind":"choice","task":"Quale equazione?"}]}', brief, plan, 1)
    assert rewritten["chapters"][0] == plan["chapters"][0]
    assert rewritten["chapters"][1]["title"] == "Problemi difficili" and rewritten["chapters"][1]["id"] == plan["chapters"][1]["id"]
    assert workbook_plan.apply_response("chapter", "non json", brief, plan, 1) is None


def test_generation_follows_the_approved_plan():
    prompts: list[str] = []
    systems: list[str] = []

    async def generate(*, messages, system_prompt, **kwargs):
        prompts.append(messages[0]["content"])
        systems.append(system_prompt)
        return SimpleNamespace(content="<h2>Capitolo</h2><p>Spiegazione.</p>" + ANSWER, provider="x", model="y", prompt_tokens=1, completion_tokens=1)

    brief = workbook_plan.normalize_brief({"topic": "Equazioni", "lesson": "breve"})
    plan = workbook_plan.apply_response("create", PROPOSAL, brief)

    async def run():
        return [event async for event in document_assist.generate_document_stream(
            generate=generate, brief=workbook_plan.brief_text(brief), plan=plan, lesson="breve")]

    events = asyncio.run(run())
    outline = next(e for e in events if e["type"] == "outline")
    assert outline["variant"] == "workbook" and outline["title"] == "Equazioni"
    assert outline["sections"] == ["Capitolo 1 · Principi di equivalenza", "Capitolo 2 · Problemi"]
    assert len(prompts) == 2 and not any("Progetta ora" in p for p in prompts)  # no new outline
    assert "1. [answer] Risolvi 2x = 6" in prompts[0] and "2. [python] Scrivi una funzione" in prompts[0]
    assert "Chiudi con «Verifica delle competenze»" in prompts[0]
    assert "NON scrivere la sottosezione «Verifica delle competenze»" in prompts[1]
    assert "circa 280 parole" in prompts[0]
    assert all("ESERCIZI PYTHON ESEGUIBILI" in s for s in systems)  # a python exercise brings the Python rules
    assert [e["type"] for e in events][-1] == "done"


def test_unreadable_quotes_and_commas_are_tolerated():
    broken = ('Ecco la struttura:\n{"title":"Verbi","chapters":[{"title":"Il presente","lesson":["Uso del "presente" nei racconti"],'
              '"exercises":[{"kind":"hangman","task":"Impiccato sulla parola "verbo""},],"check":true},]} spero vada bene')
    plan = workbook_plan.apply_response("create", broken, workbook_plan.normalize_brief({"topic": "Verbi"}))
    assert plan and plan["chapters"][0]["exercises"][0]["task"] == 'Impiccato sulla parola "verbo"'
    assert plan["chapters"][0]["lesson"] == ['Uso del "presente" nei racconti']


def test_document_builder_writes_real_exercises():
    """The Document Builder switches the exercise rules on from the document, the title or a request with a typo."""
    from app.services.document_assist import exercise_mode, _context_block

    # The case from the screenshot: a Python workbook, a request with «eservizi».
    assert exercise_mode("aggiungi una mini introduzione ai dizionari python con eservizi", {"title": "Eserciziario Python (2)"}) == (True, True)
    # The editor counted the cells: even a vague request keeps them.
    assert exercise_mode("continua", {"title": "Dizionari", "exercises": {"python": 3, "checked": 0}}) == (True, True)
    assert exercise_mode("aggiungi due esercizi sulle frazioni", {"title": "Frazioni"}) == (False, True)
    assert exercise_mode("aggiungi un cruciverba", {"title": "Rinascimento"}) == (False, True)
    # Plain writing stays plain.
    assert exercise_mode("aggiungi una conclusione", {"title": "La Rivoluzione francese"}) == (False, False)
    block = _context_block({"title": "x", "exercises": {"python": 2, "checked": 1}})
    assert "2 celle Python" in block and "python-exercise" in block
