/**
 * First-party Meta / Instagram API with Instagram Login integration
 * (`graph.instagram.com`). Server-only and free of TanStack Start / Cloudflare
 * runtime imports so every path can be unit-tested against in-memory D1 with
 * an injectable `fetch`.
 *
 * Uses Web Crypto API (`crypto.subtle`) for:
 * - AES-256-GCM encryption of stored long-lived Instagram access tokens.
 * - HMAC-SHA256 signed temporary public media URLs (`/api/public-media/:id`)
 *   so Meta's servers can fetch images/videos directly from Zora's R2 bucket
 *   without third-party media hosting.
 */
import { and, eq } from 'drizzle-orm'
import type { Database } from '../db/client.server'
import { socialConnection, socialOauthToken } from '../db/schema'
import type { SocialConnection, SocialConnectionMeta } from './social'
import { SocialPublishingError, TregApiError } from './treg.server'
import type { TregClient, TregToolCallResult } from './treg.server'

export const INSTAGRAM_GRAPH_VERSION = 'v22.0'
export const INSTAGRAM_GRAPH_BASE_URL = `https://graph.instagram.com/${INSTAGRAM_GRAPH_VERSION}`
export const INSTAGRAM_OAUTH_AUTHORIZE_URL = 'https://www.instagram.com/oauth/authorize'
export const INSTAGRAM_OAUTH_TOKEN_URL = 'https://api.instagram.com/oauth/access_token'
export const INSTAGRAM_LONG_LIVED_TOKEN_URL = 'https://graph.instagram.com/access_token'
export const INSTAGRAM_REFRESH_TOKEN_URL = 'https://graph.instagram.com/refresh_access_token'

export const INSTAGRAM_CALLBACK_PATH = '/api/social/instagram/callback'
export const INSTAGRAM_DATA_DELETION_PATH = '/api/social/instagram/data-deletion'
export const DATA_DELETION_STATUS_PATH = '/data-deletion'
export const PUBLIC_MEDIA_PATH_PREFIX = '/api/public-media'

export const INSTAGRAM_NATIVE_SCOPES = [
  'instagram_business_basic',
  'instagram_business_content_publish',
  'instagram_business_manage_insights',
] as const

const TOKEN_REFRESH_WINDOW_MS = 14 * 24 * 60 * 60 * 1000
const DEFAULT_MEDIA_URL_TTL_SECONDS = 30 * 60
const DEFAULT_TIMEOUT_MS = 45_000

export type InstagramNativeConfig = {
  appId: string
  appSecret: string
  appUrl: string
  encryptionSecret: string
  fetch?: typeof fetch
}

export function createInstagramNativeConfig(input: {
  appId?: string
  appSecret?: string
  appUrl: string
  encryptionSecret: string
  fetch?: typeof fetch
}): InstagramNativeConfig | null {
  const appId = input.appId?.trim()
  const appSecret = input.appSecret?.trim()
  if (!appId || !appSecret) return null
  return {
    appId,
    appSecret,
    appUrl: input.appUrl.replace(/\/+$/, ''),
    encryptionSecret: input.encryptionSecret,
    fetch: input.fetch,
  }
}

export function instagramRedirectUri(appUrl: string): string {
  return `${appUrl.replace(/\/+$/, '')}${INSTAGRAM_CALLBACK_PATH}`
}

// ---------------------------------------------------------------------------
// Web Crypto helpers (AES-256-GCM + HMAC-SHA256)
// ---------------------------------------------------------------------------

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4)
  const binary = atob(padded)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i)
  return out
}

async function deriveAesKey(secret: string, purpose: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`${purpose}:${secret}`),
  )
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

