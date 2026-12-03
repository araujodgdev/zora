/**
 * Server functions for social-account connections and social publishing.
 * Every function requires a workspace session through `authMiddleware` and
 * strictly scopes its reads and writes to `context.workspace.id`.
 */
import { notFound } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { setResponseStatus } from '@tanstack/react-start/server'
import { z } from 'zod'
import type { Database } from '../db/client.server'
import { authMiddleware } from './auth-middleware'
import { getServerEnv } from './env.server'
import { createInstagramNativeConfig } from './instagram-native.server'
import { getMediaBucket } from './media-bucket.server'
import {
  SOCIAL_CHANNELS,
  disconnectSocialConnectionSchema,
  listItemPublishJobsSchema,
  pollPublishJobSchema,
  pollSocialConnectionSchema,
  publishContentItemSchema,
  selectSocialResourceSchema,
  startSocialConnectionSchema,
} from './social'
import type {
  SocialChannel,
  SocialConnection,
  SocialPublishJob,
  SocialResourceOption,
} from './social'
import * as connections from './social-connections.server'
import type {
  PolledChannelConnection,
  StartedChannelConnection,
} from './social-connections.server'
import * as publishing from './social-publish.server'
import type { PublishNowResult } from './social-publish.server'
import {
  SocialPublishingError,
  TregNotConfiguredError,
  createTregClient,
} from './treg.server'
import {
  getWorkspaceZernioByokInfo,
  removeWorkspaceZernioApiKey,
  resolveWorkspaceZernioClient,
  saveWorkspaceZernioApiKey,
} from './zernio.server'
import type { WorkspaceZernioByokInfo } from './zernio.server'

function getTregClient() {
  const env = getServerEnv()
  return createTregClient({
    token: env.TREG_TOKEN,
    baseUrl: env.TREG_BASE_URL,
  })
}

function getInstagramNativeConfig() {
  const env = getServerEnv()
  return createInstagramNativeConfig({
    appId: env.META_INSTAGRAM_APP_ID,
    appSecret: env.META_INSTAGRAM_APP_SECRET,
    appUrl: env.BETTER_AUTH_URL,
    encryptionSecret: env.BETTER_AUTH_SECRET,
  })
}

function getZernioClientForWorkspace(db: Database, organizationId: string) {
  const env = getServerEnv()
  return resolveWorkspaceZernioClient(db, {
    organizationId,
    encryptionSecret: env.BETTER_AUTH_SECRET,
    systemApiKey: env.ZERNIO_API_KEY,
    baseUrl: env.ZERNIO_BASE_URL,
    appUrl: env.BETTER_AUTH_URL,
  })
}

async function withSocialErrors<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof TregNotConfiguredError) {
      setResponseStatus(503)
    } else if (error instanceof SocialPublishingError) {
      setResponseStatus(422)
    }
    throw error
  }
}

export type WorkspaceConnectionsState = {
  configured: boolean
  configuredChannels: Record<SocialChannel, boolean>
  connections: Array<SocialConnection>
  zernioByok: WorkspaceZernioByokInfo & { systemConfigured: boolean }
}

export const listSocialConnections = createServerFn({ method: 'GET' })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<WorkspaceConnectionsState> => {
    const env = getServerEnv()
    const treg = getTregClient()
    const instagramNative = getInstagramNativeConfig()
    const [zernio, rows, byok] = await Promise.all([
      getZernioClientForWorkspace(context.db, context.workspace.id),
      connections.listWorkspaceConnections(context.db, context.workspace.id),
      getWorkspaceZernioByokInfo(context.db, context.workspace.id),
    ])
    const configuredChannels = Object.fromEntries(
      SOCIAL_CHANNELS.map((channel) => [
        channel,
        channel === 'instagram'
          ? instagramNative !== null || zernio !== null || treg !== null
          : zernio !== null || treg !== null,
      ]),
    ) as Record<SocialChannel, boolean>
    return {
      configured: Object.values(configuredChannels).some(Boolean),
      configuredChannels,
      connections: rows,
      zernioByok: { ...byok, systemConfigured: Boolean(env.ZERNIO_API_KEY) },
    }
  })

export const saveZernioApiKey = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator(z.object({ apiKey: z.string().trim().min(10, 'Informe uma chave válida da Zernio.').max(300) }))
  .handler(
    ({ context, data }): Promise<WorkspaceZernioByokInfo> =>
      withSocialErrors(() => {
        const env = getServerEnv()
        return saveWorkspaceZernioApiKey(context.db, {
          organizationId: context.workspace.id,
          userId: context.user.id,
          apiKey: data.apiKey,
          encryptionSecret: env.BETTER_AUTH_SECRET,
          baseUrl: env.ZERNIO_BASE_URL,
          appUrl: env.BETTER_AUTH_URL,
        })
      }),
  )

