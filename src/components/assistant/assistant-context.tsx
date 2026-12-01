import { useHydrated } from '@tanstack/react-router'
import { createContext, useCallback, useContext, useEffect, useMemo, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { isZoraDesktop } from '@/lib/desktop-bridge'
import { useFeatureFlag } from '@/lib/feature-flags.queries'

type AssistantPanelState = {
  /** The assistant panel is available (cloud `assistant` flag or Zora Desktop ACP). */
  enabled: boolean
  /** The cloud `assistant` feature flag is on for the signed-in user. */
  cloudEnabled: boolean
  /** Running inside Zora Desktop where local Antigravity (ACP) is available. */
  desktop: boolean
  open: boolean
  setOpen: (open: boolean) => void
  toggle: () => void
}

const AssistantPanelContext = createContext<AssistantPanelState | null>(null)

const STORAGE_KEY = 'zora_assistant_open'
const CHANGE_EVENT = 'zora-assistant-open'

// The open state lives in localStorage (one store for every tab component).
function subscribe(onChange: () => void) {
  window.addEventListener(CHANGE_EVENT, onChange)
  window.addEventListener('storage', onChange)
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange)
    window.removeEventListener('storage', onChange)
  }
}
// Where storage is blocked (strict private modes, sandboxed frames), the
// state lives in memory for the page's life instead of breaking the shell.
let openInMemory = false

function readOpen(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === '1'
  } catch {
    return openInMemory
  }
}
// The server never knows: the panel starts closed in the server's markup.
const readOpenOnServer = () => false

export function setAssistantPanelOpen(open: boolean) {
  openInMemory = open
  try {
    window.localStorage.setItem(STORAGE_KEY, open ? '1' : '0')
  } catch {
    // Kept in memory only.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT))
}

/**
 * Whether the assistant panel is open. It stays open across pages and reloads
 * (localStorage, read after hydration so the server's markup never differs)
 * and toggles with Ctrl/Cmd+J.
 */
export function AssistantPanelProvider({ children }: { children: ReactNode }) {
  const cloudEnabled = useFeatureFlag('assistant')
  const hydrated = useHydrated()
  const desktop = hydrated && isZoraDesktop()
  const enabled = cloudEnabled || desktop
  const open = useSyncExternalStore(subscribe, readOpen, readOpenOnServer)
  const setOpen = useCallback((next: boolean) => setAssistantPanelOpen(next), [])
  const toggle = useCallback(() => setAssistantPanelOpen(!readOpen()), [])

  useEffect(() => {
    if (!enabled) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() === 'j' && (event.metaKey || event.ctrlKey) && !event.altKey) {
        event.preventDefault()
        toggle()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [enabled, toggle])

  const value = useMemo(
    () => ({ enabled, cloudEnabled, desktop, open: enabled && open, setOpen, toggle }),
    [enabled, cloudEnabled, desktop, open, setOpen, toggle],
  )
  return <AssistantPanelContext.Provider value={value}>{children}</AssistantPanelContext.Provider>
}

export function useAssistantPanel(): AssistantPanelState {
  const value = useContext(AssistantPanelContext)
  if (!value) throw new Error('useAssistantPanel must be used inside AssistantPanelProvider.')
  return value
}
