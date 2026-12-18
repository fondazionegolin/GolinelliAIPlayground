import { useState } from 'react'
import { Button } from '@/design/primitives/Button'
import { Input } from '@/design/primitives/Input'
import { tl } from '@/i18n/tl'
import { resolveRelations } from './relations'
import { dimensionFields, type Formulas } from './dimensions'
import { type SketchEntity } from './geom2d'

export default function DimensionFormulas({ entity, entities, commit }: {
  entity: SketchEntity
  entities: SketchEntity[]
  commit: (list: SketchEntity[]) => boolean
}) {
  const [draft, setDraft] = useState<Formulas | null>(null)
  const fields = dimensionFields(entity)
  if (!fields.length) return null
  const current = entity.relations?.formulas
  const formulas = draft ?? current ?? {}
  const proposed = entities.map(e => e.id === entity.id ? {
    ...e, relations: { ...e.relations, formulas: Object.values(formulas).some(v => v?.trim()) ? formulas : undefined },
  } : e)
  const preview = draft ? resolveRelations(proposed, entities, entity.id) : { entities, error: undefined }
  const result = dimensionFields(preview.entities.find(e => e.id === entity.id)!)
  const apply = () => {
    if (draft && !preview.error && commit(proposed)) setDraft(null)
  }
  return (
    <details className="ds-well mt-3 space-y-2 rounded-2xl p-3" open={current ? true : undefined}>
      <summary className="cursor-pointer font-semibold">{tl("Quote parametriche")}</summary>
      <p className="text-[11px] leading-4 text-[var(--text-secondary)]">
        {tl("Assegna un nome con base = 60. Scrivi base / 2 in un’altra quota per collegarle. Svuota il campo per liberarla.")}
      </p>
      {fields.map(({ key, label, value }, i) => <label key={key} className="block space-y-1">
        <span className="flex items-center justify-between text-[11px] font-semibold">
          {label}
          {!preview.error && <span className="tabular-nums">{Number(result[i].value.toFixed(4))} mm</span>}
        </span>
        <Input density="compact" className="text-xs" aria-label={tl("Formula · {0}", label)} autoComplete="off"
          value={formulas[key] ?? ''} placeholder={String(Number(value.toFixed(4)))} maxLength={128}
          onChange={e => setDraft({ ...formulas, [key]: e.target.value })}
          onKeyDown={e => {
            if (e.key === 'Enter') { e.preventDefault(); apply() }
            if (e.key === 'Escape') { e.preventDefault(); setDraft(null) }
          }} />
      </label>)}
      {preview.error && <p role="alert" className="text-[11px] text-rose-600">{preview.error}</p>}
      {draft && <div className="flex gap-1">
        <Button type="button" tone="neutral" surface="ghost" density="compact" onClick={() => setDraft(null)}>{tl("Annulla")}</Button>
        <Button type="button" tone="accent" surface="solid" density="compact" disabled={!!preview.error} onClick={apply}>{tl("Applica formule")}</Button>
      </div>}
    </details>
  )
}
