import { useState, useRef, useEffect, useCallback } from 'react'
import { usePromptHistory } from '@/hooks/usePromptHistory'
import { useAutoGrow } from '@/hooks/useAutoGrow'
import { Bot, Send, Loader2, GraduationCap, ChevronDown, ChevronUp, GripHorizontal, History } from '@/components/icons'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { markdownCodeComponents } from '@/components/CodeBlock'
import { notebooksApi } from '@/lib/api'
import { MessageLinkPreviews, messageTextWithoutPreviewLinks } from '@/components/chat/MessageLinkPreviews'
import type { NotebookCodeProposal, NotebookProjectType, NotebookTutorMessage } from './types'
import { tl } from '@/i18n/tl'

interface Props {
  notebookId: string
  notebookTitle: string
  projectType: NotebookProjectType
  currentCellSource?: string
  lastOutput?: string
  pendingProposals?: NotebookCodeProposal[]
  initialMessages?: NotebookTutorMessage[]
  variant?: 'docked' | 'floating' | 'sidebar'
  className?: string
  onOpenVersions?: () => void
}

function projectLabel(projectType: NotebookProjectType) {
  if (projectType === 'python') return 'Python'
  if (projectType === 'strudel') return 'Strudel'
  if (projectType === 'game2d') return 'Game 2D'
  if (projectType === 'circuitplayground') return 'Circuit Playground'
  if (projectType === 'microbit') return 'micro:bit'
  return 'p5.js'
}

