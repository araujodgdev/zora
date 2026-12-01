import { Link, createFileRoute } from '@tanstack/react-router'
import { ArrowLeft, Mail, ShieldCheck, Trash2 } from 'lucide-react'
import { ZoraLogo } from '@/components/brand'
import { Button } from '@/components/ui/button'

const CONTACT_EMAIL = 'contatodoug.a@gmail.com'
const LAST_UPDATED = '1 de dezembro de 2026'

/**
 * `/privacy`: public, crawler-accessible Privacy Policy & Data Deletion page
 * (Meta Platform Terms §4.a + LGPD). Full SSR HTML with HTTP 200 and no auth.
 */
export const Route = createFileRoute('/privacy')({
  headers: () => ({ 'Cache-Control': 'public, max-age=3600' }),
  head: () => ({
    meta: [
      { title: 'Política de Privacidade · Zora' },
      {
        name: 'description',
        content:
          'Política de Privacidade do Zora: quais dados coletamos, como usamos informações da conta e das integrações com Meta/Instagram, e como solicitar a exclusão dos seus dados.',
      },
      { property: 'og:title', content: 'Política de Privacidade · Zora' },
      {
        property: 'og:description',
        content:
          'Saiba quais dados o Zora coleta, como processamos informações das integrações sociais (incluindo Instagram/Meta) e como solicitar a exclusão dos seus dados.',
      },
      { property: 'og:type', content: 'website' },
      { property: 'og:url', content: 'https://zora.lume.software/privacy' },
      { property: 'og:image', content: 'https://zora.lume.software/icons/icon-512.png' },
    ],
  }),
  component: PrivacyPage,
})

