"""Interactive mini-games for the smart canvas: one self-contained HTML page, designed, written, played and reviewed.

Pipeline (owner request 2026-12-02: games must be correct and verified, not just plausible):
1. **Design** (role ``vision.game``): the exact model of the situation (rules, formulas, drawing conventions), the
   interactions, the invariants that must hold in every state and the representative scenarios to try.
2. **Write** (same role): the HTML page, which exposes ``window.gameTest`` (checks / scenarios / reset) and marks its
   draggable / droppable / clickable objects.
3. **Play** (``vibe-qa`` service, real Chromium at the board size and full screen): errors, layout, self-checks after
   every scenario, real pointer drags and clicks, every button pressed once, screenshots of each scenario.
4. **Review** (role ``vision.game_critic``, another model family): looks at the scenario screenshots with the design
   and the code and judges whether what is drawn is TRUE (physics, logic, probabilities), playable and clear.
5. **Repair** with the defects, then play and review again (bounded rounds and time); the best version wins.

The page runs on the board in a sandboxed iframe (scripts only, opaque origin, no network by CSP), so it can only
draw and react to the player: it never sees the platform, cookies or other boards.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from typing import Awaitable, Callable, Optional

import httpx

from app.core.config import settings
from app.services.llm_service import LLMResponse, llm_service
from app.services.model_roles import pair_for
from app.services.visual_comprehension import _thinking_off, image_part

logger = logging.getLogger(__name__)

MAX_HTML = 120_000
BUDGET_SECONDS = 540
MAX_ROUNDS = 3

Usage = Callable[[LLMResponse, str], Awaitable[None]]
Progress = Callable[[str, float], Awaitable[None]]

DESIGN = """Sei un game designer didattico e un esperto della materia. Progetta UN MINI GIOCO INTERATTIVO per una lavagna didattica
(riquadro di circa {w}×{h} px, ingrandibile a schermo intero). Prima di tutto il gioco deve essere VERO: ciò che mostra e
come reagisce deve seguire esattamente le regole, la fisica, la geometria o la logica della situazione reale.

