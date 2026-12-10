"""Text understanding in Dataflow Studio: synthetic labelled texts, AI analysis, word counts and a trainable text classifier."""
import json
import re
from types import SimpleNamespace

import pytest

from app.services import agentic_runtime as runtime
from app.services.agentic_assistant import infer_columns
from app.services.dataflow_nodes import NODE_REGISTRY, execute_data_node

POSITIVE = ["ottimo pranzo oggi", "buonissima la pasta", "porzioni abbondanti e buone", "servizio gentile e veloce",
            "la pizza era ottima", "dolce buonissimo", "ottimo menu vario", "personale gentile", "pasta buona e calda", "ottimo e abbondante"]
NEGATIVE = ["pasta fredda e scotta", "pessimo servizio lento", "porzioni scarse e fredde", "cibo insipido e freddo",
            "pessima la pizza bruciata", "attesa lunga e cibo freddo", "pessimo menu ripetitivo", "personale scortese", "carne dura e fredda", "pessimo e scarso"]
TABLE = {"columns": ["testo", "etichetta"], "rows": [*({"testo": t, "etichetta": "positivo"} for t in POSITIVE), *({"testo": t, "etichetta": "negativo"} for t in NEGATIVE)]}


def reply(value):
    return SimpleNamespace(content=json.dumps(value, ensure_ascii=False), provider="test", model="m", prompt_tokens=10, completion_tokens=5)


def test_new_nodes_are_registered():
    for node in ("ai.text_dataset", "nlp.ai_classify", "nlp.word_frequency", "ml.text_classifier"):
        assert node in NODE_REGISTRY


@pytest.mark.asyncio
async def test_text_classifier_learns_sentiment_and_predicts_new_sentences():
    trained = await execute_data_node("ml.text_classifier", {"train": TABLE}, {"text_column": "testo", "target_column": "etichetta", "test_size": .3}, {})
    metrics = trained["metrics"]
    assert metrics["testi_prova"] == 6 and metrics["testi_addestramento"] == 14
    assert set(metrics["classi"]) == {"positivo", "negativo"}
    assert "vero positivo" in metrics["matrice_confusione"]
    assert trained["words"]["columns"] == ["classe", "parola", "peso"]
    top_negative = [row["parola"] for row in trained["words"]["rows"] if row["classe"] == "negativo"][:5]
    assert {"pessimo", "freddo", "fredda", "fredde", "scarse", "scarso", "scotta", "lenta", "lento"} & set(top_negative)
    new = {"columns": ["frase"], "rows": [{"frase": "pranzo ottimo e buono"}, {"frase": "pessimo, tutto freddo"}]}
    predicted = await execute_data_node("ml.predict", {"model": trained["model"], "data": new}, {}, {})
    assert [row["prediction"] for row in predicted["predictions"]["rows"]] == ["positivo", "negativo"]
    assert all(0 <= row["sicurezza"] <= 1 for row in predicted["predictions"]["rows"])


@pytest.mark.asyncio
async def test_text_classifier_uses_a_connected_test_table_and_rejects_one_label():
    test = {"columns": ["testo", "etichetta"], "rows": [{"testo": "ottimo pranzo", "etichetta": "positivo"}, {"testo": "pessimo e freddo", "etichetta": "negativo"}]}
    trained = await execute_data_node("ml.text_classifier", {"train": TABLE, "test": test}, {"algorithm": "logistic", "features": "parole_e_coppie"}, {})
    assert trained["metrics"]["testi_prova"] == 2 and trained["metrics"]["accuracy"] == 1
    single = {"columns": ["testo", "etichetta"], "rows": [{"testo": t, "etichetta": "positivo"} for t in POSITIVE]}
    with pytest.raises(ValueError, match="due etichette"):
        await execute_data_node("ml.text_classifier", {"train": single}, {}, {})


@pytest.mark.asyncio
async def test_word_frequency_drops_stopwords_and_splits_by_label():
    out = await execute_data_node("nlp.word_frequency", {"table": TABLE}, {"column": "testo", "group_column": "etichetta", "top": 3}, {})
    assert out["table"]["columns"] == ["etichetta", "parola", "conteggio"]
    negatives = [row for row in out["table"]["rows"] if row["etichetta"] == "negativo"]
    assert negatives[0]["parola"] == "pessimo" and len(negatives) == 3
    assert not any(row["parola"] in {"e", "la", "il"} for row in out["table"]["rows"])


