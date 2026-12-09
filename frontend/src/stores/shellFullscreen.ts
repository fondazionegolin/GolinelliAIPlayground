import { useEffect } from 'react'
import { create } from 'zustand'

/**
 * Platform-wide fullscreen (not browser fullscreen), two levels:
 * - `active`: the navbar collapses to a strip that reveals the real navbar as an overlay on hover.
 * - `frame` («Tutta pagina», every section): the page frame fills the whole window edge to edge and the class-chat
 *   column and session rail step aside. Entering it also hides the navbar (`active`); the corner arrow still shows /
 *   hides the navbar while staying in «Tutta pagina». Esc leaves either mode (unless something on the page used it).
 *   The frame stays in normal flow (no high z-index), so dialogs, popovers and toasts portalled to <body> keep appearing above it.
 * State lives on <body> (`data-shell-fullscreen`, `data-shell-peek`, `data-frame-fullscreen`) so plain CSS follows it.
 */
interface ShellFullscreenState {
  active: boolean
  peek: boolean
  frame: boolean
  /** Inline «Tutta pagina» buttons currently mounted; the page frame shows its own fallback button only when 0. */
  inlineToggles: number
  setActive: (active: boolean) => void
  toggle: () => void
  setPeek: (peek: boolean) => void
  setFrame: (frame: boolean) => void
  toggleFrame: () => void
  registerInlineToggle: () => () => void
}

export const useShellFullscreen = create<ShellFullscreenState>((set, get) => ({
  active: false,
  peek: false,
  frame: false,
  inlineToggles: 0,
  setActive: (active) => {
    set({ active, peek: false })
  },
  toggle: () => get().setActive(!get().active),
  setPeek: (peek) => set({ peek }),
  setFrame: (frame) => set({ frame, active: frame, peek: false }),
  toggleFrame: () => get().setFrame(!get().frame),
  registerInlineToggle: () => {
    set((state) => ({ inlineToggles: state.inlineToggles + 1 }))
    return () => set((state) => ({ inlineToggles: Math.max(0, state.inlineToggles - 1) }))
  },
}))

/** Mount once near the app root: mirrors the store on <body>. */
export function useShellFullscreenSync() {
  const active = useShellFullscreen((s) => s.active)
  const peek = useShellFullscreen((s) => s.peek)
  const frame = useShellFullscreen((s) => s.frame)

  useEffect(() => {
    const body = document.body
    if (active) body.dataset.shellFullscreen = '1'
    else delete body.dataset.shellFullscreen
    return () => { delete body.dataset.shellFullscreen }
  }, [active])

  useEffect(() => {
    const body = document.body
    if (active && peek) body.dataset.shellPeek = '1'
    else delete body.dataset.shellPeek
    return () => { delete body.dataset.shellPeek }
  }, [active, peek])

  const anyFullscreen = active || frame
  useEffect(() => {
    if (!anyFullscreen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat) return
      // An open dialog, menu or dropdown owns Esc (it closes itself first).
      if (document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"], [aria-modal="true"], [role="menu"], [data-radix-popper-content-wrapper]')) return
      // Decide after the page's own handlers ran: an editor that used Esc (deselect, cancel a tool) marks it handled.
      window.setTimeout(() => {
        if (event.defaultPrevented) return
        const state = useShellFullscreen.getState()
        if (state.frame) state.setFrame(false)
        else if (state.active) state.setActive(false)
      }, 0)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [anyFullscreen])

  useEffect(() => {
    const body = document.body
    if (frame) body.dataset.frameFullscreen = '1'
    else delete body.dataset.frameFullscreen
    return () => { delete body.dataset.frameFullscreen }
  }, [frame])
}
