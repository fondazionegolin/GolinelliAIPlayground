import { LibraryCard, LibraryEmpty, LibraryGrid, LibraryHeader, LibraryLoading, LibraryPage, LibraryPill, LibrarySearch } from '@/design'
import { lazy, Suspense, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { agenticApi } from '@/lib/api'
import { Activity, Copy, Network, Play, Share2, Trash2 } from '@/components/icons'
import { tl } from '@/i18n/tl'

const WorkflowShareDialog = lazy(() => import('@/components/agentic/WorkflowShareDialog'))

type GraphNode = { id: string; instanceId: string; x?: number; y?: number }
type GraphEdge = { from: string; to: string }
type WorkflowItem = { id: string; title: string; version: number; status: string; graph: { nodes?: GraphNode[]; edges?: GraphEdge[] }; created_at: string; updated_at: string; shared_from_teacher?: boolean }

const CATEGORY_COLOR: Record<string, string> = {
  csv: '#0284c7', data: '#0891b2', math: '#7c3aed', ml: '#16a34a', plot: '#ea580c',
  chatbot: '#4f46e5', control: '#d97706', ai: '#db2777', llm_chatbot: '#4f46e5', nlp: '#db2777',
}

export default function AgenticWorkflowLibraryPage({ sessionId, embedded }: { sessionId?: string; embedded?: { go: (target: string) => void } }) {
  const routerNavigate = useNavigate()
  const navigate = (path: string) => (embedded ? embedded.go(path.replace('/teacher/agentic/', '')) : routerNavigate(path))
  const listKey = embedded ? 'agentic-workflows-student' : 'agentic-workflows'
  const queryClient = useQueryClient()
  const [query, setQuery] = useState('')
  const [runningId, setRunningId] = useState<string | null>(null)
  const [runStatus, setRunStatus] = useState<Record<string, string>>({})
  const [sharing, setSharing] = useState<WorkflowItem | null>(null)
  const { data, isLoading } = useQuery({ queryKey: [listKey], queryFn: () => agenticApi.listWorkflows(), refetchInterval: 5000 })
  const total = ((data?.data || []) as WorkflowItem[]).length
  const workflows = useMemo<WorkflowItem[]>(() => {
    const items = (data?.data || []) as WorkflowItem[]
    const search = query.trim().toLocaleLowerCase('it')
    return items.filter((item) => !search || item.title.toLocaleLowerCase('it').includes(search))
  }, [data, query])

  const runWorkflow = async (workflow: WorkflowItem) => {
    setRunningId(workflow.id); setRunStatus((current) => ({ ...current, [workflow.id]: 'running' }))
    try {
      const chatbotFlow = (workflow.graph.nodes || []).some((node) => node.id.startsWith('chatbot.') || node.id === 'llm_chatbot')
      if (chatbotFlow && !sessionId) throw new Error(tl("Seleziona una sessione di classe attiva"))
      const response = await agenticApi.createRun(workflow.id, {}, chatbotFlow ? sessionId : undefined)
      setRunStatus((current) => ({ ...current, [workflow.id]: response.data.status }))
    } catch (error: any) {
      setRunStatus((current) => ({ ...current, [workflow.id]: error?.response?.data?.detail || error?.message || 'failed' }))
    } finally { setRunningId(null) }
  }

  const duplicateWorkflow = async (workflow: WorkflowItem) => {
    try { await agenticApi.duplicateWorkflow(workflow.id) } catch (error: any) { window.alert(error?.response?.data?.detail || tl("Duplicazione non riuscita")); return }
    await queryClient.invalidateQueries({ queryKey: [listKey] })
  }

  const deleteWorkflow = async (workflow: WorkflowItem) => {
    if (!window.confirm(tl("Eliminare “{0}”?", workflow.title))) return
    await agenticApi.deleteWorkflow(workflow.id)
    await queryClient.invalidateQueries({ queryKey: [listKey] })
  }

  const runLabel = (status?: string) => status === 'running' ? tl("In esecuzione") : status === 'completed' ? tl("Eseguito") : status && status.includes('fail') ? tl("Esecuzione fallita") : status
  return <LibraryPage>
    <LibraryHeader section="/teacher/agentic" title={tl("Dataflow Studio")} onNew={() => navigate('/teacher/agentic/new')} newLabel={tl("Nuovo workflow")}
      subtitle={tl("Costruisci pipeline di dati, machine learning, matematica e chatbot. Ogni modifica viene salvata automaticamente sul server.")} />

    {(total > 0 || query) && <LibrarySearch value={query} onValueChange={setQuery} placeholder={tl("Cerca nei workflow…")} count={workflows.length} />}

    {isLoading ? <LibraryLoading /> : workflows.length ? <LibraryGrid>{workflows.map((workflow) => (
      <LibraryCard key={workflow.id} title={workflow.title} onOpen={() => navigate(`/teacher/agentic/${workflow.id}`)} preview={<WorkflowPreview graph={workflow.graph} />}
        meta={`v${workflow.version} · ${workflow.graph.nodes?.length || 0} ${tl("nodi ·")} ${workflow.graph.edges?.length || 0} ${tl("connessioni")} · ${new Date(workflow.updated_at).toLocaleString('it-IT', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}`}
        pills={<>
          {workflow.shared_from_teacher && <LibraryPill icon={<Share2 />}>{tl("Condiviso dal docente")}</LibraryPill>}
          {runStatus[workflow.id] && <LibraryPill icon={runStatus[workflow.id] === 'running' ? <Activity className="animate-spin" /> : undefined}>{runLabel(runStatus[workflow.id])}</LibraryPill>}
        </>}
        actions={[
          { label: tl("Esegui"), icon: <Play />, disabled: runningId === workflow.id, onClick: () => void runWorkflow(workflow) },
          { label: tl("Duplica"), icon: <Copy />, onClick: () => void duplicateWorkflow(workflow) },
          ...(!embedded ? [{ label: tl("Condividi"), icon: <Share2 />, onClick: () => setSharing(workflow) }] : []),
          { label: tl("Elimina"), icon: <Trash2 />, danger: true, onClick: () => void deleteWorkflow(workflow) },
        ]} />
    ))}</LibraryGrid> : <LibraryEmpty icon={<Network />} title={tl("Crea il tuo primo workflow")} onClick={() => navigate('/teacher/agentic/new')} query={query.trim() || undefined}>
      {tl("Combina sorgenti, trasformazioni, modelli e visualizzazioni.")}
    </LibraryEmpty>}
    {sharing && <Suspense fallback={null}><WorkflowShareDialog workflowId={sharing.id} title={sharing.title} onClose={() => setSharing(null)} /></Suspense>}
  </LibraryPage>
}

function WorkflowPreview({ graph }: { graph?: { nodes?: GraphNode[]; edges?: GraphEdge[] } }) {
  const nodes = graph?.nodes || []; const edges = graph?.edges || []
  if (!nodes.length) return <div className="flex h-full items-center justify-center text-[var(--text-secondary)]"><Network className="h-10 w-10 opacity-40" /></div>
  const xs = nodes.map((node) => Number(node.x || 0)); const ys = nodes.map((node) => Number(node.y || 0)); const minX = Math.min(...xs); const maxX = Math.max(...xs); const minY = Math.min(...ys); const maxY = Math.max(...ys)
  const point = (node: GraphNode) => ({ x: 30 + ((Number(node.x || 0) - minX) / (maxX - minX || 1)) * 260, y: 25 + ((Number(node.y || 0) - minY) / (maxY - minY || 1)) * 105 })
  return <div className="h-full bg-[radial-gradient(circle,var(--canvas-dot)_1px,transparent_1px)] bg-[length:16px_16px] p-3"><svg viewBox="0 0 320 155" className="h-full w-full">{edges.map((edge, index) => { const from = nodes.find((node) => node.instanceId === edge.from); const to = nodes.find((node) => node.instanceId === edge.to); if (!from || !to) return null; const a = point(from); const b = point(to); return <path key={index} d={`M${a.x+14},${a.y+8} C${(a.x+b.x)/2},${a.y+8} ${(a.x+b.x)/2},${b.y+8} ${b.x},${b.y+8}`} fill="none" stroke="#a78bfa" strokeWidth="2" /> })}{nodes.slice(0, 18).map((node) => { const p = point(node); const prefix = node.id.includes('.') ? node.id.split('.')[0] : node.id; return <g key={node.instanceId}><rect x={p.x} y={p.y} width="30" height="18" rx="5" fill={CATEGORY_COLOR[prefix] || '#737373'} /><circle cx={p.x+7} cy={p.y+9} r="2.5" fill="white" opacity=".9" /><rect x={p.x+12} y={p.y+6} width="12" height="2.5" rx="1" fill="white" opacity=".75" /></g> })}</svg></div>
}
