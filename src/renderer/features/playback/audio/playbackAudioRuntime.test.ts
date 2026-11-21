import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPlaybackAudioRuntime, type PlaybackAudioCallbacks } from './playbackAudioRuntime'

type MockGaplessOptions = {
  onCurrentEnded: (nextTrackId: number | null) => void
  onPlaybackStateChange: (isPlaying: boolean) => void
  onTimeUpdate: (snapshot: { currentTime: number; duration: number }) => void
}

let latestGaplessInstance: { simulateEnded: (id: number | null) => void } | null = null

vi.mock('./gaplessAudioEngine', () => ({
  GaplessAudioEngine: class {
    private active = false
    private playing = false
    private readonly options: MockGaplessOptions
    startShouldFail = false

    constructor(options: MockGaplessOptions) {
      this.options = options
      latestGaplessInstance = this as unknown as { simulateEnded: (id: number | null) => void }
    }

    get isActive(): boolean {
      return this.active
    }

    getSnapshot(): { currentTime: number; duration: number; isPlaying: boolean } {
      return { currentTime: 10, duration: 180, isPlaying: this.playing }
    }

    setVolume(): void {}

    async start(): Promise<boolean> {
      if (this.startShouldFail) return false
      this.active = true
      this.playing = true
      this.options.onPlaybackStateChange(true)
      return true
    }

    async scheduleNext(): Promise<boolean> {
      return true
    }

    async play(): Promise<void> {
      if (!this.active) return
      this.playing = true
      this.options.onPlaybackStateChange(true)
    }

    pause(): void {
      this.playing = false
      this.options.onPlaybackStateChange(false)
    }

    cancel(): void {
      this.active = false
      this.playing = false
    }

    cancelScheduledNext(): void {}

    async seek(): Promise<void> {}

    simulateEnded(nextTrackId: number | null): void {
      this.options.onCurrentEnded(nextTrackId)
    }

    destroy(): void {
      this.active = false
      this.playing = false
    }
  },
}))

class TestAudio {
  private readonly listeners = new Map<string, Set<() => void>>()
  private currentSrc = ''

  paused = true
  ended = false
  readyState = 4
  networkState = 1
  currentTime = 0
  duration = 120
  volume = 1
  muted = false
  error: MediaError | null = null

  get src(): string {
    return this.currentSrc
  }

  set src(value: string) {
    this.currentSrc = value
    this.ended = false
    this.error = null
  }

  addEventListener(type: string, listener: () => void): void {
    const listeners = this.listeners.get(type) ?? new Set<() => void>()
    listeners.add(listener)
    this.listeners.set(type, listeners)
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener)
  }

  dispatch(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener()
  }

  async play(): Promise<void> {
    this.paused = false
    this.dispatch('play')
  }

  pause(): void {
    this.paused = true
    this.dispatch('pause')
  }

  load(): void {
    this.currentTime = 0
  }

  removeAttribute(name: string): void {
    if (name === 'src') this.currentSrc = ''
  }
}

