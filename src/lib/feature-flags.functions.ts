import { createMiddleware, createServerFn } from '@tanstack/react-start'
import { getRequestHeaders, setResponseStatus } from '@tanstack/react-start/server'
import { z } from 'zod'
import { authMiddleware } from './auth-middleware'
import { FEATURE_FLAG_STATES } from './feature-flags'
import type { AdminFeatureFlag } from './feature-flags'
import {
  FeatureFlagUserNotFoundError,
  UnknownFeatureFlagError,
  listFeatureFlags,
  removeFeatureFlagUserOverride,
  resolveFeatureFlags,
  setFeatureFlagState,
  setFeatureFlagUserOverride,
} from './feature-flags.server'
import { NotPlatformAdminError, isPlatformAdmin } from './platform-admin.server'
import { getRequestServices } from './services.server'
import { UnauthorizedError, requireSessionUser } from './session.server'

/**
 * Server function middleware for the platform admin panel: a signed-in
 * platform admin (`isPlatformAdmin`), else 401 / 403. No workspace needed.
 */
const platformAdminMiddleware = createMiddleware({ type: 'function' }).server(
  async ({ next }) => {
    const { auth, db } = getRequestServices()
    const user = await requireSessionUser(auth, new Headers(getRequestHeaders())).catch(
      (error: unknown) => {
        if (error instanceof UnauthorizedError) setResponseStatus(401)
        throw error
      },
    )
    if (!isPlatformAdmin(user)) {
      setResponseStatus(403)
      throw new NotPlatformAdminError()
    }
    return next({ context: { user, db } })
  },
)

/** Every declared flag with its state and per-user overrides, for the admin panel. */
export const listAdminFeatureFlags = createServerFn({ method: 'GET' })
  .middleware([platformAdminMiddleware])
  .handler(({ context }): Promise<Array<AdminFeatureFlag>> => listFeatureFlags(context.db))

export const updateFeatureFlag = createServerFn({ method: 'POST' })
  .middleware([platformAdminMiddleware])
  .validator(z.object({ key: z.string().min(1).max(100), state: z.enum(FEATURE_FLAG_STATES) }))
  .handler(async ({ context, data }): Promise<AdminFeatureFlag> => {
    try {
      return await setFeatureFlagState(context.db, data.key, data.state, context.user.id)
    } catch (error) {
      if (error instanceof UnknownFeatureFlagError) setResponseStatus(422)
      throw error
    }
  })

export const setFeatureFlagUser = createServerFn({ method: 'POST' })
  .middleware([platformAdminMiddleware])
  .validator(
    z.object({
      key: z.string().min(1).max(100),
      email: z.string().trim().email('Informe um e-mail válido.'),
      enabled: z.boolean(),
    }),
  )
  .handler(async ({ context, data }): Promise<AdminFeatureFlag> => {
    try {
      return await setFeatureFlagUserOverride(
        context.db,
        data.key,
        data.email,
        data.enabled,
        context.user.id,
      )
    } catch (error) {
      if (
        error instanceof UnknownFeatureFlagError ||
        error instanceof FeatureFlagUserNotFoundError
      ) {
        setResponseStatus(422)
      }
      throw error
    }
  })

export const removeFeatureFlagUser = createServerFn({ method: 'POST' })
  .middleware([platformAdminMiddleware])
  .validator(z.object({ key: z.string().min(1).max(100), userId: z.string().min(1).max(100) }))
  .handler(async ({ context, data }): Promise<AdminFeatureFlag> => {
    try {
      return await removeFeatureFlagUserOverride(context.db, data.key, data.userId)
    } catch (error) {
      if (error instanceof UnknownFeatureFlagError) setResponseStatus(422)
      throw error
    }
  })

/** Which flags are on for the signed-in user (`{ [key]: boolean }`). */
export const getMyFeatureFlags = createServerFn({ method: 'GET' })
  .middleware([authMiddleware])
  .handler(
    ({ context }): Promise<Record<string, boolean>> =>
      resolveFeatureFlags(context.db, context.user.id, isPlatformAdmin(context.user)),
  )
