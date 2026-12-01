import { createFileRoute } from '@tanstack/react-router'
import { getServerEnv } from '@/lib/env.server'
import {
  createInstagramNativeConfig,
  processMetaDataDeletionRequest,
} from '@/lib/instagram-native.server'
import { getRequestServices } from '@/lib/services.server'

async function extractSignedRequest(request: Request): Promise<string | null> {
  const contentType = request.headers.get('content-type') ?? ''
  if (contentType.includes('application/json')) {
    try {
      const body = (await request.json()) as { signed_request?: unknown }
      return typeof body.signed_request === 'string' ? body.signed_request.trim() : null
    } catch {
      return null
    }
  }
  if (contentType.includes('multipart/form-data')) {
    try {
      const form = await request.formData()
      const value = form.get('signed_request')
      return typeof value === 'string' ? value.trim() : null
    } catch {
      return null
    }
  }
  try {
    const text = await request.text()
    const params = new URLSearchParams(text)
    return params.get('signed_request')?.trim() || null
  } catch {
    return null
  }
}

/**
 * Meta Data Deletion Request Callback (`POST /api/social/instagram/data-deletion`).
 * Verifies Meta's `signed_request`, deletes any stored Instagram connections &
 * encrypted OAuth tokens for that user_id, and returns `{ url, confirmation_code }`.
 */
export const Route = createFileRoute('/api/social/instagram/data-deletion')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const env = getServerEnv()
        const config = createInstagramNativeConfig({
          appId: env.META_INSTAGRAM_APP_ID,
          appSecret: env.META_INSTAGRAM_APP_SECRET,
          appUrl: env.BETTER_AUTH_URL,
          encryptionSecret: env.BETTER_AUTH_SECRET,
        })
        if (!config) {
          return Response.json(
            { error: 'Instagram integration is not configured on this server.' },
            { status: 503 },
          )
        }

        const signedRequest = await extractSignedRequest(request)
        if (!signedRequest) {
          return Response.json({ error: 'Missing signed_request parameter.' }, { status: 400 })
        }

        const { db } = getRequestServices()
        const result = await processMetaDataDeletionRequest(db, config, signedRequest)
        if (!result) {
          return Response.json({ error: 'Invalid signed_request signature.' }, { status: 400 })
        }

        return Response.json(
          {
            url: result.url,
            confirmation_code: result.confirmation_code,
          },
          {
            status: 200,
            headers: { 'Cache-Control': 'no-store' },
          },
        )
      },
    },
  },
})
