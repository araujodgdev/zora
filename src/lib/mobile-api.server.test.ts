import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeTestDb, createTestDb, resetDatabase } from '../../test/db'
import { chooseHeir } from './account-deletion.server'
import { createAuth, TRUSTED_AUTH_ORIGINS } from './auth.server'
import type { MediaBucket } from './content-assets.server'
import type { ServerEnv } from './env.server'
import type { Mailer, OutgoingEmail } from './mailer.server'
import { handleMobileApiRequest, matchMobileRoute } from './mobile-api.server'
import { listUserPushTokens, pushScheduledRunOutcomes } from './push.server'
import type { PushMessage } from './push.server'

// The mobile app's JSON API against the real Better Auth config and an
// in-memory D1 database.
const env = {
  BETTER_AUTH_SECRET: 'test-secret-test-secret-test-secret-123',
  BETTER_AUTH_URL: 'http://localhost:3000',
} as ServerEnv
const db = await createTestDb()
const auth = createAuth(db, env)

const sent: Array<OutgoingEmail> = []
const mailer: Mailer = {
  async send(message) {
    sent.push(message)
    return { messageId: 'm1' }
  },
}
const deletedKeys: Array<string> = []
const bucket = {
  async delete(keys: string | Array<string>) {
    deletedKeys.push(...(Array.isArray(keys) ? keys : [keys]))
  },
} as MediaBucket

function cookieHeaders(response: Response): Headers {
  const cookies = response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ')
  return new Headers({ cookie: cookies })
}

async function signUp(email: string, name = 'Test User') {
  return cookieHeaders(
    await auth.api.signUpEmail({
      body: { name, email, password: 'correct-horse-battery' },
      asResponse: true,
    }),
  )
}

/** A user with their own workspace; returns the cookie headers. */
async function userWithWorkspace(email: string, workspaceName: string) {
  const headers = await signUp(email)
  await auth.api.createOrganization({
    body: { name: workspaceName, slug: workspaceName.toLowerCase() },
    headers,
  })
  return headers
}

