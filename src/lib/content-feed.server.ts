/**
 * The feed preview (a visual planner): a channel's posts as its grid would
 * show them, newest first, so people see how upcoming posts sit next to the
 * published ones before they go out.
 *
 * A tile is an item that is published, or that has a date and is ready or
 * scheduled. Its cover is the first image or video of its media.
 */
import { and, asc, eq, inArray, isNotNull, or } from 'drizzle-orm'
import type { Database } from '../db/client.server'
import { contentAsset, contentItem } from '../db/schema'
import type { Channel, ContentItem } from './content'

export type FeedTile = {
  item: ContentItem
  /** The first image or video of the item's media; null when it has none. */
  cover: { assetId: string; contentType: string } | null
  mediaCount: number
}

export const FEED_PREVIEW_LIMIT = 60

/** When the tile sits in the grid: when it went out, or when it is due. */
function feedDate(item: ContentItem): number {
  return (item.status === 'published' ? item.publishedAt : item.scheduledAt)?.getTime() ?? 0
}

export async function listFeedPreview(
  db: Database,
  organizationId: string,
  channel: Channel,
  limit: number = FEED_PREVIEW_LIMIT,
): Promise<Array<FeedTile>> {
  const items = await db
    .select()
    .from(contentItem)
    .where(
      and(
        eq(contentItem.organizationId, organizationId),
        eq(contentItem.channel, channel),
        or(
          eq(contentItem.status, 'published'),
          and(
            inArray(contentItem.status, ['ready', 'scheduled']),
            isNotNull(contentItem.scheduledAt),
          ),
        ),
      ),
    )
  const ordered = items
    .sort((a, b) => feedDate(b) - feedDate(a) || b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, limit)
  if (ordered.length === 0) return []

  const media = await db
    .select({
      id: contentAsset.id,
      contentItemId: contentAsset.contentItemId,
      contentType: contentAsset.contentType,
    })
    .from(contentAsset)
    .where(inArray(contentAsset.contentItemId, ordered.map((item) => item.id)))
    .orderBy(asc(contentAsset.createdAt), asc(contentAsset.id))
  const byItem = new Map<string, Array<(typeof media)[number]>>()
  for (const row of media) byItem.set(row.contentItemId, [...(byItem.get(row.contentItemId) ?? []), row])

  return ordered.map((item) => {
    const files = (byItem.get(item.id) ?? []).filter(
      (row) => row.contentType.startsWith('image/') || row.contentType.startsWith('video/'),
    )
    const first = files[0]
    return {
      item,
      cover: first ? { assetId: first.id, contentType: first.contentType } : null,
      mediaCount: files.length,
    }
  })
}
