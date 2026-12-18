import asyncio
from types import SimpleNamespace

from app.services import document_assist, python_exercises
from app.services.tool_router import named_kinds

EXERCISE = ('<div data-callout="exercise"><p>Esercizio 1</p></div><div data-type="python-exercise" data-check="ok">'
            '<pre data-part="starter"><code class="language-python">def f(n):\n    pass</code></pre>'
            '<pre data-part="solution"><code class="language-python">def f(n):\n    return n</code></pre>'
            '<pre data-part="tests"><code class="language-python"># test: f(1)\nassert f(1) == 1</code></pre></div>')


def test_workbook_requests_are_recognised():
    for text in ("Crea un eserciziario Python sulle liste per la terza", "esercizi di coding in Python sui cicli",
                 "Python: 10 esercizi sulle funzioni", "a workbook of python exercises"):
        assert python_exercises.is_python_workbook(text), text
    for text in ("eserciziario di matematica sulle frazioni", "documento sulla storia di Python il serpente? no: relazione sui rettili",
                 "guida a Python per principianti"):
        assert not python_exercises.is_python_workbook(text), text
    assert "document" in named_kinds("crea un eserciziario python sulle liste")


def test_sanitizer_keeps_exercise_parts_and_export_drops_secrets():
    clean = document_assist.sanitize_document_html(EXERCISE)
    assert 'data-part="solution"' in clean and 'data-check="ok"' in clean and 'data-type="python-exercise"' in clean
    exported = python_exercises.strip_exercise_secrets(clean)
    assert "return n" not in exported and "assert f(1)" not in exported and "python-exercise" not in exported
    assert "def f(n):" in exported and "Esercizio 1" in exported
    empty = EXERCISE.replace("def f(n):\n    pass", "")
    assert "<pre" not in python_exercises.strip_exercise_secrets(empty.split("<pre data-part=\"solution\"")[0] + "</div>")
    assert python_exercises.exercise_count(clean) == 1


def test_generation_uses_exercise_rules_only_for_workbooks():
    seen: list[str] = []

    async def generate(*, messages, system_prompt, **kwargs):
        seen.append(system_prompt)
        if "Progetta" in messages[0]["content"]:
            content = '{"title":"Liste","sections":[{"heading":"Liste","words":300},{"heading":"Cicli","words":300}]}'
        else:
            content = "<h2>Sezione</h2><p>Testo di prova con parole.</p>" + EXERCISE
        return SimpleNamespace(content=content, provider="x", model="y", prompt_tokens=1, completion_tokens=1)

    async def run(brief):
        seen.clear()
        return [event async for event in document_assist.generate_document_stream(generate=generate, brief=brief)]

    events = asyncio.run(run("Crea un eserciziario Python sulle liste"))
    outline = next(e for e in events if e["type"] == "outline")
    assert outline.get("variant") == "workbook"
    assert all("Eserciziario Python" in prompt for prompt in seen)
    sections = [e["html"] for e in events if e["type"] == "section"]
    assert sections and all('data-part="tests"' in html for html in sections)

    events = asyncio.run(run("Scrivi una guida sulla fotosintesi"))
    assert "variant" not in next(e for e in events if e["type"] == "outline")
    assert not any("Eserciziario Python" in prompt for prompt in seen)
