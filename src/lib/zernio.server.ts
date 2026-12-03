/**
 * HTTP client and adapters for Zernio (https://docs.zernio.com). Server-only
 * and free of TanStack Start / Cloudflare runtime imports so every call path
 * can be unit-tested against in-memory D1 with an injectable `fetch`.
 *
 * Uses Zernio's multi-tenant model: one Zernio profile per Zora workspace
 * (`externalId = organizationId`), with accounts connected into that profile
 * via `GET /v1/connect/{platform}`, media uploaded via `POST /v1/media/presign`,
 * publishing via `POST /v1/posts`, and analytics via `GET /v1/analytics`.
 */
import { and, eq } from 'drizzle-orm'
import type { Database } from '../db/client.server'
import { socialConnection, workspaceSocialCredential } from '../db/schema'
import { assetKind } from './content-assets'
import type { ContentFormat } from './content'
import { decryptToken, encryptToken } from './instagram-native.server'
import type {
  SocialChannel,
  SocialConnection,
  SocialConnectionMeta,
  SocialPublishProviderState,
} from './social'
import type { PublishContext, PublishStepResult } from './social-publishers.server'
import { SocialPublishingError } from './treg.server'

export const DEFAULT_ZERNIO_BASE_URL = 'https://zernio.com/api/v1'
export const ZERNIO_CALLBACK_PATH = '/api/social/zernio/callback'

const DEFAULT_TIMEOUT_MS = 45_000
const PUBLISH_TIMEOUT_MS = 90_000
const UPLOAD_TIMEOUT_MS = 90_000

class ZernioTimeoutError extends SocialPublishingError {
  constructor() {
    super('Tempo esgotado ao falar com o provedor de redes sociais.')
    this.name = 'ZernioTimeoutError'
  }
}

class ZernioInProgressError extends SocialPublishingError {
  constructor() {
    super('A publicação ainda está sendo processada pelo provedor de redes sociais.')
    this.name = 'ZernioInProgressError'
  }
}

export type ZernioPlatform = 'instagram' | 'tiktok' | 'youtube' | 'linkedin' | 'twitter'

export function toZernioPlatform(channel: SocialChannel): ZernioPlatform {
  return channel === 'x' ? 'twitter' : channel
}

export function fromZernioPlatform(platform: string): SocialChannel | null {
  const normalized = platform.trim().toLowerCase()
  if (normalized === 'twitter' || normalized === 'x') return 'x'
  if (
    normalized === 'instagram' ||
    normalized === 'tiktok' ||
    normalized === 'youtube' ||
    normalized === 'linkedin'
  ) {
    return normalized
  }
  return null
}

export type ZernioAccount = {
  id: string
  platform: string
  username: string | null
  displayName: string | null
  isActive: boolean
  profileId: string | null
}

export type ZernioAccountHealth = {
  accountId: string
  platform: string
  username: string | null
  status: string
  canPost: boolean
  tokenValid: boolean
  needsReconnect: boolean
  issues: Array<string>
}

export type ZernioPostPlatformResult = {
  platform: string
  accountId: string | null
  status: string
  platformPostId: string | null
  platformPostUrl: string | null
  errorMessage: string | null
}

export type ZernioPostResult = {
  id: string
  status: string
  platforms: Array<ZernioPostPlatformResult>
}

export type ZernioAnalyticsPost = {
  id: string
  latePostId: string | null
  platform: string
  publishedAt: string | null
  platformPostUrl: string | null
  content: string | null
  mediaType: string | null
  likes: number | null
  comments: number | null
  shares: number | null
  saves: number | null
  clicks: number | null
  views: number | null
  reach: number | null
  raw: Record<string, unknown>
}

export type ZernioClientConfig = {
  apiKey?: string
  baseUrl?: string
  appUrl: string
  fetch?: typeof fetch
}

