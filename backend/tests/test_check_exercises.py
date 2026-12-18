import asyncio
from types import SimpleNamespace

from app.services import check_exercises, document_assist
from app.services.docx_writer import html_to_docx

ANSWER = ('<div data-callout="exercise"><p><strong>Esercizio 1</strong></p><p>Risolvi x² − 5x + 6 = 0.</p></div>'
          '<div data-type="check-exercise"><pre data-part="spec">{"kind":"answer","fields":[{"label":"x =","answer":"2; 3",'
          '"type":"equation","equation":"x^2-5x+6=0"}]}</pre></div>')
CROSSWORD = ('<div data-type="check-exercise"><pre data-part="spec">{"kind":"crossword","words":[{"answer":"raggio","clue":"Dal centro '
             'alla circonferenza"},{"answer":"area","clue":"Misura della superficie"}]}</pre></div>')


def test_detects_workbooks_of_any_subject():
    assert check_exercises.is_workbook("Crea un eserciziario di matematica sulle equazioni")
    assert check_exercises.is_workbook("un cruciverba sul Rinascimento")
    assert check_exercises.is_workbook("Eserciziario Python sui cicli")
    assert not check_exercises.is_workbook("Scrivi una guida sulla fotosintesi")


def test_sanitizer_keeps_the_exercise():
    clean = document_assist.sanitize_document_html(ANSWER)
    assert 'data-type="check-exercise"' in clean and 'data-part="spec"' in clean
    assert check_exercises.exercise_count(clean) == 1


def test_export_prints_the_task_without_keys():
    printable = check_exercises.strip_check_exercises(ANSWER + CROSSWORD)
    assert "check-exercise" not in printable
    assert "2; 3" not in printable and "raggio" not in printable.lower()
    assert "x = ______________" in printable
    assert "Dal centro alla circonferenza (6)" in printable
    assert html_to_docx(ANSWER + CROSSWORD, title="Prova")[:2] == b"PK"


def test_generation_writes_a_chaptered_workbook():
    seen: list[str] = []

    async def generate(*, messages, system_prompt, **kwargs):
        seen.append(system_prompt)
        if "Progetta" in messages[0]["content"]:
            content = '{"title":"Equazioni","sections":[{"heading":"Capitolo 1","words":300},{"heading":"Capitolo 2","words":300}]}'
        else:
            content = "<h2>Capitolo</h2><p>Spiegazione con parole.</p>" + ANSWER
        return SimpleNamespace(content=content, provider="x", model="y", prompt_tokens=1, completion_tokens=1)

    async def run(brief):
        seen.clear()
        return [event async for event in document_assist.generate_document_stream(generate=generate, brief=brief)]

    events = asyncio.run(run("Eserciziario di matematica sulle equazioni di secondo grado"))
    assert next(e for e in events if e["type"] == "outline").get("variant") == "workbook"
    assert "Verifica delle competenze" in seen[0]
    assert all("ESERCIZI VERIFICATI IN PAGINA" in prompt for prompt in seen[1:])
    assert not any("ESERCIZI PYTHON ESEGUIBILI" in prompt for prompt in seen[1:])
    sections = [e["html"] for e in events if e["type"] == "section"]
    assert sections and all('data-type="check-exercise"' in html for html in sections)


def test_repairs_generated_json():
    broken = ('<div data-type="check-exercise"><pre data-part="spec">{"kind":"answer","fields":[{"label":"x \\"=\\"","answer":"2",}],'
              '"explain":"dall\'altra parte"}]</pre></div>')
    fixed = check_exercises.repair_specs(broken)
    spec = check_exercises.load_spec(fixed.split('data-part="spec">')[1].split("</pre>")[0])
    assert spec and spec["fields"][0]["answer"] == "2" and spec["fields"][0]["label"] == 'x "="'


def test_server_checks_generated_keys():
    assert check_exercises.spec_issues({"kind": "answer", "fields": [{"answer": "2; 3", "type": "equation", "equation": "x^2-5x+6=0"}]}) == []
    assert check_exercises.spec_issues({"kind": "answer", "fields": [{"answer": "2; 4", "type": "equation", "equation": "x^2-5x+6=0"}]})
    assert check_exercises.spec_issues({"kind": "answer", "fields": [{"answer": "x=1; y=2", "type": "equation", "equation": "x+y=3; x-y=-1"}]}) == []
    assert check_exercises.spec_issues({"kind": "answer", "fields": [{"answer": "x^2+2x+1", "from": "(x+1)^2"}]}) == []
    assert check_exercises.spec_issues({"kind": "answer", "fields": [{"answer": "1", "from": "3/4+1/2"}]})
    mate = {"kind": "chess", "fen": "6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1", "moves": ["a1a8"], "goal": "mate"}
    assert check_exercises.spec_issues(mate) == []
    assert check_exercises.spec_issues({**mate, "moves": ["h5h7"]})


def test_broken_exercises_get_one_repair_pass():
    bad = ('<div data-callout="exercise"><p>Matto in uno</p></div><div data-type="check-exercise"><pre data-part="spec">'
           '{"kind":"chess","fen":"6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1","moves":["h5h7"],"goal":"mate"}</pre></div>')

    async def generate(*, messages, system_prompt, **kwargs):
        if "Progetta" in messages[0]["content"]:
            content = '{"title":"Scacchi","sections":[{"heading":"Capitolo 1","words":200},{"heading":"Capitolo 2","words":200}]}'
        elif system_prompt == check_exercises.REPAIR_PROMPT:
            assert "h5h7" in messages[0]["content"]
            content = '[{"kind":"chess","fen":"6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1","moves":["a1a8"],"goal":"mate"}]'
        else:
            content = "<h2>Capitolo</h2><p>Spiegazione.</p>" + bad
        return SimpleNamespace(content=content, provider="x", model="y", prompt_tokens=1, completion_tokens=1)

    async def run():
        return [event async for event in document_assist.generate_document_stream(generate=generate, brief="Eserciziario di scacchi")]

    sections = [e["html"] for e in asyncio.run(run()) if e["type"] == "section"]
    assert sections and all('"a1a8"' in html and "h5h7" not in html for html in sections)


def test_word_completion_kinds():
    cloze = {"kind": "cloze", "text": "I gatt[i] dorm[ono] sul [divano|sofà].", "bank": True}
    assert check_exercises.spec_issues(cloze) == []
    assert check_exercises.spec_issues({"kind": "cloze", "text": "Nessun buco"})
    assert check_exercises.spec_issues({"kind": "hangman", "word": "fotosintesi"}) == []
    assert check_exercises.spec_issues({"kind": "hangman", "word": "a"})
    import json
    html = ('<div data-type="check-exercise"><pre data-part="spec">' + json.dumps(cloze) + "</pre></div>"
            '<div data-type="check-exercise"><pre data-part="spec">{"kind":"hangman","word":"l\'età","clue":"Anni"}</pre></div>')
    printable = check_exercises.strip_check_exercises(html)
    assert "gatt___" in printable and "dorm_____" in printable and "dormono" not in printable
    assert "Parole da usare: divano, i, ono" in printable
    assert "_ ' _ _ _" in printable and "età" not in printable
