import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuralisApi } from '@shared/ipc/api'
import type { PlaybackTrack } from '../types'

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('@renderer/shared/focus/useOverlayFocusTrap', () => ({ useOverlayFocusTrap: () => {} }))

type MockGaplessOptions = {
  onCurrentEnded: (nextTrackId: number | null) => void
  onPlaybackStateChange: (isPlaying: boolean) => void
  onTimeUpdate: (snapshot: { currentTime: number; duration: number }) => void
}

let finishGaplessTrack: (() => void) | undefined

vi.mock('../audio/gaplessAudioEngine', () => ({
  GaplessAudioEngine: class {
    private active = false
    private playing = false
    private readonly options: MockGaplessOptions

    constructor(options: MockGaplessOptions) {
      this.options = options
    }

    get isActive(): boolean {
      return this.active
    }

    getSnapshot(): { currentTime: number; duration: number; isPlaying: boolean } {
      return { currentTime: 0, duration: 180, isPlaying: this.playing }
    }

    setVolume(): void {}

    async start(): Promise<boolean> {
      this.active = true
      this.playing = true
      finishGaplessTrack = () => {
        this.playing = false
        this.options.onCurrentEnded(null)
      }
      this.options.onPlaybackStateChange(true)
      return true
    }

    async scheduleNext(): Promise<boolean> {
      return false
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

    destroy(): void {
      this.active = false
      this.playing = false
    }
  },
}))

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolvePromise: (value: T) => void = () => undefined
  let rejectPromise: (reason?: unknown) => void = () => undefined
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve
    rejectPromise = reject
  })
  return { promise, resolve: resolvePromise, reject: rejectPromise }
}

async function flushPromises(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve()
  }
}

class TestAudio {
  static latest: TestAudio | null = null

  private readonly listeners = new Map<string, Set<() => void>>()
  private currentSrc = ''
  private playImplementation: () => Promise<void> = async () => {
    this.paused = false
    this.dispatch('play')
  }

  paused = true
  ended = false
  readyState = 0
  networkState = 0
  currentTime = 0
  duration = 0
  volume = 1
  muted = false
  error: MediaError | null = null
  playCalls = 0

  constructor() {
    TestAudio.latest = this
  }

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

  setPlayImplementation(implementation: () => Promise<void>): void {
    this.playImplementation = implementation
  }

  play(): Promise<void> {
    this.playCalls += 1
    return this.playImplementation()
  }

  pause(): void {
    this.paused = true
    this.dispatch('pause')
  }

  load(): void {
    this.currentTime = 0
    this.duration = 0
    this.readyState = 0
  }

  removeAttribute(name: string): void {
    if (name === 'src') this.currentSrc = ''
  }
}

type WindowHarness = {
  auralis: AuralisApi
  addEventListener: (type: string, listener: () => void, options?: { once?: boolean }) => void
  removeEventListener: (type: string, listener: () => void) => void
  dispatch: (type: string) => void
}

let windowHarness: WindowHarness
let api: AuralisApi
let gaplessEnabled = false
let libraryChangedListener:
  | ((event: { reason: string; trackIds: number[]; filePaths: string[] }) => void)
  | undefined

