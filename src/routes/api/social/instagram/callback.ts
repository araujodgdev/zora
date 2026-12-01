import { createFileRoute } from '@tanstack/react-router'
import { getServerEnv } from '@/lib/env.server'
import {
  completeInstagramOAuthCallback,
  createInstagramNativeConfig,
} from '@/lib/instagram-native.server'
import { getRequestServices } from '@/lib/services.server'
import { importRecentSocialPosts } from '@/lib/social-metrics.server'

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function callbackHtml(input: { ok: boolean; title: string; detail: string }): Response {
  const html = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(input.title)} · Zora</title>
  <style>
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #0e1318; color: #f4f4f4; display: grid; place-items: center; min-height: 100svh; padding: 24px; }
    main { max-width: 420px; background: #181818; border-radius: 16px; padding: 28px; text-align: center; }
    h1 { font-size: 20px; margin: 0 0 8px; }
    p { font-size: 14px; color: #b5b5b5; margin: 0 0 20px; line-height: 1.5; }
    a { display: inline-block; background: #a7f175; color: #0e1318; font-weight: 600; text-decoration: none; padding: 10px 18px; border-radius: 10px; font-size: 14px; }
  </style>
</head>
<body>
  <main>
    <h1>${escapeHtml(input.title)}</h1>
    <p>${escapeHtml(input.detail)}</p>
    <a href="/connections">Voltar para Conexões</a>
  </main>
  <script>
    if (window.opener && !window.opener.closed) {
      setTimeout(function () { window.close(); }, ${input.ok ? 600 : 2500});
    }
  </script>
</body>
</html>`
  return new Response(html, {
    status: input.ok ? 200 : 400,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  })
}

export const Route = createFileRoute('/api/social/instagram/callback')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const env = getServerEnv()
        const config = createInstagramNativeConfig({
          appId: env.META_INSTAGRAM_APP_ID,
          appSecret: env.META_INSTAGRAM_APP_SECRET,
          appUrl: env.BETTER_AUTH_URL,
          encryptionSecret: env.BETTER_AUTH_SECRET,
        })
        if (!config) {
          return callbackHtml({
            ok: false,
            title: 'Instagram não configurado',
            detail: 'As credenciais do app da Meta não estão configuradas neste servidor.',
          })
        }

        const url = new URL(request.url)
        const { db } = getRequestServices()
        const result = await completeInstagramOAuthCallback(db, config, {
          state: url.searchParams.get('state'),
          code: url.searchParams.get('code'),
          error: url.searchParams.get('error'),
          errorDescription:
            url.searchParams.get('error_description') ?? url.searchParams.get('error_reason'),
        })

        if (!result.ok) {
          return callbackHtml({
            ok: false,
            title: 'Não foi possível conectar o Instagram',
            detail: result.message,
          })
        }

        // Best-effort import of recent published posts right after connecting.
        try {
          await importRecentSocialPosts(
            { db, treg: null, instagramNative: config },
            { organizationId: result.organizationId, channel: 'instagram', limitPerChannel: 15 },
          )
        } catch {
          // Connection already succeeded; post import can run later.
        }

        return callbackHtml({
          ok: true,
          title: 'Instagram conectado',
          detail: `${result.connection.accountName ?? 'Conta'} conectada com sucesso. Você já pode fechar esta janela.`,
        })
      },
    },
  },
})
