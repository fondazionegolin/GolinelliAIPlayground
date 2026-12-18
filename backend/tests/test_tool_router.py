import pytest

from app.services import tool_router


class _Resp:
    def __init__(self, status_code, body):
        self.status_code, self._body, self.text = status_code, body, str(body)

    def json(self):
        return self._body


def _client(resp, sent=None):
    class _C:
        def __init__(self, *a, **k): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def post(self, url, headers=None, json=None):
            if sent is not None:
                sent.append(json)
            return resp
    return _C


def _answers(action, a_conf, artifact, art_conf):
    return {"answers": [
        {"type": "choice", "name": "action", "choice": action, "confidence": a_conf,
         "probabilities": [{"value": action, "probability": a_conf}, {"value": "chat", "probability": round(1 - a_conf, 3)}]},
        {"type": "choice", "name": "artifact", "choice": artifact, "confidence": art_conf,
         "probabilities": [{"value": artifact, "probability": art_conf}, {"value": "none", "probability": round(1 - art_conf, 3)}]},
    ]}


@pytest.fixture(autouse=True)
def _key(monkeypatch):
    monkeypatch.setattr(tool_router.settings, "OPENAI_API_KEY", "sk-test")


def _use(monkeypatch, body, status=200, sent=None):
    monkeypatch.setattr(tool_router.httpx, "AsyncClient", _client(_Resp(status, body), sent))


HTML = [{"type": "image"}, {"type": "html_page", "detail": "v1 · Sistema solare"}]


@pytest.mark.asyncio
async def test_create_routes_to_artifact(monkeypatch):
    _use(monkeypatch, _answers("create", 0.93, "image", 0.95))
    d = await tool_router.decide_tool("disegnami un gatto astronauta")
    assert (d["tool"], d["action"], d["routed"]) == ("image", "create", True)


@pytest.mark.asyncio
async def test_edit_targets_page_not_last_image(monkeypatch):
    sent = []
    _use(monkeypatch, _answers("edit", 0.94, "html_page", 0.9), sent=sent)
    d = await tool_router.decide_tool("modificami la pagina, la voglio con un altro stile", artifacts=HTML,
                                      recent=[{"role": "assistant", "content": "![img](/x.png)"}])
    assert (d["tool"], d["action"]) == ("html_page", "edit")
    assert "- html_page — v1 · Sistema solare" in sent[0]["input"]
    assert [q["name"] for q in sent[0]["questions"]] == ["action", "artifact"]


@pytest.mark.asyncio
async def test_edit_of_missing_artifact_becomes_create_or_latest(monkeypatch):
    _use(monkeypatch, _answers("edit", 0.9, "brochure", 0.9))
    d = await tool_router.decide_tool("rendila più colorata", artifacts=HTML)
    assert (d["tool"], d["action"]) == ("html_page", "edit")  # latest existing artifact
    d = await tool_router.decide_tool("rendi la brochure più colorata", artifacts=[])
    assert (d["tool"], d["action"]) == ("brochure", "create")


@pytest.mark.asyncio
async def test_low_confidence_and_errors_fall_back_to_chat(monkeypatch):
    _use(monkeypatch, _answers("create", 0.9, "image", 0.3))
    d = await tool_router.decide_tool("parlami dei gatti nello spazio")
    assert d["tool"] == "chat" and d["top"] == "image" and d["confidence"] == 0.3 and d["routed"]
    _use(monkeypatch, {}, status=500)
    assert (await tool_router.decide_tool("fai una brochure sul museo"))["tool"] == "brochure"


@pytest.mark.asyncio
@pytest.mark.parametrize("text,artifact", [
    ("Crea una pagina interattiva sul sistema solare", "html_page"),
    ("Genera una simulazione del pendolo", "html_page"),
    ("Build an interactive page about gravity", "html_page"),
    ("Prepara un quiz sul clima", "quiz"),
    ("Crea un dataset CSV", "dataset"),
    ("Crea una dispensa sul DNA", "dispensa"),
])
async def test_explicit_artifacts_survive_missing_routing_credentials(monkeypatch, text, artifact):
    monkeypatch.setattr(tool_router.settings, "OPENAI_API_KEY", "")
    decision = await tool_router.decide_tool(text)
    assert (decision["tool"], decision["action"]) == (artifact, "create")


@pytest.mark.asyncio
async def test_router_outage_keeps_edits_anchored_to_existing_page(monkeypatch):
    _use(monkeypatch, {}, status=503)
    for text in ["Aggiungi uno slider alla pagina", "Rendila più colorata", "cambia"]:
        decision = await tool_router.decide_tool(text, artifacts=HTML)
        assert (decision["tool"], decision["action"]) == ("html_page", "edit")