function createApi(): AuralisApi {
  return {
    database: {
      exportBackup: vi.fn(),
      restoreBackup: vi.fn(),
    },
    app: {
      onPrepareShutdown: vi.fn(() => () => undefined),
      shutdownReady: vi.fn(async () => undefined),
      setLocale: vi.fn(async () => undefined),
      claimCdStartupEntry: vi.fn(async () => ({ firstEntry: true })),
      getInfo: vi.fn(),
      exportDiagnostics: vi.fn(),
      rendererReady: vi.fn(),
      splashReady: vi.fn(),
    },
    library: {
      getStats: vi.fn(),
      selectRoot: vi.fn(),
      getRoots: vi.fn(),
      startScan: vi.fn(),
      cancelScan: vi.fn(),
      getScanStatus: vi.fn(),
      getTracks: vi.fn(),
      getTrackPage: vi.fn(),
      getAlbumDetail: vi.fn(),
      revealInExplorer: vi.fn(async () => ({ ok: true as const })),
      onScanProgress: vi.fn(),
      onChanged: vi.fn((listener) => {
        libraryChangedListener = listener
        return () => {
          if (libraryChangedListener === listener) libraryChangedListener = undefined
        }
      }),
    },
    smartPlaylists: {
      list: vi.fn(),
      listTrackCounts: vi.fn(),
      getDetail: vi.fn(),
      getMembership: vi.fn(),
      create: vi.fn(),
      createFromQuery: vi.fn(),
      createRecentAdded: vi.fn(),
      updateRecentAddedDays: vi.fn(),
      rename: vi.fn(),
      updateViewMode: vi.fn(),
      delete: vi.fn(),
      reorder: vi.fn(),
    },
    playlists: {
      onChanged: vi.fn(() => () => undefined),
      list: vi.fn(),
      listTrackCounts: vi.fn(),
      listSidebarItems: vi.fn(),
      getDetail: vi.fn(),
      getMembership: vi.fn(),
      create: vi.fn(),
      rename: vi.fn(),
      updateViewMode: vi.fn(),
      delete: vi.fn(),
      addTracks: vi.fn(),
      reorderSidebarItems: vi.fn(),
    },
    lyrics: {
      getByTrackId: vi.fn(),
    },
    playback: {
      getListeningEpoch: vi.fn(async () => 0),
      recordListeningProgress: vi.fn(async () => ({ ok: true, epoch: 0 })),
      subscribeSpectrum: vi.fn(async () => ({ accepted: true })),
      onSpectrumFrame: vi.fn(() => () => undefined),
      nativeAvailability: vi.fn(async () => ({ available: false })),
      nativeCommand: vi.fn(async () => ({ accepted: true })),
      onNativeEvent: vi.fn(() => () => undefined),
      getAudioUrl: vi.fn(async (trackId: number) => ({ url: `audio://${trackId}` })),
      getTrack: vi.fn(),
      getRandomTrack: vi.fn(),
      getRandomAlbumTracks: vi.fn(),
      getAlbumTracks: vi.fn(),
      recordEffectivePlay: vi.fn(async () => ({ ok: true, recorded: false })),
      acquireReadLease: vi.fn(async () => ({ ok: true as const, leaseId: 'mock-lease' })),
      releaseReadLease: vi.fn(async () => ({ ok: true as const })),
    },
    systemMedia: {
      updateThumbarState: vi.fn(),
      onCommand: vi.fn(),
    },
    archive: {
      onBadgeAchievementsChanged: vi.fn(() => () => undefined),
      getBadgeAchievements: vi.fn(async () => ({
        epoch: 0,
        listeningSeconds: 0,
        listeningDays: 0,
        completeAlbums: 0,
        completeLiveAlbums: 0,
        albumProgress: { completedTracks: 0, totalTracks: 0 },
        liveAlbumProgress: { completedTracks: 0, totalTracks: 0 },
      })),
      getAnnualPlayCounts: vi.fn(async () => []),
      getAnnualSummary: vi.fn(async () => {
        throw new Error('Annual summary is unused in playback tests')
      }),
      getDayTopTracks: vi.fn(async () => []),
      getDayTopAlbums: vi.fn(async () => []),
      resetPlayStats: vi.fn(),
    },
    metadata: {
      refreshTrack: vi.fn(),
      refreshTracks: vi.fn(),
      refreshLyricsMissing: vi.fn(),
      getRefreshStatus: vi.fn(),
      listRefreshFailures: vi.fn(),
      clearRefreshFailures: vi.fn(),
      onRefreshProgress: vi.fn(),
    },
    window: {
      getCloseBehavior: vi.fn().mockResolvedValue({ behavior: 'quit', trayAvailable: true }),
      setCloseBehavior: vi.fn(),
      getVisibility: vi.fn().mockResolvedValue({ isVisible: true }),
      onVisibilityChanged: vi.fn().mockReturnValue(() => {}),
      control: vi.fn(),
      getMaximized: vi.fn(),
      onMaximizedChanged: vi.fn(),
    },
  }
}

function installBrowserHarness(): void {
  api = createApi()
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn(() => 1),
  )
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  const listeners = new Map<string, Set<{ listener: () => void; once: boolean }>>()
  windowHarness = {
    auralis: api,
    addEventListener: (type, listener, options) => {
      const entries = listeners.get(type) ?? new Set()
      entries.add({ listener, once: options?.once === true })
      listeners.set(type, entries)
    },
    removeEventListener: (type, listener) => {
      const entries = listeners.get(type)
      if (!entries) return
      for (const entry of entries) {
        if (entry.listener === listener) entries.delete(entry)
      }
    },
    dispatch: (type) => {
      const entries = listeners.get(type)
      if (!entries) return
      for (const entry of [...entries]) {
        entry.listener()
        if (entry.once) entries.delete(entry)
      }
    },
  }

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: windowHarness,
  })
  Object.defineProperty(globalThis, 'Audio', {
    configurable: true,
    value: TestAudio,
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
  Object.defineProperty(globalThis, 'HTMLMediaElement', {
    configurable: true,
    value: { HAVE_CURRENT_DATA: 2 },
  })
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: vi.fn((key: string) =>
        key === 'auralis-gapless-playback-enabled' ? String(gaplessEnabled) : null,
      ),
      setItem: vi.fn(),
    },
  })
}

