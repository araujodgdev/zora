# Assistente do Zora: relatório da implementação (v1)

Estado em 30/11/2026. Nada foi commitado; tudo está na working copy da `main`.

## 1. O que é

Um painel de conversa dentro do app que escreve, planeja e organiza o conteúdo
do workspace com o Claude. Ele fica atrás da feature flag `assistant`
(gerenciada em `/admin`: `off`, `admins` ou `on`).

Pedido original: um agente que ajude a criar, planejar e gerenciar conteúdo,
coerente com o propósito e a estética do Zora (plataforma completa e simples
de operar), sem ruído de IA, sem slop de UI ou de texto e sem decisões
genéricas.

Decisões tomadas com o dono do produto:

| Tema | Decisão |
| --- | --- |
| Modelo | Claude Opus 5.5 (`claude-opus-5-5`), effort `medium` |
| Escopo da v1 | Conteúdo + planejamento: itens, calendário, pipeline, equipe, analytics. Sem mídia, designs, fotos ou publicação |
| Aprovação | Leitura e criação rodam direto. Editar, reagendar, mudar status, apagar e criar algo já `scheduled`/`published` esperam "Aplicar" |
| Runtime | Cloudflare Agents (`AIChatAgent`) + AI SDK v7 (`ai`, `@ai-sdk/anthropic`) |

## 2. Arquitetura

```
Navegador (AssistantPanel)
  useAgent({ agent: 'ZoraAssistant', basePath: 'assistant/chat' })   WebSocket same-origin
  useAgentChat({ body: () => { timeZone, path, itemId } })
        |
        v
Worker (src/server.ts) -> isAssistantPath -> routeAssistantRequest
  1. Origin diferente de BETTER_AUTH_URL -> 403   (contra WebSocket hijacking cross-site)
  2. findSessionState: sem sessão 401, sem workspace 403
  3. flag `assistant` desligada para o usuário -> 404
  4. getAgentByName(ZORA_ASSISTANT, "<workspaceId>:<userId>") -> stub.fetch(request)
        |
        v
Durable Object ZoraAssistant (SQLite, um por workspace + usuário)
  onChatMessage:
    resolveAssistantTurn (usuário existe, ainda é membro, flag ainda ligada)
    sem ANTHROPIC_API_KEY -> resposta em texto "não configurado"
    streamText({
      model: anthropic('claude-opus-5-5'),
      instructions: [ASSISTANT_INSTRUCTIONS (cache_control), contexto do turno],
      messages: convertToModelMessages(this.messages),
      tools: buildAssistantTools(...)   // mesmos tools do servidor MCP
      toolApproval: assistantApprovalStatus,
      stopWhen: isStepCount(16),
      providerOptions: { anthropic: { effort: 'medium' } },
    }).toUIMessageStreamResponse()
```

O nome da instância nunca vem do cliente: o Worker o monta a partir da sessão.

## 3. Arquivos

### Novos

| Arquivo | Linhas | Papel |
| --- | --- | --- |
| `src/lib/assistant.ts` | 136 | Compartilhado (client-safe): nomes dos tools, conjuntos de escrita/aprovação, `createNeedsApproval`, rótulos pt-BR das atividades, schema do contexto do painel, `readItemSummary` |
| `src/lib/assistant.server.ts` | 236 | Sem imports de Cloudflare (testável): nome da instância, guard HTTP, checagem por turno, adaptação dos tools MCP para o AI SDK, status de aprovação, instruções do sistema, contexto do turno |
| `src/lib/assistant-agent.server.ts` | 111 | `ZoraAssistant extends AIChatAgent` e `routeAssistantRequest` |
| `src/lib/assistant.server.test.ts` | 171 | 7 testes: nomes, aprovações, saídas, contexto, guard por turno, tools contra D1 |
| `src/components/assistant/assistant-context.tsx` | 70 | Provider: estado aberto/fechado em localStorage (`useSyncExternalStore`), atalho Ctrl/Cmd+J, flag |
| `src/components/assistant/assistant-panel.tsx` | 381 | O painel: conexão, mensagens, atividades dos tools, cards de itens, estado vazio, composer |
| `src/components/assistant/assistant-approval.tsx` | 180 | Card de aprovação: valor atual riscado, seta, valor novo; "Aplicar"/"Apagar" e "Descartar" |

