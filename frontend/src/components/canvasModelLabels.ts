import type { CanvasItem } from './CollaborativeCanvas'

export type ModelPoint = [number, number, number]
export type ModelLabel = { id: string; text: string; x: number; y: number; side: 'left' | 'right'; position?: ModelPoint; normal?: ModelPoint }
export type ModelLabelEdit = Pick<ModelLabel, 'position' | 'normal'>
export type ModelBounds = { center: ModelPoint; size: ModelPoint }

type ModelItem = Extract<CanvasItem, { type: 'model3d' }>
type ImageItem = Extract<CanvasItem, { type: 'image' }>

const unit = (value: number) => Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0.5

export function imageModelLabels(items: CanvasItem[]) {
  const images = new Map<string, { image: ImageItem; labels: ModelLabel[] }>()
  for (const item of items) {
    if (item.type === 'image') images.set(item.id, { image: item, labels: [] })
  }
  for (const item of items) {
    if (item.type !== 'callout' || !item.imageId || !item.text.trim()) continue
    const source = images.get(item.imageId)
    if (source && source.labels.length < 32) {
      const { image } = source
      source.labels.push({
        id: item.id, text: item.text.trim().slice(0, 240), x: unit(item.rx), y: unit(item.ry),
        side: item.x + item.w / 2 < image.x + image.w / 2 ? 'left' : 'right',
      })
    }
  }
  return images
}

export function labelsForModel(model: ModelItem, images: ReturnType<typeof imageModelLabels>): ModelLabel[] {
  const source = model.labelImageId ? images.get(model.labelImageId) : undefined
  return (source?.labels ?? model.labels ?? []).map(label => ({
    ...label, side: label.side ?? (label.x < .5 ? 'left' : 'right'), ...model.labelEdits?.[label.id],
  }))
}

/** The original picture supplies a frontal estimate. The explorer can replace it with a picked point on the mesh. */
export function modelLabelPosition(label: ModelLabel, { center, size }: ModelBounds): ModelPoint {
  return label.position ?? [
    center[0] + (label.x - 0.5) * size[0],
    center[1] + (0.5 - label.y) * size[1],
    center[2] + size[2] * 0.5,
  ]
}
