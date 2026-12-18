import { tl } from '@/i18n/tl'
import { resolveDimensions, type Formulas } from './dimensions'
import { entityVertices, moveVertexInEntity } from './edit2d'
import { add, dist, dot, len, mul, norm, sub, translateEntity, type P, type SketchEntity } from './geom2d'

// The storage direction sets the initial reference. Subsequent edits can start at either end.
export type Relation = 'angle' | 'spacing' | 'coincident' | 'horizontal' | 'vertical' | 'parallel' | 'perpendicular' | 'collinear' | 'equal' | 'concentric' | 'tangent' | 'fixed'
export type Relations = {
  direction?: { kind: 'horizontal' | 'vertical' } | { kind: 'parallel' | 'perpendicular' | 'collinear'; source: string }
    | { kind: 'angle'; source: string; degrees: number }
  coincident?: { source: string; from: 'a' | 'b'; to: 'a' | 'b' }
  equal?: string
  center?: { kind: 'concentric' | 'tangent'; source: string } | { kind: 'spacing'; source: string; distance: number }
  fixed?: boolean
  formulas?: Formulas
}

export function relationNames(r?: Relations): Relation[] {
  const names: Relation[] = []
  if (r?.fixed) names.push('fixed')
  if (r?.direction) names.push(r.direction.kind)
  if (r?.coincident) names.push('coincident')
  if (r?.equal) names.push('equal')
  if (r?.center) names.push(r.center.kind)
  return names
}

const round = (e?: SketchEntity) => e?.type === 'circle' || e?.type === 'arc'
const generated = (e: SketchEntity) => !!e.operation || e.id.includes(':')

export function withRelation(selection: SketchEntity[], kind: Relation, value?: number): SketchEntity | null {
  const pair = kind !== 'horizontal' && kind !== 'vertical' && kind !== 'fixed'
  if (selection.length !== (pair ? 2 : 1) || selection.some(generated)) return null
  let source = selection[0], e = selection[selection.length - 1]
  if (pair && source.id === e.id) return null
  if (pair && e.relations?.fixed) {
    if (kind === 'angle' && value != null) value = -value
    ;[source, e] = [e, source]
  }
  const relations = { ...e.relations }
  if (relations.formulas && kind === 'fixed') return null
  if (relations.fixed && kind !== 'fixed') return null
  switch (kind) {
    case 'fixed':
      relations.fixed = !relations.fixed
      break
    case 'horizontal': case 'vertical':
      if (e.type !== 'line' || relations.direction) return null
      relations.direction = { kind }
      break
    case 'coincident': {
      if (source.type !== 'line' || e.type !== 'line' || relations.coincident || relations.direction?.kind === 'collinear') return null
      const ends = ['a', 'b'] as const
      const pairs = ends.flatMap(from => ends.map(to => ({ from, to, distance: dist(source[from], e[to]) })))
      const { from, to } = pairs.sort((a, b) => a.distance - b.distance)[0]
      relations.coincident = { source: source.id, from, to }
      break
    }
    case 'angle': case 'collinear': case 'parallel': case 'perpendicular':
      if (kind === 'collinear' && relations.coincident) return null
      if (source.type !== 'line' || e.type !== 'line' || relations.direction) return null
      if (kind === 'angle') {
        if (value == null || !Number.isFinite(value)) return null
        relations.direction = { kind, source: source.id, degrees: value }
      } else relations.direction = { kind, source: source.id }
      break
    case 'equal':
      if (relations.equal) return null
      if (!(round(e) && round(source)) && !(e.type === 'line' && source.type === 'line')) return null
      relations.equal = source.id
      break
    case 'spacing':
      if (relations.center || !('c' in source && 'c' in e) || value == null || !Number.isFinite(value) || value <= 0) return null
      relations.center = { kind, source: source.id, distance: value }
      break
    case 'tangent': case 'concentric':
      if (relations.center) return null
      if (kind === 'tangent' ? e.type !== 'circle' || !['line', 'circle'].includes(source.type) : !('c' in source && 'c' in e)) return null
      relations.center = { kind, source: source.id }
      break
  }
  return { ...e, relations }
}

export type RelationLink = { owner: string; kind: Relation; source?: string; value?: number }

export function relationLinks(list: SketchEntity[]): RelationLink[] {
  return list.flatMap(({ id: owner, relations: r }) => {
    const links: RelationLink[] = []
    if (r?.fixed) links.push({ owner, kind: 'fixed' })
    const d = r?.direction
    if (d) links.push({ owner, kind: d.kind, source: 'source' in d ? d.source : undefined, value: d.kind === 'angle' ? d.degrees : undefined })
    if (r?.equal) links.push({ owner, kind: 'equal', source: r.equal })
    if (r?.coincident) links.push({ owner, kind: 'coincident', source: r.coincident.source })
    const c = r?.center
    if (c) links.push({ owner, kind: c.kind, source: c.source, value: c.kind === 'spacing' ? c.distance : undefined })
    return links
  })
}

