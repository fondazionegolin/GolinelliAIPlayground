import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import { normalizeMathMarkdown } from '@/lib/mathMarkdown'
import { lazy, Suspense, useState, useRef, useEffect } from 'react'
import { usePromptHistory } from '@/hooks/usePromptHistory'
import { useAutoGrow } from '@/hooks/useAutoGrow'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { ArrowLeft, Send, Loader2, Phone, RefreshCw } from '@/components/icons'
import { IconButton } from '@/design'
import { BotCompanion } from '@/components/teacherbots/BotCompanion'
import { visibleBotAvatar } from '@/lib/botAvatar'
import { useToast } from '@/components/ui/use-toast'
import { teacherbotsApi } from '@/lib/api'
import { TeacherbotGlyph, teacherbotHue } from '@/lib/teacherbotIcons'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { markdownCodeComponents } from '@/components/CodeBlock'
import EnvironmentalImpactPill from '@/components/chat/EnvironmentalImpactPill'
import type { TokenUsageJson } from '@/lib/environmentalImpact'
import { tl } from '@/i18n/tl'
import { getTeacherAccentTheme } from '@/lib/teacherAccent'
import { useTranslation } from 'react-i18next'

const RealtimeInterrogationPanel = lazy(() => import('@/components/student/RealtimeInterrogationPanel'))

interface TeacherbotTestChatProps {
  teacherbotId: string
  onBack: () => void
  mode?: 'test' | 'chat'
  /** Chat mode: the conversation to show; null = a new chat, undefined = the most recent one. */
  conversationId?: string | null
  /** Chat mode: called when the chat gets a conversation id (first answer) or is restarted (null). */
  onConversationChange?: (conversationId: string | null, firstMessage?: string) => void
  backLabel?: string
}

interface Message {
  id: string
  role: 'user' | 'assistant'
  content: string
  timestamp: Date
  provider?: string
  model?: string
  token_usage_json?: TokenUsageJson | null
}