@pytest.mark.asyncio
@pytest.mark.parametrize("text", [
    "Spiegami come creare una pagina HTML", "Come posso creare un quiz?",
    "Non creare una pagina interattiva", "Mostrami solo il codice HTML",
    "What is the best way to create a web page?",
])
async def test_fallback_keeps_explanations_and_code_only_requests_in_chat(monkeypatch, text):
    monkeypatch.setattr(tool_router.settings, "OPENAI_API_KEY", "")
    assert (await tool_router.decide_tool(text, artifacts=HTML))["tool"] == "chat"


@pytest.mark.asyncio
async def test_fallback_respects_allowed_artifacts_and_does_not_edit_another_type(monkeypatch):
    monkeypatch.setattr(tool_router.settings, "OPENAI_API_KEY", "")
    assert (await tool_router.decide_tool("Crea una pagina HTML", allowed=["quiz"]))["tool"] == "chat"
    decision = await tool_router.decide_tool("Modifica la pagina HTML", artifacts=[{"type": "image"}])
    assert (decision["tool"], decision["action"]) == ("html_page", "create")


@pytest.mark.asyncio
async def test_ask_about_keeps_artifact(monkeypatch):
    _use(monkeypatch, _answers("ask_about", 0.9, "html_page", 0.9))
    d = await tool_router.decide_tool("cosa fa questa pagina?", artifacts=HTML)
    assert (d["tool"], d["action"]) == ("html_page", "ask_about")


@pytest.mark.asyncio
async def test_unsure_artifact_on_edit_anchors_to_latest(monkeypatch):
    _use(monkeypatch, _answers("edit", 0.9, "image", 0.4))
    d = await tool_router.decide_tool("rendila più colorata", artifacts=HTML)
    assert (d["tool"], d["action"]) == ("html_page", "edit")


@pytest.mark.asyncio
@pytest.mark.parametrize('text', ['voglio una deep research', 'Deep research energia Italia', 'Fammi una ricerca approfondita sul clima'])
async def test_explicit_research_does_not_need_a_model_or_api_key(monkeypatch, text):
    monkeypatch.setattr(tool_router.settings, 'OPENAI_API_KEY', '')
    decision = await tool_router.decide_tool(text, allowed=['deep_research', 'podcast'])
    assert decision['tool'] == 'deep_research' and decision['action'] == 'create'


@pytest.mark.asyncio
async def test_decision_model_can_choose_research_and_respects_allowed_tools(monkeypatch):
    sent = []
    _use(monkeypatch, _answers('create', .94, 'deep_research', .95), sent=sent)
    assert (await tool_router.decide_tool('Indaga in dettaglio le nuove politiche energetiche', allowed=['deep_research']))['tool'] == 'deep_research'
    assert 'deep_research' in {a['value'] for a in sent[0]['questions'][1]['choices']}
    _use(monkeypatch, _answers('chat', .99, 'none', .99))
    assert (await tool_router.decide_tool('Cos’è la deep research?'))['tool'] == 'chat'
    assert (await tool_router.decide_tool('voglio una deep research', allowed=['image']))['tool'] == 'chat'


def _split(actions, artifacts):
    """Decisions answer whose probability is spread over several values (the first is the model's choice)."""
    def answer(name, probs):
        best = max(probs, key=probs.get)
        return {"type": "choice", "name": name, "choice": best, "confidence": probs[best],
                "probabilities": [{"value": v, "probability": p} for v, p in probs.items()]}
    return {"answers": [answer("action", actions), answer("artifact", artifacts)]}


@pytest.mark.asyncio
async def test_document_and_dispensa_are_judged_together(monkeypatch):
    # Real split seen in the support chat: neither kind alone passed the threshold, the request fell to plain chat.
    _use(monkeypatch, _split({"create": 0.96, "chat": 0.04}, {"document": 0.52, "dispensa": 0.22, "none": 0.26}))
    d = await tool_router.decide_tool("Ora fammi un documento che sia un piccolo manuale di Python")
    assert (d["tool"], d["action"], d["routed"]) == ("document", "create", True)


@pytest.mark.asyncio
async def test_the_noun_the_user_wrote_picks_the_written_kind(monkeypatch):
    _use(monkeypatch, _split({"edit": 0.83, "create": 0.16, "chat": 0.01}, {"dispensa": 0.62, "document": 0.25, "none": 0.13}))
    d = await tool_router.decide_tool("metti tutto in un documento", artifacts=[{"type": "image"}])
    assert (d["tool"], d["action"]) == ("document", "create")


@pytest.mark.asyncio
async def test_edit_or_create_of_a_platform_section_is_one_intent(monkeypatch):
    _use(monkeypatch, _split({"edit": 0.51, "create": 0.48, "chat": 0.01}, {"document": 0.76, "dispensa": 0.16, "none": 0.08}))
    d = await tool_router.decide_tool("devi scrivermi un documento", artifacts=[{"type": "image"}])
    assert (d["tool"], d["action"]) == ("document", "create")


