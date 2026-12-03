import type { SlideBlock } from '@/components/SlideEditor'
import { tl } from '@/i18n/tl'

/**
 * Masks for pictures and extra shapes for rectangles (`style.clipShape`): CSS clip-paths, the same strings the
 * server renderer uses (backend/app/services/slide_render.py CLIP_SHAPES).
 */
export const CLIP_SHAPES = {
  circle: 'ellipse(50% 50% at 50% 50%)',
  arch: 'inset(0 round 50% 50% 0 0 / 38% 38% 0 0)',
  blob: 'inset(0 round 42% 58% 63% 37% / 41% 44% 56% 59%)',
  hexagon: 'polygon(25% 0, 75% 0, 100% 50%, 75% 100%, 25% 100%, 0 50%)',
  diamond: 'polygon(50% 0, 100% 50%, 50% 100%, 0 50%)',
  triangle: 'polygon(50% 0, 100% 100%, 0 100%)',
  parallelogram: 'polygon(16% 0, 100% 0, 84% 100%, 0 100%)',
  arrow: 'polygon(0 30%, 64% 30%, 64% 0, 100% 50%, 64% 100%, 64% 70%, 0 70%)',
  chevron: 'polygon(0 0, 78% 0, 100% 50%, 78% 100%, 0 100%, 22% 50%)',
  star: 'polygon(50% 0, 61% 35%, 98% 35%, 68% 57%, 79% 91%, 50% 70%, 21% 91%, 32% 57%, 2% 35%, 39% 35%)',
} as const

export type ClipShape = keyof typeof CLIP_SHAPES

export const CLIP_SHAPE_LABELS: Record<ClipShape, string> = {
  circle: tl("Cerchio"), arch: tl("Arco"), blob: tl("Forma morbida"), hexagon: tl("Esagono"), diamond: tl("Rombo"),
  triangle: tl("Triangolo"), parallelogram: tl("Parallelogramma"), arrow: tl("Freccia"), chevron: tl("Chevron"), star: tl("Stella"),
}

/** Masks offered on pictures and shapes offered on rectangles. */
export const IMAGE_MASKS: ClipShape[] = ['circle', 'arch', 'blob', 'hexagon', 'diamond', 'triangle']
export const SHAPE_KINDS: ClipShape[] = ['triangle', 'diamond', 'hexagon', 'parallelogram', 'arrow', 'chevron', 'star', 'circle']

export const clipPathFor = (block: SlideBlock): string | undefined => {
  const shape = (block.style as { clipShape?: string } | undefined)?.clipShape
  return shape && shape in CLIP_SHAPES ? CLIP_SHAPES[shape as ClipShape] : undefined
}

// ── Align / distribute ──────────────────────────────────────────────────────

export type ArrangeOp = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom' | 'distribute-h' | 'distribute-v'

/**
 * Align the selected blocks to each other (two or more) or to the slide (one), or spread three or more evenly.
 * Locked blocks never move.
 */
export function arrangeBlocks(blocks: SlideBlock[], ids: string[], op: ArrangeOp, slide: { width: number; height: number }): SlideBlock[] {
  const members = blocks.filter(block => ids.includes(block.id) && !block.locked)
  if (!members.length) return blocks
  const single = members.length === 1
  const left = single ? 0 : Math.min(...members.map(b => b.x))
  const top = single ? 0 : Math.min(...members.map(b => b.y))
  const right = single ? slide.width : Math.max(...members.map(b => b.x + b.width))
  const bottom = single ? slide.height : Math.max(...members.map(b => b.y + b.height))
  const moved = new Map<string, { x: number; y: number }>()

  if (op === 'distribute-h' || op === 'distribute-v') {
    if (members.length < 3) return blocks
    const horizontal = op === 'distribute-h'
    const sorted = [...members].sort((a, b) => horizontal ? a.x - b.x : a.y - b.y)
    const span = horizontal ? right - left : bottom - top
    const used = sorted.reduce((sum, b) => sum + (horizontal ? b.width : b.height), 0)
    const gap = (span - used) / (sorted.length - 1)
    let cursor = horizontal ? left : top
    for (const block of sorted) {
      moved.set(block.id, horizontal ? { x: Math.round(cursor), y: block.y } : { x: block.x, y: Math.round(cursor) })
      cursor += (horizontal ? block.width : block.height) + gap
    }
  } else {
    for (const block of members) {
      const x = op === 'left' ? left : op === 'center' ? (left + right) / 2 - block.width / 2 : op === 'right' ? right - block.width : block.x
      const y = op === 'top' ? top : op === 'middle' ? (top + bottom) / 2 - block.height / 2 : op === 'bottom' ? bottom - block.height : block.y
      moved.set(block.id, { x: Math.round(x), y: Math.round(y) })
    }
  }
  return blocks.map(block => moved.has(block.id) ? { ...block, ...moved.get(block.id)! } : block)
}

// ── Groups ──────────────────────────────────────────────────────────────────

export function groupBlocks(blocks: SlideBlock[], ids: string[]): SlideBlock[] {
  if (ids.length < 2) return blocks
  const groupId = crypto.randomUUID()
  return blocks.map(block => ids.includes(block.id) && !block.locked ? { ...block, groupId } : block)
}