async function call(
  headers: Headers | null,
  method: string,
  path: string,
  body?: unknown,
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose JSON in assertions
): Promise<{ status: number; json: any }> {
  const request = new Request(`http://localhost:3000/api/mobile/v1/${path}`, {
    method,
    headers: {
      ...(headers ? Object.fromEntries(headers) : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const response = await handleMobileApiRequest(request, path.split('?')[0]!, {
    db,
    auth,
    env,
    bucket,
    mailer,
  })
  return { status: response.status, json: await response.json() }
}

beforeEach(async () => {
  await resetDatabase(db)
  sent.length = 0
  deletedKeys.length = 0
})

afterAll(async () => {
  await closeTestDb(db)
})

describe('routing', () => {
  it('matches paths with params and tells a wrong method from an unknown path', () => {
    expect(matchMobileRoute('GET', 'content/abc')).toMatchObject({ params: { id: 'abc' } })
    expect(matchMobileRoute('PUT', 'content/abc')).toEqual({ methodNotAllowed: true })
    expect(matchMobileRoute('GET', 'nope')).toBeNull()
  })

  it('answers 404 and 405 as JSON errors', async () => {
    expect(await call(null, 'GET', 'nope')).toMatchObject({ status: 404 })
    expect(await call(null, 'PUT', 'content')).toMatchObject({ status: 405 })
  })
})

describe('session', () => {
  it('is public and empty when signed out', async () => {
    const { status, json } = await call(null, 'GET', 'session')
    expect(status).toBe(200)
    expect(json).toMatchObject({ user: null, workspace: null, workspaces: [] })
  })

  it('returns the user, the open workspace, all workspaces and the flags', async () => {
    const headers = await userWithWorkspace('alice@example.com', 'Signum')
    const { json } = await call(headers, 'GET', 'session')
    expect(json.user).toMatchObject({ email: 'alice@example.com' })
    expect(json.workspace).toMatchObject({ name: 'Signum', role: 'owner' })
    expect(json.workspaces).toHaveLength(1)
    expect(json.flags).toEqual({ assistant: false })
    expect(json.isPlatformAdmin).toBe(false)
  })
})

describe('content', () => {
  it('requires a session (401) and a workspace (403)', async () => {
    expect((await call(null, 'GET', 'content')).status).toBe(401)
    const noWorkspace = await signUp('loner@example.com')
    expect((await call(noWorkspace, 'GET', 'content')).status).toBe(403)
  })

  it('creates, reads, lists, updates, reschedules, changes status and deletes', async () => {
    const headers = await userWithWorkspace('alice@example.com', 'Signum')

    const created = await call(headers, 'POST', 'content', {
      title: 'Lançamento',
      channel: 'linkedin',
      format: 'post',
    })
    expect(created.status).toBe(201)
    expect(created.json).toMatchObject({ title: 'Lançamento', status: 'idea', body: '' })
    const id = created.json.id as string

    expect((await call(headers, 'GET', `content/${id}`)).json).toMatchObject({ id })

    const updated = await call(headers, 'PATCH', `content/${id}`, { body: 'Texto' })
    expect(updated.json).toMatchObject({ id, body: 'Texto', title: 'Lançamento' })

    const when = '2026-03-01T09:00:00.000Z'
    const rescheduled = await call(headers, 'POST', `content/${id}/reschedule`, { scheduledAt: when })
    expect(rescheduled.json.scheduledAt).toBe(when)

    const scheduled = await call(headers, 'POST', `content/${id}/status`, { status: 'scheduled' })
    expect(scheduled.json.status).toBe('scheduled')

    const listed = await call(
      headers,
      'GET',
      'content?statuses=scheduled&channels=linkedin,x&scheduledFrom=2026-03-01T00:00:00Z&scheduledTo=2026-03-02T00:00:00Z',
    )
    expect(listed.json.map((item: { id: string }) => item.id)).toEqual([id])
    const filteredOut = await call(headers, 'GET', 'content?statuses=idea')
    expect(filteredOut.json).toEqual([])

    expect((await call(headers, 'DELETE', `content/${id}`)).json).toEqual({
      id,
      deletedRemotely: false,
    })
    expect((await call(headers, 'GET', `content/${id}`)).status).toBe(404)
  })

  it('rejects invalid input and broken rules with 422 and a pt-BR message', async () => {
    const headers = await userWithWorkspace('alice@example.com', 'Signum')
    const missing = await call(headers, 'POST', 'content', { channel: 'x', format: 'post' })
    expect(missing.status).toBe(422)
    expect(typeof missing.json.error).toBe('string')

    const created = await call(headers, 'POST', 'content', { title: 'A', channel: 'x', format: 'post' })
    const rule = await call(headers, 'POST', `content/${created.json.id}/status`, { status: 'scheduled' })
    expect(rule.status).toBe(422)
    expect(rule.json.error).toBe('Um item agendado precisa de data e hora de agendamento.')
  })

  it('never shows another workspace’s items', async () => {
    const alice = await userWithWorkspace('alice@example.com', 'Signum')
    const bob = await userWithWorkspace('bob@example.com', 'Other')
    const created = await call(alice, 'POST', 'content', { title: 'A', channel: 'x', format: 'post' })
    const id = created.json.id as string

    expect((await call(bob, 'GET', 'content')).json).toEqual([])
    expect((await call(bob, 'GET', `content/${id}`)).status).toBe(404)
    expect((await call(bob, 'PATCH', `content/${id}`, { title: 'B' })).status).toBe(404)
    expect((await call(bob, 'DELETE', `content/${id}`)).status).toBe(404)
    expect((await call(alice, 'GET', `content/${id}`)).json.title).toBe('A')
  })

  it('answers 404 for a malformed id', async () => {
    const headers = await userWithWorkspace('alice@example.com', 'Signum')
    expect((await call(headers, 'GET', 'content/not-a-uuid')).status).toBe(404)
  })
})

describe('team and invitations', () => {
  it('lists members and lets the owner invite', async () => {
    const headers = await userWithWorkspace('alice@example.com', 'Signum')
    const team = await call(headers, 'GET', 'team')
    expect(team.json).toEqual([expect.objectContaining({ email: 'alice@example.com' })])

    const members = await call(headers, 'GET', 'workspace/members')
    expect(members.json[0]).toMatchObject({ email: 'alice@example.com', role: 'owner' })

    const invited = await call(headers, 'POST', 'workspace/invitations', { email: 'bob@example.com' })
    expect(invited.status).toBe(200)
    expect(invited.json.emailSent).toBe(true)
    expect(sent).toHaveLength(1)

    const pending = await call(headers, 'GET', 'workspace/invitations')
    expect(pending.json).toEqual([expect.objectContaining({ email: 'bob@example.com' })])

    const preview = await call(null, 'GET', `invitations/${invited.json.invitationId}`)
    expect(preview.json).toMatchObject({ workspaceName: 'Signum', status: 'pending' })
  })
})

/** Alice's workspace with Bob as an accepted member; both cookie headers. */
async function sharedWorkspace() {
  const alice = await userWithWorkspace('alice@example.com', 'Signum')
  const bob = await signUp('bob@example.com', 'Bob')
  const invited = await call(alice, 'POST', 'workspace/invitations', { email: 'bob@example.com' })
  await auth.api.acceptInvitation({ body: { invitationId: invited.json.invitationId }, headers: bob })
  return { alice, bob }
}

/** The session as stored in D1, skipping the signed cookie cache. */
function storedSession(headers: Headers) {
  return auth.api.getSession({ headers, query: { disableCookieCache: true } })
}

describe('account deletion', () => {
  const password = 'correct-horse-battery'

  it('needs a session and the right password', async () => {
    expect((await call(null, 'POST', 'account/delete', { password })).status).toBe(401)
    const headers = await userWithWorkspace('alice@example.com', 'Signum')
    const wrong = await call(headers, 'POST', 'account/delete', { password: 'nope-nope-nope' })
    expect(wrong).toMatchObject({ status: 403, json: { error: 'Senha incorreta.' } })
    expect((await call(headers, 'POST', 'account/delete', {})).status).toBe(422)
    expect((await call(headers, 'GET', 'session')).json.user).toMatchObject({ email: 'alice@example.com' })
  })

  it('deletes the user with the workspaces only they belonged to', async () => {
    const headers = await userWithWorkspace('alice@example.com', 'Signum')
    const created = await call(headers, 'POST', 'content', { title: 'A', channel: 'x', format: 'post' })
    expect(created.status).toBe(201)

    const deleted = await call(headers, 'POST', 'account/delete', { password })
    expect(deleted).toMatchObject({ status: 200, json: { deleted: true } })
    expect(await storedSession(headers)).toBeNull()
    // The signed cookie cache may still name the user for a few minutes, but
    // no workspace is left behind it.
    expect((await call(headers, 'GET', 'content')).status).not.toBe(200)

    // The email is free again, and nothing of the old workspace is left.
    const again = await signUp('alice@example.com')
    expect((await call(again, 'GET', 'session')).json.workspaces).toEqual([])
  })

  it('works for a user without a workspace', async () => {
    const headers = await signUp('loner@example.com')
    expect((await call(headers, 'POST', 'account/delete', { password })).status).toBe(200)
    expect(await storedSession(headers)).toBeNull()
  })

  it('keeps shared workspaces, passing content and ownership to who stays', async () => {
    const { alice, bob } = await sharedWorkspace()
    const created = await call(alice, 'POST', 'content', { title: 'Da Alice', channel: 'x', format: 'post' })
    const id = created.json.id as string
    const pending = await call(alice, 'POST', 'workspace/invitations', { email: 'carol@example.com' })
    expect(pending.status).toBe(200)

    expect((await call(alice, 'POST', 'account/delete', { password })).status).toBe(200)

    const bobId = (await call(bob, 'GET', 'session')).json.user.id
    const item = await call(bob, 'GET', `content/${id}`)
    expect(item.json).toMatchObject({ title: 'Da Alice', createdById: bobId })
    const members = await call(bob, 'GET', 'workspace/members')
    expect(members.json).toEqual([expect.objectContaining({ email: 'bob@example.com', role: 'owner' })])
    // The invitation Alice sent survives her.
    const invitations = await call(bob, 'GET', 'workspace/invitations')
    expect(invitations.json).toEqual([expect.objectContaining({ email: 'carol@example.com' })])
  })

  it('chooses an owner who stays, else the oldest admin, else the oldest member', () => {
    const row = (userId: string, role: string) => ({ id: `m-${userId}`, userId, role })
    expect(chooseHeir([row('a', 'member'), row('b', 'owner')])).toMatchObject({
      heir: { userId: 'b' },
      promote: false,
    })
    expect(chooseHeir([row('a', 'member'), row('b', 'admin'), row('c', 'admin')])).toMatchObject({
      heir: { userId: 'b' },
      promote: true,
    })
    expect(chooseHeir([row('a', 'member'), row('b', 'member')])).toMatchObject({
      heir: { userId: 'a' },
      promote: true,
    })
  })
})

describe('push notifications', () => {
  const token = (n: number) => `ExponentPushToken[device-${n}]`

  it('registers and removes a device token, without needing a workspace', async () => {
    expect((await call(null, 'POST', 'push-tokens', { token: token(1), platform: 'ios' })).status).toBe(401)
    const headers = await signUp('loner@example.com')
    const userId = (await call(headers, 'GET', 'session')).json.user.id
    expect((await call(headers, 'POST', 'push-tokens', { token: 'nope', platform: 'ios' })).status).toBe(422)

    const saved = await call(headers, 'POST', 'push-tokens', { token: token(1), platform: 'ios' })
    expect(saved).toMatchObject({ status: 200, json: { registered: true } })
    expect(await listUserPushTokens(db, userId)).toEqual([expect.objectContaining({ token: token(1) })])

    const removed = await call(headers, 'DELETE', `push-tokens/${encodeURIComponent(token(1))}`)
    expect(removed.json).toEqual({ removed: true })
    expect(await listUserPushTokens(db, userId)).toEqual([])
  })

  it('moves a token to whoever signs in on the device last, and drops it with the account', async () => {
    const alice = await signUp('alice@example.com')
    const bob = await signUp('bob@example.com')
    const aliceId = (await call(alice, 'GET', 'session')).json.user.id
    const bobId = (await call(bob, 'GET', 'session')).json.user.id
    await call(alice, 'POST', 'push-tokens', { token: token(1), platform: 'android' })
    await call(bob, 'POST', 'push-tokens', { token: token(1), platform: 'android' })
    expect(await listUserPushTokens(db, aliceId)).toEqual([])
    expect(await listUserPushTokens(db, bobId)).toHaveLength(1)

    // Alice cannot remove Bob's token.
    await call(alice, 'DELETE', `push-tokens/${encodeURIComponent(token(1))}`)
    expect(await listUserPushTokens(db, bobId)).toHaveLength(1)

    await call(bob, 'POST', 'account/delete', { password: 'correct-horse-battery' })
    expect(await listUserPushTokens(db, bobId)).toEqual([])
  })

  it('notifies scheduled outcomes to the assignee, else the owners, and forgets dead tokens', async () => {
    const { alice, bob } = await sharedWorkspace()
    const session = (await call(alice, 'GET', 'session')).json
    const bobId = (await call(bob, 'GET', 'session')).json.user.id
    await call(alice, 'POST', 'push-tokens', { token: token(1), platform: 'ios' })
    await call(bob, 'POST', 'push-tokens', { token: token(2), platform: 'ios' })
    await call(bob, 'POST', 'push-tokens', { token: token(3), platform: 'android' })

    const sentMessages: Array<PushMessage> = []
    const send = async (messages: Array<PushMessage>) => {
      sentMessages.push(...messages)
      return messages.map((message) =>
        message.to === token(3)
          ? { status: 'error' as const, message: 'gone', details: { error: 'DeviceNotRegistered' } }
          : { status: 'ok' as const, id: 'ticket' },
      )
    }
    const base = {
      jobId: 'job',
      organizationId: session.workspace.id,
      contentItemId: 'item-1',
      itemTitle: 'Lançamento',
      channel: 'instagram' as const,
    }
    const result = await pushScheduledRunOutcomes(db, send, {
      successes: [
        { ...base, assigneeId: bobId, trigger: 'scheduled' },
        // Manual jobs polled by the cron are not notified.
        { ...base, assigneeId: bobId, trigger: 'manual' },
      ],
      failures: [
        { ...base, assigneeId: null, trigger: 'scheduled', stage: 'dispatch', errorMessage: 'Token expirado.' },
      ],
    })

    expect(sentMessages.map((message) => [message.to, message.title])).toEqual([
      [token(2), 'Publicado no Instagram'],
      [token(3), 'Publicado no Instagram'],
      [token(1), 'Falha ao publicar no Instagram'],
    ])
    expect(sentMessages[2]).toMatchObject({
      body: '“Lançamento”: Token expirado.',
      data: { kind: 'publish-failed', itemId: 'item-1', workspaceId: session.workspace.id },
    })
    expect(result).toEqual({ sent: 2, failed: 1, removedTokens: 1 })
    expect(await listUserPushTokens(db, bobId)).toEqual([expect.objectContaining({ token: token(2) })])
  })
})

describe('zernio key (BYOK)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('lists, validates, saves and removes the workspace key', async () => {
    const headers = await userWithWorkspace('alice@example.com', 'Signum')
    const listed = await call(headers, 'GET', 'social/connections')
    expect(listed.json.zernioByok).toEqual({ hasCustomKey: false, keyHint: null, systemConfigured: false })

    expect((await call(headers, 'POST', 'social/zernio-key', { apiKey: 'short' })).status).toBe(422)

    vi.stubGlobal('fetch', async () => new Response('{}', { status: 401 }))
    const refused = await call(headers, 'POST', 'social/zernio-key', { apiKey: 'sk_refused_123456' })
    expect(refused).toMatchObject({ status: 422 })
    expect(refused.json.error).toContain('recusada')

    vi.stubGlobal('fetch', async () => Response.json({ profiles: [] }))
    const saved = await call(headers, 'POST', 'social/zernio-key', { apiKey: 'sk_live_1234567890' })
    expect(saved.json).toEqual({ hasCustomKey: true, keyHint: 'sk_••••7890' })
    expect((await call(headers, 'GET', 'social/connections')).json.zernioByok).toMatchObject({
      hasCustomKey: true,
      keyHint: 'sk_••••7890',
    })

    const removed = await call(headers, 'DELETE', 'social/zernio-key')
    expect(removed.json).toEqual({ hasCustomKey: false, keyHint: null })
  })
})

describe('analytics', () => {
  it('returns the workspace analytics for a period', async () => {
    const headers = await userWithWorkspace('alice@example.com', 'Signum')
    const { status, json } = await call(headers, 'GET', 'analytics?period=30d')
    expect(status).toBe(200)
    expect(json).toHaveProperty('kpis')
  })
})

describe('auth for the mobile app', () => {
  it('trusts the app scheme and Expo Go', () => {
    expect(TRUSTED_AUTH_ORIGINS).toEqual(['zora://', 'zora://*', 'exp://', 'exp://**'])
  })

  it('signs in with the expo-origin header the Expo client sends', async () => {
    await signUp('alice@example.com')
    const response = await auth.handler(
      new Request('http://localhost:3000/api/auth/sign-in/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'expo-origin': 'zora://' },
        body: JSON.stringify({ email: 'alice@example.com', password: 'correct-horse-battery' }),
      }),
    )
    expect(response.status).toBe(200)
    expect(response.headers.getSetCookie().join(';')).toContain('better-auth.session_token')
  })

  it('loads the app scheme into the origins Better Auth checks', async () => {
    // Better Auth skips the origin check under test, so check its config.
    const context = await auth.$context
    expect(context.trustedOrigins).toEqual(
      expect.arrayContaining(['zora://', 'zora://*', 'exp://', 'exp://**']),
    )
  })
})

