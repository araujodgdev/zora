import { invoke as tauriInvoke } from '@tauri-apps/api/core'
import { listen as tauriListen } from '@tauri-apps/api/event'
import type { UnlistenFn } from '@tauri-apps/api/event'
import { isZoraDesktop } from './desktop-bridge'
import type { DesktopBridgeDeps } from './desktop-bridge'

/**
 * Client-safe, SSR-safe bridge for talking to the local `agy acp` subprocess
 * managed by Zora Desktop (Tauri v2).
 */

export const ACP_EVENT_NAME = 'zora-desktop:acp-event'

export const AGY_INSTALL_URL = 'https://antigravity.google/docs/install?tab=cli'

export type AcpAuthMethod = {
  id: string
  name: string
  description?: string | null
}

export type AcpAgentInfo = {
  name: string
  version?: string | null
}

export type AcpStatus = {
  installed: boolean
  binaryPath: string | null
  running: boolean
  sessionId: string | null
  agentInfo: AcpAgentInfo | null
  authMethods: Array<AcpAuthMethod>
}

export type AcpConnectStatus = 'not_installed' | 'auth_required' | 'ready'

export type AcpConnectResult = {
  status: AcpConnectStatus
  binaryPath: string | null
  sessionId: string | null
  agentInfo: AcpAgentInfo | null
  authMethods: Array<AcpAuthMethod>
  configOptions: Array<Record<string, unknown>>
}

export type AcpPermissionOption = {
  optionId: string
  name: string
  kind?: string
}

export type AcpPermissionRequest = {
  requestId: string | number
  title: string
  description?: string
  options: Array<AcpPermissionOption>
}

export type AcpSessionUpdate =
  | { kind: 'message_chunk'; text: string }
  | { kind: 'thought_chunk'; text: string }
  | { kind: 'tool_call'; toolCallId: string; title: string; status: string }
  | { kind: 'tool_call_update'; toolCallId: string; title?: string; status?: string }

export type AcpEvent =
  | { type: 'session_update'; update: AcpSessionUpdate }
  | { type: 'permission_request'; request: AcpPermissionRequest }
  | { type: 'turn_complete'; stopReason: string }
  | { type: 'turn_error'; code: number; message: string }
  | { type: 'exited'; exitCode: number | null }

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readChunkText(update: Record<string, unknown>): string | null {
  const { content } = update
  if (typeof content === 'string') return content
  if (isPlainRecord(content) && typeof content.text === 'string') {
    return content.text
  }
  if (Array.isArray(content)) {
    const parts = content
      .map((item) => (isPlainRecord(item) && typeof item.text === 'string' ? item.text : ''))
      .filter((text) => text.length > 0)
    if (parts.length > 0) return parts.join('')
  }
  return null
}

function parseSessionUpdate(params: unknown): AcpSessionUpdate | null {
  if (!isPlainRecord(params)) return null
  const update = isPlainRecord(params.update) ? params.update : params
  const kind = update.sessionUpdate
  if (typeof kind !== 'string') return null

  if (kind === 'agent_message_chunk') {
    const text = readChunkText(update)
    return text !== null ? { kind: 'message_chunk', text } : null
  }
  if (kind === 'agent_thought_chunk') {
    const text = readChunkText(update)
    return text !== null ? { kind: 'thought_chunk', text } : null
  }
  if (kind === 'tool_call') {
    const toolCallId =
      typeof update.toolCallId === 'string' && update.toolCallId.length > 0
        ? update.toolCallId
        : null
    if (!toolCallId) return null
    const title = typeof update.title === 'string' && update.title.length > 0 ? update.title : 'Ferramenta'
    const status = typeof update.status === 'string' ? update.status : 'in_progress'
    return { kind: 'tool_call', toolCallId, title, status }
  }
  if (kind === 'tool_call_update') {
    const toolCallId =
      typeof update.toolCallId === 'string' && update.toolCallId.length > 0
        ? update.toolCallId
        : null
    if (!toolCallId) return null
    return {
      kind: 'tool_call_update',
      toolCallId,
      title: typeof update.title === 'string' && update.title.length > 0 ? update.title : undefined,
      status: typeof update.status === 'string' ? update.status : undefined,
    }
  }
  return null
}

function parsePermissionRequest(
  requestId: unknown,
  params: unknown,
): AcpPermissionRequest | null {
  if (typeof requestId !== 'string' && typeof requestId !== 'number') return null
  if (!isPlainRecord(params)) return null

  const toolCall = isPlainRecord(params.toolCall) ? params.toolCall : null
  const title =
    (toolCall && typeof toolCall.title === 'string' && toolCall.title) ||
    (typeof params.title === 'string' && params.title) ||
    'Permissão solicitada pelo Antigravity'
  const description =
    toolCall && typeof toolCall.rawInput === 'string' ? toolCall.rawInput : undefined

  const rawOptions = Array.isArray(params.options) ? params.options : []
  const options: Array<AcpPermissionOption> = []
  for (const item of rawOptions) {
    if (!isPlainRecord(item)) continue
    if (typeof item.optionId !== 'string' || typeof item.name !== 'string') continue
    options.push({
      optionId: item.optionId,
      name: item.name,
      kind: typeof item.kind === 'string' ? item.kind : undefined,
    })
  }

  return { requestId, title, description, options }
}

