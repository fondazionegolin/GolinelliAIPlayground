import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api', () => ({ platformApi: {} }))

import { TOUR_SECTIONS, onRoute, tourSectionsOf, type ChangelogRelease } from './whatsNewTour'

const release = (steps: Array<string | null>): ChangelogRelease => ({
  id: 'r', version_label: 'v', title: 't',
  items: steps.map((tour_step, index) => ({ category: 'new', title: `T${index}`, description: `D${index}`, tour_step })),
})

describe('whatsNewTour', () => {
  it('keeps only items with a known guided section, in release order', () => {
    const sections = tourSectionsOf(release(['smart-canvas', null, 'unknown', 'support-call']))
    expect(sections.map(section => section.key)).toEqual(['smart-canvas', 'support-call'])
    expect(sections[0].title).toBe('T0')
    expect(sections[0].steps).toBe(TOUR_SECTIONS['smart-canvas'])
  })

  it('matches routes on path, and on query only when the route has one', () => {
    expect(onRoute('/teacher/documents', '/teacher/documents', '?open=1')).toBe(true)
    expect(onRoute('/teacher', '/teacher/documents', '')).toBe(false)
    expect(onRoute('/teacher/sessions/s1?tab=tasks', '/teacher/sessions/s1', '?tab=tasks&x=1')).toBe(true)
    expect(onRoute('/teacher/sessions/s1?tab=tasks', '/teacher/sessions/s1', '?tab=history')).toBe(false)
  })

  it('every waiting step waits for something and every section has steps', () => {
    for (const steps of Object.values(TOUR_SECTIONS)) {
      expect(steps.length).toBeGreaterThan(0)
      for (const step of steps) {
        if (step.until) expect(step.until.appear?.length || step.until.gone?.length || step.until.path).toBeTruthy()
      }
    }
  })
})