export type ZernioClient = {
  readonly baseUrl: string
  readonly appUrl: string
  ensureProfile(organizationId: string, name?: string): Promise<string>
  getConnectUrl(input: {
    platform: ZernioPlatform
    profileId: string
    state: string
  }): Promise<{ authUrl: string }>
  listAccounts(profileId: string): Promise<Array<ZernioAccount>>
  getAccountsHealth(profileId: string): Promise<Array<ZernioAccountHealth>>
  deleteAccount(accountId: string): Promise<void>
  uploadMedia(input: {
    filename: string
    contentType: string
    body: Uint8Array
  }): Promise<string>
  createPost(input: {
    content: string
    mediaItems?: Array<{ type: 'image' | 'video'; url: string }>
    platforms: Array<{
      platform: ZernioPlatform
      accountId: string
      platformSpecificData?: Record<string, unknown>
    }>
    publishNow: boolean
    idempotencyKey?: string
  }): Promise<ZernioPostResult>
  getPost(postId: string): Promise<ZernioPostResult>
  getAnalytics(input: {
    profileId: string
    platform?: ZernioPlatform
    fromDate?: string
    limit?: number
    page?: number
  }): Promise<Array<ZernioAnalyticsPost>>
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asString(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return null
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.round(value)
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim())
    if (Number.isFinite(parsed) && parsed >= 0) return Math.round(parsed)
  }
  return null
}

function parsePostResult(raw: unknown): ZernioPostResult {
  const root = asRecord(raw)
  const post = asRecord(root?.post) ?? root
  const id = asString(post?._id) ?? asString(post?.id)
  if (!id) {
    throw new SocialPublishingError('O Zernio não retornou o identificador da publicação.')
  }
  const rawPlatforms = Array.isArray(post?.platforms) ? post.platforms : []
  const platforms: Array<ZernioPostPlatformResult> = rawPlatforms
    .map((entry) => asRecord(entry))
    .filter((entry): entry is Record<string, unknown> => entry !== null)
    .map((entry) => ({
      platform: asString(entry.platform) ?? '',
      accountId: asString(entry.accountId) ?? asString(asRecord(entry.accountId)?._id),
      status: (asString(entry.status) ?? 'pending').toLowerCase(),
      platformPostId: asString(entry.platformPostId),
      platformPostUrl: asString(entry.platformPostUrl) ?? asString(entry.publishedUrl),
      errorMessage: asString(entry.errorMessage) ?? asString(entry.error),
    }))
  return {
    id,
    status: (asString(post?.status) ?? 'pending').toLowerCase(),
    platforms,
  }
}

