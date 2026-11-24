import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPlaybackController } from './playbackController'
import type { PlaybackDependencies } from './playbackDependencies'
import type { PlaybackAudioCallbacks, PlaybackAudioSnapshot } from '../audio/playbackAudioRuntime'
import type { PlaybackTrack } from '../types'
import type { EffectivePlayPayload } from '../core/effectivePlayTracker'

const controllers: ReturnType<typeof createPlaybackController>[] = []

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  controllers.splice(0).forEach((controller) => controller.dispose())
  vi.useRealTimers()
})

function setup(
  kind: 'html-audio' | 'gapless' | 'mpv' = 'html-audio',
  overrides: Partial<
    Pick<PlaybackDependencies, 'getListeningEpoch' | 'recordListeningProgress' | 'getRandomTrack'>
  > = {},
) {
  const tracks: PlaybackTrack[] = [10, 100].map((durationSeconds, index) => ({
    id: index + 1,
    title: `Track ${index + 1}`,
    artist: 'Artist',
    album: 'Album',
    albumArtist: 'Artist',
    artworkCacheKey: null,
    durationSeconds,
  }))
  let callbacks!: PlaybackAudioCallbacks
  let libraryChanged: Parameters<PlaybackDependencies['onLibraryChanged']>[0] | undefined
  let prepareShutdown!: () => Promise<void>
  let snapshot: PlaybackAudioSnapshot = {
    kind: 'idle',
    trackId: null,
    currentTime: 0,
    duration: 0,
    isPlaying: false,
    hasCurrentData: false,
  }
  const record = vi.fn<(payload: EffectivePlayPayload) => Promise<{ ok: boolean }>>(async () => ({
    ok: true,
  }))
  const setPlaying = (playing: boolean) => {
    snapshot.isPlaying = playing
    callbacks.onPlayingChange(playing)
  }
  const selectBackendTrack = (id: number) => {
    snapshot = {
      kind,
      trackId: id,
      currentTime: 0,
      duration: tracks.find((track) => track.id === id)!.durationSeconds!,
      isPlaying: true,
      hasCurrentData: true,
    }
  }
  const runtime = {
    prepareStart: async () => 'native' as const,
    prepareNext: async () => 'native' as const,
    start: vi.fn(async (id: number) => {
      selectBackendTrack(id)
      callbacks.onDurationChange(snapshot.duration)
      setPlaying(true)
    }),
    resume: vi.fn(async () => setPlaying(true)),
    pause: vi.fn(() => setPlaying(false)),
    seek: vi.fn(async (time: number) => {
      callbacks.onSeeking?.()
      snapshot.currentTime = time
      callbacks.onSeeked?.()
    }),
    setVolume: vi.fn(),
    scheduleNext: vi.fn(async () => kind !== 'html-audio'),
    cancelScheduledNext: vi.fn(),
    clear: vi.fn(() => {
      snapshot = { ...snapshot, kind: 'idle', trackId: null, isPlaying: false, duration: 0 }
    }),
    getSnapshot: () => snapshot,
    dispose: vi.fn(),
  }
  const deps: PlaybackDependencies = {
    onPrepareShutdown: (callback) => {
      prepareShutdown = callback
      return () => {}
    },
    getRandomTrack: async () => null,
    ...overrides,
    getAlbumTracks: async () => null,
    getRandomAlbumTracks: async () => null,
    onLibraryChanged: (listener) => {
      libraryChanged = listener
      return () => {
        libraryChanged = undefined
      }
    },
    recordEffectivePlay: record,
    storage: { getItem: () => null, setItem: () => undefined },
    diagnostics: { warn: vi.fn(), error: vi.fn() },
    createAudioRuntime: (audioCallbacks) => {
      callbacks = audioCallbacks
      return runtime
    },
  }
  const controller = createPlaybackController(deps)
  controllers.push(controller)
  return {
    ...controller,
    prepareShutdown,
    tracks,
    record,
    runtime,
    resetStats: () => libraryChanged?.({ reason: 'play-stats-reset', trackIds: [], filePaths: [] }),
    ended: () => {
      snapshot.currentTime = snapshot.duration
      setPlaying(false)
      callbacks.onEnded(null)
    },
    boundary: (id: number) => {
      // Native/gapless backends expose the new track before notifying the controller.
      selectBackendTrack(id)
      callbacks.onEnded(id)
      callbacks.onDurationChange(snapshot.duration)
      setPlaying(true)
    },
    setBuffering: (value: boolean) => callbacks.onBufferingChange?.(value),
    setPosition: (seconds: number) => {
      snapshot.currentTime = seconds
      callbacks.onTimeUpdate(snapshot)
    },
    reportState: () => {
      callbacks.onTimeUpdate(snapshot)
      callbacks.onPlayingChange(snapshot.isPlaying)
      callbacks.onBufferingChange?.(false)
    },
  }
}

