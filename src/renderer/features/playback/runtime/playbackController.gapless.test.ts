import { describe, expect, it, vi } from 'vitest'
import { toRaw } from 'vue'
import { createPlaybackController } from './playbackController'
import type { PlaybackDependencies } from './playbackDependencies'
import type {
  PlaybackAudioCallbacks,
  PlaybackAudioRuntime,
  PlaybackAudioSnapshot,
} from '../audio/playbackAudioRuntime'
import type { PlaybackTrack } from '../types'
import { PLAYBACK_METADATA_BATCH_SIZE } from '@shared/types/playback'
import type { TrackListItem } from '@shared/types/libraryScan'
import { SharedLibraryCatalogLoad } from '@renderer/shared/catalog/sharedLibraryCatalogLoad'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((finish) => (resolve = finish))
  return { promise, resolve }
}

function makeTracks(count: number): PlaybackTrack[] {
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    title: String(i + 1),
    artist: 'Artist',
    albumArtist: 'Artist',
    album: i < 2 ? 'First album' : 'Second album',
    durationSeconds: 10,
    artworkCacheKey: null,
  }))
}

function setup(tracks = makeTracks(4)) {
  let callbacks!: PlaybackAudioCallbacks
  let changed!: Parameters<PlaybackDependencies['onLibraryChanged']>[0]
  let snapshot: PlaybackAudioSnapshot = {
    kind: 'idle',
    trackId: null,
    currentTime: 0,
    duration: 0,
    isPlaying: false,
    hasCurrentData: false,
  }
  const prepareSource = vi.fn(async (id: number) => ({ url: `audio://${id}` }))
  const runtime = {
    prepareStart: prepareSource,
    prepareNext: prepareSource,
    start: vi.fn(async (trackId: number) => {
      snapshot = {
        kind: 'mpv',
        trackId,
        currentTime: 0,
        duration: 10,
        isPlaying: true,
        hasCurrentData: true,
      }
      callbacks.onPlayingChange(true)
    }),
    resume: vi.fn(async () => {
      snapshot.isPlaying = true
      callbacks.onPlayingChange(true)
    }),
    pause: vi.fn(() => {
      snapshot.isPlaying = false
      callbacks.onPlayingChange(false)
    }),
    seek: vi.fn<PlaybackAudioRuntime['seek']>(async () => undefined),
    setVolume: vi.fn(),
    scheduleNext: vi.fn<PlaybackAudioRuntime['scheduleNext']>(async () => true),
    cancelScheduledNext: vi.fn(),
    clear: vi.fn(),
    getSnapshot: () => snapshot,
    dispose: vi.fn(),
  }
  const deps: PlaybackDependencies = {
    getPlaybackTracks: vi.fn(async (ids) =>
      ids.map((id) => ({
        id,
        title: `Edited ${id}`,
        artist: 'New artist',
        album: 'New album',
        albumArtist: 'New album artist',
        artworkCacheKey: null,
        durationSeconds: 10,
      })),
    ),
    getRandomTrack: vi.fn(async () => tracks[1]),
    getAlbumTracks: vi.fn(async () => ({
      albumArtist: 'Artist',
      album: 'First album',
      tracks: tracks.slice(0, 2),
    })),
    getRandomAlbumTracks: vi.fn(async () => ({
      albumArtist: 'Artist',
      album: 'Second album',
      tracks: tracks.slice(2),
    })),
    onLibraryChanged: (callback) => {
      changed = callback
      return () => undefined
    },
    recordEffectivePlay: vi.fn(async () => ({ ok: true })),
    storage: { getItem: () => null, setItem: vi.fn() },
    diagnostics: { warn: vi.fn(), error: vi.fn() },
    createAudioRuntime: (value) => {
      callbacks = value
      return runtime
    },
  }
  const controller = createPlaybackController(deps)
  return {
    ...controller,
    deps,
    runtime,
    tracks,
    boundary(trackId: number) {
      snapshot = { ...snapshot, trackId, currentTime: 0 }
      callbacks.onEnded(trackId)
    },
    timeUpdate(currentTime: number) {
      snapshot = { ...snapshot, currentTime }
      callbacks.onTimeUpdate({ currentTime, duration: snapshot.duration })
    },
    stateEvent(trackId: number, isPlaying: boolean, buffering: boolean) {
      snapshot = {
        ...snapshot,
        kind: 'mpv',
        trackId,
        isPlaying,
        hasCurrentData: !buffering,
      }
      callbacks.onDurationChange(snapshot.duration)
      callbacks.onTimeUpdate({ currentTime: snapshot.currentTime, duration: snapshot.duration })
      callbacks.onPlayingChange(isPlaying)
      callbacks.onBufferingChange?.(buffering)
    },
    bufferedBoundary(trackId: number) {
      snapshot = {
        ...snapshot,
        kind: 'mpv',
        trackId,
        currentTime: 0,
        isPlaying: false,
        hasCurrentData: false,
      }
      callbacks.onEnded(trackId)
      callbacks.onDurationChange(snapshot.duration)
      callbacks.onTimeUpdate({ currentTime: snapshot.currentTime, duration: snapshot.duration })
      callbacks.onPlayingChange(false)
      callbacks.onBufferingChange?.(true)
    },
    naturalEnded() {
      snapshot = {
        kind: 'idle',
        trackId: null,
        currentTime: snapshot.currentTime,
        duration: snapshot.duration,
        isPlaying: false,
        hasCurrentData: false,
      }
      callbacks.onDurationChange(snapshot.duration)
      callbacks.onTimeUpdate({ currentTime: snapshot.currentTime, duration: snapshot.duration })
      callbacks.onPlayingChange(false)
      callbacks.onBufferingChange?.(false)
      callbacks.onEnded(null)
    },
    changed(reason: string, trackIds: number[]) {
      changed({ reason, trackIds, filePaths: [] })
    },
    nextId() {
      return runtime.scheduleNext.mock.calls.at(-1)?.[0]
    },
  }
}

function setupAlbumCatalog() {
  const catalog = [1, 2, 3, 4, 5].map((id) => ({
    id,
    title: String(id),
    album: id === 5 ? 'B' : 'A',
    artist: 'Artist',
    albumArtist: 'Artist',
    durationSeconds: 10,
    artworkCacheKey: null,
  }))
  const test = setup(catalog.map((track) => ({ ...track })))
  const album = (name: string) => ({
    albumArtist: 'Artist',
    album: name,
    tracks: catalog.filter((track) => track.album === name).map((track) => ({ ...track })),
  })
  vi.mocked(test.deps.getPlaybackTracks!).mockImplementation(async (ids) =>
    catalog.filter((track) => ids.includes(track.id)).map((track) => ({ ...track })),
  )
  vi.mocked(test.deps.getAlbumTracks).mockImplementation(async (key) => album(key.album))
  vi.mocked(test.deps.getRandomAlbumTracks).mockImplementation(async (key) =>
    album(key?.album === 'A' ? 'B' : 'A'),
  )
  const moveThirdTrack = () => {
    catalog[2].album = 'B'
    test.changed('metadata-refresh', [3])
  }
  return { ...test, catalog, album, moveThirdTrack }
}

