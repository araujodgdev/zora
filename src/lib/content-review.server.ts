/**
 * Comments and approval of content items: data access and rules (see
 * `./content-review` for the model). Server-only and independent of
 * TanStack Start, like `content.server.ts`.
 *
 * Each write returns the item's new review plus the notification it causes
 * (`ReviewNotice`); the caller sends it (`pushToUsersQuietly`), so the service
 * stays free of network calls.
 */
import { and, asc, eq, inArray, ne } from 'drizzle-orm'
import type { Database } from '../db/client.server'
import { contentApproval, contentComment, contentItem, member, user } from '../db/schema'
import type { ContentItem } from './content'
import { approvalBlocksPublishing, canCancelApproval, canDecideApproval } from './content-review'
import type {
  ApprovalDecision,
  ContentApproval,
  ContentComment,
  ContentReview,
  ReviewEntryKind,
} from './content-review'
import { canManageMembers } from './workspace'

/** A rule rejected the change. The message is safe to show users. */
export class ReviewRuleError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ReviewRuleError'
  }
}

/** Who to tell about a review change, and what. `userIds` never has the actor. */
export type ReviewNotice = {
  userIds: Array<string>
  title: string
  body: string
  data: Record<string, string>
}

type Actor = { id: string; name: string }

async function findItem(db: Database, organizationId: string, itemId: string) {
  const [item] = await db
    .select()
    .from(contentItem)
    .where(and(eq(contentItem.organizationId, organizationId), eq(contentItem.id, itemId)))
    .limit(1)
  return item ?? null
}

async function findApproval(db: Database, itemId: string): Promise<ContentApproval | null> {
  const [row] = await db
    .select()
    .from(contentApproval)
    .where(eq(contentApproval.contentItemId, itemId))
    .limit(1)
  return row ? toApproval(row) : null
}

function toApproval(row: typeof contentApproval.$inferSelect): ContentApproval {
  return {
    contentItemId: row.contentItemId,
    status: row.status,
    reviewerId: row.reviewerId,
    requestedById: row.requestedById,
    requestedAt: row.requestedAt,
    decidedById: row.decidedById,
    decidedAt: row.decidedAt,
  }
}

async function memberIds(db: Database, organizationId: string) {
  const rows = await db
    .select({ userId: member.userId, role: member.role })
    .from(member)
    .where(eq(member.organizationId, organizationId))
  return rows
}

/** The thread and the approval of one item; null when the item is not in the workspace. */
export async function getItemReview(
  db: Database,
  organizationId: string,
  itemId: string,
): Promise<ContentReview | null> {
  const item = await findItem(db, organizationId, itemId)
  if (!item) return null
  const [approval, comments] = await Promise.all([
    findApproval(db, itemId),
    db
      .select({
        id: contentComment.id,
        contentItemId: contentComment.contentItemId,
        kind: contentComment.kind,
        body: contentComment.body,
        authorId: contentComment.authorId,
        authorName: user.name,
        createdAt: contentComment.createdAt,
      })
      .from(contentComment)
      .leftJoin(user, eq(user.id, contentComment.authorId))
      .where(eq(contentComment.contentItemId, itemId))
      .orderBy(asc(contentComment.createdAt), asc(contentComment.id)),
  ])
  return { approval, comments: comments satisfies Array<ContentComment> }
}

/** Every approval of the workspace (for status badges in lists). */
export async function listWorkspaceApprovals(
  db: Database,
  organizationId: string,
): Promise<Array<ContentApproval>> {
  const rows = await db
    .select()
    .from(contentApproval)
    .where(eq(contentApproval.organizationId, organizationId))
  return rows.map(toApproval)
}

/**
 * The items waiting for `userId`'s decision: asked of them, or of anyone
 * when they are an owner or admin. Oldest request first.
 */
export async function listAwaitingMyApproval(
  db: Database,
  organizationId: string,
  userId: string,
  role: string,
): Promise<Array<{ item: ContentItem; approval: ContentApproval }>> {
  const rows = await db
    .select({ item: contentItem, approval: contentApproval })
    .from(contentApproval)
    .innerJoin(contentItem, eq(contentItem.id, contentApproval.contentItemId))
    .where(
      and(
        eq(contentApproval.organizationId, organizationId),
        eq(contentApproval.status, 'pending'),
      ),
    )
    .orderBy(asc(contentApproval.requestedAt))
  return rows
    .map((row) => ({ item: row.item, approval: toApproval(row.approval) }))
    .filter((row) => canDecideApproval(row.approval, userId, role))
}

function entry(
  organizationId: string,
  itemId: string,
  authorId: string,
  kind: ReviewEntryKind,
  body: string,
  now: Date,
) {
  return {
    id: crypto.randomUUID(),
    organizationId,
    contentItemId: itemId,
    authorId,
    kind,
    body,
    createdAt: now,
  }
}

