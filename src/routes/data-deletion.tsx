import { Link, createFileRoute } from '@tanstack/react-router'
import { ArrowLeft, CheckCircle2, Mail, Trash2 } from 'lucide-react'
import { z } from 'zod'
import { ZoraLogo } from '@/components/brand'
import { Button } from '@/components/ui/button'

const CONTACT_EMAIL = 'contatodoug.a@gmail.com'

const dataDeletionSearchSchema = z.object({
  code: z.string().trim().min(1).max(80).optional(),
})

/**
 * `/data-deletion`: public, crawler-accessible status & instructions page
 * linked from Meta's Data Deletion Request Callback (`?code=<confirmation_code>`).
 */
export const Route = createFileRoute('/data-deletion')({
  validateSearch: dataDeletionSearchSchema,
  headers: () => ({ 'Cache-Control': 'public, max-age=300' }),
  head: () => ({
    meta: [
      { title: 'Exclusão de Dados · Zora' },
      {
        name: 'description',
        content:
          'Status de solicitação de exclusão de dados do Instagram/Meta e instruções para remoção completa da conta no Zora.',
      },
      { property: 'og:title', content: 'Exclusão de Dados · Zora' },
      {
        property: 'og:description',
        content:
          'Status de solicitação de exclusão de dados do Instagram/Meta e instruções para remoção completa da conta no Zora.',
      },
      { property: 'og:type', content: 'website' },
      { property: 'og:url', content: 'https://zora.lume.software/data-deletion' },
      { property: 'og:image', content: 'https://zora.lume.software/icons/icon-512.png' },
    ],
  }),
  component: DataDeletionPage,
})

function DataDeletionPage() {
  const { user } = Route.useRouteContext()
  const { code } = Route.useSearch()
  const logoTarget = user ? '/calendar' : '/'
  const actionTarget = user ? '/calendar' : '/sign-in'

  return (
    <div className="min-h-svh">
      <header className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-6 pt-[max(1.5rem,env(safe-area-inset-top))] sm:px-10">
        <Link to={logoTarget} className="text-[1.5rem]">
          <ZoraLogo aria-label="Zora" />
        </Link>
        <Button variant="ghost" size="sm" asChild>
          <Link to={actionTarget}>
            <ArrowLeft data-icon="inline-start" />
            {user ? 'Voltar ao Zora' : 'Entrar'}
          </Link>
        </Button>
      </header>

      <main className="mx-auto max-w-3xl px-6 pt-12 pb-20 sm:px-10 sm:pt-16">
        <h1 className="font-display text-[clamp(2.1rem,6vw,3rem)] leading-[1.05] tracking-tight">
          Exclusão de Dados
        </h1>

        {code ? (
          <section className="bg-card mt-8 space-y-4 rounded-2xl p-6 sm:p-8">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="text-brand mt-0.5 size-5 shrink-0" />
              <div className="space-y-1">
                <h2 className="font-display text-xl">Solicitação concluída</h2>
                <p className="text-muted-foreground text-sm">
                  Código de confirmação: <code className="text-foreground">{code}</code>
                </p>
              </div>
            </div>
            <p className="text-muted-foreground text-sm leading-relaxed">
              Recebemos a solicitação enviada pela Meta e excluímos imediatamente todas as conexões
              do Instagram e tokens OAuth criptografados vinculados à sua conta da Meta nos
              servidores do Zora.
            </p>
            <p className="text-muted-foreground text-sm leading-relaxed">
              Caso você também possua uma conta no Zora e queira excluir definitivamente o seu
              workspace, conteúdos e mídias armazenadas, envie um e-mail para{' '}
              <a
                href={`mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(`Exclusão completa de conta — ${code}`)}`}
                className="text-brand font-medium underline underline-offset-4"
              >
                {CONTACT_EMAIL}
              </a>{' '}
              informando o e-mail da sua conta e este código de confirmação.
            </p>
          </section>
        ) : null}

        <section className="bg-card mt-6 space-y-4 rounded-2xl p-6 text-sm leading-relaxed text-muted-foreground sm:p-8">
          <div className="flex items-center gap-2 text-foreground">
            <Trash2 className="text-brand size-4" />
            <h2 className="font-display text-xl">Como remover seus dados do Zora</h2>
          </div>
          <ol className="list-decimal space-y-2 pl-5">
            <li>
              <strong className="text-foreground font-medium">Desconectar o Instagram:</strong>{' '}
              acesse{' '}
              <Link to="/connections" className="text-brand underline underline-offset-4">
                Conexões
              </Link>{' '}
              no Zora e clique em <strong className="text-foreground font-medium">Desconectar</strong>{' '}
              — isso apaga imediatamente o token OAuth e o vínculo da conta.
            </li>
            <li>
              <strong className="text-foreground font-medium">
                Excluir toda a conta e os dados do workspace:
              </strong>{' '}
              envie um e-mail para{' '}
              <a
                href={`mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent('Solicitação de exclusão de dados — Zora')}`}
                className="text-brand font-medium underline underline-offset-4"
              >
                {CONTACT_EMAIL}
              </a>{' '}
              informando o e-mail cadastrado. Concluímos a exclusão completa em até 15 dias
              corridos.
            </li>
          </ol>
          <p className="pt-2">
            Leia também nossa{' '}
            <Link to="/privacy" className="text-brand underline underline-offset-4">
              Política de Privacidade
            </Link>
            .
          </p>
        </section>

        <div className="text-muted-foreground mt-8 flex items-center gap-2 text-xs">
          <Mail className="size-3.5" />
          <span>Contato de privacidade: {CONTACT_EMAIL}</span>
        </div>
      </main>
    </div>
  )
}