export function createZernioClient(config: ZernioClientConfig): ZernioClient | null {
  const apiKey = config.apiKey?.trim()
  if (!apiKey) return null
  const baseUrl = (config.baseUrl?.trim() || DEFAULT_ZERNIO_BASE_URL).replace(/\/+$/, '')
  const appUrl = config.appUrl.replace(/\/+$/, '')
  const fetchImpl = config.fetch ?? fetch

  async function requestJson(
    path: string,
    options: {
      method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
      query?: Record<string, string | number | boolean | undefined | null>
      body?: Record<string, unknown>
      headers?: Record<string, string>
      timeoutMs?: number
    } = {},
  ): Promise<{ status: number; data: unknown }> {
    const cleanPath = path.startsWith('/') ? path : `/${path}`
    const url = new URL(`${baseUrl}${cleanPath}`)
    if (options.query) {
      for (const [k, v] of Object.entries(options.query)) {
        if (v === undefined || v === null) continue
        url.searchParams.set(k, String(v))
      }
    }

    const headers = new Headers(options.headers)
    headers.set('Authorization', `Bearer ${apiKey}`)
    let body: string | undefined
    if (options.body !== undefined) {
      headers.set('Content-Type', 'application/json')
      body = JSON.stringify(options.body)
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    try {
      const res = await fetchImpl(url.toString(), {
        method: options.method ?? 'GET',
        headers,
        body,
        signal: controller.signal,
      })
      const text = await res.text()
      let data: unknown = null
      if (text) {
        try {
          data = JSON.parse(text)
        } catch {
          data = text
        }
      }
      return { status: res.status, data }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new ZernioTimeoutError()
      }
      throw new SocialPublishingError('Falha de rede ao falar com o provedor de redes sociais.')
    } finally {
      clearTimeout(timer)
    }
  }

  function throwIfError(res: { status: number; data: unknown }, fallback: string) {
    if (res.status >= 200 && res.status < 300) return
    const obj = asRecord(res.data)
    if (res.status === 402 || asString(obj?.code) === 'PAYMENT_REQUIRED') {
      throw new SocialPublishingError(
        'O serviço de publicação em redes sociais está temporariamente indisponível. Avise o administrador.',
      )
    }
    const msg = asString(obj?.error) ?? asString(obj?.message) ?? fallback
    throw new SocialPublishingError(msg)
  }

  return {
    baseUrl,
    appUrl,

    async ensureProfile(organizationId: string, name?: string): Promise<string> {
      const created = await requestJson('/profiles', {
        method: 'POST',
        body: {
          name: name?.trim() || `Workspace ${organizationId.slice(0, 8)}`,
          externalId: organizationId,
        },
      })
      if (created.status >= 200 && created.status < 300) {
        const obj = asRecord(created.data)
        const profile = asRecord(obj?.profile) ?? obj
        const id = asString(profile?._id) ?? asString(profile?.id)
        if (id) return id
      }
      if (created.status === 409) {
        const obj = asRecord(created.data)
        const existingId = asString(asRecord(obj?.details)?.existingProfileId)
        if (existingId) return existingId
      }
      const listed = await requestJson('/profiles', {
        method: 'GET',
        query: { externalId: organizationId },
      })
      throwIfError(listed, 'Não foi possível criar o perfil de conexão no provedor.')
      const obj = asRecord(listed.data)
      const list = Array.isArray(obj?.profiles)
        ? obj.profiles
        : Array.isArray(listed.data)
          ? listed.data
          : []
      const match = list
        .map((item) => asRecord(item))
        .find((item) => item && asString(item.externalId) === organizationId)
      const fallback = asRecord(list[0])
      const id = asString(match?._id) ?? asString(fallback?._id)
      if (!id) {
        throw new SocialPublishingError('Não foi possível localizar o perfil do workspace no Zernio.')
      }
      return id
    },

    async getConnectUrl(input): Promise<{ authUrl: string }> {
      const redirect = new URL(`${appUrl}${ZERNIO_CALLBACK_PATH}`)
      redirect.searchParams.set('state', input.state)
      const res = await requestJson(`/connect/${encodeURIComponent(input.platform)}`, {
        method: 'GET',
        query: {
          profileId: input.profileId,
          redirect_url: redirect.toString(),
          welcome: true,
          brandName: 'Zora',
          logoUrl: `${appUrl}/icons/icon-192.png`,
        },
      })
      throwIfError(res, 'Não foi possível iniciar a conexão com a rede social.')
      const authUrl = asString(asRecord(res.data)?.authUrl)
      if (!authUrl) {
        throw new SocialPublishingError('O provedor não retornou a URL de autorização.')
      }
      return { authUrl }
    },

    async listAccounts(profileId: string): Promise<Array<ZernioAccount>> {
      const res = await requestJson('/accounts', { method: 'GET', query: { profileId } })
      throwIfError(res, 'Não foi possível listar as contas conectadas.')
      const obj = asRecord(res.data)
      const items = Array.isArray(obj?.accounts) ? obj.accounts : []
      return items
        .map((item) => asRecord(item))
        .filter((item): item is Record<string, unknown> => item !== null)
        .map((item) => ({
          id: asString(item._id) ?? asString(item.id) ?? '',
          platform: asString(item.platform) ?? '',
          username: asString(item.username),
          displayName: asString(item.displayName) ?? asString(item.name),
          isActive: item.isActive !== false,
          profileId: asString(item.profileId),
        }))
        .filter((item) => item.id.length > 0)
    },

    async getAccountsHealth(profileId: string): Promise<Array<ZernioAccountHealth>> {
      const res = await requestJson('/accounts/health', { method: 'GET', query: { profileId } })
      throwIfError(res, 'Não foi possível verificar a saúde das contas conectadas.')
      const obj = asRecord(res.data)
      const items = Array.isArray(obj?.accounts) ? obj.accounts : []
      return items
        .map((item) => asRecord(item))
        .filter((item): item is Record<string, unknown> => item !== null)
        .map((item) => ({
          accountId: asString(item.accountId) ?? asString(item._id) ?? '',
          platform: asString(item.platform) ?? '',
          username: asString(item.username),
          status: (asString(item.status) ?? 'healthy').toLowerCase(),
          canPost: item.canPost !== false,
          tokenValid: item.tokenValid !== false,
          needsReconnect: item.needsReconnect === true,
          issues: Array.isArray(item.issues)
            ? item.issues.filter((entry): entry is string => typeof entry === 'string')
            : [],
        }))
        .filter((item) => item.accountId.length > 0)
    },

    async deleteAccount(accountId: string): Promise<void> {
      const res = await requestJson(`/accounts/${encodeURIComponent(accountId)}`, {
        method: 'DELETE',
      })
      if (res.status === 404) return
      throwIfError(res, 'Não foi possível desconectar a conta no provedor.')
    },

    async uploadMedia(input): Promise<string> {
      const presign = await requestJson('/media/presign', {
        method: 'POST',
        body: {
          filename: input.filename,
          contentType: input.contentType,
        },
      })
      throwIfError(presign, 'Não foi possível preparar o envio da mídia.')
      const obj = asRecord(presign.data)
      const uploadUrl = asString(obj?.uploadUrl)
      const publicUrl = asString(obj?.publicUrl)
      if (!uploadUrl || !publicUrl) {
        throw new SocialPublishingError('Resposta inválida ao preparar o envio da mídia.')
      }

      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS)
      try {
        const putRes = await fetchImpl(uploadUrl, {
          method: 'PUT',
          headers: { 'Content-Type': input.contentType },
          body: input.body as BodyInit,
          signal: controller.signal,
        })
        if (!putRes.ok) {
          throw new SocialPublishingError(`Falha ao enviar mídia para publicação (HTTP ${putRes.status}).`)
        }
      } catch (error) {
        if (error instanceof SocialPublishingError) throw error
        throw new SocialPublishingError('Falha de rede ao enviar a mídia para publicação.')
      } finally {
        clearTimeout(timer)
      }
      return publicUrl
    },

    async createPost(input): Promise<ZernioPostResult> {
      const res = await requestJson('/posts', {
        method: 'POST',
        timeoutMs: PUBLISH_TIMEOUT_MS,
        headers: input.idempotencyKey ? { 'Idempotency-Key': input.idempotencyKey } : undefined,
        body: {
          content: input.content,
          ...(input.mediaItems && input.mediaItems.length > 0 ? { mediaItems: input.mediaItems } : {}),
          platforms: input.platforms,
          publishNow: input.publishNow,
        },
      })
      // 409 can mean either:
      // 1) duplicate content within 24h (`details.existingPostId`) -> fetch it, or
      // 2) an in-flight idempotent request still executing on Zernio -> keep polling.
      if (res.status === 409) {
        const existingId = asString(asRecord(asRecord(res.data)?.details)?.existingPostId)
        if (existingId) {
          return this.getPost(existingId)
        }
        if (input.idempotencyKey) {
          throw new ZernioInProgressError()
        }
      }
      if (res.status !== 207) {
        throwIfError(res, 'Não foi possível publicar na rede social.')
      }
      return parsePostResult(res.data)
    },

    async getPost(postId: string): Promise<ZernioPostResult> {
      const res = await requestJson(`/posts/${encodeURIComponent(postId)}`, { method: 'GET' })
      throwIfError(res, 'Não foi possível consultar o status da publicação.')
      return parsePostResult(res.data)
    },

    async getAnalytics(input): Promise<Array<ZernioAnalyticsPost>> {
      const res = await requestJson('/analytics', {
        method: 'GET',
        query: {
          profileId: input.profileId,
          platform: input.platform,
          fromDate: input.fromDate,
          limit: input.limit ?? 50,
          page: input.page ?? 1,
        },
      })
      throwIfError(res, 'Não foi possível consultar as métricas no provedor.')
      const obj = asRecord(res.data)
      const items = Array.isArray(obj?.posts) ? obj.posts : []
      return items
        .map((item) => asRecord(item))
        .filter((item): item is Record<string, unknown> => item !== null)
        .map((item) => {
          const analytics = asRecord(item.analytics) ?? {}
          return {
            id: asString(item._id) ?? asString(item.id) ?? '',
            latePostId: asString(item.latePostId),
            platform: asString(item.platform) ?? '',
            publishedAt: asString(item.publishedAt),
            platformPostUrl: asString(item.platformPostUrl) ?? asString(item.url),
            content: asString(item.content) ?? asString(item.caption),
            mediaType: asString(item.mediaType),
            likes: asNumber(analytics.likes),
            comments: asNumber(analytics.comments),
            shares: asNumber(analytics.shares),
            saves: asNumber(analytics.saves),
            clicks: asNumber(analytics.clicks),
            views: asNumber(analytics.views) ?? asNumber(analytics.impressions),
            reach: asNumber(analytics.reach),
            raw: item,
          }
        })
        .filter((item) => item.id.length > 0)
    },
  }
}

