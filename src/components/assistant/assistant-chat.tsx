import {
  getToolApproval,
  getToolInput,
  getToolOutput,
  getToolPartState,
  useAgentChat,
} from '@cloudflare/ai-chat/react'
import { useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams, useRouterState } from '@tanstack/react-router'
import { getToolName, isToolUIPart } from 'ai'
import type { UIMessage } from 'ai'
import { useAgent } from 'agents/react'
import { ArrowUp, Check, Loader2, RotateCcw, Square, X } from 'lucide-react'
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent, PointerEvent, ReactNode, RefObject } from 'react'
import { ChannelBadge } from '@/components/content/channel-badge'
import { StatusBadge } from '@/components/content/status-badge'
import { LocalDateTime } from '@/components/local-date-time'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { analyticsKeys } from '@/lib/analytics.queries'
import {
  ASSISTANT_AGENT,
  ASSISTANT_BASE_PATH,
  ASSISTANT_TOOL_LABELS,
  ASSISTANT_WRITE_TOOLS,
  isAssistantToolName,
  readItemSummary,
} from '@/lib/assistant'
import type { AssistantContext, AssistantItemSummary, AssistantToolOutput } from '@/lib/assistant'
import { isChannel, isContentStatus } from '@/lib/content'
import { contentKeys } from '@/lib/content-cache'
import { useUiMode } from '@/lib/ui-mode'
import { cn } from '@/lib/utils'
import { AssistantApproval } from './assistant-approval'
import { ASSISTANT_CAT_STATUS_LABELS, AssistantCat } from './assistant-cat'
import type { AssistantCatMood } from './assistant-cat'

/** Derives the claymation cat's animation from the live chat and tool states. */
function deriveCatMood(
  messages: ReadonlyArray<UIMessage>,
  status: string,
  isStreaming: boolean,
  isRecovering: boolean,
): AssistantCatMood {
  const last = messages[messages.length - 1]
  if (last?.role === 'assistant') {
    const runningTool = last.parts.some((part) => {
      if (!isToolUIPart(part)) return false
      const state = getToolPartState(part)
      return state === 'loading' || state === 'streaming' || state === 'approved'
    })
    if (runningTool) return 'working'
  }
  if (isRecovering || status === 'submitted') return 'thinking'
  if (isStreaming) return 'writing'
  return 'idle'
}