Rispondi SOLO con un oggetto JSON (niente testo fuori):
{
  "title": "titolo breve con un'emoji",
  "goal": "cosa capisce chi gioca (1 frase)",
  "model": "il modello ESATTO della situazione: grandezze, formule, unità, regole, casi limite; e le CONVENZIONI DI DISEGNO
            (sistema di coordinate, verso degli assi, dove sta cosa, come una grandezza diventa posizione/lunghezza/angolo sullo schermo).
            Scrivi i calcoli in modo che un programmatore li possa copiare.",
  "view": "come si vede la scena: la vista più intuitiva per chi gioca, cioè come la situazione appare nella realtà (di lato / di fronte;
           dall'alto solo se indispensabile), cosa occupa la scena e dove stanno i controlli",
  "state": "lo stato del gioco (variabili) e cosa è casuale a ogni partita (sempre coerente con le regole)",
  "interactions": ["ogni azione possibile del giocatore e il suo effetto esatto"],
  "win": "quando la partita è vinta/finita e come si verifica la risposta",
  "invariants": ["affermazioni verificabili che devono valere in OGNI stato, sul modello E sul disegno
                  (es. 'l'ombra è dalla parte opposta al sole', 'più il sole è alto più l'ombra è corta',
                  'il rapporto ombra/altezza è uguale per tutti gli oggetti', 'una scatola già aperta non si riapre')"],
  "scenarios": ["3-6 stati rappresentativi da provare, con i valori (es. 'ore 7: sole basso a est', 'mezzogiorno', 'ore 17', 'risposta giusta', 'risposta sbagliata')"],
  "pitfalls": ["errori tipici da evitare in questo gioco (fisica sbagliata, stati impossibili, aiuti che svelano la soluzione…)"]
}
VISTA E SPAZIO: la scena è la protagonista e occupa almeno il 60% del riquadro con oggetti grandi e leggibili; i controlli sono pochi e
compatti (una riga o una colonna stretta); nessun riquadro (zoom, legenda, pannello) sovrapposto agli oggetti della scena.
Rispetta il problema dell'utente: stesse regole, stessi dati, nessuna semplificazione che lo renda falso.
Se la situazione reale ha una geometria (sole, ombre, orbite, piano inclinato, circuiti…), descrivi il modello con le formule
(es. elevazione del sole nel giorno, lunghezza dell'ombra = altezza / tan(elevazione), sole e ombra da parti opposte) e
come si disegna, così il movimento sullo schermo è fedele alla realtà."""

WRITE = """Sei uno sviluppatore front-end esperto di giochi didattici. Scrivi il mini gioco PROGETTATO qui sotto per un riquadro (iframe)
di circa {w}×{h} px che può diventare a schermo intero. Rispondi SOLO con il documento HTML completo dentro un blocco ```html … ```.

VINCOLI TECNICI (obbligatori: la pagina gira in un sandbox senza rete né storage):
- Un solo file: <!doctype html>, <title> = titolo del gioco, CSS in <style>, JavaScript in <script> (vanilla, niente moduli, niente librerie).
- NIENTE risorse esterne: niente CDN, font web, immagini da URL, fetch, XMLHttpRequest, WebSocket, import(). Grafica = HTML/CSS, SVG inline, <canvas> ed emoji.
- NIENTE localStorage, sessionStorage, cookie, alert/confirm/prompt, window.open, top/parent: lo stato vive in variabili JS.
- Layout fluido che riempie html,body (100% × 100%) e si adatta da 420×300 fino a schermo intero: nessun controllo deve uscire dal riquadro
  (niente pannelli a larghezza fissa che vengono tagliati); se lo spazio è poco i pannelli secondari vanno sotto o si richiudono.
- La scena (SVG con viewBox o <canvas> ridisegnato al resize) scala con il riquadro mantenendo le proporzioni, occupa almeno il 60% del
  riquadro e usa la vista del progetto; nessun riquadro (zoom, legenda, pannello) copre gli oggetti della scena. Controlli compatti.
- Input con Pointer Events (mouse, touch, penna): per trascinare pointerdown/pointermove/pointerup con setPointerCapture, mai il drag&drop HTML5.
  Bersagli ≥ 44 px, hover/attivo visibili. I pulsanti sono <button>.
- Codice robusto: nessun errore in console, nessun ciclo infinito; animazioni con requestAnimationFrame o transizioni CSS (≤ 600 ms).

FEDELTÀ AL MODELLO (la cosa più importante):
- Implementa ESATTAMENTE il modello del progetto: stesse formule, stesse convenzioni di disegno. Ogni grandezza mostrata (posizioni, lunghezze,
  angoli, numeri, probabilità) è CALCOLATA dal modello, mai disegnata «a occhio» o con valori fissi che non cambiano con lo stato.
- Lo stato nascosto è casuale a ogni partita ma sempre coerente con le regole; i vincoli del problema sono fatti rispettare.

DESIGN DIDATTICO:
- In alto: titolo con emoji e UNA riga di consegna. Al centro la scena con oggetti grandi e riconoscibili. In basso o a lato pulsanti e feedback.
- Gli oggetti sono interattivi come nella realtà (cliccare per aprire/pescare, trascinare etichette o pezzi sul bersaglio che si evidenzia e li accoglie).
- Feedback immediato e gentile su ogni azione; verifica finale chiara (✅/❌ per elemento) e «Rigioca».
- Pannello «Ragionamento» su richiesta, un passo alla volta, legato a ciò che è successo in questa partita; se c'è incertezza, pannello
  «Cosa sappiamo» con le possibilità ancora aperte e le probabilità aggiornate dopo ogni azione. Nessun aiuto svela la soluzione prima del tempo.
- Testi in italiano, brevi. Font system-ui, testo ≥ 15 px, buon contrasto.

CONTRATTO DI TEST (obbligatorio: il gioco viene provato da un robot in un browser vero prima di arrivare sulla lavagna):
- Marca gli oggetti: data-game-drag="nome" su ciò che si trascina, data-game-drop="nome" sui bersagli, data-game-click="nome" sugli oggetti da cliccare.
- Definisci window.gameTest = {
    reset(): torna a una partita nuova;
    scenarios: [{ name: "…", run() { … } }, …]  // gli scenari del progetto: portano il gioco in quello stato chiamando le STESSE funzioni
                                                // che usa l'interfaccia (es. setHour(7), pick(box), place(label, box), verify());
    checks(): [{ name: "…", ok: true|false, detail: "valori misurati" }, …]  // invarianti del progetto sullo stato ATTUALE
  };
- checks() deve misurare il DISEGNO reale (attributi SVG, getBoundingClientRect, pixel del canvas, testi mostrati) e confrontarlo con valori
  ricalcolati in modo indipendente dalle formule del progetto, con una tolleranza; non limitarti a rileggere la stessa variabile che hai disegnato.
  Esempi: 'il sole sullo schermo è più alto quando l'elevazione è maggiore', 'l'ombra va dalla parte opposta al sole', 'lunghezza dell'ombra
  disegnata / altezza disegnata = 1/tan(elevazione) ±3%', 'il numero mostrato coincide col modello', 'le probabilità sommano a 100%'.
- Nessun check deve lanciare eccezioni; ognuno restituisce ok e i valori misurati in detail.
"""

REVIEW = """Sei il revisore di qualità di mini giochi didattici. Hai il PROGETTO, il CODICE e il RESOCONTO di un robot che ha giocato la pagina in
un browser vero, con gli SCREENSHOT di ogni scenario. Decidi se il gioco è pronto per una classe.

Controlla, in quest'ordine:
1. VERITÀ: ciò che si vede in ogni screenshot è corretto per la situazione reale? Ricalcola tu i valori attesi dal modello per ogni scenario
   (posizioni, direzioni, lunghezze, numeri, probabilità) e confrontali con il disegno. Es.: il sole sorge a est e tramonta a ovest seguendo
   un arco, è più alto a mezzogiorno; l'ombra è opposta al sole e più corta quando il sole è più alto; regole del problema rispettate.
   Un movimento o un valore sbagliato è un difetto «blocker».
2. FUNZIONA: errori, check falliti, pezzi che non si trascinano, pulsanti che non fanno nulla, stati impossibili, risposta non verificabile.
3. SI CAPISCE E SI USA: la vista è intuitiva per un ragazzo (non uno schema astratto quando serve la scena reale) e la scena è grande
   (oggetti piccoli, scena relegata in un angolo o coperta da riquadri = «major»); consegna chiara, elementi sovrapposti o tagliati, testi illeggibili, etichette che si coprono, layout che non usa lo
   spazio a schermo intero, feedback e ragionamento utili e senza svelare la soluzione prima del tempo.

Rispondi SOLO con JSON: {"verdict": "ok" | "fix", "score": 0-10,
 "issues": [{"severity": "blocker" | "major" | "minor", "where": "scenario o parte", "problem": "cosa è sbagliato, con i valori", "fix": "come correggerlo nel codice"}]}
verdict = "ok" solo se non ci sono blocker né major. Non inventare problemi: se è corretto dillo. Massimo 8 issue, le più importanti prima."""


def _extract(content: str) -> str:
    m = re.search(r"```(?:html)?\s*(.*?)```", content, re.S | re.I)
    html = (m.group(1) if m else content).strip()
    start = html.lower().find("<!doctype")
    return html[start:] if start > 0 else html


def _json(content: str) -> Optional[dict]:
    text = (content or "").strip()
    m = re.search(r"```(?:json)?\s*(.*?)```", text, re.S)
    if m:
        text = m.group(1)
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        value = json.loads(text[start:end + 1])
    except ValueError:
        return None
    return value if isinstance(value, dict) else None


FORBIDDEN = [
    (re.compile(r"\b(?:src|href)\s*=\s*[\"']?\s*(?:https?:)?//", re.I), "risorse esterne (src/href verso un URL)"),
    (re.compile(r"@import|url\(\s*[\"']?\s*(?:https?:)?//", re.I), "CSS esterno"),
    (re.compile(r"\bfetch\s*\(|XMLHttpRequest|WebSocket|\bimport\s*\(", re.I), "accesso alla rete"),
    (re.compile(r"\b(?:localStorage|sessionStorage|document\.cookie)\b"), "storage del browser"),
    (re.compile(r"\b(?:alert|confirm|prompt)\s*\(|window\.open\s*\(|\bwindow\.(?:top|parent)\b"), "finestre di sistema o accesso alla pagina esterna"),
]


def lint(html: str) -> list[str]:
    problems = []
    low = html.lower()
    if not low.startswith("<!doctype html"):
        problems.append("il documento deve iniziare con <!doctype html>")
    if "<script" not in low:
        problems.append("manca il <script> con la logica del gioco")
    if len(html) > MAX_HTML:
        problems.append(f"il documento è troppo lungo ({len(html)} caratteri, massimo {MAX_HTML}): semplifica")
    problems += [f"vietato: {label}" for pattern, label in FORBIDDEN if pattern.search(html)]
    if html.count("<script") != html.count("</script>"):
        problems.append("tag <script> non chiusi")
    if "gametest" not in low:
        problems.append("manca window.gameTest (contratto di test: reset, scenarios, checks)")
    return problems


def title_of(html: str) -> str:
    m = re.search(r"<title>(.*?)</title>", html, re.S | re.I)
    return re.sub(r"\s+", " ", m.group(1)).strip()[:120] if m else "Mini gioco"


# --- play (vibe-qa) -------------------------------------------------------------------------------------

async def play(html: str, width: int, height: int) -> Optional[dict]:
    url = getattr(settings, "VIBE_QA_URL", "")
    if not url:
        return None
    try:
        async with httpx.AsyncClient(timeout=90) as client:
            response = await client.post(url.rstrip("/") + "/game", json={"html": html, "width": width, "height": height})
            response.raise_for_status()
            return response.json()
    except (httpx.HTTPError, ValueError) as exc:
        logger.warning("canvas game QA unavailable: %s", exc)
        return None


def defects(report: Optional[dict]) -> list[dict]:
    """What the run proves wrong, with no judgement involved."""
    if not report:
        return []
    out: list[dict] = []
    add = lambda severity, where, problem: out.append({"severity": severity, "where": where, "problem": problem})  # noqa: E731
    if not report.get("ok", True):
        add("blocker", "avvio", f"la pagina non si apre: {report.get('error')}")
    for error in (report.get("pageErrors") or [])[:3]:
        add("blocker", "console", f"errore JavaScript: {error}")
    for error in (report.get("console") or [])[:2]:
        add("major", "console", f"errore in console: {error}")
    layout = report.get("layout") or {}
    if layout.get("blank"):
        add("blocker", "avvio", "la pagina è vuota")
    if layout and not layout.get("hook"):
        add("blocker", "test", "window.gameTest non è definito")
    if layout.get("clipped"):
        add("major", f"riquadro {layout.get('width')}×{layout.get('height')}", f"controlli fuori dal riquadro o tagliati: {', '.join(layout['clipped'])}")
    if layout.get("scrollX"):
        add("major", "riquadro", "la pagina scorre in orizzontale: qualcosa è più largo del riquadro")
    if layout.get("small"):
        add("minor", "riquadro", f"bersagli troppo piccoli (< 28 px): {', '.join(layout['small'])}")
    full = (report.get("fullscreen") or {}).get("layout") or {}
    if full.get("clipped"):
        add("major", "schermo intero", f"controlli tagliati: {', '.join(full['clipped'])}")
    for check in report.get("checks") or []:
        if not check.get("ok"):
            add("major", "inizio", f"check fallito «{check.get('name')}»: {check.get('detail')}")
    for scenario in report.get("scenarios") or []:
        name = scenario.get("name") or "?"
        if scenario.get("error"):
            add("major", f"scenario «{name}»", f"lo scenario si interrompe: {scenario['error']}")
        for error in scenario.get("errors") or []:
            add("blocker", f"scenario «{name}»", f"errore: {error}")
        for check in scenario.get("checks") or []:
            if not check.get("ok"):
                add("major", f"scenario «{name}»", f"check fallito «{check.get('name')}»: {check.get('detail')}")
    if layout.get("hook") and not report.get("scenarios"):
        add("major", "test", "gameTest.scenarios è vuoto: servono gli scenari del progetto")
    pointer = report.get("pointer") or {}
    for drag in pointer.get("drags") or []:
        if not drag.get("changed"):
            add("major", "trascinamento", f"trascinare «{drag.get('piece')}» su un bersaglio non cambia nulla (pointer events?)")
        for error in drag.get("errors") or []:
            add("blocker", "trascinamento", f"errore trascinando «{drag.get('piece')}»: {error}")
    for click in pointer.get("clicks") or []:
        if not click.get("changed"):
            add("minor", "clic", f"cliccare «{click.get('target')}» non cambia nulla")
    dead = [name for name in pointer.get("deadButtons") or [] if name]
    if dead:
        add("minor", "pulsanti", f"pulsanti che non fanno nulla di visibile: {', '.join(dead[:5])}")
    return out


def _report_text(report: Optional[dict]) -> str:
    if not report:
        return "Il robot non era disponibile: giudica dal codice."
    lines = []
    layout = report.get("layout") or {}
    lines.append(f"Riquadro {layout.get('width')}×{layout.get('height')}: pulsanti {layout.get('buttons')}, trascinabili {layout.get('drag')}, "
                 f"bersagli {layout.get('drop')}, cliccabili {layout.get('click')}, tagliati {layout.get('clipped') or 'nessuno'}.")
    for check in report.get("checks") or []:
        lines.append(f"[inizio] {'✓' if check.get('ok') else '✗'} {check.get('name')} — {check.get('detail')}")
    for index, scenario in enumerate(report.get("scenarios") or [], 1):
        lines.append(f"Scenario {index} «{scenario.get('name')}»" + (f" (interrotto: {scenario['error']})" if scenario.get("error") else ""))
        for check in scenario.get("checks") or []:
            lines.append(f"   {'✓' if check.get('ok') else '✗'} {check.get('name')} — {check.get('detail')}")
    pointer = report.get("pointer") or {}
    for drag in pointer.get("drags") or []:
        lines.append(f"Trascinamento di «{drag.get('piece')}»: {'cambia la scena' if drag.get('changed') else 'NESSUN effetto'}")
    if pointer.get("deadButtons"):
        lines.append("Pulsanti senza effetto visibile: " + ", ".join(pointer["deadButtons"]))
    errors = (report.get("pageErrors") or []) + (report.get("console") or [])
    lines.append("Errori: " + ("; ".join(errors[:4]) if errors else "nessuno"))
    return "\n".join(lines)


def _screens(report: Optional[dict]) -> list[tuple[str, str]]:
    if not report:
        return []
    shots = []
    if report.get("screenshot"):
        shots.append(("Inizio partita (dimensione sulla lavagna)", report["screenshot"]))
    for scenario in report.get("scenarios") or []:
        if scenario.get("screenshot"):
            shots.append((f"Scenario «{scenario.get('name')}»", scenario["screenshot"]))
    full = report.get("fullscreen") or {}
    if full.get("screenshot"):
        shots.append(("Schermo intero 1280×760", full["screenshot"]))
    return shots[:8]


# --- models ---------------------------------------------------------------------------------------------

async def _ask(role: str, system: str, messages: list[dict], max_tokens: int, timeout: float, on_usage: Usage, stage: str,
               temperature: float = 0.4) -> LLMResponse:
    provider, model = pair_for(role)
    async with asyncio.timeout(timeout):
        response = await llm_service.generate(messages=messages, system_prompt=system, provider=provider, model=model, max_tokens=max_tokens,
                                              temperature=temperature, allow_web_search=False,
                                              anthropic_options=_thinking_off(model) if provider == "anthropic" else None)
    await on_usage(response, stage)
    return response


async def design(brief: str, request: str, width: int, height: int, on_usage: Usage) -> Optional[dict]:
    system = DESIGN.replace("{w}", str(width)).replace("{h}", str(height))
    messages = [{"role": "user", "content": f"RICHIESTA DELL'UTENTE: {request}\n\nIDEA DEL GIOCO (dall'assistente della lavagna): {brief}"}]
    for _ in range(2):
        try:
            response = await _ask("vision.game", system, messages, 12000, 120, on_usage, "game-design")
        except Exception as exc:  # the writer can still work from the brief
            logger.warning("canvas game design failed: %s", exc)
            return None
        plan = _json(response.content or "")
        if plan:
            return plan
        messages = [*messages, {"role": "assistant", "content": response.content or ""},
                    {"role": "user", "content": "Rispondi solo con l'oggetto JSON del progetto."}]
    return None


async def write(plan: Optional[dict], brief: str, request: str, width: int, height: int, previous: Optional[str],
                repair: Optional[list[dict]], on_usage: Usage) -> str:
    system = WRITE.replace("{w}", str(width)).replace("{h}", str(height))
    ask = f"RICHIESTA DELL'UTENTE: {request}\n\nIDEA DEL GIOCO: {brief}"
    if plan:
        ask += "\n\nPROGETTO (segui modello, invarianti e scenari alla lettera):\n" + json.dumps(plan, ensure_ascii=False, indent=1)[:14000]
    if previous and repair is not None:
        ask += ("\n\nVERSIONE ATTUALE (giocata e revisionata):\n```html\n" + previous[:MAX_HTML] + "\n```\n\nDIFETTI TROVATI (correggili tutti, "
                "partendo dai blocker; se un check fallisce perché il check stesso è sbagliato, correggi il check ma solo se il gioco è davvero giusto):\n"
                + "\n".join(f"- [{d.get('severity')}] {d.get('where', '')}: {d.get('problem')}" + (f" → {d['fix']}" if d.get("fix") else "") for d in repair[:14])
                + "\n\nRestituisci il documento completo corretto.")
    elif previous:
        ask += ("\n\nGIOCO ATTUALE DA MODIFICARE (restituisci il documento completo, cambiando solo ciò che la richiesta chiede, "
                "e mantieni il contratto di test aggiornato):\n```html\n" + previous[:MAX_HTML] + "\n```")
    messages = [{"role": "user", "content": ask}]
    last = ""
    for _ in range(2):
        response = await _ask("vision.game", system, messages, 48000, 240, on_usage, "game")
        html = _extract(response.content or "")
        problems = lint(html)
        if not problems:
            return html
        last = "; ".join(problems)
        logger.warning("canvas game draft invalid: %s", last[:300])
        messages = [*messages[:1], {"role": "assistant", "content": response.content or ""},
                    {"role": "user", "content": f"Il documento non rispetta i vincoli: {last}.\nCorreggi e restituisci il documento HTML completo."}]
    raise ValueError(f"Il gioco scritto non rispetta i vincoli ({last[:160]}). Riprova con una descrizione più precisa.")


async def review(plan: Optional[dict], request: str, html: str, report: Optional[dict], on_usage: Usage) -> Optional[dict]:
    provider, _ = pair_for("vision.game_critic")
    content: list[dict] = [{"type": "text", "text": (
        f"RICHIESTA DELL'UTENTE: {request}\n\nPROGETTO:\n{json.dumps(plan, ensure_ascii=False, indent=1)[:9000] if plan else '(nessuno)'}\n\n"
        f"RESOCONTO DEL ROBOT:\n{_report_text(report)}\n\nCODICE:\n```html\n{html[:60000]}\n```\n\nSCREENSHOT:")}]
    for label, image in _screens(report):
        content += [{"type": "text", "text": label}, image_part(provider, image)]
    try:
        response = await _ask("vision.game_critic", REVIEW, [{"role": "user", "content": content}], 4000, 120, on_usage, "game-review", temperature=0.2)
    except Exception as exc:
        logger.warning("canvas game review failed: %s", exc)
        return None
    verdict = _json(response.content or "")
    if not verdict:
        return None
    verdict["issues"] = [i for i in verdict.get("issues") or [] if isinstance(i, dict) and i.get("problem")][:8]
    return verdict


def _weight(issues: list[dict]) -> int:
    return sum({"blocker": 100, "major": 10, "minor": 1}.get(str(i.get("severity")), 1) for i in issues)


async def generate_game(brief: str, request: str, width: int, height: int, previous: str | None,
                        on_usage: Usage, progress: Optional[Progress] = None) -> dict:
    started = time.monotonic()

    async def say(label: str, value: float) -> None:
        if progress:
            await progress(label, value)

    plan = None
    if not previous:
        await say("Progetto le regole e il modello del gioco…", 0.05)
        plan = await design(brief, request, width, height, on_usage)
    best: Optional[dict] = None
    html, issues = previous, None
    for round_index in range(MAX_ROUNDS):
        if round_index and time.monotonic() - started > BUDGET_SECONDS - 150:
            break  # not enough time for another write + play + review
        await say("Scrivo il gioco…" if round_index == 0 else f"Correggo il gioco ({len(issues or [])} problemi trovati)…", 0.15 + 0.27 * round_index)
        html = await write(plan, brief, request, width, height, html, issues, on_usage)
        await say("Provo il gioco in un browser…", 0.3 + 0.27 * round_index)
        report = await play(html, width, height)
        found = defects(report)
        await say("Il revisore controlla correttezza e grafica…", 0.36 + 0.27 * round_index)
        verdict = await review(plan, request, html, report, on_usage)
        found += (verdict or {}).get("issues") or []
        serious = [d for d in found if d.get("severity") in ("blocker", "major")]
        candidate = {"html": html, "issues": found, "weight": _weight(found), "played": report is not None, "reviewed": verdict is not None,
                     "checks": _check_totals(report)}
        if best is None or candidate["weight"] <= best["weight"]:
            best = candidate
        logger.info("canvas game round %d: %d issues (%d serious), weight %d, %.0fs", round_index + 1, len(found), len(serious),
                    candidate["weight"], time.monotonic() - started)
        if not serious and report is not None:
            break
        issues = found
    assert best is not None
    remaining = [d for d in best["issues"] if d.get("severity") in ("blocker", "major")]
    # «Verificato» = it ran with no errors, every self-check held in every scenario and the reviewer found nothing false or
    # broken (no blocker). The reviewer's «major» remarks (scale, layout, didactic polish) stay as notes.
    checks = best["checks"]
    verified = (best["played"] and best["reviewed"] and checks["total"] > 0 and checks["passed"] == checks["total"]
                and not any(d.get("severity") == "blocker" for d in best["issues"]))
    return {"title": title_of(best["html"]), "html": best["html"], "verified": verified, "checks": best["checks"],
            "notes": [str(d.get("problem"))[:200] for d in remaining[:3]]}


def _check_totals(report: Optional[dict]) -> dict:
    checks = list((report or {}).get("checks") or [])
    for scenario in (report or {}).get("scenarios") or []:
        checks += scenario.get("checks") or []
    return {"passed": sum(1 for c in checks if c.get("ok")), "total": len(checks), "scenarios": len((report or {}).get("scenarios") or [])}
