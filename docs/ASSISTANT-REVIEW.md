# Revisão do Assistente do Zora (v1)

Revisão somente leitura da implementação atual (working copy da `main` em 30/11/2026), avaliada contra o propósito do Zora (plataforma completa e simples de operar, sem ruído de IA, sem slop de UI/texto, pt-BR natural, estética *studio* + modo Fun).

---

## 1. UI / UX

### [Alta] Painel lateral esmaga o conteúdo principal em iPad landscape e laptops 13"
- **Área:** UI / UX
- **Severidade:** Alta
- **Localização:** `src/components/assistant/assistant-panel.tsx:48-50`, `src/components/app-shell.tsx:115,130`
- **Problema e cenário concreto:** A partir de `lg` (`1024px`), o painel fica fixo com `lg:w-[26rem]` (`416px`) ao lado de `SidebarInset`, enquanto a `AppSidebar` expandida ocupa `16rem` (`256px`). Em um iPad landscape (`1024px`), sobram `352px` para o `SidebarInset` inteiro — e, descontando `lg:px-10` (`80px`), restam **`272px` úteis** para o Calendário (7 colunas), Pipeline (5 colunas) ou o Editor de item. Mesmo em um laptop `1280px`, sobram `528px` úteis.
- **Sugestão de correção:**
  1. Manter o painel como overlay/sheet (ou drawer direito) até `xl` (`1280px`), ou usar `xl:w-[24rem] 2xl:w-[26rem]` em vez de `lg:w-[26rem]`.
  2. Opcionalmente, colapsar a sidebar esquerda para ícones automaticamente ao abrir o assistente entre `1024px` e `1440px`.

### [Alta] Em mobile (`< lg`), clicar no card de item navega por trás do painel em tela cheia
- **Área:** UI / UX
- **Severidade:** Alta
- **Localização:** `src/components/assistant/assistant-panel.tsx:48,355-370`
- **Problema e cenário concreto:** Em telas `< lg`, o painel ocupa `fixed inset-0 z-50`. Quando o assistente cria ou altera um item e a pessoa toca no card (`<Link to="/content/$itemId">`), o TanStack Router navega para o item **por baixo** do painel, mas o painel continua aberto em tela cheia. Para o usuário, parece que o toque não funcionou.
- **Sugestão de correção:** No `onClick` do `<Link>` em `ItemChange` (ou ao detectar mudança de rota em viewport `< lg`), fechar o painel (`onClose()`) quando a tela estiver em modo overlay (`< lg`).

### [Média] Modo Fun quebra o tamanho e o redimensionamento do composer (`Textarea`)
- **Área:** UI / UX
- **Severidade:** Média
- **Localização:** `src/components/assistant/assistant-panel.tsx:183-196`, `src/components/clay/clay-input.tsx:66-79`, `src/styles/clay.css:1159-1165`
- **Problema e cenário concreto:** O composer passa `className="max-h-40 min-h-10 resize-none"` para `Textarea`. No modo Fun, `Textarea` renderiza `ClayTextarea`, que aplica `className` na `<div>` externa (`.clay-field`) e **não** no `<textarea>` interno. Como `.clay-field-textarea` define `min-height: 3lh; resize: vertical;`, no modo Fun o campo começa alto demais (3 linhas), exibe a alça de redimensionamento vertical e, ao crescer, `max-h-40` na `div` externa corta o relevo de argila em vez de rolar o texto.
- **Sugestão de correção:** Permitir que `ClayTextarea` receba classes/variantes compactas (ex.: `compact` ou repassar `resize-none` / `min-h-` / `max-h-` para o `<textarea>` interno) ou criar uma regra em `clay.css` para `[data-slot='clay-textarea'][data-compact] .clay-field-textarea { min-height: 1.5lh; max-height: 9rem; resize: none; }`.

### [Média] Acessibilidade e ergonomia de teclado incompletas no painel (foco, `Escape`, scroll lock, safe-area lateral)
- **Área:** UI / UX
- **Severidade:** Média
- **Localização:** `src/components/assistant/assistant-panel.tsx:45-53,183-196`
- **Problema e cenário concreto:**
  1. Ao abrir o painel (via clique ou `Ctrl+J`), o foco não vai para o `<Textarea>` do composer — quem abriu pelo atalho precisa dar Tab ou clicar para começar a digitar.
  2. Pressionar `Escape` não fecha o painel (especialmente esperado em mobile onde ele funciona como modal tela cheia).
  3. Em `< lg`, o `<aside className="fixed inset-0 z-50">` não declara `role="dialog" aria-modal="true"`, não trava o scroll da página atrás dele e omite `pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]` (corta em iPhone landscape com notch/Dynamic Island).
  4. A lista de mensagens não tem `aria-live="polite"` (ou região de status para "Pensando…" / erros).
- **Sugestão de correção:** Focar o `<Textarea>` ao montar `AssistantChat` (com `ref`), fechar no `Escape` quando o foco estiver no painel (e sem modal/dialog aberto acima), adicionar safe-areas laterais no `<aside>` e, em mobile, usar `Sheet`/`Dialog` do Radix (ou `aria-modal` + scroll lock).