export function ungroupBlocks(blocks: SlideBlock[], ids: string[]): SlideBlock[] {
  const groups = new Set(blocks.filter(block => ids.includes(block.id) && block.groupId).map(block => block.groupId))
  return blocks.map(block => block.groupId && groups.has(block.groupId) ? { ...block, groupId: undefined } : block)
}

/** The ids a click on `block` selects: its whole group when it belongs to one. */
export const groupMemberIds = (blocks: SlideBlock[], block: SlideBlock): string[] =>
  block.groupId ? blocks.filter(b => b.groupId === block.groupId && !b.hidden).map(b => b.id) : [block.id]

// ── Copy / paste style ──────────────────────────────────────────────────────

const TEXT_STYLE_KEYS = ['fontFamily', 'fontSize', 'color', 'backgroundColor', 'fontWeight', 'fontStyle', 'textDecoration', 'textAlign', 'lineHeight', 'letterSpacing', 'verticalAlign', 'padding', 'borderRadius'] as const
const SHAPE_STYLE_KEYS = ['fill', 'stroke', 'strokeWidth', 'cornerRadius', 'clipShape'] as const
const IMAGE_STYLE_KEYS = ['borderRadius', 'clipShape', 'padding', 'backgroundColor'] as const

const styleKeysFor = (type: SlideBlock['type']): readonly string[] =>
  type === 'text' ? TEXT_STYLE_KEYS : type === 'image' ? IMAGE_STYLE_KEYS : type === 'rectangle' || type === 'ellipse' || type === 'line' ? SHAPE_STYLE_KEYS : []

export type CopiedStyle = { family: 'text' | 'image' | 'shape'; style: Record<string, unknown> }
const familyOf = (type: SlideBlock['type']): CopiedStyle['family'] | null =>
  type === 'text' ? 'text' : type === 'image' ? 'image' : type === 'rectangle' || type === 'ellipse' || type === 'line' ? 'shape' : null

let clipboard: CopiedStyle | null = null

export function copyBlockStyle(block: SlideBlock): CopiedStyle | null {
  const family = familyOf(block.type)
  if (!family) return null
  const source = block.style as Record<string, unknown>
  clipboard = { family, style: Object.fromEntries(styleKeysFor(block.type).filter(key => source[key] !== undefined).map(key => [key, source[key]])) }
  return clipboard
}

export const copiedStyle = () => clipboard

export const canPasteStyle = (block: SlideBlock) => Boolean(clipboard && clipboard.family === familyOf(block.type))

export function pasteBlockStyle(blocks: SlideBlock[], ids: string[]): SlideBlock[] {
  const copied = clipboard
  if (!copied) return blocks
  return blocks.map(block => ids.includes(block.id) && familyOf(block.type) === copied.family
    ? { ...block, style: { ...block.style, ...copied.style } } as SlideBlock
    : block)
}

// ── Apply a text style to similar slides ────────────────────────────────────

type ThemeRole = { color?: string; font?: string }
const roleOf = (block: SlideBlock): ThemeRole | null => {
  const role = (block as SlideBlock & { themeRole?: ThemeRole }).themeRole
  return role && (role.font || role.color) ? role : null
}

/** «Titolo», «Testo»… of a text block: theme role when it has one, else a size class. */
function textKind(block: SlideBlock): string {
  const role = roleOf(block)
  if (role) return `${role.font || 'body'}:${role.color || 'text'}`
  const size = Number((block.style as { fontSize?: number }).fontSize) || 18
  return size >= 30 ? 'size:title' : size >= 20 ? 'size:subtitle' : size >= 14 ? 'size:body' : 'size:caption'
}

/**
 * Typography roles: the text style of one block (font, size, colour, weight…) onto the blocks playing the same role
 * — same theme role (title, body, label…) or, on free slides, the same size class — on the slides that share the
 * source slide's layout (`scope: 'layout'`) or on every slide (`scope: 'deck'`). Returns the new slides and how many
 * blocks changed.
 */
export function applyTextStyleToSimilar<T extends { id: string; blocks: SlideBlock[]; layout?: string }>(
  slides: T[], sourceSlideId: string, blockId: string, scope: 'layout' | 'deck',
  withBlocks: (slide: T, blocks: SlideBlock[]) => T,
): { slides: T[]; changed: number } {
  const sourceSlide = slides.find(slide => slide.id === sourceSlideId)
  const source = sourceSlide?.blocks.find(block => block.id === blockId)
  if (!sourceSlide || !source || source.type !== 'text') return { slides, changed: 0 }
  const kind = textKind(source)
  const picked = Object.fromEntries(['fontFamily', 'fontSize', 'color', 'fontWeight', 'fontStyle', 'textDecoration', 'textAlign', 'lineHeight', 'letterSpacing']
    .filter(key => (source.style as Record<string, unknown>)[key] !== undefined)
    .map(key => [key, (source.style as Record<string, unknown>)[key]]))
  let changed = 0
  const next = slides.map(slide => {
    if (scope === 'layout' && slide.id !== sourceSlide.id && (slide.layout || null) !== (sourceSlide.layout || null)) return slide
    let touched = false
    const blocks = slide.blocks.map(block => {
      if (block.type !== 'text' || block.id === source.id || block.locked || textKind(block) !== kind) return block
      touched = true
      changed += 1
      return { ...block, style: { ...block.style, ...picked } } as SlideBlock
    })
    return touched ? withBlocks(slide, blocks) : slide
  })
  return { slides: next, changed }
}
