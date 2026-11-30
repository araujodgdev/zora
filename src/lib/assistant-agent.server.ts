import { createAnthropic } from '@ai-sdk/anthropic'
import { AIChatAgent } from '@cloudflare/ai-chat'
import type { OnChatMessageOptions } from '@cloudflare/ai-chat'
import { getAgentByName } from 'agents'
import { convertToModelMessages, isStepCount, streamText } from 'ai'
import type { LanguageModelUsage, ModelMessage } from 'ai'
import { env as bindings } from 'cloudflare:workers'
import { createDb } from '../db/client.server'
import { isAssistantToolName } from './assistant'
import { createAuth } from './auth.server'
import {
  ASSISTANT_DAILY_TURNS,
  ASSISTANT_EFFORT,
  ASSISTANT_INSTRUCTIONS,
  ASSISTANT_MAX_STEPS,
  ASSISTANT_MODEL,
  ASSISTANT_NOTICES,
  assistantApprovalStatus,
  assistantHistoryWindow,
  assistantTurnContext,
  assistantUsageDay,
  authorizeAssistantRequest,
  buildAssistantTools,
  isAllowedAssistantOrigin,
  readAssistantContext,
  resolveAssistantTurn,
} from './assistant.server'
import { getServerEnv } from './env.server'
import { getMailer } from './mailer.server'

const CACHE = { anthropic: { cacheControl: { type: 'ephemeral' } } } as const

/**
 * The in-app assistant (see `@/lib/assistant`): a Cloudflare Agents chat
 * agent, one Durable Object per workspace and user (`assistantInstanceName`).
 * Messages are kept in the object's SQLite storage and streams resume after
 * a reconnect. Only the Worker reaches it, after `authorizeAssistantRequest`
 * (`src/server.ts`); each turn checks membership and the flag again.
 */
export class ZoraAssistant extends AIChatAgent {
  // Kept for the panel; the model sees a window of it (`assistantHistoryWindow`).
  maxPersistedMessages = 300
  // A provider that stops sending mid-answer ends the turn instead of hanging it.
  // Adaptive thinking can pause for a while between chunks, hence the margin.
  chatStreamStallTimeoutMs = 90_000

  override async onChatMessage(
    _onFinish: unknown,
    options?: OnChatMessageOptions,
  ): Promise<Response | undefined> {
    const db = createDb(bindings.DB)
    const turn = await resolveAssistantTurn(db, this.name)
    if (!turn) return new Response(ASSISTANT_NOTICES.unavailable)
    const env = getServerEnv()
    if (!env.ANTHROPIC_API_KEY) {
      console.warn('Assistant: ANTHROPIC_API_KEY is not set.')
      return new Response(ASSISTANT_NOTICES.notConfigured)
    }
    if (!this.startTurn(new Date())) return new Response(ASSISTANT_NOTICES.dailyLimit)

    const tools = buildAssistantTools({
      db,
      bucket: bindings.MEDIA,
      user: turn.user,
      workspace: turn.workspace,
      appUrl: env.BETTER_AUTH_URL,
    })
    const context = readAssistantContext(options?.body)
    const anthropic = createAnthropic({ apiKey: env.ANTHROPIC_API_KEY })
    const messages = await convertToModelMessages(assistantHistoryWindow(this.messages), {
      tools,
    })

    const result = streamText({
      model: anthropic(ASSISTANT_MODEL),
      instructions: [
        // Tools and these instructions are the same on every turn: cached.
        { role: 'system', content: ASSISTANT_INSTRUCTIONS, providerOptions: CACHE },
        { role: 'system', content: assistantTurnContext({ ...turn, context, now: new Date() }) },
      ],
      messages: withCachedHistory(messages),
      tools,
      toolApproval: ({ toolCall }) =>
        isAssistantToolName(toolCall.toolName)
          ? assistantApprovalStatus(toolCall.toolName, toolCall.input)
          : 'denied',
      stopWhen: isStepCount(ASSISTANT_MAX_STEPS),
      abortSignal: options?.abortSignal,
      providerOptions: { anthropic: { effort: ASSISTANT_EFFORT } },
      onFinish: ({ totalUsage }) => this.recordUsage(new Date(), totalUsage),
    })
    return result.toUIMessageStreamResponse()
  }

  /** Counts a turn for today; false once today's turns are used up. */
  private startTurn(now: Date): boolean {
    this.ensureUsageTable()
    const day = assistantUsageDay(now)
    const [row] = this.sql<{ turns: number }>`SELECT turns FROM assistant_usage WHERE day = ${day}`
    if ((row?.turns ?? 0) >= ASSISTANT_DAILY_TURNS) return false
    void this.sql`INSERT INTO assistant_usage (day, turns) VALUES (${day}, 1)
      ON CONFLICT(day) DO UPDATE SET turns = turns + 1`
    return true
  }

  /** Adds a turn's tokens to today's row (see the table for what is kept). */
  private recordUsage(now: Date, usage: LanguageModelUsage) {
    this.ensureUsageTable()
    const day = assistantUsageDay(now)
    const details = usage.inputTokenDetails
    void this.sql`UPDATE assistant_usage SET
      input_tokens = input_tokens + ${details.noCacheTokens ?? usage.inputTokens ?? 0},
      cache_read_tokens = cache_read_tokens + ${details.cacheReadTokens ?? 0},
      cache_write_tokens = cache_write_tokens + ${details.cacheWriteTokens ?? 0},
      output_tokens = output_tokens + ${usage.outputTokens ?? 0}
      WHERE day = ${day}`
    console.log(
      JSON.stringify({
        event: 'assistant_turn',
        instance: this.name,
        input: usage.inputTokens ?? 0,
        cacheRead: details.cacheReadTokens ?? 0,
        cacheWrite: details.cacheWriteTokens ?? 0,
        output: usage.outputTokens ?? 0,
      }),
    )
  }

  private usageTableReady = false

  /** Turns and tokens per UTC day, in the object's own SQLite storage. */
  private ensureUsageTable() {
    if (this.usageTableReady) return
    void this.sql`CREATE TABLE IF NOT EXISTS assistant_usage (
      day TEXT PRIMARY KEY,
      turns INTEGER NOT NULL DEFAULT 0,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read_tokens INTEGER NOT NULL DEFAULT 0,
      cache_write_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0
    )`
    this.usageTableReady = true
  }
}

/**
 * Marks the end of the history as a cache point: the next turn reads the
 * whole conversation so far from the cache instead of paying for it again.
 */
function withCachedHistory(messages: ModelMessage[]): ModelMessage[] {
  const last = messages.at(-1)
  if (!last) return messages
  return [
    ...messages.slice(0, -1),
    { ...last, providerOptions: { ...last.providerOptions, ...CACHE } } as ModelMessage,
  ]
}

/**
 * The Worker's door to the assistant (`src/server.ts`): checks the origin,
 * the session, the workspace and the flag, then forwards the WebSocket (or
 * the chat's HTTP helpers, such as `get-messages`) to the caller's own
 * instance. The client never chooses the instance.
 */
export async function routeAssistantRequest(request: Request): Promise<Response> {
  const env = getServerEnv()
  if (!isAllowedAssistantOrigin(request, env.BETTER_AUTH_URL)) {
    return new Response('Forbidden', { status: 403 })
  }
  const db = createDb(bindings.DB)
  const auth = createAuth(db, env, { mailer: getMailer() })
  const outcome = await authorizeAssistantRequest(auth, db, request)
  if ('response' in outcome) return outcome.response
  const stub = await getAgentByName(bindings.ZORA_ASSISTANT, outcome.name)
  return stub.fetch(request)
}
