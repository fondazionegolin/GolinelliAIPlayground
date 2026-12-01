import json

from app.services import task_answer_key as key

QUIZ = json.dumps({"type": "quiz", "questions": [
    {"question": "[1 punto] Derivata?", "type": "mcq", "options": ["a", "b", "c"], "correctIndex": 1, "explanation": "perché b"},
    {"question": "[2 punti] Spiega", "type": "open", "options": [], "sampleAnswer": "la risposta attesa"},
    {"question": "Seconda", "type": "mcq", "options": ["x", "y"], "correctIndex": 0},
]})


def test_student_content_hides_solutions_until_revealed():
    hidden = json.loads(key.student_content(QUIZ, reveal=False))
    for question in hidden["questions"]:
        assert not set(question) & key.KEY_FIELDS
    assert hidden["questions"][0]["options"] == ["a", "b", "c"]  # what the student needs stays
    assert key.student_content(QUIZ, reveal=True) == QUIZ


def test_answer_key_in_description_is_split_off():
    text = ("ISTRUZIONI PER GLI STUDENTI — Rispondi a tutte le domande. Indica le risposte corrette con cura. "
            "CHIAVE DI CORREZIONE — DOCENTE 1. B. 2. A.")
    public, secret = key.split_answer_key(text)
    assert public == "ISTRUZIONI PER GLI STUDENTI — Rispondi a tutte le domande. Indica le risposte corrette con cura."
    assert secret.startswith("CHIAVE DI CORREZIONE")
    assert key.split_answer_key("Indica le risposte corrette.") == ("Indica le risposte corrette.", "")


def test_quiz_score_is_computed_from_answers_not_trusted():
    answers = json.dumps({"answers": [
        {"questionIndex": 0, "selectedIndex": 1},
        {"questionIndex": 1, "text": "qualcosa"},
        {"questionIndex": 2, "selectedIndex": 1},
    ]})
    assert key.quiz_score(QUIZ, answers) == "1/2"  # open questions are not auto-graded
    assert key.quiz_score(QUIZ, None) == "0/2"
    assert key.quiz_score(json.dumps({"questions": [{"question": "q", "type": "open"}]}), answers) is None