export default function TeacherbotTestChat({ teacherbotId, onBack, mode = 'test', conversationId: requestedConversationId, onConversationChange, backLabel }: TeacherbotTestChatProps) {
  const { toast } = useToast()
  const { i18n } = useTranslation()
  const queryClient = useQueryClient()
  const [messages, setMessages] = useState<Message[]>([])
  const [conversationId, setConversationId] = useState<string | null>(null)
  const [inputText, setInputText] = useState('')
  const composerRef = useRef<HTMLTextAreaElement>(null)
  useAutoGrow(composerRef, inputText)
  const { remember: rememberPrompt, onHistoryKey } = usePromptHistory('teacherbot_test_prompt_history', inputText, setInputText)
  const [isLoading, setIsLoading] = useState(false)
  const [voiceOpen, setVoiceOpen] = useState(false)
  const messagesEndRef = useRef<HTMLDivElement>(null)

  // Load teacherbot info
  const { data: teacherbot, isLoading: isLoadingBot } = useQuery({
    queryKey: ['teacherbot-chat-info', teacherbotId],
    queryFn: async () => {
      const res = await teacherbotsApi.chatInfo(teacherbotId)
      return res.data
    },
  })

  const historyKey = ['teacherbot-chat-history', teacherbotId, requestedConversationId === undefined ? 'latest' : requestedConversationId ?? 'new']
  const history = useQuery({ queryKey: historyKey, enabled: mode === 'chat' && requestedConversationId !== null, refetchOnWindowFocus: false,
    queryFn: async () => (await teacherbotsApi.chatHistory(teacherbotId, requestedConversationId)).data,
  })
  useEffect(() => {
    if (mode === 'chat' && requestedConversationId === null) { setConversationId(null); setMessages([]); return }
    if (mode !== 'chat' || !history.data) return
    setConversationId(history.data.conversation_id)
    setMessages(history.data.messages.map((message: Message) => ({ ...message, timestamp: new Date(message.timestamp) })))
  }, [mode, history.data, requestedConversationId])

  // Auto-scroll to bottom
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  // Add proactive message if enabled
  useEffect(() => {
    if (teacherbot?.is_proactive && teacherbot?.proactive_message && messages.length === 0) {
      setMessages([{
        id: 'proactive',
        role: 'assistant',
        content: teacherbot.proactive_message,
        timestamp: new Date(),
      }])
    }
  }, [teacherbot])

  const testMutation = useMutation({
    mutationFn: async ({ content, base }: { content: string; base: Message[] }) => {
      const history = base.slice(0, -1).map(m => ({ role: m.role, content: m.content }))
      return mode === 'chat' ? teacherbotsApi.chatMessage(teacherbotId, content, conversationId) : teacherbotsApi.test(teacherbotId, content, history)
    },
    onSuccess: (response, { content, base }) => {
      if (response.data.conversation_id) setConversationId(response.data.conversation_id)
      const assistantMsg: Message = {
        id: `assistant-${Date.now()}`,
        role: 'assistant',
        content: response.data.content,
        timestamp: new Date(),
        provider: response.data.provider,
        model: response.data.model,
        token_usage_json: response.data.token_usage_json,
      }
      const nextMessages = [...base, assistantMsg]
      setMessages(nextMessages)
      if (mode === 'chat') {
        const newId: string | null = response.data.conversation_id || null
        queryClient.setQueryData(['teacherbot-chat-history', teacherbotId, newId ?? 'new'], { conversation_id: newId, messages: nextMessages })
        if (newId && newId !== conversationId) onConversationChange?.(newId, content)
      }
      queryClient.invalidateQueries({ queryKey: ['llm-environmental-footprint'] })
    },
    onError: () => {
      toast({ title: tl("Errore"), description: mode === 'test' ? tl("Impossibile testare il teacherbot") : tl("Impossibile inviare il messaggio"), variant: 'destructive' })
    },
  })

  const handleSend = async () => {
    if (!inputText.trim() || isLoading) return

    const userMsg: Message = {
      id: `user-${Date.now()}`,
      role: 'user',
      content: inputText.trim(),
      timestamp: new Date(),
    }

    const base = [...messages, userMsg]
    setMessages(base)
    rememberPrompt(inputText)
    setInputText('')
    setIsLoading(true)

    try {
      await testMutation.mutateAsync({ content: userMsg.content, base })
    } finally {
      setIsLoading(false)
    }
  }

  const handleReset = () => {
    setConversationId(null)
    if (mode === 'chat') onConversationChange?.(null)
    setMessages([])
    if (teacherbot?.is_proactive && teacherbot?.proactive_message) {
      setMessages([{
        id: 'proactive',
        role: 'assistant',
        content: teacherbot.proactive_message,
        timestamp: new Date(),
      }])
    }
  }

  const hue = teacherbotHue(teacherbot?.color)
  const mascot = visibleBotAvatar(teacherbot?.avatar_style)
  const avatar = (size: 'sm' | 'md') => (
    <div
      className={`${size === 'md' ? 'h-10 w-10 rounded-xl' : 'h-8 w-8 rounded-lg'} flex flex-shrink-0 items-center justify-center`}
      style={{ backgroundColor: `color-mix(in srgb, ${hue} 16%, transparent)`, color: hue }}
    >
      <TeacherbotGlyph icon={teacherbot?.icon} className={size === 'md' ? 'h-5 w-5' : 'h-4 w-4'} />
    </div>
  )

  if (isLoadingBot || (mode === 'chat' && history.isLoading)) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-8 w-8 animate-spin text-[var(--text-secondary)]" />
      </div>
    )
  }

  return (
    <div className={`flex h-full flex-col ${mode === 'chat' ? 'gap-3 p-3 md:p-4' : ''}`}>
      {voiceOpen && teacherbot && <Suspense fallback={null}>
        <RealtimeInterrogationPanel language={i18n.language.startsWith('en') ? 'en' : 'it'} accent={getTeacherAccentTheme()}
          sessionSource={{ kind: teacherbot.enable_inquiry ? 'inquiry' : 'teacherbot', teacherbotId,
            botName: teacherbot.name, avatarStyle: mascot, showAvatar: !!mascot }}
          conversationHistory={messages}
          answerVoiceTurn={teacherbot.enable_inquiry ? undefined : async (text, history, signal) => {
            const response = mode === 'chat'
              ? await teacherbotsApi.chatMessage(teacherbotId, text, conversationId, signal)
              : await teacherbotsApi.test(teacherbotId, text, history, signal)
            if (response.data.conversation_id) {
              setConversationId(response.data.conversation_id)
              if (response.data.conversation_id !== conversationId) onConversationChange?.(response.data.conversation_id, text)
            }
            return response.data.content
          }}
          onClose={() => setVoiceOpen(false)}
          onTurn={(role, content) => setMessages(previous => [...previous, {
            id: `voice-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, role, content, timestamp: new Date(),
          }])} />
      </Suspense>}
      {/* Header */}
      <header className={`relative z-10 flex min-h-14 shrink-0 items-center gap-3 ${mode === 'test' ? 'mb-4' : ''}`}>
        <Button variant="ghost" onClick={onBack} className="text-[var(--text-secondary)]">
          <ArrowLeft className="h-4 w-4 mr-2" />
          {backLabel || tl("Indietro")}
        </Button>
        <div className="flex min-w-0 flex-1 items-center gap-3">
          {teacherbot && mascot ? <BotCompanion name={teacherbot.name} appearance={mascot} working={isLoading}
            onVoice={teacherbot.enable_live_voice ? () => setVoiceOpen(true) : undefined}
            voiceDisabled={isLoading} inquiry={teacherbot.enable_inquiry} compact /> : avatar('md')}
          {!mascot && teacherbot?.enable_live_voice && <IconButton type="button" size="sm" tone="neutral" surface="solid"
            aria-label={tl('Avvia Voce live')} title={tl('Avvia Voce live')} disabled={isLoading} onClick={() => setVoiceOpen(true)}><Phone /></IconButton>}
          <div className="min-w-0">
            <h2 className="truncate font-semibold text-[var(--text-primary)]">{mode === 'test' ? 'Test: ' : ''}{teacherbot?.name}</h2>
            <p className="truncate text-xs text-[var(--text-secondary)]">{mode === 'test' ? tl("Prova il tuo teacherbot prima di pubblicarlo") : teacherbot?.synopsis || tl("Conversazione privata salvata nel tuo account")}</p>
          </div>
        </div>
        <Button variant="outline" onClick={handleReset} title={mode === 'chat' ? tl("Nuova chat con questo teacherbot") : undefined}>
          <RefreshCw className="h-4 w-4 mr-2" />
          {mode === 'chat' ? tl("Nuova chat") : tl("Ricomincia")}
        </Button>
      </header>

      {/* Chat Area */}
      <div className="flex flex-1 flex-col overflow-hidden rounded-[var(--card-radius)] bg-[var(--ds-surface-raised)] shadow-[var(--ds-shadow-1)]">
        {/* Messages */}
        <div className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto p-4">
          {messages.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
              <div className="mb-2">{avatar('md')}</div>
              <p className="font-medium text-[var(--text-primary)]">{mode === 'chat' ? teacherbot?.name : tl("Inizia a conversare con il tuo bot")}</p>
              <p className="max-w-md text-sm text-[var(--text-secondary)]">{mode === 'test' ? tl("Testa come risponde prima di pubblicarlo") : teacherbot?.description || teacherbot?.synopsis || tl("Il tuo assistente è pronto.")}</p>
            </div>
          ) : (
            messages.map((msg) => (
              <div key={msg.id} className={`flex gap-3 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                {msg.role === 'assistant' && avatar('sm')}
                <div className={`max-w-[75%] px-4 py-3 rounded-2xl ${
                  msg.role === 'user'
                    ? 'bg-[#181b1e] text-white rounded-tr-sm'
                    : 'bg-[var(--ds-well)] text-[var(--text-primary)] rounded-tl-sm'
                }`}>
                  {msg.role === 'assistant' ? (
                    <ReactMarkdown
                      remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]}
                      className="chat-markdown prose max-w-none prose-p:my-1"
                      components={markdownCodeComponents()}
                    >
                      {normalizeMathMarkdown(msg.content)}
                    </ReactMarkdown>
                  ) : (
                    <p className="whitespace-pre-wrap text-sm">{msg.content}</p>
                  )}
                  {msg.role === 'assistant' && (
                    <EnvironmentalImpactPill
                      className="mt-3"
                      provider={msg.provider}
                      model={msg.model}
                      tokenUsage={msg.token_usage_json}
                    />
                  )}
                </div>
              </div>
            ))
          )}
          {isLoading && (
            <div className="flex gap-3 justify-start">
              {avatar('sm')}
              <div className="rounded-2xl rounded-tl-sm bg-[var(--ds-well)] px-4 py-3">
                <Loader2 className="h-4 w-4 animate-spin text-[var(--text-secondary)]" />
              </div>
            </div>
          )}
          <div ref={messagesEndRef} />
        </div>

        {/* Input */}
        <div className="p-3">
          <div className="flex items-end gap-2">
            <textarea
              ref={composerRef}
              rows={1}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={(e) => {
                if (onHistoryKey(e)) return
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  handleSend()
                }
              }}
              placeholder={mode === 'test' ? tl("Scrivi un messaggio di test...") : tl("Scrivi a {0}…", teacherbot?.name || 'teacherbot')}
              className="ds-field flex-1 resize-none rounded-2xl px-4 py-2 text-sm leading-6"
              disabled={isLoading}
            />
            <Button
              onClick={handleSend}
              disabled={!inputText.trim() || isLoading}
              className="rounded-full bg-[#181b1e] hover:bg-[#0f1113]"
              aria-label={tl("Invia")}
            >
              <Send className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </div>

      {/* Info Panel */}
      {mode === 'test' && <div className="mt-4 p-4 bg-amber-50 border border-amber-200 rounded-xl">
        <p className="text-sm text-amber-800">
          <strong>{tl("Modalita Test:")}</strong> {tl("Questa chat e solo per testare il comportamento del tuo bot. Le conversazioni non vengono salvate e non generano report.")}
        </p>
      </div>}
    </div>
  )
}
