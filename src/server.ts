// Worker entry (wrangler.jsonc `main`): Start's fetch handler, the scheduled
// Cron Trigger for automated social publishing, exported Durable Objects, and
// the in-app assistant's WebSocket (`/assistant/chat`, see `@/lib/assistant`).
// See Cloudflare's TanStack Start guide ("Custom entrypoints").
import handler from '@tanstack/react-start/server-entry'
import { env as bindings } from 'cloudflare:workers'
import { createDb } from './db/client.server'
import { isAssistantPath } from './lib/assistant.server'
import { routeAssistantRequest } from './lib/assistant-agent.server'
import { createInstagramNativeConfig } from './lib/instagram-native.server'
import { createExpoPushSender, pushScheduledRunOutcomes, pushToUsers } from './lib/push.server'
import { collectPublishNotices } from './lib/publish-notices.server'
import {
  cronErrorAlertEmail,
  parseAlertRecipients,
  publishFailureAlertEmail,
  sendOpsAlert,
} from './lib/ops-alert-email'
import {
  resolvePublishFailureRecipients,
  runScheduledPublishes,
} from './lib/social-publish.server'
import { runScheduledMetricsSync } from './lib/social-metrics.server'
import { createTregClient } from './lib/treg.server'
import { createZernioClient, resolveWorkspaceZernioClient } from './lib/zernio.server'

export { StudioEngine } from './lib/studio-engine-container.server'
export { LightcraftEngine } from './lib/lightcraft-engine-container.server'
export { ZoraAssistant } from './lib/assistant-agent.server'

type ScheduledController = {
  readonly cron: string
  readonly scheduledTime: number
}

type ExecutionContext = {
  waitUntil(promise: Promise<unknown>): void
}

type CronEnv = {
  BETTER_AUTH_SECRET?: string
  BETTER_AUTH_URL?: string
  TREG_TOKEN?: string
  TREG_BASE_URL?: string
  META_INSTAGRAM_APP_ID?: string
  META_INSTAGRAM_APP_SECRET?: string
  ZERNIO_API_KEY?: string
  ZERNIO_BASE_URL?: string
  OPS_ALERT_EMAIL?: string
  EXPO_ACCESS_TOKEN?: string
}

