from app.api.v1.endpoints.admin_reports import _analyze_texts, _bucketize, _pct, _quantiles


def test_analyze_texts_intents_and_terms():
    texts = [
        "Scrivi il tema sulla fotosintesi clorofilliana",
        "Perché le piante hanno bisogno della luce? Non ho capito la fotosintesi",
        "È corretto questo svolgimento? Controlla la fotosintesi",
        "Secondo me la fotosintesi serve alle piante perché producono zucchero e quindi crescono, ma non capisco il ruolo della clorofilla",
    ]
    out = _analyze_texts(texts)
    intents = {i["key"]: i["count"] for i in out["intents"]}
    assert out["n"] == 4
    assert intents["richiesta_di_produzione"] == 1
    assert intents["richiesta_di_comprensione"] == 2
    assert intents["verifica_e_feedback"] == 1
    assert out["top_terms"][0]["term"] == "fotosintesi"
    assert out["share_questions_pct"] == 50.0
    assert out["share_elaborated_pct"] == 25.0


def test_empty_and_helpers():
    assert _analyze_texts(["", "  "]) == {"n": 0}
    assert _pct(1, 0) is None
    assert _quantiles([])["n"] == 0
    assert _quantiles([1, 2, 3, 4, 10])["median"] == 3
    assert [b["count"] for b in _bucketize([1, 2, 5], [("a", 0, 3), ("b", 3, 9)])] == [2, 1]
