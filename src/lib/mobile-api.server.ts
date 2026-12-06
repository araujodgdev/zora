/**
 * The JSON API of the Zora mobile app (`/api/mobile/v1/*`, route
 * `src/routes/api/mobile/v1/$.ts`).
 *
 * The web UI talks to the server through TanStack Start server functions,
 * whose wire format is an internal RPC detail. The native app needs a stable
 * HTTP contract instead, so this module maps plain REST routes onto the same
 * service functions (`*.server.ts`) and the same shared schemas the server
 * functions use. No business rule lives here: every handler validates its
 * input with the shared schema, scopes by the session's workspace and calls
 * the service function, exactly like its `*.functions.ts` counterpart.
 *
 * Auth: the app signs in through Better Auth (`/api/auth/*`) with the Expo
 * plugin and sends the session cookie in the `Cookie` header. Membership
 * changes (switch, create, accept or reject an invitation, remove a member)
 * go through Better Auth's organization endpoints, as on the web.
 *
 * Bodies and responses are JSON; dates are ISO 8601 instants. Errors are
 * `{ error: string }` with the status the web server functions use (401, 403,
 * 404, 409, 422, 503); the message is the pt-BR text the UI shows.
 *
 * Uploads and file reads reuse the existing raw-body HTTP routes
 * (`POST /api/content/<itemId>/assets`, `GET /api/assets/<assetId>`, the
 * design and photo-edit preview routes), which already authenticate with the
 * same cookie.
 */
import { APIError } from 'better-auth/api'
import { z } from 'zod'
import type { Database } from '../db/client.server'
import { deleteUserAccount } from './account-deletion.server'
import { analyticsFiltersSchema } from './analytics'
import * as analyticsServer from './analytics.server'
import type { Auth } from './auth.server'
import {
  changeContentItemStatusSchema,
  contentListFiltersSchema,
  createContentItemSchema,
  deleteContentItemSchema,
  rescheduleContentItemSchema,
  updateContentItemSchema,
} from './content'
import * as assets from './content-assets.server'
import { CHANNELS } from './content'
import { listFeedPreview } from './content-feed.server'
import {
  addCommentSchema,
  decideApprovalSchema,
  deleteCommentSchema,
  itemReviewSchema,
  requestApprovalSchema,
} from './content-review'
import * as review from './content-review.server'
import type { MediaBucket } from './content-assets.server'
import * as contentService from './content.server'
import * as designs from './content-designs.server'
import type { ServerEnv } from './env.server'
import { resolveFeatureFlags } from './feature-flags.server'
import { createInstagramNativeConfig } from './instagram-native.server'
import { InvitationError, inviteToWorkspace } from './invitations.server'
import type { Mailer } from './mailer.server'
import * as photoEdits from './content-photo-edits.server'
import { isPlatformAdmin } from './platform-admin.server'
import {
  createExpoPushSender,
  pushToUsersQuietly,
  pushTokenSchema,
  registerPushToken,
  unregisterPushToken,
} from './push.server'
import type { UserNotification } from './push.server'
import { UnauthorizedError, findSessionState } from './session.server'
import type { SessionUser } from './session.server'
import {
  disconnectSocialConnectionSchema,
  pollSocialConnectionSchema,
  publishContentItemSchema,
  selectSocialResourceSchema,
  startSocialConnectionSchema,
  SOCIAL_CHANNELS,
} from './social'
import type { SocialChannel } from './social'
import * as connections from './social-connections.server'
import * as socialMetrics from './social-metrics.server'
import * as publishing from './social-publish.server'
import {
  SocialPublishingError,
  TregNotConfiguredError,
  createTregClient,
} from './treg.server'
import { canManageMembers, inviteEmailSchema } from './workspace'
import type { Workspace } from './workspace'
import * as workspaces from './workspace.server'
import { NoWorkspaceError, WorkspaceRuleError } from './workspace.server'
import {
  getWorkspaceZernioByokInfo,
  removeWorkspaceZernioApiKey,
  resolveWorkspaceZernioClient,
  saveWorkspaceZernioApiKey,
} from './zernio.server'

