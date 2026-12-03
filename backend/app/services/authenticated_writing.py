"""Scrittura autenticata: keystroke-level log of a document written only at the keyboard, and the metrics it yields.

The browser (frontend/src/lib/authenticatedWriting.ts) blocks paste, drop, copy/cut, autocorrect/dictation
replacements and every AI tool, and logs one compact event per text change or attention change:

    [t_ms_epoch, kind, a, b]

    k      typed change          a = chars inserted, b = chars deleted
    u      undo / redo           a, b as above
    x      change with no key    a, b as above (something wrote into the page without the keyboard)
    f      formatting only
    blur / focus                 window lost / regained focus
    hide / show                  tab hidden / visible again
    paste, drop, copy, cut, ins  blocked attempt (a = length when known, b = input type for «ins»)
    open / close                 writing session opened / closed (b = short client description)

Every batch also carries the text length and a digest (sha256 of the text without whitespace) of the document
after its last event, so the server can check that the log accounts for every character and that the saved
document is the one the log produced. The system reports metrics only: no automatic verdict.
"""
from __future__ import annotations

import hashlib
import html as html_lib
import json
import re
import statistics
from datetime import datetime, timezone
from typing import Iterable

TEXT_KINDS = {"k", "u", "x"}
BLOCKED_KINDS = {"paste", "drop", "copy", "cut", "ins"}
MAX_EVENTS_PER_BATCH = 4000
MAX_BATCH_BYTES = 400_000

BURST_GAP_MS = 2_000        # a pause of 2 s closes a burst of writing (P-burst, writing-process research)
HESITATION_MS = 2_000
LONG_PAUSE_MS = 10_000
VERY_LONG_PAUSE_MS = 60_000
ACTIVE_GAP_MS = 120_000     # beyond 2 min without typing the writer is not counted as writing
FLOW_MIN_MS = 60_000        # flow = at least a minute of writing with no pause over 10 s and no focus loss
BIG_DELETE = 20


# Same character class as WHITESPACE in frontend/src/lib/authenticatedWriting.ts: both sides must agree exactly.
_WHITESPACE = re.compile(r"[ \t\n\r\f\v\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+")


def digest_text(text: str) -> str:
    return hashlib.sha256(_WHITESPACE.sub("", text or "").encode("utf-8")).hexdigest()


def document_text(content_json: str | None) -> str:
    """Plain text of a document_v1 draft, as the editor's textContent would read it."""
    try:
        payload = json.loads(content_json or "{}")
    except (TypeError, ValueError):
        return ""
    raw = str(payload.get("htmlContent") or "") if isinstance(payload, dict) else ""
    return html_lib.unescape(re.sub(r"<[^>]+>", "", raw))


def document_text_blocks(content_json: str | None) -> str:
    """Plain text of a document_v1 draft with one line per paragraph (for task submissions and AI analysis)."""
    raw = re.sub(r"<br\s*/?>", "\n", document_html(content_json), flags=re.I)
    raw = re.sub(r"</(p|h[1-6]|li|blockquote|div)>", "\n", raw, flags=re.I)
    text = html_lib.unescape(re.sub(r"<[^>]+>", "", raw))
    return "\n".join(line.strip() for line in text.splitlines() if line.strip())


def document_words(content_json: str | None) -> int:
    """Words of a document_v1 draft, counted like the editor's live counter: blocks and line breaks separate words."""
    raw = document_html(content_json)
    text = html_lib.unescape(re.sub(r"<[^>]+>", " ", re.sub(r"<br\s*/?>", " ", raw, flags=re.I)))
    return sum(1 for token in text.split() if re.search(r"\w", token))


def document_html(content_json: str | None) -> str:
    try:
        payload = json.loads(content_json or "{}")
    except (TypeError, ValueError):
        return ""
    return str(payload.get("htmlContent") or "") if isinstance(payload, dict) else ""


def content_digest(content_json: str | None) -> str:
    return digest_text(document_text(content_json))


