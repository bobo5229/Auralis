import { describe, expect, it } from 'vitest'
import { createCdDiscProjection, type CdDiscPose } from './cdDiscProjection'

const pose = (): CdDiscPose => ({
  cx: 600,
  cy: 360,
  scale: 0.8,
  rotation: { x: 0, y: 0, z: 0 },
  hover: { x: 0, y: 0 },
})

describe('CD disc projection', () => {
  it('uses stage coordinates, the outer scale and the original square avoidance footprint', () => {
    const projection = createCdDiscProjection(pose())
    expect(projection.bounds).toEqual({ left: 440, top: 200, width: 320, height: 320 })
    expect(projection.scale).toBe(0.8)
    expect(projection.project(0, 250)).toEqual({ x: 600, y: 160, scale: 1 })
    expect(projection.project(90, 250).x).toBeCloseTo(800)
    expect(projection.project(90, 250).y).toBeCloseTo(360)
  })

  it('preserves perspective compensation through two separately flattened planes', () => {
    const projection = createCdDiscProjection({
      ...pose(),
      rotation: { x: 0, y: -60, z: 0 },
      hover: { x: 0, y: 30 },
    })
    const discDepth = 250 * Math.sin(Math.PI / 3)
    const discZoom = 1 / (1 - discDepth / 1100)
    const flatX = 125 * discZoom
    const hoverZoom = 1 / (1 + (flatX * 0.5) / 1100)
    const point = projection.project(90, 250)
    expect(point.x).toBeCloseTo(600 + flatX * Math.cos(Math.PI / 6) * hoverZoom * 0.8)
    expect(point.y).toBeCloseTo(360)
    expect(point.scale).toBeCloseTo(discZoom * hoverZoom)
  })

  it('captures a stable pose rather than retaining writable stage state', () => {
    const mutable = { ...pose(), rotation: { x: 9, y: -42, z: 24 }, hover: { x: 2, y: -3 } }
    const projection = createCdDiscProjection(mutable)
    const before = projection.project(35, 276)
    mutable.cx = 900
    mutable.scale = 2
    mutable.rotation.x = 60
    mutable.hover.y = 20
    expect(projection.project(35, 276)).toEqual(before)
    expect(createCdDiscProjection(mutable).project(35, 276)).not.toEqual(before)
  })
})