/** What a handler gets: the request's services and its parsed parts. */
export type MobileApiDeps = {
  db: Database
  auth: Auth
  bucket: MediaBucket
  mailer: Mailer
  env: ServerEnv
}

type Ctx = MobileApiDeps & {
  request: Request
  url: URL
  params: Record<string, string>
}

type SignedInCtx = Ctx & { user: SessionUser; workspace: Workspace }

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'HttpError'
  }
}

const NOT_FOUND = 'Não encontrado.'
const ITEM_NOT_FOUND = 'Item de conteúdo não encontrado.'

function found<T>(value: T | null | undefined, message = NOT_FOUND): T {
  if (value === null || value === undefined) throw new HttpError(404, message)
  return value
}

async function readJson(request: Request): Promise<unknown> {
  const text = await request.text()
  if (!text) return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new HttpError(400, 'Corpo da requisição inválido (JSON).')
  }
}

/** Parses with a shared schema; the first issue's message becomes a 422. */
function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value)
  if (!result.success) {
    throw new HttpError(422, result.error.issues[0]?.message ?? 'Dados inválidos.')
  }
  return result.data
}

const uuid = z.uuid()
function idParam(ctx: Ctx, name: string, message = NOT_FOUND): string {
  const parsed = uuid.safeParse(ctx.params[name])
  if (!parsed.success) throw new HttpError(404, message)
  return parsed.data
}

/** Repeated (`?channels=x&channels=blog`) or comma-separated list params. */
function listParam(url: URL, name: string): Array<string> | undefined {
  const values = url.searchParams
    .getAll(name)
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter(Boolean)
  return values.length > 0 ? values : undefined
}

function optionalParam(url: URL, name: string): string | undefined {
  return url.searchParams.get(name)?.trim() || undefined
}

// ---------------------------------------------------------------------------
// Social deps (same wiring as social.functions.ts / analytics.functions.ts)
// ---------------------------------------------------------------------------

function tregClient(env: ServerEnv) {
  return createTregClient({ token: env.TREG_TOKEN, baseUrl: env.TREG_BASE_URL })
}

function instagramNativeConfig(env: ServerEnv) {
  return createInstagramNativeConfig({
    appId: env.META_INSTAGRAM_APP_ID,
    appSecret: env.META_INSTAGRAM_APP_SECRET,
    appUrl: env.BETTER_AUTH_URL,
    encryptionSecret: env.BETTER_AUTH_SECRET,
  })
}

function zernioClient(ctx: SignedInCtx) {
  return resolveWorkspaceZernioClient(ctx.db, {
    organizationId: ctx.workspace.id,
    encryptionSecret: ctx.env.BETTER_AUTH_SECRET,
    systemApiKey: ctx.env.ZERNIO_API_KEY,
    baseUrl: ctx.env.ZERNIO_BASE_URL,
    appUrl: ctx.env.BETTER_AUTH_URL,
  })
}