describe('playback statistics across controller and tracker', () => {
  it('continues playing and recording the current song after a shuffle lookup fails', async () => {
    const recordListeningProgress = vi.fn<
      NonNullable<PlaybackDependencies['recordListeningProgress']>
    >(async () => ({ ok: true, epoch: 1 }))
    const { api, tracks, runtime, record, setPosition } = setup('html-audio', {
      getRandomTrack: async () => {
        throw new Error('Catalog lookup failed')
      },
      getListeningEpoch: async () => 1,
      recordListeningProgress,
    })
    api.setEffectivePlayThresholdPercent(10)
    await api.playTrackFromQueue(tracks, 1, { playbackMode: 'shuffle' })
    await api.playNext()
    expect(api.state.error).toBe('Catalog lookup failed')
    expect(api.state.isPlaying).toBe(true)
    expect(runtime.getSnapshot()).toMatchObject({ trackId: 1, isPlaying: true })
    expect(api.isPlaybackPending.value).toBe(false)

    setPosition(1)
    await vi.advanceTimersByTimeAsync(1000)
    api.pause()
    expect(record).toHaveBeenCalledOnce()
    expect(record.mock.calls[0][0].trackId).toBe(1)
    expect(recordListeningProgress).toHaveBeenCalledWith(
      expect.objectContaining({
        trackId: 1,
        samples: [expect.objectContaining({ startSeconds: 0, endSeconds: 1 })],
      }),
    )
  })

  it('waits for both statistics trackers before reporting a failed exit and accepts a retry', async () => {
    let releaseEpoch!: (epoch: number) => void
    const epoch = new Promise<number>((resolve) => {
      releaseEpoch = resolve
    })
    const { api, tracks, record, prepareShutdown } = setup('html-audio', {
      getListeningEpoch: () => epoch,
      recordListeningProgress: async () => ({ ok: true, epoch: 0 }),
    })
    record.mockRejectedValue(new Error('database busy'))
    await api.playTrackFromQueue([tracks[0]], 1)
    await vi.advanceTimersByTimeAsync(6000)
    expect(record).toHaveBeenCalledTimes(1)
    const failed = vi.fn()
    const closing = prepareShutdown().catch(failed)
    await vi.advanceTimersByTimeAsync(0)
    expect(record).toHaveBeenCalledTimes(2)
    expect(failed).not.toHaveBeenCalled()
    releaseEpoch(0)
    await closing
    expect(failed).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Unable to save final effective play counts' }),
    )
    record.mockResolvedValue({ ok: true })
    await prepareShutdown()
    expect(record).toHaveBeenCalledTimes(3)
    expect(new Set(record.mock.calls.map(([payload]) => payload.sessionId)).size).toBe(1)
  })
  it('resumes counting after a failed exit, retaining the original record for retry', async () => {
    const { api, tracks, record, prepareShutdown } = setup()
    record.mockRejectedValue(new Error('busy'))
    await api.playTrackFromQueue(tracks, 1)
    await vi.advanceTimersByTimeAsync(6000)
    await expect(prepareShutdown()).rejects.toThrow()
    const original = record.mock.calls[0][0]
    record.mockResolvedValue({ ok: true })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(record.mock.calls.map(([payload]) => payload)).toEqual([original, original, original])
    await api.playTrackFromQueue(tracks, 2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(record.mock.calls.map(([payload]) => payload.trackId)).toEqual([1, 1, 1, 2])
  })

  it('retains partial effective play when only the listening progress drain times out', async () => {
    const { api, tracks, record, prepareShutdown } = setup('html-audio', {
      getListeningEpoch: () => new Promise(() => {}),
      recordListeningProgress: async () => ({ ok: true, epoch: 1 }),
    })
    await api.playTrackFromQueue(tracks, 1)
    await vi.advanceTimersByTimeAsync(3000)
    const failed = expect(prepareShutdown()).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(2000)
    await failed
    await vi.advanceTimersByTimeAsync(3000)
    expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ trackId: 1 }))
  })

  it.each(['seek', 'buffer'] as const)('preserves %s across a failed exit', async (action) => {
    const { api, tracks, record, prepareShutdown, ended, setBuffering } = setup('html-audio', {
      getListeningEpoch: () => new Promise(() => {}),
      recordListeningProgress: async () => ({ ok: true, epoch: 1 }),
    })
    if (action === 'seek') api.setEffectivePlayThresholdPercent(100)
    await api.playTrackFromQueue(tracks, 1)
    if (action === 'buffer') setBuffering(true)
    const failed = expect(prepareShutdown()).rejects.toThrow('timed out')
    if (action === 'seek') api.seekTo(9)
    await vi.advanceTimersByTimeAsync(2000)
    await failed
    if (action === 'seek') {
      ended()
    } else {
      await vi.advanceTimersByTimeAsync(6000)
      expect(record).not.toHaveBeenCalled()
      setBuffering(false)
      await vi.advanceTimersByTimeAsync(6000)
    }
    expect(record).toHaveBeenCalledTimes(action === 'seek' ? 0 : 1)
  })

  it.each(['counts', 'progress'] as const)(
    'keeps recording listening intervals for the next song after %s writes fail during exit',
    async (failure) => {
      const progress = vi.fn<NonNullable<PlaybackDependencies['recordListeningProgress']>>(
        async () => ({ ok: true, epoch: 1 }),
      )
      const { api, tracks, record, prepareShutdown, setPosition } = setup('html-audio', {
        getListeningEpoch: async () => 1,
        recordListeningProgress: progress,
      })
      const failedWrite = failure === 'counts' ? record : progress
      failedWrite.mockRejectedValue(new Error('busy'))
      await api.playTrackFromQueue(tracks, 1)
      for (let second = 1; second <= 6; second++) {
        setPosition(second)
        await vi.advanceTimersByTimeAsync(1000)
      }
      await expect(prepareShutdown()).rejects.toThrow()
      record.mockResolvedValue({ ok: true })
      progress.mockResolvedValue({ ok: true, epoch: 1 })
      await api.playTrackFromQueue(tracks, 2)
      setPosition(1)
      await vi.advanceTimersByTimeAsync(1000)
      api.pause()
      await prepareShutdown()
      expect(progress).toHaveBeenCalledWith(
        expect.objectContaining({
          trackId: 2,
          samples: [expect.objectContaining({ startSeconds: 0, endSeconds: 1, playedSeconds: 1 })],
        }),
      )
    },
  )

  it('waits for a natural completion that arrives while the other tracker is draining', async () => {
    let releaseEpoch!: (epoch: number) => void
    const epoch = new Promise<number>((resolve) => {
      releaseEpoch = resolve
    })
    const { api, tracks, record, prepareShutdown, ended } = setup('html-audio', {
      getListeningEpoch: () => epoch,
      recordListeningProgress: async () => ({ ok: true, epoch: 1 }),
    })
    api.setEffectivePlayThresholdPercent(100)
    await api.playTrackFromQueue([tracks[0]], 1)
    await vi.advanceTimersByTimeAsync(9_000)
    const closing = prepareShutdown()
    await vi.advanceTimersByTimeAsync(0)
    ended()
    releaseEpoch(1)
    await closing
    expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ trackId: 1 }))
  })

  it('keeps the original exit deadline when a natural completion needs a final write', async () => {
    let releaseEpoch!: (epoch: number) => void
    const epoch = new Promise<number>((resolve) => {
      releaseEpoch = resolve
    })
    const { api, tracks, record, prepareShutdown, ended } = setup('html-audio', {
      getListeningEpoch: () => epoch,
      recordListeningProgress: async () => ({ ok: true, epoch: 1 }),
    })
    api.setEffectivePlayThresholdPercent(100)
    record.mockReturnValue(new Promise(() => {}))
    await api.playTrackFromQueue([tracks[0]], 1)
    await vi.advanceTimersByTimeAsync(9000)
    const rejected = vi.fn()
    void prepareShutdown().catch(rejected)
    await vi.advanceTimersByTimeAsync(1500)
    ended()
    releaseEpoch(1)
    await vi.advanceTimersByTimeAsync(500)
    expect(rejected).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Effective play shutdown timed out' }),
    )
  })

  it('retains the requested native track while its first snapshot is pending on exit failure', async () => {
    const { api, tracks, record, runtime, prepareShutdown } = setup('mpv', {
      getListeningEpoch: () => new Promise(() => {}),
      recordListeningProgress: async () => ({ ok: true, epoch: 1 }),
    })
    const start = runtime.start.getMockImplementation()!
    let acknowledge!: () => void
    const ack = new Promise<void>((resolve) => {
      acknowledge = resolve
    })
    runtime.start.mockImplementationOnce(async (id) => {
      await ack
      await start(id)
    })
    const loading = api.playTrackFromQueue(tracks, 2)
    await vi.advanceTimersByTimeAsync(0)
    expect(runtime.start).toHaveBeenCalled()
    expect(runtime.getSnapshot().trackId).toBeNull()
    const failed = expect(prepareShutdown()).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(2000)
    await failed
    acknowledge()
    await loading
    await vi.advanceTimersByTimeAsync(60_000)
    expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ trackId: 2 }))
  })

  it('counts only the audible intervals when paused and resumed between timer ticks', async () => {
    const { api, tracks, record } = setup()
    await api.playTrackFromQueue([tracks[0]], 1)
    for (let cycle = 0; cycle < 6; cycle += 1) {
      api.pause()
      await vi.advanceTimersByTimeAsync(900)
      await api.play()
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(record).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(4_900)
    api.pause()
    expect(record).toHaveBeenCalledTimes(1)
  })

  it('preserves partial progress across a long pause without adding paused time', async () => {
    const { api, tracks, record } = setup()
    await api.playTrackFromQueue([tracks[0]], 1)
    await vi.advanceTimersByTimeAsync(4_500)
    api.pause()
    await vi.advanceTimersByTimeAsync(30_000)
    api.setEffectivePlayThresholdPercent(90)
    expect(record).not.toHaveBeenCalled()
    await api.play()
    await vi.advanceTimersByTimeAsync(1_000)
    api.pause()
    expect(record).toHaveBeenCalledTimes(1)
  })

  it('settles a qualifying final fraction before a manual track switch', async () => {
    const { api, tracks, record } = setup()
    await api.playTrackFromQueue(tracks, 1)
    await vi.advanceTimersByTimeAsync(5_600)
    expect(record).not.toHaveBeenCalled()
    await api.playTrackFromQueue(tracks, 2)
    expect(record).toHaveBeenCalledTimes(1)
    expect(record.mock.calls[0][0]).toMatchObject({ trackId: 1 })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(record).toHaveBeenCalledTimes(1)
  })

  it.each(['gapless', 'mpv'] as const)(
    'settles the outgoing track with its own duration at a %s boundary',
    async (kind) => {
      const { api, tracks, record, runtime, boundary } = setup(kind)
      await api.playTrackFromQueue(tracks, 1)
      await vi.advanceTimersByTimeAsync(0)
      expect(runtime.scheduleNext).toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(5_600)
      boundary(2)
      expect(api.state.currentTrackId).toBe(2)
      expect(record).toHaveBeenCalledTimes(1)
      expect(record.mock.calls[0][0]).toMatchObject({ trackId: 1 })
      await vi.advanceTimersByTimeAsync(1_000)
      expect(record).toHaveBeenCalledTimes(1)
      expect(runtime.start).toHaveBeenCalledTimes(1)
    },
  )

  it('keeps both statistics sessions alive when a native boundary is delivered twice', async () => {
    const recordListeningProgress = vi.fn<
      NonNullable<PlaybackDependencies['recordListeningProgress']>
    >(async () => ({ ok: true, epoch: 1 }))
    const { api, tracks, record, runtime, boundary, setPosition, ended } = setup('mpv', {
      getListeningEpoch: async () => 1,
      recordListeningProgress,
    })
    api.setEffectivePlayThresholdPercent(100)
    await api.playTrackFromQueue(tracks, 1, { playbackMode: 'sequential' })
    await vi.advanceTimersByTimeAsync(0)
    expect(runtime.scheduleNext).toHaveBeenCalledOnce()
    boundary(2)
    boundary(2)
    expect(api.state.currentTrackId).toBe(2)
    expect(api.state.isPlaying).toBe(true)
    expect(record.mock.calls.map(([play]) => play.trackId)).toEqual([1])

    setPosition(1)
    await vi.advanceTimersByTimeAsync(1_000)
    api.pause()
    expect(recordListeningProgress).toHaveBeenCalledWith(
      expect.objectContaining({
        trackId: 2,
        samples: [expect.objectContaining({ startSeconds: 0, endSeconds: 1 })],
      }),
    )
    await api.play()
    expect(runtime.resume).toHaveBeenCalledOnce()
    expect(runtime.start).toHaveBeenCalledOnce()
    ended()
    expect(record.mock.calls.map(([play]) => play.trackId)).toEqual([1, 2])
  })

  it('starts a new session when replaying HTMLAudio after the queue ends', async () => {
    const { api, tracks, record, runtime, ended } = setup()
    await api.playTrackFromQueue([tracks[0]], 1, { playbackMode: 'sequential' })
    await vi.advanceTimersByTimeAsync(10_000)
    ended()
    await vi.advanceTimersByTimeAsync(0)
    expect(api.state.isPlaying).toBe(false)
    expect(record).toHaveBeenCalledTimes(1)
    await api.play()
    expect(runtime.start).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(6_000)
    expect(record).toHaveBeenCalledTimes(2)
    expect(record.mock.calls[0][0].sessionId).not.toBe(record.mock.calls[1][0].sessionId)
  })

  it('counts each HTMLAudio repeat-one round once', async () => {
    const { api, tracks, record, ended } = setup()
    await api.playTrackFromQueue([tracks[0]], 1, { playbackMode: 'repeat-one' })
    for (let round = 1; round <= 2; round += 1) {
      await vi.advanceTimersByTimeAsync(10_000)
      expect(record).toHaveBeenCalledTimes(round)
      ended()
      await vi.advanceTimersByTimeAsync(0)
    }
    await vi.advanceTimersByTimeAsync(6_000)
    expect(record).toHaveBeenCalledTimes(3)
    expect(new Set(record.mock.calls.map(([payload]) => payload.sessionId)).size).toBe(3)
  })

  it('applies a lower threshold on the next repeat of the same track', async () => {
    const { api, tracks, record, ended } = setup()
    api.setEffectivePlayThresholdPercent(80)
    await api.playTrackFromQueue([tracks[0]], 1, { playbackMode: 'repeat-one' })
    await vi.advanceTimersByTimeAsync(3_000)
    api.setEffectivePlayThresholdPercent(20)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(record).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(record).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2_000)
    ended()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(record).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(record).toHaveBeenCalledTimes(2)
    expect(record.mock.calls[0][0].sessionId).not.toBe(record.mock.calls[1][0].sessionId)
  })

  it('counts an unseeked natural end at 100 percent despite notification timing', async () => {
    const { api, tracks, record, ended } = setup()
    api.setEffectivePlayThresholdPercent(100)
    await api.playTrackFromQueue([tracks[0]], 1, { playbackMode: 'repeat-one' })
    for (let round = 0; round < 2; round++) {
      await vi.advanceTimersByTimeAsync(9_980)
      expect(record).toHaveBeenCalledTimes(round)
      ended()
      await vi.advanceTimersByTimeAsync(0)
      expect(record).toHaveBeenCalledTimes(round + 1)
    }
  })

  it('does not count a seek to the end as full playback', async () => {
    const { api, tracks, record, ended } = setup()
    api.setEffectivePlayThresholdPercent(100)
    await api.playTrackFromQueue([tracks[0]], 1)
    await vi.advanceTimersByTimeAsync(1_000)
    api.seekTo(9)
    await vi.advanceTimersByTimeAsync(1_000)
    ended()
    await vi.advanceTimersByTimeAsync(0)
    expect(record).not.toHaveBeenCalled()
  })

  it('keeps accumulated playback through seeks without counting position jumps', async () => {
    const { api, tracks, record } = setup()
    await api.playTrackFromQueue([tracks[0]], 1)
    await vi.advanceTimersByTimeAsync(2_800)
    api.seekTo(9)
    await vi.advanceTimersByTimeAsync(0)
    expect(record).not.toHaveBeenCalled()
    api.seekTo(0)
    await vi.advanceTimersByTimeAsync(2_700)
    api.pause()
    expect(record).toHaveBeenCalledTimes(1)
  })

  it('retries a qualified outgoing session after a transient failure and track switch', async () => {
    const { api, tracks, record } = setup()
    record.mockRejectedValueOnce(new Error('database busy'))
    await api.playTrackFromQueue(tracks, 1)
    await vi.advanceTimersByTimeAsync(6_000)
    expect(record).toHaveBeenCalledTimes(1)
    const payload = record.mock.calls[0][0]
    await api.playTrackFromQueue(tracks, 2)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(record).toHaveBeenCalledTimes(2)
    expect(record.mock.calls[1][0]).toEqual(payload)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(record).toHaveBeenCalledTimes(2)
  })

  it('ignores repeated unchanged native state notifications for interval accounting', async () => {
    const { api, tracks, record, reportState } = setup('mpv')
    await api.playTrackFromQueue([tracks[0]], 1)
    for (let tick = 0; tick < 60; tick += 1) {
      await vi.advanceTimersByTimeAsync(100)
      reportState()
    }
    expect(record).toHaveBeenCalledTimes(1)
  })

  it.each(['pending-retry', 'in-flight'] as const)(
    'discards old %s records when statistics are reset',
    async (phase) => {
      const { api, tracks, record, resetStats } = setup()
      let rejectRecord!: (error: Error) => void
      if (phase === 'in-flight') {
        record.mockReturnValueOnce(
          new Promise((_resolve, reject) => {
            rejectRecord = reject
          }),
        )
      } else {
        record.mockRejectedValueOnce(new Error('database busy'))
      }
      await api.playTrackFromQueue([tracks[0]], 1)
      await vi.advanceTimersByTimeAsync(6_000)
      expect(record).toHaveBeenCalledTimes(1)
      resetStats()
      if (phase === 'in-flight') rejectRecord(new Error('late failure'))
      await vi.advanceTimersByTimeAsync(30_000)
      expect(record).toHaveBeenCalledTimes(1)
    },
  )
})
