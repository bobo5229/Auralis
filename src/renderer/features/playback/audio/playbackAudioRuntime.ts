import { GaplessAudioEngine } from './gaplessAudioEngine'
import type { AudioDecodeProbe, AudioResource } from '@shared/types/audioDecode'

type StartOptions = { preferGapless: boolean; decodeProbe?: AudioDecodeProbe | null }
type NextOptions = {
  trimBoundarySilence: boolean
  softTransition?: boolean
  softTransitionDurationSeconds?: number
  decodeProbe?: AudioDecodeProbe | null
}

export interface PlaybackAudioSnapshot {
  kind: 'html-audio' | 'gapless' | 'mpv' | 'idle'
  trackId: number | null
  currentTime: number
  duration: number
  isPlaying: boolean
  hasCurrentData: boolean
}

export interface PlaybackAudioCallbacks {
  onTimeUpdate: (snapshot: { currentTime: number; duration: number }) => void
  onDurationChange: (duration: number) => void
  onPlayingChange: (isPlaying: boolean) => void
  onEnded: (nextTrackId: number | null) => void
  onError: (error: {
    detail: string
    errorCode: number | null
    networkState?: number
    readyState?: number
    error?: Error | MediaError | null
  }) => void
  onSeeking?: () => void
  onSeeked?: () => void
  onBufferingChange?: (buffering: boolean) => void
}

export interface PlaybackAudioRuntimeOptions {
  audio?: HTMLAudioElement
  gaplessEngine?: GaplessAudioEngine
  acquireReadLease?: (trackId: number) => Promise<{ leaseId: string }>
  releaseReadLease?: (leaseId: string) => Promise<unknown> | void
}

export type PlaybackSource = 'native' | AudioResource

export interface PlaybackAudioRuntime extends Omit<
  WebPlaybackAudioRuntime,
  'start' | 'scheduleNext'
> {
  prepareStart(trackId: number, preferGapless: boolean): Promise<PlaybackSource>
  prepareNext(trackId: number): Promise<PlaybackSource>
  start(trackId: number, source: PlaybackSource, options: { preferGapless: boolean }): Promise<void>
  scheduleNext(
    trackId: number,
    source: PlaybackSource,
    options: Omit<NextOptions, 'decodeProbe'>,
  ): Promise<boolean>
}

export interface WebPlaybackAudioRuntime {
  start(trackId: number, url: string, options: StartOptions): Promise<void>
  resume(): Promise<void>
  pause(): void
  seek(time: number): Promise<void>
  setVolume(volume: number, muted: boolean): void
  scheduleNext(trackId: number, url: string, options: NextOptions): Promise<boolean>
  cancelScheduledNext(): void
  /** A replacement may pause and retain native output until start(); clear() fully stops it. */
  clear(options?: { replacing?: boolean }): void
  getSnapshot(): PlaybackAudioSnapshot
  dispose(): void
}

function describeMediaError(code: number): string {
  switch (code) {
    case MediaError.MEDIA_ERR_ABORTED:
      return 'fetch aborted'
    case MediaError.MEDIA_ERR_NETWORK:
      return 'network or protocol error'
    case MediaError.MEDIA_ERR_DECODE:
      return 'decode failed or unsupported/corrupt media'
    case MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED:
      return 'source not supported'
    default:
      return 'unknown media error'
  }
}

