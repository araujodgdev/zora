import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import {
  assetObjectKey,
  buildAssetResponse,
  getContentAsset,
} from '@/lib/content-assets.server'
import { getServerEnv } from '@/lib/env.server'
import { verifyPublicMediaSignature } from '@/lib/instagram-native.server'
import { getMediaBucket } from '@/lib/media-bucket.server'
import { getRequestServices } from '@/lib/services.server'

async function servePublicMedia(request: Request, assetIdParam: string, headOnly: boolean) {
  const url = new URL(request.url)
  const org = url.searchParams.get('org')?.trim()
  const expRaw = url.searchParams.get('exp')?.trim()
  const sig = url.searchParams.get('sig')?.trim()
  const id = z.uuid().safeParse(assetIdParam)
  const exp = expRaw ? Number(expRaw) : Number.NaN

  if (!id.success || !org || !sig || !Number.isFinite(exp)) {
    return new Response('Forbidden', { status: 403 })
  }

  const env = getServerEnv()
  const valid = await verifyPublicMediaSignature({
    secret: env.BETTER_AUTH_SECRET,
    organizationId: org,
    assetId: id.data,
    exp,
    sig,
  })
  if (!valid) return new Response('Forbidden', { status: 403 })

  const { db } = getRequestServices()
  const asset = await getContentAsset(db, org, id.data)
  if (!asset) return new Response('Not found', { status: 404 })

  const ranged = !headOnly && request.headers.has('range')
  const object = await getMediaBucket().get(
    assetObjectKey(asset.contentItemId, asset.id),
    ranged ? { range: request.headers } : undefined,
  )
  if (!object) return new Response('Not found', { status: 404 })

  const response = buildAssetResponse(asset, object, ranged)
  if (!headOnly) return response
  return new Response(null, { status: response.status, headers: response.headers })
}

/**
 * Serves a time-limited, HMAC-signed R2 asset so Meta's servers can fetch
 * images and videos when publishing natively to Instagram.
 */
export const Route = createFileRoute('/api/public-media/$assetId')({
  server: {
    handlers: {
      GET: ({ request, params }) => servePublicMedia(request, params.assetId, false),
      HEAD: ({ request, params }) => servePublicMedia(request, params.assetId, true),
    },
  },
})
