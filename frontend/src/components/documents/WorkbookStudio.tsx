import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Button, IconButton, Input, SectionHeading, Select, Textarea } from '@/design'
import { SegmentedControl } from '@/design/primitives/SegmentedControl'
import { useToast } from '@/components/ui/use-toast'
import { AskSupportButton } from '@/components/teacher/AskSupportButton'
import { useSupportContext, useSupportView, type SupportViewContext } from '@/lib/supportContext'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Loader2, Minus, Plus, RotateCcw, Sparkles, Trash2, Upload, Wand2, X } from '@/components/icons'
import { STUDIO_SOURCE_ACCEPT, appendStudioSources, presentationStudioApi } from '@/lib/presentationStudio'
import {
  EMPTY_WORKBOOK_BRIEF, PLAN_KINDS, emptyChapter, newPlanId, planExerciseCount, planKindColor, planKindLabel, planProblems, workbookPlanApi,
  type PlanChapter, type PlanKind, type WorkbookBrief, type WorkbookPlan,
} from '@/lib/workbookPlan'
import { tl } from '@/i18n/tl'

type Step = 'brief' | 'plan'

const DRAFT_KEY = 'workbook-studio-draft-v1'
const SUPPORT_ID = 'workbook-studio'
const AUDIENCES = [tl("Scuola primaria"), tl("Secondaria di I grado"), tl("Secondaria di II grado"), tl("Università"), tl("Adulti")]

interface Props {
  onClose: () => void
  /** Write the document from the approved plan. */
  onCreate: (plan: WorkbookPlan, brief: WorkbookBrief) => void
  /** Empty workbook, without the AI. */
  onBlank: () => void
}

/**
 * «Nuovo eserciziario»: 1 · Contenuti (topic, class, chapters, exercises, kinds) → 2 · Struttura (chapters with lesson
 * points and planned exercises, all editable, AI revisions) → the document generator writes it chapter by chapter.
 */
