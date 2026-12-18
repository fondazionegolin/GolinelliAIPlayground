import type { ReactNode } from 'react'
import { ChevronDown } from '@/components/icons'

/** One group of document cards in the Documenti library (teacher and student): foldable title + count + hairline. */
export default function DocumentLibrarySection({ title, count, collapsed, onToggle, children }: {
  title: ReactNode
  count: number
  collapsed: boolean
  onToggle: () => void
  children: ReactNode
}) {
  return (
    <section>
      <button type="button" onClick={onToggle} aria-expanded={!collapsed} className="mb-3 flex w-full items-center gap-2 text-left">
        <ChevronDown className={`h-3.5 w-3.5 text-slate-400 transition-transform ${collapsed ? '-rotate-90' : ''}`} />
        <h2 className="text-[10px] font-semibold text-slate-400">{title}</h2>
        <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500">{count}</span>
        <span className="h-px flex-1 bg-slate-200" />
      </button>
      {!collapsed && children}
    </section>
  )
}

/** The card grid used by every library section. */
export const DOCUMENT_LIBRARY_GRID = 'grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5'
