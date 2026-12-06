/**
 * Push notifications for the Zora mobile app, through the Expo Push Service
 * (https://docs.expo.dev/push-notifications/sending-notifications/).
 *
 * The app registers its Expo push token after sign-in (`POST
 * /api/mobile/v1/push-tokens`) and removes it on sign-out. The Cron Trigger
 * (`src/server.ts`) notifies when a scheduled publication goes out or fails,
 * to the same people the failure email goes to: the item's assignee, else
 * the workspace's owners (or admins).
 *
 * Sending is best-effort: an error never stops the cron. Tokens that Expo
 * reports as `DeviceNotRegistered` (app uninstalled) are deleted.
 */
import { and, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import type { Database } from '../db/client.server'
import { PUSH_PLATFORMS, pushToken } from '../db/schema'
import { CHANNEL_LABELS } from './content'
import type { SocialChannel } from './social'
import { resolvePublishRecipientUserIds } from './social-publish.server'
import type { ScheduledRunSummary } from './social-publish.server'

export const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send'
/** Expo accepts at most 100 messages per request. */
const EXPO_PUSH_BATCH = 100

export const pushTokenSchema = z.object({
  token: z
    .string()
    .trim()
    .regex(/^(ExponentPushToken|ExpoPushToken)\[[^\]]{1,200}\]$/, 'Token de notificação inválido.'),
  platform: z.enum(PUSH_PLATFORMS, { message: 'Plataforma inválida.' }),
})

/** Saves the device's token for `userId`, taking it over from any earlier user. */
export async function registerPushToken(
  db: Database,
  userId: string,
  input: z.output<typeof pushTokenSchema>,
  now: Date = new Date(),
) {
  await db
    .insert(pushToken)
    .values({ token: input.token, userId, platform: input.platform, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: pushToken.token,
      set: { userId, platform: input.platform, updatedAt: now },
    })
}

/** Forgets the device's token; only its own user may remove it. */
export async function unregisterPushToken(db: Database, userId: string, token: string) {
  await db
    .delete(pushToken)
    .where(and(eq(pushToken.token, token), eq(pushToken.userId, userId)))
}

export type PushMessage = {
  to: string
  title: string
  body: string
  data: Record<string, string>
  sound: 'default'
}

export type PushSender = (messages: Array<PushMessage>) => Promise<Array<PushTicket>>

/** One ticket per message, in order (Expo's `data` array). */
export type PushTicket =
  | { status: 'ok'; id: string }
  | { status: 'error'; message: string; details?: { error?: string } }

/** Sends through Expo's HTTP API. `accessToken` is needed only when push security is on. */
export function createExpoPushSender(options: {
  accessToken?: string
  fetch?: typeof fetch
}): PushSender {
  const fetchImpl = options.fetch ?? fetch
  return async (messages) => {
    const response = await fetchImpl(EXPO_PUSH_URL, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        ...(options.accessToken ? { authorization: `Bearer ${options.accessToken}` } : {}),
      },
      body: JSON.stringify(messages),
    })
    if (!response.ok) throw new Error(`Expo push HTTP ${response.status}`)
    const json = (await response.json()) as { data?: Array<PushTicket> }
    return json.data ?? []
  }
}

/** Sends `messages`, in batches, and deletes tokens Expo no longer knows. */
export async function sendPushMessages(
  db: Database,
  send: PushSender,
  messages: Array<PushMessage>,
): Promise<{ sent: number; failed: number; removedTokens: number }> {
  let sent = 0
  let failed = 0
  const stale: Array<string> = []
  for (let start = 0; start < messages.length; start += EXPO_PUSH_BATCH) {
    const batch = messages.slice(start, start + EXPO_PUSH_BATCH)
    let tickets: Array<PushTicket>
    try {
      tickets = await send(batch)
    } catch (error) {
      console.error('[push] could not reach Expo:', error)
      failed += batch.length
      continue
    }
    batch.forEach((message, index) => {
      const ticket = tickets[index]
      if (ticket?.status === 'ok') {
        sent += 1
        return
      }
      failed += 1
      if (ticket?.details?.error === 'DeviceNotRegistered') stale.push(message.to)
    })
  }
  if (stale.length > 0) await db.delete(pushToken).where(inArray(pushToken.token, stale))
  return { sent, failed, removedTokens: stale.length }
}

export type PublishNotification = {
  organizationId: string
  contentItemId: string
  itemTitle: string
  channel: SocialChannel
  /** The people to notify (`resolvePublishRecipientUserIds`). */
  userIds: Array<string>
} & ({ outcome: 'published' } | { outcome: 'failed'; errorMessage: string })

