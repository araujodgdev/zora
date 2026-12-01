import { getRouteApi } from '@tanstack/react-router'
import { Loader2, X } from 'lucide-react'
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react'
import type { PointerEvent } from 'react'
import { Button } from '@/components/ui/button'
import { useMediaQuery } from '@/hooks/use-media-query'
import { useUiMode } from '@/lib/ui-mode'
import { cn } from '@/lib/utils'
import { AssistantCat } from './assistant-cat'
import { useAssistantPanel } from './assistant-context'

// Chat runtime (@cloudflare/ai-chat, agents, partysocket, ai) loads only when
// the user opens the panel, keeping the main `_app` bundle light.
const AssistantChat = lazy(() => import('./assistant-chat'))
const AcpAssistantChat = lazy(() => import('./acp-assistant-chat'))

type AssistantEngine = 'acp' | 'cloud'
const ENGINE_STORAGE_KEY = 'zora_assistant_engine'

function loadPreferredEngine(): AssistantEngine {
  try {
    return window.localStorage.getItem(ENGINE_STORAGE_KEY) === 'cloud' ? 'cloud' : 'acp'
  } catch {
    return 'acp'
  }
}

function savePreferredEngine(engine: AssistantEngine) {
  try {
    window.localStorage.setItem(ENGINE_STORAGE_KEY, engine)
  } catch {
    // Ignore storage errors.
  }
}

const appRoute = getRouteApi('/_app')

/** Below `md` (phones) the assistant opens full screen; from `md` it floats, drags and resizes. */
const FLOATING_QUERY = '(min-width: 48rem)'

type WindowRect = { x: number; y: number; width: number; height: number }
type ResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

const RECT_STORAGE_KEY = 'zora_assistant_rect'
const VIEWPORT_MARGIN = 16
const DEFAULT_WIDTH = 400
const DEFAULT_HEIGHT = 600
const MIN_WIDTH = 340
const MAX_WIDTH = 720
const MIN_HEIGHT = 400
const MAX_HEIGHT = 860

function defaultWindowRect(): WindowRect {
  const vw = window.innerWidth
  const vh = window.innerHeight
  const width = Math.min(DEFAULT_WIDTH, vw - VIEWPORT_MARGIN * 2)
  const height = Math.min(DEFAULT_HEIGHT, vh - VIEWPORT_MARGIN * 2)
  return {
    x: Math.max(VIEWPORT_MARGIN, vw - width - 20),
    y: Math.max(VIEWPORT_MARGIN, vh - height - 20),
    width,
    height,
  }
}

function clampWindowRect(rect: WindowRect): WindowRect {
  const vw = window.innerWidth
  const vh = window.innerHeight
  const maxW = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, vw - VIEWPORT_MARGIN * 2))
  const maxH = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, vh - VIEWPORT_MARGIN * 2))
  const width = Math.round(Math.min(Math.max(rect.width, MIN_WIDTH), maxW))
  const height = Math.round(Math.min(Math.max(rect.height, MIN_HEIGHT), maxH))
  const x = Math.round(Math.min(Math.max(rect.x, VIEWPORT_MARGIN), vw - width - VIEWPORT_MARGIN))
  const y = Math.round(Math.min(Math.max(rect.y, VIEWPORT_MARGIN), vh - height - VIEWPORT_MARGIN))
  return { x, y, width, height }
}

function loadWindowRect(): WindowRect {
  try {
    const raw = window.localStorage.getItem(RECT_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<WindowRect>
      if (
        typeof parsed.x === 'number' &&
        typeof parsed.y === 'number' &&
        typeof parsed.width === 'number' &&
        typeof parsed.height === 'number'
      ) {
        return clampWindowRect(parsed as WindowRect)
      }
    }
  } catch {
    // Fall back to bottom-right default.
  }
  return defaultWindowRect()
}

function saveWindowRect(rect: WindowRect) {
  try {
    window.localStorage.setItem(RECT_STORAGE_KEY, JSON.stringify(rect))
  } catch {
    // Storage blocked: keep in state only.
  }
}

const RESIZE_HANDLES: ReadonlyArray<{ dir: ResizeDir; className: string }> = [
  { dir: 'n', className: 'inset-x-3 top-0 h-1.5 cursor-ns-resize' },
  { dir: 's', className: 'inset-x-3 bottom-0 h-1.5 cursor-ns-resize' },
  { dir: 'w', className: 'inset-y-3 left-0 w-1.5 cursor-ew-resize' },
  { dir: 'e', className: 'inset-y-3 right-0 w-1.5 cursor-ew-resize' },
  { dir: 'nw', className: 'top-0 left-0 size-3.5 cursor-nwse-resize' },
  { dir: 'ne', className: 'top-0 right-0 size-3.5 cursor-nesw-resize' },
  { dir: 'sw', className: 'bottom-0 left-0 size-3.5 cursor-nesw-resize' },
  { dir: 'se', className: 'bottom-0 right-0 size-3.5 cursor-nwse-resize' },
]

