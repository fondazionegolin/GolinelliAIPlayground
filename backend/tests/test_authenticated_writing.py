import json
from types import SimpleNamespace

from app.services import authenticated_writing as aw


def _content(html: str) -> str:
    return json.dumps({"type": "document_v1", "htmlContent": html})


def _batch(seq, events, text, session="s1", client_seq=None):
    return SimpleNamespace(seq=seq, client_seq=client_seq or seq, writer_session=session, events_json=json.dumps(events),
                           text_len=len(text), digest=aw.digest_text(text))


def _typing(text, start, gap=180):
    return [[start + i * gap, "k", 1, 0] for i, _ in enumerate(text)]


def test_clean_typed_document_balances_and_matches():
    first = "Ciao mondo"
    events = [[999, "open", 0, "ua"]] + _typing(first, 1000)
    second_start = events[-1][0] + 15_000  # a 15 s pause
    events2 = _typing(" bello", second_start) + [[second_start + 2_000, "k", 0, 1]]  # one backspace
    text = "Ciao mondo bell"
    report = aw.compute_report([_batch(1, events, first), _batch(2, events2, text)], _content(f"<p>{text}</p>"))
    integrity = report["integrity"]
    assert integrity["log_balanced"] and integrity["content_matches_log"] and integrity["clean"]
    assert report["production"]["chars_typed"] == len(first) + len(" bello")
    assert report["production"]["chars_deleted"] == 1
    assert report["fluency"]["pauses_10_60s"] == 1
    assert report["summary"]["final_words"] == 3


def test_text_not_in_log_is_flagged():
    events = _typing("abc", 1000)
    report = aw.compute_report([_batch(1, events, "abc")], _content("<p>abc e un paragrafo incollato</p>"))
    assert not report["integrity"]["content_matches_log"]
    assert not report["integrity"]["clean"]


def test_unbalanced_log_and_unexplained_insertions():
    events = _typing("ab", 1000) + [[2000, "x", 40, 0]]
    report = aw.compute_report([_batch(1, events, "ab")], _content("<p>ab</p>"))
    assert not report["integrity"]["log_balanced"]
    assert report["integrity"]["unexplained_insertions"] == 1


def test_focus_losses_and_blocked_attempts():
    events = _typing("abcd", 1000) + [[2000, "blur", 0, 0], [32_000, "focus", 0, 0], [33_000, "paste", 120, 0], [33_100, "ins", 30, "insertReplacementText"]]
    report = aw.compute_report([_batch(1, events, "abcd")], _content("<p>abcd</p>"))
    assert report["attention"]["focus_losses"] == 1
    assert report["attention"]["away_total_s"] == 30
    assert report["integrity"]["blocked_attempts"]["paste"] == 1
    assert report["integrity"]["blocked_chars"] == 150


def test_batches_are_read_in_writing_order_and_retries_do_not_count_as_gaps():
    a = _typing("ab", 1000)
    b = _typing("cd", 5000)
    # The second batch arrived first (keepalive at tab close): order by time, not by arrival.
    report = aw.compute_report([_batch(2, a, "ab", client_seq=1), _batch(1, b, "abcd", client_seq=2)], _content("<p>abcd</p>"))
    assert report["integrity"]["log_balanced"] and report["integrity"]["missing_batches"] == 0


def test_digest_ignores_whitespace_and_entities():
    assert aw.content_digest(_content("<p>Ciao&nbsp;mondo</p><p>due</p>")) == aw.digest_text("Ciao mondo\ndue")


def _level(signals, key):
    return next(s for s in signals if s["key"] == key)["level"]


def test_live_signals_follow_what_happens_now():
    now = 10 * 60_000
    typing = [[now - 120_000 + i * 600, "k", 1, 0] for i in range(150)]  # ~100 car/min, last key 30 s ago
    signals = aw.live_signals(typing, now)
    assert _level(signals, "pause") == "yellow"
    assert _level(signals, "speed") == "green"
    assert _level(signals, "corrections") == "green"
    assert _level(signals, "focus") == "green"
    away = typing + [[now - 20_000, "blur", 0, 0]]
    assert _level(aw.live_signals(away, now), "focus") == "red"
    heavy = typing + [[now - 25_000 + i, "k", 0, 1] for i in range(80)]
    assert _level(aw.live_signals(heavy, now), "corrections") == "red"
    assert _level(aw.live_signals(typing, now + 5 * 60_000), "pause") == "red"
    assert all(s["level"] == "idle" for s in aw.live_signals(typing, now, sealed=True) if s["key"] != "blocked")
