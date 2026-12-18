import { sub, translateEntity, scaleEntity, mul, type P, type SketchEntity } from './geom2d'
import { rotateEntity } from './pattern'

export const identity = { dx: 0, dy: 0, angle: 0, scale: 1 }

export function transformStroke(e: SketchEntity, center: P, change: typeof identity): SketchEntity {
  const { dx, dy, angle, scale } = change
  const turned = angle ? rotateEntity(e, center, angle * Math.PI / 180, e.id) : e
  const scaled = scaleEntity(turned, scale, scale)
  const moved = translateEntity(scaled, sub([dx, dy], mul(center, scale - 1)))
  return { ...moved, relations: e.relations, operation: e.operation }
}