// ---------------------------------------------------------------------------
// OAuth callback handler
// ---------------------------------------------------------------------------

export type CompletedZernioOAuth =
  | { ok: true; connection: SocialConnection; organizationId: string }
  | { ok: false; message: string; organizationId: string | null }

export async function completeZernioOAuthCallback(
  db: Database,
  client: ZernioClient,
  input: {
    state: string | null
    connected: string | null
    accountId: string | null
    username: string | null
    profileId: string | null
    error: string | null
  },
  now: Date = new Date(),
): Promise<CompletedZernioOAuth> {
  const state = input.state?.trim()
  if (!state) {
    return { ok: false, message: 'Parâmetro state ausente no retorno da autorização.', organizationId: null }
  }

  const [pending] = await db
    .select()
    .from(socialConnection)
    .where(and(eq(socialConnection.provider, 'zernio'), eq(socialConnection.pendingState, state)))
    .limit(1)

  if (!pending) {
    return {
      ok: false,
      message: 'Autorização expirada ou inválida. Volte ao Zora e clique em Conectar novamente.',
      organizationId: null,
    }
  }

  const markFailed = async (message: string): Promise<CompletedZernioOAuth> => {
    const meta: SocialConnectionMeta = { ...pending.accountMeta, lastError: message }
    await db
      .update(socialConnection)
      .set({ status: 'error', pendingState: null, accountMeta: meta, updatedAt: now })
      .where(eq(socialConnection.id, pending.id))
    return { ok: false, message, organizationId: pending.organizationId }
  }

  if (input.error) {
    return markFailed(`Autorização não concluída: ${input.error}`)
  }

  const profileId = input.profileId?.trim() || pending.accountMeta.zernioProfileId || null
  let accountId = input.accountId?.trim() || null
  let username = input.username?.trim() || null

  // If callback omitted accountId/username, look up the newly connected account in the profile.
  if ((!accountId || !username) && profileId) {
    try {
      const accounts = await client.listAccounts(profileId)
      const targetPlatform = toZernioPlatform(pending.channel)
      const match =
        (accountId ? accounts.find((a) => a.id === accountId) : null) ??
        accounts.find((a) => a.platform.toLowerCase() === targetPlatform && a.isActive) ??
        accounts.find((a) => a.platform.toLowerCase() === targetPlatform)
      if (match) {
        accountId = match.id
        username = match.username ?? match.displayName ?? username
      }
    } catch {
      // Keep whatever callback params we have.
    }
  }

  if (!accountId) {
    return markFailed('Nenhuma conta foi conectada. Tente novamente em Conexões.')
  }

  const displayName = username
    ? pending.channel === 'instagram' || pending.channel === 'x' || pending.channel === 'tiktok'
      ? `@${username.replace(/^@/, '')}`
      : username
    : pending.channel

  const meta: SocialConnectionMeta = {
    capabilities: ['post', 'insights'],
    scopesInReview: [],
    reviewNote: null,
    health: 'ok',
    connectGuidance: null,
    lastError: null,
    zernioProfileId: profileId,
  }

  const [saved] = await db
    .update(socialConnection)
    .set({
      provider: 'zernio',
      externalSecretId: null,
      status: 'connected',
      pendingState: null,
      accountId,
      accountName: displayName,
      accountMeta: meta,
      updatedAt: now,
    })
    .where(eq(socialConnection.id, pending.id))
    .returning()

  return {
    ok: true,
    organizationId: pending.organizationId,
    connection: {
      id: saved!.id,
      organizationId: saved!.organizationId,
      channel: saved!.channel,
      provider: saved!.provider,
      externalSecretId: saved!.externalSecretId,
      externalToolName: saved!.externalToolName,
      status: saved!.status,
      accountId: saved!.accountId,
      accountName: saved!.accountName,
      accountMeta: saved!.accountMeta,
      connectedById: saved!.connectedById,
      createdAt: saved!.createdAt,
      updatedAt: saved!.updatedAt,
    },
  }
}