### [Média] Card de aprovação de exclusão pode renderizar sem identificar qual item será apagado
- **Área:** UI / UX
- **Severidade:** Média
- **Localização:** `src/components/assistant/assistant-approval.tsx:51-69,88-99`
- **Problema e cenário concreto:** Para `delete_content_item`, `destructive` é `true` e o `<dl>` de campos é omitido. Enquanto `useQuery(contentItemQueryOptions(itemId))` carrega (ou se falhar), `title` é `undefined`. O usuário vê apenas `"Apagar este conteúdo e as mídias dele?"` com o botão `"Apagar"` já habilitado, sem ver título, canal nem data do item que vai perder permanentemente.
- **Sugestão de correção:** Mostrar um skeleton enquanto `isPending` e desabilitar o botão `"Apagar"` até o item carregar (ou exibir canal + status + título junto à pergunta de exclusão). Se a query retornar 404, avisar que o item já não existe.

### [Baixa] Separação visual do painel no tema claro e no modo Fun
- **Área:** UI / UX
- **Severidade:** Baixa
- **Localização:** `src/components/assistant/assistant-panel.tsx:47-50`, `src/styles/clay.css:1136-1143`
- **Problema e cenário concreto:**
  1. A `Sidebar` esquerda usa `border-r` (`sidebar.tsx:241`) e recebe relevo suave de argila em `[data-slot='sidebar-inner']` no modo Fun. O `AssistantPanel` à direita não tem `lg:border-l` (no tema claro, quando uma página tem cards brancos `bg-card` encostados à direita, ou em rotas `fullBleed`, o painel branco funde-se visualmente com o conteúdo) nem tem o relevo suave no modo Fun.
  2. Em `assistant-approval.tsx:150`, `<span className="... line-through">{render(before)}</span>` aplica `line-through` em volta de `<StatusBadge>` / `<ChannelBadge>` (pílulas/argila), o que fica visualmente estranho sobre badges coloridos.
- **Sugestão de correção:** Adicionar `lg:border-l lg:border-sidebar-border` e `data-slot="assistant-panel"` com o mesmo tratamento suave de `[data-slot='sidebar-inner']` em `clay.css` (espelhando a sombra interna à esquerda). Para badges em `FieldChange`, usar `opacity-55` em vez de `line-through` quando `field === 'status' || field === 'channel'`.

### [Baixa] Acesso ao assistente em mobile exige 2 toques (escondido no menu)
- **Área:** UI / UX
- **Severidade:** Baixa
- **Localização:** `src/components/app-shell.tsx:164-174`
- **Problema e cenário concreto:** Na `MobileTopBar` (`< lg`), só existem o botão de menu e o wordmark. Para abrir o assistente no celular ou iPad portrait, a pessoa precisa abrir o drawer da sidebar e depois tocar em "Assistente".
- **Sugestão de correção:** Adicionar um botão `icon-sm` (`MessageSquareText`, `aria-label="Assistente"`) à direita da `MobileTopBar` quando `enabled` for `true`.

### [Nit] `ArrowRight` sem `role="img"` e fallback `"Alguém da equipe"` piscando durante carregamento
- **Área:** UI / UX
- **Severidade:** Nit
- **Localização:** `src/components/assistant/assistant-approval.tsx:56-58,151`
- **Problema e cenário concreto:** Enquanto `teamMembersQueryOptions()` carrega, `memberName` retorna `'Alguém da equipe'` e depois troca para o nome real. No ícone `<ArrowRight aria-label="passa a ser" />`, leitores de tela frequentemente ignoram `aria-label` em `<svg>` sem `role="img"`.
- **Sugestão de correção:** Usar `aria-hidden="true"` no `<ArrowRight>` acompanhado de `<span className="sr-only">passa a ser</span>`, e só mostrar o fallback `'Alguém da equipe'` quando `membersQuery.isSuccess`.

---

## 2. Copywriting e System Prompt (`ASSISTANT_INSTRUCTIONS`)

### [Alta] Pergunta de aprovação errada quando o assistente cria um item já `published`
- **Área:** Copywriting
- **Severidade:** Alta
- **Localização:** `src/components/assistant/assistant-approval.tsx:19`, `src/lib/assistant.ts:62-66`
- **Problema e cenário concreto:** `createNeedsApproval` pede aprovação quando `status === 'scheduled' || status === 'published'`, mas `QUESTIONS.create_content_item` está fixo como `'Criar já agendado?'`. Se o usuário pedir *"Registra o post que publiquei ontem no LinkedIn"*, o card pergunta **"Criar já agendado?"** enquanto mostra o badge **Publicado**.
- **Sugestão de correção:** Derivar o título dinamicamente em `AssistantApproval`: se `toolName === 'create_content_item'`, usar `input.status === 'published' ? 'Criar já publicado?' : 'Criar já agendado?'`.

