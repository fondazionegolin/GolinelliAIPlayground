"""What a student may see of a task, and the quiz score computed by the server.

Generated tasks carry the answer key in two places: per-question fields in ``content_json`` (``correctIndex``,
``sampleAnswer``, ``explanation``) and sometimes a «CHIAVE DI CORREZIONE» paragraph appended to the description.
Before a student hands in, neither may reach the browser; afterwards the review shows them (a quiz cannot be
handed in again, so revealing it cannot be used to improve the score). The score is computed here from the
answers, never taken from the client.
"""
from __future__ import annotations

import json
import re
from typing import Any

from app.services.task_results import _answers_by_question, _cell, _quiz_questions

# Fields that reveal the solution of a question.
KEY_FIELDS = {"correctIndex", "correct_index", "correct", "sampleAnswer", "sample_answer", "explanation", "spiegazione",
              "solution", "soluzione", "rispostaCorretta", "risposta_corretta", "answerKey", "answer_key"}

# A key appended to the description as an UPPERCASE heading: «CHIAVE DI CORREZIONE — DOCENTE 1. B …», «SOLUZIONI: …».
# Case-sensitive on purpose: «indica le risposte corrette» in ordinary instructions must stay visible.
_KEY_HEADING = re.compile(
    r"(?:^|[\s.—–-])((?:CHIAVE\s+DI\s+CORREZIONE|CHIAVE\s+DELLE\s+RISPOSTE|SOLUZIONI|RISPOSTE\s+CORRETTE|ANSWER\s+KEY)\b)"
)


def split_answer_key(description: str | None) -> tuple[str, str]:
    """(text for students, answer key for the teacher). The key starts at its heading and runs to the end."""
    text = (description or "").strip()
    match = _KEY_HEADING.search(text)
    if not match:
        return text, ""
    start = match.start(1)
    return text[:start].rstrip(" \n—–-:").strip(), text[start:].strip()


def _strip(value: Any) -> Any:
    if isinstance(value, dict):
        return {k: _strip(v) for k, v in value.items() if k not in KEY_FIELDS}
    if isinstance(value, list):
        return [_strip(v) for v in value]
    return value


def student_content(content_json: str | None, *, reveal: bool) -> str | None:
    """content_json as the student receives it: questions without their solutions unless ``reveal``."""
    if not content_json or reveal:
        return content_json
    try:
        data = json.loads(content_json)
    except (TypeError, ValueError):
        return content_json
    if not isinstance(data, dict):
        return content_json
    cleaned = dict(data)
    for key in ("questions", "domande"):
        if isinstance(cleaned.get(key), list):
            cleaned[key] = _strip(cleaned[key])
    for key in KEY_FIELDS:
        cleaned.pop(key, None)
    return json.dumps(cleaned, ensure_ascii=False)


def quiz_score(task_content_json: str | None, answers_json: str | None) -> str | None:
    """«correct/graded» over the multiple-choice questions that have a key; None when nothing can be graded."""
    try:
        task_content = json.loads(task_content_json) if task_content_json else None
    except (TypeError, ValueError):
        return None
    questions = [q for q in _quiz_questions(task_content) if q["type"] == "mcq" and q["correct_index"] is not None]
    if not questions:
        return None
    answers = _answers_by_question(answers_json)
    correct = sum(1 for q in questions if _cell(q, answers.get(q["index"])).get("correct") is True)
    return f"{correct}/{len(questions)}"
