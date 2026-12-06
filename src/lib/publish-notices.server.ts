/**
 * Push notices the cron sends at an item's scheduled time when it will not
 * publish the item itself:
 *
 * - **Manual reminder:** the channel has no connected account (or is the
 *   blog), so a person posts it. The notification opens the app's "Publicar
 *   manualmente" screen, with the media and the caption ready.
 * - **Awaiting approval:** the item waits for approval or has changes
 *   requested (`content-review`), so it is held back until approved.
 *
 * Each notice goes once per item and scheduled time (`publish_notice`), and
 * only for items due in the last `NOTICE_WINDOW_MS`, so deploying this never
 * notifies about old items.
 */
import { and, eq, gt, inArray, lte } from 'drizzle-orm'
import type { Database } from '../db/client.server'
import { contentApproval, contentItem, publishNotice, socialConnection } from '../db/schema'
import { CHANNEL_LABELS } from './content'
import { approvalBlocksPublishing } from './content-review'
import { workspaceManagers } from './content-review.server'
import type { UserNotification } from './push.server'
import { isSocialChannel } from './social'
import { resolvePublishRecipientUserIds } from './social-publish.server'

export const NOTICE_WINDOW_MS = 2 * 60 * 60 * 1000
const NOTICE_BATCH_LIMIT = 100

function label(title: string) {
  return title.trim() || 'Item de conteúdo'
}

/**
 * Finds the due items the cron will not publish, claims a notice for each
 * and returns the notifications to send.
 */
export async function collectPublishNotices(
  db: Database,
  now: Date = new Date(),
): Promise<Array<UserNotification>> {
  const due = await db
    .select({ item: contentItem, approvalStatus: contentApproval.status, reviewerId: contentApproval.reviewerId })
    .from(contentItem)
    .leftJoin(contentApproval, eq(contentApproval.contentItemId, contentItem.id))
    .where(
      and(
        eq(contentItem.status, 'scheduled'),
        gt(contentItem.scheduledAt, new Date(now.getTime() - NOTICE_WINDOW_MS)),
        lte(contentItem.scheduledAt, now),
      ),
    )
    .limit(NOTICE_BATCH_LIMIT)
  if (due.length === 0) return []

  const organizationIds = [...new Set(due.map((row) => row.item.organizationId))]
  const connected = await db
    .select({ organizationId: socialConnection.organizationId, channel: socialConnection.channel })
    .from(socialConnection)
    .where(
      and(
        inArray(socialConnection.organizationId, organizationIds),
        eq(socialConnection.status, 'connected'),
      ),
    )
  const isConnected = new Set(connected.map((row) => `${row.organizationId}:${row.channel}`))

  const notifications: Array<UserNotification> = []
  for (const { item, approvalStatus, reviewerId } of due) {
    if (!item.scheduledAt) continue
    const held = approvalBlocksPublishing(approvalStatus)
    const manual =
      !isSocialChannel(item.channel) || !isConnected.has(`${item.organizationId}:${item.channel}`)
    if (!held && !manual) continue
    const kind = held ? 'awaiting_approval' : 'manual_reminder'

    const [claimed] = await db
      .insert(publishNotice)
      .values({ contentItemId: item.id, scheduledAt: item.scheduledAt, kind, sentAt: now })
      .onConflictDoNothing()
      .returning({ id: publishNotice.contentItemId })
    if (!claimed) continue

    const channel = CHANNEL_LABELS[item.channel]
    const data = { itemId: item.id, workspaceId: item.organizationId }
    const people = await resolvePublishRecipientUserIds(db, item.organizationId, item.assigneeId)
    if (held) {
      const approvers = reviewerId ? [reviewerId] : await workspaceManagers(db, item.organizationId)
      notifications.push({
        userIds: [...new Set([...people, ...approvers])],
        title:
          approvalStatus === 'pending'
            ? `Não publicado: “${label(item.title)}” aguarda aprovação`
            : `Não publicado: “${label(item.title)}” tem ajustes pedidos`,
        body: `Estava agendado para agora no ${channel}. Sai assim que for aprovado.`,
        data: { kind: 'approval-blocked', ...data },
      })
    } else {
      notifications.push({
        userIds: people,
        title: `Hora de publicar no ${channel}`,
        body: `“${label(item.title)}”: toque para salvar a mídia e copiar a legenda.`,
        data: { kind: 'publish-reminder', ...data },
      })
    }
  }
  return notifications
}
