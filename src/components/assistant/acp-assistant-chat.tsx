import { useQueryClient } from '@tanstack/react-query'
import { useParams, useRouterState } from '@tanstack/react-router'
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Loader2,
  LogIn,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Square,
  Terminal,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent, PointerEvent, ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { analyticsKeys } from '@/lib/analytics.queries'
import { contentKeys } from '@/lib/content-cache'
import {
  AGY_INSTALL_URL,
  authenticateAcp,
  cancelAcpTurn,
  connectAcp,
  newAcpSession,
  respondAcpPermission,
  sendAcpPrompt,
  subscribeAcpEvents,
} from '@/lib/desktop-acp'
import type { AcpAgentInfo, AcpAuthMethod, AcpPermissionRequest } from '@/lib/desktop-acp'
import { openExternalUrl } from '@/lib/desktop-bridge'
import { cn } from '@/lib/utils'
import { ASSISTANT_CAT_STATUS_LABELS, AssistantCat } from './assistant-cat'
import type { AssistantCatMood } from './assistant-cat'

type ToolCallEntry = {
  toolCallId: string
  title: string
  status: string
}

type AcpChatMessage = {
  id: string
  role: 'user' | 'assistant'
  text: string
  thought?: string
  toolCalls: Array<ToolCallEntry>
}

type ConnectionPhase = 'connecting' | 'not_installed' | 'auth_required' | 'authenticating' | 'ready' | 'error'

const SUGGESTIONS = [
  'O que temos agendado para esta semana no Zora?',
  'Sugira 3 ideias de post para o próximo lançamento',
  'Revise o rascunho do item que estou vendo agora',
]

function nextMessageId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

function errorText(error: unknown, fallback: string): string {
  if (typeof error === 'string' && error.trim().length > 0) return error
  if (error instanceof Error && error.message.trim().length > 0) return error.message
  return fallback
}

function deriveAcpMood(
  phase: ConnectionPhase,
  busy: boolean,
  messages: ReadonlyArray<AcpChatMessage>,
): AssistantCatMood {
  if (phase === 'connecting' || phase === 'authenticating') return 'thinking'
  if (!busy) return 'idle'
  const last = messages[messages.length - 1]
  if (last?.role === 'assistant') {
    const runningTool = last.toolCalls.some(
      (tc) => tc.status !== 'completed' && tc.status !== 'failed' && tc.status !== 'cancelled',
    )
    if (runningTool) return 'working'
    if (last.text.length > 0) return 'writing'
  }
  return 'thinking'
}