describe('album shuffle after a catalog metadata edit', () => {
  it.each(['manual', 'gapless'])(
    'waits for the new current album during a %s catalog lookup',
    async (operation) => {
      const t = setupAlbumCatalog()
      const albumLookup = deferred<ReturnType<typeof t.album>>()
      const refreshed = deferred<PlaybackTrack[]>()
      try {
        t.catalog[2].album = 'B'
        t.catalog[3].album = 'C'
        t.catalog[4].album = 'C'
        t.api.setGaplessPlaybackEnabled(false)
        await t.api.playTrackFromQueue(t.album('A').tracks, 1, { playbackMode: 'album-shuffle' })
        vi.mocked(t.deps.getAlbumTracks).mockReturnValueOnce(albumLookup.promise)
        vi.mocked(t.deps.getRandomAlbumTracks).mockResolvedValue(t.album('C'))
        const next =
          operation === 'manual' ? t.api.playNext() : t.api.setGaplessPlaybackEnabled(true)
        await vi.waitFor(() => expect(t.deps.getAlbumTracks).toHaveBeenCalledOnce())
        vi.mocked(t.deps.getPlaybackTracks!).mockReturnValueOnce(refreshed.promise)
        t.catalog[0].album = 'B'
        t.changed('metadata-refresh', [1])
        albumLookup.resolve(t.album('A'))
        await new Promise((resolve) => setTimeout(resolve, 0))
        expect(t.deps.getAlbumTracks).toHaveBeenCalledOnce()
        expect(t.deps.getRandomAlbumTracks).not.toHaveBeenCalled()
        expect(t.api.state.currentTrackId).toBe(1)
        refreshed.resolve([{ ...t.catalog[0] }])
        await next
        if (operation === 'manual') expect(t.api.state.currentTrackId).toBe(3)
        else await vi.waitFor(() => expect(t.nextId()).toBe(3))
        expect(t.deps.getRandomAlbumTracks).not.toHaveBeenCalled()
      } finally {
        refreshed.resolve([t.catalog[0]])
        albumLookup.resolve(t.album('A'))
        t.dispose()
      }
    },
  )

  it.each(['library', 'playlist'])(
    'uses the newest pending candidate edit in the %s scope',
    async (scope) => {
      const t = setupAlbumCatalog()
      const older = deferred<PlaybackTrack[]>()
      const newer = deferred<PlaybackTrack[]>()
      try {
        t.api.setGaplessPlaybackEnabled(false)
        await t.api.playTrackFromQueue(t.tracks, 1, {
          playbackMode: 'album-shuffle',
          shufflePool: scope === 'playlist' ? t.tracks : undefined,
        })
        await t.api.playNext()
        expect(t.api.state.currentTrackId).toBe(2)
        vi.mocked(t.deps.getPlaybackTracks!)
          .mockReturnValueOnce(older.promise)
          .mockReturnValueOnce(newer.promise)
        t.changed('metadata-refresh', [3])
        const next = t.api.playNext()
        t.moveThirdTrack()
        await new Promise((resolve) => setTimeout(resolve, 0))
        expect(t.api.state.currentTrackId).toBe(2)
        newer.resolve([{ ...t.catalog[2] }])
        await next
        expect(t.api.state.currentTrackId).toBe(4)
        older.resolve([{ ...t.catalog[2], album: 'A' }])
        await new Promise((resolve) => setTimeout(resolve, 0))
        expect(t.api.state.queue.map(({ id }) => id)).toEqual([1, 2, 4])
      } finally {
        older.resolve([t.catalog[2]])
        newer.resolve([t.catalog[2]])
        t.dispose()
      }
    },
  )

  it('continues natural playback after an owned metadata lookup fails', async () => {
    const t = setupAlbumCatalog()
    const refreshed = deferred<void>()
    try {
      t.api.setGaplessPlaybackEnabled(false)
      await t.api.playTrackFromQueue(t.tracks, 1, { playbackMode: 'album-shuffle' })
      vi.mocked(t.deps.getPlaybackTracks!).mockImplementationOnce(async () => {
        await refreshed.promise
        throw new Error('metadata unavailable')
      })
      t.changed('metadata-refresh', [5])
      t.naturalEnded()
      refreshed.resolve()
      await vi.waitFor(() => expect(t.api.state.currentTrackId).toBe(2))
      expect(t.deps.diagnostics.warn).toHaveBeenCalled()
    } finally {
      refreshed.resolve()
      t.dispose()
    }
  })

  it.each(['manual', 'gapless'])(
    'abandons the waiting %s lookup when another song starts',
    async (operation) => {
      const t = setupAlbumCatalog()
      const refreshed = deferred<PlaybackTrack[]>()
      try {
        t.api.setGaplessPlaybackEnabled(false)
        await t.api.playTrackFromQueue(t.tracks, 1, { playbackMode: 'album-shuffle' })
        vi.mocked(t.deps.getPlaybackTracks!).mockReturnValueOnce(refreshed.promise)
        t.changed('metadata-refresh', [1])
        const next =
          operation === 'manual' ? t.api.playNext() : t.api.setGaplessPlaybackEnabled(true)
        await t.api.playTrackFromQueue(t.tracks, 4, { playbackMode: 'sequential' })
        refreshed.resolve([{ ...t.catalog[0], album: 'C' }])
        await next
        await new Promise((resolve) => setTimeout(resolve, 0))
        expect(t.api.state.currentTrackId).toBe(4)
        expect(t.deps.getAlbumTracks).not.toHaveBeenCalled()
        expect(t.deps.getRandomAlbumTracks).not.toHaveBeenCalled()
      } finally {
        refreshed.resolve([t.catalog[0]])
        t.dispose()
      }
    },
  )

  it.each([
    { scope: 'catalog', gapless: false, next: 3 },
    { scope: 'catalog', gapless: true, next: 3 },
    { scope: 'playlist', gapless: false, next: 4 },
    { scope: 'playlist', gapless: true, next: 4 },
  ])(
    'uses the $scope order when an unseen song joins the current album (gapless=$gapless)',
    async ({ scope, gapless, next }) => {
      const t = setupAlbumCatalog()
      try {
        t.catalog[2].album = 'B'
        const initial = t.album('A').tracks
        t.api.setGaplessPlaybackEnabled(false)
        await t.api.playTrackFromQueue(initial, 1, {
          playbackMode: 'album-shuffle',
          shufflePool: scope === 'playlist' ? initial : undefined,
        })
        await t.api.playNext()
        expect(t.api.state.queue.map(({ id }) => id)).toEqual([1, 2, 4])
        if (gapless) {
          t.api.setGaplessPlaybackEnabled(true)
          await vi.waitFor(() => expect(t.nextId()).toBe(4))
        }
        t.catalog[2].album = 'A'
        t.changed('metadata-refresh', [3, 99, 100])
        if (gapless) {
          await vi.waitFor(() => expect(t.nextId()).toBe(next))
          t.boundary(next)
        } else await t.api.playNext()
        expect(t.api.state.currentTrackId).toBe(next)
        expect(t.api.state.queue.map(({ id }) => id)).toEqual(
          scope === 'catalog' ? [1, 2, 3, 4] : [1, 2, 4],
        )
        expect(t.deps.getPlaybackTracks).not.toHaveBeenCalled()
        if (scope === 'playlist') expect(t.deps.getAlbumTracks).not.toHaveBeenCalled()
      } finally {
        t.dispose()
      }
    },
  )

  it('keeps a submitted random album and its full queue on an unrelated catalog edit', async () => {
    const t = setupAlbumCatalog()
    try {
      t.catalog[2].album = 'B'
      await t.api.playTrackFromQueue(t.album('A').tracks, 4, { playbackMode: 'album-shuffle' })
      await vi.waitFor(() => expect(t.nextId()).toBe(3))
      const schedules = t.runtime.scheduleNext.mock.calls.length
      t.changed('metadata-refresh', [99])
      await vi.waitFor(() =>
        expect(t.deps.getAlbumTracks).toHaveBeenCalledWith({ albumArtist: 'Artist', album: 'B' }),
      )
      expect(t.deps.getRandomAlbumTracks).toHaveBeenCalledOnce()
      expect(t.runtime.scheduleNext).toHaveBeenCalledTimes(schedules)
      t.boundary(3)
      expect(t.api.state.queue.map(({ id }) => id)).toEqual([3, 5])
      await vi.waitFor(() => expect(t.nextId()).toBe(5))
    } finally {
      t.dispose()
    }
  })

  it('keeps an earlier membership check effective when a second unknown edit resolves first', async () => {
    const t = setupAlbumCatalog()
    try {
      t.catalog[2].album = 'B'
      await t.api.playTrackFromQueue(t.album('A').tracks, 2, { playbackMode: 'album-shuffle' })
      await vi.waitFor(() => expect(t.nextId()).toBe(4))
      const check = deferred<ReturnType<typeof t.album>>()
      vi.mocked(t.deps.getAlbumTracks).mockReturnValueOnce(check.promise)
      t.catalog[2].album = 'A'
      t.changed('metadata-refresh', [3])
      t.changed('metadata-refresh', [98, 99])
      await vi.waitFor(() => expect(t.deps.getAlbumTracks).toHaveBeenCalledTimes(3))
      check.resolve(t.album('A'))
      await vi.waitFor(() => expect(t.nextId()).toBe(3))
      expect(t.deps.getPlaybackTracks).not.toHaveBeenCalled()
    } finally {
      t.dispose()
    }
  })

  it('keeps the scheduled track when a display edit preserves its normalized album identity', async () => {
    const t = setupAlbumCatalog()
    try {
      await t.api.playTrackFromQueue(t.tracks, 2, { playbackMode: 'album-shuffle' })
      await vi.waitFor(() => expect(t.nextId()).toBe(3))
      const schedules = t.runtime.scheduleNext.mock.calls.length
      Object.assign(t.catalog[2], { title: 'Edited', album: ' a ', albumArtist: 'ARTIST' })
      t.changed('metadata-refresh', [3])
      await vi.waitFor(() => expect(t.api.state.queue[2].title).toBe('Edited'))
      expect(t.runtime.scheduleNext).toHaveBeenCalledTimes(schedules)
      expect(t.deps.getAlbumTracks).toHaveBeenCalledOnce()
    } finally {
      t.dispose()
    }
  })

  it.each(['playlist', 'library'])(
    'refreshes cached album members in the %s scope',
    async (scope) => {
      const t = setupAlbumCatalog()
      try {
        t.api.setGaplessPlaybackEnabled(false)
        const tracks = t.tracks.slice(0, 4)
        await t.api.playTrackFromQueue(tracks, 1, {
          playbackMode: 'album-shuffle',
          shufflePool: scope === 'playlist' ? tracks : undefined,
        })
        await t.api.playNext()
        expect(t.api.state.currentTrackId).toBe(2)
        t.moveThirdTrack()
        await vi.waitFor(() => expect(t.api.state.queue[2].album).toBe('B'))
        await t.api.playNext()
        expect(t.api.state.currentTrackId).toBe(4)
        expect(t.api.state.queue.map(({ id }) => id)).toEqual([1, 2, 4])
        if (scope === 'playlist') expect(t.deps.getAlbumTracks).not.toHaveBeenCalled()
      } finally {
        t.dispose()
      }
    },
  )

  it('restores the previous song and recomputes its album membership on Next', async () => {
    const t = setupAlbumCatalog()
    try {
      t.api.setGaplessPlaybackEnabled(false)
      await t.api.playTrackFromQueue(t.tracks, 1, { playbackMode: 'album-shuffle' })
      await t.api.playNext()
      await t.api.playNext()
      expect(t.api.state.currentTrackId).toBe(3)
      t.moveThirdTrack()
      await vi.waitFor(() => expect(t.api.state.currentTrack?.album).toBe('B'))
      await t.api.playPrevious()
      expect(t.api.state.currentTrackId).toBe(2)
      await t.api.playNext()
      expect(t.api.state.currentTrackId).toBe(4)
    } finally {
      t.dispose()
    }
  })

  it('supersedes a submitted candidate but adopts its real album if the decoder already entered it', async () => {
    const t = setupAlbumCatalog()
    const ack = deferred<boolean>()
    try {
      t.api.setGaplessPlaybackEnabled(false)
      await t.api.playTrackFromQueue(t.tracks.slice(0, 4), 1, { playbackMode: 'album-shuffle' })
      await t.api.playNext()
      t.runtime.scheduleNext.mockReturnValueOnce(ack.promise)
      t.api.setGaplessPlaybackEnabled(true)
      await vi.waitFor(() => expect(t.nextId()).toBe(3))
      t.moveThirdTrack()
      await vi.waitFor(() => expect(t.nextId()).toBe(4))
      expect(t.api.state.currentTrackId).toBe(2)
      t.boundary(3)
      await vi.waitFor(() => expect(t.nextId()).toBe(5))
      expect(t.api.state.currentTrack?.album).toBe('B')
      expect(t.deps.getAlbumTracks).toHaveBeenCalledWith({ albumArtist: 'Artist', album: 'B' })
      expect(t.runtime.start).toHaveBeenCalledTimes(2)
      await t.api.playPrevious()
      expect(t.api.state.currentTrackId).toBe(2)
      await vi.waitFor(() => expect(t.nextId()).toBe(4))
    } finally {
      ack.resolve(true)
      t.dispose()
    }
  })

  it.each(['manual', 'gapless'])(
    'discards a stale %s catalog lookup with a previously unseen member',
    async (operation) => {
      const t = setupAlbumCatalog()
      const stale = t.album('A')
      const response = deferred<typeof stale>()
      try {
        t.api.setGaplessPlaybackEnabled(false)
        await t.api.playTrackFromQueue([t.tracks[1]], 2, { playbackMode: 'album-shuffle' })
        vi.mocked(t.deps.getAlbumTracks).mockReturnValueOnce(response.promise)
        const next =
          operation === 'manual' ? t.api.playNext() : t.api.setGaplessPlaybackEnabled(true)
        await vi.waitFor(() => expect(t.deps.getAlbumTracks).toHaveBeenCalledOnce())
        t.moveThirdTrack()
        response.resolve(stale)
        await next
        if (operation === 'manual') expect(t.api.state.currentTrackId).toBe(4)
        else {
          await vi.waitFor(() => expect(t.nextId()).toBe(4))
          expect(t.runtime.scheduleNext.mock.calls.map(([id]) => id)).toEqual([4])
        }
      } finally {
        response.resolve(stale)
        t.dispose()
      }
    },
  )
})

