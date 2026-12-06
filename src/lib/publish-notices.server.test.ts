import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { closeTestDb, createTestDb, resetDatabase } from '../../test/db'
import { contentApproval, contentItem, member, organization, socialConnection, user } from '../db/schema'
import { collectPublishNotices } from './publish-notices.server'

const db = await createTestDb()

beforeEach(async () => {
  await resetDatabase(db)
})

afterAll(async () => {
  await closeTestDb(db)
})

const now = new Date('2030-03-01T12:00:00Z')
const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000)

async function seed() {
  await db.insert(user).values([
    { id: 'u-owner', name: 'Owner', email: 'owner@example.com', emailVerified: true, createdAt: now, updatedAt: now },
    { id: 'u-rev', name: 'Rev', email: 'rev@example.com', emailVerified: true, createdAt: now, updatedAt: now },
  ])
  await db.insert(organization).values({ id: 'org', name: 'Org', slug: 'org', createdAt: now })
  await db.insert(member).values([
    { id: 'm1', organizationId: 'org', userId: 'u-owner', role: 'owner', createdAt: now },
    { id: 'm2', organizationId: 'org', userId: 'u-rev', role: 'member', createdAt: now },
  ])
}

async function scheduled(id: string, channel: 'instagram' | 'x' | 'blog', at: Date) {
  await db.insert(contentItem).values({
    id,
    organizationId: 'org',
    title: id,
    channel,
    format: 'post',
    status: 'scheduled',
    scheduledAt: at,
    createdById: 'u-owner',
  })
}

describe('publish notices', () => {
  it('reminds to post by hand when no account is connected, once per scheduled time', async () => {
    await seed()
    await scheduled('manual', 'instagram', minutesAgo(1))
    await scheduled('blog', 'blog', minutesAgo(5))
    await scheduled('too-old', 'instagram', minutesAgo(180))
    await scheduled('future', 'instagram', new Date(now.getTime() + 60_000))

    const first = await collectPublishNotices(db, now)
    expect(first).toHaveLength(2)
    expect(first).toEqual(
      expect.arrayContaining([
        {
          userIds: ['u-owner'],
          title: 'Hora de publicar no Instagram',
          body: '“manual”: toque para salvar a mídia e copiar a legenda.',
          data: { kind: 'publish-reminder', itemId: 'manual', workspaceId: 'org' },
        },
        expect.objectContaining({ title: 'Hora de publicar no Blog' }),
      ]),
    )
    expect(await collectPublishNotices(db, now)).toEqual([])
  })

  it('leaves connected channels to the publisher, and warns when approval holds an item', async () => {
    await seed()
    await db.insert(socialConnection).values({
      id: 'c1',
      organizationId: 'org',
      channel: 'x',
      provider: 'treg',
      externalToolName: 'x_post',
      status: 'connected',
      connectedById: 'u-owner',
      createdAt: now,
      updatedAt: now,
    })
    await scheduled('auto', 'x', minutesAgo(1))
    await scheduled('held', 'x', minutesAgo(1))
    await db.insert(contentApproval).values({
      contentItemId: 'held',
      organizationId: 'org',
      status: 'pending',
      reviewerId: 'u-rev',
      requestedById: 'u-owner',
      requestedAt: now,
    })

    expect(await collectPublishNotices(db, now)).toEqual([
      {
        userIds: ['u-owner', 'u-rev'],
        title: 'Não publicado: “held” aguarda aprovação',
        body: 'Estava agendado para agora no X. Sai assim que for aprovado.',
        data: { kind: 'approval-blocked', itemId: 'held', workspaceId: 'org' },
      },
    ])
  })
})