export default function WorkbookStudio({ onClose, onCreate, onBlank }: Props) {
  const { toast } = useToast()
  const restored = useRef((() => {
    try {
      const raw = window.localStorage.getItem(DRAFT_KEY)
      return raw ? JSON.parse(raw) as { brief: WorkbookBrief; plan: WorkbookPlan | null; step: Step } : null
    } catch { return null }
  })()).current
  const [step, setStep] = useState<Step>(restored?.plan ? restored.step : 'brief')
  const [brief, setBrief] = useState<WorkbookBrief>({ ...EMPTY_WORKBOOK_BRIEF, ...restored?.brief })
  const [plan, setPlan] = useState<WorkbookPlan | null>(restored?.plan || null)
  const [history, setHistory] = useState<WorkbookPlan[]>([])
  const [selected, setSelected] = useState(0)
  const [busy, setBusy] = useState<null | 'create' | 'revise' | 'chapter'>(null)
  const [reviseText, setReviseText] = useState('')
  const [chapterText, setChapterText] = useState('')
  const [importing, setImporting] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    try { window.localStorage.setItem(DRAFT_KEY, JSON.stringify({ brief, plan, step })) } catch { /* storage unavailable */ }
  }, [brief, plan, step])
  useEffect(() => () => abortRef.current?.abort(), [])

  // «Aiutami a scrivere»: the support chat beside the topic field; its proposal lands in the field.
  const supportView: SupportViewContext | null = step === 'brief' && !busy ? {
    kind: 'prompt', label: tl("Eserciziario · Argomento"), prompt: { task: 'workbook_brief', projectId: SUPPORT_ID, draft: brief.topic.slice(0, 6000) },
  } : null
  useSupportView(supportView)
  const appliedPrompt = useSupportContext(state => state.appliedPrompt)
  useEffect(() => {
    if (!appliedPrompt || appliedPrompt.target.projectId !== SUPPORT_ID) return
    useSupportContext.setState({ appliedPrompt: null })
    setBrief(current => ({ ...current, topic: appliedPrompt.text }))
  }, [appliedPrompt])
  useEffect(() => () => {
    const support = useSupportContext.getState()
    if (support.active?.prompt?.projectId === SUPPORT_ID) support.detach()
  }, [])

  const run = async (mode: 'create' | 'revise' | 'chapter') => {
    if (busy) return
    if (mode === 'create' && plan && !window.confirm(tl("Proporre una nuova struttura? Quella attuale andrà persa."))) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setBusy(mode)
    try {
      const { data } = await workbookPlanApi.propose({
        brief, mode, plan: mode === 'create' ? undefined : plan || undefined,
        instruction: mode === 'revise' ? reviseText : mode === 'chapter' ? chapterText : undefined, chapter: selected,
      }, controller.signal)
      if (plan && mode !== 'create') setHistory(items => [...items.slice(-9), plan])
      setPlan(data.plan)
      if (mode === 'create') { setSelected(0); setHistory([]); setStep('plan') }
      if (mode === 'revise') { setReviseText(''); setSelected(index => Math.min(index, data.plan.chapters.length - 1)) }
      if (mode === 'chapter') setChapterText('')
    } catch (error: unknown) {
      if (controller.signal.aborted) return
      const detail = (error as { response?: { data?: { detail?: unknown }; status?: number } })?.response
      toast({
        title: tl("Proposta non riuscita"), variant: 'destructive',
        description: detail?.status === 402 ? tl("Crediti IA esauriti per questo periodo.") : typeof detail?.data?.detail === 'string' ? detail.data.detail : tl("Riprova."),
      })
    } finally {
      if (abortRef.current === controller) { abortRef.current = null; setBusy(null) }
    }
  }

  const importFiles = async (files: File[]) => {
    if (!files.length) return
    setImporting(true)
    try {
      const imported: { filename: string; text: string }[] = []
      for (const file of files) {
        const { data } = await presentationStudioApi.importSource(file)
        imported.push({ filename: data.filename, text: data.text })
      }
      setBrief(current => ({ ...current, source_text: appendStudioSources(current.source_text, imported) }))
    } catch {
      toast({ title: tl("File non letto"), description: tl("Prova con un PDF, un DOCX o un file di testo."), variant: 'destructive' })
    } finally {
      setImporting(false)
    }
  }

  const resetAll = () => {
    if ((plan || brief.topic) && !window.confirm(tl("Ricominciare da capo? Argomento e struttura andranno persi."))) return
    abortRef.current?.abort()
    setBrief(EMPTY_WORKBOOK_BRIEF); setPlan(null); setHistory([]); setSelected(0); setStep('brief')
  }

  // ── Plan editing ─────────────────────────────────────────────────────────
  const editPlan = (change: (current: WorkbookPlan) => WorkbookPlan) => setPlan(current => (current ? change(current) : current))
  const updateChapter = (index: number, patch: Partial<PlanChapter>) =>
    editPlan(current => ({ ...current, chapters: current.chapters.map((chapter, i) => (i === index ? { ...chapter, ...patch } : chapter)) }))
  const moveChapter = (index: number, delta: number) => editPlan(current => {
    const chapters = [...current.chapters]
    const [item] = chapters.splice(index, 1)
    chapters.splice(index + delta, 0, item)
    setSelected(index + delta)
    return { ...current, chapters }
  })
  const deleteChapter = (index: number) => {
    editPlan(current => ({ ...current, chapters: current.chapters.filter((_, i) => i !== index) }))
    setSelected(i => Math.max(0, Math.min(i, (plan?.chapters.length || 2) - 2)))
  }
  const addChapter = () => {
    editPlan(current => ({ ...current, chapters: [...current.chapters, emptyChapter()] }))
    setSelected(plan?.chapters.length || 0)
  }

  const chapter = plan?.chapters[selected]
  const problems = plan ? planProblems(plan) : []
  const canPropose = (brief.topic.trim().length >= 3 || brief.source_text.trim().length >= 20) && !importing

  const kindsLabel = brief.kinds.length ? brief.kinds.map(kind => tl(planKindLabel(kind))).join(', ') : tl("Scelti dall'AI")
  const plannedExercises = brief.chapters ? brief.chapters * brief.exercises : null

  return (
    <div className="absolute inset-0 z-[40] flex flex-col overflow-hidden bg-[var(--app-body-bg)]" role="dialog" aria-label={tl("Nuovo eserciziario")}>
      <header className="relative z-[1] flex items-center gap-3 bg-[var(--ds-surface-raised)] px-4 py-2.5 shadow-[var(--ds-shadow-1)]">
        <SectionHeading section="/teacher/documents" as="h2" compact titleClassName="truncate text-base font-semibold text-[var(--text-primary)]"
          subtitle={tl("Scegli cosa vuoi, rivedi la struttura proposta, poi l'AI scrive lezioni ed esercizi.")}
          subtitleClassName="hidden truncate text-xs text-[var(--text-secondary)] sm:block">
          {tl("Nuovo eserciziario")}
        </SectionHeading>
        <div className="mx-auto hidden md:block">
          <SegmentedControl<Step> label={tl("Passaggi")} value={step}
            onChange={(next) => { if (next === 'brief' || plan) setStep(next) }}
            options={[
              { value: 'brief', label: tl("1 · Contenuti"), disabled: Boolean(busy) },
              { value: 'plan', label: tl("2 · Struttura"), disabled: !plan || Boolean(busy) },
            ]} />
        </div>
        <div className="ml-auto flex items-center gap-2 md:ml-0">
          {(plan || brief.topic) && <Button tone="neutral" surface="soft" onClick={resetAll}><RotateCcw className="mr-1.5 h-4 w-4" />{tl("Ricomincia")}</Button>}
          <IconButton tone="neutral" surface="soft" aria-label={tl("Chiudi")} title={tl("Chiudi")} onClick={onClose}><X className="h-4 w-4" /></IconButton>
        </div>
      </header>

      {step === 'brief' && (
        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto grid max-w-6xl gap-5 px-5 py-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
            <div className="min-w-0 space-y-5">
              <Panel title={tl("Di cosa parla l'eserciziario?")} titleFor="workbook-topic" action={<AskSupportButton view={supportView} label={tl("Aiutami a scrivere")} />}>
                <Textarea id="workbook-topic" rows={4} value={brief.topic} disabled={Boolean(busy)}
                  onChange={(event) => setBrief({ ...brief, topic: event.target.value })}
                  placeholder={tl("Es. Equazioni di primo grado: dai principi di equivalenza ai problemi con le equazioni")} />
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <input ref={fileRef} type="file" multiple accept={STUDIO_SOURCE_ACCEPT} className="hidden" aria-label={tl("Carica materiali")}
                    onChange={(event) => { const files = Array.from(event.target.files || []); event.target.value = ''; void importFiles(files) }} />
                  <Button tone="neutral" surface="soft" disabled={importing || Boolean(busy)} onClick={() => fileRef.current?.click()}>
                    {importing ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Upload className="mr-1.5 h-4 w-4" />}
                    {importing ? tl("Leggo i file…") : tl("Parti da appunti o libro")}
                  </Button>
                  {brief.source_text ? (
                    <span className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                      {tl("Materiale caricato: {0} caratteri", brief.source_text.length.toLocaleString())}
                      <Button tone="neutral" surface="soft" density="compact" onClick={() => setBrief({ ...brief, source_text: '' })}>{tl("Togli")}</Button>
                    </span>
                  ) : <span className="text-xs text-[var(--text-secondary)]">{tl("Facoltativo · PDF, DOCX, testo: l'eserciziario ne copre i contenuti")}</span>}
                </div>
              </Panel>

              <Panel title={tl("Impostazioni")}>
                <div className="space-y-5">
                  <Field label={tl("Per chi è")}>
                    <div className="flex flex-wrap gap-2">
                      {AUDIENCES.map(audience => (
                        <Chip key={audience} active={brief.audience === audience} onClick={() => setBrief({ ...brief, audience: brief.audience === audience ? '' : audience })}>{audience}</Chip>
                      ))}
                    </div>
                  </Field>
                  <div className="flex flex-wrap gap-x-10 gap-y-5">
                    <Counter label={tl("Capitoli")} value={brief.chapters} min={1} max={10} auto onChange={(chapters) => setBrief({ ...brief, chapters })} />
                    <Counter label={tl("Esercizi per capitolo")} value={brief.exercises} min={1} max={10} onChange={(exercises) => setBrief({ ...brief, exercises })} />
                    <Field label={tl("Lezioni")}>
                      <SegmentedControl<WorkbookBrief['lesson']> label={tl("Lunghezza delle lezioni")} value={brief.lesson}
                        onChange={(lesson) => setBrief({ ...brief, lesson })}
                        options={[{ value: 'breve', label: tl("Brevi") }, { value: 'completa', label: tl("Complete") }]} />
                    </Field>
                    <Field label={tl("Immagini")}>
                      <SegmentedControl<'no' | 'si'> label={tl("Illustrazioni generate dall'AI")} value={brief.images ? 'si' : 'no'}
                        onChange={(value) => setBrief({ ...brief, images: value === 'si' })}
                        options={[{ value: 'no', label: tl("No") }, { value: 'si', label: tl("Sì, dove servono") }]} />
                    </Field>
                  </div>
                </div>
              </Panel>

              <Panel title={tl("Tipi di esercizio")} hint={brief.kinds.length ? tl("Solo quelli scelti") : tl("Nessuno scelto: li sceglie l'AI in base all'argomento")}>
                <div className="flex flex-wrap gap-2">
                  {PLAN_KINDS.map(kind => {
                    const active = brief.kinds.includes(kind)
                    return (
                      <Chip key={kind} active={active} onClick={() => setBrief({ ...brief, kinds: active ? brief.kinds.filter(k => k !== kind) : [...brief.kinds, kind] })}>
                        <span className="h-2.5 w-2.5 rounded-full" style={{ background: planKindColor(kind) }} />{tl(planKindLabel(kind))}
                      </Chip>
                    )
                  })}
                </div>
              </Panel>
            </div>

            <aside className="lg:sticky lg:top-0 lg:self-start">
              <Panel title={tl("Il tuo eserciziario")}>
                <dl className="space-y-2.5 text-sm">
                  <Summary label={tl("Per chi")} value={brief.audience || tl("Non indicato")} />
                  <Summary label={tl("Capitoli")} value={brief.chapters ? String(brief.chapters) : tl("Da 3 a 6, li decide l'AI")} />
                  <Summary label={tl("Esercizi")} value={plannedExercises ? tl("{0} + verifica finale per capitolo", plannedExercises) : tl("{0} per capitolo + verifica", brief.exercises)} />
                  <Summary label={tl("Lezioni")} value={brief.lesson === 'breve' ? tl("Brevi, un esempio") : tl("Complete, con esempi svolti")} />
                  <Summary label={tl("Tipi")} value={kindsLabel} />
                  <Summary label={tl("Immagini")} value={brief.images ? tl("1-2 per capitolo, con i tuoi crediti") : tl("Nessuna (mappe sempre possibili)")} />
                </dl>
                <ol className="mt-5 space-y-2 text-xs text-[var(--text-secondary)]">
                  {[tl("L'AI propone capitoli, lezioni ed esercizi"), tl("Li rivedi e modifichi come vuoi"), tl("L'AI scrive l'eserciziario: ogni esercizio si corregge da solo")].map((text, index) => (
                    <li key={text} className="flex gap-2.5">
                      <span className="ds-well-surface flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold text-[var(--text-primary)]">{index + 1}</span>
                      <span className="pt-0.5">{text}</span>
                    </li>
                  ))}
                </ol>
                <div className="mt-5 space-y-2">
                  <Button tone="accent" fullWidth disabled={!canPropose || Boolean(busy)} onClick={() => void run('create')}>
                    {busy === 'create' ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Sparkles className="mr-1.5 h-4 w-4" />}
                    {busy === 'create' ? tl("Preparo la struttura…") : plan ? tl("Proponi di nuovo") : tl("Proponi la struttura")}
                  </Button>
                  {plan && <Button tone="neutral" surface="soft" fullWidth disabled={Boolean(busy)} onClick={() => setStep('plan')}>{tl("Torna alla struttura")}<ArrowRight className="ml-1.5 h-4 w-4" /></Button>}
                  <Button tone="neutral" surface="soft" fullWidth onClick={onBlank}>{tl("Inizia senza AI")}</Button>
                </div>
              </Panel>
            </aside>
          </div>
        </div>
      )}

      {step === 'plan' && plan && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 gap-5 overflow-hidden px-5 py-5">
            <aside className="flex w-72 shrink-0 flex-col overflow-hidden rounded-[var(--ds-radius-panel)] bg-[var(--ds-surface-raised)] shadow-[var(--ds-shadow-1)]">
              <div className="px-4 pb-2 pt-4">
                <span className="text-xs font-semibold text-[var(--text-secondary)]">{tl("Titolo")}</span>
                <Input value={plan.title} aria-label={tl("Titolo dell'eserciziario")} className="mt-1 font-semibold"
                  onChange={(event) => editPlan(current => ({ ...current, title: event.target.value }))} />
              </div>
              <ol className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 py-2">
                {plan.chapters.map((item, index) => (
                  <li key={item.id}>
                    <button type="button" onClick={() => setSelected(index)} aria-current={selected === index}
                      className={`w-full rounded-[var(--control-radius)] px-3 py-2 text-left transition-colors ${selected === index ? 'ds-accent-selected' : 'hover:bg-[var(--ds-control-hover)]'}`}>
                      <span className="block text-[11px] font-semibold opacity-75">{tl("Capitolo {0}", index + 1)}</span>
                      <span className="block truncate text-sm font-semibold">{item.title || tl("Senza titolo")}</span>
                      <span className="mt-1 flex flex-wrap items-center gap-1">
                        {item.exercises.map(exercise => <span key={exercise.id} className="h-2 w-2 rounded-full" style={{ background: planKindColor(exercise.kind) }} title={planKindLabel(exercise.kind)} />)}
                        <span className="ml-1 text-[11px] opacity-75">{item.exercises.length === 1 ? tl("1 esercizio") : tl("{0} esercizi", item.exercises.length)}{item.check ? tl(" + verifica") : ''}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
              <div className="p-3">
                <Button tone="neutral" surface="soft" fullWidth disabled={plan.chapters.length >= 10} onClick={addChapter}>
                  <Plus className="mr-1.5 h-4 w-4" />{tl("Aggiungi capitolo")}
                </Button>
              </div>
            </aside>

            <main className="min-w-0 flex-1 space-y-5 overflow-y-auto">
              <Panel title={tl("Cambia tutta la struttura con l'AI")} action={history.length > 0 ? (
                <Button tone="neutral" surface="soft" density="compact" disabled={Boolean(busy)}
                  onClick={() => { setPlan(history[history.length - 1]); setHistory(items => items.slice(0, -1)) }}>
                  <RotateCcw className="mr-1.5 h-3.5 w-3.5" />{tl("Annulla modifica AI")}
                </Button>
              ) : undefined}>
                <AiForm value={reviseText} onChange={setReviseText} busy={busy === 'revise'} disabled={Boolean(busy)} label={tl("Applica")}
                  placeholder={tl("Es. aggiungi un capitolo sui problemi, più esercizi di geometria, lezioni più brevi")}
                  onSubmit={() => { if (reviseText.trim()) void run('revise') }} />
              </Panel>

              {chapter && (
                <Panel title={tl("Capitolo {0}", selected + 1)} action={(
                  <div className="flex items-center gap-1.5">
                    <IconButton tone="neutral" surface="soft" size="sm" aria-label={tl("Sposta su")} title={tl("Sposta su")} disabled={selected === 0} onClick={() => moveChapter(selected, -1)}><ArrowUp className="h-4 w-4" /></IconButton>
                    <IconButton tone="neutral" surface="soft" size="sm" aria-label={tl("Sposta giù")} title={tl("Sposta giù")} disabled={selected === plan.chapters.length - 1} onClick={() => moveChapter(selected, 1)}><ArrowDown className="h-4 w-4" /></IconButton>
                    <IconButton tone="neutral" surface="soft" size="sm" aria-label={tl("Elimina capitolo")} title={tl("Elimina capitolo")} disabled={plan.chapters.length <= 1} onClick={() => deleteChapter(selected)}><Trash2 className="h-4 w-4" /></IconButton>
                  </div>
                )}>
                  <div className="space-y-5">
                    <Field label={tl("Titolo del capitolo")}>
                      <Input value={chapter.title} aria-label={tl("Titolo del capitolo")} className="font-semibold"
                        onChange={(event) => updateChapter(selected, { title: event.target.value })} />
                    </Field>
                    <Field label={tl("La lezione spiega")} hint={tl("Un punto per riga")}>
                      <Textarea rows={Math.max(3, chapter.lesson.length + 1)} value={chapter.lesson.join('\n')}
                        onChange={(event) => updateChapter(selected, { lesson: event.target.value.split('\n') })}
                        onBlur={() => updateChapter(selected, { lesson: chapter.lesson.map(line => line.trim()).filter(Boolean) })} />
                    </Field>
                    <Field label={tl("Esercizi")} hint={tl("Tipo e consegna: l'AI li scrive in quest'ordine")}>
                      <ol className="space-y-2">
                        {chapter.exercises.map((exercise, index) => {
                          const setExercises = (exercises: typeof chapter.exercises) => updateChapter(selected, { exercises })
                          const patch = (change: Partial<typeof exercise>) => setExercises(chapter.exercises.map(e => (e.id === exercise.id ? { ...e, ...change } : e)))
                          const move = (delta: number) => {
                            const list = [...chapter.exercises]
                            list.splice(index, 1)
                            list.splice(index + delta, 0, exercise)
                            setExercises(list)
                          }
                          return (
                            <li key={exercise.id} className="flex items-center gap-2">
                              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white" style={{ background: planKindColor(exercise.kind) }}>{index + 1}</span>
                              <div className="w-40 shrink-0">
                                <Select aria-label={tl("Tipo di esercizio")} value={exercise.kind} onChange={(event) => patch({ kind: event.target.value as PlanKind })}>
                                  {PLAN_KINDS.map(kind => <option key={kind} value={kind}>{tl(planKindLabel(kind))}</option>)}
                                </Select>
                              </div>
                              <Input value={exercise.task} aria-label={tl("Consegna")} placeholder={tl("Cosa fa lo studente")}
                                className="min-w-0 flex-1" onChange={(event) => patch({ task: event.target.value })} />
                              <IconButton tone="neutral" surface="soft" size="sm" aria-label={tl("Sposta su")} title={tl("Sposta su")} disabled={index === 0} onClick={() => move(-1)}><ArrowUp className="h-4 w-4" /></IconButton>
                              <IconButton tone="neutral" surface="soft" size="sm" aria-label={tl("Sposta giù")} title={tl("Sposta giù")} disabled={index === chapter.exercises.length - 1} onClick={() => move(1)}><ArrowDown className="h-4 w-4" /></IconButton>
                              <IconButton tone="neutral" surface="soft" size="sm" aria-label={tl("Togli esercizio")} title={tl("Togli esercizio")} onClick={() => setExercises(chapter.exercises.filter(e => e.id !== exercise.id))}><Trash2 className="h-4 w-4" /></IconButton>
                            </li>
                          )
                        })}
                      </ol>
                      <div className="mt-3 flex flex-wrap items-center gap-3">
                        <Button tone="neutral" surface="soft" disabled={chapter.exercises.length >= 20}
                          onClick={() => updateChapter(selected, { exercises: [...chapter.exercises, { id: newPlanId(), kind: chapter.exercises.at(-1)?.kind || 'answer', task: '' }] })}>
                          <Plus className="mr-1.5 h-4 w-4" />{tl("Aggiungi esercizio")}
                        </Button>
                        <div className="ml-auto flex items-center gap-2.5">
                          <span className="text-sm text-[var(--text-primary)]">{tl("Verifica delle competenze")}</span>
                          <SegmentedControl<'yes' | 'no'> label={tl("Verifica delle competenze alla fine del capitolo")} value={chapter.check ? 'yes' : 'no'}
                            onChange={(value) => updateChapter(selected, { check: value === 'yes' })}
                            options={[{ value: 'yes', label: tl("Sì") }, { value: 'no', label: tl("No") }]} />
                        </div>
                      </div>
                    </Field>
                    <Field label={tl("Riscrivi questo capitolo con l'AI")}>
                      <AiForm value={chapterText} onChange={setChapterText} busy={busy === 'chapter'} disabled={Boolean(busy)} label={tl("Riscrivi")}
                        placeholder={tl("Es. più semplice, aggiungi un cruciverba, esercizi più difficili")}
                        onSubmit={() => void run('chapter')} />
                    </Field>
                  </div>
                </Panel>
              )}
            </main>
          </div>
          <footer className="relative z-[1] flex items-center gap-3 bg-[var(--ds-surface-raised)] px-5 py-3 shadow-[var(--ds-shadow-1)]">
            <Button tone="neutral" surface="soft" disabled={Boolean(busy)} onClick={() => setStep('brief')}><ArrowLeft className="mr-1.5 h-4 w-4" />{tl("Contenuti")}</Button>
            <span className="ml-auto truncate text-sm text-[var(--text-secondary)]" title={problems.join(' · ')}>
              {problems.length ? problems[0] : tl("{0} capitoli · circa {1} esercizi", plan.chapters.length, planExerciseCount(plan))}
            </span>
            <Button tone="accent" disabled={Boolean(busy) || problems.length > 0}
              onClick={() => onCreate({ ...plan, chapters: plan.chapters.map(item => ({ ...item, lesson: item.lesson.map(line => line.trim()).filter(Boolean) })) }, brief)}>
              <Sparkles className="mr-1.5 h-4 w-4" />{tl("Scrivi l'eserciziario")}
            </Button>
          </footer>
        </div>
      )}
    </div>
  )
}

/** Raised panel of the studio: controls on it sit on the darker `--ds-well`, as the design system wants. */
function Panel({ title, titleFor, hint, action, children }: { title: string; titleFor?: string; hint?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-[var(--ds-radius-panel)] bg-[var(--ds-surface-raised)] p-5 shadow-[var(--ds-shadow-1)]">
      <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1">
        {titleFor
          ? <label htmlFor={titleFor} className="text-base font-semibold text-[var(--text-primary)]">{title}</label>
          : <h3 className="m-0 text-base font-semibold text-[var(--text-primary)]">{title}</h3>}
        {hint && <span className="text-xs text-[var(--text-secondary)]">{hint}</span>}
        {action && <div className="ml-auto">{action}</div>}
      </div>
      {children}
    </section>
  )
}

function Summary({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-3">
      <dt className="w-20 shrink-0 text-[var(--text-secondary)]">{label}</dt>
      <dd className="m-0 min-w-0 font-semibold text-[var(--text-primary)]">{value}</dd>
    </div>
  )
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <section>
      <div className="mb-2 flex flex-wrap items-baseline gap-2">
        <span className="text-sm font-semibold text-[var(--text-primary)]">{label}</span>
        {hint && <span className="text-xs text-[var(--text-secondary)]">{hint}</span>}
      </div>
      {children}
    </section>
  )
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Button tone="neutral" surface="soft" aria-pressed={active} onClick={onClick} className={`gap-2 rounded-full ${active ? 'ds-accent-selected' : ''}`}>
      {children}
    </Button>
  )
}

