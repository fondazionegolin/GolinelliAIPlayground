"""Final system prompt and sampling of a teacherbot chat turn.

The platform used to append its own «reply in Italian» and length blocks AFTER the teacher's prompt, so they won over the
teacher's rules (e.g. «if the student asks for another language, answer in both»). Now the platform defaults come first and
explicitly yield, the teacher's instructions are marked binding, and a short reminder closes the prompt (recency).
"""

from app.services.ui_language import build_output_language_instruction, build_response_length_instruction

# Teacher rules are followed more faithfully at low temperature; the slider can still go lower, never higher than this.
MAX_BOT_TEMPERATURE = 0.4

_LATEX = ("Per le formule matematiche usa LaTeX: $...$ nel testo e $$ su righe separate per le equazioni in blocco. "
          "Non racchiudere le formule in blocchi di codice.")

_PRIORITY_IT = (
    "PRIORITÀ DELLE ISTRUZIONI:\n"
    "- Le ISTRUZIONI DEL DOCENTE (più sotto) sono vincolanti e hanno la precedenza assoluta su tutto ciò che segue in questo blocco: lingua, lunghezza, stile.\n"
    "- I valori predefiniti qui sotto valgono SOLO dove il docente non dice nulla."
)
_PRIORITY_EN = (
    "INSTRUCTION PRIORITY:\n"
    "- The TEACHER'S INSTRUCTIONS (below) are binding and take absolute precedence over everything in this block: language, length, style.\n"
    "- The defaults here apply ONLY where the teacher says nothing."
)
_REMINDER_IT = (
    "PROMEMORIA FINALE: prima di ogni risposta rileggi le ISTRUZIONI DEL DOCENTE. Se contengono regole condizionali "
    "(es. «se lo studente chiede X, fai Y») controlla a ogni messaggio se la condizione si verifica e, in tal caso, applica la regola per intero, "
    "senza ometterne nessuna parte. Le regole del docente prevalgono sui valori predefiniti di lingua e lunghezza."
)
_REMINDER_EN = (
    "FINAL REMINDER: before every reply re-read the TEACHER'S INSTRUCTIONS. If they contain conditional rules "
    "(e.g. «if the student asks for X, do Y») check on every message whether the condition holds and, if so, apply the rule in full, "
    "leaving no part out. The teacher's rules override the default language and length values."
)


def finalize_bot_prompt(teacher_prompt: str, ui_language: str) -> str:
    """`teacher_prompt` is the bot's system prompt, with the knowledge-base context and any per-turn additions already in it."""
    en = ui_language == "en"
    defaults = "\n\n".join((_PRIORITY_EN if en else _PRIORITY_IT, build_output_language_instruction(ui_language), build_response_length_instruction(ui_language)))
    head, tail = ("TEACHER'S INSTRUCTIONS", "END OF TEACHER'S INSTRUCTIONS") if en else ("ISTRUZIONI DEL DOCENTE", "FINE ISTRUZIONI DEL DOCENTE")
    return f"{defaults}\n\n=== {head} ===\n{teacher_prompt.strip()}\n=== {tail} ===\n\n{_LATEX}\n\n{_REMINDER_EN if en else _REMINDER_IT}"


def bot_temperature(configured: float | None) -> float:
    value = 0.7 if configured is None else float(configured)
    return max(0.0, min(value, MAX_BOT_TEMPERATURE))
