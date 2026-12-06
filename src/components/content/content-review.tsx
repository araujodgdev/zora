import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { Link, getRouteApi } from '@tanstack/react-router'
import { Check, MessageSquare, Send, ShieldCheck, Trash2, Undo2, X } from 'lucide-react'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { toast } from 'sonner'
import { LocalDateTime } from '@/components/local-date-time'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { teamMembersQueryOptions } from '@/lib/content.queries'
import {
  APPROVAL_STATUS_LABELS,
  COMMENT_MAX_LENGTH,
  REVIEW_ENTRY_ACTIONS,
  canCancelApproval,
  canDecideApproval,
} from '@/lib/content-review'
import type { ContentApproval, ContentComment } from '@/lib/content-review'
import {
  awaitingMyApprovalQueryOptions,
  itemReviewQueryOptions,
  useAddComment,
  useCancelApproval,
  useDecideApproval,
  useDeleteComment,
  useRequestApproval,
} from '@/lib/content-review.queries'
import { canManageMembers } from '@/lib/workspace'
import { cn } from '@/lib/utils'

const appRoute = getRouteApi('/_app')

/** Owners and admins, for the reviewer picker. */
const ANY_MANAGER = '__managers__'

function errorText(error: unknown) {
  return error instanceof Error ? error.message : 'Algo deu errado. Tente de novo.'
}

/**
 * The approval and the comment thread of one item, in the inspector of
 * `/content/$itemId`. Comments and approval steps notify the people involved
 * on their phones.
 */
export function ContentReview({ itemId, published }: { itemId: string; published: boolean }) {
  const { user, workspace } = appRoute.useRouteContext()
  const { data: review } = useQuery(itemReviewQueryOptions(itemId))
  const { data: members } = useSuspenseQuery(teamMembersQueryOptions())
  const nameOf = (id: string | null) =>
    (id && members.find((member) => member.id === id)?.name) || 'alguém'

  if (!review) {
    return <p className="text-muted-foreground text-xs">Carregando revisão…</p>
  }
  const { approval, comments } = review

  return (
    <div className="grid gap-3">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-sm font-medium">
          <ShieldCheck className="size-4" aria-hidden="true" />
          Aprovação
        </span>
        {approval ? <ApprovalBadge status={approval.status} /> : null}
      </div>

      <ApprovalControls
        itemId={itemId}
        approval={approval}
        published={published}
        userId={user.id}
        role={workspace.role}
        nameOf={nameOf}
        members={members.filter((member) => member.id !== user.id)}
      />

      <div className="flex items-center gap-1.5 pt-2 text-sm font-medium">
        <MessageSquare className="size-4" aria-hidden="true" />
        Comentários
      </div>
      <Thread
        itemId={itemId}
        comments={comments}
        userId={user.id}
        canModerate={canManageMembers(workspace.role)}
      />
      <CommentComposer itemId={itemId} />
    </div>
  )
}

function ApprovalBadge({ status }: { status: ContentApproval['status'] }) {
  return (
    <span
      className={cn(
        'rounded-full px-2 py-0.5 text-xs font-medium',
        status === 'approved' && 'bg-status-published/15 text-foreground',
        status === 'pending' && 'bg-status-scheduled/15 text-foreground',
        status === 'changes_requested' && 'bg-destructive/15 text-destructive',
      )}
    >
      {APPROVAL_STATUS_LABELS[status]}
    </span>
  )
}

function ApprovalControls({
  itemId,
  approval,
  published,
  userId,
  role,
  nameOf,
  members,
}: {
  itemId: string
  approval: ContentApproval | null
  published: boolean
  userId: string
  role: string
  nameOf: (id: string | null) => string
  members: Array<{ id: string; name: string }>
}) {
  const request = useRequestApproval(itemId)
  const decide = useDecideApproval(itemId)
  const cancel = useCancelApproval(itemId)
  const [reviewer, setReviewer] = useState(ANY_MANAGER)
  const [note, setNote] = useState('')
  const [asking, setAsking] = useState(false)

  const canDecide = canDecideApproval(approval, userId, role)
  const canCancel = canCancelApproval(approval, userId, role)
  const busy = request.isPending || decide.isPending || cancel.isPending

  async function run(action: () => Promise<unknown>, success: string) {
    try {
      await action()
      setNote('')
      setAsking(false)
      toast.success(success)
    } catch (error) {
      toast.error(errorText(error))
    }
  }

  const who = approval?.reviewerId ? nameOf(approval.reviewerId) : 'um dono ou admin'

  return (
    <div className="grid gap-2 text-xs">
      {approval?.status === 'pending' ? (
        <p className="text-muted-foreground">
          {nameOf(approval.requestedById)} pediu a aprovação de {who}. Não é publicado até ser
          aprovado.
        </p>
      ) : approval?.status === 'changes_requested' ? (
        <p className="text-muted-foreground">
          {nameOf(approval.decidedById)} pediu ajustes. Ajuste e peça a aprovação de novo.
        </p>
      ) : approval?.status === 'approved' && approval.decidedAt ? (
        <p className="text-muted-foreground">
          Aprovado por {nameOf(approval.decidedById)} em <LocalDateTime value={approval.decidedAt} />.
        </p>
      ) : (
        <p className="text-muted-foreground">
          Peça a aprovação de alguém da equipe antes de publicar.
        </p>
      )}

      {canDecide ? (
        <>
          <Textarea
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="Comentário (obrigatório para pedir ajustes)"
            maxLength={COMMENT_MAX_LENGTH}
            className="min-h-16 text-xs"
          />
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              className="flex-1"
              disabled={busy}
              onClick={() =>
                void run(() => decide.mutateAsync({ decision: 'approved', note }), 'Aprovado.')
              }
            >
              <Check data-icon="inline-start" />
              Aprovar
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="flex-1"
              disabled={busy || !note.trim()}
              onClick={() =>
                void run(
                  () => decide.mutateAsync({ decision: 'changes_requested', note }),
                  'Ajustes pedidos.',
                )
              }
            >
              <X data-icon="inline-start" />
              Pedir ajustes
            </Button>
          </div>
        </>
      ) : null}

      {!published && approval?.status !== 'pending' ? (
        asking ? (
          <div className="grid gap-2">
            <Select value={reviewer} onValueChange={setReviewer}>
              <SelectTrigger size="sm" aria-label="Quem vai aprovar">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ANY_MANAGER}>Qualquer dono ou admin</SelectItem>
                {members.map((member) => (
                  <SelectItem key={member.id} value={member.id}>
                    {member.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Textarea
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Recado (opcional)"
              maxLength={COMMENT_MAX_LENGTH}
              className="min-h-16 text-xs"
            />
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                className="flex-1"
                disabled={busy}
                onClick={() =>
                  void run(
                    () =>
                      request.mutateAsync({
                        reviewerId: reviewer === ANY_MANAGER ? null : reviewer,
                        note,
                      }),
                    'Aprovação pedida.',
                  )
                }
              >
                <Send data-icon="inline-start" />
                Pedir aprovação
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setAsking(false)}>
                Cancelar
              </Button>
            </div>
          </div>
        ) : (
          <Button type="button" size="sm" variant="outline" onClick={() => setAsking(true)}>
            <ShieldCheck data-icon="inline-start" />
            {approval ? 'Pedir aprovação de novo' : 'Pedir aprovação'}
          </Button>
        )
      ) : null}

      {canCancel ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => void run(() => cancel.mutateAsync(), 'Pedido cancelado.')}
        >
          <Undo2 data-icon="inline-start" />
          Cancelar pedido
        </Button>
      ) : null}
    </div>
  )
}