def validate_events(events: list) -> list[list]:
    clean: list[list] = []
    for item in events[:MAX_EVENTS_PER_BATCH]:
        if not isinstance(item, (list, tuple)) or len(item) < 2:
            continue
        try:
            t = int(item[0])
        except (TypeError, ValueError):
            continue
        kind = str(item[1])[:8]
        a = item[2] if len(item) > 2 else 0
        b = item[3] if len(item) > 3 else 0
        try:
            a = max(0, min(int(a or 0), 10_000_000))
        except (TypeError, ValueError):
            a = 0
        if kind in TEXT_KINDS:
            try:
                b = max(0, min(int(b or 0), 10_000_000))
            except (TypeError, ValueError):
                b = 0
        else:
            b = str(b or "")[:80]
        clean.append([t, kind, a, b])
    return clean


def _pct(values: list[float], q: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    index = min(len(ordered) - 1, max(0, round(q * (len(ordered) - 1))))
    return float(ordered[index])


def _band(value: float, low: float, high: float, labels=("bassa", "media", "alta")) -> str:
    return labels[0] if value < low else labels[2] if value >= high else labels[1]


# Traffic lights («semafori») on what is happening now. Thresholds are deliberately simple and shown to the reader.
SIGNAL_WINDOW_MS = 5 * 60_000
ATTENTION_WINDOW_MS = 10 * 60_000


def _light(value: float, yellow: float, red: float) -> str:
    return "red" if value >= red else "yellow" if value >= yellow else "green"


def live_signals(events: list[list], now_ms: int, *, sealed: bool = False) -> list[dict]:
    """Current state of the writer: long pause, away from the window, heavy correcting, slow production, blocked attempts.

    `now_ms` must be on the writer's clock (see compute_report, which corrects the server time by the batch skew).
    """
    text = [e for e in events if e[1] in TEXT_KINDS and (e[2] or e[3])]
    recent = [e for e in text if now_ms - e[0] <= SIGNAL_WINDOW_MS]
    signals: list[dict] = []

    # Pause: time since the last change to the text.
    if sealed or not text:
        signals.append({"key": "pause", "level": "idle", "value": None})
    else:
        age = max(0, now_ms - text[-1][0])
        signals.append({"key": "pause", "level": _light(age, 30_000, 120_000), "value": round(age / 1000)})

    # Attention: away right now, or window changes in the last 10 minutes.
    away_since = None
    for event in events:
        if event[1] in {"blur", "hide"} and away_since is None:
            away_since = event[0]
        elif event[1] in {"focus", "show", "k", "u", "open"}:
            away_since = None
    losses = sum(1 for e in events if e[1] in {"blur", "hide"} and now_ms - e[0] <= ATTENTION_WINDOW_MS)
    if sealed:
        signals.append({"key": "focus", "level": "idle", "value": None})
    elif away_since is not None and events and events[-1][1] != "close":
        signals.append({"key": "focus", "level": "red", "value": losses, "away_s": round(max(0, now_ms - away_since) / 1000)})
    else:
        signals.append({"key": "focus", "level": _light(losses, 1, 3), "value": losses})

    # Corrections: share of what was typed that was deleted again, in the last 5 minutes.
    typed = sum(e[2] for e in recent if e[1] == "k")
    deleted = sum(e[3] for e in recent)
    corrections = sum(1 for e in recent if e[3])
    if sealed or typed < 20:
        signals.append({"key": "corrections", "level": "idle", "value": corrections})
    else:
        signals.append({"key": "corrections", "level": _light(deleted / typed, 0.25, 0.5), "value": corrections, "ratio": round(deleted / typed, 2)})

    # Speed: characters per minute of active writing (gaps under 2 min) in the last 5 minutes.
    active = sum(b[0] - a[0] for a, b in zip(recent, recent[1:]) if b[0] - a[0] < ACTIVE_GAP_MS)
    if sealed or active < 60_000:
        signals.append({"key": "speed", "level": "idle", "value": None})
    else:
        cpm = typed / (active / 60_000)
        signals.append({"key": "speed", "level": "green" if cpm >= 80 else "yellow" if cpm >= 30 else "red", "value": round(cpm)})

    # Blocked attempts (paste, drop, automatic insertions) over the whole document.
    blocked = sum(1 for e in events if e[1] in BLOCKED_KINDS)
    signals.append({"key": "blocked", "level": _light(blocked, 1, 3), "value": blocked})
    return signals


def compute_report(batches: Iterable, current_content_json: str | None, *, sealed: dict | None = None, now_ms: int | None = None) -> dict:
    """Metrics from the stored batches (ordered by seq). Pure function: no DB access."""
    parsed = []
    for batch in batches:
        try:
            chunk = json.loads(batch.events_json)
        except ValueError:
            chunk = []
        parsed.append((batch, chunk))
    # Writing order, not arrival order: a keepalive flush at tab close can land after a later batch.
    parsed.sort(key=lambda item: (item[1][0][0] if item[1] else 0, item[0].seq))
    batches = [batch for batch, _ in parsed]
    events: list[list] = []
    sessions: set[str] = set()
    balance_breaks = 0
    expected_len = 0
    missing_batches = 0
    last_client_seq: dict[str, int] = {}
    last_digest = ""
    for batch, chunk in parsed:
        previous = last_client_seq.get(batch.writer_session, 0)
        missing_batches += max(0, batch.client_seq - previous - 1)
        last_client_seq[batch.writer_session] = max(previous, batch.client_seq)
        sessions.add(batch.writer_session)
        for event in chunk:
            if event[1] in TEXT_KINDS:
                expected_len += int(event[2]) - int(event[3])
        if expected_len != batch.text_len:
            balance_breaks += 1
            expected_len = batch.text_len  # re-anchor so one break is counted once
        last_digest = batch.digest
        events.extend(chunk)
    events.sort(key=lambda e: e[0])

    text_events = [e for e in events if e[1] in TEXT_KINDS and (e[2] or e[3])]
    typed = [e for e in text_events if e[1] == "k"]
    inserted = sum(e[2] for e in typed)
    deleted = sum(e[3] for e in text_events)
    undo_events = [e for e in text_events if e[1] == "u"]
    unexplained = [e for e in text_events if e[1] == "x"]
    blocked = {kind: sum(1 for e in events if e[1] == kind) for kind in BLOCKED_KINDS}
    blocked_chars = sum(int(e[2] or 0) for e in events if e[1] in {"paste", "drop", "ins"})

    final_text = document_text(current_content_json)
    final_chars = len(final_text)
    words = len(re.findall(r"\w+", final_text))

    # Timing between text changes: inter-key intervals, pauses, bursts, active time.
    gaps = [(b[0] - a[0]) for a, b in zip(text_events, text_events[1:]) if b[0] >= a[0]]
    iki = [g for g in gaps if g < BURST_GAP_MS]
    active_ms = sum(g for g in gaps if g < ACTIVE_GAP_MS)
    hesitations = sum(1 for g in gaps if HESITATION_MS <= g < LONG_PAUSE_MS)
    long_pauses = sum(1 for g in gaps if LONG_PAUSE_MS <= g < VERY_LONG_PAUSE_MS)
    very_long_pauses = sum(1 for g in gaps if VERY_LONG_PAUSE_MS <= g < ACTIVE_GAP_MS)
    interruptions = sum(1 for g in gaps if g >= ACTIVE_GAP_MS)
    pause_ms = [g for g in gaps if HESITATION_MS <= g < ACTIVE_GAP_MS]

    bursts: list[int] = []
    current = 0
    for index, event in enumerate(text_events):
        if index and text_events[index][0] - text_events[index - 1][0] >= BURST_GAP_MS:
            if current:
                bursts.append(current)
            current = 0
        current += int(event[2]) if event[1] == "k" else 0
    if current:
        bursts.append(current)

    # Attention: focus losses and the time spent away (blur→focus / hide→show).
    away_ms_list: list[int] = []
    away_start: int | None = None
    focus_losses = 0
    away_points: list[tuple[int, int]] = []
    for event in events:
        if event[1] in {"blur", "hide"}:
            if away_start is None:
                away_start = event[0]
                focus_losses += 1
        elif event[1] in {"focus", "show", "k", "u", "open"} and away_start is not None:
            duration = max(0, event[0] - away_start)
            away_ms_list.append(duration)
            away_points.append((away_start, duration))
            away_start = None
    if away_start is not None and events:
        away_ms_list.append(max(0, events[-1][0] - away_start))
        away_points.append((away_start, away_ms_list[-1]))

    # Flow: stretches of writing with no pause ≥10 s and no focus loss, lasting at least a minute.
    away_moments = sorted(start for start, _ in away_points)
    flow_ms = 0
    flow_segments = 0
    segment_start = text_events[0][0] if text_events else 0
    previous = segment_start
    away_index = 0

    def close_segment(start: int, end: int):
        nonlocal flow_ms, flow_segments
        if end - start >= FLOW_MIN_MS:
            flow_ms += end - start
            flow_segments += 1

    for event in text_events[1:]:
        interrupted = event[0] - previous >= LONG_PAUSE_MS
        while away_index < len(away_moments) and away_moments[away_index] <= event[0]:
            if away_moments[away_index] >= previous:
                interrupted = True
            away_index += 1
        if interrupted:
            close_segment(segment_start, previous)
            segment_start = event[0]
        previous = event[0]
    if text_events:
        close_segment(segment_start, previous)

    first_t = events[0][0] if events else 0
    last_t = events[-1][0] if events else 0
    span_ms = max(0, last_t - first_t)
    active_min = active_ms / 60_000 if active_ms else 0.0
    cpm = inserted / active_min if active_min else 0.0
    iki_median = statistics.median(iki) if iki else 0.0
    iki_cv = (statistics.pstdev(iki) / statistics.mean(iki)) if len(iki) > 20 and statistics.mean(iki) else 0.0

    # Timeline for the chart: inserted / deleted chars and seconds away per bin (≤ 120 bins).
    timeline: list[dict] = []
    if events and span_ms > 0:
        bin_ms = max(60_000, -(-span_ms // 120))
        bin_ms = -(-bin_ms // 60_000) * 60_000
        count = int(span_ms // bin_ms) + 1
        timeline = [{"t": first_t + i * bin_ms, "inserted": 0, "deleted": 0, "away_s": 0, "pauses": 0} for i in range(count)]
        for event in text_events:
            slot = timeline[min(count - 1, (event[0] - first_t) // bin_ms)]
            slot["inserted"] += int(event[2]) if event[1] == "k" else 0
            slot["deleted"] += int(event[3])
        for a, b in zip(text_events, text_events[1:]):
            if LONG_PAUSE_MS <= b[0] - a[0] < ACTIVE_GAP_MS:
                timeline[min(count - 1, (a[0] - first_t) // bin_ms)]["pauses"] += 1
        for start, duration in away_points:
            remaining, cursor = duration, start
            while remaining > 0 and cursor - first_t < count * bin_ms:
                index = (cursor - first_t) // bin_ms
                take = min(remaining, (index + 1) * bin_ms + first_t - cursor)
                timeline[index]["away_s"] += round(take / 1000)
                remaining -= take
                cursor += take
        timeline_bin_min = bin_ms // 60_000
    else:
        timeline_bin_min = 1

    current_digest = digest_text(final_text)
    content_matches = bool(batches) and current_digest == last_digest
    revision_ratio = deleted / inserted if inserted else 0.0
    away_total = sum(away_ms_list)
    focus_rate = focus_losses / (active_min / 10) if active_min >= 1 else float(focus_losses)

    integrity = {
        "log_balanced": balance_breaks == 0,
        "balance_breaks": balance_breaks,
        "content_matches_log": content_matches,
        "missing_batches": missing_batches,
        "unexplained_insertions": len(unexplained),
        "unexplained_chars": sum(e[2] for e in unexplained),
        "blocked_attempts": blocked,
        "blocked_chars": blocked_chars,
        # Human typing is irregular; a very low variation over hundreds of keys suggests a typing script.
        "typing_regularity_cv": round(iki_cv, 3),
        "typing_suspiciously_regular": len(iki) > 200 and 0 < iki_cv < 0.25,
        "typed_share": round(inserted / max(1, inserted + sum(e[2] for e in unexplained) + sum(e[2] for e in undo_events)), 3),
    }
    integrity["clean"] = (integrity["log_balanced"] and content_matches and not missing_batches
                          and not unexplained and not integrity["typing_suspiciously_regular"])

    return {
        "summary": {
            "final_chars": final_chars,
            "final_words": words,
            "writing_sessions": len(sessions),
            "first_event_at": _iso(first_t),
            "last_event_at": _iso(last_t),
            "span_s": round(span_ms / 1000),
            "active_writing_s": round(active_ms / 1000),
        },
        "production": {
            "chars_typed": inserted,
            "chars_deleted": deleted,
            "revision_ratio": round(revision_ratio, 3),
            "big_deletions": sum(1 for e in text_events if e[3] >= BIG_DELETE),
            "undo_redo": len(undo_events),
            "chars_per_min": round(cpm, 1),
            "words_per_min": round(cpm / 6, 1),
            "keystroke_median_ms": round(iki_median),
            "keystroke_p90_ms": round(_pct(iki, 0.9)),
        },
        "fluency": {
            "bursts": len(bursts),
            "burst_mean_chars": round(statistics.mean(bursts), 1) if bursts else 0,
            "burst_longest_chars": max(bursts) if bursts else 0,
            "hesitations_2_10s": hesitations,
            "pauses_10_60s": long_pauses,
            "pauses_1_2min": very_long_pauses,
            "interruptions_over_2min": interruptions,
            "pause_median_s": round(statistics.median(pause_ms) / 1000, 1) if pause_ms else 0,
            "flow_s": round(flow_ms / 1000),
            "flow_share": round(flow_ms / active_ms, 3) if active_ms else 0,
            "flow_segments": flow_segments,
        },
        "attention": {
            "focus_losses": focus_losses,
            "away_total_s": round(away_total / 1000),
            "away_longest_s": round(max(away_ms_list) / 1000) if away_ms_list else 0,
            "away_median_s": round(statistics.median(away_ms_list) / 1000, 1) if away_ms_list else 0,
            "focus_losses_per_10min": round(focus_rate, 1),
        },
        "indicators": {
            # Descriptive bands for reading the numbers, never a grade.
            "fluency": _band(statistics.mean(bursts) if bursts else 0, 15, 45),
            "hesitation": _band((hesitations + long_pauses) / active_min if active_min else 0, 1.5, 4),
            "revision": _band(revision_ratio, 0.15, 0.4),
            "distraction": _band(focus_rate, 1, 3),
            "flow": _band(flow_ms / active_ms if active_ms else 0, 0.25, 0.6),
        },
        "integrity": integrity,
        "timeline": timeline,
        "timeline_bin_min": timeline_bin_min,
        "sealed": sealed,
        "signals": live_signals(events, _writer_now(batches, now_ms), sealed=bool(sealed)),
        "last_event_at": _iso(last_t),
    }


def seal_payload(draft_id: str, batches: list, content_json: str | None, report: dict) -> dict:
    log_hash = hashlib.sha256()
    for batch in sorted(batches, key=lambda b: b.seq):
        log_hash.update(batch.events_json.encode("utf-8"))
    text_digest = content_digest(content_json)
    code = hashlib.sha256(f"{draft_id}|{text_digest}|{log_hash.hexdigest()}".encode()).hexdigest()
    return {
        "sealed_at": datetime.now(timezone.utc).isoformat(),
        "text_digest": text_digest,
        "log_digest": log_hash.hexdigest(),
        "code": f"{code[:4]}-{code[4:8]}-{code[8:12]}".upper(),
        "events": sum(len(json.loads(b.events_json)) for b in batches),
        "integrity_clean": report["integrity"]["clean"],
    }


def _writer_now(batches: list, now_ms: int | None) -> int:
    """Server time expressed on the writer's clock: the latest batch tells how far the two clocks are apart."""
    now = now_ms if now_ms is not None else int(datetime.now(timezone.utc).timestamp() * 1000)
    latest = max(batches, key=lambda b: b.seq, default=None)
    received = getattr(latest, "received_at", None) if latest is not None else None
    if received is None:
        return now
    try:
        last_t = max(e[0] for e in json.loads(latest.events_json))
    except ValueError:
        return now
    skew = int(received.timestamp() * 1000) - last_t  # ≥ 0 normally: flush delay plus clock difference
    return now - skew


def _iso(ms: int) -> str | None:
    if not ms:
        return None
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).isoformat()