// ---------------------------------------------------------------------------
// Publisher adapter for `provider = 'zernio'`
// ---------------------------------------------------------------------------

function buildZernioPlatformSpecificData(
  ctx: PublishContext,
): Record<string, string | number | boolean> | undefined {
  if (ctx.connection.channel === 'instagram') {
    if (ctx.item.format === 'story') return { contentType: 'story' }
    return undefined
  }
  if (ctx.connection.channel === 'youtube') {
    return {
      title: ctx.item.title.slice(0, 100),
      visibility: ctx.options.youtube?.privacyStatus ?? 'public',
      madeForKids: ctx.options.youtube?.selfDeclaredMadeForKids ?? false,
    }
  }
  if (ctx.connection.channel === 'tiktok') {
    return {
      privacy_level: ctx.options.tiktok?.privacyLevel ?? 'PUBLIC_TO_EVERYONE',
      allow_comment: !(ctx.options.tiktok?.disableComment ?? false),
      allow_duet: !(ctx.options.tiktok?.disableDuet ?? false),
      allow_stitch: !(ctx.options.tiktok?.disableStitch ?? false),
    }
  }
  return undefined
}

function mapZernioPostToStepResult(
  channel: SocialChannel,
  post: ZernioPostResult,
  prevState: SocialPublishProviderState,
): PublishStepResult {
  const targetPlatform = toZernioPlatform(channel)
  const entry =
    post.platforms.find((p) => p.platform.toLowerCase() === targetPlatform) ?? post.platforms[0]
  const status = entry?.status ?? post.status
  const nextState: SocialPublishProviderState = {
    ...prevState,
    zernioPostId: post.id,
    zernioPendingRequest: undefined,
  }

  if (status === 'published') {
    return {
      status: 'published',
      remotePostId: entry?.platformPostId ?? post.id,
      publishedUrl: entry?.platformPostUrl ?? null,
      providerState: nextState,
    }
  }
  if (status === 'failed' || post.status === 'failed') {
    throw new SocialPublishingError(
      entry?.errorMessage ?? 'A rede social recusou a publicação. Verifique a conta e a mídia.',
    )
  }
  return {
    status: 'processing',
    stage: 'Processando publicação na rede social…',
    nextPollDelayMs: 15_000,
    providerState: nextState,
  }
}

