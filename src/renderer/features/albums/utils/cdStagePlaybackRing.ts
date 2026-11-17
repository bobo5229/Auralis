import { animateFrames } from '@renderer/shared/animation/motion'
import { cdPlaybackWavePath } from './cdPlaybackWave'
import type { CdStageNode } from './cdStageResources'

const RING_DRAW_DURATION_SECONDS = 3

type PlaybackRingNode = Pick<
  CdStageNode,
  'waveRing' | 'waveTrack' | 'waveProgress' | 'wavePaths' | 'waveSeed'
>

export interface CdPlaybackRingState {
  visible: boolean
  playing: boolean
  progress: number
  accent: string
}

/** Owns playback-ring drawing, pulse clocks and their cancellation. */
export function createCdStagePlaybackRing(
  nodes: () => Iterable<PlaybackRingNode>,
  focusedNode: () => PlaybackRingNode | undefined,
  reducedMotion: () => boolean,
) {
  let playback: CdPlaybackRingState = {
    visible: false,
    playing: false,
    progress: 0,
    accent: '#62625b',
  }
  let cancelWaveAnimation: (() => void) | null = null
  let waveElapsed = 0
  let waveFrameElapsed = 0
  let ringDrawElapsed = 0
  let ringDrawSettled = false

  function stopWaveAnimation(): void {
    cancelWaveAnimation?.()
    cancelWaveAnimation = null
    waveFrameElapsed = 0
  }

  function sync(): void {
    const activeNode = playback.visible ? focusedNode() : undefined
    for (const node of nodes()) {
      if (!node.waveRing || !node.waveProgress || !node.waveTrack) continue
      const visible = node === activeNode
      const opacity = visible ? '1' : '0'
      if (node.waveRing.style.opacity !== opacity) node.waveRing.style.opacity = opacity
      if (visible) {
        if (node.waveProgress.style.stroke !== playback.accent)
          node.waveProgress.style.stroke = playback.accent
        const progress = String(1 - playback.progress)
        if (node.waveProgress.getAttribute('stroke-dashoffset') !== progress)
          node.waveProgress.setAttribute('stroke-dashoffset', progress)
      } else if (node.waveTrack.getAttribute('stroke-dashoffset') !== '1') {
        node.waveTrack.setAttribute('stroke-dashoffset', '1')
      }
    }
    if (!activeNode) {
      reset()
      return
    }
    // Decorative loops stop while hidden; the playback clock still supplies progress.
    if (document.hidden) {
      stopWaveAnimation()
      return
    }
    if (reducedMotion()) {
      ringDrawSettled = true
      activeNode.waveTrack?.setAttribute('stroke-dashoffset', '0')
    } else if (ringDrawSettled) {
      activeNode.waveTrack?.setAttribute('stroke-dashoffset', '0')
    }

    const needsDraw = !ringDrawSettled && !reducedMotion()
    const needsPulse = Boolean(activeNode.wavePaths && playback.playing && !reducedMotion())

    if (!needsDraw && !needsPulse) {
      stopWaveAnimation()
      return
    }
    if (cancelWaveAnimation) return

    cancelWaveAnimation = animateFrames((seconds) => {
      const node = focusedNode()
      if (!node || !playback.visible) {
        cancelWaveAnimation = null
        return false
      }

      // 1. Advance the 3-second ease-out draw animation (continues regardless of pause)
      if (!ringDrawSettled && !reducedMotion()) {
        ringDrawElapsed += seconds
        const p = Math.min(1, ringDrawElapsed / RING_DRAW_DURATION_SECONDS)
        const eased = 1 - (1 - p) ** 3
        node.waveTrack?.setAttribute('stroke-dashoffset', String(1 - eased))
        if (p >= 1 || ringDrawElapsed >= RING_DRAW_DURATION_SECONDS - 1e-4) {
          ringDrawSettled = true
          node.waveTrack?.setAttribute('stroke-dashoffset', '0')
        }
      }

      // 2. If drawing is done and either paused or reduced-motion, halt the animation loop
      if (ringDrawSettled && (!playback.playing || reducedMotion())) {
        cancelWaveAnimation = null
        return false
      }

      // 3. Throttle continuous playback waveform pulsation to 30fps
      if (playback.playing && !reducedMotion()) {
        waveElapsed += seconds
        waveFrameElapsed += seconds
        if (waveFrameElapsed >= 1 / 30) {
          waveFrameElapsed %= 1 / 30
          const path = cdPlaybackWavePath(node.waveSeed, waveElapsed, true)
          node.wavePaths?.forEach((element) => element.setAttribute('d', path))
        }
      }

      return true
    })
  }

  // Preserve pulse phase across focus changes, as across pause/resume.
  function reset(): void {
    stopWaveAnimation()
    ringDrawElapsed = 0
    ringDrawSettled = false
  }

  return {
    sync,
    reset,
    setPlayback(next: CdPlaybackRingState): void {
      playback = {
        ...next,
        progress: Math.max(0, Math.min(1, Number.isFinite(next.progress) ? next.progress : 0)),
      }
      sync()
    },
  }
}
