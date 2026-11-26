"""Vibe Lab eval of the DEFAULT path (what users get): parallel build + build gate with repairs, then ONE measurement
(browser QA + acceptance tests + visual critic), no fixing. Platform briefs also check rules and both bundles.

    docker exec -i -w /app -e PYTHONPATH=/app dev_golinelli_ai-api-1 python /tmp/vibe_eval.py [brief ...]
Writes /tmp/vibe_eval/<brief>/ (files, report.json, screenshots) and appends /tmp/vibe_eval/results.jsonl.
"""
import asyncio
import base64
import json
import os
import sys
import time

from app.api.v1.endpoints import coding
from app.services import model_roles, vibe_contract, vibe_gate, vibe_pipeline, vibe_platform_contract, vibe_qa, vibe_styles
from app.services.credit_service import credit_service

OUT = "/tmp/vibe_eval"
P = vibe_platform_contract.MARKER

BRIEFS = {
    # sites / apps (same as vibe_bench)
    "camera": ("Scegli la fotocamera", "un sistema intelligente algoritmico che mi guida alla scelta della fotocamera mirrorless giusta, sulla base di un test di personalita', di preferenze artistiche e di scatto, anche con immagini; stila una lista di fotocamere con affinita' e obiettivi da abbinare.", 0, False),
    "ristoranti": ("Dove mangiamo", "una guida ai ristoranti di una citta' scelta dall'utente: cerca i locali sulla mappa, filtri per cucina e budget, scheda con foto e un assistente AI che consiglia il posto giusto per l'occasione.", 3, False),
    "storia": ("Storia in 10 minuti", "un tutor di storia per studenti delle medie: linea del tempo interattiva dell'impero romano, quiz con punteggio, e un chatbot che risponde alle domande dello studente con parole semplici.", 4, False),
    "galleria": ("Galleria AI", "una galleria d'arte immaginaria: l'utente descrive un quadro e l'app genera l'opera, la appende in una sala virtuale, e un critico AI la commenta analizzando l'immagine.", 5, False),
    "dashboard": ("Studio Plan", "un pianificatore di studio per studenti: calendario settimanale, materie con obiettivi, grafici dei progressi, promemoria e riepilogo settimanale esportabile.", 6, False),
    # platforms (App.tsx students + Admin.tsx teacher)
    "letture": ("Imparare a leggere", f"{P} una piattaforma per la classe: il docente pubblica brevi letture con domande di comprensione; gli studenti leggono, rispondono e vedono il proprio punteggio; il docente vede chi ha letto cosa e i risultati per domanda.", 1, True),
    "quiz": ("Quiz di classe", f"{P} quiz settimanali di scienze: il docente crea quiz a scelta multipla e li apre o chiude; gli studenti rispondono una volta sola e vedono la correzione; il docente ha classifica e percentuale di risposte giuste per domanda.", 2, True),
    "progetti": ("Bacheca progetti", f"{P} bacheca dei progetti di gruppo: gli studenti propongono un progetto con titolo, descrizione e immagine e ne aggiornano lo stato; il docente approva o chiede modifiche con un commento e vede l'avanzamento di tutti.", 7, True),
}


async def spec_for(title, idea, style_index, architect):
    """Same as /ai/spec after the interview: the architect writes spec.md (F1..Fn) from idea + the style answer."""
    from app.services.llm_service import llm_service
    style = vibe_styles.style_options()[style_index % len(vibe_styles.style_options())]["answer"]
    transcript = ["Intervistatore: Che stile visivo vuoi?", f"Utente: {style}"]
    content = f"Titolo: {title}\n\nIDEA / SPECIFICA DELL'UTENTE:\n{idea}\n\nINTERVISTA:\n" + "\n".join(transcript)
    system = coding.SPEC_ARCHITECT_SYSTEM_PROMPT
    if P in idea:
        system += vibe_platform_contract.PLANNING + (
            "Nella specifica: «Ruoli e permessi» = docente (Admin.tsx) e studenti (App.tsx); «Pagine / schermate» divise in "
            "App studenti e Pannello docente (schermate, non rotte); «Modello dati» = raccolte platform.json con mode e campi; "
            "la milestone 1 è uno scheletro funzionante delle due app con raccolte vuote, MAI dati di esempio.\n")
    parts = []
    async def collect():
        async for chunk in llm_service.generate_stream(provider=architect[0], model=architect[1], allow_web_search=False, thinking=False,
                                                       messages=[{"role": "user", "content": content}], system_prompt=system, temperature=0.3, max_tokens=16000):
            parts.append(chunk)
    await asyncio.wait_for(collect(), timeout=coding.SPEC_TIMEOUT_SECONDS)
    spec_md, _ = coding._parse_spec_output("".join(parts))
    degraded = len(spec_md) < 200
    if degraded:
        from app.services import vibe_brief
        spec_md, _ = vibe_brief.fallback_spec(title, idea, transcript)
    spec_md += "\n\n## Brief originale (verbatim)\n" + idea + "\n\n## Intervista (verbatim)\n" + "\n".join(f"- {l}" for l in transcript)
    return spec_md, degraded


