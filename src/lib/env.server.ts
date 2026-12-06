import { z } from 'zod'

const optionalSecret = z
  .string()
  .optional()
  .transform((value) => value?.trim() || undefined)

const serverEnvSchema = z.object({
  BETTER_AUTH_SECRET: z
    .string()
    .min(32, 'BETTER_AUTH_SECRET must be at least 32 characters'),
  BETTER_AUTH_URL: z.url(),
  // Image providers for the MCP image tools (optional: without a key the
  // tool says which secret is missing). Empty values count as unset.
  UNSPLASH_ACCESS_KEY: optionalSecret,
  FAL_KEY: optionalSecret,
  // Design engine over plain HTTP (development: the engine binary run
  // natively). When set it wins over the STUDIO_ENGINE container binding.
  STUDIO_ENGINE_URL: z
    .string()
    .optional()
    .transform((value) => value?.trim() || undefined)
    .pipe(z.url({ protocol: /^https?$/ }).optional()),
  // Photo engine (LightCraft) over plain HTTP (development: the engine binary
  // run natively). When set it wins over the LIGHTCRAFT_ENGINE container binding.
  LIGHTCRAFT_ENGINE_URL: z
    .string()
    .optional()
    .transform((value) => value?.trim() || undefined)
    .pipe(z.url({ protocol: /^https?$/ }).optional()),
  // Social publishing via treg.to (optional: without a token, treg-backed
  // channels stay disabled with a clear message).
  TREG_TOKEN: optionalSecret,
  TREG_BASE_URL: z
    .string()
    .optional()
    .transform((value) => value?.trim() || undefined)
    .pipe(z.url({ protocol: /^https?$/ }).optional()),
  // First-party Instagram API with Instagram Login (Meta App Dashboard).
  // When both are set, Instagram connects, publishes and syncs metrics directly
  // against graph.instagram.com without treg.to.
  META_INSTAGRAM_APP_ID: optionalSecret,
  META_INSTAGRAM_APP_SECRET: optionalSecret,
  // Zernio unified social publishing & analytics API (https://zernio.com).
  // Acts as fallback while Meta App Review is pending, and supports all social
  // channels when TREG_TOKEN is unset.
  ZERNIO_API_KEY: optionalSecret,
  ZERNIO_BASE_URL: z
    .string()
    .optional()
    .transform((value) => value?.trim() || undefined)
    .pipe(z.url({ protocol: /^https?$/ }).optional()),
  // Optional override when both Meta native and Zernio are configured:
  // set to "zernio" to force Zernio for Instagram until Meta verification completes.
  INSTAGRAM_PROVIDER: z
    .string()
    .optional()
    .transform((value) => value?.trim().toLowerCase() || undefined)
    .pipe(z.enum(['native', 'zernio', 'treg']).optional()),
  // Claude, for the in-app assistant (optional: without it the assistant
  // answers that it is not configured).
  ANTHROPIC_API_KEY: optionalSecret,
  // Optional operational alert recipient(s) for cron/publish failures
  // (comma-separated verified addresses on Cloudflare Email Sending).
  OPS_ALERT_EMAIL: optionalSecret,
  // Expo access token for the mobile app's push notifications; needed only
  // when "Enhanced Security for Push Notifications" is on in the Expo project.
  EXPO_ACCESS_TOKEN: optionalSecret,
})

export type ServerEnv = z.output<typeof serverEnvSchema>

/**
 * Reads and validates server configuration.
 *
 * Call this per request (inside handlers and middleware), never at module
 * scope: on Cloudflare Workers the environment is only reliably available
 * while handling a request.
 */
export function getServerEnv(): ServerEnv {
  return serverEnvSchema.parse(process.env)
}