function itemData(kind: string, organizationId: string, itemId: string) {
  return { kind, itemId, workspaceId: organizationId }
}

function itemLabel(item: { title: string }) {
  return item.title.trim() || 'Item de conteúdo'
}

/** Everyone involved in an item: assignee, creator, approval people and earlier commenters. */
async function participants(
  db: Database,
  organizationId: string,
  item: { id: string; assigneeId: string | null; createdById: string },
  approval: ContentApproval | null,
): Promise<Array<string>> {
  const commenters = await db
    .selectDistinct({ authorId: contentComment.authorId })
    .from(contentComment)
    .where(eq(contentComment.contentItemId, item.id))
  const members = new Set((await memberIds(db, organizationId)).map((row) => row.userId))
  const ids = [
    item.assigneeId,
    item.createdById,
    approval?.reviewerId,
    approval?.requestedById,
    ...commenters.map((row) => row.authorId),
  ]
  return [...new Set(ids.filter((id): id is string => Boolean(id) && members.has(id!)))]
}

export async function addComment(
  db: Database,
  organizationId: string,
  itemId: string,
  actor: Actor,
  body: string,
  now: Date = new Date(),
): Promise<{ review: ContentReview; notice: ReviewNotice } | null> {
  const item = await findItem(db, organizationId, itemId)
  if (!item) return null
  const approval = await findApproval(db, itemId)
  // Computed before the insert would add the actor; the actor is removed below anyway.
  const recipients = (await participants(db, organizationId, item, approval)).filter(
    (id) => id !== actor.id,
  )
  await db.insert(contentComment).values(entry(organizationId, itemId, actor.id, 'comment', body, now))
  return {
    review: (await getItemReview(db, organizationId, itemId))!,
    notice: {
      userIds: recipients,
      title: `${actor.name} comentou em “${itemLabel(item)}”`,
      body,
      data: itemData('comment', organizationId, itemId),
    },
  }
}

/** Deletes a comment: its author, or an owner or admin. Approval steps stay. */
export async function deleteComment(
  db: Database,
  organizationId: string,
  commentId: string,
  userId: string,
  role: string,
): Promise<{ itemId: string } | null> {
  const [comment] = await db
    .select()
    .from(contentComment)
    .where(and(eq(contentComment.organizationId, organizationId), eq(contentComment.id, commentId)))
    .limit(1)
  if (!comment) return null
  if (comment.kind !== 'comment') {
    throw new ReviewRuleError('Etapas da aprovação não podem ser apagadas.')
  }
  if (comment.authorId !== userId && !canManageMembers(role)) {
    throw new ReviewRuleError('Só quem escreveu o comentário pode apagá-lo.')
  }
  await db.delete(contentComment).where(eq(contentComment.id, commentId))
  return { itemId: comment.contentItemId }
}

/**
 * Asks for approval (again, when a round already exists). `reviewerId`
 * null asks the owners and admins.
 */
export async function requestApproval(
  db: Database,
  organizationId: string,
  itemId: string,
  actor: Actor,
  input: { reviewerId: string | null; note: string },
  now: Date = new Date(),
): Promise<{ review: ContentReview; notice: ReviewNotice } | null> {
  const item = await findItem(db, organizationId, itemId)
  if (!item) return null
  if (item.status === 'published') {
    throw new ReviewRuleError('Este item já foi publicado.')
  }
  const members = await memberIds(db, organizationId)
  if (input.reviewerId) {
    if (input.reviewerId === actor.id) {
      throw new ReviewRuleError('Peça a aprovação de outra pessoa da equipe.')
    }
    if (!members.some((row) => row.userId === input.reviewerId)) {
      throw new ReviewRuleError('Quem vai aprovar precisa fazer parte da equipe.')
    }
  }
  const approvers = input.reviewerId
    ? [input.reviewerId]
    : members.filter((row) => canManageMembers(row.role)).map((row) => row.userId)
  if (approvers.filter((id) => id !== actor.id).length === 0) {
    throw new ReviewRuleError('Escolha quem vai aprovar: não há outro dono ou admin na equipe.')
  }

  await db.batch([
    db
      .insert(contentApproval)
      .values({
        contentItemId: itemId,
        organizationId,
        status: 'pending',
        reviewerId: input.reviewerId,
        requestedById: actor.id,
        requestedAt: now,
        decidedById: null,
        decidedAt: null,
      })
      .onConflictDoUpdate({
        target: contentApproval.contentItemId,
        set: {
          status: 'pending',
          reviewerId: input.reviewerId,
          requestedById: actor.id,
          requestedAt: now,
          decidedById: null,
          decidedAt: null,
        },
      }),
    db
      .insert(contentComment)
      .values(entry(organizationId, itemId, actor.id, 'approval_requested', input.note, now)),
  ])
  return {
    review: (await getItemReview(db, organizationId, itemId))!,
    notice: {
      userIds: [...new Set(approvers)].filter((id) => id !== actor.id),
      title: `${actor.name} pediu sua aprovação`,
      body: input.note ? `“${itemLabel(item)}”: ${input.note}` : `“${itemLabel(item)}”`,
      data: itemData('approval-requested', organizationId, itemId),
    },
  }
}