/**
 * The assistant (feature flag `assistant`): a sleeping claymation cat in the
 * bottom-right corner that opens a draggable, resizable floating chat window
 * (full screen on phones). When open, the launcher hides and the window takes
 * its place. The chat runtime and socket load/connect only while the window is
 * open. Keyed by workspace: switching workspaces opens that workspace's
 * conversation.
 */
export function AssistantPanel() {
  const { enabled, cloudEnabled, desktop, open, setOpen } = useAssistantPanel()
  const { workspace } = appRoute.useRouteContext()
  const fullScreen = !useMediaQuery(FLOATING_QUERY, true)
  const fun = useUiMode() === 'fun'
  const panelRef = useRef<HTMLElement>(null)
  const [preferredEngine, setPreferredEngine] = useState<AssistantEngine>(() =>
    typeof window !== 'undefined' ? loadPreferredEngine() : 'acp',
  )
  const activeEngine: AssistantEngine = desktop
    ? cloudEnabled
      ? preferredEngine
      : 'acp'
    : 'cloud'

  const toggleEngine = useCallback(() => {
    setPreferredEngine((current) => {
      const next: AssistantEngine = current === 'acp' ? 'cloud' : 'acp'
      savePreferredEngine(next)
      return next
    })
  }, [])

  const [rect, setRect] = useState<WindowRect | null>(() =>
    typeof window !== 'undefined' ? loadWindowRect() : null,
  )
  const rectRef = useRef<WindowRect | null>(null)
  useEffect(() => {
    rectRef.current = rect
  }, [rect])

  // Keep the floating window inside the viewport if the browser window resizes.
  useEffect(() => {
    if (!open || fullScreen) return
    const onResize = () => {
      setRect((current) => clampWindowRect(current ?? loadWindowRect()))
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [open, fullScreen])

  // Full screen it is a modal: the page behind must not scroll.
  useEffect(() => {
    if (!open || !fullScreen) return
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previous
    }
  }, [open, fullScreen])

  const startDrag = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      if (fullScreen || event.button !== 0) return
      if ((event.target as HTMLElement).closest('button, a, input, textarea')) return
      const startRect = rectRef.current ?? loadWindowRect()
      const startX = event.clientX
      const startY = event.clientY
      const target = event.currentTarget
      target.setPointerCapture(event.pointerId)

      const onMove = (move: globalThis.PointerEvent) => {
        const next = clampWindowRect({
          ...startRect,
          x: startRect.x + (move.clientX - startX),
          y: startRect.y + (move.clientY - startY),
        })
        setRect(next)
      }
      const onUp = () => {
        target.removeEventListener('pointermove', onMove)
        target.removeEventListener('pointerup', onUp)
        target.removeEventListener('pointercancel', onUp)
        if (rectRef.current) saveWindowRect(rectRef.current)
      }
      target.addEventListener('pointermove', onMove)
      target.addEventListener('pointerup', onUp)
      target.addEventListener('pointercancel', onUp)
    },
    [fullScreen],
  )

  const resetRect = useCallback(() => {
    if (fullScreen) return
    const next = defaultWindowRect()
    setRect(next)
    saveWindowRect(next)
  }, [fullScreen])

  const startResize = useCallback(
    (dir: ResizeDir) => (event: PointerEvent<HTMLDivElement>) => {
      if (fullScreen || event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()
      const startRect = rectRef.current ?? loadWindowRect()
      const startX = event.clientX
      const startY = event.clientY
      const vw = window.innerWidth
      const vh = window.innerHeight
      const maxW = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, vw - VIEWPORT_MARGIN * 2))
      const maxH = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, vh - VIEWPORT_MARGIN * 2))
      const target = event.currentTarget
      target.setPointerCapture(event.pointerId)

      const onMove = (move: globalThis.PointerEvent) => {
        const dx = move.clientX - startX
        const dy = move.clientY - startY
        let { x, y, width, height } = startRect

        if (dir.includes('e')) {
          const rightMax = Math.min(maxW, vw - VIEWPORT_MARGIN - startRect.x)
          width = Math.min(Math.max(startRect.width + dx, MIN_WIDTH), rightMax)
        }
        if (dir.includes('s')) {
          const bottomMax = Math.min(maxH, vh - VIEWPORT_MARGIN - startRect.y)
          height = Math.min(Math.max(startRect.height + dy, MIN_HEIGHT), bottomMax)
        }
        if (dir.includes('w')) {
          const right = startRect.x + startRect.width
          const leftMax = Math.min(maxW, right - VIEWPORT_MARGIN)
          width = Math.min(Math.max(startRect.width - dx, MIN_WIDTH), leftMax)
          x = right - width
        }
        if (dir.includes('n')) {
          const bottom = startRect.y + startRect.height
          const topMax = Math.min(maxH, bottom - VIEWPORT_MARGIN)
          height = Math.min(Math.max(startRect.height - dy, MIN_HEIGHT), topMax)
          y = bottom - height
        }

        setRect({
          x: Math.round(x),
          y: Math.round(y),
          width: Math.round(width),
          height: Math.round(height),
        })
      }
      const onUp = () => {
        target.removeEventListener('pointermove', onMove)
        target.removeEventListener('pointerup', onUp)
        target.removeEventListener('pointercancel', onUp)
        if (rectRef.current) saveWindowRect(rectRef.current)
      }
      target.addEventListener('pointermove', onMove)
      target.addEventListener('pointerup', onUp)
      target.addEventListener('pointercancel', onUp)
    },
    [fullScreen],
  )

  if (!enabled) return null

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Abrir assistente"
        title="Assistente (Ctrl+J)"
        className="zora-cat-launcher focus-visible:ring-ring/60 fixed right-[max(1rem,env(safe-area-inset-right))] bottom-[max(1rem,env(safe-area-inset-bottom))] z-40 flex items-center justify-center rounded-2xl p-1 outline-none transition-transform active:scale-95 focus-visible:ring-3 md:right-5 md:bottom-4"
      >
        <span className="zora-cat-squish block drop-shadow-[0_6px_14px_rgb(0_0_0/0.35)]">
          <AssistantCat mood="sleeping" className="h-12" />
        </span>
      </button>
    )
  }

  return (
    <aside
      ref={panelRef}
      aria-label="Assistente"
      role="dialog"
      aria-modal={fullScreen ? true : undefined}
      style={
        !fullScreen && rect
          ? { left: rect.x, top: rect.y, width: rect.width, height: rect.height }
          : undefined
      }
      onKeyDown={(event) => {
        // Escape inside the panel closes it (not from a dialog it opened: those
        // are portalled, outside the panel's DOM, and close themselves).
        if (
          event.key === 'Escape' &&
          panelRef.current?.contains(event.target as Node) &&
          !event.defaultPrevented
        ) {
          setOpen(false)
        }
      }}
      className={cn(
        'bg-card fixed inset-0 z-50 flex flex-col overflow-hidden',
        'pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]',
        !fullScreen && 'inset-auto rounded-2xl p-0',
        !fullScreen && !rect && 'right-5 bottom-5 h-[min(37.5rem,calc(100svh-2.5rem))] w-[25rem]',
        !fullScreen &&
          (fun
            ? 'clay-panel'
            : 'border-border/80 border shadow-[0_24px_64px_-16px_rgb(0_0_0/0.48)]'),
      )}
    >
      {!fullScreen
        ? RESIZE_HANDLES.map(({ dir, className }) => (
            <div
              key={dir}
              aria-hidden="true"
              onPointerDown={startResize(dir)}
              className={cn('absolute z-20 touch-none select-none', className)}
            />
          ))
        : null}
      <Suspense fallback={<AssistantChatFallback onClose={() => setOpen(false)} />}>
        {activeEngine === 'acp' ? (
          <AcpAssistantChat
            key={`acp-${workspace.id}`}
            workspaceName={workspace.name}
            fullScreen={fullScreen}
            onDragHeader={startDrag}
            onResetRect={resetRect}
            onClose={() => setOpen(false)}
            engineSwitcher={
              cloudEnabled ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={toggleEngine}
                  title="Alternar para Zora Cloud"
                >
                  Cloud
                </Button>
              ) : undefined
            }
          />
        ) : (
          <AssistantChat
            key={workspace.id}
            fullScreen={fullScreen}
            onDragHeader={startDrag}
            onResetRect={resetRect}
            onClose={() => setOpen(false)}
            engineSwitcher={
              desktop ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={toggleEngine}
                  title="Alternar para Antigravity (local)"
                >
                  Antigravity
                </Button>
              ) : undefined
            }
          />
        )}
      </Suspense>
    </aside>
  )
}

function AssistantChatFallback({ onClose }: { onClose: () => void }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center justify-between gap-2 px-4">
        <AssistantCat mood="idle" className="h-10" />
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Fechar assistente">
          <X />
        </Button>
      </header>
      <div className="text-muted-foreground flex flex-1 items-center justify-center gap-2 text-sm">
        <Loader2 className="size-4 animate-spin" />
        Carregando…
      </div>
    </div>
  )
}