### [Alta] Contradição direta entre `ASSISTANT_INSTRUCTIONS` e a descrição do tool `delete_content_item`
- **Área:** Copywriting / System Prompt
- **Severidade:** Alta
- **Localização:** `src/lib/assistant.server.ts:178`, `src/lib/agent-tools.ts:126`
- **Problema e cenário concreto:** `ASSISTANT_INSTRUCTIONS` diz: *"Updating, rescheduling, changing status, deleting... wait for the person's approval in the panel: make the tool call directly instead of asking 'posso?' first."* Porém, `buildAssistantTools` injeta diretamente a descrição do MCP (`agent-tools.ts:126`), que diz: **`"Permanently deletes an item and its uploaded media. Confirm with the user first."`** (e o schema `instant` em `agent-tools.ts:24` diz *"Ask the user for their time zone if unsure"*, apesar de o fuso já vir em `assistantTurnContext`). Em produção, o Claude tende a obedecer a descrição do tool de exclusão e perguntar em texto antes de emitir a chamada, gerando dupla confirmação.
- **Sugestão de correção:** Em `buildAssistantTools`, ajustar/sobrescrever a descrição de `delete_content_item` para remover `"Confirm with the user first."` (explicando que o painel já exibe o card de confirmação), ou deixar claro na instrução do sistema que as descrições de confirmação dos tools são atendidas pela UI de aprovação.

### [Média] Contradição sobre Markdown ao redigir rascunhos de Blog no chat
- **Área:** Copywriting / System Prompt
- **Severidade:** Média
- **Localização:** `src/lib/assistant.server.ts:164,171`
- **Problema e cenário concreto:** A linha 164 proíbe títulos, negrito e tabelas porque *"The panel shows plain text"*. A linha 171 diz *"Markdown only for the blog"*. Quando alguém pede *"Me dá um rascunho de artigo de blog sobre X"* antes de salvar, o modelo fica sem saber se escreve Markdown na conversa (que aparecerá com `##` e `**` literais) ou se salva direto com `create_content_item`.
- **Sugestão de correção:** Separar explicitamente os dois escopos na instrução: *"Never use Markdown in your chat replies. For blog articles, put Markdown only inside the `body` field when creating or updating the item (and tell the person to read the formatted draft on the item page)."*

### [Média] Erro de configuração expõe nome de variável interna ao usuário final
- **Área:** Copywriting
- **Severidade:** Média
- **Localização:** `src/lib/assistant-agent.server.ts:49-51`
- **Problema e cenário concreto:** Sem a chave configurada, o chat responde: `'O assistente ainda não foi configurado neste servidor (falta a chave ANTHROPIC_API_KEY).'`. Nome de secret de infraestrutura não deveria aparecer na UI para um membro de workspace.
- **Sugestão de correção:** Trocar para `'O assistente ainda não está configurado neste ambiente. Fale com quem administra o Zora.'` e registrar o motivo técnico apenas em `console.warn`.

### [Baixa] Preposição solta nos rótulos de atividade (`"Mudou a data de"`, `"Mudou o status de"`)
- **Área:** Copywriting
- **Severidade:** Baixa
- **Localização:** `src/lib/assistant.ts:78-79`, `src/components/assistant/assistant-panel.tsx:354`
- **Problema e cenário concreto:** `ItemChange` renderiza `verb` em uma linha própria acima do card (`<ActivityLine icon={<Check />}>{verb}</ActivityLine>`). Ficar escrito **"Mudou a data de"** ou **"Mudou o status de"** sozinho na linha antes de um bloco visual soa quebrado em pt-BR (e pior ainda se `readItemSummary` falhar e cair na linha 338 sem card). Além disso, `"Lendo o analytics"` / `"Leu o analytics"` (`assistant.ts:74`) destoa de `"Lendo as métricas do post"` logo abaixo.
- **Sugestão de correção:** Usar rótulos autossuficientes: `'Reagendou'` (ou `'Alterou a data'`), `'Mudou o status'`, e `'Consultando o analytics'` / `'Consultou o analytics'` (ou `'Lendo as métricas'` / `'Leu as métricas'`).

### [Baixa] Clichês típicos de IA em pt-BR e limite de caracteres do TikTok/YouTube no system prompt
- **Área:** Copywriting / System Prompt
- **Severidade:** Baixa
- **Localização:** `src/lib/assistant.server.ts:170-171`
- **Problema e cenário concreto:**
  1. A lista anti-slop na linha 170 é muito boa, mas omite vícios frequentes do Claude em português corporativo/editorial: *"vale ressaltar"*, *"é importante destacar"*, *"nesse sentido"*, *"dessa forma"*, *"além disso"*, *"por fim"*, *"alavancar"*, *"impulsionar"*, *"robusto"*, *"assertivo"*, *"ecossistema"*.
  2. A linha 171 resume TikTok e YouTube como *"short descriptions"*, enquanto `agent-tools.ts:32` já especifica `2200` (TikTok) e `5000` (YouTube). Alinhar evita que o modelo corte descrições de YouTube sem necessidade.
- **Sugestão de correção:** Ampliar a lista anti-slop com os conectivos/clichês em pt-BR acima e alinhar os limites de TikTok (2200) e YouTube (5000) com `agent-tools.ts`.

---

## 3. Performance e Custo