describe('review: comments and approval', () => {
  it('keeps a comment thread and lets only the author (or an admin) delete a comment', async () => {
    const { alice, bob } = await sharedWorkspace()
    const id = (await call(alice, 'POST', 'content', { title: 'Post', channel: 'x', format: 'post' })).json.id

    expect((await call(alice, 'POST', `content/${id}/comments`, { body: '  ' })).status).toBe(422)
    const thread = await call(alice, 'POST', `content/${id}/comments`, { body: 'Revisa o título?' })
    expect(thread.status).toBe(200)
    expect(thread.json).toMatchObject({
      approval: null,
      comments: [{ kind: 'comment', body: 'Revisa o título?', authorName: 'Test User' }],
    })
    const commentId = thread.json.comments[0].id

    const seen = await call(bob, 'GET', `content/${id}/review`)
    expect(seen.json.comments).toHaveLength(1)
    const denied = await call(bob, 'DELETE', `comments/${commentId}`)
    expect(denied).toMatchObject({ status: 422, json: { error: 'Só quem escreveu o comentário pode apagá-lo.' } })
    expect((await call(alice, 'DELETE', `comments/${commentId}`)).status).toBe(200)
    expect((await call(bob, 'GET', `content/${id}/review`)).json.comments).toEqual([])
  })

  it('notifies the people involved in the item, not the author', async () => {
    const { alice, bob } = await sharedWorkspace()
    const bobId = (await call(bob, 'GET', 'session')).json.user.id
    await call(bob, 'POST', 'push-tokens', { token: 'ExponentPushToken[bob]', platform: 'ios' })
    await call(alice, 'POST', 'push-tokens', { token: 'ExponentPushToken[alice]', platform: 'ios' })
    const id = (
      await call(alice, 'POST', 'content', { title: 'Post', channel: 'x', format: 'post', assigneeId: bobId })
    ).json.id

    const requests: Array<Array<{ to: string; title: string; data: Record<string, string> }>> = []
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const messages = JSON.parse(String(init.body))
      requests.push(messages)
      return Response.json({ data: messages.map(() => ({ status: 'ok', id: 't' })) })
    })
    try {
      await call(alice, 'POST', `content/${id}/comments`, { body: 'Olha isso' })
    } finally {
      vi.unstubAllGlobals()
    }
    expect(requests).toEqual([
      [
        expect.objectContaining({
          to: 'ExponentPushToken[bob]',
          title: 'Test User comentou em “Post”',
          data: expect.objectContaining({ kind: 'comment', itemId: id }),
        }),
      ],
    ])
  })

  it('runs an approval round: request, changes, request again, approve', async () => {
    const { alice, bob } = await sharedWorkspace()
    const aliceId = (await call(alice, 'GET', 'session')).json.user.id
    const bobId = (await call(bob, 'GET', 'session')).json.user.id
    const id = (await call(alice, 'POST', 'content', { title: 'Post', channel: 'x', format: 'post' })).json.id

    // Alice is the only owner: she must name someone else.
    const nobody = await call(alice, 'POST', `content/${id}/approval`, {})
    expect(nobody.status).toBe(422)
    expect((await call(alice, 'POST', `content/${id}/approval`, { reviewerId: aliceId })).status).toBe(422)

    const asked = await call(alice, 'POST', `content/${id}/approval`, { reviewerId: bobId, note: 'Pode ver?' })
    expect(asked.json.approval).toMatchObject({ status: 'pending', reviewerId: bobId, requestedById: aliceId })
    expect((await call(bob, 'GET', 'approvals/mine')).json).toEqual([
      expect.objectContaining({ item: expect.objectContaining({ id }) }),
    ])
    // The owner can decide too; she sees it in her queue as well.
    expect((await call(alice, 'GET', 'approvals/mine')).json).toHaveLength(1)

    const noNote = await call(bob, 'POST', `content/${id}/approval/decision`, { decision: 'changes_requested' })
    expect(noNote).toMatchObject({ status: 422, json: { error: 'Diga o que precisa mudar.' } })
    const changes = await call(bob, 'POST', `content/${id}/approval/decision`, {
      decision: 'changes_requested',
      note: 'Troca a foto.',
    })
    expect(changes.json.approval).toMatchObject({ status: 'changes_requested', decidedById: bobId })
    // Nothing is pending any more.
    expect(
      (await call(bob, 'POST', `content/${id}/approval/decision`, { decision: 'approved' })).status,
    ).toBe(422)

    await call(alice, 'POST', `content/${id}/approval`, { reviewerId: bobId })
    const approved = await call(bob, 'POST', `content/${id}/approval/decision`, { decision: 'approved' })
    expect(approved.json.approval).toMatchObject({ status: 'approved' })
    expect(approved.json.comments.map((entry: { kind: string }) => entry.kind)).toEqual([
      'approval_requested',
      'changes_requested',
      'approval_requested',
      'approved',
    ])
    expect((await call(alice, 'GET', 'approvals')).json).toEqual([
      expect.objectContaining({ contentItemId: id, status: 'approved' }),
    ])
  })

  it('lets a member decide only when asked, and the requester cancel', async () => {
    const { alice, bob } = await sharedWorkspace()
    const id = (await call(bob, 'POST', 'content', { title: 'Do Bob', channel: 'x', format: 'post' })).json.id
    // Bob (a member) asks the owners and admins.
    expect((await call(bob, 'POST', `content/${id}/approval`, {})).json.approval).toMatchObject({
      status: 'pending',
      reviewerId: null,
    })
    expect((await call(bob, 'GET', 'approvals/mine')).json).toEqual([])
    const self = await call(bob, 'POST', `content/${id}/approval/decision`, { decision: 'approved' })
    expect(self.status).toBe(422)

    const canceled = await call(bob, 'DELETE', `content/${id}/approval`)
    expect(canceled.json.approval).toBeNull()
    expect(canceled.json.comments.at(-1)).toMatchObject({ kind: 'approval_canceled' })
    expect((await call(alice, 'GET', 'approvals/mine')).json).toEqual([])
  })
})

