/**
 * Vector maps of the «Eserciziario» (geography, history, earth sciences…): exact borders drawn from bundled open data,
 * printable, and usable as exercises (find a region, name the numbered areas, place a city).
 *
 * Stored in the document HTML as `<div data-type="doc-map"><pre data-part="spec">{JSON}</pre></div>` (a map to read) or as a
 * check exercise with `"kind": "map"`. The data (public/geo, built by scripts/build_geo_data.py) is fetched the first time a
 * map is drawn: Natural Earth countries, ISTAT regions and provinces (CC-BY: the map credits «ISTAT»).
 * The generator learns the same schema (backend `check_exercises.py`, `geo_names.json`).
 */
import { geoMercator, geoNaturalEarth1, geoPath, type GeoPermissibleObjects, type GeoProjection } from 'd3-geo'
import { feature } from 'topojson-client'
import type { Feature, FeatureCollection, Geometry } from 'geojson'
import type { Topology, GeometryCollection } from 'topojson-specification'

export type LonLat = [number, number]

/** world + presets on it (continents), Italy by regions or provinces. */
export type MapBase = 'world' | 'europe' | 'africa' | 'asia' | 'north-america' | 'south-america' | 'oceania' | 'middle-east' | 'mediterranean'
  | 'italy' | 'italy-provinces'

export interface MapHighlight { name: string; color?: string; label?: string }
export interface MapPoint { name: string; at: LonLat; label?: string }
export interface MapRoute { label?: string; path: LonLat[]; color?: string; arrow?: boolean }
export interface MapArea { label?: string; path: LonLat[]; color?: string }

/** What a map shows (the readable map and the map exercise share it). */
export interface MapDrawing {
  base: MapBase
  /** Zoom on these features (names) or on a lon/lat box [west, south, east, north]; default: the whole base. */
  focus?: string[] | [number, number, number, number]
  title?: string
  caption?: string
  highlight?: MapHighlight[]
  points?: MapPoint[]
  routes?: MapRoute[]
  areas?: MapArea[]
  /** Names written on the highlighted features (default true). */
  labels?: boolean
}

export interface GeoFeature {
  name: string
  aliases: string[]
  feature: Feature<Geometry>
}

const SOURCES: Record<'world' | 'italy' | 'italy-provinces', { file: string; object: string }> = {
  world: { file: '/geo/world.json', object: 'countries' },
  italy: { file: '/geo/italy-regions.json', object: 'regions' },
  'italy-provinces': { file: '/geo/italy-provinces.json', object: 'provinces' },
}

/** Continents and seas drawn on the world data, as lon/lat boxes [west, south, east, north]. */
const PRESETS: Partial<Record<MapBase, [number, number, number, number]>> = {
  europe: [-25, 34, 45, 71],
  africa: [-20, -36, 53, 38],
  asia: [25, -11, 150, 56],
  'north-america': [-170, 7, -50, 75],
  'south-america': [-83, -56, -33, 13],
  oceania: [110, -48, 180, 2],
  'middle-east': [24, 11, 64, 43],
  mediterranean: [-10, 29, 38, 47],
}

export const BASE_LABEL: Record<MapBase, string> = {
  world: 'Mondo', europe: 'Europa', africa: 'Africa', asia: 'Asia', 'north-america': 'America del Nord', 'south-america': 'America del Sud',
  oceania: 'Oceania', 'middle-east': 'Medio Oriente', mediterranean: 'Mediterraneo', italy: 'Italia (regioni)', 'italy-provinces': 'Italia (province)',
}

export const MAP_BASES = Object.keys(BASE_LABEL) as MapBase[]

export const isMapBase = (value: unknown): value is MapBase => typeof value === 'string' && value in BASE_LABEL

export const sourceOf = (base: MapBase): keyof typeof SOURCES => (base === 'italy' || base === 'italy-provinces' ? base : 'world')

/** Same folding as the build script and the backend: case, accents and punctuation do not matter. */
export function foldName(name: string): string {
  return String(name ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/’/g, "'").replace(/[^a-z0-9]+/g, ' ').trim()
}

const cache = new Map<string, Promise<GeoFeature[]>>()

export function loadFeatures(base: MapBase): Promise<GeoFeature[]> {
  const key = sourceOf(base)
  let pending = cache.get(key)
  if (!pending) {
    const { file, object } = SOURCES[key]
    pending = fetch(file)
      .then(response => {
        if (!response.ok) throw new Error(`Mappa non disponibile (${response.status})`)
        return response.json() as Promise<Topology>
      })
      .then(topology => {
        const collection = feature(topology, topology.objects[object] as GeometryCollection) as unknown as FeatureCollection<Geometry, { n: string; a?: string[] }>
        return collection.features.map(item => ({ name: item.properties.n, aliases: item.properties.a ?? [], feature: item }))
      })
    pending.catch(() => cache.delete(key))
    cache.set(key, pending)
  }
  return pending
}

/** The feature a typed or generated name refers to (main name or any accepted alias). */
export function findFeature(features: GeoFeature[], name: string): GeoFeature | undefined {
  const wanted = foldName(name)
  if (!wanted) return undefined
  return features.find(item => foldName(item.name) === wanted || item.aliases.some(alias => foldName(alias) === wanted))
}

