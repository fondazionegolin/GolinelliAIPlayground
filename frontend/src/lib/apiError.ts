import { isValidElement } from 'react'

/** Readable text of an API error detail: FastAPI validation errors arrive as a list of {loc, msg} objects. */
export function detailText(detail: unknown): string {
  if (detail == null) return ''
  if (typeof detail === 'string') return detail
  if (typeof detail === 'number' || typeof detail === 'boolean') return String(detail)
  if (Array.isArray(detail)) return detail.map(detailText).filter(Boolean).join(' · ')
  if (typeof detail === 'object') {
    const record = detail as Record<string, unknown>
    if (typeof record.msg === 'string') {
      const field = Array.isArray(record.loc) ? record.loc.filter((part) => part !== 'body').join('.') : ''
      return field ? `${field}: ${record.msg}` : record.msg
    }
    if ('detail' in record) return detailText(record.detail)
    if (typeof record.message === 'string') return record.message
    try { return JSON.stringify(detail) } catch { return '' }
  }
  return ''
}

/** Message to show for a failed request (axios error or anything thrown). */
export function apiErrorText(error: unknown, fallback: string): string {
  const err = error as { response?: { data?: { detail?: unknown } } } | null
  return detailText(err?.response?.data?.detail) || fallback
}

/** Toast titles/descriptions must be renderable: plain objects (e.g. raw error details) become text instead of crashing React. */
export function renderableText<T>(value: T): T | string {
  if (value == null || typeof value !== 'object' || isValidElement(value)) return value
  return detailText(value)
}
