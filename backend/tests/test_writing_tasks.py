import json

from app.services import authenticated_writing as aw


def _doc(html: str) -> str:
    return json.dumps({"type": "document_v1", "htmlContent": html})


def test_words_split_on_paragraphs_and_breaks():
    content = _doc("<p>Ciao</p><p>mondo<br>bello</p><p>l'albero &egrave; — alto!</p>")
    assert aw.document_words(content) == 6


def test_text_blocks_one_line_per_paragraph():
    content = _doc("<h2>Titolo</h2><p>Prima <strong>riga</strong></p><p></p><p>Seconda</p>")
    assert aw.document_text_blocks(content) == "Titolo\nPrima riga\nSeconda"
