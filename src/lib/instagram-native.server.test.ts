import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { closeTestDb, createTestDb, resetDatabase } from '../../test/db'
import type { Database } from '../db/client.server'
import { contentAsset, contentItem, member, organization, socialOauthToken, user } from '../db/schema'
import type { MediaBucket } from './content-assets.server'
import {
  completeInstagramOAuthCallback,
  decryptToken,
  encryptToken,
  getValidInstagramAccessToken,
  parseMetaSignedRequest,
  processMetaDataDeletionRequest,
  signPublicMediaUrl,
  verifyPublicMediaSignature,
} from './instagram-native.server'
import type { InstagramNativeConfig } from './instagram-native.server'
import {
  disconnectChannel,
  pollChannelConnection,
  startChannelConnection,
} from './social-connections.server'
import { publishContentItemNow } from './social-publish.server'

const SECRET = '0123456789abcdef0123456789abcdef'
const APP_URL = 'https://zora.lume.software'

function fakeBucket(): MediaBucket {
  return {
    async put() {},
    async get() {
      return null
    },
    async delete() {},
  }
}

describe('instagram native integration', () => {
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
      name: 'Zora',
      slug: 'zora',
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

  it('encrypts and decrypts tokens with AES-256-GCM and rejects tampering', async () => {
    const encrypted = await encryptToken('IGAA-super-secret-token', SECRET)
    expect(encrypted.startsWith('v1.')).toBe(true)
    expect(encrypted).not.toContain('IGAA')
    expect(await decryptToken(encrypted, SECRET)).toBe('IGAA-super-secret-token')

    const tampered = `${encrypted.slice(0, -2)}AA`
    await expect(decryptToken(tampered, SECRET)).rejects.toThrow()
  })

  it('signs and verifies temporary public media URLs and rejects localhost or expired links', async () => {
    const now = new Date('2026-11-30T12:00:00Z')
    const signed = await signPublicMediaUrl({
      appUrl: APP_URL,
      secret: SECRET,
      organizationId: 'org-1',
      assetId: 'asset-1',
      ttlSeconds: 600,
      now,
    })
    const url = new URL(signed)
    expect(url.pathname).toBe('/api/public-media/asset-1')
    expect(
      await verifyPublicMediaSignature({
        secret: SECRET,
        organizationId: url.searchParams.get('org')!,
        assetId: 'asset-1',
        exp: Number(url.searchParams.get('exp')),
        sig: url.searchParams.get('sig')!,
        now: new Date('2026-11-30T12:05:00Z'),
      }),
    ).toBe(true)

    // Expired
    expect(
      await verifyPublicMediaSignature({
        secret: SECRET,
        organizationId: 'org-1',
        assetId: 'asset-1',
        exp: Number(url.searchParams.get('exp')),
        sig: url.searchParams.get('sig')!,
        now: new Date('2026-11-30T12:15:00Z'),
      }),
    ).toBe(false)

    // Localhost rejected
    await expect(
      signPublicMediaUrl({
        appUrl: 'http://localhost:3000',
        secret: SECRET,
        organizationId: 'org-1',
        assetId: 'asset-1',
      }),
    ).rejects.toThrow(/HTTPS/i)
  })

  it('completes OAuth, publishes natively without treg, auto-refreshes tokens, and cascades disconnect', async () => {
    const calls: Array<{ method: string; url: string }> = []
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      const method = init?.method ?? 'GET'
      calls.push({ method, url })

      if (url.startsWith('https://api.instagram.com/oauth/access_token')) {
        return new Response(
          JSON.stringify({
            access_token: 'SHORT_TOKEN',
            user_id: '17841400999',
            permissions: ['instagram_business_basic', 'instagram_business_content_publish'],
          }),
          { status: 200 },
        )
      }
      if (url.startsWith('https://graph.instagram.com/access_token')) {
        return new Response(
          JSON.stringify({ access_token: 'LONG_TOKEN_60D', expires_in: 5184000 }),
          { status: 200 },
        )
      }
      if (url.startsWith('https://graph.instagram.com/refresh_access_token')) {
        return new Response(
          JSON.stringify({ access_token: 'REFRESHED_TOKEN_60D', expires_in: 5184000 }),
          { status: 200 },
        )
      }
      if (url.startsWith('https://graph.instagram.com/v22.0/me')) {
        return new Response(
          JSON.stringify({ user_id: '17841400999', username: 'zora.studio' }),
          { status: 200 },
        )
      }
      if (url.includes('/17841400999/media_publish')) {
        return new Response(JSON.stringify({ id: 'ig-media-777' }), { status: 200 })
      }
      if (url.includes('/17841400999/media')) {
        expect(url).toContain('image_url=https%3A%2F%2Fzora.lume.software%2Fapi%2Fpublic-media%2F')
        return new Response(JSON.stringify({ id: 'ig-container-123' }), { status: 200 })
      }
      if (url.includes('/ig-media-777')) {
        return new Response(
          JSON.stringify({ permalink: 'https://www.instagram.com/p/ZORA777/' }),
          { status: 200 },
        )
      }
      return new Response('Not found', { status: 404 })
    }

    const config: InstagramNativeConfig = {
      appId: 'ig-app-123',
      appSecret: 'ig-secret-456',
      appUrl: APP_URL,
      encryptionSecret: SECRET,
      fetch: mockFetch,
    }

    const t0 = new Date('2026-11-01T12:00:00Z')
    const started = await startChannelConnection(
      db,
      null,
      { organizationId: 'org-1', userId: 'u-1', channel: 'instagram' },
      t0,
      config,
    )
    expect(started.connection.provider).toBe('native')
    expect(started.connection.status).toBe('pending')
    expect(started.consentUrl).toContain('client_id=ig-app-123')

    const completed = await completeInstagramOAuthCallback(
      db,
      config,
      { state: started.state, code: 'AUTH_CODE_ABC#_', error: null, errorDescription: null },
      t0,
    )
    expect(completed.ok).toBe(true)
    if (!completed.ok) return
    expect(completed.connection.status).toBe('connected')
    expect(completed.connection.accountName).toBe('@zora.studio')
    expect(completed.connection.accountId).toBe('17841400999')

    const polled = await pollChannelConnection(db, null, 'org-1', 'instagram', t0)
    expect(polled?.done).toBe(true)
    expect(polled?.connection.status).toBe('connected')

    // Create an Instagram image item + asset and publish natively with treg = null!
    await db.insert(contentItem).values({
      id: 'item-1',
      organizationId: 'org-1',
      title: 'Lançamento Zora',
      body: 'Chegou a integração nativa do Instagram!',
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
      size: 12345,
      createdById: 'u-1',
      createdAt: t0,
    })

    const published = await publishContentItemNow(
      { db, bucket: fakeBucket(), treg: null, instagramNative: config },
      { organizationId: 'org-1', itemId: 'item-1', userId: 'u-1', trigger: 'manual' },
      t0,
    )
    expect(published?.job.status).toBe('published')
    expect(published?.job.remotePostId).toBe('ig-media-777')
    expect(published?.job.publishedUrl).toBe('https://www.instagram.com/p/ZORA777/')

    // Auto-refresh when within 14 days of expiry (day 50 of 60).
    const day50 = new Date(t0.getTime() + 50 * 24 * 60 * 60 * 1000)
    const refreshed = await getValidInstagramAccessToken(db, config, completed.connection.id, day50)
    expect(refreshed).toBe('REFRESHED_TOKEN_60D')

    // Disconnecting removes both connection and encrypted token row via cascade.
    await disconnectChannel(db, null, 'org-1', 'instagram')
    const tokens = await db
      .select()
      .from(socialOauthToken)
      .where(eq(socialOauthToken.connectionId, completed.connection.id))
    expect(tokens).toHaveLength(0)
  })

  it('verifies Meta signed_request and deletes matching Instagram connections on data deletion callback', async () => {
    const appSecret = 'meta-app-secret-xyz'
    const payloadJson = JSON.stringify({
      algorithm: 'HMAC-SHA256',
      user_id: '17841400999',
      issued_at: 1700000000,
    })
    const b64u = (bytes: Uint8Array) =>
      btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '')
    const encodedPayload = b64u(new TextEncoder().encode(payloadJson))
    const hmacKey = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(appSecret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    )
    const sig = new Uint8Array(
      await crypto.subtle.sign('HMAC', hmacKey, new TextEncoder().encode(encodedPayload)),
    )
    const signedRequest = `${b64u(sig)}.${encodedPayload}`

    // Rejects invalid signature
    expect(await parseMetaSignedRequest(`bad.${encodedPayload}`, appSecret)).toBeNull()
    expect(await parseMetaSignedRequest(signedRequest, 'wrong-secret')).toBeNull()

    // Seed an Instagram connection for user_id 17841400999
    const started = await startChannelConnection(
      db,
      null,
      { organizationId: 'org-1', userId: 'u-1', channel: 'instagram' },
      new Date(),
      { appId: 'ig-1', appSecret, appUrl: APP_URL, encryptionSecret: SECRET },
    )
    await db
      .update((await import('../db/schema')).socialConnection)
      .set({ status: 'connected', accountId: '17841400999', pendingState: null })
      .where(eq((await import('../db/schema')).socialConnection.id, started.connection.id))

    const res = await processMetaDataDeletionRequest(
      db,
      { appSecret, appUrl: APP_URL },
      signedRequest,
    )
    expect(res).not.toBeNull()
    expect(res!.deletedConnections).toBe(1)
    expect(res!.confirmation_code).toMatch(/^zora_[a-f0-9]{16}$/)
    expect(res!.url).toBe(`${APP_URL}/data-deletion?code=${res!.confirmation_code}`)
  })
})
