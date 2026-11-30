import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { closeTestDb, createTestDb, resetDatabase } from '../../test/db'
import type { Database } from '../db/client.server'
import { featureFlag, user } from '../db/schema'
import { isFlagOn } from './feature-flags'
import type { FeatureFlagDefinition } from './feature-flags'
import {
  FeatureFlagUserNotFoundError,
  UnknownFeatureFlagError,
  isFeatureEnabled,
  listFeatureFlags,
  removeFeatureFlagUserOverride,
  resolveFeatureFlags,
  setFeatureFlagState,
  setFeatureFlagUserOverride,
} from './feature-flags.server'
import { isPlatformAdmin } from './platform-admin.server'

const FLAGS: ReadonlyArray<FeatureFlagDefinition> = [
  { key: 'alpha', label: 'Alpha', description: 'Primeira.' },
  { key: 'beta', label: 'Beta', description: 'Segunda.' },
]

describe('feature flags', () => {
  let db: Database

  beforeAll(async () => {
    db = await createTestDb()
  })
  afterAll(async () => {
    await closeTestDb(db)
  })
  beforeEach(async () => {
    await resetDatabase(db)
    await db.insert(user).values([
      {
        id: 'admin-1',
        name: 'Admin',
        email: 'contatodoug.a@gmail.com',
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: 'user-1',
        name: 'Maria',
        email: 'maria@example.com',
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ])
  })

  it('lists every declared flag, off until set', async () => {
    const flags = await listFeatureFlags(db, FLAGS)
    expect(flags.map((flag) => [flag.key, flag.state, flag.updatedAt, flag.users])).toEqual([
      ['alpha', 'off', null, []],
      ['beta', 'off', null, []],
    ])
  })

  it('stores and updates a state, recording who changed it', async () => {
    const first = await setFeatureFlagState(db, 'alpha', 'admins', 'admin-1', FLAGS)
    expect(first).toMatchObject({ key: 'alpha', state: 'admins', updatedByName: 'Admin' })
    expect(first.updatedAt).toBeInstanceOf(Date)

    const second = await setFeatureFlagState(db, 'alpha', 'on', 'admin-1', FLAGS)
    expect(second.state).toBe('on')
    expect(await db.select().from(featureFlag)).toHaveLength(1)
  })

  it('refuses unknown keys', async () => {
    await expect(setFeatureFlagState(db, 'nope', 'on', 'admin-1', FLAGS)).rejects.toBeInstanceOf(
      UnknownFeatureFlagError,
    )
    await expect(
      setFeatureFlagUserOverride(db, 'nope', 'maria@example.com', true, 'admin-1', FLAGS),
    ).rejects.toBeInstanceOf(UnknownFeatureFlagError)
  })

  it('resolves states per audience', async () => {
    await setFeatureFlagState(db, 'alpha', 'admins', 'admin-1', FLAGS)
    await setFeatureFlagState(db, 'beta', 'on', 'admin-1', FLAGS)
    expect(await resolveFeatureFlags(db, 'user-1', false, FLAGS)).toEqual({
      alpha: false,
      beta: true,
    })
    expect(await resolveFeatureFlags(db, 'admin-1', true, FLAGS)).toEqual({
      alpha: true,
      beta: true,
    })
    expect(await isFeatureEnabled(db, 'alpha', 'user-1', false)).toBe(false)
    expect(await isFeatureEnabled(db, 'alpha', 'admin-1', true)).toBe(true)
    expect(await isFeatureEnabled(db, 'missing', 'admin-1', true)).toBe(false)
  })

  it('grants and blocks specific users via overrides, while global off stays a kill switch', async () => {
    // Allow user-1 while flag is `admins` (email matching ignores case/spaces).
    await setFeatureFlagState(db, 'alpha', 'admins', 'admin-1', FLAGS)
    const updated = await setFeatureFlagUserOverride(
      db,
      'alpha',
      '  MARIA@Example.com ',
      true,
      'admin-1',
      FLAGS,
    )
    expect(updated.users).toMatchObject([
      { userId: 'user-1', name: 'Maria', email: 'maria@example.com', enabled: true },
    ])
    expect(await isFeatureEnabled(db, 'alpha', 'user-1', false)).toBe(true)
    expect(await resolveFeatureFlags(db, 'user-1', false, FLAGS)).toEqual({
      alpha: true,
      beta: false,
    })

    // Global `off` overrides everything without deleting the saved allowlist.
    await setFeatureFlagState(db, 'alpha', 'off', 'admin-1', FLAGS)
    expect(await isFeatureEnabled(db, 'alpha', 'user-1', false)).toBe(false)
    expect(await isFeatureEnabled(db, 'alpha', 'admin-1', true)).toBe(false)

    // Under `on`, an explicit `enabled: false` blocks just that user.
    await setFeatureFlagState(db, 'alpha', 'on', 'admin-1', FLAGS)
    await setFeatureFlagUserOverride(db, 'alpha', 'maria@example.com', false, 'admin-1', FLAGS)
    expect(await isFeatureEnabled(db, 'alpha', 'user-1', false)).toBe(false)
    expect(await isFeatureEnabled(db, 'alpha', 'admin-1', true)).toBe(true)

    // Removing the override returns the user to the default audience rule.
    const cleared = await removeFeatureFlagUserOverride(db, 'alpha', 'user-1', FLAGS)
    expect(cleared.users).toEqual([])
    expect(await isFeatureEnabled(db, 'alpha', 'user-1', false)).toBe(true)
  })

  it('refuses overrides for non-existent user emails', async () => {
    await expect(
      setFeatureFlagUserOverride(db, 'alpha', 'missing@example.com', true, 'admin-1', FLAGS),
    ).rejects.toBeInstanceOf(FeatureFlagUserNotFoundError)
  })

  it('keeps the flag when its author is deleted and cascades user overrides', async () => {
    await setFeatureFlagState(db, 'alpha', 'on', 'admin-1', FLAGS)
    await setFeatureFlagUserOverride(db, 'alpha', 'maria@example.com', true, 'admin-1', FLAGS)
    await db.delete(user)
    const [flag] = await listFeatureFlags(db, FLAGS)
    expect(flag).toMatchObject({ state: 'on', updatedByName: null, users: [] })
  })

  it('rejects invalid states at the database', async () => {
    await expect(
      db.insert(featureFlag).values({ key: 'alpha', state: 'maybe' as never }),
    ).rejects.toThrow()
  })
})

describe('platform admins', () => {
  it('matches the admin email, ignoring case and spaces', () => {
    expect(isPlatformAdmin({ email: 'contatodoug.a@gmail.com' })).toBe(true)
    expect(isPlatformAdmin({ email: ' ContatoDoug.A@Gmail.com ' })).toBe(true)
    expect(isPlatformAdmin({ email: 'someone@example.com' })).toBe(false)
    expect(isPlatformAdmin(null)).toBe(false)
  })

  it('turns flags on by audience and per-user overrides', () => {
    expect(isFlagOn('off', true)).toBe(false)
    expect(isFlagOn('off', false, true)).toBe(false)
    expect(isFlagOn('admins', true)).toBe(true)
    expect(isFlagOn('admins', false)).toBe(false)
    expect(isFlagOn('admins', false, true)).toBe(true)
    expect(isFlagOn('admins', true, false)).toBe(false)
    expect(isFlagOn('on', false)).toBe(true)
    expect(isFlagOn('on', false, false)).toBe(false)
  })
})
