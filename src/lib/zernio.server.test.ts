import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { closeTestDb, createTestDb, resetDatabase } from '../../test/db'
import type { Database } from '../db/client.server'
import { contentAsset, contentItem, member, organization, user } from '../db/schema'
import type { MediaBucket } from './content-assets.server'
import {
  disconnectChannel,
  pollChannelConnection,
  startChannelConnection,
  syncWorkspaceConnections,
} from './social-connections.server'
import { importRecentSocialPosts, syncItemSocialMetrics } from './social-metrics.server'
import { pollPublishJob, publishContentItemNow } from './social-publish.server'
import {
  completeZernioOAuthCallback,
  createZernioClient,
  getWorkspaceZernioByokInfo,
  removeWorkspaceZernioApiKey,
  resolveWorkspaceZernioClient,
  saveWorkspaceZernioApiKey,
} from './zernio.server'

const APP_URL = 'https://zora.lume.software'

function fakeBucket(): MediaBucket {
  return {
    async put() {},
    async get() {
      return {
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array([1, 2, 3, 4]))
            controller.close()
          },
        }),
        size: 4,
        httpEtag: '"etag-1"',
      }
    },
    async delete() {},
  }
}

describe('zernio fallback integration', () => {
  let db: Database

  beforeAll(async () => {
    db = await createTestDb()
  })
  afterAll(async () => {
    await closeTestDb(db)
  })
  beforeEach(async () => {
    await resetDatabase(db)
    const now = new Date()
    await db.insert(user).values({
      id: 'u-1',
      name: 'Douglas',
      email: 'douglas@example.com',
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(organization).values({
      id: 'org-1',
      name: 'Zora Studio',
      slug: 'zora-studio',
      createdAt: now,
    })
    await db.insert(member).values({
      id: 'm-1',
      organizationId: 'org-1',
      userId: 'u-1',
      role: 'owner',
      createdAt: now,
    })
  })

  it('connects, publishes (including async poll), imports analytics, syncs metrics, and disconnects via Zernio', async () => {
    let postCallCount = 0
    let deletedAccountId: string | null = null

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      const method = init?.method ?? 'GET'

      // 1. Profile creation (409 conflict returns existingProfileId)
      if (url.endsWith('/profiles') && method === 'POST') {
        return new Response(
          JSON.stringify({
            error: 'Already exists',
            code: 'profile_external_id_conflict',
            details: { existingProfileId: 'prof_123' },
          }),
          { status: 409 },
        )
      }
      // 2. OAuth connect URL
      if (url.includes('/connect/instagram')) {
        return new Response(
          JSON.stringify({ authUrl: 'https://zernio.com/oauth/instagram?state=abc' }),
          { status: 200 },
        )
      }
      // 3. Health check
      if (url.includes('/accounts/health')) {
        return new Response(
          JSON.stringify({
            accounts: [
              {
                accountId: 'acc_ig_1',
                platform: 'instagram',
                username: 'zora.studio',
                status: 'healthy',
                canPost: true,
                tokenValid: true,
                needsReconnect: false,
                issues: [],
              },
            ],
          }),
          { status: 200 },
        )
      }
      // 4. Delete account
      if (url.endsWith('/accounts/acc_ig_1') && method === 'DELETE') {
        deletedAccountId = 'acc_ig_1'
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      // 5. Media presign + PUT
      if (url.endsWith('/media/presign') && method === 'POST') {
        return new Response(
          JSON.stringify({
            uploadUrl: 'https://upload.zernio.test/put-here',
            publicUrl: 'https://media.zernio.com/temp/cover.jpg',
          }),
          { status: 200 },
        )
      }
      if (url === 'https://upload.zernio.test/put-here' && method === 'PUT') {
        return new Response(null, { status: 200 })
      }
      // 6. Create post (returns processing first, then published on GET poll)
      if (url.endsWith('/posts') && method === 'POST') {
        postCallCount += 1
        return new Response(
          JSON.stringify({
            post: {
              _id: 'zpost_999',
              status: 'publishing',
              platforms: [
                { platform: 'instagram', accountId: 'acc_ig_1', status: 'publishing' },
              ],
            },
          }),
          { status: 201 },
        )
      }
      if (url.endsWith('/posts/zpost_999') && method === 'GET') {
        return new Response(
          JSON.stringify({
            post: {
              _id: 'zpost_999',
              status: 'published',
              platforms: [
                {
                  platform: 'instagram',
                  accountId: 'acc_ig_1',
                  status: 'published',
                  platformPostId: 'ig_live_999',
                  platformPostUrl: 'https://www.instagram.com/p/ZERNIO999/',
                },
              ],
            },
          }),
          { status: 200 },
        )
      }
      // 7. Analytics list (matches published post + 1 external post)
      if (url.includes('/analytics')) {
        return new Response(
          JSON.stringify({
            posts: [
              {
                _id: 'an_1',
                latePostId: 'zpost_999',
                platform: 'instagram',
                publishedAt: '2026-12-03T12:00:00Z',
                platformPostUrl: 'https://www.instagram.com/p/ZERNIO999/',
                content: 'Publicado via Zernio!',
                mediaType: 'image',
                analytics: {
                  likes: 120,
                  comments: 14,
                  shares: 8,
                  saves: 22,
                  impressions: 2400,
                  reach: 1900,
                },
              },
              {
                _id: 'an_ext_2',
                latePostId: null,
                platform: 'instagram',
                publishedAt: '2026-12-02T15:00:00Z',
                platformPostUrl: 'https://www.instagram.com/reel/EXT2/',
                content: 'Reel publicado fora do Zora',
                mediaType: 'reel',
                analytics: { likes: 450, comments: 30, views: 8500, reach: 6200 },
              },
            ],
          }),
          { status: 200 },
        )
      }

      return new Response('Not found', { status: 404 })
    }

    const zernio = createZernioClient({
      apiKey: 'sk_test_zernio',
      appUrl: APP_URL,
      fetch: mockFetch,
    })!

    const t0 = new Date('2026-12-03T12:00:00Z')
    const started = await startChannelConnection(
      db,
      null,
      { organizationId: 'org-1', workspaceName: 'Zora Studio', userId: 'u-1', channel: 'instagram' },
      t0,
      null,
      zernio,
    )
    expect(started.connection.provider).toBe('zernio')
    expect(started.connection.accountMeta.zernioProfileId).toBe('prof_123')

    const completed = await completeZernioOAuthCallback(
      db,
      zernio,
      {
        state: started.state,
        connected: 'true',
        accountId: 'acc_ig_1',
        username: 'zora.studio',
        profileId: 'prof_123',
        error: null,
      },
      t0,
    )
    expect(completed.ok).toBe(true)
    if (!completed.ok) return
    expect(completed.connection.accountName).toBe('@zora.studio')

    const polled = await pollChannelConnection(db, null, 'org-1', 'instagram', t0)
    expect(polled?.done).toBe(true)

    const synced = await syncWorkspaceConnections(db, null, 'org-1', t0, null, zernio)
    expect(synced[0]?.status).toBe('connected')

    // Create item + image asset and publish via Zernio (treg = null, instagramNative = null)
    await db.insert(contentItem).values({
      id: 'item-1',
      organizationId: 'org-1',
      title: 'Post Zernio',
      body: 'Publicado via Zernio!',
      channel: 'instagram',
      format: 'post',
      status: 'ready',
      createdById: 'u-1',
      createdAt: t0,
      updatedAt: t0,
    })
    await db.insert(contentAsset).values({
      id: 'asset-1',
      contentItemId: 'item-1',
      filename: 'cover.jpg',
      contentType: 'image/jpeg',
      size: 4,
      createdById: 'u-1',
      createdAt: t0,
    })

    const pub = await publishContentItemNow(
      { db, bucket: fakeBucket(), treg: null, zernio },
      { organizationId: 'org-1', itemId: 'item-1', userId: 'u-1', trigger: 'manual' },
      t0,
    )
    expect(postCallCount).toBe(1)
    expect(pub?.job.status).toBe('processing')
    expect(pub?.job.providerState.zernioPostId).toBe('zpost_999')

    const finished = await pollPublishJob(
      { db, bucket: fakeBucket(), treg: null, zernio },
      'org-1',
      pub!.job.id,
      new Date(t0.getTime() + 20_000),
    )
    expect(finished?.job.status).toBe('published')
    expect(finished?.job.publishedUrl).toBe('https://www.instagram.com/p/ZERNIO999/')

    // Sync metrics for the published item
    const metrics = await syncItemSocialMetrics(
      { db, treg: null, zernio },
      { organizationId: 'org-1', itemId: 'item-1' },
      t0,
    )
    expect(metrics.snapshot).not.toBeNull()
    expect(metrics.snapshot?.likes).toBe(120)
    expect(metrics.snapshot?.reach).toBe(1900)
    expect(metrics.snapshot?.saves).toBe(22)

    // Import external posts from Zernio Analytics (dedupes the already-published item-1)
    const imported = await importRecentSocialPosts(
      { db, treg: null, zernio },
      { organizationId: 'org-1', channel: 'instagram' },
      t0,
    )
    expect(imported.imported).toBe(1)

    // Disconnect calls Zernio DELETE /v1/accounts/acc_ig_1
    await disconnectChannel(db, null, 'org-1', 'instagram', zernio)
    expect(deletedAccountId).toBe('acc_ig_1')
  })

  it('validates, encrypts, resolves, and removes workspace BYOK Zernio API keys', async () => {
    const encSecret = '0123456789abcdef0123456789abcdef'
    let lastAuthHeader: string | null = null
    const mockFetch: typeof fetch = async (_input, init) => {
      const headers = new Headers(init?.headers)
      lastAuthHeader = headers.get('Authorization')
      if (lastAuthHeader === 'Bearer sk_invalid_key_0000') {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 })
      }
      return new Response(JSON.stringify({ profiles: [] }), { status: 200 })
    }

    // Invalid key is rejected before saving.
    await expect(
      saveWorkspaceZernioApiKey(db, {
        organizationId: 'org-1',
        userId: 'u-1',
        apiKey: 'sk_invalid_key_0000',
        encryptionSecret: encSecret,
        appUrl: APP_URL,
        fetch: mockFetch,
      }),
    ).rejects.toThrow(/recusada/i)

    // Valid BYOK key is saved encrypted and masked.
    const saved = await saveWorkspaceZernioApiKey(db, {
      organizationId: 'org-1',
      userId: 'u-1',
      apiKey: 'sk_live_customer_9876',
      encryptionSecret: encSecret,
      appUrl: APP_URL,
      fetch: mockFetch,
    })
    expect(saved).toEqual({ hasCustomKey: true, keyHint: 'sk_••••9876' })
    expect(await getWorkspaceZernioByokInfo(db, 'org-1')).toEqual(saved)

    // Resolved client uses the workspace's BYOK key instead of the system key.
    const resolved = await resolveWorkspaceZernioClient(db, {
      organizationId: 'org-1',
      encryptionSecret: encSecret,
      systemApiKey: 'sk_system_default_1111',
      appUrl: APP_URL,
      fetch: mockFetch,
    })
    await resolved!.listAccounts('prof_1')
    expect(lastAuthHeader).toBe('Bearer sk_live_customer_9876')

    // Removing BYOK falls back to the system key.
    await removeWorkspaceZernioApiKey(db, 'org-1')
    expect(await getWorkspaceZernioByokInfo(db, 'org-1')).toEqual({
      hasCustomKey: false,
      keyHint: null,
    })
    const fallback = await resolveWorkspaceZernioClient(db, {
      organizationId: 'org-1',
      encryptionSecret: encSecret,
      systemApiKey: 'sk_system_default_1111',
      appUrl: APP_URL,
      fetch: mockFetch,
    })
    await fallback!.listAccounts('prof_1')
    expect(lastAuthHeader).toBe('Bearer sk_system_default_1111')
  })

  it('recovers via idempotent polling when POST /v1/posts times out while Zernio finishes publishing', async () => {
    const bucket = fakeBucket()

    let postCalls = 0
    const seenIdempotencyKeys: Array<string | null> = []

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const method = (init?.method ?? 'GET').toUpperCase()
      const headers = new Headers(init?.headers)

      if (url.endsWith('/profiles') && method === 'POST') {
        return new Response(JSON.stringify({ profile: { _id: 'prof_to' } }), { status: 201 })
      }
      if (url.includes('/connect/instagram') && method === 'GET') {
        return new Response(JSON.stringify({ authUrl: 'https://zernio.com/oauth/to' }), { status: 200 })
      }
      if (url.endsWith('/media/presign') && method === 'POST') {
        return new Response(
          JSON.stringify({
            uploadUrl: 'https://upload.zernio.test/put-to',
            publicUrl: 'https://cdn.zernio.test/media/to.jpg',
          }),
          { status: 200 },
        )
      }
      if (url === 'https://upload.zernio.test/put-to' && method === 'PUT') {
        return new Response(null, { status: 200 })
      }
      if (url.endsWith('/posts') && method === 'POST') {
        postCalls += 1
        seenIdempotencyKeys.push(headers.get('Idempotency-Key'))
        if (postCalls === 1) {
          const abortErr = new Error('The operation was aborted')
          abortErr.name = 'AbortError'
          throw abortErr
        }
        if (postCalls === 2) {
          return new Response(
            JSON.stringify({ error: 'Idempotent request still in progress' }),
            { status: 409 },
          )
        }
        return new Response(
          JSON.stringify({
            post: {
              _id: 'zpost_recovered',
              status: 'published',
              platforms: [
                {
                  platform: 'instagram',
                  accountId: 'acc_ig_to',
                  status: 'published',
                  platformPostId: 'ig_live_recovered',
                  platformPostUrl: 'https://www.instagram.com/p/RECOVERED/',
                },
              ],
            },
          }),
          { status: 200 },
        )
      }
      return new Response('Not found', { status: 404 })
    }

    const zernio = createZernioClient({
      apiKey: 'sk_test_zernio',
      appUrl: APP_URL,
      fetch: mockFetch,
    })!

    const t0 = new Date('2026-12-03T12:00:00Z')
    const started = await startChannelConnection(
      db,
      null,
      { organizationId: 'org-1', workspaceName: 'Zora Studio', userId: 'u-1', channel: 'instagram' },
      t0,
      null,
      zernio,
    )
    await completeZernioOAuthCallback(
      db,
      zernio,
      {
        state: started.state,
        connected: 'true',
        accountId: 'acc_ig_to',
        username: 'zora.studio',
        profileId: 'prof_to',
        error: null,
      },
      t0,
    )

    await db.insert(contentItem).values({
      id: 'item-to-1',
      organizationId: 'org-1',
      title: 'Post lento no Instagram',
      channel: 'instagram',
      format: 'post',
      status: 'ready',
      body: 'Testando recuperação de timeout',
      assigneeId: 'u-1',
      createdById: 'u-1',
      createdAt: t0,
      updatedAt: t0,
    })
    await db.insert(contentAsset).values({
      id: 'asset-to-1',
      contentItemId: 'item-to-1',
      filename: 'foto.jpg',
      contentType: 'image/jpeg',
      size: 4,
      createdById: 'u-1',
      createdAt: t0,
    })

    // 1. Initial publish times out -> job stays `processing` instead of failing.
    const first = await publishContentItemNow(
      { db, bucket, treg: null, zernio },
      { organizationId: 'org-1', itemId: 'item-to-1', userId: 'u-1', trigger: 'manual' },
      t0,
    )
    expect(first?.job.status).toBe('processing')
    expect(first?.job.providerState.zernioPendingRequest?.idempotencyKey).toBe(
      `zora-${first!.job.id}`,
    )

    // 2. First poll gets 409 (in-progress) -> stays `processing`.
    const second = await pollPublishJob(
      { db, bucket, treg: null, zernio },
      'org-1',
      first!.job.id,
      new Date('2026-12-03T12:00:20Z'),
    )
    expect(second?.job.status).toBe('processing')

    // 3. Second poll replays same Idempotency-Key -> Zernio returns 200 published.
    const third = await pollPublishJob(
      { db, bucket, treg: null, zernio },
      'org-1',
      first!.job.id,
      new Date('2026-12-03T12:00:40Z'),
    )
    expect(third?.job.status).toBe('published')
    expect(third?.job.publishedUrl).toBe('https://www.instagram.com/p/RECOVERED/')
    expect(third?.item?.status).toBe('published')
    expect(postCalls).toBe(3)
    expect(new Set(seenIdempotencyKeys).size).toBe(1)
  })
})