describe('feed preview', () => {
  it('lists published and dated posts of a channel, newest first, with their cover', async () => {
    const headers = await userWithWorkspace('alice@example.com', 'Signum')
    const day = (n: number) => new Date(Date.UTC(2030, 0, n, 12)).toISOString()
    const make = (title: string, extra: Record<string, unknown>) =>
      call(headers, 'POST', 'content', { title, channel: 'instagram', format: 'post', ...extra })
    await make('Ideia', {})
    await make('Pronto', { status: 'ready', scheduledAt: day(3) })
    await make('Agendado', { status: 'scheduled', scheduledAt: day(5) })
    await make('Publicado', { status: 'published', publishedAt: day(1) })
    await call(headers, 'POST', 'content', { title: 'Outro canal', channel: 'x', format: 'post', status: 'published' })

    const feed = await call(headers, 'GET', 'feed?channel=instagram')
    expect(feed.status).toBe(200)
    expect(feed.json.map((tile: { item: { title: string } }) => tile.item.title)).toEqual([
      'Agendado',
      'Pronto',
      'Publicado',
    ])
    expect(feed.json[0]).toMatchObject({ cover: null, mediaCount: 0 })
    expect((await call(headers, 'GET', 'feed?channel=myspace')).status).toBe(422)
  })
})