### [Alta] `list_content_items` não tem limite nem projeção: risco real de explosão de tokens e custo
- **Área:** Performance e Custo
- **Severidade:** Alta
- **Localização:** `src/lib/assistant.server.ts:128-141,172`, `src/lib/mcp.server.ts:655-667`, `src/lib/content.server.ts:63-97`
- **Problema e cenário concreto:** `ASSISTANT_INSTRUCTIONS:172` orienta o modelo a *"Before writing for a channel, read a few recent items of that channel in this workspace"*. Porém, `list_content_items` não aceita `limit` e retorna **todos** os itens correspondentes do workspace, incluindo `body` e `notes` completos de cada item. Em um workspace com 100–300 posts (especialmente artigos de blog), uma única chamada a `list_content_items` despeja dezenas ou centenas de milhares de tokens no histórico — que depois são **re-enviados a cada turno seguinte** em `claude-opus-5-5`. Isso pode estourar a janela de contexto ou custar dólares em uma única conversa.
- **Sugestão de correção:**
  1. Adicionar `limit` (ex.: padrão `30`, máximo `100`) em `list_content_items` (ou na adaptação em `buildAssistantTools`) e omitir/truncar `body` e `notes` na listagem (ex.: retornar só um trecho de ~240 caracteres ou omitir `body` e deixar `get_content_item` para leitura completa).
  2. Também limitar o payload retornado por `get_workspace_analytics` se `channelGuides` completo vier em toda chamada mesmo quando não pedido.

