import { eq } from 'drizzle-orm'
import type { Database } from '../db/client.server'
import { featureFlag, user } from '../db/schema'
import { FEATURE_FLAGS, isFlagOn } from './feature-flags'
import type {
  AdminFeatureFlag,
  FeatureFlagDefinition,
  FeatureFlagState,
} from './feature-flags'

export class UnknownFeatureFlagError extends Error {
  constructor(key: string) {
    super(`Feature flag desconhecida: ${key}.`)
    this.name = 'UnknownFeatureFlagError'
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

/**
 * Every declared flag with its stored state (`off` when never set), in
 * declaration order. Rows of flags no longer declared are ignored.
 */
export async function listFeatureFlags(
  db: Database,
  definitions: ReadonlyArray<FeatureFlagDefinition> = FEATURE_FLAGS,
): Promise<Array<AdminFeatureFlag>> {
  const stored = await storedStates(db)
  return definitions.map((definition) => {
    const row = stored.get(definition.key)
    return {
      ...definition,
      state: row?.state ?? 'off',
      updatedAt: row?.updatedAt ?? null,
      updatedByName: row?.updatedByName ?? null,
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

/** Which declared flags are on for a user, keyed by flag key. */
export async function resolveFeatureFlags(
  db: Database,
  isPlatformAdmin: boolean,
  definitions: ReadonlyArray<FeatureFlagDefinition> = FEATURE_FLAGS,
): Promise<Record<string, boolean>> {
  const flags = await listFeatureFlags(db, definitions)
  return Object.fromEntries(
    flags.map((flag) => [flag.key, isFlagOn(flag.state, isPlatformAdmin)]),
  )
}

/** Whether one flag is on for a user (server-side gate for a feature). */
export async function isFeatureEnabled(
  db: Database,
  key: string,
  isPlatformAdmin: boolean,
): Promise<boolean> {
  const [row] = await db
    .select({ state: featureFlag.state })
    .from(featureFlag)
    .where(eq(featureFlag.key, key))
  return isFlagOn(row?.state ?? 'off', isPlatformAdmin)
}