/** The pt-BR text of a publication notification. */
export function publishNotificationText(notification: PublishNotification): {
  title: string
  body: string
} {
  const channel = CHANNEL_LABELS[notification.channel]
  const title = notification.itemTitle.trim() || 'Item de conteúdo'
  if (notification.outcome === 'published') {
    return { title: `Publicado no ${channel}`, body: `“${title}” foi publicado.` }
  }
  return { title: `Falha ao publicar no ${channel}`, body: `“${title}”: ${notification.errorMessage}` }
}

/** One notification for some people (each of their devices gets it). */
export type UserNotification = {
  userIds: Array<string>
  title: string
  body: string
  /** Read by the app when the notification is tapped (`kind`, `itemId`, `workspaceId`). */
  data: Record<string, string>
}

/** Expo truncates long texts anyway; keep the payload small. */
function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

/**
 * Sends each notification to every device of its people. Never asks Expo
 * when nobody has a device registered.
 */
export async function pushToUsers(
  db: Database,
  send: PushSender,
  notifications: Array<UserNotification>,
) {
  const userIds = [...new Set(notifications.flatMap((entry) => entry.userIds))]
  if (userIds.length === 0) return { sent: 0, failed: 0, removedTokens: 0 }
  const tokens = await db
    .select({ token: pushToken.token, userId: pushToken.userId })
    .from(pushToken)
    .where(inArray(pushToken.userId, userIds))
  const byUser = new Map<string, Array<string>>()
  for (const row of tokens) byUser.set(row.userId, [...(byUser.get(row.userId) ?? []), row.token])

  const messages: Array<PushMessage> = []
  for (const notification of notifications) {
    for (const userId of new Set(notification.userIds)) {
      for (const to of byUser.get(userId) ?? []) {
        messages.push({
          to,
          title: clip(notification.title, 120),
          body: clip(notification.body, 300),
          sound: 'default',
          data: notification.data,
        })
      }
    }
  }
  if (messages.length === 0) return { sent: 0, failed: 0, removedTokens: 0 }
  return sendPushMessages(db, send, messages)
}

/**
 * Sends `notifications` and swallows any error: a notification never fails
 * the action that caused it.
 */
export async function pushToUsersQuietly(
  db: Database,
  send: PushSender,
  notifications: Array<UserNotification>,
) {
  try {
    return await pushToUsers(db, send, notifications)
  } catch (error) {
    console.error('[push] could not notify:', error)
    return { sent: 0, failed: 0, removedTokens: 0 }
  }
}

/**
 * Builds and sends one message per device of each recipient. The payload
 * carries the item and its workspace, so tapping it opens the item (switching
 * workspace when needed).
 */
export async function notifyPublishOutcomes(
  db: Database,
  send: PushSender,
  notifications: Array<PublishNotification>,
) {
  return pushToUsers(
    db,
    send,
    notifications.map((notification) => ({
      userIds: notification.userIds,
      ...publishNotificationText(notification),
      data: {
        kind: `publish-${notification.outcome}`,
        itemId: notification.contentItemId,
        workspaceId: notification.organizationId,
      },
    })),
  )
}

/**
 * Notifies about the cron run's scheduled publications that went out or
 * failed. Manual publications polled by the cron (videos) are left out: the
 * person who started them saw the result in the app.
 */
export async function pushScheduledRunOutcomes(
  db: Database,
  send: PushSender,
  summary: Pick<ScheduledRunSummary, 'successes' | 'failures'>,
) {
  const notifications: Array<PublishNotification> = []
  for (const entry of summary.successes) {
    if (entry.trigger !== 'scheduled') continue
    notifications.push({
      ...entry,
      outcome: 'published',
      userIds: await resolvePublishRecipientUserIds(db, entry.organizationId, entry.assigneeId),
    })
  }
  for (const entry of summary.failures) {
    if (entry.trigger !== 'scheduled') continue
    notifications.push({
      ...entry,
      outcome: 'failed',
      userIds: await resolvePublishRecipientUserIds(db, entry.organizationId, entry.assigneeId),
    })
  }
  if (notifications.length === 0) return { sent: 0, failed: 0, removedTokens: 0 }
  return notifyPublishOutcomes(db, send, notifications)
}

/** Every token of a user (for tests and support). */
export function listUserPushTokens(db: Database, userId: string) {
  return db.select().from(pushToken).where(eq(pushToken.userId, userId))
}
