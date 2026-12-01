import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadBackgroundArtwork, tintArtworkPixels } from './loadBackgroundArtwork'

afterEach(() => vi.unstubAllGlobals())

describe('background color remapping', () => {
  it('centers a uniform image on the selected RGB color and preserves alpha', () => {
    const pixels = new Uint8ClampedArray([80, 120, 200, 255, 80, 120, 200, 128])
    tintArtworkPixels(pixels, { r: 170, g: 70, b: 120 })
    expect(Array.from(pixels)).toEqual([170, 70, 120, 255, 170, 70, 120, 128])
  })

  it.each([
    { r: 255, g: 255, b: 255 },
    { r: 0, g: 0, b: 0 },
    { r: 180, g: 90, b: 40 },
  ])('retains light/dark variation around $r,$g,$b', (tone) => {
    const pixels = new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255])
    tintArtworkPixels(pixels, tone)
    expect(pixels[0] + pixels[1] + pixels[2]).toBeLessThan(pixels[4] + pixels[5] + pixels[6])
    expect(pixels[3]).toBe(255)
    expect(pixels[7]).toBe(255)
  })

  it('keeps black and white exact for a uniform source', () => {
    for (const value of [0, 255]) {
      const pixels = new Uint8ClampedArray([30, 30, 30, 255])
      tintArtworkPixels(pixels, { r: value, g: value, b: value })
      expect(Array.from(pixels)).toEqual([value, value, value, 255])
    }
  })

  it('passes the original loaded image through when no custom color is supplied', async () => {
    const createElement = vi.fn()
    vi.stubGlobal('document', { createElement })
    class ImageStub {
      onload?: () => void
      set src(_source: string) {
        queueMicrotask(() => this.onload?.())
      }
    }
    vi.stubGlobal('Image', ImageStub)
    expect(await loadBackgroundArtwork('cover', null)).toBeInstanceOf(ImageStub)
    expect(createElement).not.toHaveBeenCalled()
  })

  it('reports image loading failures to the caller for fallback', async () => {
    class ImageStub {
      onerror?: () => void
      set src(_source: string) {
        queueMicrotask(() => this.onerror?.())
      }
    }
    vi.stubGlobal('Image', ImageStub)
    await expect(loadBackgroundArtwork('missing', null)).rejects.toThrow('Unable to load artwork')
  })
})