function Thread({
  itemId,
  comments,
  userId,
  canModerate,
}: {
  itemId: string
  comments: Array<ContentComment>
  userId: string
  canModerate: boolean
}) {
  const remove = useDeleteComment(itemId)
  if (comments.length === 0) {
    return <p className="text-muted-foreground text-xs">Nenhum comentário ainda.</p>
  }
  return (
    <ol className="grid gap-3">
      {comments.map((comment) => {
        const author = comment.authorName ?? 'Conta excluída'
        const step = comment.kind !== 'comment'
        return (
          <li key={comment.id} className="group grid gap-0.5 text-xs">
            <div className="flex items-baseline gap-1.5">
              <span className="font-medium">{author}</span>
              {step ? (
                <span className="text-muted-foreground">{REVIEW_ENTRY_ACTIONS[comment.kind as Exclude<typeof comment.kind, 'comment'>]}</span>
              ) : null}
              <span className="text-muted-foreground ml-auto shrink-0">
                <LocalDateTime value={comment.createdAt} />
              </span>
              {!step && (comment.authorId === userId || canModerate) ? (
                <button
                  type="button"
                  aria-label="Apagar comentário"
                  className="text-muted-foreground hover:text-destructive opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                  onClick={() =>
                    remove.mutate(comment.id, { onError: (error) => toast.error(errorText(error)) })
                  }
                >
                  <Trash2 className="size-3.5" />
                </button>
              ) : null}
            </div>
            {comment.body ? (
              <p className={cn('whitespace-pre-wrap', step && 'text-muted-foreground')}>
                {comment.body}
              </p>
            ) : null}
          </li>
        )
      })}
    </ol>
  )
}

function CommentComposer({ itemId }: { itemId: string }) {
  const add = useAddComment(itemId)
  const [body, setBody] = useState('')

  async function submit(event?: FormEvent) {
    event?.preventDefault()
    event?.stopPropagation()
    if (!body.trim()) return
    try {
      await add.mutateAsync({ body })
      setBody('')
    } catch (error) {
      toast.error(errorText(error))
    }
  }

  return (
    // Not a <form>: the inspector already lives inside the item's form.
    <div className="grid gap-2">
      <Textarea
        value={body}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            event.stopPropagation()
            void submit()
          }
        }}
        placeholder="Escreva um comentário"
        maxLength={COMMENT_MAX_LENGTH}
        className="min-h-16 text-xs"
      />
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={add.isPending || !body.trim()}
        onClick={() => void submit()}
      >
        {add.isPending ? 'Enviando…' : 'Comentar'}
      </Button>
    </div>
  )
}

/**
 * The items waiting for the signed-in person's approval, as a strip of links
 * (the pipeline shows it above the columns). Renders nothing when there are none.
 */
export function AwaitingMyApproval() {
  const { data } = useQuery(awaitingMyApprovalQueryOptions())
  if (!data || data.length === 0) return null
  return (
    <div className="bg-status-scheduled/10 grid gap-2 rounded-xl px-4 py-3 text-sm">
      <p className="flex items-center gap-1.5 font-medium">
        <ShieldCheck className="size-4" aria-hidden="true" />
        {data.length === 1 ? '1 item aguarda sua aprovação' : `${data.length} itens aguardam sua aprovação`}
      </p>
      <ul className="flex flex-wrap gap-2">
        {data.map(({ item }) => (
          <li key={item.id}>
            <Link
              to="/content/$itemId"
              params={{ itemId: item.id }}
              className="bg-card hover:bg-muted inline-block max-w-64 truncate rounded-lg px-2.5 py-1 text-xs"
            >
              {item.title || 'Sem título'}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}