async function loadPlayback() {
  vi.resetModules()
  return (await import('./usePlayback')).usePlayback()
}

function track(id: number): PlaybackTrack {
  return {
    id,
    title: `Track ${id}`,
    artist: 'Artist',
    album: 'Album',
    albumArtist: 'Artist',
    durationSeconds: 180,
    artworkCacheKey: null,
  }
}

afterEach(() => {
  windowHarness?.dispatch('pagehide')
  finishGaplessTrack = undefined
  gaplessEnabled = false
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('usePlayback foreground request state', () => {
  beforeEach(() => {
    installBrowserHarness()
  })

  it('returns the same singleton public API for repeated calls', async () => {
    vi.resetModules()
    const { usePlayback } = await import('./usePlayback')

    const first = usePlayback()
    const second = usePlayback()

    expect(second).toBe(first)
    expect(api.playback.getListeningEpoch).toHaveBeenCalledOnce()
    expect(api.archive.getBadgeAchievements).not.toHaveBeenCalled()
  })

  it('counts buffered HTML playback through a fetch stall and excludes the actual waiting interval', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date', 'performance'] })
    try {
      const playback = await loadPlayback()
      const audio = TestAudio.latest!
      audio.setPlayImplementation(async () => {
        audio.readyState = 4
        audio.duration = 10
        audio.paused = false
        audio.dispatch('play')
      })
      await playback.playTrackFromQueue([{ ...track(1), durationSeconds: 10 }], 1)
      audio.dispatch('stalled')
      for (let second = 1; second <= 5; second++) {
        audio.currentTime = second
        await vi.advanceTimersByTimeAsync(1000)
      }
      const samples = () =>
        vi
          .mocked(api.playback.recordListeningProgress)
          .mock.calls.flatMap(([batch]) => batch.samples)
      const secondsRecorded = () => samples().reduce((sum, sample) => sum + sample.playedSeconds, 0)
      expect(secondsRecorded()).toBe(5)
      expect(api.playback.recordEffectivePlay).not.toHaveBeenCalled()

      audio.readyState = HTMLMediaElement.HAVE_CURRENT_DATA
      audio.dispatch('waiting')
      await vi.advanceTimersByTimeAsync(4000)
      expect(secondsRecorded()).toBe(5)
      expect(api.playback.recordEffectivePlay).not.toHaveBeenCalled()
      audio.readyState = 4
      audio.dispatch('playing')
      audio.currentTime = 6
      await vi.advanceTimersByTimeAsync(1000)
      playback.pause()
      expect(secondsRecorded()).toBe(6)
      expect(api.playback.recordEffectivePlay).toHaveBeenCalledOnce()
    } finally {
      windowHarness.dispatch('pagehide')
      vi.useRealTimers()
    }
  })

  it('retains the CD queue session when a later view obtains the player', async () => {
    vi.resetModules()
    const { usePlayback } = await import('./usePlayback')
    const firstView = usePlayback()
    await firstView.playTrackFromQueue([track(1), track(2)], 1, { source: 'cd' })
    const session = firstView.queueSession.value
    TestAudio.latest!.currentTime = 35
    TestAudio.latest!.dispatch('timeupdate')

    const returnedView = usePlayback()
    expect(returnedView.queueSession.value).toBe(session)
    expect(returnedView.queueSession.value?.source).toBe('cd')
    expect(returnedView.state.currentTime).toBe(35)
    expect(
      returnedView.replaceCurrentPlaybackQueue({
        expectedSessionId: session!.id,
        expectedTrackId: 1,
        expectedQueueTrackIds: [1, 2],
        queue: [track(1)],
        playbackMode: 'repeat-all',
      }),
    ).toBe(true)
    expect(returnedView.state.currentTime).toBe(35)
  })

  it('keeps the scoped shuffle round and session when picking an upcoming song from the queue', async () => {
    const playback = await loadPlayback()
    const { shellTestRenderer, ShellTestElement } =
      await import('@renderer/testUtils/rendererTestHost')
    const { default: PlaybackQueuePopover } =
      await import('@renderer/app/layout/PlaybackQueuePopover.vue')
    const album = [track(1), track(2), track(3)]
    vi.mocked(api.playback.getRandomTrack).mockResolvedValue(track(99))
    await playback.playTrackFromQueue(album, 1, {
      source: 'cd',
      playbackMode: 'shuffle',
      shufflePool: album,
      shuffleCycle: true,
    })
    const session = playback.queueSession.value
    const root = new ShellTestElement()
    const popover = shellTestRenderer.createApp(PlaybackQueuePopover)
    popover.directive('tooltip', {})
    popover.mount(root)
    try {
      Object.assign(root.querySelector('.queue-popover-scroll')!, { scrollTo: vi.fn() })
      const upcoming = root.querySelectorAll('button.queue-item')
      expect(upcoming).toHaveLength(2)
      await (upcoming[0].props.onClick as () => Promise<void>)()
    } finally {
      popover.unmount()
    }
    expect(playback.state.currentTrackId).toBe(2)
    expect(playback.queueSession.value).toBe(session)
    await playback.playNext()
    expect(playback.state.currentTrackId).toBe(3)
    await playback.playPrevious()
    expect(playback.state.currentTrackId).toBe(2)
    expect(api.playback.getRandomTrack).not.toHaveBeenCalled()
  })

  it('consumes skipped insertions and keeps later priority songs when picking inside the queue', async () => {
    const playback = await loadPlayback()
    const pool = [track(1), track(2)]
    await playback.playTrackFromQueue(pool, 1, { playbackMode: 'shuffle', shufflePool: pool })
    playback.insertTracksAfterCurrent([track(7), track(8), track(9)])
    const { usePlaybackQueue } = await import('./usePlaybackQueue')
    await usePlaybackQueue().playTrack(8)
    await playback.playNext()
    expect(playback.state.currentTrackId).toBe(9)
    await playback.playNext()
    expect([1, 2]).toContain(playback.state.currentTrackId)
    expect(api.playback.getRandomTrack).not.toHaveBeenCalled()
  })

  it('does not invoke playback while there is no current track', async () => {
    const playback = await loadPlayback()

    await playback.togglePlayPause()

    expect(api.playback.getAudioUrl).not.toHaveBeenCalled()
    expect(playback.isPlaybackPending.value).toBe(false)
  })

  it('can replay after Web Audio finishes the only song in a scoped shuffle', async () => {
    gaplessEnabled = true
    const playback = await loadPlayback()
    const pool = [track(1)]
    await playback.playTrackFromQueue(pool, 1, { playbackMode: 'shuffle', shufflePool: pool })
    expect(playback.state.isPlaying).toBe(true)
    expect(finishGaplessTrack).toBeTypeOf('function')
    finishGaplessTrack!()
    await flushPromises()

    expect(playback.state.isPlaying).toBe(false)
    expect(playback.state.currentTrackId).toBe(1)
    await playback.togglePlayPause()
    expect(playback.state.isPlaying).toBe(true)
    expect(api.playback.getAudioUrl).toHaveBeenCalledTimes(2)
  })

  it('starts and preloads native tracks by ID without resolving a Web audio resource', async () => {
    gaplessEnabled = true
    vi.mocked(api.playback.nativeAvailability).mockResolvedValue({ available: true })
    vi.mocked(api.playback.getAudioUrl).mockRejectedValue(
      new Error('Unexpected Web resource lookup'),
    )
    vi.mocked(api.playback.nativeCommand).mockImplementation(async (command) => {
      if (command.action === 'start') {
        const [receive] = vi.mocked(api.playback.onNativeEvent).mock.calls[0]
        receive({
          kind: 'state',
          session: command.session,
          trackId: command.trackId,
          duration: 180,
          currentTime: 0,
          isPlaying: true,
          buffering: false,
        })
      }
      return { accepted: true }
    })
    const playback = await loadPlayback()
    await playback.playTrackFromQueue([track(1), track(2)], 1)
    await vi.waitFor(() =>
      expect(api.playback.nativeCommand).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'next', trackId: 2 }),
      ),
    )
    expect(playback.state.isPlaying).toBe(true)
    expect(playback.state.error).toBeNull()
    expect(api.playback.getAudioUrl).not.toHaveBeenCalled()
  })

  it('releases the old Web track once before a replacement URL resolves', async () => {
    const playback = await loadPlayback()
    const audio = TestAudio.latest!
    const unload = vi.spyOn(audio, 'load')
    const pause = vi.spyOn(audio, 'pause')
    await playback.playTrackFromQueue([track(1)], 1)
    expect(unload).not.toHaveBeenCalled()
    const waiting = deferred<{ url: string }>()
    vi.mocked(api.playback.getAudioUrl).mockReturnValueOnce(waiting.promise)
    const older = playback.playTrackFromQueue([track(2)], 2)
    expect(audio.src).toBe('')
    expect(audio.paused).toBe(true)
    expect(pause).toHaveBeenCalledOnce()
    expect(unload).toHaveBeenCalledOnce()
    expect(api.playback.releaseReadLease).toHaveBeenCalledOnce()
    await playback.playTrackFromQueue([track(3)], 3)
    waiting.resolve({ url: 'audio://2' })
    await older
    expect(audio.src).toBe('audio://3')
    expect(audio.paused).toBe(false)
    expect(unload).toHaveBeenCalledOnce()
    expect(pause).toHaveBeenCalledOnce()
    expect(api.playback.nativeCommand).not.toHaveBeenCalled()
  })

  it('pauses native playback and cancels its next track once while switching to Web', async () => {
    gaplessEnabled = true
    vi.mocked(api.playback.nativeAvailability).mockResolvedValue({ available: true })
    const playback = await loadPlayback()
    const queue = [track(1), track(2)]
    const [receive] = vi.mocked(api.playback.onNativeEvent).mock.calls[0]
    vi.mocked(api.playback.nativeCommand).mockImplementation(async (command) => {
      if (command.action === 'start') {
        receive({
          session: command.session,
          kind: 'state',
          trackId: command.trackId,
          currentTime: 0,
          duration: 180,
          isPlaying: true,
          buffering: false,
        })
      }
      return { accepted: true }
    })
    await playback.playTrackFromQueue(queue, 1, { playbackMode: 'sequential' })
    await vi.waitFor(() =>
      expect(api.playback.nativeCommand).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'next', trackId: 2 }),
      ),
    )

    playback.setGaplessPlaybackEnabled(false)
    const operations: string[] = []
    vi.mocked(api.playback.nativeCommand).mockImplementation(async ({ action }) => {
      operations.push(action)
      return { accepted: true }
    })
    const resource = deferred<{ url: string }>()
    vi.mocked(api.playback.getAudioUrl).mockImplementationOnce(() => {
      operations.push('getAudioUrl')
      return resource.promise
    })
    const switchTrack = playback.playTrackFromQueue(queue, 2, { playbackMode: 'sequential' })
    expect(operations).toEqual(['pause', 'cancel-next', 'getAudioUrl'])
    resource.resolve({ url: 'audio://2' })
    await switchTrack
    expect(operations).toEqual(['pause', 'cancel-next', 'getAudioUrl', 'stop'])
    expect(TestAudio.latest!.src).toBe('audio://2')
    expect(playback.state.isPlaying).toBe(true)
  })

  it('drops a late fallback decision after a newer native track starts', async () => {
    gaplessEnabled = true
    const first = deferred<{ available: boolean }>()
    vi.mocked(api.playback.nativeAvailability)
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue({ available: true })
    const playback = await loadPlayback()
    const pending = playback.playTrackFromQueue([track(1)], 1)
    await playback.playTrackFromQueue([track(2)], 2)
    first.resolve({ available: false })
    await pending
    const starts = vi
      .mocked(api.playback.nativeCommand)
      .mock.calls.map(([command]) => command)
      .filter((command) => command.action === 'start')
    expect(starts.map((command) => command.trackId)).toEqual([2])
    expect(api.playback.getAudioUrl).not.toHaveBeenCalled()
    expect(playback.state.error).toBeNull()
  })

  it('uses the updated backend preference when a Web resource is still resolving', async () => {
    const resource = deferred<{ url: string }>()
    vi.mocked(api.playback.getAudioUrl).mockReturnValueOnce(resource.promise)
    vi.mocked(api.playback.nativeAvailability).mockResolvedValue({ available: true })
    const playback = await loadPlayback()
    const pending = playback.playTrackFromQueue([track(1)], 1)
    playback.setGaplessPlaybackEnabled(true)
    resource.resolve({ url: 'audio://1' })
    await pending
    expect(api.playback.nativeCommand).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'start', trackId: 1 }),
    )
    expect(api.playback.getAudioUrl).toHaveBeenCalledOnce()
    expect(TestAudio.latest?.playCalls).toBe(0)
  })

  it('keeps pending for the newer track when an older URL request resolves late', async () => {
    const firstUrl = deferred<{ url: string }>()
    const secondUrl = deferred<{ url: string }>()
    vi.mocked(api.playback.getAudioUrl)
      .mockImplementationOnce(() => firstUrl.promise)
      .mockImplementationOnce(() => secondUrl.promise)
    const playback = await loadPlayback()
    const firstRequest = playback.playTrackFromQueue([track(1)], 1)
    expect(playback.isPlaybackPending.value).toBe(true)

    const secondRequest = playback.playTrackFromQueue([track(2)], 2)
    expect(playback.isPlaybackPending.value).toBe(true)

    firstUrl.resolve({ url: 'audio://1' })
    await flushPromises()
    expect(playback.isPlaybackPending.value).toBe(true)

    secondUrl.resolve({ url: 'audio://2' })
    await Promise.all([firstRequest, secondRequest])

    expect(playback.state.currentTrackId).toBe(2)
    expect(TestAudio.latest?.src).toBe('audio://2')
    expect(playback.isPlaybackPending.value).toBe(false)
  })

  it('does not mark a background gapless next-track prefetch as pending', async () => {
    gaplessEnabled = true
    const nextUrl = deferred<{ url: string }>()
    vi.mocked(api.playback.getAudioUrl)
      .mockResolvedValueOnce({ url: 'audio://1' })
      .mockReturnValueOnce(nextUrl.promise)
    const playback = await loadPlayback()

    await playback.playTrackFromQueue([track(1), track(2)], 1)
    await flushPromises()

    expect(api.playback.getAudioUrl).toHaveBeenLastCalledWith(2)
    expect(playback.isPlaybackPending.value).toBe(false)

    nextUrl.resolve({ url: 'audio://2' })
    await flushPromises()
  })

  it('keeps HTMLAudio fallback out of prefetch when playback preferences change', async () => {
    gaplessEnabled = true
    vi.mocked(api.playback.getRandomTrack).mockResolvedValue(track(2))
    const playback = await loadPlayback()
    const { GaplessAudioEngine } = await import('../audio/gaplessAudioEngine')
    vi.spyOn(GaplessAudioEngine.prototype, 'start').mockResolvedValue(false)
    await playback.playTrackFromQueue([track(1)], 1, { playbackMode: 'shuffle' })
    expect(TestAudio.latest?.src).toBe('audio://1')
    expect(TestAudio.latest?.paused).toBe(false)

    playback.setSkipDigitalSilenceEnabled(true)
    playback.setSoftTransitionEnabled(true)
    playback.setSoftTransitionDurationSeconds(3)
    playback.setGaplessPlaybackEnabled(false)
    playback.setGaplessPlaybackEnabled(true)
    await flushPromises()
    expect(api.playback.getRandomTrack).not.toHaveBeenCalled()
    expect(api.playback.getAudioUrl).toHaveBeenCalledExactlyOnceWith(1)
    expect(api.playback.nativeCommand).not.toHaveBeenCalled()

    await playback.playNext()
    expect(api.playback.getRandomTrack).toHaveBeenCalledExactlyOnceWith(1)
    expect(TestAudio.latest?.src).toBe('audio://2')
  })

  it('clears pending after a successful HTMLAudio start and after a rejection', async () => {
    const playback = await loadPlayback()
    const audio = TestAudio.latest!

    const success = playback.playTrackFromQueue([track(1)], 1)
    expect(playback.isPlaybackPending.value).toBe(true)
    await success
    expect(playback.isPlaybackPending.value).toBe(false)
    expect(playback.state.isPlaying).toBe(true)

    await playback.togglePlayPause()
    audio.setPlayImplementation(async () => {
      throw new Error('playback rejected')
    })
    const retry = playback.togglePlayPause()
    expect(playback.isPlaybackPending.value).toBe(true)
    await retry

    expect(playback.isPlaybackPending.value).toBe(false)
    expect(playback.state.isPlaying).toBe(false)
    expect(playback.state.error).toBe('playback rejected')
  })

  it('reloads the current track after URL resolution fails instead of playing a stale source', async () => {
    const playback = await loadPlayback()
    const audio = TestAudio.latest!

    await playback.playTrackFromQueue([track(1)], 1)
    expect(audio.src).toBe('audio://1')

    vi.mocked(api.playback.getAudioUrl).mockRejectedValueOnce(new Error('missing audio'))
    await playback.playTrackFromQueue([track(2)], 2)

    expect(audio.src).toBe('')
    expect(playback.state.currentTrackId).toBe(2)
    expect(playback.state.error).toBe('missing audio')
    expect(playback.isPlaybackPending.value).toBe(false)

    vi.mocked(api.playback.getAudioUrl).mockResolvedValueOnce({ url: 'audio://2-retry' })
    await playback.togglePlayPause()

    expect(audio.src).toBe('audio://2-retry')
    expect(audio.playCalls).toBe(2)
    expect(playback.state.isPlaying).toBe(true)
  })

  it('invalidates pending when the current track is removed', async () => {
    const url = deferred<{ url: string }>()
    vi.mocked(api.playback.getAudioUrl).mockReturnValueOnce(url.promise)
    const playback = await loadPlayback()
    const request = playback.playTrackFromQueue([track(1)], 1)

    libraryChangedListener?.({ reason: 'track-missing', trackIds: [1], filePaths: [] })
    expect(playback.state.currentTrack).toBeNull()
    expect(playback.isPlaybackPending.value).toBe(false)

    url.resolve({ url: 'audio://1' })
    await request
    expect(playback.isPlaybackPending.value).toBe(false)
  })

  it('clears pending when the playback instance is disposed', async () => {
    const url = deferred<{ url: string }>()
    vi.mocked(api.playback.getAudioUrl).mockReturnValueOnce(url.promise)
    const playback = await loadPlayback()
    const request = playback.playTrackFromQueue([track(1)], 1)

    windowHarness.dispatch('pagehide')
    expect(playback.isPlaybackPending.value).toBe(false)

    url.resolve({ url: 'audio://1' })
    await request
    expect(playback.isPlaybackPending.value).toBe(false)
  })

  it('keeps playback and its shutdown handshake alive when navigation is cancelled', async () => {
    const unsubscribeShutdown = vi.fn()
    let prepareShutdown: (() => void) | undefined
    vi.mocked(api.app.onPrepareShutdown).mockImplementation((listener) => {
      prepareShutdown = listener
      return unsubscribeShutdown
    })
    const url = deferred<{ url: string }>()
    vi.mocked(api.playback.getAudioUrl).mockReturnValueOnce(url.promise)
    const playback = await loadPlayback()
    const request = playback.playTrackFromQueue([track(1)], 1)

    windowHarness.dispatch('beforeunload')
    expect(playback.isPlaybackPending.value).toBe(true)
    expect(unsubscribeShutdown).not.toHaveBeenCalled()

    url.resolve({ url: 'audio://1' })
    await request
    expect(playback.state.isPlaying).toBe(true)
    expect(prepareShutdown).toBeDefined()
    prepareShutdown!()
    await flushPromises()
    expect(api.app.shutdownReady).toHaveBeenCalledExactlyOnceWith({ ok: true })

    windowHarness.dispatch('pagehide')
    expect(unsubscribeShutdown).toHaveBeenCalledOnce()
  })
})