export function removeLinks(list: SketchEntity[], links: RelationLink[]) {
  const remove = new Set(links.map(l => l.owner + '/' + l.kind))
  return list.map(e => {
    const r = { ...e.relations }
    let changed = false
    for (const kind of relationNames(r)) {
      if (!remove.has(e.id + '/' + kind)) continue
      if (kind === 'fixed' || kind === 'equal' || kind === 'coincident') delete r[kind]
      else if (r.direction?.kind === kind) delete r.direction
      else if (r.center?.kind === kind) delete r.center
      changed = true
    }
    return changed ? { ...e, relations: r } : e
  })
}

type Channel = 'size' | 'direction' | 'position'
const EPS = 1e-8
const axis = (e: SketchEntity) => e.relations?.direction?.kind === 'horizontal' || e.relations?.direction?.kind === 'vertical'
const radiusOrLength = (e: SketchEntity) => e.type === 'line' ? dist(e.a, e.b) : 'r' in e ? e.r : 0
const normal = ([x, y]: P): P => [-y, x]
const locked = (e: SketchEntity, channel: Channel) => !!e.relations?.fixed ||
  (channel === 'size' && !!e.relations?.formulas?.size?.trim()) || (channel === 'direction' && axis(e))

function edited(before: SketchEntity | undefined, e: SketchEntity, channel: Channel) {
  if (!before || before === e) return false
  if (channel === 'size') return Math.abs(radiusOrLength(before) - radiusOrLength(e)) > EPS
  if (before.type === 'line' && e.type === 'line') {
    if (channel === 'direction') return dist(norm(sub(e.b, e.a)), norm(sub(before.b, before.a))) > EPS
    return dist(before.a, e.a) > EPS && dist(before.b, e.b) > EPS
  }
  return channel === 'position' && 'c' in before && 'c' in e && dist(before.c, e.c) > EPS
}

function orient(e: Extract<SketchEntity, { type: 'line' }>, direction: P, directed = false): SketchEntity {
  const v = sub(e.b, e.a)
  const b = add(e.a, mul(direction, !directed && dot(v, direction) < 0 ? -len(v) : len(v)))
  return dist(e.b, b) > EPS ? { ...e, b } : e
}

// Apply a single equation in either direction. A tree is traversed from its active or fixed member.
function project(channel: Channel, link: RelationLink, ref: SketchEntity, e: SketchEntity): SketchEntity | null {
  const reverse = link.owner === ref.id
  if (channel === 'size') {
    const value = radiusOrLength(ref)
    if (Math.abs(value - radiusOrLength(e)) <= EPS) return e
    if (e.type === 'line' && ref.type === 'line') return { ...e, b: add(e.a, mul(norm(sub(e.b, e.a)), value)) }
    if ((e.type === 'circle' || e.type === 'arc') && round(ref)) return { ...e, r: value }
    return null
  }
  if (channel === 'direction') {
    if (ref.type !== 'line' || e.type !== 'line') return null
    const u = norm(sub(ref.b, ref.a))
    if (link.kind === 'angle') {
      const t = link.value! * Math.PI / 180 * (reverse ? -1 : 1)
      return orient(e, add(mul(u, Math.cos(t)), mul(normal(u), Math.sin(t))), true)
    }
    return orient(e, link.kind === 'perpendicular' ? normal(u) : u)
  }
  const shift = (delta: P) => len(delta) <= EPS ? e : translateEntity(e, delta)
  if (ref.type === 'line' && e.type === 'line') {
    if (link.kind === 'collinear') {
      const n = normal(norm(sub(ref.b, ref.a)))
      return shift(mul(n, dot(sub(ref.a, e.a), n)))
    }
    const ends = (reverse ? ref : e).relations?.coincident
    return ends ? shift(sub(ref[reverse ? ends.to : ends.from], e[reverse ? ends.from : ends.to])) : null
  }
  if ('c' in ref && 'c' in e) {
    const v = sub(e.c, ref.c)
    const gap = link.kind === 'spacing' ? link.value! : link.kind === 'tangent' ? radiusOrLength(e) + radiusOrLength(ref) : 0
    return shift(sub(mul(len(v) ? norm(v) : [1, 0], gap), v))
  }
  const line = reverse ? e : ref, circle = reverse ? ref : e
  if (line.type !== 'line' || circle.type !== 'circle' || link.kind !== 'tangent') return null
  const n = normal(norm(sub(line.b, line.a)))
  const d = dot(sub(circle.c, line.a), n)
  return shift(mul(n, ((d < 0 ? -circle.r : circle.r) - d) * (reverse ? -1 : 1)))
}

type Solution = { entities: SketchEntity[]; error?: string }

/** Size, orientation and position have separate dependencies. A length may depend on
 * a line whose direction depends on the first line without causing a circular solve. */