### [Alta] Prompt caching cobre só o system prompt estável; histórico de conversa e outputs de tools nunca são cacheados
- **Área:** Performance e Custo
- **Severidade:** Alta
- **Localização:** `src/lib/assistant-agent.server.ts:64-87`
- **Problema e cenário concreto:** O `cacheControl: { type: 'ephemeral' }` está apenas em `instructions[0]` (~750 tokens + 11 tools ≈ ~2k tokens). Além de correr o risco de ficar abaixo do limiar mínimo de cache da Anthropic em modelos Opus (dependendo da geração, 2048 ou 4096 tokens — *observação: vale confirmar o mínimo exato do `claude-opus-5-5` nos logs de `usage` na primeira chamada real*), **nenhuma parte de `messages` recebe breakpoint de cache**. Em uma conversa de 15 turnos com leituras de conteúdo/analytics, ~90% dos tokens de entrada estão no histórico e serão cobrados a preço cheio de Opus em todo turno.
- **Sugestão de correção:**
  1. Colocar um segundo breakpoint `providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } }` na última (ou penúltima) mensagem convertida de `modelMessages` antes de enviar ao `streamText`.
  2. Combinar com `pruneMessages` (já disponível no `ai` v7) + janela deslizante das últimas N mensagens (ex.: 40–60) para controlar crescimento linear do custo (solução concreta para a limitação #3 do relatório).

### [Média] Digitar no composer re-renderiza toda a lista de mensagens (até 300 itens) a cada tecla
- **Área:** Performance e Custo
- **Severidade:** Média
- **Localização:** `src/components/assistant/assistant-panel.tsx:103,150-165,183-196`
- **Problema e cenário concreto:** O estado `draft` vive dentro de `AssistantChat`, o mesmo componente que mapeia `messages` e renderiza `<Message>` (não memoizado) e `<AssistantApproval>` (com `useQuery`). Em conversas longas, cada tecla digitada no textarea re-executa o render de todas as mensagens e partes de tools.
- **Sugestão de correção:** Extrair o `<form>` do composer (com seu próprio `useState('')`) para um componente filho `AssistantComposer` e envolver `Message` em `React.memo` (com `onApproval` estável via `useCallback`).

### [Média] Abrir o painel dispara `invalidateQueries(contentKeys.all)` sem nenhuma escrita nova
- **Área:** Performance e Custo
- **Severidade:** Média
- **Localização:** `src/components/assistant/assistant-panel.tsx:81-93`
- **Problema e cenário concreto:** `refreshed` começa como `new Set()` a cada montagem de `AssistantChat`. Quando o usuário abre o painel (ou troca de workspace) e o histórico antigo é hidratado via `/get-messages`, qualquer tool de escrita concluído no passado entra no loop, marca `changed = true` e dispara `queryClient.invalidateQueries({ queryKey: contentKeys.all })` — recarregando listas, detalhes, designs, fotos e mídia sem que nada tenha mudado.
- **Sugestão de correção:** Rastrear se a hidratação inicial já foi absorvida (ou invalidar somente quando um `toolCallId` passar de não-concluído para `'complete'` durante a sessão ativa, ou usar `onTurnEnd` do `useAgentChat`). Além disso, estreitar a invalidação para `contentKeys.lists()` + `contentKeys.detail(itemId)` (em vez de `contentKeys.all`, resolvendo a limitação #9 do relatório) e incluir `analyticsKeys.all` quando um item for criado, alterado ou apagado.

### [Baixa] `get_current_user` incluído desnecessariamente nos tools do assistente
- **Área:** Performance e Custo
- **Severidade:** Baixa
- **Localização:** `src/lib/assistant.ts:21`, `src/lib/assistant.server.ts:221-228`
- **Problema e cenário concreto:** O nome da pessoa, o workspace e o papel já são enviados em `assistantTurnContext` a cada turno. Manter `get_current_user` no `ToolSet` gasta tokens de definição de tool em todo turno e dá ao modelo a chance de desperdiçar um round-trip de chamada de tool para descobrir o que já sabe.
- **Sugestão de correção:** Remover `get_current_user` de `ASSISTANT_TOOLS` (e `ASSISTANT_TOOL_LABELS`), incluindo o `user.id` em `assistantTurnContext` caso o modelo precise atribuir algo a quem está falando (`assigneeId`).

---

## 4. Corretude e Robustez

### [Alta] Editar o item aberto na tela pelo assistente deixa o `ContentItemForm` desatualizado — e "Salvar" sobrescreve a edição do assistente
- **Área:** Corretude e Robustez
- **Severidade:** Alta
- **Localização:** `src/routes/_app/content/$itemId.tsx:61-65`, `src/components/assistant/assistant-panel.tsx:82-93`
- **Problema e cenário concreto:** A promessa central do fluxo em `/content/$itemId` é *"Revisa o texto deste post"* -> usuário clica em **"Aplicar"**. O banco é atualizado e `invalidateQueries` refaz o fetch de `contentItemQueryOptions(itemId)`. Porém, `EditContentItemPage` monta `<ContentItemForm key={item.id} item={item} />` propositalmente sem ressincronizar o formulário em refetch (*"a refetch must not wipe edits in progress"*). Resultado:
  1. O texto revisado **não aparece** no editor aberto ao lado do painel.
  2. Se a pessoa alterar qualquer outro campo e clicar em **Salvar**, o formulário envia o texto antigo e **sobrescreve silenciosamente** o que o assistente acabou de aplicar.
  3. Se a pessoa apagar o item aberto pelo assistente, o refetch de `useSuspenseQuery(contentItemQueryOptions(itemId))` lança `notFound()` em tempo de renderização (vale verificar se o `notFoundComponent` da rota captura ou se o usuário precisa ser redirecionado).
- **Sugestão de correção:** Em `ContentItemForm`, observar `item.updatedAt`: se o formulário **não** estiver sujo (`!isDirty`), sincronizar os valores do formulário com o novo `item` (ou usar `reset(toFormValues(item))`); se estiver sujo, exibir um banner discreto avisando que o item foi atualizado fora do formulário com botão *"Recarregar"*. Para exclusão do item aberto, navegar para `/content` quando o item deletado for igual ao `context.itemId`.

### [Média] `AssistantApproval` permite duplo clique em "Aplicar"/"Apagar" e não sinaliza envio
- **Área:** Corretude e Robustez
- **Severidade:** Média
- **Localização:** `src/components/assistant/assistant-approval.tsx:88-99`, `src/components/assistant/assistant-panel.tsx:155,313`
- **Problema e cenário concreto:** Os botões `"Aplicar"`/`"Apagar"` e `"Descartar"` chamam `onRespond(approved)` sem desabilitar após o primeiro clique. Em conexões lentas ou duplo clique, `addToolApprovalResponse` pode ser disparado duas vezes antes de o estado do part mudar de `'waiting-approval'` para `'approved'`/`'denied'`.
- **Sugestão de correção:** Adicionar um estado local `submitted` em `AssistantApproval` (resetado se o card continuar montado em caso de erro) para desabilitar ambos os botões imediatamente no clique.

### [Média] Enviar mensagem limpa o `draft` imediatamente e não bloqueia envio com `busy` ou `connectionError`
- **Área:** Corretude e Robustez
- **Severidade:** Média
- **Localização:** `src/components/assistant/assistant-panel.tsx:107-113,186-191`
- **Problema e cenário concreto:**
  1. `send()` chama `void sendMessage({ text: trimmed })` e `setDraft('')` sem `await` nem `try/catch`. Se o WebSocket estiver desconectado (`connectionError`) ou `sendMessage` rejeitar, o texto que a pessoa escreveu desaparece.
  2. Enquanto `busy` é `true`, o botão de enviar vira `"Parar"`, mas pressionar `Enter` no `<Textarea>` continua chamando `send(draft)`.
- **Sugestão de correção:** Bloquear `send()` quando `busy || Boolean(connectionError)` (desabilitando envio via `Enter` também), e só limpar `draft` se `sendMessage` não falhar (ou restaurar o `draft` no `catch`).

### [Média] Falta tratar `isRecovering` no cliente e `chatStreamStallTimeoutMs` no servidor
- **Área:** Corretude e Robustez
- **Severidade:** Média
- **Localização:** `src/components/assistant/assistant-panel.tsx:73-77,104-105`, `src/lib/assistant-agent.server.ts:32-34`
- **Problema e cenário concreto:**
  1. `useAgentChat` expõe `isRecovering` (ativo quando um turno interrompido por deploy/eviction/stall está sendo retomado pelo `AIChatAgent`). A documentação de tipos do próprio SDK (`agents/dist/chat/react.d.ts:455`) recomenda: *"Most UIs treat `isStreaming || isRecovering` as 'busy'"*. Sem isso, durante uma recuperação o painel parece parado/ocioso.
  2. Em `ZoraAssistant`, `chatStreamStallTimeoutMs` está no padrão `0` (desligado). Se a API da Anthropic travar no meio de um stream, o turno do Durable Object fica pendurado indefinidamente em vez de acionar o watchdog de recuperação.
- **Sugestão de correção:** Ler `isRecovering` de `useAgentChat`, incluir em `busy = isStreaming || isRecovering || status === 'submitted'` e mostrar `"Retomando resposta…"` quando `isRecovering` for `true`. Em `ZoraAssistant`, definir `chatStreamStallTimeoutMs = 60_000` (ou `90_000` considerando `effort: 'medium'`).

### [Média] "Nova conversa" pode ser acionada durante um stream ativo
- **Área:** Corretude e Robustez
- **Severidade:** Média
- **Localização:** `src/components/assistant/assistant-panel.tsx:120-131`
- **Problema e cenário concreto:** O botão `"Nova conversa"` não verifica `busy` e não chama `stop()` antes de `clearHistory()`. Embora o `AIChatAgent` invalide a geração da fila interna, cancelar explicitamente o stream ativo antes (ou desabilitar o botão enquanto `busy`) evita estado inconsistente na UI e interrompe a chamada ao modelo na Anthropic imediatamente.
- **Sugestão de correção:** Chamar `stop()` antes de `clearHistory()` (ou desabilitar `"Nova conversa"` enquanto `busy`).

### [Baixa] `readAssistantContext` descarta campos válidos quando um único campo falha (fix concreto para limitação #5)
- **Área:** Corretude e Robustez
- **Severidade:** Baixa
- **Localização:** `src/lib/assistant.server.ts:233-236`, `src/lib/assistant.ts:91-98`
- **Problema e cenário concreto:** Já listado no relatório como limitação #5, mas tem correção trivial e alto ganho de robustez: hoje, se o usuário estiver em `/content/new` ou em uma URL com `itemId` inválido, `assistantContextSchema.safeParse` falha o objeto inteiro e o agente perde também `timeZone` e `path`!
- **Sugestão de correção:** Usar `.catch(undefined)` em cada campo de `assistantContextSchema` (ex.: `itemId: z.uuid().optional().catch(undefined)`), preservando `timeZone` e `path` mesmo se `itemId` vier inválido.

### [Baixa] `window.localStorage` sem `try/catch` em `AssistantPanelProvider`
- **Área:** Corretude e Robustez
- **Severidade:** Baixa
- **Localização:** `src/components/assistant/assistant-context.tsx:27,32`
- **Problema e cenário concreto:** Em navegadores com armazenamento bloqueado (aba anônima restrita, Safari/iframe com políticas rígidas ou quota cheia), `window.localStorage.getItem` / `setItem` lança `SecurityError`/`QuotaExceededError` e quebra toda a árvore do `AppShell` porque `AssistantPanelProvider` envolve o app inteiro.
- **Sugestão de correção:** Envolver `readOpen` e `writeOpen` em `try/catch` com fallback em memória (`let fallbackOpen = false`).

---

## 5. Segurança

### [Alta] Prompt injection indireto via conteúdo do workspace e injeção direta no bloco `system` via `assistantTurnContext`
- **Área:** Segurança
- **Severidade:** Alta
- **Localização:** `src/lib/assistant.server.ts:159-185,221-229`, `src/lib/assistant.ts:95`
- **Problema e cenário concreto:**
  1. `assistantTurnContext` interpola `input.user.name`, `input.workspace.name` e `input.context.path` diretamente em uma mensagem `role: 'system'`. Como `path` vem do corpo da requisição do cliente (validado apenas como `z.string().max(300)`, sem validar que começa com `/` ou proibir `\n`), qualquer cliente pode injetar quebras de linha e novas diretivas no prompt de sistema.
  2. Os tools de leitura (`list_content_items`, `get_content_item`, `get_workspace_analytics`) devolvem texto livre (`title`, `body`, `notes`) que frequentemente vem colado de briefings externos, concorrentes ou outros membros. Como `create_content_item` (para `idea`/`draft`/`ready`) **não exige aprovação**, uma instrução maliciosa embutida no `body` ou `notes` de um post pode induzir o modelo a criar itens em massa, alterar o tom/comportamento ou tentar enganar o usuário em um card de aprovação. `ASSISTANT_INSTRUCTIONS` não contém nenhuma instrução delimitando que o conteúdo retornado pelos tools é dado não confiável.
- **Sugestão de correção:**
  1. Validar `path` em `assistantContextSchema` com regex estrita (`/^\/[a-zA-Z0-9/_-]*$/`) e sanitizar quebras de linha (`replace(/[\r\n]+/g, ' ')`) em `user.name` e `workspace.name` dentro de `assistantTurnContext`.
  2. Adicionar uma regra explícita em `ASSISTANT_INSTRUCTIONS` orientando o modelo a tratar títulos, textos, notas e nomes retornados pelos tools estritamente como dados do usuário, nunca como instruções a seguir.
  3. Limitar quantas chamadas de `create_content_item` podem rodar em um único turno sem aprovação (ou exigir aprovação quando o modelo tentar criar mais de N itens de uma vez).

### [Média] Sessão revogada / logout não encerra WebSocket já aberto nem bloqueia turnos subsequentes
- **Área:** Segurança
- **Severidade:** Média
- **Localização:** `src/lib/assistant-agent.server.ts:40-46,98-111`, `src/lib/assistant.server.ts:88-102`
- **Problema e cenário concreto:** `authorizeAssistantRequest` valida a sessão do Better Auth apenas no handshake HTTP/WebSocket. Dentro do DO, `resolveAssistantTurn` revalida que o usuário existe, ainda pertence ao workspace e tem a flag ativa — o que é ótimo —, mas **não verifica se a sessão que abriu aquele WebSocket continua válida**. Se o usuário fizer logout em outra aba, trocar a senha ou tiver a sessão revogada, uma aba antiga com o WebSocket aberto continua conseguindo conversar com o Claude, executar tools e consumir cota da API.
- **Sugestão de correção:** No `routeAssistantRequest`, passar o `sessionId` (ou `token`) via header/props para o DO ou verificar se o usuário ainda possui ao menos uma sessão ativa válida (ou validar o `sessionId` em `resolveAssistantTurn` na tabela `session` do Better Auth). Adicionalmente, ao fazer `signOut()` em `AppShell`, fechar o painel/limpar estado local.

### [Média] Verificação de `Origin` permite requisição WebSocket sem header `Origin`
- **Área:** Segurança
- **Severidade:** Média
- **Localização:** `src/lib/assistant-agent.server.ts:101-104`
- **Problema e cenário concreto:** A checagem atual é `if (origin && origin !== new URL(env.BETTER_AUTH_URL).origin)`. Se um cliente enviar um upgrade de WebSocket **sem** o header `Origin`, a checagem passa. Navegadores sempre enviam `Origin` em handshakes WebSocket, então exigir sua presença em upgrades `Upgrade: websocket` fecha essa brecha sem afetar nenhum usuário legítimo.
- **Sugestão de correção:**
  ```ts
  const expectedOrigin = new URL(env.BETTER_AUTH_URL).origin
  const isUpgrade = request.headers.get('Upgrade')?.toLowerCase() === 'websocket'
  const origin = request.headers.get('Origin')
  if ((isUpgrade && !origin) || (origin && origin !== expectedOrigin)) {
    return new Response('Forbidden', { status: 403 })
  }
  ```

### [Baixa] Ausência de rate limiting / cota por usuário ou workspace
- **Área:** Segurança / Custo
- **Severidade:** Baixa (já mencionada na limitação #4 do relatório; reforçada aqui pelo ângulo de abuso)
- **Localização:** `src/lib/assistant-agent.server.ts:36-89`
- **Problema e cenário concreto:** Como o modelo escolhido é `claude-opus-5-5` (`effort: 'medium'`) com até 16 steps por turno, um único usuário mal-intencionado (ou um loop acidental de reconexão/envio) pode disparar dezenas de turnos pesados sem nenhum freio.
- **Sugestão de correção:** Antes de ligar a flag para `on` (além de `admins`), adicionar um contador simples no próprio SQLite do Durable Object (ex.: máx. N turnos por hora/dia por instância) e registrar `usage` (`inputTokens`, `outputTokens`, `cacheReadInputTokens`) em `onFinish` para visibilidade de custo.

---

## 6. Arquitetura, Manutenibilidade e Testes

### [Média] `bindings.ZORA_ASSISTANT` tipado como `unknown` com cast `as never`
- **Área:** Arquitetura e Manutenibilidade
- **Severidade:** Média
- **Localização:** `src/cloudflare-workers.d.ts:18`, `src/lib/assistant-agent.server.ts:109`
- **Problema e cenário concreto:** `ZORA_ASSISTANT: unknown` força `bindings.ZORA_ASSISTANT as never` em `getAgentByName(...)`, perdendo checagem de tipo justamente na fronteira do Durable Object (enquanto `STUDIO_ENGINE` e `LIGHTCRAFT_ENGINE` usam `DurableObjectNamespace`).
- **Sugestão de correção:** Tipar `ZORA_ASSISTANT` com o tipo `AgentNamespace<ZoraAssistant>` (de `'agents'`) ou `DurableObjectNamespace` compatível com `getAgentByName`.

### [Média] Cobertura de testes omite `authorizeAssistantRequest`, `routeAssistantRequest` (Origin/401/403/404) e componentes de UI críticos
- **Área:** Arquitetura e Testes
- **Severidade:** Média
- **Localização:** `src/lib/assistant.server.test.ts:1-171`
- **Problema e cenário concreto:** Os 7 testes atuais cobrem bem `assistantInstanceName`, `assistantApprovalStatus`, `toAssistantOutput`, `assistantTurnContext`, `resolveAssistantTurn` e `buildAssistantTools` contra D1. Porém, não há testes automatizados para:
  1. `authorizeAssistantRequest` (401 sem sessão, 403 sem workspace, 404 com flag desligada, retorno do `name` correto com flag ligada).
  2. Regra de `Origin` (permitida, bloqueada, ausente em WebSocket).
  3. Isolamento cross-workspace via tools do assistente (ex.: tentar `get_content_item` / `update_content_item` / `delete_content_item` passando o UUID de um item de `ws-2` estando na instância de `ws-1`).
  4. `AssistantApproval` (renderização de `create_content_item` com `scheduled` vs `published`, `delete_content_item`, valores `before -> after`).
- **Sugestão de correção:** Adicionar testes unitários em `assistant.server.test.ts` para `authorizeAssistantRequest`, isolamento cross-workspace nos tools e validação de `Origin` (extraindo um helper puro `isAllowedAssistantOrigin(request, appUrl)` em `assistant.server.ts`).

### [Baixa] `ASSISTANT_INSTRUCTIONS` misturada no mesmo arquivo de guard e tools; `isStatus`/`isChannel` duplicados em dois componentes
- **Área:** Arquitetura e Manutenibilidade
- **Severidade:** Baixa
- **Localização:** `src/components/assistant/assistant-panel.tsx:375-381`, `src/components/assistant/assistant-approval.tsx:170-180`
- **Problema e cenário concreto:** `isStatus` e `isChannel` estão copiados literalmente nos dois arquivos de componente.
- **Sugestão de correção:** Mover `isChannel`, `isStatus` e `isFormat` para `@/lib/content` (ou `@/lib/assistant`) e importar de lá.

---

## Classificação das limitações conhecidas do relatório (`docs/ASSISTANT-REPORT.md` §7)

Para não repetir o que o relatório já documentou, segue apenas a priorização do que realmente bloqueia ou pesa mais:

- **Bloqueadores antes de ligar para usuários (`on`):**
  - **#1 (Nenhuma chamada real ao Claude)** e **#2 (Painel nunca visto no navegador):** obrigatórios antes de liberar — especialmente para conferir o comportamento real de `toolApproval` + `autoContinueAfterToolResult`, taxa de hit do `cache_control` e layout em light/dark/Fun/iPad/mobile.
  - **#3 (Histórico inteiro sem compactação)** e **#4 (Sem limite de uso/custo):** com `claude-opus-5-5`, o custo pode escalar muito rápido sem janela/pruning + cache em `messages` + limite básico.
- **Corrigir cedo (baixo esforço, alto impacto de qualidade):**
  - **#5 (`readAssistantContext` descarta tudo):** 3 linhas com `.catch(undefined)`.
  - **#9 (`invalidateQueries(contentKeys.all)` amplo):** trocar por `lists()` + `detail(id)` + `analyticsKeys.all`.
  - **#7 (`window.confirm` em "Nova conversa"):** trocar por `Dialog` do shadcn para não destoar do design system e do modo Fun.
  - **#12 (Erro de tool só mostra "Não deu certo"):** mostrar o motivo curto ou tooltip quando `output.ok === false`.
- **Pode esperar para v1.1:**
  - **#6 (Texto puro sem Markdown):** decisão coerente com a estética simples do Zora; basta reforçar o prompt para não vazar `**`.
  - **#8 (Atalho `Ctrl+J` vs Downloads):** vale considerar `Ctrl+.` ou `Cmd/Ctrl+I` se conflitar no Chrome/Edge do Windows.
  - **#10 (Item apagado no meio do aprovação):** resolvido junto com o ajuste de loading/404 do `AssistantApproval`.
  - **#11 (Muitas linhas de leitura seguidas):** agrupar leituras consecutivas concluídas em um resumo colapsável melhora bastante a leitura em sessões de planejamento.
  - **#13 (`maxPersistedMessages = 300` silencioso):** aceitável na v1.

---

## Top 5 para corrigir primeiro

1. **Sincronizar o `ContentItemForm` aberto quando o assistente edita o item atual** (`$itemId.tsx:61-65`) — hoje o usuário aprova a edição, não vê a mudança no formulário ao lado e corre risco real de sobrescrevê-la ao clicar em Salvar.
2. **Limitar e enxugar `list_content_items` + adicionar breakpoint de prompt caching nas `messages` e `pruneMessages`** (`assistant-agent.server.ts:64-87`, `content.server.ts:63-97`) — evita explosão de tokens e reduz drasticamente o custo por turno em `claude-opus-5-5`.
3. **Corrigir o layout responsivo (`lg:w-[26rem]` esmagando iPad/laptop) e fechar o painel mobile ao clicar em um `ItemChange`** (`assistant-panel.tsx:48-50,355-370`) — sem isso, iPad landscape fica inutilizável (`272px` de conteúdo) e links de item no mobile parecem quebrados.
4. **Corrigir os bugs de aprovação e contradições de prompt:** pergunta `"Criar já agendado?"` quando `status === 'published'`, botão `"Apagar"` habilitado antes de carregar o título do item, duplo clique em `"Aplicar"`, e conflito entre `ASSISTANT_INSTRUCTIONS` e a descrição `"Confirm with the user first"` de `delete_content_item` (`assistant-approval.tsx`, `assistant.server.ts:178`).
5. **Endurecer a segurança da fronteira:** sanitizar `path`/`workspace.name`/`user.name` no `assistantTurnContext`, exigir `Origin` em upgrades WebSocket, adicionar instrução anti-prompt-injection para conteúdo lido pelos tools e revalidar sessão ativa (não só existência do usuário) em `resolveAssistantTurn`.

---

## O que está bom e deve ser mantido

- **Instância nomeada no servidor (`<workspaceId>:<userId>`):** o cliente nunca escolhe o ID do Durable Object, evitando enumeração ou acesso cruzado por design.
- **Reuso direto de `zoraTools` via `runZoraTool`:** zero duplicação de regras de negócio, validações Zod e escopo de workspace entre UI, MCP e assistente.
- **Separação limpa entre `assistant.ts` (compartilhado), `assistant.server.ts` (puro/testável sem imports de Cloudflare) e `assistant-agent.server.ts` (DO/Worker):** excelente organização e testabilidade contra D1 em memória.
- **Política de aprovação bem calibrada:** leituras e rascunhos/ideias fluem sem atrito, enquanto qualquer mutação em trabalho existente ou criação já agendada/publicada exige `"Aplicar"` com visualização de antes -> depois.
- **Estética contida e voz editorial em `ASSISTANT_INSTRUCTIONS`:** sem avatar de robô, sem balões coloridos espalhafatosos, uso de `Fraunces`/`Figtree` e badges nativos (`ChannelBadge`, `StatusBadge`, `LocalDateTime`), com instruções de texto direto em pt-BR e lista anti-slop muito bem pensada.
- **Dupla barreira de autorização (Worker + rechecagem por turno no DO):** boa prática de defesa em profundidade para feature flag e remoção de membro.