export default {
  fetch(request: Request, opts?: unknown) {
    // The in-app assistant's WebSocket goes to its Durable Object, not to Start.
    if (isAssistantPath(new URL(request.url).pathname)) return routeAssistantRequest(request)
    return (handler.fetch as (req: Request, o?: unknown) => Promise<Response>)(request, opts)
  },
  scheduled(controller: ScheduledController, workerEnv: CronEnv | undefined, ctx: ExecutionContext) {
    ctx.waitUntil(
      (async () => {
        const alertRecipients = parseAlertRecipients(
          workerEnv?.OPS_ALERT_EMAIL || process.env.OPS_ALERT_EMAIL,
        )
        const appUrl = workerEnv?.BETTER_AUTH_URL?.trim() || process.env.BETTER_AUTH_URL?.trim()
        const token = workerEnv?.TREG_TOKEN?.trim() || process.env.TREG_TOKEN?.trim()
        const baseUrl = workerEnv?.TREG_BASE_URL?.trim() || process.env.TREG_BASE_URL?.trim()
        const authSecret =
          workerEnv?.BETTER_AUTH_SECRET?.trim() || process.env.BETTER_AUTH_SECRET?.trim()
        const treg = createTregClient({ token, baseUrl })
        const instagramNative =
          appUrl && authSecret
            ? createInstagramNativeConfig({
                appId:
                  workerEnv?.META_INSTAGRAM_APP_ID?.trim() ||
                  process.env.META_INSTAGRAM_APP_ID?.trim(),
                appSecret:
                  workerEnv?.META_INSTAGRAM_APP_SECRET?.trim() ||
                  process.env.META_INSTAGRAM_APP_SECRET?.trim(),
                appUrl,
                encryptionSecret: authSecret,
              })
            : null
        const zernioApiKey =
          workerEnv?.ZERNIO_API_KEY?.trim() || process.env.ZERNIO_API_KEY?.trim()
        const zernioBaseUrl =
          workerEnv?.ZERNIO_BASE_URL?.trim() || process.env.ZERNIO_BASE_URL?.trim()
        const zernio = appUrl
          ? createZernioClient({ apiKey: zernioApiKey, baseUrl: zernioBaseUrl, appUrl })
          : null

        const db = createDb(bindings.DB)
        const resolveZernioForOrg =
          appUrl && authSecret
            ? (organizationId: string) =>
                resolveWorkspaceZernioClient(db, {
                  organizationId,
                  encryptionSecret: authSecret,
                  systemApiKey: zernioApiKey,
                  baseUrl: zernioBaseUrl,
                  appUrl,
                })
            : undefined

        const pushSender = createExpoPushSender({
          accessToken:
            workerEnv?.EXPO_ACCESS_TOKEN?.trim() || process.env.EXPO_ACCESS_TOKEN?.trim(),
        })

        // Reminders to post by hand and approval holds (isolated, and needed
        // even without any publishing integration configured).
        try {
          const notices = await collectPublishNotices(db)
          if (notices.length > 0) {
            const pushed = await pushToUsers(db, pushSender, notices)
            console.log('[cron] publish notices:', notices.length, JSON.stringify(pushed))
          }
        } catch (noticeError) {
          console.error('[cron] publish notices failed:', noticeError)
        }

        if (!treg && !instagramNative && !zernio && !resolveZernioForOrg) return

        const summary = await runScheduledPublishes({
          db,
          bucket: bindings.MEDIA,
          treg,
          instagramNative,
          zernio,
          resolveZernioForOrg,
        })
        if (summary.dispatched > 0 || summary.polled > 0) {
          console.log('[cron] social publishes:', JSON.stringify(summary))
        }
        if (summary.failures.length > 0) {
          for (const failure of summary.failures) {
            const recipients = await resolvePublishFailureRecipients(
              db,
              failure.organizationId,
              failure.assigneeId,
              alertRecipients,
            )
            await sendOpsAlert(bindings.EMAIL, recipients, (to) =>
              publishFailureAlertEmail({
                to,
                itemId: failure.contentItemId,
                itemTitle: failure.itemTitle,
                channel: failure.channel,
                errorMessage: failure.errorMessage,
                stage: failure.stage,
                appUrl,
              }),
            )
          }
        }

        // Push to the mobile app (isolated like the metrics sync below).
        if (summary.successes.length > 0 || summary.failures.length > 0) {
          try {
            const pushed = await pushScheduledRunOutcomes(db, pushSender, summary)
            if (pushed.sent + pushed.failed > 0) console.log('[cron] push:', JSON.stringify(pushed))
          } catch (pushError) {
            console.error('[cron] push notifications failed:', pushError)
          }
        }

        // Refresh social engagement snapshots every 15 minutes (isolated so it
        // can never affect scheduled publishing).
        const scheduledDate = new Date(controller.scheduledTime)
        if (scheduledDate.getUTCMinutes() % 15 === 0) {
          try {
            const metricsSummary = await runScheduledMetricsSync(
              { db, treg, instagramNative, zernio, resolveZernioForOrg },
              scheduledDate,
            )
            if (metricsSummary.checked > 0) {
              console.log('[cron] social metrics:', JSON.stringify(metricsSummary))
            }
          } catch (metricsError) {
            console.error('[cron] social metrics sync failed:', metricsError)
          }
        }
      })().catch(async (error: unknown) => {
        console.error('[cron] social publishes failed:', error)
        const alertRecipients = parseAlertRecipients(
          workerEnv?.OPS_ALERT_EMAIL || process.env.OPS_ALERT_EMAIL,
        )
        const message =
          error instanceof Error && error.message.trim()
            ? error.message.trim()
            : 'Erro desconhecido no cron de publicações.'
        await sendOpsAlert(bindings.EMAIL, alertRecipients, (to) =>
          cronErrorAlertEmail({ to, errorMessage: message }),
        )
      }),
    )
  },
}
