/**
 * Comments and approval of content items: the shared, client-safe part
 * (types, labels, schemas and rules). The service is
 * `content-review.server.ts`.
 *
 * - **Comments:** anyone in the workspace comments on an item. The thread
 *   also records the approval steps (`kind` other than `comment`), so it
 *   reads as the item's review history.
 * - **Approval:** someone asks a member (or, with no one chosen, the
 *   workspace's owners and admins) to approve an item. The reviewer approves
 *   or asks for changes; asking again starts a new round. While an item waits
 *   for approval or has changes requested, it is not published: neither
 *   automatically at its scheduled time nor with "Publicar agora". Approving
 *   it lets a scheduled item go out (right away if its time has passed).
 */
import { z } from 'zod'
import { canManageMembers } from './workspace'

export const APPROVAL_STATUSES = ['pending', 'approved', 'changes_requested'] as const
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number]

export const APPROVAL_STATUS_LABELS: Record<ApprovalStatus, string> = {
  pending: 'Aguardando aprovação',
  approved: 'Aprovado',
  changes_requested: 'Ajustes pedidos',
}

/** What a thread entry records: a comment, or a step of the approval. */
export const REVIEW_ENTRY_KINDS = [
  'comment',
  'approval_requested',
  'approved',
  'changes_requested',
  'approval_canceled',
] as const
export type ReviewEntryKind = (typeof REVIEW_ENTRY_KINDS)[number]

/** How a non-comment entry reads in the thread, after the author's name. */
export const REVIEW_ENTRY_ACTIONS: Record<Exclude<ReviewEntryKind, 'comment'>, string> = {
  approval_requested: 'pediu aprovação',
  approved: 'aprovou',
  changes_requested: 'pediu ajustes',
  approval_canceled: 'cancelou o pedido de aprovação',
}

export type ContentComment = {
  id: string
  contentItemId: string
  kind: ReviewEntryKind
  /** The comment, or the note left with an approval step (may be empty). */
  body: string
  /** Null when the author deleted their account. */
  authorId: string | null
  authorName: string | null
  createdAt: Date
}

export type ContentApproval = {
  contentItemId: string
  status: ApprovalStatus
  /** Who was asked; null means any owner or admin of the workspace. */
  reviewerId: string | null
  requestedById: string | null
  requestedAt: Date
  decidedById: string | null
  decidedAt: Date | null
}

/** Everything the review panel of an item shows. */
export type ContentReview = {
  approval: ContentApproval | null
  comments: Array<ContentComment>
}

export const COMMENT_MAX_LENGTH = 4000

const noteSchema = z
  .string()
  .trim()
  .max(COMMENT_MAX_LENGTH, `Use no máximo ${COMMENT_MAX_LENGTH} caracteres.`)
  .default('')

export const itemReviewSchema = z.object({ itemId: z.uuid() })

export const addCommentSchema = z.object({
  itemId: z.uuid(),
  body: z
    .string()
    .trim()
    .min(1, 'Escreva um comentário.')
    .max(COMMENT_MAX_LENGTH, `Use no máximo ${COMMENT_MAX_LENGTH} caracteres.`),
})
export type AddCommentInput = z.input<typeof addCommentSchema>

export const deleteCommentSchema = z.object({ commentId: z.uuid() })

export const requestApprovalSchema = z.object({
  itemId: z.uuid(),
  /** A member's user id; null asks the owners and admins. */
  reviewerId: z.string().trim().min(1).max(100).nullable().default(null),
  note: noteSchema,
})
export type RequestApprovalInput = z.input<typeof requestApprovalSchema>

export const APPROVAL_DECISIONS = ['approved', 'changes_requested'] as const
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number]

export const decideApprovalSchema = z
  .object({
    itemId: z.uuid(),
    decision: z.enum(APPROVAL_DECISIONS, { message: 'Decisão inválida.' }),
    note: noteSchema,
  })
  .refine((value) => value.decision !== 'changes_requested' || value.note.length > 0, {
    message: 'Diga o que precisa mudar.',
    path: ['note'],
  })
export type DecideApprovalInput = z.input<typeof decideApprovalSchema>

/** Whether an approval in this state keeps the item from being published. */
export function approvalBlocksPublishing(status: ApprovalStatus | null | undefined): boolean {
  return status === 'pending' || status === 'changes_requested'
}

/** The message shown when publishing is refused because of the approval. */
export function approvalBlockMessage(status: ApprovalStatus): string {
  return status === 'pending'
    ? 'Este item aguarda aprovação. Ele é publicado depois de aprovado.'
    : 'Pediram ajustes neste item. Peça a aprovação de novo, ou cancele o pedido, antes de publicar.'
}

/**
 * Whether `userId` (with workspace `role`) may approve or ask for changes:
 * the chosen reviewer, or any owner or admin.
 */
export function canDecideApproval(
  approval: Pick<ContentApproval, 'status' | 'reviewerId'> | null,
  userId: string,
  role: string,
): boolean {
  if (!approval || approval.status !== 'pending') return false
  return approval.reviewerId === userId || canManageMembers(role)
}

/** Whether `userId` may cancel the request: who asked, or an owner or admin. */
export function canCancelApproval(
  approval: Pick<ContentApproval, 'status' | 'requestedById'> | null,
  userId: string,
  role: string,
): boolean {
  if (!approval || !approvalBlocksPublishing(approval.status)) return false
  return approval.requestedById === userId || canManageMembers(role)
}
