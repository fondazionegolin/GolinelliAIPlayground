"""Notebook p5.js agent: static camera/full-screen findings, diff review and the repair round after browser verification."""
import asyncio

from app.api.v1.endpoints import notebooks as nb


MISALIGNED = """let video, handPose, hands = [];
function preload() { handPose = ml5.handPose(); }
function setup() {
  createCanvas(windowWidth, windowHeight);
  video = createCapture(VIDEO);
  video.size(width, height);
  handPose.detectStart(video, (r) => { hands = r; });
}
function draw() {
  image(video, 0, 0, width, height);
  const kp = hands[0].keypoints[0];
  circle(width - kp.x, kp.y, 10);
}
"""

ALIGNED = """let video, handPose, hands = [];
function preload() { handPose = ml5.handPose(); }
function setup() {
  createCanvas(windowWidth, windowHeight);
  video = createCapture(VIDEO); video.size(640, 480); video.hide();
  handPose.detectStart(video, (r) => { hands = r; });
}
function draw() {
  GolinelliCam.draw(video);
  for (const hand of hands) {
    const p = GolinelliCam.videoPoint(hand.keypoints[0], video);
    circle(p.x, p.y, 10);
  }
}
function windowResized() { resizeCanvas(windowWidth, windowHeight); }
"""


def test_static_findings_flag_full_screen_camera_bugs():
    findings = " ".join(nb._p5_static_findings(MISALIGNED, []))
    assert "«ml5»" in findings  # library used but not active
    assert "windowResized" in findings
    assert "video.size(width" in findings
    assert "GolinelliCam.draw" in findings
    assert "[0]" in findings


def test_static_findings_clean_for_golinellicam_sketch():
    assert nb._p5_static_findings(ALIGNED, ["ml5"]) == []


def test_review_diff_text_marks_added_and_removed_lines():
    text = nb._format_hunks_for_review(nb._build_hunks("a\nb\nc", "a\nB\nc"))
    assert "-b" in text and "+B" in text


def test_repair_round_diffs_against_student_code_without_llm_review(monkeypatch):
    seen_focuses: list[str] = []
    seen_inputs: dict = {}

    async def fake_codegen(project_type, active_source, last_output, user_prompt, provider, model,
                           previous_failures="", context_note=""):
        seen_inputs["source"] = active_source
        seen_inputs["errors"] = last_output
        seen_inputs["context"] = context_note
        return ("piano", "corretto", [{"search": "image(video, 0, 0, width, height);", "replace": "GolinelliCam.draw(video);"}], [], None)

    async def fake_review(project_type, content, user_prompt, last_output, focus, provider, model,
                          syntax_error="", diff_text="", findings=None):
        seen_focuses.extend(focus if isinstance(focus, list) else [focus])
        assert "+  GolinelliCam.draw(video);" in diff_text
        return [], []

    monkeypatch.setattr(nb, "_notebook_codegen_edits", fake_codegen)
    monkeypatch.setattr(nb, "_notebook_review_edits", fake_review)

    student_code = "function setup() { createCanvas(400, 400); }\nfunction draw() { background(0); }\n"

    async def run():
        out = []
        async for kind, payload in nb._run_agent_pipeline_stream(
            "p5js", MISALIGNED, "1. TypeError: Cannot read properties of undefined (reading 'keypoints')",
            "metti un cerchio sul polso", False, override=("x", "y"),
            diff_base=student_code, active_libraries=["ml5"],
        ):
            out.append((kind, payload))
        return out

    events = asyncio.run(run())
    proposals, _summary = [p for k, p in events if k == "final"][0]
    assert seen_inputs["source"] == MISALIGNED  # the agent fixes its own previous proposal
    assert "keypoints" in seen_inputs["errors"]
    assert "Librerie p5 attive nel notebook: ml5" in seen_inputs["context"]
    assert seen_focuses == []  # repair rounds are re-verified in the browser, not by an LLM reviewer
    proposal = proposals[0]
    # The diff shown to the student is against their real code, not against the failed proposal.
    assert proposal["line_end"] == len(student_code.splitlines())
    removed = [r["text"] for h in proposal["hunks"] for r in h["rows"] if r["op"] == "del"]
    assert any("createCanvas(400, 400)" in line for line in removed)
    assert "GolinelliCam.draw(video);" in proposal["replacement"]


def test_review_gate_skips_small_verified_p5_changes_and_merges_focuses():
    gate = nb._review_focuses
    assert gate("p5js", repairing=False, syntax_ok=True, findings=[], uses_camera=False, changed_lines=8) == []
    assert gate("p5js", repairing=False, syntax_ok=True, findings=[], uses_camera=False, changed_lines=60) == ["bugs", "requirements"]
    assert gate("p5js", repairing=False, syntax_ok=False, findings=[], uses_camera=False, changed_lines=2) == ["bugs", "requirements"]
    assert gate("p5js", repairing=False, syntax_ok=True, findings=["x"], uses_camera=True, changed_lines=2) == ["bugs", "requirements", "camera"]
    assert gate("python", repairing=False, syntax_ok=True, findings=[], uses_camera=False, changed_lines=1) == ["bugs", "requirements"]
    assert gate("p5js", repairing=True, syntax_ok=False, findings=["x"], uses_camera=True, changed_lines=99) == []


