import { and, asc, eq, sql } from 'drizzle-orm'
import type { Database } from '../db/client.server'
import { featureFlag, featureFlagUser, user } from '../db/schema'
import { FEATURE_FLAGS, isFlagOn } from './feature-flags'
import type {
  AdminFeatureFlag,
  FeatureFlagDefinition,
  FeatureFlagState,
  FeatureFlagUserOverride,
} from './feature-flags'

export class UnknownFeatureFlagError extends Error {
  constructor(key: string) {
    super(`Feature flag desconhecida: ${key}.`)
    this.name = 'UnknownFeatureFlagError'
  }
}

export class FeatureFlagUserNotFoundError extends Error {
  constructor(email: string) {
    super(`Nenhum usuário encontrado com o e-mail ${email}.`)
    this.name = 'FeatureFlagUserNotFoundError'
  }
}

async function storedStates(db: Database) {
  const rows = await db
    .select({
      key: featureFlag.key,
      state: featureFlag.state,
      updatedAt: featureFlag.updatedAt,
      updatedByName: user.name,
    })
    .from(featureFlag)
    .leftJoin(user, eq(user.id, featureFlag.updatedById))
  return new Map(rows.map((row) => [row.key, row]))
}

async function storedUserOverrides(db: Database) {
  const rows = await db
    .select({
      flagKey: featureFlagUser.flagKey,
      userId: featureFlagUser.userId,
      name: user.name,
      email: user.email,
      enabled: featureFlagUser.enabled,
      updatedAt: featureFlagUser.updatedAt,
    })
    .from(featureFlagUser)
    .innerJoin(user, eq(user.id, featureFlagUser.userId))
    .orderBy(asc(user.email))

  const byFlag = new Map<string, Array<FeatureFlagUserOverride>>()
  for (const row of rows) {
    const list = byFlag.get(row.flagKey) ?? []
    list.push({
      userId: row.userId,
      name: row.name,
      email: row.email,
      enabled: row.enabled,
      updatedAt: row.updatedAt,
    })
    byFlag.set(row.flagKey, list)
  }
  return byFlag
}

/**
 * Every declared flag with its stored state (`off` when never set) and per-user
 * overrides, in declaration order. Rows of flags no longer declared are ignored.
 */
export async function listFeatureFlags(
  db: Database,
  definitions: ReadonlyArray<FeatureFlagDefinition> = FEATURE_FLAGS,
): Promise<Array<AdminFeatureFlag>> {
  const [stored, overrides] = await Promise.all([storedStates(db), storedUserOverrides(db)])
  return definitions.map((definition) => {
    const row = stored.get(definition.key)
    return {
      ...definition,
      state: row?.state ?? 'off',
      updatedAt: row?.updatedAt ?? null,
      updatedByName: row?.updatedByName ?? null,
      users: overrides.get(definition.key) ?? [],
    }
  })
}

/** Stores a flag's state (insert or update). Unknown keys are refused. */
export async function setFeatureFlagState(
  db: Database,
  key: string,
  state: FeatureFlagState,
  userId: string,
  definitions: ReadonlyArray<FeatureFlagDefinition> = FEATURE_FLAGS,
): Promise<AdminFeatureFlag> {
  if (!definitions.some((definition) => definition.key === key)) {
    throw new UnknownFeatureFlagError(key)
  }
  const updatedAt = new Date()
  await db
    .insert(featureFlag)
    .values({ key, state, updatedAt, updatedById: userId })
    .onConflictDoUpdate({
      target: featureFlag.key,
      set: { state, updatedAt, updatedById: userId },
    })
  const flags = await listFeatureFlags(db, definitions)
  return flags.find((flag) => flag.key === key)!
}

/**
 * Grants or revokes a flag for one user (by email, case-insensitive).
 * Unknown keys and non-existent emails are refused.
 */
export async function setFeatureFlagUserOverride(
  db: Database,
  key: string,
  email: string,
  enabled: boolean,
  actorUserId: string,
  definitions: ReadonlyArray<FeatureFlagDefinition> = FEATURE_FLAGS,
): Promise<AdminFeatureFlag> {
  if (!definitions.some((definition) => definition.key === key)) {
    throw new UnknownFeatureFlagError(key)
  }
  const normalized = email.trim().toLowerCase()
  const [target] = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(sql`lower(${user.email})`, normalized))
    .limit(1)
  if (!target) {
    throw new FeatureFlagUserNotFoundError(email.trim())
  }
  const updatedAt = new Date()
  await db
    .insert(featureFlagUser)
    .values({
      flagKey: key,
      userId: target.id,
      enabled,
      updatedAt,
      updatedById: actorUserId,
    })
    .onConflictDoUpdate({
      target: [featureFlagUser.flagKey, featureFlagUser.userId],
      set: { enabled, updatedAt, updatedById: actorUserId },
    })
  const flags = await listFeatureFlags(db, definitions)
  return flags.find((flag) => flag.key === key)!
}

/** Removes a per-user override so the user falls back to the flag's default audience. */
export async function removeFeatureFlagUserOverride(
  db: Database,
  key: string,
  targetUserId: string,
  definitions: ReadonlyArray<FeatureFlagDefinition> = FEATURE_FLAGS,
): Promise<AdminFeatureFlag> {
  if (!definitions.some((definition) => definition.key === key)) {
    throw new UnknownFeatureFlagError(key)
  }
  await db
    .delete(featureFlagUser)
    .where(and(eq(featureFlagUser.flagKey, key), eq(featureFlagUser.userId, targetUserId)))
  const flags = await listFeatureFlags(db, definitions)
  return flags.find((flag) => flag.key === key)!
}

/** Which declared flags are on for a user, keyed by flag key. */
export async function resolveFeatureFlags(
  db: Database,
  userId: string,
  isPlatformAdmin: boolean,
  definitions: ReadonlyArray<FeatureFlagDefinition> = FEATURE_FLAGS,
): Promise<Record<string, boolean>> {
  const [stored, userRows] = await Promise.all([
    storedStates(db),
    db
      .select({ flagKey: featureFlagUser.flagKey, enabled: featureFlagUser.enabled })
      .from(featureFlagUser)
      .where(eq(featureFlagUser.userId, userId)),
  ])
  const overrides = new Map(userRows.map((row) => [row.flagKey, row.enabled]))
  return Object.fromEntries(
    definitions.map((definition) => [
      definition.key,
      isFlagOn(
        stored.get(definition.key)?.state ?? 'off',
        isPlatformAdmin,
        overrides.get(definition.key) ?? null,
      ),
    ]),
  )
}

/** Whether one flag is on for a user (server-side gate for a feature). */
export async function isFeatureEnabled(
  db: Database,
  key: string,
  userId: string,
  isPlatformAdmin: boolean,
): Promise<boolean> {
  const [[row], [override]] = await Promise.all([
    db.select({ state: featureFlag.state }).from(featureFlag).where(eq(featureFlag.key, key)),
    db
      .select({ enabled: featureFlagUser.enabled })
      .from(featureFlagUser)
      .where(and(eq(featureFlagUser.flagKey, key), eq(featureFlagUser.userId, userId))),
  ])
  return isFlagOn(row?.state ?? 'off', isPlatformAdmin, override?.enabled ?? null)
}
