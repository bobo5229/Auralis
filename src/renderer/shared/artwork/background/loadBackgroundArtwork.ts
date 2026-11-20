import { oklabToRgb, rgbToOklab } from '@renderer/shared/color/colorMath'
import type { RgbColor } from '@renderer/shared/color/types'

/** Retain the image's light/dark pattern around the selected color. Runs once per source change. */
export function tintArtworkPixels(pixels: Uint8ClampedArray, tone: RgbColor): void {
  const lightness = new Float32Array(pixels.length / 4)
  let total = 0
  for (let index = 0; index < lightness.length; index++) {
    const offset = index * 4
    const value = rgbToOklab({ r: pixels[offset], g: pixels[offset + 1], b: pixels[offset + 2] }).l
    lightness[index] = value
    total += value
  }
  const mean = total / lightness.length
  const base = rgbToOklab(tone)
  for (let index = 0; index < lightness.length; index++) {
    const color = oklabToRgb({
      l: Math.max(0, Math.min(1, base.l + (lightness[index] - mean) * 0.28)),
      a: base.a,
      b: base.b,
    })
    const offset = index * 4
    pixels[offset] = color.r
    pixels[offset + 1] = color.g
    pixels[offset + 2] = color.b
  }
}

function loadImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.decoding = 'async'
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('Unable to load artwork image'))
    image.src = source
  })
}

export async function loadBackgroundArtwork(
  source: string,
  tone: RgbColor | null,
): Promise<HTMLImageElement> {
  const image = await loadImage(source)
  if (!tone) return image
  const canvas = document.createElement('canvas')
  canvas.width = 64
  canvas.height = 64
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Unable to prepare background color')
  context.fillStyle = `rgb(${tone.r} ${tone.g} ${tone.b})`
  context.fillRect(0, 0, 64, 64)
  context.drawImage(image, 0, 0, 64, 64)
  const data = context.getImageData(0, 0, 64, 64)
  tintArtworkPixels(data.data, tone)
  context.putImageData(data, 0, 0)
  return loadImage(canvas.toDataURL('image/png'))
}