describe('usePlayback mode navigation & characterization frozen semantics', () => {
  beforeEach(() => {
    installBrowserHarness()
  })

  it('sequential mode: manual next stops at end without error, ended stops and resets time', async () => {
    const playback = await loadPlayback()
    const audio = TestAudio.latest!
    await playback.playTrackFromQueue([track(1), track(2)], 2, { playbackMode: 'sequential' })
    expect(playback.state.currentTrackId).toBe(2)

    // Manual next at end of queue
    await playback.playNext()
    expect(playback.state.currentTrackId).toBe(2)
    expect(playback.state.isPlaying).toBe(true)

    // Natural ended at end of queue
    audio.currentTime = 180
    audio.dispatch('ended')
    await flushPromises()

    expect(playback.state.isPlaying).toBe(false)
    expect(playback.state.currentTime).toBe(0)
  })

  it('repeat-all mode: manual next and natural ended wrap to first track', async () => {
    const playback = await loadPlayback()
    const audio = TestAudio.latest!
    playback.setPlaybackMode('repeat-all')
    await playback.playTrackFromQueue([track(1), track(2)], 2)

    await playback.playNext()
    expect(playback.state.currentTrackId).toBe(1)

    audio.dispatch('ended')
    await flushPromises()
    expect(playback.state.currentTrackId).toBe(2)
  })

  it('repeat-one mode: manual next advances sequentially, ended repeats current track', async () => {
    const playback = await loadPlayback()
    const audio = TestAudio.latest!
    playback.setPlaybackMode('repeat-one')
    await playback.playTrackFromQueue([track(1), track(2)], 1)

    // Manual next advances to track 2
    await playback.playNext()
    expect(playback.state.currentTrackId).toBe(2)

    // Natural ended replays track 2
    audio.currentTime = 180
    audio.dispatch('ended')
    await flushPromises()
    expect(playback.state.currentTrackId).toBe(2)
    expect(playback.state.currentTime).toBe(0)
    expect(playback.state.isPlaying).toBe(true)
  })

  it('queuedNextTrackId: consumed on manual next across modes, but skipped on repeat-one ended', async () => {
    const playback = await loadPlayback()
    const audio = TestAudio.latest!
    playback.setPlaybackMode('repeat-one')
    await playback.playTrackFromQueue([track(1), track(2)], 1)

    // Insert track 3 after current
    playback.insertTrackAfterCurrent(track(3))
    expect(playback.state.queue.map((t) => t.id)).toEqual([1, 3, 2])

    // Natural ended in repeat-one replays track 1 and DOES NOT consume queued track
    audio.dispatch('ended')
    await flushPromises()
    expect(playback.state.currentTrackId).toBe(1)

    // Manual next consumes queued track 3
    await playback.playNext()
    expect(playback.state.currentTrackId).toBe(3)
  })

  it('shuffle mode: playNext picks from shuffle pool or API, playPrevious restores history', async () => {
    const playback = await loadPlayback()
    playback.setPlaybackMode('shuffle')
    await playback.playTrackFromQueue([track(1)], 1, {
      shufflePool: [track(1), track(2), track(3)],
    })

    await playback.playNext()
    const secondTrackId = playback.state.currentTrackId
    expect([2, 3]).toContain(secondTrackId)

    await playback.playPrevious()
    expect(playback.state.currentTrackId).toBe(1)
  })

  it('album-shuffle mode: advances within album, then transitions to random album', async () => {
    const album1Track1: PlaybackTrack = { ...track(10), album: 'Album A', artist: 'Artist A' }
    const album1Track2: PlaybackTrack = { ...track(11), album: 'Album A', artist: 'Artist A' }
    const album2Track1: PlaybackTrack = { ...track(20), album: 'Album B', artist: 'Artist B' }

    vi.mocked(api.playback.getAlbumTracks).mockResolvedValue({
      albumArtist: 'Artist A',
      album: 'Album A',
      tracks: [album1Track1, album1Track2],
    })
    vi.mocked(api.playback.getRandomAlbumTracks).mockResolvedValue({
      albumArtist: 'Artist B',
      album: 'Album B',
      tracks: [album2Track1],
    })

    const playback = await loadPlayback()
    playback.setPlaybackMode('album-shuffle')
    await playback.playTrackFromQueue([album1Track1, album1Track2], 10)

    // Advance within album
    await playback.playNext()
    expect(playback.state.currentTrackId).toBe(11)

    // End of album transitions to next album
    await playback.playNext()
    expect(playback.state.currentTrackId).toBe(20)

    // History restores previous album track
    await playback.playPrevious()
    expect(playback.state.currentTrackId).toBe(11)
  })

  it('previous track at start of queue: wraps in repeat-all, seeks to start in sequential', async () => {
    const playback = await loadPlayback()
    const audio = TestAudio.latest!
    await playback.playTrackFromQueue([track(1), track(2)], 1, { playbackMode: 'sequential' })
    audio.currentTime = 50
    audio.dispatch('timeupdate')

    await playback.playPrevious()
    expect(playback.state.currentTrackId).toBe(1)
    expect(audio.currentTime).toBe(0)
    expect(playback.state.currentTime).toBe(0)

    playback.setPlaybackMode('repeat-all')
    await playback.playPrevious()
    expect(playback.state.currentTrackId).toBe(2)
  })

  it('missing tracks cleanup: removes non-current tracks, halts and reports error when current track is missing', async () => {
    const playback = await loadPlayback()
    await playback.playTrackFromQueue([track(1), track(2), track(3)], 2)
    playback.insertTrackAfterCurrent(track(4))

    // Remove non-current track 3 & queued track 4
    libraryChangedListener?.({ reason: 'track-missing', trackIds: [3, 4], filePaths: [] })
    expect(playback.state.queue.map((t) => t.id)).toEqual([1, 2])
    expect(playback.state.currentTrackId).toBe(2)

    // Remove current track 2
    libraryChangedListener?.({ reason: 'track-missing', trackIds: [2], filePaths: [] })
    expect(playback.state.currentTrackId).toBeNull()
    expect(playback.state.currentTrack).toBeNull()
    expect(playback.state.isPlaying).toBe(false)
    expect(playback.state.error).toContain('unavailable')
  })
})