/** Parses an incoming `zora-desktop:acp-event` payload from the Tauri host. */
export function parseAcpEvent(raw: unknown): AcpEvent | null {
  if (!isPlainRecord(raw) || typeof raw.type !== 'string') return null

  switch (raw.type) {
    case 'session_update': {
      const update = parseSessionUpdate(raw.params)
      return update ? { type: 'session_update', update } : null
    }
    case 'permission_request': {
      const request = parsePermissionRequest(raw.requestId, raw.params)
      return request ? { type: 'permission_request', request } : null
    }
    case 'turn_complete': {
      const stopReason = typeof raw.stopReason === 'string' ? raw.stopReason : 'end_turn'
      return { type: 'turn_complete', stopReason }
    }
    case 'turn_error': {
      const code = typeof raw.code === 'number' ? raw.code : -1
      const message =
        typeof raw.message === 'string' && raw.message.length > 0
          ? raw.message
          : 'Erro ao executar o turno no Antigravity.'
      return { type: 'turn_error', code, message }
    }
    case 'exited': {
      const exitCode =
        raw.exitCode === null || (typeof raw.exitCode === 'number' && Number.isInteger(raw.exitCode))
          ? raw.exitCode
          : null
      return { type: 'exited', exitCode }
    }
    default:
      return null
  }
}

function invokeAcp<T>(
  cmd: string,
  args?: Record<string, unknown>,
  deps?: DesktopBridgeDeps,
): Promise<T> {
  const checkDesktop = deps?.isDesktop ?? isZoraDesktop
  if (!checkDesktop()) {
    return Promise.reject(new Error('Zora Desktop is not available in this environment'))
  }
  const invokeFn = deps?.invoke ?? tauriInvoke
  return invokeFn<T>(cmd, args)
}

export function getAcpStatus(deps?: DesktopBridgeDeps): Promise<AcpStatus> {
  return invokeAcp<AcpStatus>('acp_status', undefined, deps)
}

export function connectAcp(deps?: DesktopBridgeDeps): Promise<AcpConnectResult> {
  return invokeAcp<AcpConnectResult>('acp_connect', undefined, deps)
}

export function authenticateAcp(
  methodId: string,
  deps?: DesktopBridgeDeps,
): Promise<AcpConnectResult> {
  return invokeAcp<AcpConnectResult>('acp_authenticate', { methodId }, deps)
}

export function newAcpSession(deps?: DesktopBridgeDeps): Promise<AcpConnectResult> {
  return invokeAcp<AcpConnectResult>('acp_new_session', undefined, deps)
}

export function sendAcpPrompt(text: string, deps?: DesktopBridgeDeps): Promise<void> {
  return invokeAcp<void>('acp_prompt', { text }, deps)
}

export function cancelAcpTurn(deps?: DesktopBridgeDeps): Promise<void> {
  return invokeAcp<void>('acp_cancel', undefined, deps)
}

export function respondAcpPermission(
  requestId: string | number,
  optionId: string | null,
  deps?: DesktopBridgeDeps,
): Promise<void> {
  return invokeAcp<void>('acp_respond_permission', { requestId, optionId }, deps)
}

export function disconnectAcp(deps?: DesktopBridgeDeps): Promise<void> {
  return invokeAcp<void>('acp_disconnect', undefined, deps)
}

/**
 * Subscribes to live `zora-desktop:acp-event` notifications from Zora Desktop.
 * Returns a synchronous cleanup function safe to return from `useEffect`.
 */
export function subscribeAcpEvents(
  listener: (event: AcpEvent) => void,
  deps?: DesktopBridgeDeps,
): () => void {
  const checkDesktop = deps?.isDesktop ?? isZoraDesktop
  if (!checkDesktop()) return () => {}

  const listenFn = deps?.listen ?? tauriListen
  let disposed = false
  let unlisten: UnlistenFn | null = null

  void listenFn<unknown>(ACP_EVENT_NAME, (tauriEvent) => {
    if (disposed) return
    const parsed = parseAcpEvent(tauriEvent.payload)
    if (parsed) listener(parsed)
  })
    .then((fn) => {
      if (disposed) {
        fn()
      } else {
        unlisten = fn
      }
    })
    .catch(() => {
      // Ignore subscription failures if the desktop bridge is unavailable.
    })

  return () => {
    disposed = true
    if (unlisten) {
      unlisten()
      unlisten = null
    }
  }
}