describe('gapless navigation across asynchronous backend boundaries', () => {
  it.each(['submitted', 'prepared', 'cancelled-before-boundary'] as const)(
    'shares the shortened queue with a %s candidate when a later track disappears',
    async (phase) => {
      const test = setup()
      const ack = deferred<boolean>()
      try {
        if (phase === 'submitted') test.runtime.scheduleNext.mockReturnValueOnce(ack.promise)
        await test.api.playTrackFromQueue(test.tracks, 1, { playbackMode: 'sequential' })
        await vi.waitFor(() => expect(test.nextId()).toBe(2))
        if (phase === 'cancelled-before-boundary') test.api.pause()
        const cancellations = test.runtime.cancelScheduledNext.mock.calls.length
        const preparations = test.runtime.prepareNext.mock.calls.length
        test.changed('track-missing', [4])
        const shortened = test.api.state.queue
        expect(shortened.map((track) => track.id)).toEqual([1, 2, 3])
        ack.resolve(true)
        await Promise.resolve()
        expect(test.runtime.cancelScheduledNext).toHaveBeenCalledTimes(cancellations)
        expect(test.runtime.prepareNext).toHaveBeenCalledTimes(preparations)
        expect(test.runtime.scheduleNext).toHaveBeenCalledOnce()
        test.boundary(2)
        expect(test.api.state.currentTrackId).toBe(2)
        expect(test.api.state.queue).toBe(shortened)
      } finally {
        test.dispose()
      }
    },
  )

  it('reuses the same large queue across boundaries until a member actually goes missing', async () => {
    const tracks = Array.from({ length: 1000 }, (_, index) => ({
      id: index + 1,
      title: String(index + 1),
      artist: null,
      album: null,
      albumArtist: null,
      durationSeconds: 10,
      artworkCacheKey: null,
    }))
    const test = setup(tracks)
    try {
      await test.api.playTrackFromQueue(tracks, 1, { playbackMode: 'sequential' })
      const original = test.api.state.queue
      // The sequential planner only visits the head of this queue. Reading the
      // last ID detects a full scan without measuring wall-clock time.
      const tail = toRaw(original[original.length - 1])
      const readTailId = vi.fn(() => tracks.length)
      Object.defineProperty(tail, 'id', { configurable: true, get: readTailId })
      for (let id = 2; id <= 11; id++) {
        if (id === 5) {
          test.changed('track-missing', [2000])
          expect(readTailId).toHaveBeenCalled()
          readTailId.mockClear()
        }
        await vi.waitFor(() => expect(test.nextId()).toBe(id))
        test.boundary(id)
        expect(test.api.state.currentTrackId).toBe(id)
        expect(test.api.state.queue).toBe(original)
      }
      expect(readTailId).not.toHaveBeenCalled()
      test.changed('track-missing', [12])
      const shortened = test.api.state.queue
      expect(shortened).not.toBe(original)
      expect(shortened.map((item) => item.id)).toEqual(
        tracks.filter((item) => item.id !== 12).map((item) => item.id),
      )
      await vi.waitFor(() => expect(test.nextId()).toBe(13))
      test.boundary(13)
      expect(test.api.state.currentTrackId).toBe(13)
      expect(test.api.state.queue).toBe(shortened)
    } finally {
      test.dispose()
    }
  })

  it.each(
    (['mutable', 'frozen'] as const).flatMap((source) =>
      (['play', 'replace', 'insert', 'insert-many', 'shuffle-pool'] as const).map((command) => ({
        source,
        command,
      })),
    ),
  )(
    'accepts a readonly $source queue through $command and keeps metadata writable internally',
    async ({ source, command }) => {
      const test = setup()
      const tracks =
        source === 'frozen' ? test.tracks.map((track) => Object.freeze({ ...track })) : test.tracks
      try {
        await test.api.playTrackFromQueue(tracks, 1, { playbackMode: 'sequential' })
        const queue = test.api.state.queue
        if (command === 'play') await test.api.playTrackFromQueue(queue, 2)
        if (command === 'replace') {
          expect(
            test.api.replaceCurrentPlaybackQueue({
              expectedSessionId: test.api.queueSession.value!.id,
              expectedTrackId: 1,
              expectedQueueTrackIds: queue.map(({ id }) => id),
              queue,
              playbackMode: 'sequential',
            }),
          ).toBe(true)
        }
        if (command === 'insert') test.api.insertTrackAfterCurrent(queue[2])
        if (command === 'insert-many') test.api.insertTracksAfterCurrent(queue.slice(1))
        if (command === 'shuffle-pool') {
          await test.api.playTrackFromQueue([queue[0]], 1, {
            playbackMode: 'shuffle',
            shufflePool: queue,
          })
        }
        if (command === 'play' || command === 'replace') expect(test.api.state.queue).toBe(queue)
        const currentId = test.api.state.currentTrackId!
        await vi.waitFor(() => expect(test.runtime.scheduleNext).toHaveBeenCalled())
        const starts = test.runtime.start.mock.calls.length
        const scheduled = test.runtime.scheduleNext.mock.calls.length
        test.changed('metadata-refresh', [1, 2, 3, 4])
        await vi.waitFor(() =>
          expect(test.api.state.currentTrack?.title).toBe(`Edited ${currentId}`),
        )
        expect(test.api.state.queue.every((track) => track.title === `Edited ${track.id}`)).toBe(
          true,
        )
        expect(test.runtime.start).toHaveBeenCalledTimes(starts)
        expect(test.runtime.scheduleNext).toHaveBeenCalledTimes(scheduled)
        if (command === 'play') {
          await test.api.playPrevious()
          expect(test.api.state.queue).toBe(queue)
          expect(test.api.state.currentTrack?.title).toBe('Edited 1')
        }
        if (command === 'shuffle-pool') {
          await test.api.playNext()
          expect(test.api.state.currentTrack?.title).toBe(`Edited ${test.api.state.currentTrackId}`)
        }
        expect(tracks.map((track) => track.title)).toEqual(['1', '2', '3', '4'])
      } finally {
        test.dispose()
      }
    },
  )

  it.each([
    { mode: 'shuffle' as const, shuffleCycle: false },
    { mode: 'shuffle' as const, shuffleCycle: true },
    { mode: 'album-shuffle' as const, shuffleCycle: false },
  ])('retains playlist scope after all its tracks become missing: %j', async (options) => {
    const test = setup()
    try {
      test.api.setGaplessPlaybackEnabled(false)
      const pool = test.tracks.slice(0, 2)
      await test.api.playTrackFromQueue(pool, 1, {
        playbackMode: options.mode,
        shufflePool: pool,
        shuffleCycle: options.shuffleCycle,
      })
      test.api.insertTrackAfterCurrent(test.tracks[2])
      await test.api.playNext()
      expect(test.api.state.currentTrackId).toBe(3)

      test.changed('track-missing', [1, 2])
      await test.api.playNext()
      expect(test.api.state.currentTrackId).toBe(3)
      expect(test.api.state.queue.map(({ id }) => id)).toEqual([3])

      test.naturalEnded()
      await vi.waitFor(() => expect(test.api.isPlaybackPending.value).toBe(false))
      expect(test.api.state.currentTrackId).toBe(3)
      expect(test.api.state.isPlaying).toBe(false)
      expect(test.deps.getRandomTrack).not.toHaveBeenCalled()
      expect(test.deps.getAlbumTracks).not.toHaveBeenCalled()
      expect(test.deps.getRandomAlbumTracks).not.toHaveBeenCalled()
    } finally {
      test.dispose()
    }
  })

  it('refreshes 1,000 changed queue entries with bounded sequential metadata requests', async () => {
    const tracks = makeTracks(5000)
    const test = setup(tracks)
    const lookup = vi.mocked(test.deps.getPlaybackTracks!)
    const first = deferred<PlaybackTrack[]>()
    const changed = tracks.filter((track) => track.id % 5 === 0)
    const ids = changed.map((track) => track.id)
    try {
      test.api.setGaplessPlaybackEnabled(false)
      await test.api.playTrackFromQueue(tracks, 1)
      lookup.mockReturnValueOnce(first.promise)
      test.changed('metadata-refresh', [...ids, ...ids, 10_000])
      expect(lookup).toHaveBeenCalledExactlyOnceWith(ids.slice(0, PLAYBACK_METADATA_BATCH_SIZE))
      first.resolve(
        changed.slice(0, PLAYBACK_METADATA_BATCH_SIZE).map((track) => ({
          ...track,
          title: `Edited ${track.id}`,
        })),
      )
      await vi.waitFor(() => expect(test.api.state.queue.at(-1)?.title).toBe('Edited 5000'))
      const batches = lookup.mock.calls.map(([batch]) => batch)
      expect(batches.map((batch) => batch.length)).toEqual([256, 256, 256, 232])
      expect(batches.flat()).toEqual(ids)
      expect(test.api.state.queue.map((track) => track.title)).toEqual(
        tracks.map((track) => (track.id % 5 === 0 ? `Edited ${track.id}` : String(track.id))),
      )
    } finally {
      first.resolve([])
      test.dispose()
    }
  })

  it('refreshes a frozen track retained only in the scoped shuffle pool', async () => {
    const test = setup()
    const tracks = test.tracks.map((track) => Object.freeze({ ...track }))
    test.api.setGaplessPlaybackEnabled(false)
    await test.api.playTrackFromQueue([tracks[0]], 1, {
      playbackMode: 'shuffle',
      shufflePool: tracks.slice(0, 2),
    })
    test.changed('metadata-refresh', [2])
    await vi.waitFor(() => expect(test.deps.getPlaybackTracks).toHaveBeenCalledWith([2]))
    await test.api.playNext()
    await vi.waitFor(() => expect(test.api.state.currentTrack?.title).toBe('Edited 2'))
    expect(tracks[1].title).toBe('2')
    test.dispose()
  })

  it('refreshes a frozen track retained only in playback history', async () => {
    const test = setup()
    test.api.setGaplessPlaybackEnabled(false)
    await test.api.playTrackFromQueue([Object.freeze({ ...test.tracks[0] })], 1, {
      playbackMode: 'shuffle',
    })
    await test.api.playNext()
    expect(test.api.state.currentTrackId).toBe(2)
    test.changed('metadata-refresh', [1])
    await vi.waitFor(() => expect(test.deps.getPlaybackTracks).toHaveBeenCalledWith([1]))
    await test.api.playPrevious()
    await vi.waitFor(() => expect(test.api.state.currentTrack?.title).toBe('Edited 1'))
    test.dispose()
  })

  it('refreshes frozen catalog tracks without changing the snapshot or preloaded audio', async () => {
    const fixture = setup()
    const source = fixture.tracks
    fixture.dispose()
    const catalog = await new SharedLibraryCatalogLoad(async () => ({
      snapshotId: 'frozen',
      totalTracks: source.length,
      tracks: source as TrackListItem[],
      nextCursor: null,
      diagnostics: { snapshotBuildMs: null, pageSliceMs: 0 },
    })).load(() => true)
    const test = setup([...catalog.tracks])
    await test.api.playTrackFromQueue(test.tracks, 1)
    await vi.waitFor(() => expect(test.runtime.scheduleNext).toHaveBeenCalled())
    const scheduled = test.runtime.scheduleNext.mock.calls.length
    const cancelled = test.runtime.cancelScheduledNext.mock.calls.length
    const queue = test.api.state.queue
    test.changed('metadata-refresh', [1, 2, 2, 99])
    await vi.waitFor(() => expect(test.api.state.currentTrack?.title).toBe('Edited 1'))
    expect(test.api.state.queue[1].title).toBe('Edited 2')
    expect(test.api.state.queue).toBe(queue)
    expect(test.deps.getPlaybackTracks).toHaveBeenCalledExactlyOnceWith([1, 2])
    expect(catalog.tracks.map((track) => track.title)).toEqual(['1', '2', '3', '4'])
    expect(Object.isFrozen(catalog.tracks[0])).toBe(true)
    expect(test.runtime.scheduleNext).toHaveBeenCalledTimes(scheduled)
    expect(test.runtime.cancelScheduledNext).toHaveBeenCalledTimes(cancelled)
    test.boundary(2)
    await vi.waitFor(() => expect(test.api.state.currentTrackId).toBe(2))
    expect(test.api.state.currentTrack?.title).toBe('Edited 2')
    expect(test.deps.diagnostics.warn).not.toHaveBeenCalled()
    test.dispose()
  })

  it('keeps edited metadata when reusing a catalog queue for selections, history and preloading', async () => {
    const fixture = setup()
    const tracks = fixture.tracks.map((track) => Object.freeze({ ...track }))
    fixture.dispose()
    const test = setup(tracks)
    try {
      await test.api.playTrackFromQueue(tracks, 1)
      await vi.waitFor(() => expect(test.nextId()).toBe(2))
      const queue = test.api.state.queue
      test.changed('metadata-refresh', [1, 2])
      await vi.waitFor(() => expect(queue[1].title).toBe('Edited 2'))
      await test.api.playTrackFromQueue(tracks, 2)
      expect(test.api.state.queue).toBe(queue)
      expect(test.api.state.currentTrack?.title).toBe('Edited 2')
      test.api.setPlaybackMode('shuffle')
      await test.api.playPrevious()
      expect(test.api.state.queue).toBe(queue)
      expect(test.api.state.currentTrack?.title).toBe('Edited 1')
      test.runtime.scheduleNext.mockClear()
      test.api.setPlaybackMode('sequential')
      await vi.waitFor(() => expect(test.nextId()).toBe(2))
      test.boundary(2)
      await vi.waitFor(() => expect(test.api.state.currentTrackId).toBe(2))
      expect(test.api.state.queue).toEqual(queue)
      expect(test.api.state.queue[1]).toBe(queue[1])
      expect(test.api.state.currentTrack?.title).toBe('Edited 2')
      expect(tracks.map((track) => track.title)).toEqual(['1', '2', '3', '4'])
      expect(test.deps.diagnostics.warn).not.toHaveBeenCalled()
    } finally {
      test.dispose()
    }
  })

  it('applies a pending metadata batch to the current queue after replacement', async () => {
    const test = setup()
    await test.api.playTrackFromQueue(test.tracks, 1)
    const pending = deferred<PlaybackTrack[]>()
    vi.mocked(test.deps.getPlaybackTracks!).mockReturnValueOnce(pending.promise)
    test.changed('metadata-refresh', [1])
    const replacement = test.tracks.map((track) => Object.freeze({ ...track }))
    await test.api.playTrackFromQueue(replacement, 1)
    pending.resolve([
      {
        id: 1,
        title: 'After replacement',
        artist: null,
        album: null,
        albumArtist: null,
        artworkCacheKey: null,
        durationSeconds: 10,
      },
    ])
    await vi.waitFor(() => expect(test.api.state.currentTrack?.title).toBe('After replacement'))
    expect(test.api.state.queue[0].title).toBe('After replacement')
    expect(replacement[0].title).toBe('1')
    test.dispose()
  })

  it('keeps the newer revision when an older batch waits for another track', async () => {
    const test = setup()
    await test.api.playTrackFromQueue(test.tracks, 1)
    const slow = deferred<PlaybackTrack[]>()
    vi.mocked(test.deps.getPlaybackTracks!).mockReturnValueOnce(slow.promise)
    test.changed('metadata-refresh', [1, 2])
    await Promise.resolve()
    vi.mocked(test.deps.getPlaybackTracks!).mockResolvedValueOnce([
      {
        id: 1,
        title: 'Newest',
        artist: null,
        album: null,
        albumArtist: null,
        artworkCacheKey: null,
        durationSeconds: 10,
      },
    ])
    test.changed('metadata-refresh', [1])
    await vi.waitFor(() => expect(test.api.state.currentTrack?.title).toBe('Newest'))
    slow.resolve([{ ...test.tracks[0], title: 'Old' }, test.tracks[1]])
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(test.api.state.currentTrack?.title).toBe('Newest')
    test.dispose()
  })

  it('refreshes current and preloaded metadata without rescheduling audio and adopts it at the boundary', async () => {
    const test = setup()
    await test.api.playTrackFromQueue(test.tracks, 1)
    await vi.waitFor(() => expect(test.runtime.scheduleNext).toHaveBeenCalled())
    const scheduled = test.runtime.scheduleNext.mock.calls.length
    const cancelled = test.runtime.cancelScheduledNext.mock.calls.length
    const starts = test.runtime.start.mock.calls.length
    test.changed('metadata-refresh', [1, 2])
    await vi.waitFor(() => expect(test.api.state.currentTrack?.title).toBe('Edited 1'))
    expect(test.api.state.queue[1].title).toBe('Edited 2')
    expect(test.runtime.start).toHaveBeenCalledTimes(starts)
    expect(test.runtime.scheduleNext).toHaveBeenCalledTimes(scheduled)
    expect(test.runtime.cancelScheduledNext).toHaveBeenCalledTimes(cancelled)
    test.boundary(2)
    await vi.waitFor(() => expect(test.api.state.currentTrackId).toBe(2))
    expect(test.api.state.currentTrack?.title).toBe('Edited 2')
    expect(test.api.state.currentTrack?.artist).toBe('New artist')
    test.dispose()
  })

  it.each(['new-cover', null])(
    'refreshes current and preloaded artwork to %s without restarting audio',
    async (artworkCacheKey) => {
      const fixture = setup()
      const tracks = fixture.tracks.map((track) =>
        Object.freeze({ ...track, artworkCacheKey: 'old-cover' }),
      )
      fixture.dispose()
      const test = setup(tracks)
      try {
        await test.api.playTrackFromQueue(tracks, 1)
        await vi.waitFor(() => expect(test.nextId()).toBe(2))
        const starts = test.runtime.start.mock.calls.length
        const scheduled = test.runtime.scheduleNext.mock.calls.length
        const cancelled = test.runtime.cancelScheduledNext.mock.calls.length
        const queue = test.api.state.queue
        vi.mocked(test.deps.getPlaybackTracks!).mockImplementation(async (ids) =>
          tracks
            .filter((track) => ids.includes(track.id))
            .map((track) => ({ ...track, artworkCacheKey })),
        )
        test.changed('metadata-refresh', [1, 2])
        await vi.waitFor(() =>
          expect(test.api.state.currentTrack?.artworkCacheKey).toBe(artworkCacheKey),
        )
        expect(queue[1].artworkCacheKey).toBe(artworkCacheKey)
        expect(test.api.state.queue).toBe(queue)
        expect(test.runtime.start).toHaveBeenCalledTimes(starts)
        expect(test.runtime.scheduleNext).toHaveBeenCalledTimes(scheduled)
        expect(test.runtime.cancelScheduledNext).toHaveBeenCalledTimes(cancelled)
        test.boundary(2)
        await vi.waitFor(() => expect(test.api.state.currentTrackId).toBe(2))
        expect(test.api.state.currentTrack?.artworkCacheKey).toBe(artworkCacheKey)
        expect(tracks[0].artworkCacheKey).toBe('old-cover')
        expect(tracks[1].artworkCacheKey).toBe('old-cover')
      } finally {
        test.dispose()
      }
    },
  )

  it('does not restore old artwork when a stale refresh arrives after artwork removal', async () => {
    const test = setup()
    const old = deferred<PlaybackTrack[]>()
    try {
      await test.api.playTrackFromQueue(test.tracks, 1)
      vi.mocked(test.deps.getPlaybackTracks!).mockReturnValueOnce(old.promise)
      test.changed('file-change', [1])
      vi.mocked(test.deps.getPlaybackTracks!).mockResolvedValueOnce([
        {
          ...test.tracks[0],
          title: 'Cover removed',
          artworkCacheKey: null,
        },
      ])
      test.changed('metadata-refresh', [1])
      await vi.waitFor(() => expect(test.api.state.currentTrack?.title).toBe('Cover removed'))
      old.resolve([{ ...test.tracks[0], artworkCacheKey: 'stale-cover' }])
      for (let i = 0; i < 5; i++) await Promise.resolve()
      expect(test.api.state.currentTrack?.artworkCacheKey).toBeNull()
      expect(test.api.state.queue[0].artworkCacheKey).toBeNull()
    } finally {
      old.resolve([])
      test.dispose()
    }
  })

  it('ignores an older asynchronous metadata response', async () => {
    const test = setup()
    await test.api.playTrackFromQueue(test.tracks, 1)
    const old = deferred<PlaybackTrack[]>()
    vi.mocked(test.deps.getPlaybackTracks!).mockImplementationOnce(() => old.promise)
    test.changed('metadata-refresh', [1])
    test.changed('metadata-refresh', [1])
    await vi.waitFor(() => expect(test.api.state.currentTrack?.title).toBe('Edited 1'))
    old.resolve([
      {
        id: 1,
        title: 'Stale',
        artist: null,
        album: null,
        albumArtist: null,
        artworkCacheKey: null,
        durationSeconds: 10,
      },
    ])
    await Promise.resolve()
    expect(test.api.state.currentTrack?.title).toBe('Edited 1')
    test.dispose()
  })

  it('ignores a metadata batch completed after disposal', async () => {
    const test = setup()
    const pending = deferred<PlaybackTrack[]>()
    try {
      await test.api.playTrackFromQueue(test.tracks, 1)
      await vi.waitFor(() => expect(test.nextId()).toBe(2))
      vi.mocked(test.deps.getPlaybackTracks!).mockReturnValueOnce(pending.promise)
      test.changed('metadata-refresh', [1, 2])
      const queue = test.api.state.queue
      const currentTrack = test.api.state.currentTrack
      test.dispose()
      const scheduled = test.runtime.scheduleNext.mock.calls.length
      pending.resolve([{ ...test.tracks[0], title: 'Late title' }])
      for (let i = 0; i < 8; i++) await Promise.resolve()
      expect(currentTrack?.title).toBe('1')
      expect(queue.map((track) => track.title)).toEqual(['1', '2', '3', '4'])
      expect(test.runtime.scheduleNext).toHaveBeenCalledTimes(scheduled)
    } finally {
      pending.resolve([])
      test.dispose()
    }
  })

  it('refreshes valid batch members while ignoring failed, missing and mismatched metadata', async () => {
    const tracks = makeTracks(PLAYBACK_METADATA_BATCH_SIZE + 3)
    const last = tracks.at(-1)!
    const test = setup(tracks)
    const cause = new Error('Lookup failed')
    try {
      await test.api.playTrackFromQueue(test.tracks, 1)
      await vi.waitFor(() => expect(test.nextId()).toBe(2))
      vi.mocked(test.deps.getPlaybackTracks!)
        .mockRejectedValueOnce(cause)
        .mockResolvedValueOnce([
          { ...tracks[0], title: 'Wrong batch' },
          { ...last, title: 'Updated', durationSeconds: 999 },
        ])
      const scheduled = test.runtime.scheduleNext.mock.calls.length
      test.changed(
        'file-change',
        tracks.map((track) => track.id),
      )
      await vi.waitFor(() => expect(test.api.state.queue.at(-1)?.title).toBe('Updated'))
      expect(test.api.state.queue.map((track) => track.title)).toEqual(
        tracks.map((track) => (track.id === last.id ? 'Updated' : String(track.id))),
      )
      expect(test.api.state.queue.at(-1)?.durationSeconds).toBe(10)
      expect(test.api.state.error).toBeNull()
      expect(test.api.state.isPlaying).toBe(true)
      expect(test.runtime.scheduleNext).toHaveBeenCalledTimes(scheduled)
      expect(test.deps.diagnostics.warn).toHaveBeenCalledExactlyOnceWith({
        scope: 'playback.metadata',
        message: 'Unable to refresh playback metadata',
        cause,
      })
    } finally {
      test.dispose()
    }
  })

  it('prepares once when startup buffering recovers before start resolves', async () => {
    const test = setup()
    const startCompletion = deferred<void>()
    test.runtime.start.mockImplementationOnce(async (trackId) => {
      test.stateEvent(trackId, false, true)
      await startCompletion.promise
    })
    const playback = test.api.playTrackFromQueue(test.tracks, 1, { playbackMode: 'shuffle' })
    try {
      await vi.waitFor(() => expect(test.runtime.start).toHaveBeenCalledOnce())
      expect(test.runtime.scheduleNext).not.toHaveBeenCalled()

      // Match nativePlaybackRuntime.receive: update snapshot, then duration/time,
      // playing, and finally buffering state.
      test.stateEvent(1, true, false)
      await vi.waitFor(() => expect(test.runtime.scheduleNext).toHaveBeenCalledOnce())
      test.stateEvent(1, true, false)
      await Promise.resolve()
      expect(test.deps.getRandomTrack).toHaveBeenCalledOnce()
      expect(test.runtime.scheduleNext).toHaveBeenCalledOnce()

      startCompletion.resolve()
      await playback
      await Promise.resolve()
      expect(test.runtime.scheduleNext).toHaveBeenCalledOnce()
      expect(test.deps.getRandomTrack).toHaveBeenCalledOnce()
    } finally {
      startCompletion.resolve()
      test.dispose()
    }
  })

  it('prepares the following track once after a buffered boundary resumes', async () => {
    const test = setup()
    try {
      await test.api.playTrackFromQueue(test.tracks.slice(0, 3), 1)
      await vi.waitFor(() => expect(test.runtime.scheduleNext).toHaveBeenCalledOnce())

      test.bufferedBoundary(2)
      await vi.waitFor(() => expect(test.api.state.currentTrackId).toBe(2))
      expect(test.runtime.scheduleNext).toHaveBeenCalledOnce()

      test.stateEvent(2, true, false)
      await vi.waitFor(() => expect(test.runtime.scheduleNext).toHaveBeenCalledTimes(2))
      expect(test.nextId()).toBe(3)
      test.stateEvent(2, true, false)
      await Promise.resolve()
      expect(test.runtime.scheduleNext).toHaveBeenCalledTimes(2)
    } finally {
      test.dispose()
    }
  })

  it('does not restart a short track that ends immediately after its boundary', async () => {
    const test = setup()
    try {
      await test.api.playTrackFromQueue(test.tracks.slice(0, 2), 1, {
        playbackMode: 'sequential',
      })
      await vi.waitFor(() => expect(test.nextId()).toBe(2))

      test.bufferedBoundary(2)
      test.naturalEnded()
      await vi.waitFor(() => expect(test.runtime.pause).toHaveBeenCalled())

      expect(test.api.state.currentTrackId).toBe(2)
      expect(test.runtime.start).toHaveBeenCalledOnce()
    } finally {
      test.dispose()
    }
  })

  it('reprepares repeat-one after a buffered boundary with the same track ID', async () => {
    const test = setup()
    try {
      await test.api.playTrackFromQueue([test.tracks[0]], 1, { playbackMode: 'repeat-one' })
      await vi.waitFor(() => expect(test.runtime.scheduleNext).toHaveBeenCalledOnce())
      expect(test.nextId()).toBe(1)

      test.bufferedBoundary(1)
      expect(test.runtime.scheduleNext).toHaveBeenCalledOnce()
      test.stateEvent(1, true, false)
      await vi.waitFor(() => expect(test.runtime.scheduleNext).toHaveBeenCalledTimes(2))
      expect(test.nextId()).toBe(1)
    } finally {
      test.dispose()
    }
  })

  it.each(['pause', 'gapless-off', 'dispose'] as const)(
    'does not prefetch after a stale buffered recovery following %s',
    async (action) => {
      const test = setup()
      try {
        test.runtime.start.mockImplementationOnce(async (trackId) => {
          test.stateEvent(trackId, false, true)
        })
        await test.api.playTrackFromQueue(test.tracks.slice(0, 3), 1)
        expect(test.runtime.scheduleNext).not.toHaveBeenCalled()

        if (action === 'pause') test.api.pause()
        if (action === 'gapless-off') test.api.setGaplessPlaybackEnabled(false)
        if (action === 'dispose') test.dispose()
        const scheduled = test.runtime.scheduleNext.mock.calls.length
        test.stateEvent(1, true, false)
        await Promise.resolve()
        expect(test.runtime.scheduleNext).toHaveBeenCalledTimes(scheduled)
      } finally {
        test.dispose()
      }
    },
  )

  it('does not apply an old buffering recovery to a manually selected track', async () => {
    const test = setup()
    try {
      test.runtime.start.mockImplementationOnce(async (trackId) => {
        test.stateEvent(trackId, false, true)
      })
      await test.api.playTrackFromQueue(test.tracks.slice(0, 2), 1)
      expect(test.runtime.scheduleNext).not.toHaveBeenCalled()

      await test.api.playTrackFromQueue(test.tracks.slice(2), 3)
      await vi.waitFor(() => expect(test.runtime.scheduleNext).toHaveBeenCalledOnce())
      expect(test.nextId()).toBe(4)
      test.stateEvent(3, true, false)
      await Promise.resolve()
      expect(test.runtime.scheduleNext).toHaveBeenCalledOnce()
      expect(test.nextId()).toBe(4)
    } finally {
      test.dispose()
    }
  })

  it('consumes inserted priority once when boundary arrives before its ACK and restores history', async () => {
    const test = setup()
    const acknowledgement = deferred<boolean>()
    try {
      await test.api.playTrackFromQueue(test.tracks, 1, { playbackMode: 'shuffle' })
      await vi.waitFor(() => expect(test.nextId()).toBe(2))
      test.runtime.scheduleNext.mockImplementationOnce(() => acknowledgement.promise)
      test.api.insertTracksAfterCurrent(test.tracks.slice(2))
      await vi.waitFor(() => expect(test.nextId()).toBe(3))
      test.boundary(3)
      await vi.waitFor(() => expect(test.nextId()).toBe(4))
      const cancels = test.runtime.cancelScheduledNext.mock.calls.length
      acknowledgement.resolve(true)
      await acknowledgement.promise
      await Promise.resolve()
      expect(test.runtime.cancelScheduledNext).toHaveBeenCalledTimes(cancels)
      expect(test.runtime.start).toHaveBeenCalledTimes(1)
      await test.api.playPrevious()
      expect(test.api.state.currentTrackId).toBe(1)
      expect(test.api.state.queue.map((track) => track.id)).toEqual([1, 3, 4, 2])
    } finally {
      acknowledgement.resolve(true)
      test.dispose()
    }
  })

  it('keeps a scoped shuffle round and Previous history when a pending ACK crosses the boundary', async () => {
    const test = setup()
    const acknowledgement = deferred<boolean>()
    test.runtime.scheduleNext.mockImplementationOnce(() => acknowledgement.promise)
    try {
      await test.api.playTrackFromQueue(test.tracks.slice(0, 3), 1, {
        playbackMode: 'shuffle',
        shufflePool: test.tracks.slice(0, 3),
        shuffleCycle: true,
      })
      await vi.waitFor(() => expect(test.runtime.scheduleNext).toHaveBeenCalledTimes(1))
      const second = test.nextId()!
      test.boundary(second)
      await vi.waitFor(() => expect(test.runtime.scheduleNext).toHaveBeenCalledTimes(2))
      expect(new Set([1, second, test.nextId()]).size).toBe(3)
      acknowledgement.resolve(true)
      await test.api.playPrevious()
      expect(test.api.state.currentTrackId).toBe(1)
      expect(test.runtime.start).toHaveBeenCalledTimes(2)
      expect(test.deps.getRandomTrack).not.toHaveBeenCalled()
    } finally {
      acknowledgement.resolve(true)
      test.dispose()
    }
  })

  it('commits an entered album context before ACK and restores the earlier album on Previous', async () => {
    const test = setup()
    const acknowledgement = deferred<boolean>()
    test.runtime.scheduleNext.mockImplementationOnce(() => acknowledgement.promise)
    try {
      await test.api.playTrackFromQueue(test.tracks.slice(0, 2), 2, {
        playbackMode: 'album-shuffle',
      })
      await vi.waitFor(() => expect(test.nextId()).toBe(3))
      test.boundary(3)
      await vi.waitFor(() => expect(test.nextId()).toBe(4))
      expect(test.api.state.queue.map((track) => track.id)).toEqual([3, 4])
      acknowledgement.resolve(true)
      await test.api.playPrevious()
      expect(test.api.state.currentTrackId).toBe(2)
      expect(test.api.state.queue.map((track) => track.id)).toEqual([1, 2])
      expect(test.runtime.start).toHaveBeenCalledTimes(2)
    } finally {
      acknowledgement.resolve(true)
      test.dispose()
    }
  })

  it('adopts a boundary without replacing a newer mode or inserted priority queue', async () => {
    const test = setup()
    try {
      await test.api.playTrackFromQueue(test.tracks.slice(0, 3), 1)
      await vi.waitFor(() => expect(test.nextId()).toBe(2))
      test.api.setPlaybackMode('repeat-one')
      test.api.insertTrackAfterCurrent(test.tracks[3])
      test.boundary(2)
      await vi.waitFor(() => expect(test.api.state.currentTrackId).toBe(2))
      expect(test.api.state.playbackMode).toBe('repeat-one')
      expect(test.api.state.queue.map((track) => track.id)).toEqual([1, 2, 4, 3])
      expect(test.runtime.start).toHaveBeenCalledTimes(1)
      await vi.waitFor(() => expect(test.nextId()).toBe(2))
      await test.api.playNext()
      expect(test.api.state.currentTrackId).toBe(4)
    } finally {
      test.dispose()
    }
  })

  it('preserves a scoped round and newly inserted priority after an older boundary wins', async () => {
    const test = setup()
    try {
      await test.api.playTrackFromQueue(test.tracks.slice(0, 3), 1, {
        playbackMode: 'shuffle',
        shufflePool: test.tracks.slice(0, 3),
        shuffleCycle: true,
      })
      await vi.waitFor(() => expect(test.runtime.scheduleNext).toHaveBeenCalledTimes(1))
      const second = test.nextId()!
      test.api.insertTrackAfterCurrent(test.tracks[3])
      test.boundary(second)
      await vi.waitFor(() => expect(test.nextId()).toBe(4))
      expect(test.runtime.start).toHaveBeenCalledTimes(1)
      test.boundary(4)
      await vi.waitFor(() => expect(test.nextId()).not.toBe(4))
      expect(new Set([1, second, test.nextId()]).size).toBe(3)
    } finally {
      test.dispose()
    }
  })

  it('preserves the chosen shuffle track while rebuilding its relocated file preparation', async () => {
    const test = setup()
    try {
      await test.api.playTrackFromQueue([test.tracks[0]], 1, { playbackMode: 'shuffle' })
      await vi.waitFor(() => expect(test.nextId()).toBe(2))
      test.runtime.prepareNext.mockResolvedValueOnce({ url: 'audio://moved/2' })
      test.changed('track-relocated', [2])
      await vi.waitFor(() =>
        expect(test.runtime.scheduleNext).toHaveBeenLastCalledWith(
          2,
          { url: 'audio://moved/2' },
          expect.any(Object),
        ),
      )
      expect(test.deps.getRandomTrack).toHaveBeenCalledTimes(1)
      expect(test.runtime.start).toHaveBeenCalledTimes(1)
    } finally {
      test.dispose()
    }
  })

  it.each(['track-restored', 'track-added', 'track-relocated'])(
    'allows an available track to be prepared again after %s',
    async (reason) => {
      const test = setup()
      try {
        const queue = test.tracks.slice(0, 3)
        await test.api.playTrackFromQueue(queue, 1)
        await vi.waitFor(() => expect(test.nextId()).toBe(2))
        test.changed('track-missing', [2, 2000])
        await vi.waitFor(() => expect(test.nextId()).toBe(3))
        test.changed(reason, [2])
        await test.api.playTrackFromQueue(queue, 1)
        await vi.waitFor(() => expect(test.nextId()).toBe(2))
        test.boundary(2)
        expect(test.api.state.queue.map((item) => item.id)).toEqual([1, 2, 3])
      } finally {
        test.dispose()
      }
    },
  )

  it('stops a missing track already entered by the backend without restoring it to the queue', async () => {
    const test = setup()
    try {
      await test.api.playTrackFromQueue(test.tracks.slice(0, 3), 1)
      await vi.waitFor(() => expect(test.nextId()).toBe(2))
      test.changed('track-missing', [2])
      const clears = test.runtime.clear.mock.calls.length
      test.boundary(2)
      expect(test.runtime.clear).toHaveBeenCalledTimes(clears + 1)
      expect(test.api.state.currentTrackId).toBeNull()
      expect(test.api.state.currentTrack).toBeNull()
      expect(test.api.state.isPlaying).toBe(false)
      expect(test.api.state.queue.map((track) => track.id)).toEqual([1, 3])
      expect(test.api.state.currentTime).toBe(0)
      expect(test.api.state.duration).toBe(0)
      expect(test.api.state.error).toBe(
        'Audio file is unavailable. Please rescan the music library.',
      )
      expect(test.runtime.start).toHaveBeenCalledTimes(1)
    } finally {
      test.dispose()
    }
  })

  it('updates Previous seek position while already paused without preparing new audio', async () => {
    const test = setup()
    try {
      await test.api.playTrackFromQueue(test.tracks.slice(0, 2), 1, { playbackMode: 'sequential' })
      await vi.waitFor(() => expect(test.nextId()).toBe(2))
      test.api.pause()
      test.timeUpdate(5)
      const scheduled = test.runtime.scheduleNext.mock.calls.length
      await test.api.playPrevious()
      expect(test.api.state.currentTime).toBe(0)
      expect(test.runtime.scheduleNext).toHaveBeenCalledTimes(scheduled)
      expect(test.api.state.isPlaying).toBe(false)
    } finally {
      test.dispose()
    }
  })

  it.each(['pause', 'manual', 'dispose'] as const)(
    'ignores an old Previous seek completion after %s',
    async (action) => {
      const test = setup()
      const seek = deferred<void>()
      try {
        await test.api.playTrackFromQueue(test.tracks.slice(0, 2), 1, {
          playbackMode: 'sequential',
        })
        await vi.waitFor(() => expect(test.nextId()).toBe(2))
        test.runtime.seek.mockImplementationOnce(() => seek.promise)
        const previous = test.api.playPrevious()
        if (action === 'pause') test.api.pause()
        if (action === 'manual') {
          await test.api.playTrackFromQueue(test.tracks.slice(2), 3)
          await vi.waitFor(() => expect(test.nextId()).toBe(4))
          test.timeUpdate(2)
        }
        if (action === 'dispose') test.dispose()
        const scheduled = test.runtime.scheduleNext.mock.calls.length
        seek.resolve()
        await previous
        expect(test.runtime.scheduleNext).toHaveBeenCalledTimes(scheduled)
        expect(test.api.state.currentTime).toBe(action === 'manual' ? 2 : 0)
        expect(test.api.state.currentTrackId).toBe(action === 'manual' ? 3 : 1)
      } finally {
        seek.resolve()
        test.dispose()
      }
    },
  )
})