function PrivacyPage() {
  const { user } = Route.useRouteContext()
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
        <div className="inline-flex items-center gap-2 rounded-full bg-card px-3 py-1 text-xs font-medium text-muted-foreground">
          <ShieldCheck className="size-3.5 text-brand" />
          Política de Privacidade · Atualizada em {LAST_UPDATED}
        </div>

        <h1 className="font-display mt-4 text-[clamp(2.25rem,6vw,3.25rem)] leading-[1.05] tracking-tight">
          Política de Privacidade
        </h1>
        <p className="text-muted-foreground mt-4 max-w-[64ch] text-base leading-relaxed sm:text-lg">
          Esta Política de Privacidade explica de forma clara quais dados pessoais o{' '}
          <strong className="text-foreground font-medium">Zora</strong> (
          <code>https://zora.lume.software</code>, operado por Lume Software) coleta, por que os
          processamos, como protegemos suas informações — incluindo dados obtidos por meio das APIs
          oficiais da Meta (Instagram) — e como você pode solicitar a exclusão completa dos seus
          dados a qualquer momento.
        </p>

        <div className="mt-10 space-y-6">
          <PolicySection id="dados-coletados" title="1. Quais informações coletamos">
            <p>Coletamos apenas os dados necessários para operar o serviço que você utiliza:</p>
            <ul className="list-disc space-y-2 pl-5">
              <li>
                <strong className="text-foreground font-medium">Dados de conta e workspace:</strong>{' '}
                nome, endereço de e-mail, senha armazenada em formato hash criptográfico, nome do
                workspace, membros convidados e preferências de interface (como tema claro/escuro e
                modo visual).
              </li>
              <li>
                <strong className="text-foreground font-medium">Conteúdos e mídias criados no Zora:</strong>{' '}
                títulos, textos, legendas, datas de agendamento, notas internas, imagens, vídeos,
                PDFs, designs e edições que você envia ou cria dentro do seu workspace.
              </li>
              <li>
                <strong className="text-foreground font-medium">
                  Dados de contas sociais conectadas (incluindo Meta / Instagram):
                </strong>{' '}
                quando você conecta uma conta Profissional (Business ou Creator) do Instagram via{' '}
                <em>Instagram API with Instagram Login</em> (permissões{' '}
                <code>instagram_business_basic</code>,{' '}
                <code>instagram_business_content_publish</code> e{' '}
                <code>instagram_business_manage_insights</code>), recebemos o identificador da conta
                (<code>user_id</code>), nome de usuário (<code>@username</code>), tipo de conta,
                token de acesso OAuth, lista de publicações recentes do perfil e métricas de
                desempenho (visualizações, alcance, curtidas, comentários, salvamentos e
                compartilhamentos). O mesmo princípio aplica-se a outras redes sociais conectadas
                explicitamente por você (como TikTok, YouTube, LinkedIn e X).
              </li>
              <li>
                <strong className="text-foreground font-medium">Dados técnicos e automáticos:</strong>{' '}
                cookies essenciais de sessão e preferências, endereço IP, tipo de navegador
                (<em>user-agent</em>) e registros técnicos de requisições e falhas para manter a
                segurança, prevenir abuso e diagnosticar problemas.
              </li>
            </ul>
          </PolicySection>

          <PolicySection id="uso-dos-dados" title="2. Como processamos os dados e para qual finalidade">
            <p>Usamos as informações coletadas exclusivamente para:</p>
            <ul className="list-disc space-y-2 pl-5">
              <li>
                Autenticar sua conta, reconhecer sua sessão e isolar os dados de cada workspace.
              </li>
              <li>
                Criar, agendar e publicar conteúdos (posts, carrosséis, Reels e Stories) nas contas
                sociais que você autorizou explicitamente.
              </li>
              <li>
                Importar publicações recentes e sincronizar métricas de engajamento para exibir
                relatórios no painel de Analytics do seu workspace.
              </li>
              <li>
                Executar comandos solicitados por você no assistente interno de IA ou em agentes
                externos conectados via OAuth/MCP.
              </li>
              <li>
                Enviar e-mails estritamente transacionais (convites para workspaces, redefinição de
                senha e alertas operacionais de falha em publicações agendadas).
              </li>
            </ul>
            <p className="text-foreground/90 font-medium">
              Não vendemos seus dados pessoais, não exibimos anúncios de terceiros e não utilizamos
              dados obtidos via APIs da Meta para perfilamento publicitário ou treinamento de
              modelos de inteligência artificial.
            </p>
          </PolicySection>

          <PolicySection id="compartilhamento" title="3. Compartilhamento e provedores de infraestrutura">
            <p>
              Seus dados são compartilhados apenas com provedores estritamente necessários para a
              prestação do serviço:
            </p>
            <ul className="list-disc space-y-2 pl-5">
              <li>
                <strong className="text-foreground font-medium">Cloudflare:</strong> hospedagem da
                aplicação, banco de dados (D1), armazenamento de mídias (R2), estado em tempo real
                (Durable Objects) e envio de e-mails transacionais.
              </li>
              <li>
                <strong className="text-foreground font-medium">Meta Platforms, Inc. (Instagram):</strong>{' '}
                quando você conecta sua conta e publica ou sincroniza métricas. Para publicar
                imagens e vídeos via API oficial do Instagram, o Zora gera uma URL temporária
                assinada criptograficamente (HMAC-SHA256, válida por 30 minutos) para que os
                servidores da Meta baixem a mídia escolhida.
              </li>
              <li>
                <strong className="text-foreground font-medium">Provedor de IA (Anthropic):</strong>{' '}
                utilizado apenas quando o assistente interno está habilitado e você envia uma
                mensagem no chat, processando somente o contexto necessário para responder ao seu
                pedido.
              </li>
            </ul>
          </PolicySection>

          <PolicySection id="seguranca-retencao" title="4. Segurança e retenção dos dados">
            <p>
              Todas as comunicações ocorrem por HTTPS/TLS. Tokens OAuth de integrações nativas (como
              o token de acesso do Instagram) são armazenados criptografados com{' '}
              <strong className="text-foreground font-medium">AES-256-GCM</strong> em banco de dados
              isolado e renovados apenas enquanto a conexão permanecer ativa.
            </p>
            <p>
              Mantemos seus dados somente enquanto sua conta estiver ativa ou pelo período mínimo
              exigido por obrigações legais. Ao desconectar uma conta social, o token OAuth associado
              é excluído imediatamente.
            </p>
          </PolicySection>

          <PolicySection id="exclusao-de-dados" title="5. Como solicitar a exclusão dos seus dados">
            <div className="bg-muted/60 flex items-start gap-3 rounded-xl p-4">
              <Trash2 className="text-brand mt-0.5 size-4 shrink-0" />
              <div className="space-y-2">
                <p className="text-foreground font-medium">
                  Exclusão imediata de dados do Instagram / redes sociais
                </p>
                <p>
                  Dentro do Zora, acesse{' '}
                  <Link to="/connections" className="text-brand underline underline-offset-4">
                    Conexões
                  </Link>{' '}
                  e clique em <strong className="text-foreground font-medium">Desconectar</strong>{' '}
                  no card do Instagram. O vínculo da conta e o token OAuth criptografado são
                  excluídos imediatamente dos nossos servidores. Você também pode revogar o acesso a
                  qualquer momento no próprio Instagram em{' '}
                  <em>Configurações → Permissões do site → Aplicativos e sites</em>.
                </p>
              </div>
            </div>

            <div className="bg-muted/60 flex items-start gap-3 rounded-xl p-4">
              <Mail className="text-brand mt-0.5 size-4 shrink-0" />
              <div className="space-y-2">
                <p className="text-foreground font-medium">
                  Exclusão completa da conta e de todos os dados armazenados
                </p>
                <p>
                  Para solicitar a exclusão definitiva da sua conta, workspaces, conteúdos, mídias,
                  métricas e registros associados, envie um e-mail para{' '}
                  <a
                    href={`mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent('Solicitação de exclusão de dados — Zora')}`}
                    className="text-brand font-medium underline underline-offset-4"
                  >
                    {CONTACT_EMAIL}
                  </a>{' '}
                  com o assunto{' '}
                  <strong className="text-foreground font-medium">
                    “Solicitação de exclusão de dados — Zora”
                  </strong>{' '}
                  informando o e-mail cadastrado na sua conta.
                </p>
                <p>
                  Confirmamos o recebimento e concluímos a exclusão definitiva dos dados em até{' '}
                  <strong className="text-foreground font-medium">15 dias corridos</strong>.
                </p>
              </div>
            </div>
          </PolicySection>

          <PolicySection id="direitos-contato" title="6. Seus direitos (LGPD) e contato">
            <p>
              Em conformidade com a Lei Geral de Proteção de Dados (Lei nº 13.709/2018 — LGPD), você
              pode solicitar a qualquer momento a confirmação da existência de tratamento, o acesso
              aos seus dados, a correção de dados incompletos ou desatualizados, a portabilidade, a
              revogação do consentimento e a eliminação dos dados pessoais tratados.
            </p>
            <p>
              Dúvidas ou solicitações relacionadas à privacidade podem ser enviadas diretamente para{' '}
              <a
                href={`mailto:${CONTACT_EMAIL}`}
                className="text-brand font-medium underline underline-offset-4"
              >
                {CONTACT_EMAIL}
              </a>
              .
            </p>
          </PolicySection>
        </div>

        <footer className="border-border/60 text-muted-foreground mt-12 flex flex-wrap items-center justify-between gap-4 border-t pt-6 text-xs">
          <span>© {new Date().getFullYear()} Zora · lume.software</span>
          <span>Última atualização: {LAST_UPDATED}</span>
        </footer>
      </main>
    </div>
  )
}

function PolicySection({
  id,
  title,
  children,
}: {
  id: string
  title: string
  children: React.ReactNode
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-heading`}
      className="bg-card space-y-3 rounded-2xl p-6 text-sm leading-relaxed text-muted-foreground sm:p-8"
    >
      <h2 id={`${id}-heading`} className="font-display text-foreground text-xl sm:text-2xl">
        {title}
      </h2>
      {children}
    </section>
  )
}
