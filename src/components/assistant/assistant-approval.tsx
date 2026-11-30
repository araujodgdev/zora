import { useQuery } from '@tanstack/react-query'
import { ArrowRight } from 'lucide-react'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { ChannelBadge } from '@/components/content/channel-badge'
import { StatusBadge } from '@/components/content/status-badge'
import { LocalDateTime } from '@/components/local-date-time'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import type { AssistantToolName } from '@/lib/assistant'
import { FORMAT_LABELS, isChannel, isContentFormat, isContentStatus } from '@/lib/content'
import { contentItemQueryOptions, teamMembersQueryOptions } from '@/lib/content.queries'

const QUESTIONS: Partial<Record<AssistantToolName, string>> = {
  update_content_item: 'Alterar este conteúdo?',
  reschedule_content_item: 'Mudar a data?',
  change_content_item_status: 'Mudar o status?',
  delete_content_item: 'Apagar este conteúdo e as mídias dele?',
}

const FIELD_LABELS: Record<string, string> = {
  title: 'Título',
  body: 'Texto',
  channel: 'Canal',
  format: 'Formato',
  status: 'Status',
  scheduledAt: 'Data',
  publishedAt: 'Publicado em',
  publishedUrl: 'Link publicado',
  notes: 'Notas',
  assetLinks: 'Links de arquivos',
  assigneeId: 'Responsável',
}

/** Fields whose value is a badge: the old one is dimmed, not struck through. */
const BADGE_FIELDS = new Set(['status', 'channel'])

/**
 * A change the assistant proposes and waits on (`toolApproval`): what it
 * will do to which item, the current value next to the new one, and
 * "Aplicar" / "Descartar". The buttons wait for the item, so nobody approves
 * a change to something they cannot see.
 */
export function AssistantApproval({
  toolName,
  input,
  onRespond,
}: {
  toolName: AssistantToolName
  input: Record<string, unknown>
  onRespond: (approved: boolean) => void
}) {
  const [answered, setAnswered] = useState(false)
  const creating = toolName === 'create_content_item'
  const itemId = creating ? null : asString(input.id)
  const itemQuery = useQuery({
    ...contentItemQueryOptions(itemId ?? ''),
    enabled: itemId !== null,
    retry: false,
  })
  const membersQuery = useQuery(teamMembersQueryOptions())
  const memberName = (id: unknown) => {
    if (id === null) return 'Ninguém'
    const member = membersQuery.data?.find((candidate) => candidate.id === id)
    return member?.name ?? (membersQuery.isSuccess ? 'Alguém da equipe' : '…')
  }

  const item = itemQuery.data
  const gone = !creating && itemQuery.isError
  const loading = !creating && itemQuery.isPending
  const destructive = toolName === 'delete_content_item'
  const fields = Object.keys(input).filter((key) => key !== 'id' && key in FIELD_LABELS)
  const question = creating
    ? input.status === 'published'
      ? 'Criar já como publicado?'
      : 'Criar já agendado?'
    : (QUESTIONS[toolName] ?? 'Aplicar esta ação?')
  const title = creating ? asString(input.title) : item?.title

  function respond(approved: boolean) {
    if (answered) return
    setAnswered(true)
    onRespond(approved)
  }

  if (gone) {
    return (
      <div className="bg-muted flex flex-col gap-3 rounded-lg p-3 text-sm">
        <p>Este conteúdo não existe mais.</p>
        <div>
          <Button size="sm" variant="ghost" disabled={answered} onClick={() => respond(false)}>
            Descartar
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="bg-muted flex flex-col gap-3 rounded-lg p-3 text-sm">
      <div className="flex flex-col gap-1">
        <p className="font-medium">{question}</p>
        {loading ? (
          <Skeleton className="h-4 w-2/3" />
        ) : title ? (
          <p className="text-muted-foreground line-clamp-2">“{title}”</p>
        ) : null}
        {destructive && item ? (
          <span className="flex flex-wrap items-center gap-1.5 pt-1">
            <ChannelBadge channel={item.channel} />
            <StatusBadge status={item.status} />
            {item.scheduledAt ? (
              <span className="text-muted-foreground text-xs">
                <LocalDateTime value={item.scheduledAt} />
              </span>
            ) : null}
          </span>
        ) : null}
      </div>
      {destructive || loading ? null : (
        <dl className="flex flex-col gap-2.5">
          {fields.map((key) => (
            <div key={key} className="flex flex-col gap-1">
              <dt className="text-muted-foreground text-xs">{FIELD_LABELS[key]}</dt>
              <dd>
                <FieldChange
                  field={key}
                  before={item ? (item as Record<string, unknown>)[key] : undefined}
                  after={input[key]}
                  showBefore={item !== undefined}
                  memberName={memberName}
                />
              </dd>
            </div>
          ))}
        </dl>
      )}
      <div className="flex gap-2">
        <Button
          size="sm"
          variant={destructive ? 'destructive' : 'default'}
          disabled={answered || loading}
          onClick={() => respond(true)}
        >
          {destructive ? 'Apagar' : 'Aplicar'}
        </Button>
        <Button size="sm" variant="ghost" disabled={answered} onClick={() => respond(false)}>
          Descartar
        </Button>
      </div>
    </div>
  )
}

function FieldChange({
  field,
  before,
  after,
  showBefore,
  memberName,
}: {
  field: string
  before: unknown
  after: unknown
  showBefore: boolean
  memberName: (id: unknown) => string
}) {
  // Long text: only the new version, readable, in a scrolling box.
  if (field === 'body' || field === 'notes') {
    return (
      <p className="bg-background max-h-48 overflow-y-auto rounded-md p-2.5 whitespace-pre-wrap">
        {asString(after) || <span className="text-muted-foreground">(vazio)</span>}
      </p>
    )
  }
  const render = (value: unknown): ReactNode => {
    switch (field) {
      case 'status':
        return isContentStatus(value) ? <StatusBadge status={value} /> : '—'
      case 'channel':
        return isChannel(value) ? <ChannelBadge channel={value} /> : '—'
      case 'format':
        return isContentFormat(value) ? FORMAT_LABELS[value] : '—'
      case 'scheduledAt':
      case 'publishedAt': {
        const date = dateOf(value)
        return date ? <LocalDateTime value={date} /> : 'Sem data'
      }
      case 'assigneeId':
        return memberName(value ?? null)
      case 'assetLinks':
        return Array.isArray(value) && value.length > 0 ? value.join(', ') : 'Nenhum'
      default:
        return asString(value) || '—'
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2 break-words">
      {showBefore ? (
        <>
          <span
            className={
              BADGE_FIELDS.has(field)
                ? 'opacity-50'
                : 'text-muted-foreground line-through decoration-1'
            }
          >
            <span className="sr-only">Antes: </span>
            {render(before)}
          </span>
          <ArrowRight className="text-muted-foreground size-3.5 shrink-0" aria-hidden="true" />
        </>
      ) : null}
      <span>
        {showBefore ? <span className="sr-only">Depois: </span> : null}
        {render(after)}
      </span>
    </div>
  )
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function dateOf(value: unknown): Date | null {
  if (value instanceof Date) return value
  if (typeof value !== 'string') return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}
