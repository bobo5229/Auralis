import { describe, expect, it } from 'vitest'
import { cdDiscDepthProjection, renderCdDiscDepth } from './cdDiscDepthProjection'
import { TestElement } from './cdStageTestSupport'

function points(path: string): number[][] {
  return path
    .slice(1, -1)
    .split('L')
    .map((point) => point.split(',').map(Number))
}

describe('CD disc depth projection', () => {
  it('hides walls at the frontal pose and casts a circular shadow down and right', () => {
    const projection = cdDiscDepthProjection(0, 0, 0)
    expect(projection.bands).toEqual(['', '', ''])
    expect(projection.shadowBlur).toBe(9)
    const shadow = points(projection.shadowPath)
    const center = shadow.reduce(
      ([x, y], point) => [x + point[0] / 128, y + point[1] / 128],
      [0, 0],
    )
    expect(center[0]).toBeGreaterThan(200)
    expect(center[1]).toBeGreaterThan(200)
    const radii = shadow.map(([x, y]) => Math.hypot(x - center[0], y - center[1]))
    expect(Math.max(...radii) - Math.min(...radii)).toBeLessThan(0.002)
  })

  it('reveals only the camera-facing rim once the perspective threshold is crossed', () => {
    expect(cdDiscDepthProjection(0, 10, 0).bands).toEqual(['', '', ''])
    const positive = cdDiscDepthProjection(0, 30, 0)
    const negative = cdDiscDepthProjection(0, -30, 0)
    for (let index = 0; index < 3; index++) {
      const left = points(positive.bands[index])
      const right = points(negative.bands[index])
      expect(left).toHaveLength(130)
      expect(right).toHaveLength(130)
      expect(left.every(([x]) => x < 200)).toBe(true)
      expect(right.every(([x]) => x > 200)).toBe(true)
    }
  })

  it.each([
    [9, -22, 4],
    [75, 0, -6],
    [-45, 60, 8],
    [0, -75, 0],
  ])('keeps all bands closed and finite at rotation (%s, %s, %s)', (x, y, z) => {
    const projection = cdDiscDepthProjection(x, y, z)
    for (const path of [...projection.bands, projection.shadowPath]) {
      expect(path).toMatch(/^M.*Z$/)
      expect(points(path).flat().every(Number.isFinite)).toBe(true)
    }
    expect(projection.shadowBlur).toBeGreaterThan(9)
    expect(projection.shadowBlur).toBeLessThanOrEqual(14)
  })

  it('clears stale sidewall paths at the frontal pose and hides both layers on exit', () => {
    const node = {
      sidewall: new TestElement() as unknown as SVGSVGElement,
      shadow: new TestElement() as unknown as SVGSVGElement,
      shadowPath: new TestElement() as unknown as SVGPathElement,
      sidewallBands: Array.from(
        { length: 3 },
        () => new TestElement() as unknown as SVGPathElement,
      ),
    }
    renderCdDiscDepth(node, 0, 30, 0, 0.5)
    expect(node.sidewall.style.opacity).toBe('0.5')
    expect(node.shadow.style.opacity).toBe('0.06')
    expect(node.sidewallBands.every((band) => band.getAttribute('d')?.startsWith('M'))).toBe(true)
    renderCdDiscDepth(node, 0, 0, 0, 1)
    expect(node.sidewallBands.map((band) => band.getAttribute('d'))).toEqual(['', '', ''])
    renderCdDiscDepth(node, 0, 0, 0, 0)
    expect(node.sidewall.style.opacity).toBe('0')
    expect(node.shadow.style.opacity).toBe('0')
  })
})