export default function AssistantChat({
  fullScreen,
  onDragHeader,
  onResetRect,
  onClose,
  engineSwitcher,
}: {
  fullScreen: boolean
  onDragHeader: (event: PointerEvent<HTMLElement>) => void
  onResetRect: () => void
  onClose: () => void
  engineSwitcher?: ReactNode
}) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const context = useAssistantContext()
  // The latest context, for the request body (read when a message is sent).
  const contextRef = useRef(context)
  useEffect(() => {
    contextRef.current = context
  })

  const agent = useAgent({ agent: ASSISTANT_AGENT, basePath: ASSISTANT_BASE_PATH })
  const {
    messages,
    sendMessage,
    stop,
    clearHistory,
    addToolApprovalResponse,
    isStreaming,
    isRecovering,
    status,
    isToolContinuation,
    connectionError,
    error,
  } = useAgentChat({ agent, body: () => contextRef.current })

  // A stable approval callback, so messages that did not change don't re-render.
  const approvalRef = useRef(addToolApprovalResponse)
  useEffect(() => {
    approvalRef.current = addToolApprovalResponse
  })
  const onApproval = useCallback(
    (id: string, approved: boolean) => approvalRef.current({ id, approved }),
    [],
  )
  const onOpenItem = useCallback(() => {
    // Full screen, the item would open behind the panel.
    if (fullScreen) onClose()
  }, [fullScreen, onClose])

  // Content changed by a tool during this session: refresh what pages show.
  // Only calls seen while still running count, so the history loaded when the
  // panel opens refreshes nothing.
  const running = useRef(new Set<string>())
  const handled = useRef(new Set<string>())
  useEffect(() => {
    const lists = new Set<string>()
    for (const message of messages) {
      for (const part of message.parts) {
        if (!isToolUIPart(part)) continue
        const name = getToolName(part)
        if (!ASSISTANT_WRITE_TOOLS.has(name) || handled.current.has(part.toolCallId)) continue
        if (getToolPartState(part) !== 'complete') {
          running.current.add(part.toolCallId)
          continue
        }
        if (!running.current.has(part.toolCallId)) continue
        handled.current.add(part.toolCallId)
        const output = getToolOutput(part) as AssistantToolOutput | undefined
        if (!output?.ok) continue
        const input = getToolInput(part) as { id?: unknown } | undefined
        const id = typeof input?.id === 'string' ? input.id : readItemSummary(output.data)?.id
        lists.add(name)
        if (!id) continue
        if (name === 'delete_content_item') {
          if (contextRef.current.itemId === id) void navigate({ to: '/content' })
          queryClient.removeQueries({ queryKey: contentKeys.detail(id) })
        } else {
          void queryClient.invalidateQueries({ queryKey: contentKeys.detail(id) })
        }
      }
    }
    if (lists.size > 0) {
      void queryClient.invalidateQueries({ queryKey: contentKeys.lists() })
      void queryClient.invalidateQueries({ queryKey: analyticsKeys.all })
    }
  }, [messages, queryClient, navigate])

  // Follow the conversation while it grows, unless the person scrolled up to read.
  const scrollRef = useRef<HTMLDivElement>(null)
  const followRef = useRef(true)
  useEffect(() => {
    const element = scrollRef.current
    if (element && followRef.current) element.scrollTop = element.scrollHeight
  }, [messages])

  // Opened with the keyboard or a click, the composer is ready to type in. On
  // a phone that would throw up the keyboard over the suggestions: not there.
  const inputRef = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (!fullScreen) inputRef.current?.focus()
  }, [fullScreen])

  const busy = isStreaming || isRecovering || status === 'submitted'
  const waiting = status === 'submitted' && !isToolContinuation
  const canSend = !busy && !connectionError
  const mood = deriveCatMood(messages, status, isStreaming, isRecovering)
  const moodLabel = isRecovering ? 'Retomando…' : (ASSISTANT_CAT_STATUS_LABELS[mood] ?? null)

  async function send(text: string): Promise<boolean> {
    const trimmed = text.trim()
    if (!trimmed || !canSend) return false
    followRef.current = true
    try {
      await sendMessage({ text: trimmed })
      return true
    } catch {
      return false
    }
  }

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
          {moodLabel ? (
            <span className="text-muted-foreground truncate text-xs">{moodLabel}</span>
          ) : null}
        </div>
        <div className="flex items-center gap-1">
          {engineSwitcher}
          {messages.length > 0 ? (
            <NewConversation disabled={busy} onConfirm={() => clearHistory()} />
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
        {messages.length === 0 ? (
          <EmptyState itemOpen={context.itemId !== undefined} onPick={(text) => void send(text)} />
        ) : (
          <ol className="flex flex-col gap-4">
            {messages.map((message) => (
              <li key={message.id}>
                <Message message={message} onApproval={onApproval} onOpenItem={onOpenItem} />
              </li>
            ))}
            {waiting || isRecovering ? (
              <li className="text-muted-foreground flex items-center gap-2 text-sm">
                <Loader2 className="size-3.5 animate-spin" />
                {isRecovering ? 'Retomando a resposta…' : 'Pensando…'}
              </li>
            ) : null}
          </ol>
        )}
        {connectionError || error ? (
          <p role="alert" className="text-destructive mt-4 text-sm">
            {connectionError
              ? 'Sem conexão com o assistente. Tentando de novo…'
              : 'Algo deu errado nesta resposta. Tente de novo.'}
          </p>
        ) : null}
      </div>
      {/* For screen readers: the state of the answer, not every streamed word. */}
      <p role="status" className="sr-only">
        {busy ? 'O assistente está respondendo.' : ''}
      </p>

      <Composer
        inputRef={inputRef}
        busy={busy}
        canSend={canSend}
        onSend={send}
        onStop={() => stop()}
      />
    </div>
  )
}

