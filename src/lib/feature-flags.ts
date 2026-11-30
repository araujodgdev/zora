/**
 * Feature flags: the shared, client-safe part (no imports, so the DB schema
 * can use it).
 *
 * A flag is declared here in code (key, label, description) and its state is
 * stored in D1 (`feature_flag`), changed from the platform admin panel
 * (`/admin`). A flag without a stored row is `off`.
 *
 * - `off`: nobody sees the feature.
 * - `admins`: only platform admins see it (to try it in production).
 * - `on`: everyone sees it.
 *
 * To add a flag, add an entry to `FEATURE_FLAGS`; read it in the UI with
 * `useFeatureFlag(key)` (`@/lib/feature-flags.queries`) and on the server
 * with `isFeatureEnabled` (`@/lib/feature-flags.server`).
 */

export const FEATURE_FLAG_STATES = ['off', 'admins', 'on'] as const
export type FeatureFlagState = (typeof FEATURE_FLAG_STATES)[number]

export const FEATURE_FLAG_STATE_LABELS: Record<FeatureFlagState, string> = {
  off: 'Desligada',
  admins: 'Só admins',
  on: 'Todos',
}

export type FeatureFlagDefinition = {
  /** Stable identifier, `kebab-case`; stored in the database. */
  key: string
  /** pt-BR name shown in the admin panel. */
  label: string
  /** pt-BR sentence: what turning it on changes. */
  description: string
}

/** Every flag the app knows. Keys never change once shipped. */
export const FEATURE_FLAGS = [] as const satisfies ReadonlyArray<FeatureFlagDefinition>

export type FeatureFlagKey = (typeof FEATURE_FLAGS)[number]['key']

/** A flag as the admin panel shows it. */
export type AdminFeatureFlag = FeatureFlagDefinition & {
  state: FeatureFlagState
  /** When the state was last changed; `null` while it was never set. */
  updatedAt: Date | null
  /** Who changed it last (`null` when never set or the user was deleted). */
  updatedByName: string | null
}

/** Whether a flag in `state` is on for a user. */
export function isFlagOn(state: FeatureFlagState, isPlatformAdmin: boolean): boolean {
  return state === 'on' || (state === 'admins' && isPlatformAdmin)
}