export async function decideApproval(
  db: Database,
  organizationId: string,
  itemId: string,
  actor: Actor & { role: string },
  input: { decision: ApprovalDecision; note: string },
  now: Date = new Date(),
): Promise<{ review: ContentReview; notice: ReviewNotice } | null> {
  const item = await findItem(db, organizationId, itemId)
  if (!item) return null
  const approval = await findApproval(db, itemId)
  if (!approval || approval.status !== 'pending') {
    throw new ReviewRuleError('Não há aprovação pendente para este item.')
  }
  if (!canDecideApproval(approval, actor.id, actor.role)) {
    throw new ReviewRuleError('Só quem foi chamado para aprovar, ou um dono ou admin, pode decidir.')
  }
  // Only while still pending: two people deciding at once cannot both win.
  const [updated] = await db
    .update(contentApproval)
    .set({ status: input.decision, decidedById: actor.id, decidedAt: now })
    .where(and(eq(contentApproval.contentItemId, itemId), eq(contentApproval.status, 'pending')))
    .returning({ id: contentApproval.contentItemId })
  if (!updated) throw new ReviewRuleError('Outra pessoa já decidiu esta aprovação.')
  await db
    .insert(contentComment)
    .values(entry(organizationId, itemId, actor.id, input.decision, input.note, now))

  const members = new Set((await memberIds(db, organizationId)).map((row) => row.userId))
  const recipients = [approval.requestedById, item.assigneeId].filter(
    (id): id is string => Boolean(id) && id !== actor.id && members.has(id!),
  )
  const approved = input.decision === 'approved'
  return {
    review: (await getItemReview(db, organizationId, itemId))!,
    notice: {
      userIds: [...new Set(recipients)],
      title: approved
        ? `${actor.name} aprovou “${itemLabel(item)}”`
        : `${actor.name} pediu ajustes em “${itemLabel(item)}”`,
      body: input.note || (approved ? 'Pronto para publicar.' : 'Veja o que precisa mudar.'),
      data: itemData('approval-decided', organizationId, itemId),
    },
  }
}

/** Withdraws a pending (or changes-requested) round: who asked, or an owner or admin. */
export async function cancelApproval(
  db: Database,
  organizationId: string,
  itemId: string,
  actor: Actor & { role: string },
  now: Date = new Date(),
): Promise<ContentReview | null> {
  const item = await findItem(db, organizationId, itemId)
  if (!item) return null
  const approval = await findApproval(db, itemId)
  if (!approval || !approvalBlocksPublishing(approval.status)) {
    throw new ReviewRuleError('Não há pedido de aprovação em aberto.')
  }
  if (!canCancelApproval(approval, actor.id, actor.role)) {
    throw new ReviewRuleError('Só quem pediu a aprovação, ou um dono ou admin, pode cancelar.')
  }
  await db.batch([
    db.delete(contentApproval).where(eq(contentApproval.contentItemId, itemId)),
    db
      .insert(contentComment)
      .values(entry(organizationId, itemId, actor.id, 'approval_canceled', '', now)),
  ])
  return getItemReview(db, organizationId, itemId)
}

/**
 * The approval status of each of `itemIds` that has one. Used by publishing
 * to refuse items waiting for approval.
 */
export async function approvalStatuses(db: Database, itemIds: Array<string>) {
  if (itemIds.length === 0) return new Map<string, ContentApproval['status']>()
  const rows = await db
    .select({ id: contentApproval.contentItemId, status: contentApproval.status })
    .from(contentApproval)
    .where(inArray(contentApproval.contentItemId, itemIds))
  return new Map(rows.map((row) => [row.id, row.status]))
}

/** The owners and admins of a workspace, minus `exceptUserId`. */
export async function workspaceManagers(
  db: Database,
  organizationId: string,
  exceptUserId?: string,
): Promise<Array<string>> {
  const rows = await db
    .select({ userId: member.userId, role: member.role })
    .from(member)
    .where(
      exceptUserId
        ? and(eq(member.organizationId, organizationId), ne(member.userId, exceptUserId))
        : eq(member.organizationId, organizationId),
    )
  return rows.filter((row) => canManageMembers(row.role)).map((row) => row.userId)
}