export default function AcpAssistantChat({
  workspaceName,
  fullScreen,
  onDragHeader,
  onResetRect,
  onClose,
  engineSwitcher,
}: {
  workspaceName: string
  fullScreen: boolean
  onDragHeader: (event: PointerEvent<HTMLElement>) => void
  onResetRect: () => void
  onClose: () => void
  engineSwitcher?: ReactNode
}) {
  const queryClient = useQueryClient()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const params = useParams({ strict: false }) as { itemId?: string }

  const [phase, setPhase] = useState<ConnectionPhase>('connecting')
  const [agentInfo, setAgentInfo] = useState<AcpAgentInfo | null>(null)
  const [authMethods, setAuthMethods] = useState<Array<AcpAuthMethod>>([])
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const [messages, setMessages] = useState<Array<AcpChatMessage>>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [pendingPermission, setPendingPermission] = useState<AcpPermissionRequest | null>(null)

  const hadToolsInTurnRef = useRef(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const followRef = useRef(true)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const applyConnectResult = useCallback(
    (result: Awaited<ReturnType<typeof connectAcp>>) => {
      setAgentInfo(result.agentInfo)
      setAuthMethods(result.authMethods)
      if (result.status === 'not_installed') {
        setPhase('not_installed')
      } else if (result.status === 'auth_required') {
        setPhase('auth_required')
      } else {
        setPhase('ready')
      }
    },
    [],
  )

  const runConnect = useCallback(async () => {
    setPhase('connecting')
    setErrorMessage(null)
    try {
      applyConnectResult(await connectAcp())
    } catch (error) {
      setErrorMessage(errorText(error, 'Não foi possível iniciar o Antigravity ACP.'))
      setPhase('error')
    }
  }, [applyConnectResult])

  useEffect(() => {
    let cancelled = false
    void connectAcp()
      .then((result) => {
        if (!cancelled) applyConnectResult(result)
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setErrorMessage(errorText(error, 'Não foi possível iniciar o Antigravity ACP.'))
          setPhase('error')
        }
      })
    return () => {
      cancelled = true
    }
  }, [applyConnectResult])

  useEffect(() => {
    return subscribeAcpEvents((event) => {
      if (event.type === 'session_update') {
        const { update } = event
        setMessages((current) => {
          const next = [...current]
          let last = next[next.length - 1]
          if (!last || last.role !== 'assistant') {
            last = { id: nextMessageId(), role: 'assistant', text: '', toolCalls: [] }
            next.push(last)
          } else {
            last = { ...last, toolCalls: [...last.toolCalls] }
            next[next.length - 1] = last
          }

          if (update.kind === 'message_chunk') {
            last.text += update.text
          } else if (update.kind === 'thought_chunk') {
            last.thought = (last.thought ?? '') + update.text
          } else if (update.kind === 'tool_call') {
            hadToolsInTurnRef.current = true
            const existing = last.toolCalls.findIndex((tc) => tc.toolCallId === update.toolCallId)
            const entry: ToolCallEntry = {
              toolCallId: update.toolCallId,
              title: update.title,
              status: update.status,
            }
            if (existing >= 0) {
              last.toolCalls[existing] = entry
            } else {
              last.toolCalls.push(entry)
            }
          } else {
            const existing = last.toolCalls.findIndex((tc) => tc.toolCallId === update.toolCallId)
            if (existing >= 0) {
              const prev = last.toolCalls[existing]!
              last.toolCalls[existing] = {
                ...prev,
                title: update.title ?? prev.title,
                status: update.status ?? prev.status,
              }
            }
          }
          return next
        })
        return
      }

      if (event.type === 'permission_request') {
        setPendingPermission(event.request)
        return
      }

      if (event.type === 'turn_complete') {
        setBusy(false)
        setPendingPermission(null)
        if (hadToolsInTurnRef.current) {
          hadToolsInTurnRef.current = false
          void queryClient.invalidateQueries({ queryKey: contentKeys.all })
          void queryClient.invalidateQueries({ queryKey: analyticsKeys.all })
        }
        return
      }

      if (event.type === 'turn_error') {
        setBusy(false)
        setPendingPermission(null)
        if (event.code === -32000) {
          setPhase('auth_required')
        } else {
          setErrorMessage(event.message)
        }
        return
      }

      // Subprocess exited unexpectedly.
      setBusy(false)
      setPendingPermission(null)
      setPhase((prev) => (prev === 'ready' ? 'error' : prev))
      setErrorMessage('O processo do Antigravity ACP foi encerrado. Clique em reconectar.')
    })
  }, [queryClient])

  useEffect(() => {
    const element = scrollRef.current
    if (element && followRef.current) element.scrollTop = element.scrollHeight
  }, [messages, pendingPermission])

  useEffect(() => {
    if (phase === 'ready' && !fullScreen) {
      inputRef.current?.focus()
    }
  }, [phase, fullScreen])

  async function handleAuthenticate(methodId: string) {
    setPhase('authenticating')
    setErrorMessage(null)
    try {
      const result = await authenticateAcp(methodId)
      setAgentInfo(result.agentInfo)
      setAuthMethods(result.authMethods)
      if (result.status === 'ready') {
        setPhase('ready')
      } else {
        setPhase('auth_required')
      }
    } catch (error) {
      setErrorMessage(errorText(error, 'Não foi possível concluir o login com o Google.'))
      setPhase('auth_required')
    }
  }

  async function handleNewConversation() {
    if (busy) return
    setErrorMessage(null)
    try {
      const result = await newAcpSession()
      if (result.status === 'ready') {
        setMessages([])
        setPendingPermission(null)
      } else if (result.status === 'auth_required') {
        setPhase('auth_required')
      }
    } catch (error) {
      setErrorMessage(errorText(error, 'Não foi possível iniciar uma nova conversa.'))
    }
  }

  async function send(rawText: string) {
    const trimmed = rawText.trim()
    if (!trimmed || busy || phase !== 'ready') return

    followRef.current = true
    hadToolsInTurnRef.current = false
    setErrorMessage(null)
    setInput('')
    setBusy(true)

    // Prepend lightweight Zora page context on the first turn of a session.
    const promptToSend =
      messages.length === 0
        ? `[Contexto do Zora Desktop: workspace "${workspaceName}", rota "${pathname}"${params.itemId ? `, item aberto "${params.itemId}"` : ''}]\n\n${trimmed}`
        : trimmed

    setMessages((current) => [
      ...current,
      { id: nextMessageId(), role: 'user', text: trimmed, toolCalls: [] },
      { id: nextMessageId(), role: 'assistant', text: '', toolCalls: [] },
    ])

    try {
      await sendAcpPrompt(promptToSend)
    } catch (error) {
      setBusy(false)
      setErrorMessage(errorText(error, 'Não foi possível enviar a mensagem ao Antigravity.'))
    }
  }

  async function handlePermissionDecision(optionId: string | null) {
    if (!pendingPermission) return
    const req = pendingPermission
    setPendingPermission(null)
    try {
      await respondAcpPermission(req.requestId, optionId)
    } catch (error) {
      setErrorMessage(errorText(error, 'Não foi possível responder à permissão.'))
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    void send(input)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      void send(input)
    }
  }

  const mood = deriveAcpMood(phase, busy, messages)
  const moodLabel =
    phase === 'connecting'
      ? 'Conectando ao Antigravity…'
      : phase === 'authenticating'
        ? 'Aguardando login no navegador…'
        : (ASSISTANT_CAT_STATUS_LABELS[mood] ?? null)

  const hasBusinessAuth = authMethods.some((m) => m.id === 'oauth-business')

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header
        onPointerDown={onDragHeader}
        onDoubleClick={onResetRect}
        title={fullScreen ? undefined : 'Arraste para mover · clique duplo para restaurar'}
        className={cn(
          'group/header relative flex h-14 shrink-0 items-center justify-between gap-2 px-4',
          !fullScreen && 'zora-drag-handle touch-none select-none',
        )}
      >
        {!fullScreen ? (
          <span
            aria-hidden="true"
            className="bg-foreground/20 group-hover/header:bg-foreground/35 pointer-events-none absolute top-2 left-1/2 h-1 w-9 -translate-x-1/2 rounded-full transition-colors"
          />
        ) : null}
        <div className="flex min-w-0 items-center gap-2.5">
          <AssistantCat mood={mood} className="h-10" />
          <div className="flex min-w-0 flex-col">
            <span className="truncate text-xs font-medium">
              Antigravity{agentInfo?.version ? ` · v${agentInfo.version}` : ''}
            </span>
            {moodLabel ? (
              <span className="text-muted-foreground truncate text-[11px]">{moodLabel}</span>
            ) : null}
          </div>
        </div>
        <div className="flex items-center gap-1">
          {engineSwitcher}
          {phase === 'ready' && messages.length > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={busy}
              onClick={() => void handleNewConversation()}
              title="Nova conversa"
              aria-label="Nova conversa"
            >
              <RotateCcw />
            </Button>
          ) : null}
          <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Fechar assistente">
            <X />
          </Button>
        </div>
      </header>

      <div
        ref={scrollRef}
        onScroll={(event) => {
          const element = event.currentTarget
          followRef.current =
            element.scrollHeight - element.scrollTop - element.clientHeight < 80
        }}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-2"
      >
        {phase === 'connecting' ? (
          <div className="text-muted-foreground flex h-full flex-col items-center justify-center gap-2 text-sm">
            <Loader2 className="size-5 animate-spin" />
            <span>Iniciando Antigravity ACP…</span>
          </div>
        ) : phase === 'not_installed' ? (
          <div className="flex h-full flex-col items-center justify-center gap-4 px-2 text-center">
            <div className="bg-muted flex size-11 items-center justify-center rounded-xl">
              <Terminal className="text-muted-foreground size-5" />
            </div>
            <div className="space-y-1.5">
              <p className="text-sm font-medium">Antigravity CLI não encontrado</p>
              <p className="text-muted-foreground text-xs leading-relaxed">
                Instale o <code className="text-foreground">agy</code> neste computador para usar
                sua própria conta Google sem custos extras de API.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button
                type="button"
                size="sm"
                onClick={() => void openExternalUrl(AGY_INSTALL_URL)}
              >
                <ExternalLink data-icon="inline-start" />
                Instalar agy CLI
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => void runConnect()}>
                <RefreshCw data-icon="inline-start" />
                Verificar novamente
              </Button>
            </div>
          </div>
        ) : phase === 'auth_required' || phase === 'authenticating' ? (
          <div className="flex h-full flex-col items-center justify-center gap-4 px-2 text-center">
            <div className="space-y-1.5">
              <p className="text-sm font-medium">Conecte sua conta Google</p>
              <p className="text-muted-foreground text-xs leading-relaxed">
                O login acontece direto no navegador pelo Antigravity oficial. Suas credenciais
                ficam apenas neste computador.
              </p>
            </div>
            {errorMessage ? (
              <p className="text-destructive text-xs leading-relaxed">{errorMessage}</p>
            ) : null}
            <div className="flex flex-col items-center gap-2">
              <Button
                type="button"
                size="sm"
                disabled={phase === 'authenticating'}
                onClick={() => void handleAuthenticate('oauth-personal')}
              >
                {phase === 'authenticating' ? (
                  <Loader2 className="animate-spin" data-icon="inline-start" />
                ) : (
                  <LogIn data-icon="inline-start" />
                )}
                {phase === 'authenticating' ? 'Aguardando login…' : 'Entrar com Google'}
              </Button>
              {hasBusinessAuth ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={phase === 'authenticating'}
                  onClick={() => void handleAuthenticate('oauth-business')}
                >
                  Usar conta Gemini Enterprise
                </Button>
              ) : null}
            </div>
          </div>
        ) : phase === 'error' ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-2 text-center">
            <p className="text-destructive text-xs leading-relaxed">
              {errorMessage ?? 'Não foi possível conectar ao Antigravity ACP.'}
            </p>
            <Button type="button" size="sm" variant="outline" onClick={() => void runConnect()}>
              <RefreshCw data-icon="inline-start" />
              Reconectar
            </Button>
          </div>
        ) : messages.length === 0 ? (
          <div className="flex h-full flex-col justify-end gap-3 pb-2">
            <p className="text-muted-foreground text-xs leading-relaxed">
              Antigravity conectado via ACP local. Pergunte sobre o plano de lançamento ou peça para
              criar e atualizar conteúdos no Zora.
            </p>
            <div className="flex flex-col gap-1.5">
              {SUGGESTIONS.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  onClick={() => void send(suggestion)}
                  className="bg-muted/70 hover:bg-muted text-foreground rounded-xl px-3 py-2 text-left text-xs transition-colors"
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <ol className="flex flex-col gap-4">
            {messages.map((message) => (
              <li key={message.id}>
                <AcpMessageBubble message={message} />
              </li>
            ))}
            {pendingPermission ? (
              <li>
                <PermissionCard
                  request={pendingPermission}
                  onSelect={(optionId) => void handlePermissionDecision(optionId)}
                />
              </li>
            ) : null}
          </ol>
        )}
      </div>

      {phase === 'ready' ? (
        <form onSubmit={handleSubmit} className="shrink-0 p-3 pt-2">
          {errorMessage ? (
            <p className="text-destructive mb-2 px-1 text-xs">{errorMessage}</p>
          ) : null}
          <div className="bg-muted/70 focus-within:ring-ring/50 flex items-end gap-2 rounded-2xl p-2 pl-3 focus-within:ring-2">
            <Textarea
              ref={inputRef}
              rows={1}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Pergunte ao Antigravity…"
              disabled={busy}
              className="max-h-32 min-h-8 resize-none border-0 bg-transparent px-0 py-1 text-sm shadow-none focus-visible:ring-0"
            />
            {busy ? (
              <Button
                type="button"
                size="icon-sm"
                variant="secondary"
                onClick={() => void cancelAcpTurn()}
                aria-label="Interromper resposta"
                title="Interromper"
              >
                <Square className="size-3.5 fill-current" />
              </Button>
            ) : (
              <Button
                type="submit"
                size="icon-sm"
                disabled={input.trim().length === 0}
                aria-label="Enviar mensagem"
              >
                <ArrowUp />
              </Button>
            )}
          </div>
        </form>
      ) : null}
    </div>
  )
}