/** Number with − / + (and «Auto» = 0 when allowed). */
function Counter({ label, value, min, max, auto, onChange }: { label: string; value: number; min: number; max: number; auto?: boolean; onChange: (value: number) => void }) {
  const isAuto = auto && value === 0
  return (
    <Field label={label}>
      <div className="ds-toolbar-well inline-flex items-center gap-1 rounded-[var(--selection-radius)] p-1">
        <Button tone="neutral" variant="ghost" aria-label={tl("Meno")} disabled={!isAuto && value <= min} onClick={() => onChange(isAuto ? max : value - 1)}><Minus className="h-4 w-4" /></Button>
        <span className="min-w-[3rem] text-center text-sm font-semibold text-[var(--text-primary)]" aria-live="polite">{isAuto ? tl("Auto") : value}</span>
        <Button tone="neutral" variant="ghost" aria-label={tl("Più")} disabled={!isAuto && value >= max} onClick={() => onChange(isAuto ? min : value + 1)}><Plus className="h-4 w-4" /></Button>
        {auto && (
          <Button tone="neutral" variant="ghost" aria-pressed={isAuto} className={isAuto ? 'ds-selected' : ''}
            title={tl("Lo decide l'AI")} onClick={() => onChange(isAuto ? 4 : 0)}>{tl("Auto")}</Button>
        )}
      </div>
    </Field>
  )
}

function AiForm({ value, onChange, onSubmit, busy, disabled, placeholder, label, className = '' }: {
  value: string; onChange: (value: string) => void; onSubmit: () => void; busy: boolean; disabled: boolean; placeholder: string; label?: string; className?: string
}) {
  return (
    <form className={`flex items-center gap-1.5 ${className}`} onSubmit={(event: FormEvent) => { event.preventDefault(); onSubmit() }}>
      <Input value={value} disabled={disabled} placeholder={placeholder} aria-label={placeholder} className="min-w-0 flex-1"
        onChange={(event) => onChange(event.target.value)} />
      <Button tone="accent" surface="soft" type="submit" disabled={disabled || (!label && !value.trim())} aria-label={label || tl("Applica")}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : label ? <><Wand2 className="mr-1.5 h-4 w-4" />{label}</> : <Wand2 className="h-4 w-4" />}
      </Button>
    </form>
  )
}