async function deriveHmacKey(secret: string, purpose: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(`${purpose}:${secret}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  )
}

export async function encryptToken(plaintext: string, secret: string): Promise<string> {
  const key = await deriveAesKey(secret, 'zora-social-oauth-token-v1')
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      new TextEncoder().encode(plaintext),
    ),
  )
  return `v1.${toBase64Url(iv)}.${toBase64Url(ciphertext)}`
}

export async function decryptToken(encoded: string, secret: string): Promise<string> {
  const parts = encoded.split('.')
  if (parts.length !== 3 || parts[0] !== 'v1') {
    throw new SocialPublishingError('Credencial do Instagram inválida. Reconecte a conta em Conexões.')
  }
  const key = await deriveAesKey(secret, 'zora-social-oauth-token-v1')
  const iv = fromBase64Url(parts[1]!)
  const ciphertext = fromBase64Url(parts[2]!)
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      key,
      ciphertext as BufferSource,
    )
    return new TextDecoder().decode(plain)
  } catch {
    throw new SocialPublishingError('Não foi possível ler o token do Instagram. Reconecte em Conexões.')
  }
}

function publicMediaPayload(organizationId: string, assetId: string, exp: number): Uint8Array {
  return new TextEncoder().encode(`public-media:v1:${organizationId}:${assetId}:${exp}`)
}

/**
 * Generates a short-lived HMAC-signed HTTPS URL for an R2 asset so Meta's
 * servers can fetch images/videos directly during Instagram container creation.
 */
export async function signPublicMediaUrl(input: {
  appUrl: string
  secret: string
  organizationId: string
  assetId: string
  ttlSeconds?: number
  now?: Date
}): Promise<string> {
  const parsed = new URL(input.appUrl)
  if (
    parsed.protocol !== 'https:' ||
    parsed.hostname === 'localhost' ||
    parsed.hostname === '127.0.0.1'
  ) {
    throw new SocialPublishingError(
      'A API oficial do Instagram exige uma URL pública HTTPS para baixar as mídias. Teste em produção ou via túnel HTTPS.',
    )
  }
  const nowSec = Math.floor((input.now ?? new Date()).getTime() / 1000)
  const exp = nowSec + (input.ttlSeconds ?? DEFAULT_MEDIA_URL_TTL_SECONDS)
  const key = await deriveHmacKey(input.secret, 'zora-public-media-v1')
  const sig = new Uint8Array(
    await crypto.subtle.sign(
      'HMAC',
      key,
      publicMediaPayload(input.organizationId, input.assetId, exp) as BufferSource,
    ),
  )
  const base = input.appUrl.replace(/\/+$/, '')
  const params = new URLSearchParams({
    org: input.organizationId,
    exp: String(exp),
    sig: toBase64Url(sig),
  })
  return `${base}${PUBLIC_MEDIA_PATH_PREFIX}/${encodeURIComponent(input.assetId)}?${params.toString()}`
}

export async function verifyPublicMediaSignature(input: {
  secret: string
  organizationId: string
  assetId: string
  exp: number
  sig: string
  now?: Date
}): Promise<boolean> {
  const nowSec = Math.floor((input.now ?? new Date()).getTime() / 1000)
  if (!Number.isFinite(input.exp) || input.exp < nowSec) return false
  let sigBytes: Uint8Array
  try {
    sigBytes = fromBase64Url(input.sig)
  } catch {
    return false
  }
  const key = await deriveHmacKey(input.secret, 'zora-public-media-v1')
  return crypto.subtle.verify(
    'HMAC',
    key,
    sigBytes as BufferSource,
    publicMediaPayload(input.organizationId, input.assetId, input.exp) as BufferSource,
  )
}

// ---------------------------------------------------------------------------
// OAuth flow (Instagram API with Instagram Login)
// ---------------------------------------------------------------------------

export function buildInstagramAuthorizeUrl(config: InstagramNativeConfig, state: string): string {
  const url = new URL(INSTAGRAM_OAUTH_AUTHORIZE_URL)
  url.searchParams.set('force_reauth', 'true')
  url.searchParams.set('client_id', config.appId)
  url.searchParams.set('redirect_uri', instagramRedirectUri(config.appUrl))
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('scope', INSTAGRAM_NATIVE_SCOPES.join(','))
  url.searchParams.set('state', state)
  return url.toString()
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
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim())
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

function extractMetaError(payload: unknown): {
  message: string | null
  code: number | null
  subcode: number | null
} {
  const obj = asRecord(payload)
  if (!obj) return { message: null, code: null, subcode: null }
  const err = asRecord(obj.error)
  if (err) {
    return {
      message: asString(err.error_user_msg) ?? asString(err.message),
      code: asNumber(err.code),
      subcode: asNumber(err.error_subcode),
    }
  }
  return {
    message: asString(obj.error_message) ?? asString(obj.error_description),
    code: asNumber(obj.code),
    subcode: null,
  }
}

async function fetchJson(
  fetchImpl: typeof fetch,
  url: string,
  init?: RequestInit,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<{ status: number; headers: Headers; data: unknown }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal })
    const text = await response.text()
    let data: unknown = null
    if (text) {
      try {
        data = JSON.parse(text)
      } catch {
        data = text
      }
    }
    return { status: response.status, headers: response.headers, data }
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new SocialPublishingError('Tempo esgotado ao falar com a API do Instagram. Tente novamente.')
    }
    throw new SocialPublishingError('Falha de rede ao falar com a API do Instagram.')
  } finally {
    clearTimeout(timer)
  }
}

export type CompletedInstagramOAuth =
  | { ok: true; connection: SocialConnection; organizationId: string }
  | { ok: false; message: string; organizationId: string | null }

/**
 * Completes the OAuth redirect from Instagram: validates `state` against the
 * workspace's pending `social_connection`, exchanges the code for a 60-day
 * long-lived token, encrypts and saves it, and marks the connection `connected`.
 */
export async function completeInstagramOAuthCallback(
  db: Database,
  config: InstagramNativeConfig,
  input: {
    state: string | null
    code: string | null
    error: string | null
    errorDescription: string | null
  },
  now: Date = new Date(),
): Promise<CompletedInstagramOAuth> {
  const state = input.state?.trim()
  if (!state) {
    return { ok: false, message: 'Parâmetro state ausente no retorno do Instagram.', organizationId: null }
  }

  const [pending] = await db
    .select()
    .from(socialConnection)
    .where(and(eq(socialConnection.channel, 'instagram'), eq(socialConnection.pendingState, state)))
    .limit(1)

  if (!pending) {
    return {
      ok: false,
      message: 'Autorização expirada ou inválida. Volte ao Zora e clique em Conectar novamente.',
      organizationId: null,
    }
  }

  const markFailed = async (message: string): Promise<CompletedInstagramOAuth> => {
    const meta: SocialConnectionMeta = {
      ...pending.accountMeta,
      lastError: message,
    }
    await db
      .update(socialConnection)
      .set({ status: 'error', pendingState: null, accountMeta: meta, updatedAt: now })
      .where(eq(socialConnection.id, pending.id))
    return { ok: false, message, organizationId: pending.organizationId }
  }

  if (input.error) {
    const reason =
      input.error === 'access_denied'
        ? 'Autorização cancelada no Instagram.'
        : (input.errorDescription ?? input.error)
    return markFailed(reason)
  }

  // Instagram appends `#_` to the authorization code in some flows.
  const code = input.code?.replace(/#_$/, '').trim()
  if (!code) {
    return markFailed('Código de autorização ausente no retorno do Instagram.')
  }

  const fetchImpl = config.fetch ?? fetch

  // 1. Exchange code -> short-lived Instagram user access token.
  const form = new URLSearchParams({
    client_id: config.appId,
    client_secret: config.appSecret,
    grant_type: 'authorization_code',
    redirect_uri: instagramRedirectUri(config.appUrl),
    code,
  })
  const shortRes = await fetchJson(fetchImpl, INSTAGRAM_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  })
  if (shortRes.status < 200 || shortRes.status >= 300) {
    const metaErr = extractMetaError(shortRes.data)
    return markFailed(
      metaErr.message ?? 'Não foi possível concluir a troca de código com o Instagram.',
    )
  }
  const shortObj = asRecord(shortRes.data)
  const shortToken = asString(shortObj?.access_token)
  const shortUserId = asString(shortObj?.user_id)
  const rawPerms = Array.isArray(shortObj?.permissions)
    ? shortObj.permissions.filter((p): p is string => typeof p === 'string')
    : [...INSTAGRAM_NATIVE_SCOPES]

  if (!shortToken) {
    return markFailed('O Instagram não retornou o token de acesso.')
  }

  // 2. Exchange short-lived -> 60-day long-lived token (best-effort fallback to short if exchange fails).
  let accessToken = shortToken
  let expiresAt = new Date(now.getTime() + 60 * 60 * 1000)
  const longUrl = new URL(INSTAGRAM_LONG_LIVED_TOKEN_URL)
  longUrl.searchParams.set('grant_type', 'ig_exchange_token')
  longUrl.searchParams.set('client_secret', config.appSecret)
  longUrl.searchParams.set('access_token', shortToken)
  const longRes = await fetchJson(fetchImpl, longUrl.toString(), { method: 'GET' })
  if (longRes.status >= 200 && longRes.status < 300) {
    const longObj = asRecord(longRes.data)
    const longToken = asString(longObj?.access_token)
    const expiresIn = asNumber(longObj?.expires_in)
    if (longToken) {
      accessToken = longToken
      if (expiresIn && expiresIn > 0) {
        expiresAt = new Date(now.getTime() + expiresIn * 1000)
      }
    }
  }

  // 3. Fetch profile details (`/me`) so we have `@username` and canonical `user_id`.
  const meUrl = new URL(`${INSTAGRAM_GRAPH_BASE_URL}/me`)
  meUrl.searchParams.set('fields', 'user_id,id,username,name,account_type')
  meUrl.searchParams.set('access_token', accessToken)
  const meRes = await fetchJson(fetchImpl, meUrl.toString(), { method: 'GET' })
  const meObj = meRes.status >= 200 && meRes.status < 300 ? asRecord(meRes.data) : null
  const igUserId = asString(meObj?.user_id) ?? asString(meObj?.id) ?? shortUserId
  const username = asString(meObj?.username)
  const displayName = username ? `@${username.replace(/^@/, '')}` : (asString(meObj?.name) ?? 'Instagram')

  if (!igUserId) {
    return markFailed(
      'Não foi possível identificar a conta Profissional do Instagram. Confirme se a conta é Business ou Creator.',
    )
  }

  // 4. Encrypt token and persist both token + connected state.
  const encrypted = await encryptToken(accessToken, config.encryptionSecret)
  await db
    .insert(socialOauthToken)
    .values({
      connectionId: pending.id,
      accessTokenEncrypted: encrypted,
      expiresAt,
      scopes: rawPerms,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: socialOauthToken.connectionId,
      set: {
        accessTokenEncrypted: encrypted,
        expiresAt,
        scopes: rawPerms,
        updatedAt: now,
      },
    })

  const meta: SocialConnectionMeta = {
    capabilities: ['post', 'insights'],
    scopesInReview: [],
    reviewNote: null,
    health: 'ok',
    expiresAt: expiresAt.toISOString(),
    connectGuidance: null,
    lastError: null,
  }

  const [saved] = await db
    .update(socialConnection)
    .set({
      provider: 'native',
      externalSecretId: null,
      status: 'connected',
      pendingState: null,
      accountId: igUserId,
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
// Token refresh & drop-in TregClient-compatible adapter for graph.instagram.com
// ---------------------------------------------------------------------------

/**
 * Loads and decrypts the access token for a native Instagram connection.
 * Automatically refreshes long-lived tokens that are within 14 days of expiry.
 */
export async function getValidInstagramAccessToken(
  db: Database,
  config: InstagramNativeConfig,
  connectionId: string,
  now: Date = new Date(),
): Promise<string> {
  const [row] = await db
    .select()
    .from(socialOauthToken)
    .where(eq(socialOauthToken.connectionId, connectionId))
    .limit(1)
  if (!row) {
    throw new TregApiError('Conexão com o Instagram expirada. Reconecte em Conexões.', {
      status: 401,
      isTregError: false,
      code: 'missing_token',
    })
  }

  const token = await decryptToken(row.accessTokenEncrypted, config.encryptionSecret)
  const expiresMs = row.expiresAt?.getTime() ?? null
  if (expiresMs !== null && expiresMs <= now.getTime()) {
    throw new TregApiError('A autorização do Instagram expirou. Reconecte em Conexões.', {
      status: 401,
      isTregError: false,
      code: 'token_expired',
    })
  }

  if (expiresMs !== null && expiresMs - now.getTime() < TOKEN_REFRESH_WINDOW_MS) {
    try {
      const fetchImpl = config.fetch ?? fetch
      const url = new URL(INSTAGRAM_REFRESH_TOKEN_URL)
      url.searchParams.set('grant_type', 'ig_refresh_token')
      url.searchParams.set('access_token', token)
      const res = await fetchJson(fetchImpl, url.toString(), { method: 'GET' })
      if (res.status >= 200 && res.status < 300) {
        const obj = asRecord(res.data)
        const refreshed = asString(obj?.access_token)
        const expiresIn = asNumber(obj?.expires_in)
        if (refreshed) {
          const nextExpires = new Date(
            now.getTime() + (expiresIn && expiresIn > 0 ? expiresIn : 60 * 24 * 60 * 60) * 1000,
          )
          const encrypted = await encryptToken(refreshed, config.encryptionSecret)
          await db
            .update(socialOauthToken)
            .set({ accessTokenEncrypted: encrypted, expiresAt: nextExpires, updatedAt: now })
            .where(eq(socialOauthToken.connectionId, connectionId))
          return refreshed
        }
      }
    } catch {
      // Refresh is best-effort while the current token is still valid.
    }
  }

  return token
}

/**
 * Returns a `TregClient`-compatible adapter backed directly by Meta's
 * `graph.instagram.com` so the existing Instagram publisher, metrics fetcher
 * and post importer run natively with zero duplicated business logic.
 */
export function createNativeInstagramClient(
  db: Database,
  config: InstagramNativeConfig,
  connectionId: string,
  now: Date = new Date(),
): TregClient {
  const fetchImpl = config.fetch ?? fetch

  const unsupported = (method: string): never => {
    throw new SocialPublishingError(`Operação ${method} não se aplica à conexão nativa do Instagram.`)
  }

  return {
    baseUrl: INSTAGRAM_GRAPH_BASE_URL,
    startOAuth: () => unsupported('startOAuth'),
    getOAuthStatus: () => unsupported('getOAuthStatus'),
    listConnections: () => unsupported('listConnections'),
    listConnectionResources: () => unsupported('listConnectionResources'),
    selectConnectionResource: () => unsupported('selectConnectionResource'),
    revokeConnection: () => unsupported('revokeConnection'),
    uploadHostedMedia: () => unsupported('uploadHostedMedia'),

    async callTool<T = unknown>(input: {
      organizationId: string
      toolName: string
      path: string
      method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
      query?: Record<string, string | number | boolean | undefined | null>
      headers?: Record<string, string>
      body?: BodyInit | Record<string, unknown> | null
      idempotencyKey?: string
      timeoutMs?: number
    }): Promise<TregToolCallResult<T>> {
      const accessToken = await getValidInstagramAccessToken(db, config, connectionId, now)
      const cleanPath = input.path.startsWith('/') ? input.path : `/${input.path}`
      const url = new URL(`${INSTAGRAM_GRAPH_BASE_URL}${cleanPath}`)
      url.searchParams.set('access_token', accessToken)
      if (input.query) {
        for (const [k, v] of Object.entries(input.query)) {
          if (v === undefined || v === null) continue
          url.searchParams.set(k, String(v))
        }
      }

      const method = input.method ?? 'GET'
      const headers = new Headers(input.headers)
      let body: BodyInit | undefined
      if (input.body !== undefined && input.body !== null) {
        if (
          typeof input.body === 'string' ||
          input.body instanceof Uint8Array ||
          input.body instanceof ArrayBuffer ||
          input.body instanceof FormData ||
          input.body instanceof URLSearchParams ||
          input.body instanceof Blob
        ) {
          body = input.body as BodyInit
        } else {
          headers.set('Content-Type', 'application/json')
          body = JSON.stringify(input.body)
        }
      }

      const res = await fetchJson(fetchImpl, url.toString(), { method, headers, body }, input.timeoutMs)
      if (res.status < 200 || res.status >= 300) {
        const metaErr = extractMetaError(res.data)
        // Meta error code 190 = invalid/expired OAuth access token.
        const status = metaErr.code === 190 ? 401 : res.status
        const message =
          status === 401
            ? 'A autorização do Instagram expirou. Reconecte a conta em Conexões.'
            : (metaErr.message ?? `Erro na API do Instagram (HTTP ${res.status}).`)
        throw new TregApiError(message, {
          status,
          isTregError: false,
          code: metaErr.code !== null ? String(metaErr.code) : null,
        })
      }

      return {
        status: res.status,
        headers: res.headers,
        data: res.data as T,
        callId: null,
        costMicro: 0,
        reviewPendingScopes: [],
      }
    },
  }
}

// ---------------------------------------------------------------------------
// Meta Data Deletion Request Callback (`signed_request` HMAC-SHA256)
// ---------------------------------------------------------------------------

export type MetaSignedRequestPayload = {
  algorithm?: string
  user_id?: string | number
  issued_at?: number
  expires?: number
}

/**
 * Verifies and parses a Meta `signed_request` (`<b64url_sig>.<b64url_payload>`)
 * using HMAC-SHA256 with the app secret, per Meta's Data Deletion Callback spec.
 */
export async function parseMetaSignedRequest(
  signedRequest: string,
  appSecret: string,
): Promise<MetaSignedRequestPayload | null> {
  const dot = signedRequest.indexOf('.')
  if (dot <= 0 || dot === signedRequest.length - 1) return null
  const encodedSig = signedRequest.slice(0, dot).trim()
  const encodedPayload = signedRequest.slice(dot + 1).trim()
  if (!encodedSig || !encodedPayload) return null

  let sigBytes: Uint8Array
  let payloadBytes: Uint8Array
  try {
    sigBytes = fromBase64Url(encodedSig)
    payloadBytes = fromBase64Url(encodedPayload)
  } catch {
    return null
  }

  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(appSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  )
  const valid = await crypto.subtle.verify(
    'HMAC',
    key,
    sigBytes as BufferSource,
    new TextEncoder().encode(encodedPayload) as BufferSource,
  )
  if (!valid) return null

  try {
    const parsed = JSON.parse(new TextDecoder().decode(payloadBytes)) as unknown
    const obj = asRecord(parsed)
    if (!obj) return null
    if (obj.algorithm && String(obj.algorithm).toUpperCase() !== 'HMAC-SHA256') return null
    return obj as MetaSignedRequestPayload
  } catch {
    return null
  }
}

export type MetaDataDeletionResult = {
  url: string
  confirmation_code: string
  deletedConnections: number
}

/**
 * Processes a verified Meta Data Deletion Request: deletes all Instagram
 * connections (and cascaded encrypted OAuth tokens) for the given Meta
 * `user_id`, and returns the `{ url, confirmation_code }` JSON Meta expects.
 */
export async function processMetaDataDeletionRequest(
  db: Database,
  config: Pick<InstagramNativeConfig, 'appSecret' | 'appUrl'>,
  signedRequest: string,
): Promise<MetaDataDeletionResult | null> {
  const payload = await parseMetaSignedRequest(signedRequest, config.appSecret)
  if (!payload) return null

  const metaUserId = asString(payload.user_id)
  let deletedConnections = 0
  if (metaUserId) {
    const deleted = await db
      .delete(socialConnection)
      .where(
        and(eq(socialConnection.channel, 'instagram'), eq(socialConnection.accountId, metaUserId)),
      )
      .returning({ id: socialConnection.id })
    deletedConnections = deleted.length
  }

  const confirmationCode = `zora_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`
  const statusUrl = `${config.appUrl.replace(/\/+$/, '')}${DATA_DELETION_STATUS_PATH}?code=${encodeURIComponent(confirmationCode)}`

  return {
    url: statusUrl,
    confirmation_code: confirmationCode,
    deletedConnections,
  }
}