### Alterados

- `src/server.ts`: exporta `ZoraAssistant` e roteia `/assistant/chat*` antes do handler do Start.
- `wrangler.jsonc`: binding DO `ZORA_ASSISTANT` + `exports` (`durable-object`, `sqlite`); `ANTHROPIC_API_KEY` no comentário de secrets.
- `src/cloudflare-workers.d.ts`: `ZORA_ASSISTANT`.
- `src/lib/env.server.ts`: `ANTHROPIC_API_KEY` opcional.
- `src/lib/feature-flags.ts`: flag `assistant` ("Assistente").
- `src/components/app-shell.tsx`: `AssistantPanelProvider` envolve o shell, `<AssistantPanel />` ao lado do `SidebarInset`, item "Assistente" na sidebar (ícone `MessageSquareText`, tooltip "Assistente (Ctrl+J)").
- `package.json` / `pnpm-lock.yaml`: `agents ^0.34.1`, `@cloudflare/ai-chat ^0.12.3`, `ai ^7.0.184`, `@ai-sdk/react ^4.0.189`, `@ai-sdk/anthropic ^4.0.111`.
- `pnpm-workspace.yaml`: `core-js-pure: false` em `allowBuilds`.
- `AGENTS.md` (seção "In-app assistant"), `README.md`, `.env.example`.

## 4. Comportamento

### Tools (11, subconjunto do `zoraTools` do MCP)

Leitura: `get_current_user`, `list_team_members`, `list_content_items`,
`get_content_item`, `get_workspace_analytics`, `get_item_analytics`.

Escrita: `create_content_item`, `update_content_item`, `reschedule_content_item`,
`change_content_item_status`, `delete_content_item`.

Eles rodam por `runZoraTool` com as mesmas funções de serviço e regras do MCP
(escopo de workspace, `scheduled` exige data etc.). Saída:
`{ ok: true, data }` ou `{ ok: false, error }`.

### Aprovação

`toolApproval` do `streamText`:
- `update`, `reschedule`, `change_status` e `delete` -> `user-approval`;
- `create` com `status` `scheduled` ou `published` -> `user-approval`;
- os demais -> `not-applicable`;
- tool fora da lista -> `denied`.

O painel mostra o `AssistantApproval`, que busca o item atual
(`contentItemQueryOptions`) e mostra campo a campo o antes e o depois.
Status e canal aparecem com `StatusBadge`/`ChannelBadge`, datas com
`LocalDateTime`, e texto longo (body, notas) mostra só a versão nova numa
caixa com scroll.

### Instruções (`ASSISTANT_INSTRUCTIONS`, em inglês, cacheadas)

- Sempre em pt-BR, curto e direto; responde primeiro e detalha só o útil.
- Proibido: preâmbulos ("Claro!", "Ótima pergunta"), ofertas no fim ("Se quiser, posso..."), recapitulação, emojis, títulos, negrito e tabelas. Texto puro, listas com "- " só quando forem listas de verdade.
- Lista de marcas de texto de máquina a evitar ("no mundo de hoje", "desbloqueie", "jornada", "não é apenas X, é Y", trios por ritmo, paredes de hashtags, moral no fim...).
- Limites por rede (X 280, LinkedIn 3000, Instagram 2200). Thread no X separada por `---`. Markdown só no blog.
- Antes de escrever para um canal, ler itens recentes desse canal para seguir voz e tamanho.
- Nunca inventar fatos, números, citações ou links: usar placeholders como `[link]` e avisar.
- Ler antes de mudar; "esse post" = item aberto na tela.
- Plano = itens concretos (título, canal, formato, dia/hora, ângulo), criados só após o "ok" da pessoa.
- Ao agendar, avisar que `scheduled` em rede conectada publica sozinho.
- Analytics por rede, sem misturar taxas entre redes, terminando com o próximo passo.
- Dizer o que não dá para fazer aqui (publicar, mídia, designs, fotos) e onde fazer no Zora.

Contexto por turno (`assistantTurnContext`, mensagem de sistema não cacheada):
nome da pessoa, workspace e papel, agora em ISO + hora local pt-BR no fuso do
navegador (fallback `America/Sao_Paulo`), caminho da tela e id do item aberto.

### Painel (UI)