def cost_of(run) -> float:
    usd = 0.0
    for call in run.calls:
        pt, ct = call.get("prompt_tokens"), call.get("completion_tokens")
        if pt is None and ct is None:
            continue
        try:
            usd += credit_service.calculate_cost_for_model(call["provider"], call["model"], int(pt or 0), int(ct or 0))
        except Exception:
            pass
    return round(usd, 4)


async def eval_one(key: str) -> dict:
    title, idea, style_index, platform = BRIEFS[key]
    await model_roles.load_overrides()
    architect, writer = await coding._vibe_team(None, False)
    spec_started = time.monotonic()
    spec, degraded = await spec_for(title, idea, style_index, architect)
    spec_s = round(time.monotonic() - spec_started)
    kb = [{"path": "spec.md", "content": spec}, {"path": "description.md", "content": f"# {title}\n\n{idea}\n"}]
    reminder = vibe_contract.brief_reminder(kb)
    context = f"Titolo progetto: {title}\n\n{vibe_contract.brief_block(kb)}\n\nRichiesta studente:\n{idea}{reminder}"
    if platform:
        context += "\n\n" + vibe_platform_contract.CONTRACT
    run = vibe_pipeline.Run(writer, architect)
    token = vibe_pipeline.current.set(run)
    started = time.monotonic()
    out = {"brief": key, "platform": platform, "ok": False, "spec_s": spec_s, "spec_degraded": degraded,
           "requirements": len(vibe_contract.extract_requirements(spec))}
    folder = os.path.join(OUT, key)
    os.makedirs(folder, exist_ok=True)
    with open(os.path.join(folder, "spec.md"), "w") as handle:
        handle.write(spec)
    try:
        generated = None
        async for kind, value in coding._parallel_build(context, *architect, writer=writer, brief=reminder):
            if kind == "result":
                if not value.get("ok"):
                    out["error"] = "architect plan unusable"
                    return out
                generated = value["generated"]
        out["build_s"] = round(time.monotonic() - started)
        generated, _ = vibe_gate.normalize_layout(generated)
        files = coding._normalize_generated_files({"files": generated}, force_react=True, allow_placeholder=False)
        files, dropped = coding._sanitize_package_json(files)
        files, _ = coding._autodeclare_packages(files)
        files = coding._ensure_design_root(files)
        out["dropped_packages"] = dropped
        # build gate exactly like the default path: up to 2 repairs (writer, then architect)
        repairs = 0
        remaining = []
        for gate_round in range(3):
            issues, ran = await vibe_gate.check_project(files, set(coding.ALLOWED_NPM_PACKAGES))
            remaining = vibe_gate.blocking(issues)
            if not remaining or gate_round == 2:
                break
            pair = writer if gate_round == 0 else architect
            files, changed, _, _ = await coding._gate_repair(files, remaining, pair[0], pair[1], reminder)
            if not changed:
                break
            repairs += 1
            files, _ = coding._sanitize_package_json(files)
            files, _ = coding._autodeclare_packages(files)
        out.update(gate_repairs=repairs, gate_blockers=[i.describe() for i in remaining][:8], build_passed=not remaining,
                   files=len(files), lines=sum(str(f.get("content") or "").count("\n") for f in files),
                   generate_s=round(time.monotonic() - started))
        css = vibe_qa.css_coverage(files)
        out["css_coverage"] = round(100 * css[1] / css[0]) if css[0] else 100
        if platform:
            paths = {f["path"] for f in files}
            out["has_platform_json"] = "platform.json" in paths
            out["has_admin"] = "Admin.tsx" in paths
            out["platform_violations"] = [f"{p}:{line} {msg}" for p, line, msg in vibe_platform_contract.rule_violations(files)][:6]
            app_bundle = await vibe_qa.build_publication(files, "App")
            admin_bundle = await vibe_qa.build_publication(files, "Admin") if out["has_admin"] else None
            out["bundle_app"] = bool(app_bundle and app_bundle.get("js"))
            out["bundle_admin"] = bool(admin_bundle and admin_bundle.get("js"))
        # ONE measurement, no fixing
        critic = model_roles.pair_for("coding.critic")
        reqs = vibe_contract.extract_requirements(spec)
        tests = await coding._author_acceptance_tests(files, reqs, critic[0], critic[1])
        report = await vibe_qa.run(files, tests)
        if report is None:
            out["error"] = "vibe-qa unavailable"
            return out
        defects = vibe_qa.defects_from_report(report, files)
        visual = await coding._visual_critic(files, report, context[:9000], critic[0], critic[1])
        if visual:
            defects += visual["defects"]
        card = vibe_qa.scorecard(report, files, defects, visual)
        acceptance = report.get("acceptance") or []
        runtime = report.get("runtime") or {}
        out.update(ok=True, scorecard=card, verdict=(visual or {}).get("verdict", "")[:400],
                   tests=len(tests), tests_passed=sum(1 for t in acceptance if t.get("passed")),
                   failed_tests=[(t.get("id"), (t.get("error") or "")[:140]) for t in acceptance if not t.get("passed")][:6],
                   page_errors=sorted({e for vp in runtime.get("viewports", []) for e in (vp.get("errors") or {}).get("page", [])})[:5] if isinstance(runtime.get("viewports"), list) else [],
                   top_defects=[f"[{d.severity}/{d.kind}] {d.file}: {d.message}"[:200] for d in sorted(defects, key=lambda d: {"blocker": 0, "major": 1, "minor": 2}[d.severity])[:10]])
        for name, data in coding._report_shots(report):
            try:
                with open(os.path.join(folder, f"{name}.png".replace("/", "_")), "wb") as handle:
                    handle.write(base64.b64decode(data.split(",", 1)[-1]))
            except Exception:
                pass
        with open(os.path.join(folder, "report.json"), "w") as handle:
            json.dump({k: v for k, v in report.items() if k != "runtime"} | {"runtime_summary": {vp.get("name"): {kk: vv for kk, vv in vp.items() if kk != "screenshot"} for vp in runtime.get("viewports", [])}}, handle, ensure_ascii=False, indent=1, default=str)
        with open(os.path.join(folder, "files.json"), "w") as handle:
            json.dump(files, handle, ensure_ascii=False)
    except Exception as exc:
        out["error"] = f"{type(exc).__name__}: {exc}"[:300]
    finally:
        out["total_s"] = round(time.monotonic() - started)
        out["cost_usd"] = cost_of(run)
        out["calls"] = len(run.calls)
        out["models"] = sorted({f"{c['provider']}/{c['model']}" for c in run.calls})
        vibe_pipeline.current.reset(token)
    return out


async def main(keys):
    os.makedirs(OUT, exist_ok=True)
    for key in keys:
        print(f"== {key} ...", flush=True)
        row = await eval_one(key)
        with open(os.path.join(OUT, "results.jsonl"), "a") as handle:
            handle.write(json.dumps({**row, "at": time.strftime("%Y-%m-%d %H:%M")}, ensure_ascii=False, default=str) + "\n")
        card = row.get("scorecard") or {}
        print(f"   ok={row['ok']} gen={row.get('generate_s')}s total={row.get('total_s')}s build={row.get('build_passed')} repairs={row.get('gate_repairs')} "
              f"overall={card.get('overall')} visual={card.get('visual')} flows={card.get('flows')} defects={card.get('defects')} "
              f"tests={row.get('tests_passed')}/{row.get('tests')} cost=${row.get('cost_usd')} {row.get('error', '')}", flush=True)
        if row.get("platform"):
            print(f"   platform: json={row.get('has_platform_json')} admin={row.get('has_admin')} bundles={row.get('bundle_app')}/{row.get('bundle_admin')} violations={row.get('platform_violations')}", flush=True)


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1:] or list(BRIEFS)))
