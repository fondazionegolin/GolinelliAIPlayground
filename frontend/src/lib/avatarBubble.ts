import { useSyncExternalStore } from 'react'

/**
 * Background of the round bubble behind the chat mascot (Marino), chosen by each user from the mascot's controls.
 * Saved on this device and shared by every chat (teacher support, teacherbots, student tutor).
 */
export interface AvatarBubble { id: string; label: string; color: string; ink: string }

export const AVATAR_BUBBLES: AvatarBubble[] = [
  { id: 'night', label: 'Notte', color: '#101216', ink: '#ffffff' },
  { id: 'ocean', label: 'Oceano', color: '#1d3a5f', ink: '#ffffff' },
  { id: 'forest', label: 'Bosco', color: '#1f4d3a', ink: '#ffffff' },
  { id: 'plum', label: 'Prugna', color: '#4a2559', ink: '#ffffff' },
  { id: 'coral', label: 'Corallo', color: '#f0a58f', ink: '#101216' },
  { id: 'sky', label: 'Cielo', color: '#bfe0f5', ink: '#101216' },
  { id: 'mint', label: 'Menta', color: '#cdeedd', ink: '#101216' },
  { id: 'sand', label: 'Sabbia', color: '#efe3cf', ink: '#101216' },
]

/** Text/ring colour readable on ``hex`` (WCAG relative luminance). */
export function inkFor(hex: string): string {
  const [r, g, b] = [1, 3, 5].map(i => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? '#101216' : '#ffffff'
}

function hslHex(h: number, s: number, l: number): string {
  const a = s * Math.min(l, 1 - l)
  const f = (n: number) => {
    const k = (n + h / 30) % 12
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0')
  }
  return `#${f(0)}${f(8)}${f(4)}`
}

/** «Altri colori»: 16 × 16 = 256 colours. Columns: a grey ramp, then 15 hues every 24°; rows: light to dark. */
export const AVATAR_BUBBLE_GRID: string[][] = Array.from({ length: 16 }, (_, row) => {
  const lightness = 0.94 - row * 0.056 // 94% → 10%
  return Array.from({ length: 16 }, (_, column) => column === 0
    ? hslHex(0, 0, lightness)
    : hslHex((column - 1) * 24, row < 3 ? 0.7 : 0.62, lightness))
})

const KEY = 'avatar-bubble-color'
const EVENT = 'avatar-bubble-change'

function read(): string {
  try { return localStorage.getItem(KEY) || 'night' } catch { return 'night' }
}

function subscribe(onChange: () => void) {
  const onStorage = (event: StorageEvent) => { if (event.key === KEY) onChange() }
  window.addEventListener(EVENT, onChange)
  window.addEventListener('storage', onStorage)
  return () => { window.removeEventListener(EVENT, onChange); window.removeEventListener('storage', onStorage) }
}

export function setAvatarBubble(id: string): void {
  try { localStorage.setItem(KEY, id) } catch { /* storage unavailable: the choice lasts this page only */ }
  window.dispatchEvent(new Event(EVENT))
}

/** The chosen bubble (default «Notte», the design token's dark surface): a named preset or any «#rrggbb». */
export function useAvatarBubble(): AvatarBubble {
  const id = useSyncExternalStore(subscribe, read, () => 'night')
  if (/^#[0-9a-f]{6}$/i.test(id)) return { id, label: id, color: id, ink: inkFor(id) }
  return AVATAR_BUBBLES.find(bubble => bubble.id === id) ?? AVATAR_BUBBLES[0]
}
