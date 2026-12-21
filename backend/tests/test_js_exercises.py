from app.services import check_exercises, python_exercises, workbook_plan
from app.services.document_assist import code_language, exercise_mode


def test_language_detection():
    assert python_exercises.is_python_workbook("Eserciziario JavaScript sugli array")
    assert python_exercises.wants_javascript("Eserciziario JavaScript sugli array")
    assert python_exercises.wants_javascript("esercizi di js sul DOM")
    assert not python_exercises.wants_javascript("Eserciziario Python")
    assert not python_exercises.wants_javascript("confronto tra Python e JavaScript")


def test_rules_follow_the_language():
    assert "data-lang=\"javascript\"" in check_exercises.exercise_rules("eserciziario javascript")
    assert "language-python" in check_exercises.exercise_rules("eserciziario python")
    assert "javascript_exercise" in python_exercises.outline_rules_for("Eserciziario JavaScript")


def test_writer_language_from_request_or_document():
    assert code_language("aggiungi due esercizi", {"exercises": {"javascript": 3, "python": 0}}) == "javascript"
    assert code_language("aggiungi esercizi in Python", {"exercises": {"javascript": 3}}) == "python"
    assert code_language("aggiungi esercizi", {"exercises": {}}) == "python"
    assert exercise_mode("aggiungi un esercizio", {"exercises": {"javascript": 1}}) == (True, True)


def test_export_hides_solution_tests_and_page():
    html = ('<div data-type="python-exercise" data-lang="javascript" data-mode="web"><pre data-part="html"><code>&lt;p&gt;</code></pre>'
            '<pre data-part="starter"><code class="language-javascript">let x = 1</code></pre>'
            '<pre data-part="solution"><code>SEGRETO</code></pre><pre data-part="tests"><code>// test: a</code></pre></div>')
    out = python_exercises.strip_exercise_secrets(html)
    assert "let x = 1" in out and "SEGRETO" not in out and "test: a" not in out and "&lt;p&gt;" not in out


def test_plan_kinds():
    plan = {"chapters": [{"exercises": [{"kind": "javascript"}, {"kind": "javascript"}, {"kind": "answer"}]}]}
    assert workbook_plan.uses_python(plan) and workbook_plan.code_language(plan) == "JavaScript"
    assert "javascript" in workbook_plan.KINDS