def test_single_reviewer_call_for_camera_sketch(monkeypatch):
    calls = []

    async def fake_codegen(*_args, **_kwargs):
        return ("piano", "fatto", [{"search": "image(video, 0, 0, width, height);", "replace": "GolinelliCam.draw(video);"}], [], None)

    async def fake_review(project_type, content, user_prompt, last_output, focus, *args, **kwargs):
        calls.append(focus)
        return [], []

    monkeypatch.setattr(nb, "_notebook_codegen_edits", fake_codegen)
    monkeypatch.setattr(nb, "_notebook_review_edits", fake_review)

    async def run():
        return [e async for e in nb._run_agent_pipeline_stream("p5js", MISALIGNED, "", "allinea", False,
                                                                override=("x", "y"), active_libraries=["ml5"])]

    asyncio.run(run())
    assert calls == [["bugs", "requirements", "camera"]]


def test_json_with_raw_newlines_in_code_strings_is_accepted():
    raw = '{"edits": [{"search": "a", "replace": "line1\n\tline2"}]}'
    assert nb._extract_json_object(raw)["edits"][0]["replace"] == "line1\n\tline2"


def _team(monkeypatch):
    seen = {"codegen": [], "plan": 0, "review": []}

    async def fake_codegen(project_type, active_source, last_output, user_prompt, provider, model, **_kw):
        seen["codegen"].append((model, user_prompt))
        return ("piano", "fatto", [], [], "function setup() { createCanvas(windowWidth, windowHeight); }\nfunction draw() { background(0); }\n")

    async def fake_plan(*_args):
        seen["plan"] += 1
        return "Struttura: setup e draw.", ["sfondo nero a schermo intero"]

    async def fake_review(project_type, content, user_prompt, last_output, focus, provider, model, *a, **k):
        seen["review"].append((model, focus))
        return [], []

    monkeypatch.setattr(nb, "_notebook_codegen_edits", fake_codegen)
    monkeypatch.setattr(nb, "_architect_plan", fake_plan)
    monkeypatch.setattr(nb, "_notebook_review_edits", fake_review)
    monkeypatch.setattr(nb, "_notebook_coder", lambda: ("w", "writer"))
    monkeypatch.setattr(nb, "_notebook_architect", lambda: ("a", "architect"))
    monkeypatch.setattr(nb, "_notebook_reviewer", lambda: ("r", "reviewer"))
    return seen


def test_new_sketch_gets_architect_plan_writer_and_checklist_review(monkeypatch):
    seen = _team(monkeypatch)

    async def run():
        return [e async for e in nb._run_agent_pipeline_stream("p5js", "", "", "sfondo nero", False)]

    asyncio.run(run())
    assert seen["plan"] == 1
    assert seen["codegen"][0][0] == "writer" and "CHECKLIST" in seen["codegen"][0][1]
    assert seen["review"] == [("reviewer", ["bugs", "requirements"])]


def test_second_repair_round_escalates_to_architect_without_plan_or_review(monkeypatch):
    seen = _team(monkeypatch)

    async def run(round_no):
        return [e async for e in nb._run_agent_pipeline_stream(
            "p5js", ALIGNED, "1. TypeError", "x", False, diff_base="", active_libraries=["ml5"], repair_round=round_no)]

    asyncio.run(run(1))
    asyncio.run(run(2))
    assert [m for m, _ in seen["codegen"]] == ["writer", "architect"]
    assert seen["plan"] == 0 and seen["review"] == []


def test_writer_block_format_keeps_code_out_of_json():
    raw = ('{"reasoning": "piano", "summary": "fatto", "required_libraries": []}\n'
           '<<<<<<< SEARCH\nfill("red");\n=======\nfill("blue"); // "quoted" \\ backslash\n>>>>>>> REPLACE\n')
    meta, edits, full = nb._parse_writer_output(raw)
    assert meta["summary"] == "fatto" and full is None
    assert edits == [{"search": 'fill("red");', "replace": 'fill("blue"); // "quoted" \\ backslash'}]
    meta, edits, full = nb._parse_writer_output('{"summary": "nuovo"}\n<<<<<<< FILE\nfunction setup() {}\n>>>>>>> FILE')
    assert edits == [] and full == "function setup() {}"
    meta, edits, full = nb._parse_writer_output('{"summary": "ok", "edits": [{"search": "a", "replace": "b"}]}')
    assert edits == [{"search": "a", "replace": "b"}]
    assert nb._parse_writer_output('{"issues_found": []}')[1] == []
