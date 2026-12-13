import { useState } from 'react'
import { UsersRound } from '@/components/icons'
import { Button } from '@/design'
import SessionTargetDialog, { useTeacherSessionTargets } from '@/components/teacher/SessionTargetDialog'
import { readTeacherCurrentSession } from '@/lib/teacherCurrentSession'
import { tl } from '@/i18n/tl'

/** Initial target of a publish form: the current session, when the teacher has one. */
export function defaultPublishSessionId(): string {
  return readTeacherCurrentSession()?.id || ''
}

/**
 * Where a publish goes: the current session is shown and already chosen; another class/session is a secondary
 * action that opens the searchable class → session picker.
 */
export function PublishSessionPicker({ value, onChange }: { value: string; onChange: (sessionId: string) => void }) {
  const current = readTeacherCurrentSession()
  const [choosing, setChoosing] = useState(false)
  const needsLookup = Boolean(value) && value !== current?.id
  const { data: targets = [] } = useTeacherSessionTargets(needsLookup)
  const chosen = value === current?.id
    ? { title: current.name, className: current.className }
    : targets.find((target) => target.id === value)

  return (
    <div className="space-y-2">
      <div className="ds-well-tile flex items-center gap-3 rounded-2xl p-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--ds-well)] text-[var(--text-secondary)]">
          <UsersRound className="h-4 w-4" />
        </span>
        <span className="min-w-0 flex-1">
          {value ? (
            <>
              <span className="block truncate text-sm font-semibold text-[var(--text-primary)]">{chosen?.title || tl("Sessione selezionata")}</span>
              <span className="block truncate text-xs text-[var(--text-secondary)]">
                {value === current?.id ? tl("Sessione corrente · {0}", current.className) : chosen?.className || ''}
              </span>
            </>
          ) : (
            <span className="block text-sm text-[var(--text-secondary)]">{tl("Nessuna sessione corrente: scegline una.")}</span>
          )}
        </span>
        <Button type="button" tone="neutral" surface="ghost" density="compact" onClick={() => setChoosing(true)}>
          {value ? tl("Cambia sessione…") : tl("Scegli sessione…")}
        </Button>
      </div>
      {choosing && (
        <SessionTargetDialog
          title={tl("Pubblica in un'altra sessione")}
          description={tl("Scegli la classe e la sessione.")}
          confirmLabel={tl("Usa questa sessione")}
          currentSessionId={current?.id}
          multiple={false}
          onConfirm={async ([sessionId]) => { if (sessionId) onChange(sessionId) }}
          onClose={() => setChoosing(false)}
        />
      )}
    </div>
  )
}