@pytest.mark.asyncio
async def test_ai_text_dataset_is_balanced_and_deduplicated(monkeypatch):
    prompts = []

    async def generate(**kwargs):
        content = kwargs["messages"][0]["content"]
        prompts.append(content)
        label = re.search(r"è «([^»]+)»", content).group(1)
        count = int(re.search(r"Scrivi (\d+) testi", content).group(1))
        texts = [f"{label} esempio {i}" for i in range(count)]
        return reply(texts + texts[:2])  # duplicates must be dropped

    monkeypatch.setattr(runtime.llm_service, "generate", generate)
    monkeypatch.setattr(runtime, "_pick_model", lambda *args: ("test", "m"))
    result = await runtime.execute_node_isolated({"id": "ai.text_dataset", "config": {"task": "sentiment", "per_label": 6, "context": "mensa"}}, {})
    table = result["output"]["table"]
    assert table["columns"] == ["testo", "etichetta"] and table["rowCount"] == 18
    assert result["output"]["metadata"]["per_label"] == {"positivo": 6, "negativo": 6, "neutro": 6}
    assert len(prompts) == 3 and all("mensa" in prompt for prompt in prompts)


@pytest.mark.asyncio
async def test_ai_classify_maps_labels_and_measures_accuracy(monkeypatch):
    async def generate(**kwargs):
        rows = json.loads(kwargs["messages"][0]["content"])
        # Out-of-order answers with sloppy casing; one wrong guess.
        return reply([{"row_id": row["row_id"], "value": ("POSITIVO" if "ottim" in row["testo"] or row["row_id"] == 19 else "Negativo"), "confidence": 0.9}
                      for row in reversed(rows)])

    monkeypatch.setattr(runtime.llm_service, "generate", generate)
    monkeypatch.setattr(runtime, "_pick_model", lambda *args: ("test", "m"))
    config = {"column": "testo", "task": "sentiment", "labels": "positivo,negativo", "output_column": "sentiment_ai", "compare_column": "etichetta"}
    result = await runtime.execute_node_isolated({"id": "nlp.ai_classify", "config": config}, {"table": TABLE})
    out = result["output"]
    assert out["table"]["columns"] == ["testo", "etichetta", "sentiment_ai", "sicurezza"]
    assert {row["sentiment_ai"] for row in out["table"]["rows"]} == {"positivo", "negativo"}
    assert out["table"]["rows"][0]["testo"] == TABLE["rows"][0]["testo"]
    expected_errors = sum(1 for i, row in enumerate(TABLE["rows"]) if ("positivo" if "ottim" in row["testo"] or i == 19 else "negativo") != row["etichetta"])
    assert out["metrics"]["errori"] == expected_errors
    assert out["metrics"]["accuratezza_ai"] == round(1 - expected_errors / 20, 4)


@pytest.mark.asyncio
async def test_ai_classify_fails_clearly_when_rows_are_missing(monkeypatch):
    async def generate(**kwargs):
        rows = json.loads(kwargs["messages"][0]["content"])
        return reply([{"row_id": rows[0]["row_id"], "value": "positivo"}])

    monkeypatch.setattr(runtime.llm_service, "generate", generate)
    monkeypatch.setattr(runtime, "_pick_model", lambda *args: ("test", "m"))
    with pytest.raises(ValueError, match="non ha risposto"):
        await runtime.execute_node_isolated({"id": "nlp.ai_classify", "config": {"column": "testo"}}, {"table": TABLE})


def test_builder_knows_the_columns_of_text_nodes():
    graph = {"nodes": [
        {"instanceId": "gen", "id": "ai.text_dataset", "config": {}},
        {"instanceId": "ai", "id": "nlp.ai_classify", "config": {"output_column": "sentiment_ai"}},
        {"instanceId": "words", "id": "nlp.word_frequency", "config": {"group_column": "etichetta"}},
    ], "edges": [
        {"from": "gen", "sourcePort": "table", "to": "ai", "targetPort": "table"},
        {"from": "gen", "sourcePort": "table", "to": "words", "targetPort": "table"},
    ]}
    assert infer_columns(graph, "ai", "table") == ["testo", "etichetta", "sentiment_ai", "sicurezza"]
    assert infer_columns(graph, "words", "table") == ["etichetta", "parola", "conteggio"]
