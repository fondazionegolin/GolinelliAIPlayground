import { BookOpen, Braces, ClipboardList, Code2, ListChecks, Monitor, PenTool, Table2 } from '@/components/icons'
import { KindTile, type ContentKind } from '@/design'

const ICONS: Record<ContentKind, typeof BookOpen> = {
  document: BookOpen, presentation: Monitor, quiz: ListChecks, sheet: Table2, vibe: Code2, notebook: Braces, exercise: PenTool, other: ClipboardList,
}

/** The kind's icon on its tinted tile (system-wide kind colours, see design/tokens/contentKind.ts). */
export function ContentKindIcon({ kind, size = 'md', className }: { kind: ContentKind; size?: 'sm' | 'md' | 'lg'; className?: string }) {
  const Icon = ICONS[kind]
  return <KindTile kind={kind} size={size} className={className}><Icon className={size === 'sm' ? 'h-4 w-4' : size === 'md' ? 'h-5 w-5' : 'h-6 w-6'} /></KindTile>
}
