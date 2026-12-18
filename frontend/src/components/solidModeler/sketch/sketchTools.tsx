import type { ReactNode } from 'react'
import { Box, Crosshair, Lock, Move, Ruler } from '@/components/icons'
import { tl } from '@/i18n/tl'
import type { DrawTool } from './drawModes'
import type { Relation } from './relations'

export type Tool = 'select' | 'dimension' | 'measure' | DrawTool | 'point' | 'mid'
  | 'offset' | 'trim' | 'extend' | 'split' | 'fillet' | 'chamfer' | 'mirror' | 'pattern' | 'transform'
  | Relation | 'revolve' | 'extrude'

export const groups = {
  create: { label: tl("Crea"), tools: ['line', 'rect', 'circle', 'arc', 'slot', 'polygon', 'ellipse', 'curve', 'point', 'mid'] },
  modify: { label: tl("Modifica"), tools: ['trim', 'extend', 'split', 'fillet', 'chamfer', 'offset', 'transform', 'mirror', 'pattern'] },
  constrain: { label: tl("Vincoli"), tools: ['horizontal', 'vertical', 'parallel', 'perpendicular', 'coincident', 'collinear', 'equal', 'concentric', 'tangent', 'fixed', 'angle', 'spacing'] },
  solid: { label: tl("Solidi"), tools: ['extrude', 'revolve'] },
} satisfies Record<string, { label: string; tools: Tool[] }>
export type Group = keyof typeof groups
export const groupIds = Object.keys(groups) as Group[]
export const common: Tool[] = ['select', 'dimension', 'measure']
export function groupFor(tool: Tool) {
  return groupIds.find(key => (groups[key].tools as Tool[]).includes(tool))
}
export function isRelation(tool: Tool): tool is Relation { return groupFor(tool) === 'constrain' }

export const keys: Record<string, Tool> = {
  s: 'select', v: 'select', d: 'dimension', i: 'measure', l: 'line', a: 'arc', r: 'rect', c: 'circle', e: 'ellipse',
  p: 'polygon', u: 'curve', o: 'offset', t: 'trim', b: 'fillet', m: 'mid', x: 'mirror', n: 'pattern', w: 'revolve',
  j: 'slot', h: 'chamfer', g: 'transform', k: 'split', y: 'extend',
}
export const labels: Record<Tool, string> = {
  select: tl("Seleziona"), dimension: tl("Quota"), measure: tl("Misura"), point: tl("Punto"),
  line: tl("Linea"), rect: tl("Rettangolo"), circle: tl("Cerchio"), arc: tl("Arco"), curve: tl("Curva"), ellipse: tl("Ellisse"),
  polygon: tl("Poligono"), slot: tl("Asola"), offset: tl("Offset"), trim: tl("Taglia"), fillet: tl("Raccordo"),
  mid: tl("Punto medio"), mirror: tl("Specchia"), pattern: tl("Ripeti"), revolve: tl("Rivoluzione"),
  chamfer: tl("Smusso"), extend: tl("Estendi"), split: tl("Dividi"), transform: tl("Trasforma"), extrude: tl("Estrudi"),
  horizontal: tl("Orizzontale"), vertical: tl("Verticale"), parallel: tl("Parallelo"), perpendicular: tl("Perpendicolare"),
  coincident: tl("Coincidente"), collinear: tl("Collineare"),
  angle: tl("Angolo"), spacing: tl("Interasse"),
  equal: tl("Uguale"), concentric: tl("Concentrico"), tangent: tl("Tangente"), fixed: tl("Fissa / libera"),
}

// ── Tool icons (drawn as the geometry they create) ─────────────────────────

