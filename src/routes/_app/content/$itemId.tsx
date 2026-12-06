import { useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute, notFound } from '@tanstack/react-router'
import { useCallback, useState } from 'react'
import { PageHeader } from '@/components/app-shell'
import { ItemAnalyticsCard } from '@/components/analytics/item-analytics-card'
import { ContentAssets } from '@/components/content/content-assets'
import { ContentDesigns } from '@/components/content/content-designs'
import { ContentItemForm } from '@/components/content/content-item-form'
import { ContentPhotoEdits } from '@/components/content/content-photo-edits'
import { ContentPublish } from '@/components/content/content-publish'
import { ContentReview } from '@/components/content/content-review'
import { itemAnalyticsQueryOptions } from '@/lib/analytics.queries'
import { contentItemIdSchema } from '@/lib/content'
import { contentDesignsQueryOptions } from '@/lib/content-designs.queries'
import { contentPhotoEditsQueryOptions } from '@/lib/content-photo-edits.queries'
import { itemReviewQueryOptions } from '@/lib/content-review.queries'
import {
  contentAssetsQueryOptions,
  contentItemQueryOptions,
  teamMembersQueryOptions,
} from '@/lib/content.queries'
import { editItemSearchSchema, editorReturnPath } from '@/lib/editor-search'
import { loadQuery } from '@/lib/route-query'
import {
  itemPublishJobsQueryOptions,
  socialConnectionsQueryOptions,
} from '@/lib/social.queries'

export const Route = createFileRoute('/_app/content/$itemId')({
  validateSearch: editItemSearchSchema,
  // The form reads and writes local times, so it renders in the browser only.
  ssr: 'data-only',
  loader: async ({ context, params }) => {
    // An id that is not a UUID cannot exist; do not ask the server.
    if (!contentItemIdSchema.safeParse({ id: params.itemId }).success) {
      throw notFound()
    }
    // `getContentItem` throws `notFound()` for a missing item.
    const [item] = await Promise.all([
      loadQuery(context.queryClient, contentItemQueryOptions(params.itemId)),
      loadQuery(context.queryClient, teamMembersQueryOptions()),
      loadQuery(context.queryClient, contentAssetsQueryOptions(params.itemId)),
      loadQuery(context.queryClient, contentDesignsQueryOptions(params.itemId)),
      loadQuery(context.queryClient, contentPhotoEditsQueryOptions(params.itemId)),
      loadQuery(context.queryClient, socialConnectionsQueryOptions()),
      loadQuery(context.queryClient, itemPublishJobsQueryOptions(params.itemId)),
      loadQuery(context.queryClient, itemAnalyticsQueryOptions(params.itemId)),
      loadQuery(context.queryClient, itemReviewQueryOptions(params.itemId)),
    ])
    return { title: item.title }
  },
  head: ({ loaderData }) => ({
    meta: [{ title: `${loaderData?.title ?? 'Item'} · Zora` }],
  }),
  component: EditContentItemPage,
  notFoundComponent: ContentItemNotFound,
})

function EditContentItemPage() {
  const { itemId } = Route.useParams()
  const search = Route.useSearch()
  const { data: item } = useSuspenseQuery(contentItemQueryOptions(itemId))
  const { data: members } = useSuspenseQuery(teamMembersQueryOptions())

  // The form starts from the item as loaded: a refetch must not wipe edits in
  // progress. `loaded` is the version it holds; a newer one came from
  // elsewhere (the assistant, another tab), and `generation` restarts the form.
  const [loaded, setLoaded] = useState({ id: item.id, at: item.updatedAt.getTime(), generation: 0 })
  const current =
    loaded.id === item.id ? loaded : { id: item.id, at: item.updatedAt.getTime(), generation: 0 }
  const latest = item.updatedAt.getTime()
  const onReload = useCallback(
    () => setLoaded({ id: item.id, at: latest, generation: current.generation + 1 }),
    [item.id, latest, current.generation],
  )
  const onSaved = useCallback(
    (saved: { id: string; updatedAt: Date }) =>
      setLoaded((previous) => ({
        id: saved.id,
        at: Math.max(previous.id === saved.id ? previous.at : 0, saved.updatedAt.getTime()),
        generation: previous.id === saved.id ? previous.generation : 0,
      })),
    [],
  )

  return (
    <ContentItemForm
      key={`${item.id}:${current.generation}`}
      item={item}
      changedOutside={latest > current.at}
      onReload={onReload}
      onSaved={onSaved}
      members={members}
      from={search.from}
      designs={
        <>
          <ContentDesigns itemId={item.id} channel={item.channel} from={search.from} />
          <ContentPhotoEdits itemId={item.id} from={search.from} />
        </>
      }
      media={<ContentAssets itemId={item.id} />}
      renderPublish={({ isDirty, channel, onPublished }) => (
        <div className="space-y-4">
          <ContentReview itemId={item.id} published={item.status === 'published'} />
          <ContentPublish
            item={item}
            currentChannel={channel}
            isDirty={isDirty}
            onPublished={onPublished}
          />
          <ItemAnalyticsCard item={item} />
        </div>
      )}
    />
  )
}

function ContentItemNotFound() {
  return (
    <>
      <PageHeader
        title="Item não encontrado"
        description="Ele pode ter sido excluído, ou o link está errado."
      />
      <BackLink />
    </>
  )
}

function BackLink() {
  const { from } = Route.useSearch()
  return (
    <Link
      to={editorReturnPath(from)}
      className="mt-4 inline-block text-sm underline underline-offset-4"
    >
      Voltar
    </Link>
  )
}