export async function publishViaZernio(
  client: ZernioClient,
  ctx: PublishContext,
): Promise<PublishStepResult> {
  const accountId = ctx.connection.accountId?.trim()
  if (!accountId) {
    throw new SocialPublishingError('Conta conectada sem identificador. Reconecte em Conexões.')
  }

  const mediaAssets = ctx.assets.filter((asset) => {
    const kind = assetKind(asset.contentType)
    return kind === 'image' || kind === 'video'
  })

  const mediaItems: Array<{ type: 'image' | 'video'; url: string }> = []
  for (const asset of mediaAssets.slice(0, 10)) {
    const kind = assetKind(asset.contentType)
    if (kind !== 'image' && kind !== 'video') continue
    const bytes = await ctx.readAssetBytes(asset)
    const publicUrl = await client.uploadMedia({
      filename: asset.filename,
      contentType: asset.contentType,
      body: bytes,
    })
    mediaItems.push({ type: kind, url: publicUrl })
  }

  const platformSpecificData = buildZernioPlatformSpecificData(ctx)
  const createInput = {
    content: ctx.item.body.trim(),
    mediaItems: mediaItems.length > 0 ? mediaItems : undefined,
    platforms: [
      {
        platform: toZernioPlatform(ctx.connection.channel),
        accountId,
        ...(platformSpecificData ? { platformSpecificData } : {}),
      },
    ],
    publishNow: true,
    idempotencyKey: `zora-${ctx.jobId}`,
  }

  try {
    const post = await client.createPost(createInput)
    return mapZernioPostToStepResult(ctx.connection.channel, post, {})
  } catch (error) {
    if (error instanceof ZernioTimeoutError || error instanceof ZernioInProgressError) {
      return {
        status: 'processing',
        stage: 'Aguardando confirmação da publicação na rede social…',
        nextPollDelayMs: 15_000,
        providerState: {
          zernioPendingRequest: {
            idempotencyKey: createInput.idempotencyKey,
            content: createInput.content,
            mediaItems: createInput.mediaItems,
            platforms: createInput.platforms,
            publishNow: createInput.publishNow,
          },
        },
      }
    }
    throw error
  }
}

