import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import type { Feature, Geometry, Polygon } from 'geojson'
import {
  areaColor, findFeature, fitMap, isLonLat, loadFeatures, pathFor, sourceOf,
  type GeoFeature, type LonLat, type MapDrawing,
} from '@/lib/geoMap'
import { tl } from '@/i18n/tl'

/** Map width in SVG units; the SVG scales to the column. */
const WIDTH = 640
const LAND = '#eef1f4'
const LAND_CONTEXT = '#e6e9ed'
const SEA = '#dbeaf5'
const BORDER = '#9aa7b6'
const INK = '#1f2937'

export interface MapMarker { at: LonLat; label?: string; tone: 'right' | 'wrong' | 'neutral' }

export interface GeoMapProps {
  drawing: MapDrawing
  /** Fill of a feature, when the caller decides it (exercise states); otherwise highlights, else plain land. */
  fillOf?: (item: GeoFeature) => string | undefined
  /** Features that react to the pointer (click to answer). */
  onFeatureClick?: (item: GeoFeature) => void
  /** A click anywhere on the map, as [longitude, latitude]. */
  onMapClick?: (at: LonLat) => void
  /** Numbered badges on features (exercise «name»). */
  numbers?: { name: string; n: number }[]
  markers?: MapMarker[]
  /** Write names on highlighted features (the drawing can switch it off). */
  showLabels?: boolean
  onReady?: (features: GeoFeature[]) => void
}

function useFeatures(base: MapDrawing['base']) {
  const [state, setState] = useState<{ base: string; features: GeoFeature[]; context: GeoFeature[]; error?: string } | null>(null)
  useEffect(() => {
    let alive = true
    const source = sourceOf(base)
    const own = loadFeatures(base)
    // Italy is drawn among its neighbours (pale), so the coast and the borders read as on a real map.
    const context = source === 'world' ? Promise.resolve([] as GeoFeature[]) : loadFeatures('world').catch(() => [] as GeoFeature[])
    Promise.all([own, context])
      .then(([features, world]) => { if (alive) setState({ base: source, features, context: world.filter(item => !['Italia', 'San Marino', 'Città del Vaticano'].includes(item.name)) }) })
      .catch(error => { if (alive) setState({ base: source, features: [], context: [], error: error instanceof Error ? error.message : String(error) }) })
    return () => { alive = false }
  }, [base])
  return state && state.base === sourceOf(base) ? state : null
}