/**
 * The message box. Its draft is its own state, so typing re-renders only it,
 * not the conversation.
 */
function Composer({
  inputRef,
  busy,
  canSend,
  onSend,
  onStop,
}: {
  inputRef: RefObject<HTMLTextAreaElement | null>
  busy: boolean
  canSend: boolean
  onSend: (text: string) => Promise<boolean>
  onStop: () => void
}) {
  const [draft, setDraft] = useState('')
  // Clay fields size their slab (classic ones size the textarea itself).
  const fun = useUiMode() === 'fun'

  function submit() {
    const text = draft
    if (!text.trim() || !canSend) return
    setDraft('')
    void onSend(text).then((sent) => {
      // Not sent: give the text back instead of losing it.
      if (!sent) setDraft((current) => current || text)
    })
  }

  return (
    <form
      className="flex shrink-0 items-end gap-2 p-3"
      onSubmit={(event: FormEvent) => {
        event.preventDefault()
        submit()
      }}
    >
      <Textarea
        ref={inputRef}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            submit()
          }
        }}
        placeholder="Peça um post, um plano, uma revisão…"
        aria-label="Mensagem para o assistente"
        rows={1}
        className={fun ? 'flex-1' : 'max-h-40 min-h-10 resize-none'}
      />
      {busy ? (
        <Button type="button" size="icon" variant="outline" onClick={onStop} aria-label="Parar">
          <Square />
        </Button>
      ) : (
        <Button type="submit" size="icon" disabled={!draft.trim() || !canSend} aria-label="Enviar">
          <ArrowUp />
        </Button>
      )}
    </form>
  )
}