export async function pollZernioPost(
  client: ZernioClient,
  channel: SocialChannel,
  prevState: SocialPublishProviderState,
): Promise<PublishStepResult> {
  const postId = prevState.zernioPostId
  if (postId) {
    const post = await client.getPost(postId)
    return mapZernioPostToStepResult(channel, post, prevState)
  }

  const pending = prevState.zernioPendingRequest
  if (pending) {
    try {
      const post = await client.createPost({
        content: pending.content,
        mediaItems: pending.mediaItems,
        platforms: pending.platforms.map((entry) => ({
          platform: entry.platform as ZernioPlatform,
          accountId: entry.accountId,
          ...(entry.platformSpecificData ? { platformSpecificData: entry.platformSpecificData } : {}),
        })),
        publishNow: pending.publishNow,
        idempotencyKey: pending.idempotencyKey,
      })
      return mapZernioPostToStepResult(channel, post, prevState)
    } catch (error) {
      if (error instanceof ZernioTimeoutError || error instanceof ZernioInProgressError) {
        return {
          status: 'processing',
          stage: 'Aguardando confirmação da publicação na rede social…',
          nextPollDelayMs: 15_000,
          providerState: prevState,
        }
      }
      throw error
    }
  }

  throw new SocialPublishingError('Identificador da publicação ausente para acompanhamento.')
}

export function inferZernioFormat(
  channel: SocialChannel,
  mediaType: string | null,
): ContentFormat {
  const mt = (mediaType ?? '').toLowerCase()
  if (channel === 'instagram') {
    if (mt.includes('story')) return 'story'
    if (mt.includes('reel') || mt.includes('video')) return 'reel'
    if (mt.includes('carousel')) return 'carousel'
  }
  if (channel === 'tiktok' || channel === 'youtube') return 'reel'
  return 'post'
}

// ---------------------------------------------------------------------------
// Workspace BYOK (Bring Your Own Key) encrypted storage & resolution
// ---------------------------------------------------------------------------

export type WorkspaceZernioByokInfo = {
  hasCustomKey: boolean
  keyHint: string | null
}

export function maskZernioApiKey(apiKey: string): string {
  const trimmed = apiKey.trim()
  if (trimmed.length <= 8) return '••••'
  const prefix = trimmed.slice(0, 3)
  const suffix = trimmed.slice(-4)
  return `${prefix}••••${suffix}`
}

export async function getWorkspaceZernioByokInfo(
  db: Database,
  organizationId: string,
): Promise<WorkspaceZernioByokInfo> {
  const [row] = await db
    .select({ keyHint: workspaceSocialCredential.keyHint })
    .from(workspaceSocialCredential)
    .where(
      and(
        eq(workspaceSocialCredential.organizationId, organizationId),
        eq(workspaceSocialCredential.provider, 'zernio'),
      ),
    )
    .limit(1)
  return row ? { hasCustomKey: true, keyHint: row.keyHint } : { hasCustomKey: false, keyHint: null }
}

/**
 * Validates a workspace's own Zernio API key against `GET /v1/profiles`,
 * encrypts it with AES-256-GCM, and saves it for that workspace.
 */