function AcpMessageBubble({ message }: { message: AcpChatMessage }) {
  const [thoughtOpen, setThoughtOpen] = useState(false)

  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="bg-primary text-primary-foreground max-w-[85%] rounded-2xl rounded-br-sm px-3.5 py-2 text-sm whitespace-pre-wrap">
          {message.text}
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2">
      {message.thought ? (
        <button
          type="button"
          onClick={() => setThoughtOpen((open) => !open)}
          className="text-muted-foreground hover:text-foreground flex items-center gap-1 self-start text-[11px]"
        >
          {thoughtOpen ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
          <span>Raciocínio</span>
        </button>
      ) : null}
      {thoughtOpen && message.thought ? (
        <div className="bg-muted/50 text-muted-foreground rounded-xl px-3 py-2 text-xs whitespace-pre-wrap">
          {message.thought}
        </div>
      ) : null}
      {message.toolCalls.length > 0 ? (
        <div className="flex flex-col gap-1">
          {message.toolCalls.map((tc) => {
            const done = tc.status === 'completed'
            return (
              <div
                key={tc.toolCallId}
                className="bg-muted/60 text-muted-foreground flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs"
              >
                {done ? (
                  <Check className="text-brand size-3.5 shrink-0" />
                ) : (
                  <Loader2 className="size-3.5 shrink-0 animate-spin" />
                )}
                <span className="truncate">{tc.title}</span>
              </div>
            )
          })}
        </div>
      ) : null}
      {message.text ? (
        <div className="text-foreground text-sm leading-relaxed whitespace-pre-wrap">
          {message.text}
        </div>
      ) : message.toolCalls.length === 0 ? (
        <div className="text-muted-foreground flex items-center gap-1.5 text-xs">
          <Loader2 className="size-3.5 animate-spin" />
          <span>Pensando…</span>
        </div>
      ) : null}
    </div>
  )
}

function PermissionCard({
  request,
  onSelect,
}: {
  request: AcpPermissionRequest
  onSelect: (optionId: string | null) => void
}) {
  return (
    <div className="bg-muted border-border/80 flex flex-col gap-2.5 rounded-xl border p-3 text-xs">
      <div className="flex items-start gap-2">
        <ShieldAlert className="text-brand mt-0.5 size-4 shrink-0" />
        <div className="min-w-0 space-y-1">
          <p className="text-foreground font-medium">{request.title}</p>
          {request.description ? (
            <p className="text-muted-foreground break-words">{request.description}</p>
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {request.options.length > 0 ? (
          request.options.map((option) => {
            const isAllow = option.kind?.startsWith('allow')
            return (
              <Button
                key={option.optionId}
                type="button"
                size="xs"
                variant={isAllow ? 'default' : 'outline'}
                onClick={() => onSelect(option.optionId)}
              >
                {option.name}
              </Button>
            )
          })
        ) : (
          <Button type="button" size="xs" variant="outline" onClick={() => onSelect(null)}>
            Cancelar
          </Button>
        )}
      </div>
    </div>
  )
}
