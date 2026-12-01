import type { LyricLine } from '../types'

export interface WholeLyricMetric {
  offset: number
  height: number
}

export const WHOLE_LYRIC_SHADOW_GAP = 4
export const WHOLE_LYRIC_OPENING_GAP = 16
export function resolveWholeLyricsMotionDuration(
  lines: readonly LyricLine[],
  previousIndex: number,
  activeIndex: number,
  instant = false,
): number {
  if (instant) return 0
  if (activeIndex === previousIndex) return 360
  const nextSentence = lines.findIndex((line, index) => index > previousIndex && line.text.trim())
  return activeIndex === nextSentence ? 360 : 180
}

/** Opening includes the wait before the first sentence and ignores blank timed pauses. */
export function isWholeLyricsOpening(lines: readonly LyricLine[], activeIndex: number): boolean {
  let startedCount = 0
  for (let index = 0; index <= Math.min(activeIndex, lines.length - 1); index++) {
    if (lines[index].text.trim() && ++startedCount === 3) return false
  }
  return true
}

/** Blank timed entries are pauses, rather than additional history sentences. */
export function resolveWholeLyricsStart(lines: readonly LyricLine[], activeIndex: number): number {
  const past: number[] = []
  for (let index = Math.min(activeIndex - 1, lines.length - 1); index >= 0; index--) {
    if (!lines[index].text.trim()) continue
    past.unshift(index)
    if (past.length === 2) return index
  }
  if (past.length) return past[0]
  return lines.findIndex((line, index) => index >= Math.max(0, activeIndex) && line.text.trim())
}

export function resolveWholeLyricsWindow(
  metrics: readonly WholeLyricMetric[],
  startIndex: number,
  activeIndex: number,
  anchorTop: number,
  viewportHeight: number,
  firstInkOffset: number,
  openingFocalCenter?: number,
) {
  const first = metrics[startIndex]
  if (!first) return { offset: 0, endIndex: -1, requiredHeight: 0, anchorTop }
  const lastRequired = metrics[Math.max(startIndex, Math.min(activeIndex, metrics.length - 1))]
  // Opening uses the same focal center before and after singing starts. The viewport fits
  // oversized opening lines by reducing their size rather than moving them to the cover edge.
  const offset =
    openingFocalCenter === undefined
      ? anchorTop - first.offset - firstInkOffset
      : openingFocalCenter - lastRequired.offset - lastRequired.height / 2
  const actualAnchorTop = first.offset + firstInkOffset + offset
  const requiredHeight = lastRequired.offset + lastRequired.height - first.offset - firstInkOffset
  let endIndex = startIndex - 1
  for (let index = startIndex; index < metrics.length; index++) {
    const bottom = metrics[index].offset + metrics[index].height + offset + WHOLE_LYRIC_SHADOW_GAP
    if (bottom > viewportHeight) break
    endIndex = index
  }
  return { offset, endIndex, requiredHeight, anchorTop: actualAnchorTop }
}

export interface WholeLyricsFitOptions {
  startIndex: number
  currentIndex: number
  anchorTop: number
  viewportHeight: number
  firstInkOffset: number
  activeScale: number
  openingFocalCenter?: number
  preludeTop?: number
}

/** Resolve already scaled browser metrics, retaining the glyph's original ink inset. */
export function resolveWholeLyricsFittedWindow(
  metrics: readonly WholeLyricMetric[],
  fit: number,
  options: WholeLyricsFitOptions,
) {
  const { startIndex, currentIndex, anchorTop, viewportHeight, firstInkOffset, activeScale } =
    options
  return resolveWholeLyricsWindow(
    metrics,
    startIndex,
    currentIndex,
    anchorTop,
    viewportHeight,
    firstInkOffset * fit * (startIndex === currentIndex ? 1 : 1 / activeScale),
    options.openingFocalCenter,
  )
}

function fitRatio(
  layout: ReturnType<typeof resolveWholeLyricsWindow>,
  fit: number,
  options: WholeLyricsFitOptions,
): number {
  const { openingFocalCenter, viewportHeight, anchorTop, preludeTop } = options
  if (openingFocalCenter === undefined)
    return layout.requiredHeight > 0
      ? (viewportHeight - layout.anchorTop - WHOLE_LYRIC_SHADOW_GAP) / layout.requiredHeight
      : 1
  const top = preludeTop === undefined ? layout.anchorTop : preludeTop * fit + layout.offset
  const head = openingFocalCenter - top
  const tail = layout.anchorTop + layout.requiredHeight - openingFocalCenter
  return Math.min(
    head > 0 ? (openingFocalCenter - anchorTop - WHOLE_LYRIC_OPENING_GAP) / head : 1,
    tail > 0 ? (viewportHeight - WHOLE_LYRIC_SHADOW_GAP - openingFocalCenter) / tail : 1,
  )
}

/** Solve in memory so the DOM is measured only before and after fitting. */
export function resolveWholeLyricsFit(
  naturalMetrics: readonly WholeLyricMetric[],
  options: WholeLyricsFitOptions,
) {
  let fit = 1
  let layout = { offset: 0, endIndex: -1, requiredHeight: 0, anchorTop: options.anchorTop }
  for (let attempt = 0; attempt < 16; attempt++) {
    const metrics = naturalMetrics.map(({ offset, height }) => ({
      offset: offset * fit,
      height: height * fit,
    }))
    layout = resolveWholeLyricsFittedWindow(metrics, fit, options)
    const ratio = fitRatio(layout, fit, options)
    // Floating-point residue at a solved boundary must not cause another 10% shrink.
    if (ratio >= 1 - 1e-6 || ratio <= 0 || attempt === 15) break
    fit *= Math.min(0.9, ratio)
  }
  return { fit, layout }
}
