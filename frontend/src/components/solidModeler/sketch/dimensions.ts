import { tl } from '@/i18n/tl'
import { parseNumber } from '../dimensionValue'
import { dist, add, sub, norm, mul, type SketchEntity } from './geom2d'

export type DimensionKey = 'size' | 'width' | 'height'
export type Formulas = Partial<Record<DimensionKey, string>>
export type Dimension = { key: DimensionKey; label: string; value: number }

export function dimensionFields(e: SketchEntity): Dimension[] {
  if (e.operation || e.id.includes(':') || e.relations?.fixed) return []
  switch (e.type) {
    case 'line': return [{ key: 'size', label: tl("Lunghezza"), value: dist(e.a, e.b) }]
    case 'circle': return [{ key: 'size', label: tl("Diametro"), value: 2 * e.r }]
    case 'arc': case 'polygon': return [{ key: 'size', label: tl("Raggio"), value: e.r }]
    case 'rect': case 'ellipse': return [
      { key: 'width', label: tl("Larghezza"), value: e.type === 'rect' ? Math.abs(e.b[0] - e.a[0]) : 2 * e.rx },
      { key: 'height', label: tl("Altezza"), value: e.type === 'rect' ? Math.abs(e.b[1] - e.a[1]) : 2 * e.ry },
    ]
    default: return []
  }
}

function resize(e: SketchEntity, key: DimensionKey, value: number): SketchEntity {
  switch (e.type) {
    case 'line': return { ...e, b: add(e.a, mul(norm(sub(e.b, e.a)), value)) }
    case 'circle': return { ...e, r: value / 2 }
    case 'arc': case 'polygon': return { ...e, r: value }
    case 'ellipse': return key === 'width' ? { ...e, rx: value / 2 } : { ...e, ry: value / 2 }
    case 'rect': {
      const [x, y] = sub(e.b, e.a)
      return { ...e, b: key === 'width' ? [e.a[0] + Math.sign(x || 1) * value, e.b[1]] : [e.b[0], e.a[1] + Math.sign(y || 1) * value] }
    }
    default: return e
  }
}

type Resolution = { entities: SketchEntity[]; values: Map<string, number>; error?: string }

/** Resolve named dimensions by dependency, independent of entity order. Never commit partial updates. */
export function resolveDimensions(entities: SketchEntity[]): Resolution {
  const values = new Map<string, number>()
  const definitions = new Map<string, string>()
  const bindings: { i: number; field: Dimension; expression: string }[] = []
  const invalid = (error: string) => ({ entities, values, error })
  for (const [i, e] of entities.entries()) {
    if (!e.relations?.formulas) continue
    for (const field of dimensionFields(e)) {
      const formula = e.relations.formulas[field.key]?.trim()
      if (!formula) continue
      const parts = formula.split('=')
      if (parts.length > 2) return invalid(tl("Usa un solo segno di uguale per quota."))
      const expression = parts.pop()!.trim()
      if (parts.length) {
        const name = parts[0].trim()
        if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(name) || name === 'pi') return invalid(tl("Scegli un nome che inizi con una lettera, senza spazi."))
        if (definitions.has(name)) return invalid(tl("Il parametro {0} è già definito.", name))
        definitions.set(name, expression)
      }
      bindings.push({ i, field, expression })
    }
  }
  if (!bindings.length) return { entities, values }
  const visiting = new Set<string>()
  let error = ''
  const lookup = (name: string): number | null => {
    if (values.has(name)) return values.get(name)!
    const expression = definitions.get(name)
    if (!expression) { error = tl("Parametro non definito · {0}", name); return null }
    if (visiting.has(name)) { error = tl("Riferimento circolare · {0}", name); return null }
    visiting.add(name)
    const result = parseNumber(expression, lookup)
    visiting.delete(name)
    if (result !== null) values.set(name, result)
    return result
  }
  for (const name of definitions.keys()) {
    if (lookup(name) === null) return invalid(error || tl("Controlla la formula di {0}.", name))
  }
  const next = entities.slice()
  for (const { i, field, expression } of bindings) {
    const value = parseNumber(expression, lookup)
    if (value === null || value < 0.001) return invalid(error || tl("La formula deve dare una misura positiva."))
    if (Math.abs(value - field.value) > 1e-8) next[i] = resize(next[i], field.key, value)
  }
  return { entities: next, values }
}