export function resolveRelations(input: SketchEntity[], previous: SketchEntity[] = [], active?: string): Solution {
  const fail = (error: string) => ({ entities: input, error })
  if (previous.some(e => e.relations?.fixed)) {
    const proposed = new Map(input.map(e => [e.id, e]))
    for (const before of previous) {
      if (!before.relations?.fixed) continue
      const next = proposed.get(before.id)
      if (!next || (next !== before && next.relations?.fixed &&
        JSON.stringify({ ...before, relations: undefined }) !== JSON.stringify({ ...next, relations: undefined }))) {
        return fail(tl("Prima libera la geometria fissa nel pannello Vincoli."))
      }
    }
  }
  if (!input.some(e => e.relations)) return { entities: input }
  const ids = new Set(input.map(e => e.id))
  const all = relationLinks(input)
  const missing = all.filter(l => l.source && !ids.has(l.source))
  const list = missing.length ? removeLinks(input, missing) : input
  const dimensions = resolveDimensions(list)
  if (dimensions.error) return fail(dimensions.error)
  const byId = new Map(dimensions.entities.map(e => [e.id, e]))
  const requested = new Map(list.map(e => [e.id, e]))
  const old = new Map(previous.map(e => [e.id, e]))
  const links = all.filter(l => l.source && ids.has(l.source))
  for (const e of list) {
    if (e.type !== 'line' || !axis(e)) continue
    const line = byId.get(e.id)!
    if (line.type === 'line') byId.set(e.id, orient(line, e.relations!.direction!.kind === 'horizontal' ? [1, 0] : [0, 1]))
  }
  const channels: Record<Channel, Relation[]> = {
    size: ['equal'],
    direction: ['parallel', 'perpendicular', 'collinear', 'angle'],
    position: ['coincident', 'collinear', 'concentric', 'tangent', 'spacing'],
  }
  for (const channel of Object.keys(channels) as Channel[]) {
    const graph = new Map<string, RelationLink[]>()
    const targets = new Set<string>()
    for (const link of links) {
      if (!channels[channel].includes(link.kind)) continue
      targets.add(link.owner)
      for (const id of [link.source!, link.owner]) {
        if (!graph.has(id)) graph.set(id, [])
        graph.get(id)!.push(link)
      }
    }
    const seen = new Set<string>()
    for (const id of graph.keys()) {
      if (seen.has(id)) continue
      const members = new Set([id])
      let root = id, best = -1, edges = 0
      for (const key of members) {
        const e = byId.get(key)!
        const changed = edited(old.get(key), requested.get(key)!, channel)
        const rank = locked(e, channel) ? 5 : changed ? (key === active ? 4 : 3) : targets.has(key) ? 0 : 1
        if (rank > best) { best = rank; root = key }
        for (const link of graph.get(key)!) {
          members.add(link.owner === key ? link.source! : link.owner)
          edges++
        }
      }
      if (edges / 2 >= members.size) return fail(tl("Questo vincolo chiuderebbe un ciclo. Rimuovi prima uno dei collegamenti."))
      const queue = [root]
      seen.add(root)
      for (const key of queue) {
        const ref = byId.get(key)!
        for (const link of graph.get(key)!) {
          const other = link.owner === key ? link.source! : link.owner
          if (seen.has(other)) continue
          const e = byId.get(other)!
          const next = project(channel, link, ref, e)
          if (!next) return fail(tl("Le geometrie scelte sono incompatibili con il vincolo."))
          if (next !== e && (locked(e, channel) || (best === 5 && other === active && edited(old.get(other), requested.get(other)!, channel)))) {
            return fail(tl("La modifica è incompatibile con una quota, un asse o un tratto fisso. Modifica il riferimento o rimuovi il vincolo."))
          }
          byId.set(other, next)
          seen.add(other)
          queue.push(other)
        }
      }
    }
  }
  const solved = list.map(e => byId.get(e.id)!)
  // Keep the ends of free neighbours joined without changing any constrained stroke.
  const linked = new Set(links.map(l => l.source))
  const moves: [P, P][] = []
  list.forEach((e, i) => {
    if (e === solved[i]) return
    const after = entityVertices(solved[i])
    entityVertices(e).forEach((p, index) => {
      if (after[index] && dist(p, after[index]) > EPS) moves.push([p, after[index]])
    })
  })
  if (!moves.length) return { entities: solved }
  return { entities: solved.map(e => {
    if (generated(e) || e.relations?.formulas || linked.has(e.id) || relationNames(e.relations).length) return e
    return moves.reduce((stroke, [from, to]) => moveVertexInEntity(stroke, from, to) ?? stroke, e)
  }) }
}

export function solveRelations(list: SketchEntity[], previous?: SketchEntity[], active?: string): SketchEntity[] | null {
  const result = resolveRelations(list, previous, active)
  return result.error ? null : result.entities
}
