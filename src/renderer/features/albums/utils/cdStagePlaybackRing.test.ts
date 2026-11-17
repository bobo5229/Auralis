import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCdStagePlaybackRing } from './cdStagePlaybackRing'
import { installStageDOM, stageClock, TestElement } from './cdStageTestSupport'

vi.mock('@renderer/shared/animation/motion', async () => {
  const { stageClock } = await import('./cdStageTestSupport')
  return { animateFrames: stageClock.animateFrames }
})

afterEach(() => {
  stageClock.reset()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

function setup() {
  const { document } = installStageDOM()
  const nodes = [0, 1].map((waveSeed) => {
    const waveTrack = new TestElement() as unknown as SVGPathElement
    const waveProgress = new TestElement() as unknown as SVGPathElement
    waveTrack.setAttribute('stroke-dashoffset', '1')
    return {
      waveSeed,
      waveRing: new TestElement() as unknown as SVGSVGElement,
      waveTrack,
      waveProgress,
      wavePaths: [waveTrack, waveProgress],
    }
  })
  const context = { focused: nodes[0] as (typeof nodes)[number] | undefined, reduced: false }
  const ring = createCdStagePlaybackRing(
    () => nodes,
    () => context.focused,
    () => context.reduced,
  )
  const playback = { visible: true, playing: true, progress: 0.25, accent: '#123456' }
  return { document, nodes, context, ring, playback }
}

describe('CD playback ring lifetime', () => {
  it('shares one clock across updates and freezes the pulse after pause while drawing completes', () => {
    const { ring, nodes, playback } = setup()
    ring.setPlayback(playback)
    stageClock.advance(60)
    const path = nodes[0].waveTrack.getAttribute('d')
    ring.setPlayback({ ...playback, playing: false, progress: 0.8 })
    ring.sync()
    expect(stageClock.size).toBe(1)
    expect(Number(nodes[0].waveProgress.getAttribute('stroke-dashoffset'))).toBeCloseTo(0.2)
    stageClock.advance(120)
    expect(nodes[0].waveTrack.getAttribute('stroke-dashoffset')).toBe('0')
    expect(nodes[0].waveTrack.getAttribute('d')).toBe(path)
    expect(stageClock.size).toBe(0)
  })

  it('suspends a partial draw while hidden and resumes without restarting it', () => {
    const { ring, nodes, playback, document } = setup()
    ring.setPlayback({ ...playback, playing: false })
    stageClock.advance(60)
    const offset = nodes[0].waveTrack.getAttribute('stroke-dashoffset')
    document.hidden = true
    ring.sync()
    expect(stageClock.size).toBe(0)
    stageClock.advance(240)
    expect(nodes[0].waveTrack.getAttribute('stroke-dashoffset')).toBe(offset)
    document.hidden = false
    ring.sync()
    stageClock.advance(120)
    expect(nodes[0].waveTrack.getAttribute('stroke-dashoffset')).toBe('0')
    expect(stageClock.size).toBe(0)
  })

  it('cancels on reset and starts a fresh draw for the next focused node', () => {
    const { ring, nodes, playback, context } = setup()
    ring.setPlayback(playback)
    stageClock.advance(90)
    expect(Number(nodes[0].waveTrack.getAttribute('stroke-dashoffset'))).toBeCloseTo(0.125)
    const path = nodes[0].waveTrack.getAttribute('d')
    ring.reset()
    ring.reset()
    expect(stageClock.size).toBe(0)
    stageClock.advance(240)
    expect(nodes[0].waveTrack.getAttribute('d')).toBe(path)
    context.focused = undefined
    ring.sync()
    expect(nodes[0].waveRing.style.opacity).toBe('0')
    expect(nodes[0].waveTrack.getAttribute('stroke-dashoffset')).toBe('1')
    context.focused = nodes[1]
    ring.sync()
    stageClock.advance(90)
    expect(nodes[1].waveRing.style.opacity).toBe('1')
    expect(Number(nodes[1].waveTrack.getAttribute('stroke-dashoffset'))).toBeCloseTo(0.125)
    ring.reset()
    expect(stageClock.size).toBe(0)
  })

  it('settles reduced motion immediately and clamps invalid playback progress', () => {
    const { ring, nodes, playback, context } = setup()
    ring.setPlayback(playback)
    stageClock.advance(30)
    context.reduced = true
    ring.sync()
    expect(nodes[0].waveTrack.getAttribute('stroke-dashoffset')).toBe('0')
    expect(stageClock.size).toBe(0)
    for (const [progress, expected] of [
      [NaN, '1'],
      [Infinity, '1'],
      [-1, '1'],
      [2, '0'],
    ]) {
      ring.setPlayback({ ...playback, progress: Number(progress) })
      expect(nodes[0].waveProgress.getAttribute('stroke-dashoffset')).toBe(expected)
    }
    ring.setPlayback({ ...playback, visible: false })
    expect(nodes[0].waveRing.style.opacity).toBe('0')
    expect(nodes[0].waveTrack.getAttribute('stroke-dashoffset')).toBe('1')
  })
})