export async function saveWorkspaceZernioApiKey(
  db: Database,
  input: {
    organizationId: string
    userId: string
    apiKey: string
    encryptionSecret: string
    baseUrl?: string
    appUrl: string
    fetch?: typeof fetch
  },
  now: Date = new Date(),
): Promise<WorkspaceZernioByokInfo> {
  const trimmed = input.apiKey.trim()
  if (trimmed.length < 10) {
    throw new SocialPublishingError('Chave da Zernio inválida. Cole a API key completa.')
  }

  // Verify the key works before persisting.
  const baseUrl = (input.baseUrl?.trim() || DEFAULT_ZERNIO_BASE_URL).replace(/\/+$/, '')
  const fetchImpl = input.fetch ?? fetch
  let res: Response
  try {
    res = await fetchImpl(`${baseUrl}/profiles`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${trimmed}` },
    })
  } catch {
    throw new SocialPublishingError('Não foi possível validar a chave com a Zernio agora.')
  }
  if (res.status === 401 || res.status === 403) {
    throw new SocialPublishingError('A chave da Zernio foi recusada. Verifique se ela está ativa.')
  }
  if (!res.ok) {
    throw new SocialPublishingError(`Não foi possível validar a chave da Zernio (HTTP ${res.status}).`)
  }

  const encrypted = await encryptToken(trimmed, input.encryptionSecret)
  const keyHint = maskZernioApiKey(trimmed)

  await db
    .insert(workspaceSocialCredential)
    .values({
      organizationId: input.organizationId,
      provider: 'zernio',
      apiKeyEncrypted: encrypted,
      keyHint,
      updatedById: input.userId,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [workspaceSocialCredential.organizationId, workspaceSocialCredential.provider],
      set: {
        apiKeyEncrypted: encrypted,
        keyHint,
        updatedById: input.userId,
        updatedAt: now,
      },
    })

  return { hasCustomKey: true, keyHint }
}

export async function removeWorkspaceZernioApiKey(
  db: Database,
  organizationId: string,
): Promise<WorkspaceZernioByokInfo> {
  await db
    .delete(workspaceSocialCredential)
    .where(
      and(
        eq(workspaceSocialCredential.organizationId, organizationId),
        eq(workspaceSocialCredential.provider, 'zernio'),
      ),
    )
  return { hasCustomKey: false, keyHint: null }
}

/**
 * Resolves the Zernio client for a workspace: prefers the workspace's own BYOK
 * key if configured, otherwise falls back to the platform-wide `ZERNIO_API_KEY`.
 */
export async function resolveWorkspaceZernioClient(
  db: Database,
  input: {
    organizationId: string
    encryptionSecret: string
    systemApiKey?: string
    baseUrl?: string
    appUrl: string
    fetch?: typeof fetch
  },
): Promise<ZernioClient | null> {
  const [row] = await db
    .select({ apiKeyEncrypted: workspaceSocialCredential.apiKeyEncrypted })
    .from(workspaceSocialCredential)
    .where(
      and(
        eq(workspaceSocialCredential.organizationId, input.organizationId),
        eq(workspaceSocialCredential.provider, 'zernio'),
      ),
    )
    .limit(1)

  if (row) {
    const customKey = await decryptToken(row.apiKeyEncrypted, input.encryptionSecret)
    return createZernioClient({
      apiKey: customKey,
      baseUrl: input.baseUrl,
      appUrl: input.appUrl,
      fetch: input.fetch,
    })
  }

  return createZernioClient({
    apiKey: input.systemApiKey,
    baseUrl: input.baseUrl,
    appUrl: input.appUrl,
    fetch: input.fetch,
  })
}

export async function resolveZernioClientForPendingState(
  db: Database,
  state: string | null,
  input: {
    encryptionSecret: string
    systemApiKey?: string
    baseUrl?: string
    appUrl: string
    fetch?: typeof fetch
  },
): Promise<ZernioClient | null> {
  const trimmed = state?.trim()
  if (trimmed) {
    const [pending] = await db
      .select({ organizationId: socialConnection.organizationId })
      .from(socialConnection)
      .where(and(eq(socialConnection.provider, 'zernio'), eq(socialConnection.pendingState, trimmed)))
      .limit(1)
    if (pending) {
      return resolveWorkspaceZernioClient(db, {
        organizationId: pending.organizationId,
        ...input,
      })
    }
  }
  return createZernioClient({
    apiKey: input.systemApiKey,
    baseUrl: input.baseUrl,
    appUrl: input.appUrl,
    fetch: input.fetch,
  })
}
