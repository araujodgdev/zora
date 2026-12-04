import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { closeTestDb, createTestDb, resetDatabase } from '../../test/db'
import { createAuth, TRUSTED_AUTH_ORIGINS } from './auth.server'
import type { MediaBucket } from './content-assets.server'
import type { ServerEnv } from './env.server'
import type { Mailer, OutgoingEmail } from './mailer.server'
import { handleMobileApiRequest, matchMobileRoute } from './mobile-api.server'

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