export function GeoMap({ drawing, fillOf, onFeatureClick, onMapClick, numbers, markers, showLabels = true, onReady }: GeoMapProps) {
  const loaded = useFeatures(drawing.base)
  const svg = useRef<SVGSVGElement>(null)
  const features = loaded?.features
  useEffect(() => { if (features?.length) onReady?.(features) }, [features, onReady])

  const fitted = useMemo(() => (features?.length ? fitMap(drawing, features, WIDTH) : null), [drawing, features])
  const path = useMemo(() => (fitted ? pathFor(fitted.projection) : null), [fitted])

  const highlights = useMemo(() => {
    const out = new Map<GeoFeature, { color: string; label?: string }>()
    if (!features) return out
    ;(drawing.highlight ?? []).forEach((item, index) => {
      const target = item?.name ? findFeature(features, item.name) : undefined
      if (target) out.set(target, { color: areaColor(item.color, index), label: item.label })
    })
    return out
  }, [drawing.highlight, features])

  if (!loaded) return <div className="flex h-64 items-center justify-center rounded-xl bg-[#f8fafc] text-sm text-slate-500">{tl('Carico la mappa…')}</div>
  if (loaded.error || !fitted || !path || !features) {
    return <div className="flex h-40 items-center justify-center rounded-xl bg-[#f8fafc] text-sm text-rose-600">{tl('Mappa non disponibile')}{loaded.error ? `: ${loaded.error}` : ''}</div>
  }

  const { projection, height } = fitted
  const project = (at: LonLat) => projection(at) ?? null
  const world = sourceOf(drawing.base) === 'world'

  const handleClick = (event: ReactMouseEvent<SVGSVGElement>) => {
    if (!onMapClick || !svg.current) return
    const matrix = svg.current.getScreenCTM()
    if (!matrix) return
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse())
    const at = projection.invert?.([point.x, point.y])
    if (at && isLonLat(at)) onMapClick([at[0], at[1]])
  }

  // On the largest piece of the feature: France's centre is not in the Atlantic because of French Guiana.
  const labelAt = (item: GeoFeature): [number, number] | null => {
    const geometry = item.feature.geometry
    const pieces: Feature<Geometry>[] = geometry?.type === 'MultiPolygon'
      ? geometry.coordinates.map(coordinates => ({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates } as Polygon }))
      : [item.feature]
    let best: Feature<Geometry> | null = null
    let bestArea = -1
    for (const piece of pieces) {
      const area = path.area(piece)
      if (area > bestArea) { bestArea = area; best = piece }
    }
    const at = best ? path.centroid(best) : null
    return at && Number.isFinite(at[0]) && Number.isFinite(at[1]) ? [at[0], at[1]] : null
  }
  // Area names move up when a city label sits on them.
  const pointSpots = (drawing.points ?? []).filter(p => isLonLat(p?.at)).map(p => project(p.at)).filter((p): p is [number, number] => Boolean(p))
  const clear = (at: [number, number]): [number, number] =>
    pointSpots.some(p => Math.abs(p[1] - at[1]) < 14 && p[0] - 40 < at[0] && at[0] < p[0] + 90) ? [at[0], at[1] - 16] : at
  const routes = (drawing.routes ?? []).filter(route => (route.path ?? []).filter(isLonLat).length >= 2)
  const areas = (drawing.areas ?? []).filter(area => (area.path ?? []).filter(isLonLat).length >= 3)
  const legend = [
    ...areas.filter(a => a.label).map((a, i) => ({ label: a.label!, color: areaColor(a.color, i + 3), kind: 'area' as const })),
    ...routes.filter(r => r.label).map(r => ({ label: r.label!, color: r.color || '#b91c1c', kind: 'route' as const })),
  ]
  const clickable = Boolean(onFeatureClick)

  return (
    <figure className="m-0">
      <svg ref={svg} viewBox={`0 0 ${WIDTH} ${height}`} className={`block h-auto w-full select-none overflow-hidden rounded-xl ${onMapClick ? 'cursor-crosshair' : ''}`}
        role="img" aria-label={drawing.title || tl('Mappa')} onClick={handleClick} style={{ background: SEA }}>
        <defs>
          <marker id="geo-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill="context-stroke" />
          </marker>
        </defs>
        {world && !Array.isArray(drawing.focus) && drawing.base === 'world' && <path d={path({ type: 'Sphere' }) || ''} fill={SEA} />}
        {loaded.context.map(item => <path key={`c-${item.name}`} d={path(item.feature) || ''} fill={LAND_CONTEXT} stroke="#c3cbd5" strokeWidth={0.5} />)}
        {features.map((item, index) => {
          const highlight = highlights.get(item)
          const fill = fillOf?.(item) ?? highlight?.color ?? LAND
          return (
            <path key={item.name} data-index={index} d={path(item.feature) || ''} fill={fill} stroke={BORDER} strokeWidth={0.6} strokeLinejoin="round"
              className={clickable ? 'cursor-pointer transition-[filter] hover:brightness-95' : undefined}
              onClick={clickable ? (event) => { event.stopPropagation(); onFeatureClick!(item) } : undefined}>
              {!clickable && <title>{item.name}</title>}
            </path>
          )
        })}
        {areas.map((area, index) => {
          const ring = area.path.filter(isLonLat)
          // Lon/lat rings drawn by hand: the winding must not flip them into «the rest of the world».
          const d = ring.map(project).filter((p): p is [number, number] => Boolean(p)).map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('') + 'Z'
          const color = areaColor(area.color, index + 3)
          return <path key={`a-${index}`} d={d} fill={color} fillOpacity={0.45} stroke={color} strokeWidth={1.6} strokeDasharray="5 3" pointerEvents="none" />
        })}
        {routes.map((route, index) => (
          <path key={`r-${index}`} d={path({ type: 'LineString', coordinates: route.path.filter(isLonLat) }) || ''} fill="none" stroke={route.color || '#b91c1c'}
            strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" markerEnd={route.arrow === false ? undefined : 'url(#geo-arrow)'} pointerEvents="none" />
        ))}
        {showLabels && drawing.labels !== false && Array.from(highlights.entries()).map(([item, highlight]) => {
          const spot = labelAt(item)
          const at = spot && clear(spot)
          return at && <MapText key={`l-${item.name}`} x={at[0]} y={at[1]} text={highlight.label || item.name} />
        })}
        {(numbers ?? []).map(({ name, n }) => {
          const target = findFeature(features, name)
          const at = target && labelAt(target)
          return at && (
            <g key={`n-${n}`} pointerEvents="none">
              <circle cx={at[0]} cy={at[1]} r={10} fill={INK} stroke="#fff" strokeWidth={1.5} />
              <text x={at[0]} y={at[1] + 4} textAnchor="middle" fontSize={11} fontWeight={700} fill="#fff">{n}</text>
            </g>
          )
        })}
        {(drawing.points ?? []).filter(p => isLonLat(p?.at)).map((point, index) => {
          const at = project(point.at)
          return at && (
            <g key={`p-${index}`} pointerEvents="none">
              <circle cx={at[0]} cy={at[1]} r={4} fill={INK} stroke="#fff" strokeWidth={1.5} />
              <MapText x={at[0] + 7} y={at[1] + 4} text={point.label || point.name} anchor="start" size={12} />
            </g>
          )
        })}
        {(markers ?? []).map((marker, index) => {
          const at = project(marker.at)
          const color = marker.tone === 'right' ? '#059669' : marker.tone === 'wrong' ? '#e11d48' : INK
          return at && (
            <g key={`m-${index}`} pointerEvents="none">
              <circle cx={at[0]} cy={at[1]} r={6} fill={color} stroke="#fff" strokeWidth={2} />
              {marker.label && <MapText x={at[0] + 9} y={at[1] + 4} text={marker.label} anchor="start" size={12} />}
            </g>
          )
        })}
        <text x={WIDTH - 8} y={height - 6} textAnchor="end" fontSize={9} fill="#64748b">
          {world ? 'Natural Earth' : 'ISTAT · Natural Earth'}
        </text>
      </svg>
      {(drawing.caption || legend.length > 0) && (
        <figcaption className="mt-2 space-y-1 text-[13px] leading-5 text-slate-600">
          {legend.length > 0 && (
            <span className="flex flex-wrap gap-x-4 gap-y-1">
              {legend.map(item => (
                <span key={`${item.kind}-${item.label}`} className="inline-flex items-center gap-1.5">
                  {item.kind === 'route'
                    ? <span className="inline-block h-0.5 w-5 rounded" style={{ background: item.color }} />
                    : <span className="inline-block h-3 w-4 rounded-sm border border-dashed" style={{ background: `${item.color}73`, borderColor: item.color }} />}
                  {item.label}
                </span>
              ))}
            </span>
          )}
          {drawing.caption && <span className="block">{drawing.caption}</span>}
        </figcaption>
      )}
    </figure>
  )
}

/** Dark text with a white halo: readable on any fill. */
function MapText({ x, y, text, anchor = 'middle', size = 11 }: { x: number; y: number; text: string; anchor?: 'start' | 'middle'; size?: number }) {
  return (
    <text x={x} y={y} textAnchor={anchor} fontSize={size} fontWeight={600} fill={INK} stroke="#fff" strokeWidth={3} paintOrder="stroke" strokeLinejoin="round" pointerEvents="none">
      {text}
    </text>
  )
}
