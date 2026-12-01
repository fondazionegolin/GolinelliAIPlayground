from app.services import interaction_annotations as ann
from app.services import interaction_ledger as ledger
from app.services import platform_results as pr
from app.services import session_interaction_context as ctx


def test_usage_types_map_to_tools():
    assert ledger.tool_of_usage("coding_generate_stream") == "vibe"
    assert ledger.tool_of_usage("teacherbot_chat") == "teacherbot"
    assert ledger.tool_of_usage("student_chat_stream") == "chatbot"
    assert ledger.tool_of_usage("notebook_coding_agent") == "notebook"
    assert ledger.tool_of_usage("image_to_3d") == "3d"
    assert ledger.tool_of_usage("img2img") == "image"
    assert ledger.tool_of_usage("vision_analysis") == "vision"
    assert ledger.tool_of_usage("dataflow:ai.generate_dataset") == "dataflow"


def test_pairs_student_prompt_with_next_reply():
    pairs = ledger._pairs([("user", "ciao", 1), ("assistant", "risposta", 2), ("user", "", 3), ("user", "altra", 4)])
    assert pairs == [("ciao", "risposta", 1), ("altra", "", 4)]


def test_annotation_parser_is_robust():
    raw = 'testo {"summary": "ok", "scores": {"formulazione": "3/4", "iterazione": 5, "autonomia": "due"}, "confidence": "alta", "risks": ["a","b","c"]}'
    data = ann._parse(raw)
    assert data["scores"]["formulazione"] == 3 and data["scores"]["iterazione"] == 4 and data["scores"]["autonomia"] == 1
    assert data["confidence"] == 0.0 and len(data["risks"]) == 2
    assert ann._parse("niente json") is None


def test_platform_event_values():
    assert pr._truthy(True) is True and pr._truthy("corretta") is True and pr._truthy(0) is False and pr._truthy("forse") is None
    assert pr._score(0.8) == 80 and pr._score("75%") == 75 and pr._score(140) == 100 and pr._score("x") is None


def test_review_requests_are_recognised():
    assert ctx.wants_interaction_review("Fammi un report sull'uso dei chatbot")
    assert ctx.wants_interaction_review("valuta come i ragazzi usano Vibe Lab")
    assert not ctx.wants_interaction_review("crea un quiz sulle frazioni")