async function socialDeps(ctx: SignedInCtx) {
  return {
    db: ctx.db,
    bucket: ctx.bucket,
    treg: tregClient(ctx.env),
    instagramNative: instagramNativeConfig(ctx.env),
    zernio: await zernioClient(ctx),
  }
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

type Handler = (ctx: SignedInCtx) => Promise<unknown>
type PublicHandler = (ctx: Ctx) => Promise<unknown>

/** Session state for the app's root: who is signed in and where. */
async function getSession(ctx: Ctx) {
  const state = await findSessionState(ctx.auth, ctx.db, ctx.request.headers)
  if (!state) return { user: null, workspace: null, workspaces: [], isPlatformAdmin: false, flags: {} }
  const [mine, flags] = await Promise.all([
    workspaces.listUserWorkspaces(ctx.db, state.user.id),
    resolveFeatureFlags(ctx.db, state.user.id, isPlatformAdmin(state.user)),
  ])
  return {
    user: state.user,
    workspace: state.workspace,
    workspaces: mine,
    isPlatformAdmin: isPlatformAdmin(state.user),
    flags,
  }
}

const listContent: Handler = (ctx) => {
  const filters = parse(contentListFiltersSchema, {
    scheduledFrom: optionalParam(ctx.url, 'scheduledFrom'),
    scheduledTo: optionalParam(ctx.url, 'scheduledTo'),
    channels: listParam(ctx.url, 'channels'),
    statuses: listParam(ctx.url, 'statuses'),
    assigneeId: optionalParam(ctx.url, 'assigneeId'),
  })
  return contentService.listContentItems(ctx.db, ctx.workspace.id, filters)
}

const getContent: Handler = async (ctx) =>
  found(
    await contentService.getContentItem(ctx.db, ctx.workspace.id, idParam(ctx, 'id', ITEM_NOT_FOUND)),
    ITEM_NOT_FOUND,
  )

const createContent: Handler = async (ctx) =>
  contentService.createContentItem(
    ctx.db,
    ctx.workspace.id,
    ctx.user.id,
    parse(createContentItemSchema, await readJson(ctx.request)),
  )

const updateContent: Handler = async (ctx) => {
  const body = (await readJson(ctx.request)) as Record<string, unknown>
  const data = parse(updateContentItemSchema, { ...body, id: ctx.params.id })
  return found(await contentService.updateContentItem(ctx.db, ctx.workspace.id, data), ITEM_NOT_FOUND)
}

const rescheduleContent: Handler = async (ctx) => {
  const body = (await readJson(ctx.request)) as Record<string, unknown>
  const data = parse(rescheduleContentItemSchema, { ...body, id: ctx.params.id })
  return found(
    await contentService.rescheduleContentItem(ctx.db, ctx.workspace.id, data.id, data.scheduledAt),
    ITEM_NOT_FOUND,
  )
}

const changeContentStatus: Handler = async (ctx) => {
  const body = (await readJson(ctx.request)) as Record<string, unknown>
  const data = parse(changeContentItemStatusSchema, { ...body, id: ctx.params.id })
  return found(
    await contentService.changeContentItemStatus(ctx.db, ctx.workspace.id, data.id, data.status),
    ITEM_NOT_FOUND,
  )
}

const deleteContent: Handler = async (ctx) => {
  const data = parse(deleteContentItemSchema, {
    id: ctx.params.id,
    deleteOnSocial: ctx.url.searchParams.get('deleteOnSocial') === 'true' || undefined,
  })
  let deletedRemotely = false
  if (data.deleteOnSocial) {
    const remote = await publishing.deleteRemoteSocialPost(
      { db: ctx.db, treg: tregClient(ctx.env) },
      { organizationId: ctx.workspace.id, itemId: data.id },
    )
    deletedRemotely = remote.deleted || remote.alreadyDeleted
  }
  const deleted = await assets.deleteContentItemWithAssets(ctx.db, ctx.bucket, ctx.workspace.id, data.id)
  if (!deleted) throw new HttpError(404, ITEM_NOT_FOUND)
  return { id: data.id, deletedRemotely }
}

const listTeam: Handler = (ctx) => contentService.listTeamMembers(ctx.db, ctx.workspace.id)

const listAssets: Handler = (ctx) =>
  assets.listContentAssets(ctx.db, ctx.workspace.id, idParam(ctx, 'id', ITEM_NOT_FOUND))

const deleteAsset: Handler = async (ctx) => {
  const id = idParam(ctx, 'assetId')
  if (!(await assets.deleteContentAsset(ctx.db, ctx.bucket, ctx.workspace.id, id))) {
    throw new HttpError(404, NOT_FOUND)
  }
  return { id }
}

const listDesigns: Handler = (ctx) =>
  designs.listContentDesigns(ctx.db, ctx.workspace.id, idParam(ctx, 'id', ITEM_NOT_FOUND))

const publishDesign: Handler = async (ctx) =>
  found(
    await designs.publishDesignPreview(
      ctx.db,
      ctx.bucket,
      ctx.workspace.id,
      ctx.user.id,
      idParam(ctx, 'designId'),
    ),
  )

const listPhotoEdits: Handler = (ctx) =>
  photoEdits.listContentPhotoEdits(ctx.db, ctx.workspace.id, idParam(ctx, 'id', ITEM_NOT_FOUND))

const publishPhotoEdit: Handler = async (ctx) =>
  found(
    await photoEdits.publishPhotoEditPreview(
      ctx.db,
      ctx.bucket,
      ctx.workspace.id,
      ctx.user.id,
      idParam(ctx, 'editId'),
    ),
  )

const workspaceAnalytics: Handler = (ctx) =>
  analyticsServer.getWorkspaceAnalytics(
    ctx.db,
    ctx.workspace.id,
    parse(analyticsFiltersSchema, {
      period: optionalParam(ctx.url, 'period'),
      channel: optionalParam(ctx.url, 'channel'),
    }),
  )

const itemAnalytics: Handler = async (ctx) =>
  found(
    await analyticsServer.getItemAnalytics(ctx.db, ctx.workspace.id, idParam(ctx, 'id', ITEM_NOT_FOUND)),
    ITEM_NOT_FOUND,
  )

const syncWorkspaceMetrics: Handler = async (ctx) =>
  socialMetrics.syncWorkspaceSocialMetrics(
    {
      db: ctx.db,
      treg: tregClient(ctx.env),
      instagramNative: instagramNativeConfig(ctx.env),
      zernio: await zernioClient(ctx),
    },
    { organizationId: ctx.workspace.id },
  )

const syncItemMetrics: Handler = async (ctx) =>
  socialMetrics.syncItemSocialMetrics(
    {
      db: ctx.db,
      treg: tregClient(ctx.env),
      instagramNative: instagramNativeConfig(ctx.env),
      zernio: await zernioClient(ctx),
    },
    { organizationId: ctx.workspace.id, itemId: idParam(ctx, 'id', ITEM_NOT_FOUND) },
  )

const listConnections: Handler = async (ctx) => {
  const treg = tregClient(ctx.env)
  const instagramNative = instagramNativeConfig(ctx.env)
  const [zernio, rows, byok] = await Promise.all([
    zernioClient(ctx),
    connections.listWorkspaceConnections(ctx.db, ctx.workspace.id),
    getWorkspaceZernioByokInfo(ctx.db, ctx.workspace.id),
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
    zernioByok: { ...byok, systemConfigured: Boolean(ctx.env.ZERNIO_API_KEY) },
  }
}

/** The workspace's own Zernio API key (BYOK), as on the web's connections page. */
const saveZernioKey: Handler = async (ctx) => {
  const data = parse(
    z.object({ apiKey: z.string().trim().min(10, 'Informe uma chave válida da Zernio.').max(300) }),
    await readJson(ctx.request),
  )
  return saveWorkspaceZernioApiKey(ctx.db, {
    organizationId: ctx.workspace.id,
    userId: ctx.user.id,
    apiKey: data.apiKey,
    encryptionSecret: ctx.env.BETTER_AUTH_SECRET,
    baseUrl: ctx.env.ZERNIO_BASE_URL,
    appUrl: ctx.env.BETTER_AUTH_URL,
  })
}

const removeZernioKey: Handler = (ctx) => removeWorkspaceZernioApiKey(ctx.db, ctx.workspace.id)

const syncConnections: Handler = async (ctx) =>
  connections.syncWorkspaceConnections(
    ctx.db,
    tregClient(ctx.env),
    ctx.workspace.id,
    new Date(),
    instagramNativeConfig(ctx.env),
    await zernioClient(ctx),
  )

const startConnection: Handler = async (ctx) => {
  const data = parse(startSocialConnectionSchema, await readJson(ctx.request))
  return connections.startChannelConnection(
    ctx.db,
    tregClient(ctx.env),
    {
      organizationId: ctx.workspace.id,
      workspaceName: ctx.workspace.name,
      userId: ctx.user.id,
      channel: data.channel,
      capability: data.capability,
    },
    new Date(),
    instagramNativeConfig(ctx.env),
    await zernioClient(ctx),
    ctx.env.INSTAGRAM_PROVIDER,
  )
}

const pollConnection: Handler = async (ctx) => {
  const data = parse(pollSocialConnectionSchema, await readJson(ctx.request))
  return found(
    await connections.pollChannelConnection(ctx.db, tregClient(ctx.env), ctx.workspace.id, data.channel),
  )
}

const listResources: Handler = (ctx) => {
  const data = parse(pollSocialConnectionSchema, { channel: optionalParam(ctx.url, 'channel') })
  return connections.listChannelResources(ctx.db, tregClient(ctx.env), ctx.workspace.id, data.channel)
}

const selectResource: Handler = async (ctx) => {
  const data = parse(selectSocialResourceSchema, await readJson(ctx.request))
  return connections.selectChannelResource(ctx.db, tregClient(ctx.env), {
    organizationId: ctx.workspace.id,
    channel: data.channel,
    resourceRef: data.resourceRef,
    resourceName: data.resourceName,
  })
}

const disconnect: Handler = async (ctx) => {
  const data = parse(disconnectSocialConnectionSchema, await readJson(ctx.request))
  const disconnected = await connections.disconnectChannel(
    ctx.db,
    tregClient(ctx.env),
    ctx.workspace.id,
    data.channel,
    await zernioClient(ctx),
  )
  return { disconnected }
}

const listPublishJobs: Handler = (ctx) =>
  publishing.listItemPublishJobs(ctx.db, ctx.workspace.id, idParam(ctx, 'id', ITEM_NOT_FOUND))

const publishItem: Handler = async (ctx) => {
  const body = (await readJson(ctx.request)) as Record<string, unknown>
  const data = parse(publishContentItemSchema, { ...body, itemId: ctx.params.id })
  return found(
    await publishing.publishContentItemNow(await socialDeps(ctx), {
      organizationId: ctx.workspace.id,
      itemId: data.itemId,
      userId: ctx.user.id,
      trigger: 'manual',
      options: data.options,
    }),
    ITEM_NOT_FOUND,
  )
}

const pollPublish: Handler = async (ctx) =>
  found(
    await publishing.pollPublishJob(await socialDeps(ctx), ctx.workspace.id, idParam(ctx, 'jobId')),
  )

const listMembers: Handler = (ctx) => workspaces.listWorkspaceMembers(ctx.db, ctx.workspace.id)

const listInvitations: Handler = async (ctx) =>
  canManageMembers(ctx.workspace.role)
    ? workspaces.listPendingInvitations(ctx.db, ctx.workspace.id)
    : []

const invite: Handler = async (ctx) => {
  const data = parse(
    z.object({ email: inviteEmailSchema, resend: z.boolean().optional() }),
    await readJson(ctx.request),
  )
  return inviteToWorkspace(ctx.auth, ctx.mailer, ctx.request.headers, {
    workspace: ctx.workspace,
    inviterName: ctx.user.name,
    email: data.email,
    resend: data.resend,
    appUrl: ctx.env.BETTER_AUTH_URL,
  })
}

/** For routes that need a user but not a workspace. */
async function signedIn(ctx: Ctx) {
  const state = await findSessionState(ctx.auth, ctx.db, ctx.request.headers)
  if (!state) throw new UnauthorizedError()
  return state
}

/** This device's Expo push token, for the signed-in user (any workspace). */
const savePushToken: PublicHandler = async (ctx) => {
  const { user } = await signedIn(ctx)
  await registerPushToken(ctx.db, user.id, parse(pushTokenSchema, await readJson(ctx.request)))
  return { registered: true }
}

/** Called on sign-out, while the session is still valid. */
const removePushToken: PublicHandler = async (ctx) => {
  const { user } = await signedIn(ctx)
  await unregisterPushToken(ctx.db, user.id, ctx.params.token ?? '')
  return { removed: true }
}

/**
 * Deletes the signed-in user's account after checking their password (see
 * `account-deletion.server.ts` for what happens to their workspaces). Works
 * without a workspace too, so it is routed as public and checks the session
 * itself.
 */
const deleteAccount: PublicHandler = async (ctx) => {
  const state = await signedIn(ctx)
  const data = parse(
    z.object({ password: z.string().min(1, 'Informe sua senha.').max(256) }),
    await readJson(ctx.request),
  )
  try {
    await ctx.auth.api.verifyPassword({
      body: { password: data.password },
      headers: ctx.request.headers,
    })
  } catch (error) {
    // Not 401: the app signs out on 401, and the session is still valid.
    if (error instanceof APIError) throw new HttpError(403, 'Senha incorreta.')
    throw error
  }

  const treg = tregClient(ctx.env)
  await deleteUserAccount(
    {
      db: ctx.db,
      bucket: ctx.bucket,
      revokeConnections: async (organizationId) => {
        const zernio = await resolveWorkspaceZernioClient(ctx.db, {
          organizationId,
          encryptionSecret: ctx.env.BETTER_AUTH_SECRET,
          systemApiKey: ctx.env.ZERNIO_API_KEY,
          baseUrl: ctx.env.ZERNIO_BASE_URL,
          appUrl: ctx.env.BETTER_AUTH_URL,
        })
        for (const row of await connections.listWorkspaceConnections(ctx.db, organizationId)) {
          await connections
            .disconnectChannel(ctx.db, treg, organizationId, row.channel, zernio)
            .catch((error: unknown) => {
              console.error('[mobile-api] could not revoke', row.channel, 'of', organizationId, error)
            })
        }
      },
    },
    state.user.id,
  )
  return { deleted: true }
}

const invitationPreview: PublicHandler = async (ctx) => {
  const id = z.string().min(1).max(100).safeParse(ctx.params.invitationId)
  if (!id.success) throw new HttpError(404, 'Convite não encontrado.')
  return found(await workspaces.getInvitationPreview(ctx.db, id.data), 'Convite não encontrado.')
}


// ---------------------------------------------------------------------------
// Review: comments and approval (`content-review.server.ts`)
// ---------------------------------------------------------------------------

async function notify(ctx: SignedInCtx, notice: UserNotification) {
  await pushToUsersQuietly(ctx.db, createExpoPushSender({ accessToken: ctx.env.EXPO_ACCESS_TOKEN }), [
    notice,
  ])
}

const getReview: Handler = async (ctx) => {
  const { itemId } = parse(itemReviewSchema, { itemId: ctx.params.id })
  return found(await review.getItemReview(ctx.db, ctx.workspace.id, itemId), ITEM_NOT_FOUND)
}

const addComment: Handler = async (ctx) => {
  const body = (await readJson(ctx.request)) as Record<string, unknown>
  const data = parse(addCommentSchema, { ...body, itemId: ctx.params.id })
  const result = found(
    await review.addComment(ctx.db, ctx.workspace.id, data.itemId, ctx.user, data.body),
    ITEM_NOT_FOUND,
  )
  await notify(ctx, result.notice)
  return result.review
}

const deleteComment: Handler = async (ctx) => {
  const { commentId } = parse(deleteCommentSchema, { commentId: ctx.params.commentId })
  return found(
    await review.deleteComment(ctx.db, ctx.workspace.id, commentId, ctx.user.id, ctx.workspace.role),
  )
}

const requestApproval: Handler = async (ctx) => {
  const body = (await readJson(ctx.request)) as Record<string, unknown>
  const data = parse(requestApprovalSchema, { ...body, itemId: ctx.params.id })
  const result = found(
    await review.requestApproval(ctx.db, ctx.workspace.id, data.itemId, ctx.user, data),
    ITEM_NOT_FOUND,
  )
  await notify(ctx, result.notice)
  return result.review
}

const decideApproval: Handler = async (ctx) => {
  const body = (await readJson(ctx.request)) as Record<string, unknown>
  const data = parse(decideApprovalSchema, { ...body, itemId: ctx.params.id })
  const result = found(
    await review.decideApproval(
      ctx.db,
      ctx.workspace.id,
      data.itemId,
      { ...ctx.user, role: ctx.workspace.role },
      data,
    ),
    ITEM_NOT_FOUND,
  )
  await notify(ctx, result.notice)
  return result.review
}

const cancelApproval: Handler = async (ctx) => {
  const { itemId } = parse(itemReviewSchema, { itemId: ctx.params.id })
  return found(
    await review.cancelApproval(ctx.db, ctx.workspace.id, itemId, {
      ...ctx.user,
      role: ctx.workspace.role,
    }),
    ITEM_NOT_FOUND,
  )
}

const listApprovals: Handler = (ctx) => review.listWorkspaceApprovals(ctx.db, ctx.workspace.id)

const listMyApprovals: Handler = (ctx) =>
  review.listAwaitingMyApproval(ctx.db, ctx.workspace.id, ctx.user.id, ctx.workspace.role)

const feedChannelSchema = z.enum(CHANNELS, { message: 'Canal inválido.' })

/** The grid preview of a channel (`?channel=instagram`). */
const feedPreview: Handler = (ctx) =>
  listFeedPreview(
    ctx.db,
    ctx.workspace.id,
    parse(feedChannelSchema, ctx.url.searchParams.get('channel') ?? 'instagram'),
  )

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE'

type Route = {
  method: Method
  /** Path below `/api/mobile/v1/`, with `:name` segments. */
  path: string
} & ({ public: true; handler: PublicHandler } | { public?: false; handler: Handler })

const ROUTES: Array<Route> = [
  { method: 'GET', path: 'session', public: true, handler: getSession },
  { method: 'GET', path: 'invitations/:invitationId', public: true, handler: invitationPreview },
  { method: 'POST', path: 'account/delete', public: true, handler: deleteAccount },
  { method: 'POST', path: 'push-tokens', public: true, handler: savePushToken },
  { method: 'DELETE', path: 'push-tokens/:token', public: true, handler: removePushToken },

  { method: 'GET', path: 'content', handler: listContent },
  { method: 'POST', path: 'content', handler: createContent },
  { method: 'GET', path: 'content/:id', handler: getContent },
  { method: 'PATCH', path: 'content/:id', handler: updateContent },
  { method: 'DELETE', path: 'content/:id', handler: deleteContent },
  { method: 'POST', path: 'content/:id/reschedule', handler: rescheduleContent },
  { method: 'POST', path: 'content/:id/status', handler: changeContentStatus },
  { method: 'GET', path: 'content/:id/assets', handler: listAssets },
  { method: 'GET', path: 'content/:id/designs', handler: listDesigns },
  { method: 'GET', path: 'content/:id/photo-edits', handler: listPhotoEdits },
  { method: 'GET', path: 'content/:id/analytics', handler: itemAnalytics },
  { method: 'POST', path: 'content/:id/analytics/sync', handler: syncItemMetrics },
  { method: 'GET', path: 'content/:id/publish-jobs', handler: listPublishJobs },
  { method: 'POST', path: 'content/:id/publish', handler: publishItem },
  { method: 'GET', path: 'content/:id/review', handler: getReview },
  { method: 'POST', path: 'content/:id/comments', handler: addComment },
  { method: 'POST', path: 'content/:id/approval', handler: requestApproval },
  { method: 'POST', path: 'content/:id/approval/decision', handler: decideApproval },
  { method: 'DELETE', path: 'content/:id/approval', handler: cancelApproval },
  { method: 'DELETE', path: 'comments/:commentId', handler: deleteComment },
  { method: 'GET', path: 'approvals', handler: listApprovals },
  { method: 'GET', path: 'approvals/mine', handler: listMyApprovals },
  { method: 'GET', path: 'feed', handler: feedPreview },

  { method: 'DELETE', path: 'assets/:assetId', handler: deleteAsset },
  { method: 'POST', path: 'designs/:designId/publish', handler: publishDesign },
  { method: 'POST', path: 'photo-edits/:editId/publish', handler: publishPhotoEdit },
  { method: 'POST', path: 'publish-jobs/:jobId/poll', handler: pollPublish },

  { method: 'GET', path: 'team', handler: listTeam },
  { method: 'GET', path: 'workspace/members', handler: listMembers },
  { method: 'GET', path: 'workspace/invitations', handler: listInvitations },
  { method: 'POST', path: 'workspace/invitations', handler: invite },

  { method: 'GET', path: 'analytics', handler: workspaceAnalytics },
  { method: 'POST', path: 'analytics/sync', handler: syncWorkspaceMetrics },

  { method: 'GET', path: 'social/connections', handler: listConnections },
  { method: 'POST', path: 'social/connections/sync', handler: syncConnections },
  { method: 'POST', path: 'social/connections/start', handler: startConnection },
  { method: 'POST', path: 'social/connections/poll', handler: pollConnection },
  { method: 'GET', path: 'social/connections/resources', handler: listResources },
  { method: 'POST', path: 'social/connections/resource', handler: selectResource },
  { method: 'POST', path: 'social/connections/disconnect', handler: disconnect },
  { method: 'POST', path: 'social/zernio-key', handler: saveZernioKey },
  { method: 'DELETE', path: 'social/zernio-key', handler: removeZernioKey },
]

/** Matches `path` against the routes; `null` when none has that shape. */
export function matchMobileRoute(
  method: string,
  path: string,
): { route: Route; params: Record<string, string> } | { methodNotAllowed: true } | null {
  const segments = path.split('/').filter(Boolean)
  let shapeMatched = false
  for (const route of ROUTES) {
    const pattern = route.path.split('/')
    if (pattern.length !== segments.length) continue
    const params: Record<string, string> = {}
    const ok = pattern.every((part, index) => {
      const segment = segments[index]!
      if (part.startsWith(':')) {
        params[part.slice(1)] = decodeURIComponent(segment)
        return true
      }
      return part === segment
    })
    if (!ok) continue
    shapeMatched = true
    if (route.method === method) return { route, params }
  }
  return shapeMatched ? { methodNotAllowed: true } : null
}

/** Maps a thrown error to a status and message the app can show. */
function errorResponse(error: unknown): Response {
  const json = (status: number, message: string) =>
    Response.json({ error: message }, { status, headers: { 'cache-control': 'no-store' } })
  if (error instanceof HttpError) return json(error.status, error.message)
  if (error instanceof UnauthorizedError) return json(401, error.message)
  if (error instanceof NoWorkspaceError) return json(403, error.message)
  if (error instanceof InvitationError) return json(error.status, error.message)
  if (error instanceof TregNotConfiguredError) return json(503, error.message)
  if (
    error instanceof contentService.ContentRuleError ||
    error instanceof SocialPublishingError ||
    error instanceof assets.AssetUploadError ||
    error instanceof designs.DesignRuleError ||
    error instanceof designs.DesignFileError ||
    error instanceof photoEdits.PhotoEditRuleError ||
    error instanceof photoEdits.PhotoEditFileError ||
    error instanceof WorkspaceRuleError ||
    error instanceof review.ReviewRuleError
  ) {
    return json(422, error.message)
  }
  if (error instanceof designs.DesignConflictError || error instanceof photoEdits.PhotoEditConflictError) {
    return json(409, error.message)
  }
  console.error('[mobile-api] unexpected error', error)
  return json(500, 'Algo deu errado no servidor. Tente de novo.')
}

/**
 * Handles one `/api/mobile/v1/<path>` request. `deps` is the request's
 * services; `path` is the splat after `v1/`.
 */
export async function handleMobileApiRequest(
  request: Request,
  path: string,
  deps: MobileApiDeps,
): Promise<Response> {
  const match = matchMobileRoute(request.method, path)
  if (!match) return Response.json({ error: NOT_FOUND }, { status: 404 })
  if ('methodNotAllowed' in match) {
    return Response.json({ error: 'Método não permitido.' }, { status: 405 })
  }

  const ctx: Ctx = { ...deps, request, url: new URL(request.url), params: match.params }
  try {
    let result: unknown
    if (match.route.public) {
      result = await match.route.handler(ctx)
    } else {
      const state = await findSessionState(ctx.auth, ctx.db, request.headers)
      if (!state) throw new UnauthorizedError()
      if (!state.workspace) throw new NoWorkspaceError()
      result = await match.route.handler({ ...ctx, user: state.user, workspace: state.workspace })
    }
    const status = request.method === 'POST' && match.route.path === 'content' ? 201 : 200
    return Response.json(result ?? null, {
      status,
      headers: { 'cache-control': 'private, no-store' },
    })
  } catch (error) {
    return errorResponse(error)
  }
}