@pytest.mark.asyncio
@pytest.mark.parametrize("text", ["Scrivimi un piccolo manuale Python", "metti tutto in un documento"])
async def test_written_documents_survive_missing_routing_credentials(monkeypatch, text):
    monkeypatch.setattr(tool_router.settings, "OPENAI_API_KEY", "")
    d = await tool_router.decide_tool(text)
    assert (d["tool"], d["action"]) == ("document", "create")


def test_attached_documents_note_names_no_kind():
    assert tool_router.named_written_kind("riassumi\nDocumenti allegati: a.pdf", ["document", "dispensa"]) is None
    assert tool_router.named_written_kind("trasforma la dispensa in un documento", ["document", "dispensa"]) == "document"


# A chat that changed task: page first, then an unrelated document handed to the editor.
PAGE_THEN_DOC = [{"type": "html_page", "detail": "v1 · Sistema solare"}, {"type": "document", "detail": "Regolamento gita · 1 messaggi fa"}]


@pytest.mark.asyncio
async def test_follow_up_edit_targets_the_newest_task_not_the_first(monkeypatch):
    # The model is sure it is an edit but not of what: the newest work (the document) is meant, not the page.
    _use(monkeypatch, _answers("edit", 0.9, "html_page", 0.4))
    d = await tool_router.decide_tool("aggiungi una sezione sulle autorizzazioni", artifacts=PAGE_THEN_DOC)
    assert (d["tool"], d["action"]) == ("document", "edit")


@pytest.mark.asyncio
async def test_the_noun_beats_the_model_guess_for_existing_artifacts(monkeypatch):
    _use(monkeypatch, _answers("edit", 0.9, "html_page", 0.8))
    d = await tool_router.decide_tool("modifica il documento: aggiungi le date", artifacts=PAGE_THEN_DOC)
    assert (d["tool"], d["action"]) == ("document", "edit")


@pytest.mark.asyncio
async def test_named_missing_artifact_is_new_work_not_the_older_page(monkeypatch):
    _use(monkeypatch, _answers("edit", 0.9, "quiz", 0.9))
    d = await tool_router.decide_tool("modifica il quiz con domande più difficili", artifacts=[{"type": "html_page"}])
    assert (d["tool"], d["action"]) == ("quiz", "create")


@pytest.mark.asyncio
async def test_questions_about_a_handed_off_section_stay_in_chat(monkeypatch):
    _use(monkeypatch, _answers("ask_about", 0.9, "document", 0.9))
    d = await tool_router.decide_tool("cosa c'è scritto nel documento?", artifacts=PAGE_THEN_DOC)
    assert d["tool"] == "chat"


@pytest.mark.asyncio
@pytest.mark.parametrize("text", [
    "Crea una tabella in Documenti con due colonne",
    "Genera una tabella CSV in Documenti",
    "Prepara un CSV con le spese della gita",
    "Crea una tabella in Documenti\nDocumenti allegati: relazione.docx",
    "Voglio una tabella con abstract e testo approfondito per descrivere un hackathon di sette giorni",
    "Vorrei uno sheet con le colonne Abstract e Testo approfondito",
    "Metti tutto in uno sheet con i dati già tabulati",
    "Trasforma il documento in un foglio di calcolo",
    "Voglio una tabella compilata, non un documento Word",
])
async def test_standalone_table_goes_to_spreadsheet_editor(monkeypatch, text):
    _use(monkeypatch, _answers("create", 0.99, "document", 0.99))
    decision = await tool_router.decide_tool(
        text, allowed=["document", "spreadsheet", "dataset"], artifacts=[{"type": "document"}],
    )
    assert (decision["tool"], decision["action"]) == ("spreadsheet", "create")


@pytest.mark.asyncio
@pytest.mark.parametrize("text", [
    "Scrivi un documento con una tabella riepilogativa",
    "Crea una tabella riepilogativa in un documento Word",
])
async def test_written_document_can_include_a_table(monkeypatch, text):
    _use(monkeypatch, _answers("create", 0.95, "document", 0.95))
    decision = await tool_router.decide_tool(text)
    assert decision["tool"] == "document"


def test_spreadsheet_intent_respects_explanations_and_available_tools():
    assert tool_router.fallback_tool_decision("Spiegami come creare una tabella", None, [])["tool"] == "chat"
    assert tool_router.fallback_tool_decision("Non voglio una tabella", None, [])["tool"] == "chat"
    assert tool_router.fallback_tool_decision("Vorrei uno sheet", ["document"], [])["tool"] == "chat"


def test_focus_rule_only_for_multi_turn_chats():
    from app.services.llm_service import FOCUS_RULE_MARKER, with_conversation_rules
    one = with_conversation_rules("sys", [{"role": "user", "content": "ciao"}])
    many = with_conversation_rules("sys", [{"role": "user", "content": "a"}, {"role": "assistant", "content": "b"}, {"role": "user", "content": "c"}])
    assert FOCUS_RULE_MARKER not in one and FOCUS_RULE_MARKER in many
    assert with_conversation_rules(many, [{"role": "user"}] * 3).count(FOCUS_RULE_MARKER) == 1
