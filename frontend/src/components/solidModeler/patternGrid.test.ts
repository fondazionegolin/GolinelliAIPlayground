import { expect, it } from 'vitest'
import { groupGeometry } from './geometry'
import type { GroupObject, PrimitiveObject } from './types'

it('keeps 48 separate keys centred in a single group without altering their local coordinates', () => {
  const keys = Array.from({ length: 48 }, (_, i): PrimitiveObject => ({
    kind: 'box', name: 'Tasto', id: String(i), size: [6, 6, 2], rotation: [0, 0, 0],
    position: [(i % 12 - 5.5) * 7, (Math.floor(i / 12) - 1.5) * 7, 0], hole: false, color: '#333333', params: {},
  }))
  const group: GroupObject = {
    kind: 'group', name: 'Tastiera', id: 'keys', children: keys, color: '#333333', hole: false,
    position: [10, 11, 7], scale: [1, 1, 1], rotation: [0, 0, 0],
  }
  const geometry = groupGeometry(group)
  expect(geometry.boundingBox?.min.toArray()).toEqual([-41.5, -13.5, -1])
  expect(geometry.boundingBox?.max.toArray()).toEqual([41.5, 13.5, 1])
  expect(geometry.getAttribute('position').count).toBe(48 * 36)
})
