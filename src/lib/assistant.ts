/**
 * The in-app assistant (feature flag `assistant`): the shared, client-safe
 * part. The agent itself is `ZoraAssistant` (`assistant-agent.server.ts`), a
 * Cloudflare Agents `AIChatAgent` (one Durable Object per workspace and
 * user); the panel is `@/components/assistant/assistant-panel`.
 */
import { z } from 'zod'

/** Durable Object class name (wrangler.jsonc) and `useAgent`'s `agent`. */
export const ASSISTANT_AGENT = 'ZoraAssistant'

/**
 * Where the panel connects (`useAgent({ basePath })`). The Worker routes it
 * to the caller's own instance after checking the session (`src/server.ts`),
 * so the client never names an instance.
 */
export const ASSISTANT_BASE_PATH = 'assistant/chat'

/**
 * The tools the assistant has (a subset of the MCP server's `zoraTools`). Who
 * is asking and where is already in each turn's instructions, so there is no
 * `get_current_user`.
 */
export const ASSISTANT_TOOLS = [
  'list_team_members',
  'list_content_items',
  'get_content_item',
  'get_workspace_analytics',
  'get_item_analytics',
  'create_content_item',
  'update_content_item',
  'reschedule_content_item',
  'change_content_item_status',
  'delete_content_item',
] as const

export type AssistantToolName = (typeof ASSISTANT_TOOLS)[number]

/** Tools that change content: the panel refreshes cached content after them. */
export const ASSISTANT_WRITE_TOOLS: ReadonlySet<string> = new Set<AssistantToolName>([
  'create_content_item',
  'update_content_item',
  'reschedule_content_item',
  'change_content_item_status',
  'delete_content_item',
])

/**
 * Tools that always wait for the person's "Aplicar": they change or remove
 * work that already exists. Creating an item runs at once, unless it is
 * created already scheduled or published (see `createNeedsApproval`).
 */
export const ASSISTANT_APPROVAL_TOOLS: ReadonlySet<string> = new Set<AssistantToolName>([
  'update_content_item',
  'reschedule_content_item',
  'change_content_item_status',
  'delete_content_item',
])

/**
 * A new item that is `scheduled` goes out on its own at `scheduledAt` (on a
 * connected channel), and a `published` one claims it went out: both are
 * shown for approval first.
 */
export function createNeedsApproval(input: unknown): boolean {
  if (typeof input !== 'object' || input === null) return false
  const status = (input as { status?: unknown }).status
  return status === 'scheduled' || status === 'published'
}

/** pt-BR line for a tool call in the transcript: while running, and done. */
export const ASSISTANT_TOOL_LABELS: Record<AssistantToolName, { running: string; done: string }> = {
  list_team_members: { running: 'Consultando a equipe', done: 'Consultou a equipe' },
  list_content_items: { running: 'Consultando os conteúdos', done: 'Consultou os conteúdos' },
  get_content_item: { running: 'Lendo o conteúdo', done: 'Leu o conteúdo' },
  get_workspace_analytics: { running: 'Lendo as métricas', done: 'Leu as métricas' },
  get_item_analytics: { running: 'Lendo as métricas do post', done: 'Leu as métricas do post' },
  create_content_item: { running: 'Criando o conteúdo', done: 'Criou' },
  update_content_item: { running: 'Alterando o conteúdo', done: 'Alterou' },
  reschedule_content_item: { running: 'Mudando a data', done: 'Mudou a data' },
  change_content_item_status: { running: 'Mudando o status', done: 'Mudou o status' },
  delete_content_item: { running: 'Apagando o conteúdo', done: 'Apagou o conteúdo' },
}

export function isAssistantToolName(name: string): name is AssistantToolName {
  return (ASSISTANT_TOOLS as ReadonlyArray<string>).includes(name)
}

/**
 * What the panel tells the agent about where the person is, sent with every
 * message (`useAgentChat({ body })`, read as `options.body`). It ends up in
 * the instructions, so each field is strict, and a bad field is dropped alone
 * (the others are kept).
 */
export const assistantContextSchema = z.object({
  /** IANA time zone of the browser, e.g. `America/Sao_Paulo`. */
  timeZone: z
    .string()
    .regex(/^[A-Za-z0-9_+-]+(\/[A-Za-z0-9_+-]+)*$/)
    .max(64)
    .optional()
    .catch(undefined),
  /** The app path being viewed, e.g. `/calendar` (no query, no spaces). */
  path: z
    .string()
    .regex(/^\/[A-Za-z0-9/_.-]*$/)
    .max(200)
    .optional()
    .catch(undefined),
  /** The content item open on screen, if any. */
  itemId: z.uuid().optional().catch(undefined),
})

export type AssistantContext = z.infer<typeof assistantContextSchema>

/**
 * What a tool returns to the agent and the panel: the MCP tool's JSON, or
 * the rule it broke (in English, for the model; the model explains it).
 */
export type AssistantToolOutput = { ok: true; data: unknown } | { ok: false; error: string }

/** The fields of an item the panel shows (from a tool's JSON output). */
export type AssistantItemSummary = {
  id: string
  title: string
  channel: string
  status: string
  scheduledAt: string | null
}

/** Reads an item summary from a tool output's data, if it is one. */
export function readItemSummary(data: unknown): AssistantItemSummary | null {
  if (typeof data !== 'object' || data === null) return null
  const record = data as Record<string, unknown>
  if (
    typeof record.id !== 'string' ||
    typeof record.title !== 'string' ||
    typeof record.channel !== 'string' ||
    typeof record.status !== 'string'
  ) {
    return null
  }
  return {
    id: record.id,
    title: record.title,
    channel: record.channel,
    status: record.status,
    scheduledAt: typeof record.scheduledAt === 'string' ? record.scheduledAt : null,
  }
}
