/** Shared by the magazine layout, virtual rows and keyboard/viewport positioning. */
export function resolveMostPlayedLayout(width: number, trackCount: number) {
  const count = Math.min(3, trackCount)
  const stacked = width > 0 && width < 560
  const compact = width > 0 && width < 800
  const gap = 20
  const inset = 20
  const contentHeight = stacked ? count * 128 + Math.max(0, count - 1) * gap : compact ? 292 : 340
  const height = count ? contentHeight + inset * 2 : 0
  const items = Array.from({ length: count }, (_, index) => ({
    top: inset + (stacked ? index * (128 + gap) : index === 2 ? (contentHeight + gap) / 2 : 0),
    height: stacked ? 128 : index === 0 || count === 2 ? contentHeight : (contentHeight - gap) / 2,
  }))
  return { height, items, stacked, compact, gap, inset, contentHeight }
}