function NewConversation({ disabled, onConfirm }: { disabled: boolean; onConfirm: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button variant="ghost" size="sm" disabled={disabled} onClick={() => setOpen(true)}>
        <RotateCcw />
        Nova conversa
      </Button>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Começar uma conversa nova?</DialogTitle>
          <DialogDescription>
            A conversa atual será apagada. Os conteúdos criados ou alterados nela continuam como
            estão.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost">Cancelar</Button>
          </DialogClose>
          <Button
            onClick={() => {
              onConfirm()
              setOpen(false)
            }}
          >
            Começar de novo
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Where the person is: sent with each message so "esse post" resolves. */
function useAssistantContext(): AssistantContext {
  const path = useRouterState({ select: (state) => state.location.pathname })
  const params = useParams({ strict: false }) as { itemId?: string }
  // The panel renders only in the browser (it opens after hydration).
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  return { timeZone, path, itemId: params.itemId }
}

function EmptyState({ itemOpen, onPick }: { itemOpen: boolean; onPick: (text: string) => void }) {
  const suggestions = itemOpen
    ? [
        'Revisa o texto deste post',
        'Adapta este post para os outros canais',
        'Sugere três ganchos para este post',
      ]
    : [
        'O que está atrasado esta semana?',
        'Planeja os posts da próxima semana',
        'Como foram os últimos 30 dias?',
      ]
  return (
    <div className="flex flex-col gap-4 py-4">
      <p className="text-muted-foreground text-sm">
        Escreve, planeja e organiza os conteúdos deste workspace. Mudanças em algo que já existe
        esperam o seu “Aplicar”.
      </p>
      <ul className="flex flex-col gap-1.5">
        {suggestions.map((text) => (
          <li key={text}>
            <button
              type="button"
              onClick={() => onPick(text)}
              className="bg-muted hover:bg-[color-mix(in_oklab,var(--muted),var(--foreground)_6%)] focus-visible:ring-ring/60 w-full rounded-lg px-3 py-2 text-left text-sm outline-none transition-colors focus-visible:ring-3"
            >
              {text}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

const Message = memo(function Message({
  message,
  onApproval,
  onOpenItem,
}: {
  message: UIMessage
  onApproval: (id: string, approved: boolean) => void
  onOpenItem: () => void
}) {
  if (message.role === 'user') {
    const text = message.parts
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join('')
    return (
      <p className="bg-muted ml-auto w-fit max-w-[85%] rounded-lg px-3 py-2 text-sm whitespace-pre-wrap">
        {text}
      </p>
    )
  }
  return (
    <div className="flex flex-col gap-2">
      {message.parts.map((part, index) => {
        if (part.type === 'text') {
          return part.text.trim() ? (
            <p key={index} className="text-sm leading-relaxed whitespace-pre-wrap">
              {part.text.trim()}
            </p>
          ) : null
        }
        if (isToolUIPart(part)) {
          return (
            <ToolActivity
              key={part.toolCallId}
              part={part}
              onApproval={onApproval}
              onOpenItem={onOpenItem}
            />
          )
        }
        return null
      })}
    </div>
  )
})

type ToolPart = Parameters<typeof getToolPartState>[0]

function ToolActivity({
  part,
  onApproval,
  onOpenItem,
}: {
  part: ToolPart & { toolCallId: string }
  onApproval: (id: string, approved: boolean) => void
  onOpenItem: () => void
}) {
  const name = isToolUIPart(part) ? getToolName(part) : ''
  if (!isAssistantToolName(name)) return null
  const state = getToolPartState(part)
  const labels = ASSISTANT_TOOL_LABELS[name]

  if (state === 'waiting-approval') {
    const approval = getToolApproval(part)
    const input = getToolInput(part)
    if (!approval || typeof input !== 'object' || input === null) return null
    return (
      <AssistantApproval
        toolName={name}
        input={input as Record<string, unknown>}
        onRespond={(approved) => onApproval(approval.id, approved)}
      />
    )
  }
  if (state === 'denied') {
    return <ActivityLine icon={<X />}>Descartado</ActivityLine>
  }
  if (state === 'loading' || state === 'streaming' || state === 'approved') {
    return (
      <ActivityLine icon={<Loader2 className="animate-spin" />}>{labels.running}…</ActivityLine>
    )
  }
  if (state === 'error') {
    return <ActivityLine icon={<X />}>Não deu certo</ActivityLine>
  }

  const output = getToolOutput(part) as AssistantToolOutput | undefined
  if (!output?.ok) {
    return <ActivityLine icon={<X />}>Não deu certo</ActivityLine>
  }
  const item =
    ASSISTANT_WRITE_TOOLS.has(name) && name !== 'delete_content_item'
      ? readItemSummary(output.data)
      : null
  if (item) return <ItemChange verb={labels.done} item={item} onOpen={onOpenItem} />
  return <ActivityLine icon={<Check />}>{labels.done}</ActivityLine>
}

function ActivityLine({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <p className="text-muted-foreground flex items-center gap-1.5 text-xs [&_svg]:size-3.5">
      {icon}
      {children}
    </p>
  )
}

/** A created or changed item: what happened, and a link to it. */
function ItemChange({
  verb,
  item,
  onOpen,
}: {
  verb: string
  item: AssistantItemSummary
  onOpen: () => void
}) {
  return (
    <div className="flex flex-col gap-1">
      <ActivityLine icon={<Check />}>{verb}</ActivityLine>
      <Link
        to="/content/$itemId"
        params={{ itemId: item.id }}
        onClick={onOpen}
        className="bg-muted hover:bg-[color-mix(in_oklab,var(--muted),var(--foreground)_6%)] focus-visible:ring-ring/60 flex flex-col gap-2 rounded-lg p-3 text-sm outline-none transition-colors focus-visible:ring-3"
      >
        <span className="line-clamp-2 font-medium">{item.title}</span>
        <span className="flex flex-wrap items-center gap-1.5">
          {isChannel(item.channel) ? <ChannelBadge channel={item.channel} /> : null}
          {isContentStatus(item.status) ? <StatusBadge status={item.status} /> : null}
          {item.scheduledAt ? (
            <span className="text-muted-foreground text-xs">
              <LocalDateTime value={new Date(item.scheduledAt)} />
            </span>
          ) : null}
        </span>
      </Link>
    </div>
  )
}