export const removeZernioApiKey = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .handler(
    ({ context }): Promise<WorkspaceZernioByokInfo> =>
      withSocialErrors(() => removeWorkspaceZernioApiKey(context.db, context.workspace.id)),
  )

export const syncSocialConnections = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .handler(
    ({ context }): Promise<Array<SocialConnection>> =>
      withSocialErrors(async () =>
        connections.syncWorkspaceConnections(
          context.db,
          getTregClient(),
          context.workspace.id,
          new Date(),
          getInstagramNativeConfig(),
          await getZernioClientForWorkspace(context.db, context.workspace.id),
        ),
      ),
  )

export const startSocialConnection = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator(startSocialConnectionSchema)
  .handler(
    ({ context, data }): Promise<StartedChannelConnection> =>
      withSocialErrors(async () =>
        connections.startChannelConnection(
          context.db,
          getTregClient(),
          {
            organizationId: context.workspace.id,
            workspaceName: context.workspace.name,
            userId: context.user.id,
            channel: data.channel,
            capability: data.capability,
          },
          new Date(),
          getInstagramNativeConfig(),
          await getZernioClientForWorkspace(context.db, context.workspace.id),
          getServerEnv().INSTAGRAM_PROVIDER,
        ),
      ),
  )

export const pollSocialConnection = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator(pollSocialConnectionSchema)
  .handler(async ({ context, data }): Promise<PolledChannelConnection> => {
    const result = await withSocialErrors(() =>
      connections.pollChannelConnection(
        context.db,
        getTregClient(),
        context.workspace.id,
        data.channel,
      ),
    )
    if (!result) throw notFound()
    return result
  })

export const listSocialResources = createServerFn({ method: 'GET' })
  .middleware([authMiddleware])
  .validator(pollSocialConnectionSchema)
  .handler(
    ({ context, data }): Promise<Array<SocialResourceOption>> =>
      withSocialErrors(() =>
        connections.listChannelResources(
          context.db,
          getTregClient(),
          context.workspace.id,
          data.channel,
        ),
      ),
  )

export const selectSocialResource = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator(selectSocialResourceSchema)
  .handler(
    ({ context, data }): Promise<SocialConnection> =>
      withSocialErrors(() =>
        connections.selectChannelResource(context.db, getTregClient(), {
          organizationId: context.workspace.id,
          channel: data.channel,
          resourceRef: data.resourceRef,
          resourceName: data.resourceName,
        }),
      ),
  )

export const disconnectSocialConnection = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator(disconnectSocialConnectionSchema)
  .handler(async ({ context, data }): Promise<{ disconnected: boolean }> => {
    const disconnected = await withSocialErrors(async () =>
      connections.disconnectChannel(
        context.db,
        getTregClient(),
        context.workspace.id,
        data.channel,
        await getZernioClientForWorkspace(context.db, context.workspace.id),
      ),
    )
    return { disconnected }
  })

export const listItemPublishJobs = createServerFn({ method: 'GET' })
  .middleware([authMiddleware])
  .validator(listItemPublishJobsSchema)
  .handler(
    ({ context, data }): Promise<Array<SocialPublishJob>> =>
      publishing.listItemPublishJobs(context.db, context.workspace.id, data.itemId),
  )

export const publishContentItem = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator(publishContentItemSchema)
  .handler(async ({ context, data }): Promise<PublishNowResult> => {
    const result = await withSocialErrors(async () =>
      publishing.publishContentItemNow(
        {
          db: context.db,
          bucket: getMediaBucket(),
          treg: getTregClient(),
          instagramNative: getInstagramNativeConfig(),
          zernio: await getZernioClientForWorkspace(context.db, context.workspace.id),
        },
        {
          organizationId: context.workspace.id,
          itemId: data.itemId,
          userId: context.user.id,
          trigger: 'manual',
          options: data.options,
        },
      ),
    )
    if (!result) throw notFound()
    return result
  })

export const pollPublishJob = createServerFn({ method: 'POST' })
  .middleware([authMiddleware])
  .validator(pollPublishJobSchema)
  .handler(async ({ context, data }): Promise<PublishNowResult> => {
    const result = await withSocialErrors(async () =>
      publishing.pollPublishJob(
        {
          db: context.db,
          bucket: getMediaBucket(),
          treg: getTregClient(),
          instagramNative: getInstagramNativeConfig(),
          zernio: await getZernioClientForWorkspace(context.db, context.workspace.id),
        },
        context.workspace.id,
        data.jobId,
      ),
    )
    if (!result) throw notFound()
    return result
  })
