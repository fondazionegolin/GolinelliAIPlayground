import { useEffect, useRef, useState } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { HardDrive, Monitor } from '@/components/icons'
import { DriveFilePickerDialog } from '@/components/drive/DriveFilePickerDialog'
import { useAuthStore } from '@/stores/auth'
import { tl } from '@/i18n/tl'

/** Opt-out for an input that must open the operating-system picker directly (e.g. uploads into the drive itself). */
export const NATIVE_PICKER_ATTR = 'data-native-picker'

interface Pending { input: HTMLInputElement; x: number; y: number }

/** Hand picked files to an `<input type="file">` as if the user had chosen them: React's onChange runs unchanged. */
function deliver(input: HTMLInputElement, files: File[]) {
  if (!input.isConnected || !files.length) return
  const transfer = new DataTransfer()
  for (const file of input.multiple ? files : files.slice(0, 1)) transfer.items.add(file)
  input.files = transfer.files
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

/**
 * Every file upload of the platform can also take a file from the user's Files (drive) — including documents and
 * presentations of the Documenti section, exported on the fly. Opening any `<input type="file">` first shows a small
 * choice «Dal computer / Dai miei File»; the chosen drive files are delivered to the same input, so each feature keeps
 * its own upload code.
 */
export function GlobalFileSourcePicker() {
  const { user, studentSession } = useAuthStore()
  const enabled = Boolean(studentSession || user)
  const [pending, setPending] = useState<Pending | null>(null)
  const [explorer, setExplorer] = useState<HTMLInputElement | null>(null)
  const bypass = useRef(new WeakSet<HTMLInputElement>())
  const pointer = useRef({ x: window.innerWidth / 2, y: window.innerHeight / 2 })

  useEffect(() => {
    if (!enabled) return
    const remember = (event: PointerEvent) => { pointer.current = { x: event.clientX, y: event.clientY } }
    const intercept = (event: MouseEvent) => {
      const input = event.target
      if (!(input instanceof HTMLInputElement) || input.type !== 'file' || input.disabled) return
      if (bypass.current.has(input)) { bypass.current.delete(input); return }
      if (input.closest(`[${NATIVE_PICKER_ATTR}]`) || input.hasAttribute('capture') || input.webkitdirectory) return
      event.preventDefault()
      const rect = input.getBoundingClientRect()
      const visible = rect.width > 4 && rect.height > 4
      setPending({ input, x: visible ? rect.left : pointer.current.x, y: visible ? rect.bottom : pointer.current.y })
    }
    document.addEventListener('pointerdown', remember, true)
    document.addEventListener('click', intercept, true)
    return () => {
      document.removeEventListener('pointerdown', remember, true)
      document.removeEventListener('click', intercept, true)
    }
  }, [enabled])

  const fromComputer = () => {
    const input = pending?.input
    setPending(null)
    if (!input) return
    bypass.current.add(input)
    input.click() // still inside the user's click on the menu row: the browser opens its picker
  }
  const fromDrive = () => {
    const input = pending?.input
    setPending(null)
    if (input) setExplorer(input)
  }

  const MENU_W = 248, MENU_H = 112
  const left = pending ? Math.max(8, Math.min(pending.x, window.innerWidth - MENU_W - 8)) : 0
  const top = pending ? (pending.y + MENU_H + 8 > window.innerHeight ? Math.max(8, pending.y - MENU_H - 8) : pending.y + 6) : 0

  if (!enabled) return null
  return (
    <>
      <DialogPrimitive.Root open={Boolean(pending)} onOpenChange={(open) => { if (!open) setPending(null) }}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-[10010] bg-transparent" />
          <DialogPrimitive.Content
            aria-describedby={undefined}
            className="ds-popover fixed z-[10011] flex flex-col gap-1 p-1.5 text-[var(--text-primary)] outline-none"
            style={{ left, top, width: MENU_W }}
            onCloseAutoFocus={(event) => event.preventDefault()}
          >
            <DialogPrimitive.Title className="sr-only">{tl("Da dove vuoi caricare il file?")}</DialogPrimitive.Title>
            <button type="button" autoFocus onClick={fromComputer} className="ds-control flex min-h-10 w-full items-center gap-3 rounded-[var(--control-radius)] px-3 text-left text-sm font-medium">
              <Monitor className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />{tl("Dal computer")}
            </button>
            <button type="button" onClick={fromDrive} className="ds-control flex min-h-10 w-full items-center gap-3 rounded-[var(--control-radius)] px-3 text-left text-sm font-medium">
              <HardDrive className="h-4 w-4 shrink-0 text-[var(--logo-blue)]" />
              <span className="min-w-0">
                <span className="block">{tl("Dai miei File")}</span>
                <span className="block truncate text-[11px] font-normal text-[var(--text-muted)]">{tl("Anche documenti e presentazioni")}</span>
              </span>
            </button>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
      <DriveFilePickerDialog
        open={Boolean(explorer)}
        accept={explorer?.accept || ''}
        multiple={Boolean(explorer?.multiple)}
        onClose={() => setExplorer(null)}
        onPick={(files) => { const input = explorer; setExplorer(null); if (input) deliver(input, files) }}
      />
    </>
  )
}