describe('PlaybackAudioRuntime', () => {
  let callbacks: PlaybackAudioCallbacks
  let testAudio: TestAudio
  let frames: Map<number, FrameRequestCallback>

  beforeEach(() => {
    frames = new Map()
    let nextFrame = 1
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn((callback: FrameRequestCallback) => {
        const id = nextFrame++
        frames.set(id, callback)
        return id
      }),
    )
    vi.stubGlobal(
      'cancelAnimationFrame',
      vi.fn((id: number) => frames.delete(id)),
    )
    Object.defineProperty(globalThis, 'HTMLMediaElement', {
      configurable: true,
      value: { HAVE_CURRENT_DATA: 2 },
    })
    Object.defineProperty(globalThis, 'MediaError', {
      configurable: true,
      value: {
        MEDIA_ERR_ABORTED: 1,
        MEDIA_ERR_NETWORK: 2,
        MEDIA_ERR_DECODE: 3,
        MEDIA_ERR_SRC_NOT_SUPPORTED: 4,
      },
    })

    testAudio = new TestAudio()
    callbacks = {
      onTimeUpdate: vi.fn(),
      onDurationChange: vi.fn(),
      onPlayingChange: vi.fn(),
      onEnded: vi.fn(),
      onError: vi.fn(),
      onSeeking: vi.fn(),
      onSeeked: vi.fn(),
      onBufferingChange: vi.fn(),
    }
  })

  afterEach(() => vi.unstubAllGlobals())

  it('a direct Web start unloads its predecessor and releases its lease exactly once', async () => {
    const release = vi.fn()
    const unload = vi.spyOn(testAudio, 'load')
    const runtime = createPlaybackAudioRuntime(callbacks, {
      audio: testAudio as unknown as HTMLAudioElement,
      acquireReadLease: async (id) => ({ leaseId: String(id) }),
      releaseReadLease: release,
    })
    await runtime.start(1, 'audio://1', { preferGapless: false })
    await runtime.start(2, 'audio://2', { preferGapless: false })
    expect(unload).toHaveBeenCalledOnce()
    expect(release).toHaveBeenCalledExactlyOnceWith('1')
    expect(testAudio.src).toBe('audio://2')
    runtime.clear()
    runtime.clear()
    expect(unload).toHaveBeenCalledTimes(2)
    expect(release.mock.calls).toEqual([['1'], ['2']])
    runtime.dispose()
  })

  it('keeps sampling buffered playback after a fetch stall until playback actually waits', async () => {
    const runtime = createPlaybackAudioRuntime(callbacks, {
      audio: testAudio as unknown as HTMLAudioElement,
    })
    await runtime.start(1, 'audio://1', { preferGapless: false })
    testAudio.dispatch('stalled')
    expect(testAudio.paused).toBe(false)
    expect(frames.size).toBe(1)
    for (const now of [50, 100, 150]) {
      testAudio.currentTime = now / 1000
      const pending = [...frames.values()]
      frames.clear()
      pending.forEach((callback) => callback(now))
      expect(callbacks.onTimeUpdate).toHaveBeenLastCalledWith({
        currentTime: now / 1000,
        duration: 120,
      })
      expect(frames.size).toBe(1)
    }
    testAudio.dispatch('waiting')
    expect(frames.size).toBe(0)
    testAudio.dispatch('stalled')
    expect(frames.size).toBe(0)
    testAudio.dispatch('playing')
    expect(frames.size).toBe(1)
    runtime.pause()
    expect(frames.size).toBe(0)
    await runtime.resume()
    expect(frames.size).toBe(1)
    runtime.dispose()
    expect(frames.size).toBe(0)
  })

  it('samples actual HTML media time, throttles updates and stops across buffering, pause and replacement', async () => {
    const runtime = createPlaybackAudioRuntime(callbacks, {
      audio: testAudio as unknown as HTMLAudioElement,
    })
    const frame = (now: number) => {
      const pending = [...frames.values()]
      frames.clear()
      pending.forEach((callback) => callback(now))
    }
    await runtime.start(1, 'audio://1', { preferGapless: false })
    expect(frames.size).toBe(1)
    testAudio.currentTime = 0.123
    frame(10)
    expect(callbacks.onTimeUpdate).toHaveBeenLastCalledWith({ currentTime: 0.123, duration: 120 })
    vi.mocked(callbacks.onTimeUpdate).mockClear()
    testAudio.currentTime = 0.2
    frame(30)
    expect(callbacks.onTimeUpdate).not.toHaveBeenCalled()
    frame(65)
    expect(callbacks.onTimeUpdate).toHaveBeenLastCalledWith({ currentTime: 0.2, duration: 120 })
    testAudio.dispatch('waiting')
    expect(frames.size).toBe(0)
    testAudio.dispatch('playing')
    expect(frames.size).toBe(1)
    runtime.pause()
    expect(frames.size).toBe(0)
    await runtime.resume()
    expect(frames.size).toBe(1)
    const staleFrame = [...frames.values()][0]
    await runtime.start(2, 'audio://2', { preferGapless: true })
    expect(frames.size).toBe(0)
    vi.mocked(callbacks.onTimeUpdate).mockClear()
    staleFrame(100)
    expect(callbacks.onTimeUpdate).not.toHaveBeenCalled()
    await runtime.start(3, 'audio://3', { preferGapless: false })
    expect(frames.size).toBe(1)
    runtime.dispose()
    expect(frames.size).toBe(0)
  })

  it('starts with gapless backend when preferGapless is true', async () => {
    const runtime = createPlaybackAudioRuntime(callbacks, {
      audio: testAudio as unknown as HTMLAudioElement,
    })
    await runtime.start(1, 'audio://1', { preferGapless: true })

    const snapshot = runtime.getSnapshot()
    expect(snapshot.kind).toBe('gapless')
    expect(snapshot.trackId).toBe(1)
    expect(callbacks.onPlayingChange).toHaveBeenCalledWith(true)
  })

  it('updates currentTrackId when gapless advances across boundary to nextTrackId', async () => {
    const runtime = createPlaybackAudioRuntime(callbacks, {
      audio: testAudio as unknown as HTMLAudioElement,
    })
    await runtime.start(1, 'audio://1', { preferGapless: true })
    expect(runtime.getSnapshot().trackId).toBe(1)

    // Simulate boundary crossing to Track 2
    latestGaplessInstance!.simulateEnded(2)

    // Snapshot trackId MUST now be 2
    expect(runtime.getSnapshot().trackId).toBe(2)
    expect(callbacks.onEnded).toHaveBeenCalledWith(2)
  })

  it('starts with HTMLAudio directly when preferGapless is false', async () => {
    const runtime = createPlaybackAudioRuntime(callbacks, {
      audio: testAudio as unknown as HTMLAudioElement,
    })
    await runtime.start(2, 'audio://2', { preferGapless: false })

    const snapshot = runtime.getSnapshot()
    expect(snapshot.kind).toBe('html-audio')
    expect(snapshot.trackId).toBe(2)
    expect(testAudio.src).toBe('audio://2')
    expect(testAudio.paused).toBe(false)
  })

  it('falls back to HTMLAudio when preferGapless is true but gaplessEngine.start returns false', async () => {
    const runtime = createPlaybackAudioRuntime(callbacks, {
      audio: testAudio as unknown as HTMLAudioElement,
    })

    const { GaplessAudioEngine } = await import('./gaplessAudioEngine')
    vi.spyOn(GaplessAudioEngine.prototype, 'start').mockResolvedValueOnce(false)

    await runtime.start(3, 'audio://3', { preferGapless: true })

    const snapshot = runtime.getSnapshot()
    expect(snapshot.kind).toBe('html-audio')
    expect(snapshot.trackId).toBe(3)
    expect(testAudio.src).toBe('audio://3')
    expect(testAudio.paused).toBe(false)
  })

  it('routes pause, resume, seek, and setVolume', async () => {
    const runtime = createPlaybackAudioRuntime(callbacks, {
      audio: testAudio as unknown as HTMLAudioElement,
    })
    await runtime.start(2, 'audio://2', { preferGapless: false })

    runtime.pause()
    expect(testAudio.paused).toBe(true)

    await runtime.resume()
    expect(testAudio.paused).toBe(false)

    await runtime.seek(30)
    expect(testAudio.currentTime).toBe(30)

    runtime.setVolume(0.5, true)
    expect(testAudio.volume).toBe(0.5)
    expect(testAudio.muted).toBe(true)
  })

  it('dispatches HTMLAudio events when html-audio backend is active', async () => {
    const runtime = createPlaybackAudioRuntime(callbacks, {
      audio: testAudio as unknown as HTMLAudioElement,
    })

    // Before start -> events must not be dispatched
    testAudio.dispatch('waiting')
    expect(callbacks.onBufferingChange).not.toHaveBeenCalled()

    // Start with HTMLAudio
    await runtime.start(10, 'audio://10', { preferGapless: false })

    testAudio.duration = 240
    testAudio.dispatch('durationchange')
    expect(callbacks.onDurationChange).toHaveBeenCalledWith(240)

    testAudio.currentTime = 45
    testAudio.dispatch('timeupdate')
    expect(callbacks.onTimeUpdate).toHaveBeenCalledWith({ currentTime: 45, duration: 240 })

    testAudio.dispatch('waiting')
    expect(callbacks.onBufferingChange).toHaveBeenCalledWith(true)

    testAudio.dispatch('playing')
    expect(callbacks.onBufferingChange).toHaveBeenCalledWith(false)

    testAudio.dispatch('ended')
    expect(callbacks.onEnded).toHaveBeenCalledWith(null)
  })

  it('reacquires a reader before seeking and replaying an ended HTML source', async () => {
    let grant!: (lease: { leaseId: string }) => void
    const acquire = vi
      .fn()
      .mockResolvedValueOnce({ leaseId: 'first' })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            grant = resolve
          }),
      )
    const release = vi.fn()
    const runtime = createPlaybackAudioRuntime(callbacks, {
      audio: testAudio as unknown as HTMLAudioElement,
      acquireReadLease: acquire,
      releaseReadLease: release,
    })
    await runtime.start(1, 'audio://1', { preferGapless: false })
    testAudio.currentTime = 120
    testAudio.paused = true
    testAudio.dispatch('ended')
    expect(release).toHaveBeenCalledWith('first')
    const seek = runtime.seek(0)
    const resume = runtime.resume()
    await Promise.resolve()
    expect(testAudio.currentTime).toBe(120)
    expect(testAudio.paused).toBe(true)
    expect(acquire).toHaveBeenCalledTimes(2)
    grant({ leaseId: 'replay' })
    await Promise.all([seek, resume])
    expect(testAudio.currentTime).toBe(0)
    expect(testAudio.paused).toBe(false)
    runtime.dispose()
    expect(release.mock.calls.map(([id]) => id)).toEqual(['first', 'replay'])
  })

  it.each(['pause', 'switch', 'dispose'] as const)(
    'releases a late replay lease after %s without resuming the old track',
    async (action) => {
      let grant!: (lease: { leaseId: string }) => void
      const acquire = vi
        .fn()
        .mockResolvedValueOnce({ leaseId: 'first' })
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              grant = resolve
            }),
        )
        .mockResolvedValue({ leaseId: 'replacement' })
      const release = vi.fn()
      const play = vi.spyOn(testAudio, 'play')
      const runtime = createPlaybackAudioRuntime(callbacks, {
        audio: testAudio as unknown as HTMLAudioElement,
        acquireReadLease: acquire,
        releaseReadLease: release,
      })
      await runtime.start(1, 'audio://1', { preferGapless: false })
      testAudio.paused = true
      testAudio.dispatch('ended')
      const pending = runtime.resume()
      if (action === 'pause') runtime.pause()
      if (action === 'dispose') runtime.dispose()
      if (action === 'switch') await runtime.start(2, 'audio://2', { preferGapless: false })
      const plays = play.mock.calls.length
      grant({ leaseId: 'late' })
      await pending
      expect(play).toHaveBeenCalledTimes(plays)
      expect(release).toHaveBeenCalledWith('late')
      if (action === 'switch') expect(testAudio.src).toBe('audio://2')
      else expect(testAudio.paused).toBe(true)
      runtime.dispose()
    },
  )

  it('does not replay when reacquiring the reader fails', async () => {
    const runtime = createPlaybackAudioRuntime(callbacks, {
      audio: testAudio as unknown as HTMLAudioElement,
      acquireReadLease: vi
        .fn()
        .mockResolvedValueOnce({ leaseId: 'first' })
        .mockRejectedValueOnce(new Error('lease failed')),
      releaseReadLease: vi.fn(),
    })
    await runtime.start(1, 'audio://1', { preferGapless: false })
    testAudio.paused = true
    testAudio.dispatch('ended')
    await expect(runtime.resume()).rejects.toThrow('lease failed')
    expect(testAudio.paused).toBe(true)
    runtime.dispose()
  })

  it('dispatches gapless engine events when gapless backend is active', async () => {
    const runtime = createPlaybackAudioRuntime(callbacks, {
      audio: testAudio as unknown as HTMLAudioElement,
    })

    await runtime.start(20, 'audio://20', { preferGapless: true })
    expect(runtime.getSnapshot().kind).toBe('gapless')

    // Simulate gapless time update
    const mockEngine = latestGaplessInstance as unknown as {
      options: {
        onTimeUpdate: (s: { currentTime: number; duration: number }) => void
        onPlaybackStateChange: (playing: boolean) => void
      }
    }
    mockEngine.options.onTimeUpdate({ currentTime: 60, duration: 300 })
    expect(callbacks.onTimeUpdate).toHaveBeenCalledWith({ currentTime: 60, duration: 300 })

    mockEngine.options.onPlaybackStateChange(false)
    expect(callbacks.onPlayingChange).toHaveBeenCalledWith(false)
  })

  it('aborts HTMLAudio fallback if clear() or a newer start() occurs while gapless is starting', async () => {
    let resolveGaplessA!: (value: boolean) => void
    const gaplessPromiseA = new Promise<boolean>((resolve) => {
      resolveGaplessA = resolve
    })

    const runtime = createPlaybackAudioRuntime(callbacks, {
      audio: testAudio as unknown as HTMLAudioElement,
    })

    const { GaplessAudioEngine } = await import('./gaplessAudioEngine')
    const cancelDecode = vi.spyOn(GaplessAudioEngine.prototype, 'cancel')
    const unload = vi.spyOn(testAudio, 'load')
    vi.spyOn(GaplessAudioEngine.prototype, 'start')
      .mockImplementationOnce(() => gaplessPromiseA)
      .mockResolvedValueOnce(true)

    // 1. Track A starts decoding
    const startA = runtime.start(1, 'audio://1', { preferGapless: true })

    // 2. User immediately switches to Track B while A is still decoding
    const startB = runtime.start(2, 'audio://2', { preferGapless: true })

    // 3. Track A's gapless start gets cancelled / returns false
    resolveGaplessA(false)

    await Promise.all([startA, startB])

    // Track A MUST NOT have fallen back to HTMLAudio
    expect(testAudio.src).toBe('')
    expect(testAudio.paused).toBe(true)

    // Track B should be active on gapless
    const snapshot = runtime.getSnapshot()
    expect(snapshot.kind).toBe('gapless')
    expect(snapshot.trackId).toBe(2)
    expect(cancelDecode).toHaveBeenCalledOnce()
    expect(unload).not.toHaveBeenCalled()
    cancelDecode.mockRestore()
  })

  it.each([true, false])(
    'pause cancels pending gapless startup and fallback (late result: %s)',
    async (started) => {
      let settle!: (value: boolean) => void
      const { GaplessAudioEngine } = await import('./gaplessAudioEngine')
      vi.spyOn(GaplessAudioEngine.prototype, 'start').mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            settle = resolve
          }),
      )
      const runtime = createPlaybackAudioRuntime(callbacks, {
        audio: testAudio as unknown as HTMLAudioElement,
      })
      const pending = runtime.start(1, 'audio://cancelled', { preferGapless: true })
      runtime.pause()
      settle(started)
      await pending
      expect(runtime.getSnapshot()).toMatchObject({ kind: 'idle', trackId: null, isPlaying: false })
      expect(testAudio.src).toBe('')
      expect(testAudio.paused).toBe(true)
      expect(callbacks.onPlayingChange).not.toHaveBeenCalledWith(true)

      await runtime.start(1, 'audio://retry', { preferGapless: false })
      expect(runtime.getSnapshot()).toMatchObject({
        kind: 'html-audio',
        trackId: 1,
        isPlaying: true,
      })
      runtime.dispose()
    },
  )
})