export default function NotebookTutorChat({
  notebookId,
  notebookTitle,
  projectType,
  currentCellSource,
  lastOutput,
  pendingProposals = [],
  initialMessages = [],
  variant = 'docked',
  className = '',
  onOpenVersions,
}: Props) {
  const isFloating = variant === 'floating'
  const isSidebar = variant === 'sidebar'

  const [collapsed, setCollapsed] = useState(false)
  const [messages, setMessages] = useState<NotebookTutorMessage[]>(initialMessages)
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null)
  const [isDragging, setIsDragging] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  useAutoGrow(inputRef, input)
  const { remember: rememberPrompt, onHistoryKey } = usePromptHistory('notebook_tutor_prompt_history', input, setInput)

  const handleDragStart = useCallback((e: React.MouseEvent) => {
    if (!isFloating) return
    e.preventDefault()
    const rect = rootRef.current?.getBoundingClientRect()
    if (!rect) return
    const startMouseX = e.clientX
    const startMouseY = e.clientY
    const startElemX = rect.left
    const startElemY = rect.top
    setIsDragging(true)

    const onMove = (ev: MouseEvent) => {
      setDragPos({
        x: startElemX + (ev.clientX - startMouseX),
        y: startElemY + (ev.clientY - startMouseY),
      })
    }
    const onUp = () => {
      setIsDragging(false)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }, [isFloating])

  useEffect(() => {
    if (!collapsed) bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, collapsed])

  useEffect(() => {
    if (!collapsed) inputRef.current?.focus()
  }, [collapsed])

  useEffect(() => {
    setMessages(initialMessages)
  }, [initialMessages, notebookId])

  const send = async () => {
    const msg = input.trim()
    if (!msg || loading) return
    rememberPrompt(msg)
    setInput('')
    const newMessages: NotebookTutorMessage[] = [...messages, { role: 'user', content: msg }]
    setMessages(newMessages)
    setLoading(true)
    try {
      const res = await notebooksApi.tutorChat(notebookId, {
        message: msg,
        current_cell_source: currentCellSource,
        last_output: lastOutput,
        pending_proposals: pendingProposals,
      })
      const history = Array.isArray(res.data.history) ? res.data.history as NotebookTutorMessage[] : null
      setMessages(history ?? [...newMessages, { role: 'assistant', content: res.data.response }])
    } catch {
      setMessages([...newMessages, { role: 'assistant', content: tl("Errore nella risposta del tutor. Riprova.") }])
    } finally {
      setLoading(false)
    }
  }

  const handleKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (onHistoryKey(e)) return
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      send()
    }
  }

  // ── Root container classes ────────────────────────────────────────────────
  // The sidebar variant sits inside the notebook's ds-page-frame column, which already draws the card.
  let rootClass = isSidebar ? 'flex flex-col overflow-hidden ' : `flex flex-col overflow-hidden bg-white/95 backdrop-blur-xl `

  if (isFloating) {
    rootClass += `${isDragging ? '' : 'transition-[height,width] duration-200'} `
    rootClass += `${collapsed ? 'h-[56px] w-[320px]' : 'h-[640px] w-[400px]'} `
    rootClass += `rounded-xl border border-slate-200 shadow-[0_18px_50px_rgba(23,23,23,0.18)] pointer-events-auto `
  } else if (isSidebar) {
    rootClass += `h-full `
  } else {
    // docked
    rootClass += `${collapsed ? 'h-[58px]' : 'h-[300px] md:h-[340px]'} border-t border-slate-200 `
  }

  rootClass += className

  return (
    <div
      ref={rootRef}
      className={rootClass}
      style={isFloating ? {
        position: 'fixed',
        zIndex: 50,
        userSelect: isDragging ? 'none' : undefined,
        ...(dragPos ? { left: dragPos.x, top: dragPos.y } : { bottom: '2rem', right: '2rem' }),
      } : undefined}
    >
      {/* Drag handle — floating only, hidden when collapsed */}
      {isFloating && !collapsed && (
        <div
          onMouseDown={handleDragStart}
          className="flex shrink-0 cursor-grab items-center justify-center border-b border-slate-100 bg-slate-50 py-1.5 active:cursor-grabbing"
          title={tl("Trascina per spostare")}
        >
          <GripHorizontal className="h-3.5 w-3.5 text-slate-300" />
        </div>
      )}

      {/* Header */}
      <div className="flex shrink-0 items-center gap-3 border-b border-slate-200 bg-white px-4 py-3">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-700">
          <GraduationCap className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-slate-900">{tl("Tutor socratico")} {projectLabel(projectType)}</p>
          <p className="truncate text-[10px] text-slate-500">
            {isFloating ? tl("Supporto AI") : notebookTitle}
          </p>
        </div>
        {onOpenVersions && (
          <button
            onClick={onOpenVersions}
            className="rounded-lg p-1 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
            title={tl("Cronologia versioni / rollback")}
          >
            <History className="h-4 w-4" />
          </button>
        )}
        <button
          onClick={() => setCollapsed((v) => !v)}
          className="text-slate-500 transition-colors hover:text-slate-900"
          title={collapsed ? tl("Espandi tutor") : tl("Nascondi tutor")}
        >
          {collapsed ? <ChevronUp className="h-5 w-5" /> : <ChevronDown className="h-5 w-5" />}
        </button>
      </div>

      {/* Body */}
      {!collapsed && (
        <>
          {currentCellSource && (
            <div className="shrink-0 border-b border-slate-200 bg-slate-50 px-3 py-1.5">
              <p className="truncate font-mono text-[10px] text-slate-500">
                {tl("Cella corrente:")} <span className="text-emerald-700">{currentCellSource.split('\n')[0].slice(0, 70)}</span>
              </p>
              {pendingProposals.length > 0 && (
                <p className="mt-1 text-[10px] text-amber-600">
                  {pendingProposals.length} {tl("proposta/e in attesa di approvazione: posso spiegarti il perché.")}
                </p>
              )}
            </div>
          )}

          <div className="flex-1 overflow-y-auto space-y-3 px-3 py-3">
            {messages.length === 0 && (
              <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-slate-500">
                <Bot className="h-10 w-10 text-slate-300" />
                <div>
                  <p className="text-sm font-medium text-slate-700">Tutor {projectLabel(projectType)}</p>
                  <p className="mt-1 text-xs">{tl("Ti aiuto a leggere errori, capire le proposte e ragionare passo per passo senza sostituire il tuo codice.")}</p>
                </div>
                <div className="mt-2 grid w-full grid-cols-1 gap-1.5">
                  {(projectType === 'python'
                    ? [
                      tl("Perché questa proposta migliora il codice?"),
                      tl("Che cosa ho sbagliato in questa funzione?"),
                      tl("Mostrami il ragionamento dietro la correzione"),
                    ]
                    : projectType === 'game2d'
                      ? [
                        'Come devo strutturare il JSON del livello?',
                        tl("Perché il runner non carica questa entità?"),
                        tl("Come posso aggiungere un nemico senza scrivere JavaScript?"),
                      ]
                      : [
                        tl("Perché questa modifica migliora lo sketch?"),
                        tl("Che ruolo ha setup() in questo caso?"),
                        tl("Come posso evitare questo errore di canvas?"),
                      ]).map((suggestion) => (
                    <button
                      key={suggestion}
                      onClick={() => setInput(suggestion)}
                      className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-xs text-slate-700 transition-colors hover:bg-slate-50"
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((message, index) => (
              <div key={index} className={`flex ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                {message.role === 'assistant' && (
                  <div className="mr-2 mt-0.5 flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-slate-800">
                    <Bot className="h-3 w-3 text-white" />
                  </div>
                )}
                <div
                  className={`max-w-[85%] rounded-xl px-3 py-2 text-sm ${
                    message.role === 'user'
                      ? 'rounded-tr-sm bg-slate-900 text-white'
                      : 'rounded-tl-sm border border-slate-200 bg-slate-50 text-slate-700'
                  }`}
                >
                  {message.role === 'assistant' ? (
                    <div className="max-w-none text-sm leading-6 text-slate-700 [&_code]:rounded-[0.35rem] [&_code]:bg-slate-200 [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.85em] [&_code]:text-slate-700 [&_ol]:my-2 [&_ol]:pl-5 [&_p]:my-1.5 [&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:border-slate-200 [&_pre]:bg-white [&_pre]:p-3 [&_pre]:text-[13px] [&_ul]:my-2 [&_ul]:pl-5">
                      <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownCodeComponents(false)}>
                        {message.content}
                      </ReactMarkdown>
                    </div>
                  ) : (
                    <div>
                      <MessageLinkPreviews content={message.content} />
                      {messageTextWithoutPreviewLinks(message.content) && <p className="whitespace-pre-wrap">{messageTextWithoutPreviewLinks(message.content)}</p>}
                    </div>
                  )}
                </div>
              </div>
            ))}
            {loading && (
              <div className="flex justify-start">
                <div className="mr-2 flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-slate-800">
                  <Bot className="h-3 w-3 text-white" />
                </div>
                <div className="rounded-xl rounded-tl-sm border border-slate-200 bg-slate-50 px-4 py-3">
                  <Loader2 className="h-4 w-4 animate-spin text-slate-400" />
                </div>
              </div>
            )}
            <div ref={bottomRef} />
          </div>

          <div className="shrink-0 px-3 pb-3">
            <div className="flex gap-2 rounded-xl border border-slate-200 bg-white p-2">
              <textarea
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKey}
                placeholder={tl("Chiedi al tutor perché una proposta è utile o cosa non ti è chiaro")}
                rows={2}
                className="flex-1 resize-none bg-transparent text-sm leading-relaxed text-slate-700 outline-none placeholder:text-slate-400"
              />
              <button
                onClick={send}
                disabled={!input.trim() || loading}
                className="self-end flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-slate-900 transition-colors hover:bg-slate-800 disabled:opacity-40"
              >
                <Send className="h-3.5 w-3.5 text-white" />
              </button>
            </div>
            <p className="mt-1 text-center text-[10px] text-slate-400">
              {tl("Supporto didattico: spiega, non sostituisce il ragionamento dello studente.")}
            </p>
          </div>
        </>
      )}

      {collapsed && variant === 'docked' && (
        <div className="px-4 py-2 text-xs text-slate-500">
          {tl("Tutor nascosto. Usa la freccia per riaprirlo.")}
        </div>
      )}
    </div>
  )
}
