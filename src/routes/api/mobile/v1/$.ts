import { createFileRoute } from '@tanstack/react-router'
import { getMailer } from '@/lib/mailer.server'
import { getMediaBucket } from '@/lib/media-bucket.server'
import { handleMobileApiRequest } from '@/lib/mobile-api.server'
import { getRequestServices } from '@/lib/services.server'

// The Zora mobile app's JSON API; see `@/lib/mobile-api.server`.
function handle({ request, params }: { request: Request; params: { _splat?: string } }) {
  const { db, auth, env } = getRequestServices()
  return handleMobileApiRequest(request, params._splat ?? '', {
    db,
    auth,
    env,
    bucket: getMediaBucket(),
    mailer: getMailer(),
  })
}

export const Route = createFileRoute('/api/mobile/v1/$')({
  server: {
    handlers: {
      GET: handle,
      POST: handle,
      PATCH: handle,
      DELETE: handle,
    },
  },
})