export function createPlaybackAudioRuntime(
  callbacks: PlaybackAudioCallbacks,
  options?: PlaybackAudioRuntimeOptions,
): WebPlaybackAudioRuntime {
  const audio = options?.audio ?? new Audio()
  const acquireReadLease =
    options?.acquireReadLease ??
    (typeof window !== 'undefined' && window.auralis?.playback?.acquireReadLease
      ? (trackId: number) => window.auralis.playback.acquireReadLease(trackId)
      : undefined)
  const releaseReadLease =
    options?.releaseReadLease ??
    (typeof window !== 'undefined' && window.auralis?.playback?.releaseReadLease
      ? (leaseId: string) => window.auralis.playback.releaseReadLease(leaseId)
      : undefined)

  let activeBackend: 'html-audio' | 'gapless' | 'idle' = 'idle'
  // Includes decoding before the gapless backend becomes active.
  let ownsGapless = false
  let currentTrackId: number | null = null
  let isDisposed = false
  let htmlAudioLeaseId: string | null = null
  let htmlTimeFrame = 0
  let lastHtmlSnapshotAt = -Infinity

  function stopHtmlTimeUpdates(): void {
    if (htmlTimeFrame) cancelAnimationFrame(htmlTimeFrame)
    htmlTimeFrame = 0
    lastHtmlSnapshotAt = -Infinity
  }

  // timeupdate can be ~4 Hz. Publish the actual media position at up to 20 Hz;
  // all consumers retain the same playback clock, with no wall-clock interpolation.
  function startHtmlTimeUpdates(): void {
    if (
      htmlTimeFrame ||
      isDisposed ||
      activeBackend !== 'html-audio' ||
      audio.paused ||
      audio.ended
    )
      return
    const session = activeSessionId
    const tick = (now: number): void => {
      if (session !== activeSessionId) return
      htmlTimeFrame = 0
      if (isDisposed || activeBackend !== 'html-audio' || audio.paused || audio.ended) return
      if (now - lastHtmlSnapshotAt >= 50) {
        lastHtmlSnapshotAt = now
        onTimeUpdate()
      }
      if (
        session === activeSessionId &&
        !isDisposed &&
        activeBackend === 'html-audio' &&
        !audio.paused &&
        !audio.ended
      )
        htmlTimeFrame = requestAnimationFrame(tick)
    }
    htmlTimeFrame = requestAnimationFrame(tick)
  }

  const gaplessEngine =
    options?.gaplessEngine ??
    new GaplessAudioEngine({
      acquireReadLease,
      releaseReadLease,
      onCurrentEnded: (nextTrackId) => {
        if (activeBackend === 'gapless') {
          if (nextTrackId !== null) {
            currentTrackId = nextTrackId
          } else {
            currentTrackId = null
            activeBackend = 'idle'
          }
          callbacks.onEnded(nextTrackId)
        }
      },
      onPlaybackStateChange: (isPlaying) => {
        if (activeBackend === 'gapless') {
          callbacks.onPlayingChange(isPlaying)
        }
      },
      onTimeUpdate: ({ currentTime, duration }) => {
        if (activeBackend === 'gapless') {
          callbacks.onTimeUpdate({ currentTime, duration })
        }
      },
    })

  // --- HTMLAudio Event Listeners ---

  const onLoadedMetadata = () => {
    if (activeBackend !== 'html-audio') return
    callbacks.onDurationChange(audio.duration)
  }

  const onDurationChange = () => {
    if (activeBackend !== 'html-audio') return
    callbacks.onDurationChange(audio.duration)
  }

  const onTimeUpdate = () => {
    if (activeBackend !== 'html-audio') return
    callbacks.onTimeUpdate({ currentTime: audio.currentTime, duration: audio.duration })
  }

  const onPlay = () => {
    if (activeBackend !== 'html-audio') return
    callbacks.onPlayingChange(true)
    startHtmlTimeUpdates()
  }

  const onPause = () => {
    if (activeBackend !== 'html-audio') return
    stopHtmlTimeUpdates()
    onTimeUpdate()
    callbacks.onPlayingChange(false)
  }

  const onSeeking = () => {
    if (activeBackend !== 'html-audio') return
    callbacks.onSeeking?.()
  }

  const onSeeked = () => {
    if (activeBackend !== 'html-audio') return
    callbacks.onSeeked?.()
  }

  const onWaiting = () => {
    if (activeBackend !== 'html-audio') return
    stopHtmlTimeUpdates()
    callbacks.onBufferingChange?.(true)
  }

  const onPlaying = () => {
    if (activeBackend !== 'html-audio') return
    callbacks.onBufferingChange?.(false)
    startHtmlTimeUpdates()
  }

  const onCanPlay = () => {
    if (activeBackend !== 'html-audio') return
    callbacks.onBufferingChange?.(false)
    startHtmlTimeUpdates()
  }

  const onEnded = () => {
    if (activeBackend !== 'html-audio') return
    stopHtmlTimeUpdates()
    if (htmlAudioLeaseId) {
      releaseReadLease?.(htmlAudioLeaseId)
      htmlAudioLeaseId = null
    }
    callbacks.onEnded(null)
  }

  const onError = () => {
    if (activeBackend !== 'html-audio') return
    stopHtmlTimeUpdates()
    if (htmlAudioLeaseId) {
      releaseReadLease?.(htmlAudioLeaseId)
      htmlAudioLeaseId = null
    }
    const mediaError = audio.error
    const detail = mediaError
      ? `${describeMediaError(mediaError.code)} (${mediaError.code})`
      : 'unknown media error'
    callbacks.onError({
      detail,
      errorCode: mediaError?.code ?? null,
      networkState: audio.networkState,
      readyState: audio.readyState,
      error: mediaError,
    })
  }

  audio.addEventListener('loadedmetadata', onLoadedMetadata)
  audio.addEventListener('durationchange', onDurationChange)
  audio.addEventListener('timeupdate', onTimeUpdate)
  audio.addEventListener('play', onPlay)
  audio.addEventListener('pause', onPause)
  audio.addEventListener('seeking', onSeeking)
  audio.addEventListener('seeked', onSeeked)
  // HTMLMediaElement can continue playing buffered audio during a network stall.
  // Only waiting signals that playback has actually run out of data.
  audio.addEventListener('waiting', onWaiting)
  audio.addEventListener('playing', onPlaying)
  audio.addEventListener('canplay', onCanPlay)
  audio.addEventListener('ended', onEnded)
  audio.addEventListener('error', onError)

  let activeSessionId = 0
  let htmlAudioLeaseRequest: { session: number; promise: Promise<boolean> } | null = null

  // Ended releases the old reader. Replaying or seeking must acquire a new
  // read lease before touching the media again.
  async function ensureHtmlAudioLease(session: number): Promise<boolean> {
    const isCurrent = () =>
      !isDisposed && session === activeSessionId && activeBackend === 'html-audio'
    if (!isCurrent() || currentTrackId === null) return false
    if (htmlAudioLeaseId || !acquireReadLease) return true
    if (htmlAudioLeaseRequest?.session === session) return htmlAudioLeaseRequest.promise
    const trackId = currentTrackId
    const request = {
      session,
      promise: (async () => {
        try {
          const lease = await acquireReadLease(trackId)
          if (!isCurrent()) {
            releaseReadLease?.(lease.leaseId)
            return false
          }
          htmlAudioLeaseId = lease.leaseId
          return true
        } catch (error) {
          if (!isCurrent()) return false
          throw error
        }
      })(),
    }
    htmlAudioLeaseRequest = request
    try {
      return await request.promise
    } finally {
      if (htmlAudioLeaseRequest === request) htmlAudioLeaseRequest = null
    }
  }

  function clearHtmlAudio(): void {
    if (htmlAudioLeaseId) {
      releaseReadLease?.(htmlAudioLeaseId)
      htmlAudioLeaseId = null
    }
    if (!audio.src) return
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
  }

  function clear(): void {
    stopHtmlTimeUpdates()
    activeSessionId += 1
    currentTrackId = null
    activeBackend = 'idle'
    if (ownsGapless) {
      ownsGapless = false
      gaplessEngine.cancel()
    }
    clearHtmlAudio()
  }

  async function start(trackId: number, url: string, startOptions: StartOptions): Promise<void> {
    if (isDisposed) return
    clear()
    const startSessionId = ++activeSessionId
    currentTrackId = trackId

    if (startOptions.preferGapless) {
      ownsGapless = true
      const started = await gaplessEngine
        .start(trackId, url, 0, startOptions.decodeProbe)
        .catch(() => false)
      // If a newer start() or clear() occurred while gapless was starting, abort immediately.
      if (startSessionId !== activeSessionId) {
        return
      }

      if (started) {
        activeBackend = 'gapless'
        const snapshot = gaplessEngine.getSnapshot()
        callbacks.onDurationChange(snapshot.duration)
        callbacks.onTimeUpdate({
          currentTime: snapshot.currentTime,
          duration: snapshot.duration,
        })
        callbacks.onPlayingChange(snapshot.isPlaying)
        return
      }
      ownsGapless = false
      gaplessEngine.cancel()
    }

    // Guard against race conditions before HTMLAudio fallback.
    if (startSessionId !== activeSessionId) {
      return
    }

    activeBackend = 'html-audio'
    if (!(await ensureHtmlAudioLease(startSessionId)) || startSessionId !== activeSessionId) return

    audio.src = url
    audio.currentTime = 0
    try {
      await audio.play()
    } catch (error) {
      if (startSessionId !== activeSessionId) return
      throw error
    }
  }

  async function resume(): Promise<void> {
    if (activeBackend === 'gapless') {
      await gaplessEngine.play()
      return
    }
    if (activeBackend === 'html-audio') {
      const session = activeSessionId
      if (!(await ensureHtmlAudioLease(session)) || session !== activeSessionId) return
      await audio.play()
      return
    }
  }

  function pause(): void {
    // A pending gapless start has not selected a backend yet. Cancel it as
    // well as its HTMLAudio fallback; pausing an idle backend alone is a no-op.
    if (activeBackend === 'idle') {
      clear()
      return
    }
    activeSessionId += 1
    if (activeBackend === 'gapless') {
      gaplessEngine.pause()
      return
    }
    if (activeBackend === 'html-audio') {
      audio.pause()
      return
    }
  }

  async function seek(time: number): Promise<void> {
    if (activeBackend === 'gapless') {
      await gaplessEngine.seek(time)
      return
    }
    if (activeBackend === 'html-audio') {
      const session = activeSessionId
      if (!(await ensureHtmlAudioLease(session)) || session !== activeSessionId) return
      audio.currentTime = time
      return
    }
  }

  function setVolume(volume: number, muted: boolean): void {
    audio.volume = volume
    audio.muted = muted
    gaplessEngine.setVolume(volume, muted)
  }

  async function scheduleNext(
    trackId: number,
    url: string,
    scheduleOptions: NextOptions,
  ): Promise<boolean> {
    if (isDisposed || activeBackend !== 'gapless') return false
    return gaplessEngine.scheduleNext(trackId, url, scheduleOptions).catch(() => false)
  }

  function cancelScheduledNext(): void {
    gaplessEngine.cancelScheduledNext()
  }

  function getSnapshot(): PlaybackAudioSnapshot {
    if (activeBackend === 'gapless') {
      const gSnapshot = gaplessEngine.getSnapshot()
      return {
        kind: 'gapless',
        trackId: currentTrackId,
        currentTime: gSnapshot.currentTime,
        duration: gSnapshot.duration,
        isPlaying: gSnapshot.isPlaying,
        hasCurrentData: true,
      }
    }

    if (activeBackend === 'html-audio') {
      const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0
      const isPlaying = !audio.paused && !audio.ended
      const hasCurrentData = audio.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
      return {
        kind: 'html-audio',
        trackId: currentTrackId,
        currentTime: audio.currentTime,
        duration: dur,
        isPlaying,
        hasCurrentData,
      }
    }

    return {
      kind: 'idle',
      trackId: null,
      currentTime: 0,
      duration: 0,
      isPlaying: false,
      hasCurrentData: false,
    }
  }

  function dispose(): void {
    if (isDisposed) return
    isDisposed = true
    clear()
    gaplessEngine.destroy()

    audio.removeEventListener('loadedmetadata', onLoadedMetadata)
    audio.removeEventListener('durationchange', onDurationChange)
    audio.removeEventListener('timeupdate', onTimeUpdate)
    audio.removeEventListener('play', onPlay)
    audio.removeEventListener('pause', onPause)
    audio.removeEventListener('seeking', onSeeking)
    audio.removeEventListener('seeked', onSeeked)
    audio.removeEventListener('waiting', onWaiting)
    audio.removeEventListener('playing', onPlaying)
    audio.removeEventListener('canplay', onCanPlay)
    audio.removeEventListener('ended', onEnded)
    audio.removeEventListener('error', onError)
  }

  return {
    start,
    resume,
    pause,
    seek,
    setVolume,
    scheduleNext,
    cancelScheduledNext,
    clear,
    getSnapshot,
    dispose,
  }
}
