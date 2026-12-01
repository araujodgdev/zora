import { describe, expect, it, vi } from 'vitest'
import {
  ACP_EVENT_NAME,
  authenticateAcp,
  cancelAcpTurn,
  connectAcp,
  disconnectAcp,
  getAcpStatus,
  newAcpSession,
  parseAcpEvent,
  respondAcpPermission,
  sendAcpPrompt,
  subscribeAcpEvents,
} from './desktop-acp'
import type { AcpEvent } from './desktop-acp'
import type { DesktopBridgeDeps } from './desktop-bridge'

describe('parseAcpEvent', () => {
  it('parses streaming message and thought chunks', () => {
    expect(
      parseAcpEvent({
        type: 'session_update',
        params: {
          sessionId: 's-1',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Olá!' },
          },
        },
      }),
    ).toEqual({
      type: 'session_update',
      update: { kind: 'message_chunk', text: 'Olá!' },
    })

    expect(
      parseAcpEvent({
        type: 'session_update',
        params: {
          update: {
            sessionUpdate: 'agent_thought_chunk',
            content: { type: 'text', text: 'Verificando calendário…' },
          },
        },
      }),
    ).toEqual({
      type: 'session_update',
      update: { kind: 'thought_chunk', text: 'Verificando calendário…' },
    })
  })

  it('parses tool calls and tool call updates', () => {
    expect(
      parseAcpEvent({
        type: 'session_update',
        params: {
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'tc-1',
            title: 'Listar conteúdos',
            status: 'in_progress',
          },
        },
      }),
    ).toEqual({
      type: 'session_update',
      update: {
        kind: 'tool_call',
        toolCallId: 'tc-1',
        title: 'Listar conteúdos',
        status: 'in_progress',
      },
    })

    expect(
      parseAcpEvent({
        type: 'session_update',
        params: {
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'tc-1',
            status: 'completed',
          },
        },
      }),
    ).toEqual({
      type: 'session_update',
      update: {
        kind: 'tool_call_update',
        toolCallId: 'tc-1',
        title: undefined,
        status: 'completed',
      },
    })
  })

  it('parses permission requests, turn lifecycle, and exit events', () => {
    expect(
      parseAcpEvent({
        type: 'permission_request',
        requestId: 42,
        params: {
          toolCall: { title: 'Executar comando git status' },
          options: [
            { optionId: 'allow-once', name: 'Permitir', kind: 'allow_once' },
            { optionId: 'reject-once', name: 'Recusar', kind: 'reject_once' },
          ],
        },
      }),
    ).toEqual({
      type: 'permission_request',
      request: {
        requestId: 42,
        title: 'Executar comando git status',
        description: undefined,
        options: [
          { optionId: 'allow-once', name: 'Permitir', kind: 'allow_once' },
          { optionId: 'reject-once', name: 'Recusar', kind: 'reject_once' },
        ],
      },
    })

    expect(parseAcpEvent({ type: 'turn_complete', stopReason: 'end_turn' })).toEqual({
      type: 'turn_complete',
      stopReason: 'end_turn',
    })

    expect(
      parseAcpEvent({ type: 'turn_error', code: -32000, message: 'Authentication required' }),
    ).toEqual({
      type: 'turn_error',
      code: -32000,
      message: 'Authentication required',
    })

    expect(parseAcpEvent({ type: 'exited', exitCode: 0 })).toEqual({
      type: 'exited',
      exitCode: 0,
    })
  })

  it('ignores malformed or unknown events', () => {
    for (const invalid of [null, undefined, 'x', {}, { type: 'unknown' }, { type: 'session_update' }]) {
      expect(parseAcpEvent(invalid)).toBeNull()
    }
  })
})

describe('ACP IPC wrappers', () => {
  it('rejects cleanly outside Zora Desktop', async () => {
    const invoke = vi.fn()
    const deps: DesktopBridgeDeps = { isDesktop: () => false, invoke }

    await expect(getAcpStatus(deps)).rejects.toThrow('Zora Desktop is not available')
    await expect(connectAcp(deps)).rejects.toThrow('Zora Desktop is not available')
    await expect(authenticateAcp('oauth-personal', deps)).rejects.toThrow(
      'Zora Desktop is not available',
    )
    await expect(newAcpSession(deps)).rejects.toThrow('Zora Desktop is not available')
    await expect(sendAcpPrompt('oi', deps)).rejects.toThrow('Zora Desktop is not available')
    await expect(cancelAcpTurn(deps)).rejects.toThrow('Zora Desktop is not available')
    await expect(respondAcpPermission(1, 'allow', deps)).rejects.toThrow(
      'Zora Desktop is not available',
    )
    await expect(disconnectAcp(deps)).rejects.toThrow('Zora Desktop is not available')
    expect(invoke).not.toHaveBeenCalled()
  })

  it('forwards exact Tauri command names and arguments', async () => {
    const invoke = vi.fn(async () => ({ ok: true }))
    const deps: DesktopBridgeDeps = {
      isDesktop: () => true,
      invoke: invoke as DesktopBridgeDeps['invoke'],
    }

    await getAcpStatus(deps)
    await connectAcp(deps)
    await authenticateAcp('oauth-personal', deps)
    await newAcpSession(deps)
    await sendAcpPrompt('Crie um post', deps)
    await cancelAcpTurn(deps)
    await respondAcpPermission(9, 'allow-once', deps)
    await disconnectAcp(deps)

    expect(invoke.mock.calls).toEqual([
      ['acp_status', undefined],
      ['acp_connect', undefined],
      ['acp_authenticate', { methodId: 'oauth-personal' }],
      ['acp_new_session', undefined],
      ['acp_prompt', { text: 'Crie um post' }],
      ['acp_cancel', undefined],
      ['acp_respond_permission', { requestId: 9, optionId: 'allow-once' }],
      ['acp_disconnect', undefined],
    ])
  })
})

describe('subscribeAcpEvents', () => {
  it('forwards parsed events and unsubscribes cleanly', async () => {
    const callbacks: Array<(event: { payload: unknown }) => void> = []
    const unlisten = vi.fn()
    const listen = vi.fn(async (eventName: string, cb: (event: { payload: unknown }) => void) => {
      expect(eventName).toBe(ACP_EVENT_NAME)
      callbacks.push(cb)
      return unlisten
    })

    const received: Array<AcpEvent> = []
    const unsubscribe = subscribeAcpEvents((event) => received.push(event), {
      isDesktop: () => true,
      listen: listen as DesktopBridgeDeps['listen'],
    })

    await Promise.resolve()
    callbacks[0]!({ payload: { type: 'turn_complete', stopReason: 'end_turn' } })
    callbacks[0]!({ payload: { type: 'unknown' } })

    expect(received).toEqual([{ type: 'turn_complete', stopReason: 'end_turn' }])
    unsubscribe()
    expect(unlisten).toHaveBeenCalledTimes(1)
  })
})