/** A typed answer matches the feature, or one of the alternatives «a|b» written by the author. */
export function nameMatches(features: GeoFeature[], expected: string, typed: string): boolean {
  const answer = foldName(typed)
  if (!answer) return false
  return expected.split('|').some(option => {
    if (foldName(option) === answer) return true
    const target = findFeature(features, option)
    return Boolean(target && (foldName(target.name) === answer || target.aliases.some(alias => foldName(alias) === answer)))
  })
}

/** Great-circle distance in km. */
export function distanceKm(a: LonLat, b: LonLat): number {
  const rad = Math.PI / 180
  const dLat = (b[1] - a[1]) * rad
  const dLon = (b[0] - a[0]) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** A click on a place counts within this distance (km) unless the author sets one. */
export const defaultTolerance = (base: MapBase) => (base === 'italy-provinces' ? 25 : base === 'italy' ? 40 : base === 'world' ? 400 : 150)

const boxFeature = ([west, south, east, north]: [number, number, number, number]): Feature<Geometry> => ({
  type: 'Feature', properties: {},
  geometry: { type: 'MultiPoint', coordinates: [[west, south], [east, south], [east, north], [west, north], [(west + east) / 2, north], [(west + east) / 2, south]] },
})

/** The projection that fits the requested part of the map into `width`, and the height that part needs (clamped). */
export function fitMap(drawing: MapDrawing, features: GeoFeature[], width: number, minHeight = 260, maxHeight = 620, pad = 12): { projection: GeoProjection; height: number } {
  const base = drawing.base
  const box = Array.isArray(drawing.focus) && drawing.focus.length === 4 && drawing.focus.every(n => typeof n === 'number')
    ? drawing.focus as [number, number, number, number]
    : PRESETS[base]
  const focused = Array.isArray(drawing.focus) && typeof drawing.focus[0] === 'string'
    ? (drawing.focus as string[]).map(name => findFeature(features, name)?.feature).filter((item): item is Feature<Geometry> => Boolean(item))
    : []
  // Points, routes and areas the author drew stay in view too.
  const extras: LonLat[] = [...(drawing.points ?? []).map(p => p.at), ...(drawing.routes ?? []).flatMap(r => r.path ?? []), ...(drawing.areas ?? []).flatMap(a => a.path ?? [])]
    .filter(isLonLat)
  const extraFeature = extras.length ? [{ type: 'Feature', properties: {}, geometry: { type: 'MultiPoint', coordinates: extras } } as Feature<Geometry>] : []
  const target: GeoPermissibleObjects = focused.length
    ? { type: 'FeatureCollection', features: [...focused, ...extraFeature] }
    : box
      ? boxFeature(box)
      : base === 'world'
        ? { type: 'Sphere' }
        : { type: 'FeatureCollection', features: [...features.map(item => item.feature), ...extraFeature] }
  const projection = base === 'world' && !focused.length && !box ? geoNaturalEarth1() : geoMercator()
  projection.fitWidth(width - pad * 2, target)
  const [[, top], [, bottom]] = geoPath(projection).bounds(target)
  const height = Math.round(Math.min(maxHeight, Math.max(minHeight, bottom - top + pad * 2)))
  projection.fitExtent([[pad, pad], [width - pad, height - pad]], target)
  return { projection, height }
}

export function pathFor(projection: GeoProjection) {
  return geoPath(projection)
}

export function isLonLat(value: unknown): value is LonLat {
  return Array.isArray(value) && value.length === 2 && value.every(n => typeof n === 'number' && Number.isFinite(n))
    && Math.abs(value[0]) <= 180 && Math.abs(value[1]) <= 90
}

/** Names the author used that the map does not know (the teacher sees them under «Da rivedere»). */
export function unknownNames(drawing: MapDrawing, features: GeoFeature[], extra: string[] = []): string[] {
  const names = [...(drawing.highlight ?? []).map(h => h.name), ...(Array.isArray(drawing.focus) && typeof drawing.focus[0] === 'string' ? drawing.focus as string[] : []), ...extra]
  return names.filter(name => name && !name.split('|').some(option => findFeature(features, option)))
}

/** Colours of highlighted areas when the author does not choose one: soft, distinct, readable under dark labels. */
export const AREA_COLORS = ['#93c5fd', '#fca5a5', '#86efac', '#fcd34d', '#c4b5fd', '#f9a8d4', '#5eead4', '#fdba74']
const NAMED: Record<string, string> = {
  blu: '#93c5fd', blue: '#93c5fd', rosso: '#fca5a5', red: '#fca5a5', verde: '#86efac', green: '#86efac', giallo: '#fcd34d', yellow: '#fcd34d',
  viola: '#c4b5fd', purple: '#c4b5fd', rosa: '#f9a8d4', pink: '#f9a8d4', arancione: '#fdba74', orange: '#fdba74', azzurro: '#7dd3fc', grigio: '#cbd5e1',
}
export function areaColor(color: string | undefined, index: number): string {
  if (color && /^#[0-9a-f]{3,8}$/i.test(color)) return color
  return (color && NAMED[color.toLowerCase()]) || AREA_COLORS[index % AREA_COLORS.length]
}

export function parseMapSpec(text: string): MapDrawing | null {
  const raw = String(text ?? '')
  const inner = raw.includes('{') && raw.includes('}') ? raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1) : raw
  for (const candidate of [raw, inner, inner.replace(/,\s*([}\]])/g, '$1')]) {
    try {
      const value = JSON.parse(candidate)
      if (value && typeof value === 'object' && isMapBase(value.base)) return value as MapDrawing
    } catch { /* next candidate */ }
  }
  return null
}
