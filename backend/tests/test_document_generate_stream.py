import asyncio
import json

import pytest

from app.services import document_assist


class _Response:
    def __init__(self, content):
        self.content, self.prompt_tokens, self.completion_tokens = content, 10, 20
        self.provider, self.model = "test", "test-model"


def _fake_generate(delays=None):
    calls = []

    async def generate(*, messages, system_prompt, **_):
        prompt = messages[0]["content"]
        calls.append(prompt)
        if system_prompt == document_assist.GENERATE_OUTLINE_PROMPT:
            return _Response(json.dumps({"title": "Guida Python", "subtitle": "Per principianti", "total_words": 900, "sections": [
                {"heading": "Liste", "points": ["indici"], "words": 300, "elements": ["code"]},
                {"heading": "Cicli", "points": ["for"], "words": 300},
                {"heading": "Esercizi", "points": ["verifica"], "words": 300, "elements": ["exercise"]},
            ]}))
        n = int(prompt.split("Scrivi SOLO la sezione ")[1].split(":")[0])
        await asyncio.sleep((delays or {}).get(n, 0))
        return _Response(f"<h2>Sezione {n}</h2><p>Testo della sezione {n}.</p><pre><code class=\"language-python\">print({n})</code></pre>")

    return generate, calls


@pytest.mark.asyncio
async def test_sections_stream_in_document_order_even_when_finished_out_of_order():
    generate, _ = _fake_generate(delays={1: 0.05, 2: 0.0, 3: 0.01})
    events = [e async for e in document_assist.generate_document_stream(generate=generate, brief="guida python")]
    kinds = [e["type"] for e in events if e["type"] != "status"]
    assert kinds == ["outline", "section", "section", "section", "done"]
    sections = [e for e in events if e["type"] == "section"]
    assert [s["index"] for s in sections] == [1, 2, 3]
    assert '<code class="language-python">' in sections[0]["html"]
    assert events[-1]["title"] == "Guida Python"


@pytest.mark.asyncio
async def test_chat_page_is_reference_material_not_pasted_markup():
    generate, calls = _fake_generate()
    page = "Ecco la dispensa.\n```html_page\n<html><head><style>.x{color:red}</style></head><body><h1>Liste</h1><p>Una lista raccoglie valori.</p><pre>a = [1, 2]</pre></body></html>\n```"
    [e async for e in document_assist.generate_document_stream(generate=generate, brief="metti tutto in un documento", material=page)]
    assert "Una lista raccoglie valori." in calls[0]
    assert "<style>" not in calls[0] and "color:red" not in calls[0]
    assert "a = [1, 2]" in calls[0]