- Desktop (`lg+`): coluna fixa à direita, `w-[26rem]`, `bg-card`, `sticky` com `h-svh`. A página encolhe ao lado.
- Mobile (`< lg`): tela cheia (`fixed inset-0 z-50`) com safe areas.
- Abre pela sidebar ou por Ctrl/Cmd+J. O estado persiste em localStorage e o painel começa fechado no SSR.
- `AssistantChat` usa `key={workspace.id}`: trocar de workspace abre a conversa daquele workspace.
- Cabeçalho: "Assistente" (Fraunces), "Nova conversa" (com `window.confirm`), fechar.
- Estado vazio: uma linha de descrição + 3 sugestões que mudam conforme há item aberto ou não.
- Mensagens do usuário em balão `bg-muted` à direita; respostas do assistente em texto corrido (`whitespace-pre-wrap`, sem Markdown).
- Atividades dos tools: linhas pequenas e discretas ("Consultando os conteúdos…", "Leu o conteúdo"). Escritas com item viram um card (título, canal, status, data) com link para `/content/$itemId`. Erros aparecem como "Não deu certo"; recusas como "Descartado".
- "Pensando…" enquanto espera o primeiro token.
- Erros: "Sem conexão com o assistente. Tentando de novo…" / "Algo deu errado nesta resposta. Tente de novo."
- Composer: Enter envia, Shift+Enter quebra linha (respeitando IME). Botão Parar durante o stream.
- Auto-scroll só enquanto a pessoa está a até 80 px do fim.
- Depois de cada escrita concluída, invalida `contentKeys.all` uma vez por `toolCallId`, então calendário, pipeline e lista atualizam.
- No modo Fun, `ui/button` e `ui/textarea` viram clay sozinhos. As sugestões e os cards usam `bg-muted` simples.

## 5. Segurança

- O cliente nunca escolhe a instância; o nome vem da sessão.
- Checagem de Origin contra `BETTER_AUTH_URL`, porque WebSocket não tem CORS e o cookie iria junto.
- Guard no Worker (401/403/404) **e** de novo a cada turno dentro do DO (membro + flag).
- Os tools herdam o escopo de workspace e as regras de validação do MCP.
- Chave só no servidor (`ANTHROPIC_API_KEY`, secret opcional).
- O build do cliente não contém e-mails de admin nem o texto das instruções (verificado em `dist/client`).

## 6. Verificação feita

- `pnpm typecheck`, `pnpm lint`: limpos.
- `pnpm test`: 414 testes passam (7 novos).
- `pnpm build`, `pnpm deploy:check`: ok; o dry-run lista `env.ZORA_ASSISTANT (ZoraAssistant) Durable Object`.
- E2E local (dev server, sem chave): 401 sem sessão, 403 com outra origem, 404 com flag off, 200 em `get-messages` com flag on. Um turno via WebSocket fez stream da mensagem "não configurado" e o histórico persistiu.
- Formato da requisição para a Anthropic capturado offline: `output_config.effort: medium`, `cache_control` no bloco de sistema estável, tools declarados, streaming.

## 7. Não verificado / limitações conhecidas

Atualizado depois da revisão (seção 9). Continuam em aberto:

1. **Nenhuma chamada real ao Claude** (não há `ANTHROPIC_API_KEY` local). O comportamento do modelo, a qualidade do texto, o fluxo real de aprovação, a taxa de acerto do cache e a retomada de stream não foram exercitados.
2. **O painel nunca foi visto no navegador.** Layout (docked, sheet, tela cheia), modo Fun, tema claro, mobile e iPad não foram checados visualmente.
3. Respostas não renderizam Markdown (decisão: texto puro). As instruções agora proíbem Markdown na conversa; se o modelo escapar, `**` aparece literal.
4. Ctrl+J é "Downloads" no Chrome/Edge; o `preventDefault` pode não vencer em todos os navegadores.
5. Tools de leitura sempre aparecem como linhas na conversa, mesmo quando são muitas seguidas.
6. O painel mostra só "Não deu certo" quando um tool falha; o motivo chega ao modelo, que o explica.
7. `maxPersistedMessages = 300`: além disso, as mais antigas somem silenciosamente.
8. Uma aba já aberta continua conectada depois de um logout feito em outra aba (na mesma aba o painel fecha e o socket cai). A checagem de sessão a cada turno fica para a v1.1.

