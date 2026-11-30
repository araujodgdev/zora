import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, notFound } from '@tanstack/react-router'
import { ToggleRight, UserPlus, X } from 'lucide-react'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { PageHeader } from '@/components/app-shell'
import { LocalDateTime } from '@/components/local-date-time'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { FEATURE_FLAG_STATES, FEATURE_FLAG_STATE_LABELS } from '@/lib/feature-flags'
import type { AdminFeatureFlag, FeatureFlagUserOverride } from '@/lib/feature-flags'
import {
  adminFeatureFlagsQueryOptions,
  useRemoveFeatureFlagUser,
  useSetFeatureFlagUser,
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
            Liga ou desliga funcionalidades globalmente ou por usuário. Em “Só admins”, você pode
            liberar usuários específicos; em “Todos”, pode bloquear exceções; “Desligada” corta o
            acesso de todo mundo.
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
    <li className="flex flex-col gap-4 py-4 first:pt-0 last:pb-0">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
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
      </div>

      <FlagUserOverrides flagKey={flag.key} state={state} users={flag.users} />
    </li>
  )
}

function FlagUserOverrides({
  flagKey,
  state,
  users,
}: {
  flagKey: string
  state: AdminFeatureFlag['state']
  users: ReadonlyArray<FeatureFlagUserOverride>
}) {
  const [email, setEmail] = useState('')
  const [action, setAction] = useState<'allow' | 'block'>(state === 'on' ? 'block' : 'allow')
  const setUser = useSetFeatureFlagUser()
  const removeUser = useRemoveFeatureFlagUser()

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    const trimmed = email.trim()
    if (!trimmed || setUser.isPending) return
    setUser.mutate(
      { key: flagKey, email: trimmed, enabled: action === 'allow' },
      { onSuccess: () => setEmail('') },
    )
  }

  return (
    <div className="bg-muted/50 flex flex-col gap-3 rounded-xl p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-xs font-medium">Acesso por usuário</p>
        {state === 'off' ? (
          <p className="text-muted-foreground text-xs">
            Com a flag desligada, os overrides ficam salvos mas ninguém tem acesso.
          </p>
        ) : null}
      </div>

      <form onSubmit={onSubmit} className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Input
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="E-mail do usuário…"
          aria-label={`E-mail para controlar acesso em ${flagKey}`}
          disabled={setUser.isPending}
          className="h-8 flex-1 text-sm"
        />
        <div className="flex items-center gap-2">
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            spacing={0}
            value={action}
            aria-label="Tipo de regra"
            disabled={setUser.isPending}
            onValueChange={(next) => {
              if (next === 'allow' || next === 'block') setAction(next)
            }}
          >
            <ToggleGroupItem value="allow">Liberar</ToggleGroupItem>
            <ToggleGroupItem value="block">Bloquear</ToggleGroupItem>
          </ToggleGroup>
          <Button type="submit" size="sm" disabled={!email.trim() || setUser.isPending}>
            <UserPlus data-icon="inline-start" />
            Salvar
          </Button>
        </div>
      </form>

      {users.length > 0 ? (
        <ul className="divide-foreground/10 divide-y">
          {users.map((entry) => (
            <li key={entry.userId} className="flex items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{entry.name}</p>
                <p className="text-muted-foreground truncate text-xs">{entry.email}</p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  disabled={setUser.isPending}
                  onClick={() =>
                    setUser.mutate({
                      key: flagKey,
                      email: entry.email,
                      enabled: !entry.enabled,
                    })
                  }
                  title="Clique para alternar entre liberado e bloqueado"
                  className="cursor-pointer rounded-full outline-none focus-visible:ring-2"
                >
                  <Badge variant={entry.enabled ? 'default' : 'destructive'}>
                    {entry.enabled ? 'Liberado' : 'Bloqueado'}
                  </Badge>
                </button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={removeUser.isPending}
                  aria-label={`Remover regra de ${entry.email}`}
                  onClick={() => removeUser.mutate({ key: flagKey, userId: entry.userId })}
                >
                  <X />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