const svg = (children: ReactNode) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
)
const SELECT_ICON = svg(<path d="M6 3.5v15.5l4.2-4 2.9 6.2 2.6-1.2-2.9-6.1h5.7Z" />)
export const icons: Record<Tool, ReactNode> = {
  select: SELECT_ICON,
  point: <Crosshair />,
  dimension: svg(<path d="M3 5v14m18-14v14M3 12h18M7 8l-4 4 4 4m10-8 4 4-4 4" />),
  measure: <Ruler />,
  slot: svg(<><rect x="2" y="6" width="20" height="12" rx="6" /><path d="M6 12h12" strokeDasharray="2 2" /></>),
  chamfer: svg(<><path d="M4 3v10l7 7h10" /><path d="M4 13v7h7" strokeDasharray="2 3" /></>),
  extend: svg(<><path d="M3 18 11 12M20 3v18" /><path d="M11 12 20 5" strokeDasharray="2 3" /></>),
  split: svg(<path d="M3 18 9 12m6 0 6-6M9 5l6 14" />),
  transform: <Move />,
  extrude: <Box />,
  horizontal: svg(<path d="M3 12h18M3 9v6m18-6v6" />),
  vertical: svg(<path d="M12 3v18M9 3h6m-6 18h6" />),
  parallel: svg(<path d="M3 20 12 4M12 20 21 4" />),
  perpendicular: svg(<path d="M5 4v15h15M5 13h6v6" />),
  coincident: svg(<><path d="M3 19 12 9l9 10" /><circle cx="12" cy="9" r="3" /></>),
  collinear: svg(<path d="M2 19 9 14m6-4 7-5M9 14l6-4" strokeDasharray="9 3 9 3 1 3" />),
  angle: svg(<path d="M21 19H3L18 4M14 19a11 11 0 0 0-3.2-7.8" />),
  spacing: svg(<><circle cx="5" cy="15" r="3" /><circle cx="19" cy="15" r="3" /><path d="M5 8h14M5 5v6M19 5v6" /></>),
  equal: svg(<path d="M4 9h16M4 15h16" />),
  concentric: svg(<><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="4" /></>),
  tangent: svg(<><circle cx="12" cy="11" r="8" /><path d="M2 19h20" /></>),
  fixed: <Lock />,
  line: svg(<><path d="M5 19 19 5" /><circle cx="5" cy="19" r="1.6" fill="currentColor" /><circle cx="19" cy="5" r="1.6" fill="currentColor" /></>),
  arc: svg(<><path d="M4 18a9 9 0 0 1 16 0" /><circle cx="4" cy="18" r="1.6" fill="currentColor" /><circle cx="20" cy="18" r="1.6" fill="currentColor" /></>),
  rect: svg(<rect x="4" y="6" width="16" height="12" rx="0.5" />),
  circle: svg(<><circle cx="12" cy="12" r="8" /><path d="M12 12h8" strokeDasharray="2 2" /><circle cx="12" cy="12" r="1.2" fill="currentColor" /></>),
  ellipse: svg(<ellipse cx="12" cy="12" rx="9" ry="5.5" />),
  polygon: svg(<path d="M12 3.5 19.4 7.75v8.5L12 20.5l-7.4-4.25v-8.5Z" />),
  curve: svg(<><path d="M4 18C4 6 20 18 20 6" /><path d="M4 18 4 9M20 6l0 9" strokeDasharray="2 2" strokeWidth={1.2} /><circle cx="4" cy="18" r="1.4" fill="currentColor" /><circle cx="20" cy="6" r="1.4" fill="currentColor" /></>),
  trim: svg(<><circle cx="6" cy="18" r="2.5" /><circle cx="18" cy="18" r="2.5" /><path d="M7.8 16.2 17 4M16.2 16.2 7 4" /></>),
  fillet: svg(<><path d="M4 4v6a6 6 0 0 0 6 6h10" /><path d="M4 20V4" strokeDasharray="0.1 3" /></>),
  mid: svg(<><path d="M4 18 20 6" /><path d="M12 8.2 15 12.6H9Z" fill="currentColor" transform="translate(0 0.4)" /><circle cx="4" cy="18" r="1.4" fill="currentColor" /><circle cx="20" cy="6" r="1.4" fill="currentColor" /></>),
  offset: svg(<><rect x="3" y="3" width="18" height="18" rx="3" strokeDasharray="3 2.4" /><rect x="7.5" y="7.5" width="9" height="9" rx="0.5" /></>),
  pattern: svg(<><rect x="3" y="3" width="7" height="7" rx="1.2" /><rect x="14" y="3" width="7" height="7" rx="1.2" strokeDasharray="2.6 2" /><rect x="3" y="14" width="7" height="7" rx="1.2" strokeDasharray="2.6 2" /><rect x="14" y="14" width="7" height="7" rx="1.2" strokeDasharray="2.6 2" /></>),
  mirror: svg(<><path d="M12 3v18" strokeDasharray="2.4 2" /><path d="M9 7 4 17h5Z" /><path d="m15 7 5 10h-5Z" fill="currentColor" fillOpacity="0.25" /></>),
  revolve: svg(<><path d="M12 2.5v19" strokeDasharray="2.4 2" /><ellipse cx="12" cy="7" rx="7" ry="2.2" /><path d="M5 7v10c0 1.2 3.1 2.2 7 2.2s7-1 7-2.2V7" /><path d="m15.5 4.4 2.2.5-1.3 1.8" /></>),
}