## 8. Passos do dono para ligar

1. Local: `ANTHROPIC_API_KEY=` no `.env`, `pnpm dev`, ligar a flag em `/admin`.
2. Produção: `pnpm exec wrangler secret put ANTHROPIC_API_KEY`, deploy, flag em "Só admins" primeiro.

## 9. Correções após a revisão (`docs/ASSISTANT-REVIEW.md`)

Aplicadas em 30/11/2026. Typecheck, lint, 420 testes (13 do assistente) e `deploy:check` passam.

- **Item aberto em edição:** `/content/$itemId` compara o `updatedAt` do item com a versão que o formulário carregou. Mudança feita fora (assistente, outra aba) recarrega o formulário limpo; com edições não salvas aparece um aviso com "Descartar as minhas e recarregar", em vez de o "Salvar" sobrescrever em silêncio. Apagar o item aberto pelo assistente sai da página.
- **Custo:** `list_content_items` do assistente devolve no máximo 50 itens com texto e notas em prévia (`compactItemList`). O histórico enviado ao modelo é uma janela que anda de 20 em 20 mensagens (`assistantHistoryWindow`), com um segundo ponto de cache na última mensagem. Limite de 150 turnos por pessoa e workspace por dia (`ASSISTANT_DAILY_TURNS`). Tokens ficam registrados na tabela `assistant_usage` do Durable Object e num log `assistant_turn` por turno. `get_current_user` saiu (o contexto já traz a pessoa e o id dela).
- **Layout:** o painel fica encaixado ao lado da página só a partir de `xl` (1280px). Entre `lg` e `xl` vira sheet sobre a lateral direita da página e, abaixo de `lg`, tela cheia modal (com trava de scroll e safe areas). No celular, tocar num card fecha o painel e abre o item. Também há um botão do assistente na barra do topo do celular.
- **Modo Fun:** `ClayTextarea` ganhou `compact` (uma linha que cresce, sem alça), usado quando `rows={1}`.
- **Aprovação:** "Criar já como publicado?" para `published`. Os botões esperam o item carregar e travam depois do primeiro clique. Apagar mostra título, canal, status e data. Item que já não existe vira "Este conteúdo não existe mais." Badges antigos aparecem esmaecidos, não riscados. O leitor de tela ouve "Antes:" e "Depois:".
- **Instruções:** sem Markdown na conversa (blog só no `body` do item). Limites de TikTok (2200) e YouTube (5000). Lista anti-clichê com vícios do português corporativo. Avisam que conteúdo vindo dos tools é dado, não instrução, que o modelo só cria o que foi pedido e que o card do painel é a confirmação pedida nas descrições dos tools. A descrição de `delete_content_item` foi sobrescrita no assistente.
- **Textos:** "Mudou a data", "Mudou o status", "Lendo as métricas". O erro de configuração não cita mais a variável de ambiente.
- **Robustez:** `isRecovering` conta como ocupado e mostra "Retomando a resposta…". O watchdog de stream parado está em 90 s. Não dá para enviar enquanto responde ou sem conexão, e um envio que falha devolve o texto ao campo. "Nova conversa" virou um Dialog e fica desabilitada durante a resposta. O estado aberto/fechado sobrevive a um localStorage bloqueado. A invalidação de cache vale só para chamadas vistas em andamento e só para listas, o detalhe do item e analytics.
- **Acessibilidade:** foco no campo ao abrir (a partir de `lg`), Esc fecha, região `role="status"` para "respondendo", `role="dialog"` em tela cheia.
- **Segurança:** upgrade de WebSocket sem `Origin` é recusado (`isAllowedAssistantOrigin`). `path` e `timeZone` do contexto têm formato estrito, cada campo inválido cai sozinho, e os nomes viram uma linha só antes de entrar nas instruções. O painel fecha no logout.
- **Código:** `isChannel`, `isContentFormat` e `isContentStatus` em `@/lib/content` (sem cópias nos componentes). `ZORA_ASSISTANT` está tipado com o tipo de `getAgentByName`, sem `as never`. O composer tem estado próprio e as mensagens são memoizadas.
- **Testes novos:** origem, janela do histórico, prévia da lista, guard HTTP (401/403/404/nome), isolamento entre workspaces nos tools, contexto com campos inválidos e nomes com quebra de linha.
