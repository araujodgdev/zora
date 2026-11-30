import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, notFound } from '@tanstack/react-router'
import { ToggleRight } from 'lucide-react'
import { PageHeader } from '@/components/app-shell'
import { LocalDateTime } from '@/components/local-date-time'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { FEATURE_FLAG_STATES, FEATURE_FLAG_STATE_LABELS } from '@/lib/feature-flags'
import type { AdminFeatureFlag } from '@/lib/feature-flags'
import {
  adminFeatureFlagsQueryOptions,
  useUpdateFeatureFlag,
} from '@/lib/feature-flags.queries'
import { loadQuery } from '@/lib/route-query'

/**
 * Platform admin panel (platform admins only, see `platform-admin.server.ts`).
 * Others get the not-found page; the server functions check again (403).
 */
export const Route = createFileRoute('/_app/admin')({
  beforeLoad: ({ context }) => {
    if (!context.isPlatformAdmin) throw notFound()
  },
  loader: ({ context }) => loadQuery(context.queryClient, adminFeatureFlagsQueryOptions()),
  head: () => ({ meta: [{ title: 'Admin · Zora' }] }),
  component: AdminPage,
})

function AdminPage() {
  const { data: flags } = useSuspenseQuery(adminFeatureFlagsQueryOptions())
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="Admin"
        description="Controles da plataforma. Só a administração da Zora vê esta página."
      />
      <Card>
        <CardHeader>
          <CardTitle>Feature flags</CardTitle>
          <CardDescription>
            Liga ou desliga funcionalidades para todos os workspaces. “Só admins” deixa a
            funcionalidade visível apenas para você, para testar em produção.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {flags.length === 0 ? (
            <div className="text-muted-foreground flex flex-col items-center gap-2 py-10 text-center text-sm">
              <ToggleRight className="size-6" />
              <p>Nenhuma feature flag cadastrada ainda.</p>
            </div>
          ) : (
            <ul className="divide-foreground/10 divide-y">
              {flags.map((flag) => (
                <FeatureFlagRow key={flag.key} flag={flag} />
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

function FeatureFlagRow({ flag }: { flag: AdminFeatureFlag }) {
  const update = useUpdateFeatureFlag()
  const state = update.isPending ? update.variables.state : flag.state
  return (
    <li className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="font-medium">{flag.label}</p>
        <p className="text-muted-foreground text-sm">{flag.description}</p>
        <p className="text-muted-foreground mt-1 text-xs">
          <code>{flag.key}</code>
          {flag.updatedAt ? (
            <>
              {' · alterada '}
              <LocalDateTime value={flag.updatedAt} />
              {flag.updatedByName ? ` por ${flag.updatedByName}` : null}
            </>
          ) : null}
        </p>
      </div>
      <ToggleGroup
        type="single"
        variant="outline"
        size="sm"
        spacing={0}
        value={state}
        aria-label={`Estado de ${flag.label}`}
        disabled={update.isPending}
        onValueChange={(next) => {
          // Clicking the active item reports an empty value; keep the state.
          const nextState = FEATURE_FLAG_STATES.find((candidate) => candidate === next)
          if (nextState && nextState !== flag.state) {
            update.mutate({ key: flag.key, state: nextState })
          }
        }}
        className="shrink-0"
      >
        {FEATURE_FLAG_STATES.map((value) => (
          <ToggleGroupItem key={value} value={value} className="whitespace-nowrap">
            {FEATURE_FLAG_STATE_LABELS[value]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </li>
  )
}
