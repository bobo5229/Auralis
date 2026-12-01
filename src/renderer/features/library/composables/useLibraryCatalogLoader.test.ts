import type { PlaylistChangedEvent } from '@shared/types/playlistEvents'
import { ref, shallowRef } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LibraryScanProgress, TrackListItem } from '@shared/types/libraryScan'
import type { LibraryTrackPage, LibraryTrackPageRequest } from '@shared/types/libraryCatalog'
import type { LibraryPageIdentity } from '../types/libraryPageIdentity'
import type { LibraryViewMode } from '../types/libraryInteraction'
import type { LibraryRouteScope } from '../utils/libraryRouteScope'
import type { RecentAddedLibraryRange } from '../utils/recentAddedLibrary'
import type { SmartPlaylistDetail, SmartPlaylistRule } from '@shared/types/smartPlaylist'
import type { PlaylistDetail } from '@shared/types/playlist'
import type { LibraryViewportCapture } from './useLibraryViewport'
import { useLibraryCatalogLoader } from './useLibraryCatalogLoader'

// Keep the actual snapshot/cursor implementation in the runtime fixture only.
const storeModule = '../../../../main/features/libraryCatalog/libraryCatalogSnapshotStore'
const { LibraryCatalogSnapshotStore } = (await import(storeModule)) as {
  LibraryCatalogSnapshotStore: new (
    load: () => TrackListItem[],
    now?: () => number,
    readRevision?: () => string,
  ) => {
    getPage(request?: LibraryTrackPageRequest): LibraryTrackPage
    getPageAsync(
      request: LibraryTrackPageRequest,
      load: () => Promise<{ tracks: TrackListItem[]; revision: string }>,
    ): Promise<LibraryTrackPage>
  }
}

function createTrack(id: number): TrackListItem {
  return {
    id,
    title: `Track ${id}`,
    artist: null,
    album: null,
    albumArtist: null,
    trackNo: null,
    discNo: null,
    releaseDate: null,
    copyright: null,
    composer: null,
    bitrateBps: null,
    durationSeconds: null,
    artworkCacheKey: null,
    genre: null,
    availability: 'available',
    playCount: 0,
    lastPlayedAt: null,
    createdAt: '2026-08-28T00:00:00.000Z',
  }
}

function createPage(tracks: TrackListItem[]): LibraryTrackPage {
  return {
    snapshotId: `snapshot-${tracks.map((track) => track.id).join('-') || 'empty'}`,
    totalTracks: tracks.length,
    tracks,
    nextCursor: null,
    diagnostics: { snapshotBuildMs: 1, pageSliceMs: 0.1 },
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function createLoader(overrides?: {
  captureRouteScope?: () => LibraryRouteScope
  getSmartPlaylistDetail?: (id: number) => Promise<SmartPlaylistDetail | null>
  getPlaylistDetail?: (id: number) => Promise<PlaylistDetail | null>
  getTrackPage?: (request: LibraryTrackPageRequest) => Promise<LibraryTrackPage>
  readPersistedViewMode?: () => LibraryViewMode
  prepareForegroundViewport?: (isRequestCurrent: () => boolean) => Promise<void>
  restoreNavigationViewport?: (isRequestCurrent: () => boolean) => Promise<boolean>
}) {
  let disposed = false
  const pageIdentity = ref<LibraryPageIdentity | null>({ kind: 'library' })
  const tracks = shallowRef<TrackListItem[]>([])
  const libraryViewMode = ref<LibraryViewMode>('flat')
  const isLoading = ref(false)
  const onSnapshotCommitted = vi.fn()
  const captureViewportRestore = vi.fn(
    (): LibraryViewportCapture => ({
      restore: { scrollTop: 0, firstVisibleTrackId: null, scrollGeneration: 0 },
      previousTrackIds: [],
    }),
  )
  const restoreViewportRestore = vi.fn(async () => undefined)
  const scrollToPlaybackTrack = vi.fn(async () => undefined)
  const replaceWithLibraryHome = vi.fn(async () => undefined)
  const prepareForegroundViewport = vi.fn(
    overrides?.prepareForegroundViewport ?? (async () => undefined),
  )
  const restoreNavigationViewport = vi.fn(
    overrides?.restoreNavigationViewport ?? (async () => false),
  )
  let changedHandler:
    | ((event: { reason: string; libraryRevision?: string }) => void | Promise<void>)
    | null = null
  let playlistHandler: ((event: PlaylistChangedEvent) => void) | null = null
  const subscribePlaylists = vi.fn((callback: NonNullable<typeof playlistHandler>) => {
    playlistHandler = callback
    return () => {
      playlistHandler = null
    }
  })
  let scanHandler: ((progress: LibraryScanProgress) => void | Promise<void>) | null = null
  const subscribeChanged = vi.fn((callback: NonNullable<typeof changedHandler>) => {
    changedHandler = callback
    return () => {
      changedHandler = null
    }
  })
  const subscribeScan = vi.fn((callback: NonNullable<typeof scanHandler>) => {
    scanHandler = callback
    return () => {
      scanHandler = null
    }
  })
  const getTrackPage =
    overrides?.getTrackPage ?? vi.fn(async () => createPage([createTrack(1), createTrack(2)]))
  const getPlaylistDetail = overrides?.getPlaylistDetail ?? vi.fn(async () => null)
  const getSmartPlaylistDetail = overrides?.getSmartPlaylistDetail ?? vi.fn(async () => null)

  const loader = useLibraryCatalogLoader({
    isDisposed: () => disposed,
    captureRouteScope: overrides?.captureRouteScope ?? (() => ({ kind: 'library' as const })),
    pageIdentity,
    tracks,
    libraryViewMode,
    isLoading,
    getTrackPage,
    getPlaylistDetail,
    getSmartPlaylistDetail,
    readPersistedViewMode: overrides?.readPersistedViewMode ?? (() => 'flat' as const),
    onSnapshotCommitted,
    captureViewportRestore,
    restoreViewportRestore,
    scrollToPlaybackTrack,
    prepareForegroundViewport,
    restoreNavigationViewport,
    replaceWithLibraryHome,
    loadErrorMessage: () => 'load failed',
    onPlaylistChanged: subscribePlaylists,
    onLibraryChanged: subscribeChanged,
    onScanProgress: subscribeScan,
  })

  return {
    loader,
    pageIdentity,
    tracks,
    isLoading,
    getTrackPage,
    getPlaylistDetail,
    getSmartPlaylistDetail,
    libraryViewMode,
    onSnapshotCommitted,
    restoreViewportRestore,
    scrollToPlaybackTrack,
    prepareForegroundViewport,
    restoreNavigationViewport,
    subscribeChanged,
    subscribeScan,
    emitPlaylistChanged(event: PlaylistChangedEvent) {
      playlistHandler?.(event)
    },
    subscribePlaylists,
    emitLibraryChanged: async (reason: string, libraryRevision?: string) => {
      await changedHandler?.({ reason, ...(libraryRevision ? { libraryRevision } : {}) })
    },
    emitScanCompleted: async () => {
      await scanHandler?.({ status: 'completed' } as LibraryScanProgress)
    },
    dispose: () => {
      disposed = true
      loader.dispose()
    },
  }
}

describe('useLibraryCatalogLoader', () => {
  it('subscribes once to matching typed playlist changes and releases the subscription', async () => {
    const f = createLoader({ captureRouteScope: () => ({ kind: 'playlist', id: 3 }) })
    f.loader.bindExternalPlaylistEvents()
    f.loader.bindExternalPlaylistEvents()
    expect(f.subscribePlaylists).toHaveBeenCalledOnce()
    f.emitPlaylistChanged({ kind: 'smart', playlistId: 3, reason: 'renamed' })
    f.emitPlaylistChanged({ kind: 'playlist', playlistId: 3, reason: 'view-mode-updated' })
    f.emitPlaylistChanged({ kind: 'collection', reason: 'reordered' })
    expect(f.getPlaylistDetail).not.toHaveBeenCalled()
    f.emitPlaylistChanged({ kind: 'playlist', playlistId: 3, reason: 'tracks-added' })
    await vi.waitFor(() => expect(f.getPlaylistDetail).toHaveBeenCalledOnce())
    f.dispose()
    f.emitPlaylistChanged({ kind: 'playlist', playlistId: 3, reason: 'deleted' })
    expect(f.getPlaylistDetail).toHaveBeenCalledOnce()
  })

  afterEach(() => vi.useRealTimers())

  it('filters the full catalog for recent-added without requesting playlist details', async () => {
    const now = Date.now()
    const range: RecentAddedLibraryRange = 7
    const inRange = { ...createTrack(9), createdAt: new Date(now - 2 * 86_400_000).toISOString() }
    const outOfRange = {
      ...createTrack(3),
      createdAt: new Date(now - 10 * 86_400_000).toISOString(),
    }
    const getPlaylistDetail = vi.fn(async () => null)
    const getSmartPlaylistDetail = vi.fn(async () => null)
    const returned = createLoader({
      captureRouteScope: () => ({ kind: 'recent-added', range }),
      getTrackPage: vi.fn(async () => createPage([outOfRange, inRange])),
      getPlaylistDetail,
      getSmartPlaylistDetail,
      readPersistedViewMode: () => 'cover',
    })

    expect(await returned.loader.loadLibraryData()).toBe('committed')
    expect(returned.pageIdentity.value).toEqual({ kind: 'recent-added', range: 7 })
    expect(returned.tracks.value).toEqual([inRange])
    expect(returned.libraryViewMode.value).toBe('cover')
    expect(getPlaylistDetail).not.toHaveBeenCalled()
    expect(getSmartPlaylistDetail).not.toHaveBeenCalled()
    returned.dispose()
  })

  it('does not commit a catalog response captured for an older recent-added range', async () => {
    const now = Date.now()
    let range: RecentAddedLibraryRange = 7
    const gate = deferred<LibraryTrackPage>()
    const getTrackPage = vi.fn(() => gate.promise)
    const withinSevenDays = {
      ...createTrack(9),
      createdAt: new Date(now - 2 * 86_400_000).toISOString(),
    }
    const withinThirtyDays = {
      ...createTrack(3),
      createdAt: new Date(now - 10 * 86_400_000).toISOString(),
    }
    const returned = createLoader({
      captureRouteScope: () => ({ kind: 'recent-added', range }),
      getTrackPage,
    })

    const oldRangeLoad = returned.loader.loadLibraryData('foreground')
    await vi.waitFor(() => expect(getTrackPage).toHaveBeenCalledOnce())
    range = 30
    const currentRangeLoad = returned.loader.loadLibraryData('foreground')
    gate.resolve(createPage([withinThirtyDays, withinSevenDays]))

    expect(await oldRangeLoad).toBe('stale')
    expect(await currentRangeLoad).toBe('committed')
    expect(returned.pageIdentity.value).toEqual({ kind: 'recent-added', range: 30 })
    expect(returned.tracks.value).toEqual([withinSevenDays, withinThirtyDays])
    expect(returned.onSnapshotCommitted).toHaveBeenCalledOnce()
    returned.dispose()
  })

  it('re-filters after the existing import and metadata refresh events', async () => {
    vi.useFakeTimers()
    const now = Date.now()
    const range: RecentAddedLibraryRange = 7
    const recent = { ...createTrack(1), createdAt: new Date(now - 5 * 86_400_000).toISOString() }
    const added = { ...createTrack(3), createdAt: new Date(now - 1 * 86_400_000).toISOString() }
    const older = { ...createTrack(2), createdAt: new Date(now - 10 * 86_400_000).toISOString() }
    const renamed = { ...recent, title: 'Updated title' }
    const getTrackPage = vi
      .fn()
      .mockResolvedValueOnce(createPage([recent, older]))
      .mockResolvedValueOnce(createPage([recent, added, older]))
      .mockResolvedValueOnce(createPage([renamed, added, older]))
    const returned = createLoader({
      captureRouteScope: () => ({ kind: 'recent-added', range }),
      getTrackPage,
    })
    returned.loader.subscribeLibraryEvents()

    await returned.loader.loadLibraryData('foreground')
    expect(returned.tracks.value).toEqual([recent])
    await returned.emitLibraryChanged('track-added')
    await vi.advanceTimersByTimeAsync(1000)
    await vi.waitFor(() => expect(returned.tracks.value).toEqual([added, recent]))

    await returned.emitLibraryChanged('metadata-refresh')
    expect(returned.tracks.value).toEqual([added, renamed])
    expect(returned.getTrackPage).toHaveBeenCalledTimes(3)
    returned.dispose()
  })

  it('keeps retry available after a failed recent-added load and retries the active range', async () => {
    const now = Date.now()
    const inRange = { ...createTrack(4), createdAt: new Date(now - 2 * 86_400_000).toISOString() }
    const outOfRange = {
      ...createTrack(2),
      createdAt: new Date(now - 20 * 86_400_000).toISOString(),
    }
    const getTrackPage = vi
      .fn()
      .mockRejectedValueOnce(new Error('query failed'))
      .mockResolvedValueOnce(createPage([outOfRange, inRange]))
    const returned = createLoader({
      captureRouteScope: () => ({ kind: 'recent-added', range: 7 }),
      getTrackPage,
    })

    expect(await returned.loader.loadLibraryData('foreground')).toBe('failed')
    expect(returned.loader.initialLoadError.value).toBe('load failed')
    expect(await returned.loader.retryInitialLoad()).toBeUndefined()
    expect(returned.loader.initialLoadError.value).toBeNull()
    expect(returned.pageIdentity.value).toEqual({ kind: 'recent-added', range: 7 })
    expect(returned.tracks.value).toEqual([inRange])
    expect(returned.getTrackPage).toHaveBeenCalledTimes(2)
    returned.dispose()
  })

  it.each(['notification-first', 'refresh-first'])(
    'commits one refresh for the same refresh revision when %s is in flight',
    async (order) => {
      const gate = deferred<LibraryTrackPage>()
      const getTrackPage = vi.fn(() => gate.promise)
      const { loader, emitLibraryChanged, onSnapshotCommitted, restoreViewportRestore } =
        createLoader({ getTrackPage })
      loader.subscribeLibraryEvents()
      const first =
        order === 'notification-first'
          ? emitLibraryChanged('metadata-refresh', '12:1')
          : loader.loadLibraryData('background', '12:1')
      const second =
        order === 'notification-first'
          ? loader.loadLibraryData('background', '12:1')
          : emitLibraryChanged('metadata-refresh', '12:1')
      gate.resolve(createPage([createTrack(9)]))
      await Promise.all([first, second])
      expect(getTrackPage).toHaveBeenCalledOnce()
      expect(onSnapshotCommitted).toHaveBeenCalledOnce()
      expect(restoreViewportRestore).toHaveBeenCalledOnce()
      loader.dispose()
    },
  )

  it.each(['notification-first', 'refresh-first'])(
    'reuses an already committed view for the same revision when %s completes first',
    async (order) => {
      const { loader, emitLibraryChanged, getTrackPage, onSnapshotCommitted } = createLoader()
      loader.subscribeLibraryEvents()
      if (order === 'notification-first') {
        await emitLibraryChanged('metadata-refresh', '12:1')
        expect(await loader.loadLibraryData('background', '12:1')).toBe('committed')
      } else {
        expect(await loader.loadLibraryData('background', '12:1')).toBe('committed')
        await emitLibraryChanged('metadata-refresh', '12:1')
      }
      expect(getTrackPage).toHaveBeenCalledOnce()
      expect(onSnapshotCommitted).toHaveBeenCalledOnce()
      loader.dispose()
    },
  )

  it('does not reuse a commit across an unversioned change or a second revision', async () => {
    const { loader, emitLibraryChanged, getTrackPage } = createLoader()
    loader.subscribeLibraryEvents()
    await loader.loadLibraryData('background', '12:1')
    await emitLibraryChanged('file-change')
    await loader.loadLibraryData('background', '12:1')
    await loader.loadLibraryData('background', '13:1')
    expect(getTrackPage).toHaveBeenCalledTimes(4)
    loader.dispose()
  })

  it('retries a failed notification refresh before reporting a revision refresh as committed', async () => {
    const getTrackPage = vi
      .fn()
      .mockRejectedValueOnce(new Error('query failed'))
      .mockResolvedValueOnce(createPage([createTrack(9)]))
    const { loader, emitLibraryChanged, onSnapshotCommitted } = createLoader({ getTrackPage })
    loader.subscribeLibraryEvents()
    await emitLibraryChanged('metadata-refresh', '12:1')
    expect(await loader.loadLibraryData('background', '12:1')).toBe('committed')
    expect(getTrackPage).toHaveBeenCalledTimes(2)
    expect(onSnapshotCommitted).toHaveBeenCalledOnce()
    loader.dispose()
  })

  it('does not reuse a view from another route for the same commit', async () => {
    let scope: LibraryRouteScope = { kind: 'library' }
    const getPlaylistDetail = vi.fn(
      async (): Promise<PlaylistDetail> => ({
        playlist: {
          id: 8,
          name: 'Playlist',
          viewMode: 'flat',
          sortOrder: 0,
          createdAt: '',
          updatedAt: '',
        },
        tracks: [createTrack(9)],
      }),
    )
    const { loader, onSnapshotCommitted } = createLoader({
      captureRouteScope: () => scope,
      getPlaylistDetail,
    })
    await loader.loadLibraryData('background', '12:1')
    scope = { kind: 'playlist', id: 8 }
    expect(await loader.loadLibraryData('background', '12:1')).toBe('committed')
    expect(getPlaylistDetail).toHaveBeenCalledOnce()
    expect(onSnapshotCommitted).toHaveBeenCalledTimes(2)
    loader.dispose()
  })

  function smartDetail(rule: SmartPlaylistRule, ids: number[]): SmartPlaylistDetail {
    return {
      playlist: {
        id: 1,
        name: 'Smart',
        rule,
        viewMode: 'flat',
        sortOrder: 0,
        createdAt: '',
        updatedAt: '',
      },
      tracks: ids.map(createTrack),
    }
  }

  it.each<SmartPlaylistRule>([
    { preset: 'recentPlayed', days: 7 },
    { preset: 'mostListened' },
    { preset: 'recentFrequent', days: 7 },
  ])('reconciles membership and order for $preset on playback and reset', async (rule) => {
    let source = smartDetail(rule, [])
    const getDetail = vi.fn(async () => source)
    const returned = createLoader({
      captureRouteScope: () => ({ kind: 'smart-playlist', id: 1 }),
      getSmartPlaylistDetail: getDetail,
    })
    returned.loader.subscribeLibraryEvents()
    await returned.loader.loadLibraryData()
    source = smartDetail(rule, [2, 1])
    await returned.emitLibraryChanged('play-stats-updated')
    expect(returned.tracks.value.map((track) => track.id)).toEqual([2, 1])
    source = smartDetail(rule, [1, 2])
    await returned.emitLibraryChanged('play-stats-updated')
    expect(returned.tracks.value.map((track) => track.id)).toEqual([1, 2])
    source = smartDetail(rule, [])
    await returned.emitLibraryChanged('play-stats-reset')
    expect(returned.tracks.value).toEqual([])
    expect(returned.getTrackPage).not.toHaveBeenCalled()
    returned.dispose()
  })

  it.each<SmartPlaylistRule>([
    { preset: 'recentAdded', days: 7 },
    { conditions: [{ field: 'genre', value: 'Rock' }] },
  ])('does not reread non-statistical smart rules on playback events', async (rule) => {
    const gate = deferred<SmartPlaylistDetail>()
    const getDetail = vi.fn(() => gate.promise)
    const returned = createLoader({
      captureRouteScope: () => ({ kind: 'smart-playlist', id: 1 }),
      getSmartPlaylistDetail: getDetail,
    })
    returned.loader.subscribeLibraryEvents()
    const loading = returned.loader.loadLibraryData()
    await returned.emitLibraryChanged('play-stats-updated')
    gate.resolve(smartDetail(rule, [1]))
    expect(await loading).toBe('committed')
    await returned.emitLibraryChanged('play-stats-reset')
    expect(getDetail).toHaveBeenCalledOnce()
    returned.dispose()
  })

  it('ignores playback events on a manual playlist', async () => {
    const getDetail = vi.fn(async () => ({
      playlist: {
        id: 1,
        name: 'Manual',
        viewMode: 'flat' as const,
        sortOrder: 0,
        createdAt: '',
        updatedAt: '',
      },
      tracks: [createTrack(1)],
    }))
    const returned = createLoader({
      captureRouteScope: () => ({ kind: 'playlist', id: 1 }),
      getPlaylistDetail: getDetail,
    })
    returned.loader.subscribeLibraryEvents()
    await returned.loader.loadLibraryData()
    await returned.emitLibraryChanged('play-stats-updated')
    await returned.emitLibraryChanged('play-stats-reset')
    expect(getDetail).toHaveBeenCalledOnce()
    expect(returned.getTrackPage).not.toHaveBeenCalled()
    returned.dispose()
  })

  it('rejects first-load and background results invalidated by consecutive statistics events', async () => {
    const first = deferred<SmartPlaylistDetail>()
    const second = deferred<SmartPlaylistDetail>()
    const rule = { preset: 'recentPlayed' as const, days: 7 }
    const getDetail = vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise)
      .mockResolvedValue(smartDetail(rule, []))
    const returned = createLoader({
      captureRouteScope: () => ({ kind: 'smart-playlist', id: 1 }),
      getSmartPlaylistDetail: getDetail,
    })
    returned.loader.subscribeLibraryEvents()
    const loading = returned.loader.loadLibraryData()
    await returned.emitLibraryChanged('play-stats-updated')
    first.resolve(smartDetail(rule, []))
    expect(await loading).toBe('stale')
    await vi.waitFor(() => expect(getDetail).toHaveBeenCalledTimes(2))
    await returned.emitLibraryChanged('play-stats-updated')
    await returned.emitLibraryChanged('play-stats-reset')
    second.resolve(smartDetail(rule, [1]))
    await vi.waitFor(() => expect(returned.onSnapshotCommitted).toHaveBeenCalledOnce())
    expect(returned.tracks.value).toEqual([])
    expect(getDetail).toHaveBeenCalledTimes(3)
    returned.dispose()
  })

  it('queues reconciliation when statistics change between the first detail resolving and commit', async () => {
    const gate = deferred<SmartPlaylistDetail>()
    const rule = { preset: 'mostListened' as const }
    const getDetail = vi
      .fn()
      .mockImplementationOnce(() => gate.promise)
      .mockResolvedValue(smartDetail(rule, [2]))
    const returned = createLoader({
      captureRouteScope: () => ({ kind: 'smart-playlist', id: 1 }),
      getSmartPlaylistDetail: getDetail,
    })
    returned.loader.subscribeLibraryEvents()
    const loading = returned.loader.loadLibraryData()
    gate.resolve(smartDetail(rule, [1]))
    await Promise.resolve()
    await returned.emitLibraryChanged('play-stats-updated')
    expect(await loading).toBe('stale')
    await vi.waitFor(() => expect(returned.tracks.value.map((track) => track.id)).toEqual([2]))
    expect(returned.onSnapshotCommitted).toHaveBeenCalledOnce()
    returned.dispose()
  })

  it.each(['route', 'dispose'])(
    'does not commit a pending statistics refresh after %s change',
    async (change) => {
      const gate = deferred<SmartPlaylistDetail>()
      const rule = { preset: 'mostListened' as const }
      let scope: LibraryRouteScope = { kind: 'smart-playlist', id: 1 }
      const getDetail = vi
        .fn()
        .mockResolvedValueOnce(smartDetail(rule, [1]))
        .mockImplementation(() => gate.promise)
      const returned = createLoader({
        captureRouteScope: () => scope,
        getSmartPlaylistDetail: getDetail,
      })
      returned.loader.subscribeLibraryEvents()
      await returned.loader.loadLibraryData()
      const pending = returned.emitLibraryChanged('play-stats-reset')
      if (change === 'dispose') returned.dispose()
      else scope = { kind: 'library' }
      gate.resolve(smartDetail(rule, []))
      await pending
      expect(returned.tracks.value.map((track) => track.id)).toEqual([1])
      expect(returned.onSnapshotCommitted).toHaveBeenCalledOnce()
      returned.dispose()
    },
  )

  it('mounts and prepares the foreground viewport before restoring navigation, without playback overriding it', async () => {
    const ready = deferred<void>()
    const returned = createLoader({
      prepareForegroundViewport: () => ready.promise,
      restoreNavigationViewport: async () => true,
    })
    const pending = returned.loader.loadLibraryData('foreground')
    await vi.waitFor(() => expect(returned.prepareForegroundViewport).toHaveBeenCalledOnce())
    expect(returned.isLoading.value).toBe(false)
    expect(returned.loader.isPositioningForegroundViewport.value).toBe(true)
    expect(returned.restoreNavigationViewport).not.toHaveBeenCalled()
    ready.resolve()
    expect(await pending).toBe('committed')
    expect(returned.restoreNavigationViewport).toHaveBeenCalledOnce()
    expect(returned.scrollToPlaybackTrack).not.toHaveBeenCalled()
    expect(returned.loader.isPositioningForegroundViewport.value).toBe(false)
    returned.dispose()
  })

  it('keeps a pending saved position through an empty return and restores on the next populated snapshot', async () => {
    const getTrackPage = vi
      .fn()
      .mockResolvedValueOnce(createPage([]))
      .mockResolvedValueOnce(createPage([createTrack(1)]))
    const returned = createLoader({ getTrackPage, restoreNavigationViewport: async () => true })
    await returned.loader.loadLibraryData('foreground')
    await returned.loader.loadLibraryData('background')
    expect(returned.restoreNavigationViewport).toHaveBeenCalledTimes(2)
    expect(returned.restoreViewportRestore).not.toHaveBeenCalled()
    expect(returned.scrollToPlaybackTrack).not.toHaveBeenCalled()
    returned.dispose()
  })

  it('skips stale restoration after unmount while layout preparation is pending', async () => {
    const ready = deferred<void>()
    const returned = createLoader({ prepareForegroundViewport: () => ready.promise })
    const pending = returned.loader.loadLibraryData('foreground')
    await vi.waitFor(() => expect(returned.prepareForegroundViewport).toHaveBeenCalledOnce())
    returned.dispose()
    ready.resolve()
    expect(await pending).toBe('stale')
    expect(returned.restoreNavigationViewport).not.toHaveBeenCalled()
    expect(returned.scrollToPlaybackTrack).not.toHaveBeenCalled()
  })

  it('coalesces spaced imports and flushes the final change', async () => {
    vi.useFakeTimers()
    const { loader, getTrackPage, emitLibraryChanged, dispose } = createLoader()
    loader.subscribeLibraryEvents()
    for (let i = 0; i < 3; i++) {
      await emitLibraryChanged('track-added')
      await vi.advanceTimersByTimeAsync(800)
    }
    expect(getTrackPage).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(200)
    expect(getTrackPage).toHaveBeenCalledOnce()
    dispose()
  })

  it.each(['track-added', 'track-missing', 'metadata-refresh', 'scan-completed'])(
    'reconciles %s captured while the first snapshot is loading',
    async (reason) => {
      vi.useFakeTimers()
      const gate = deferred<LibraryTrackPage>()
      const getTrackPage = vi
        .fn()
        .mockImplementationOnce(() => gate.promise)
        .mockResolvedValue(createPage([createTrack(2)]))
      const returned = createLoader({ getTrackPage })
      returned.loader.subscribeLibraryEvents()
      const foreground = returned.loader.loadLibraryData('foreground')
      if (reason === 'scan-completed') await returned.emitScanCompleted()
      else await returned.emitLibraryChanged(reason)
      gate.resolve(createPage([]))
      await foreground
      await vi.advanceTimersByTimeAsync(5000)
      expect(returned.tracks.value.map((track) => track.id)).toEqual([2])
      expect(returned.loader.initialLoadError.value).toBeNull()
      returned.dispose()
    },
  )

  it('subscribes once and cannot reattach or commit after disposal during the initial load', async () => {
    const gate = deferred<LibraryTrackPage>()
    const returned = createLoader({ getTrackPage: () => gate.promise })
    returned.loader.subscribeLibraryEvents()
    returned.loader.subscribeLibraryEvents()
    const foreground = returned.loader.loadLibraryData('foreground')
    returned.dispose()
    returned.loader.subscribeLibraryEvents()
    gate.resolve(createPage([createTrack(1)]))
    expect(await foreground).toBe('stale')
    expect(returned.subscribeChanged).toHaveBeenCalledOnce()
    expect(returned.subscribeScan).toHaveBeenCalledOnce()
    expect(returned.onSnapshotCommitted).not.toHaveBeenCalled()
    await returned.emitLibraryChanged('metadata-refresh')
    await returned.emitScanCompleted()
    expect(returned.onSnapshotCommitted).not.toHaveBeenCalled()
  })

  it.each(['track-added', 'track-relocated'])(
    'publishes complete snapshots during slow continuous %s and converges after imports stop',
    async (reason) => {
      vi.useFakeTimers()
      const initial = Array.from({ length: 5001 }, (_, i) => createTrack(i + 1))
      let source = initial
      const store = new LibraryCatalogSnapshotStore(
        () => {
          throw new Error('Unexpected synchronous catalog query')
        },
        Date.now,
        () => String(source.length),
      )
      const returned = createLoader({
        getTrackPage: async (request) => {
          const page = await store.getPageAsync(request, async () => {
            const captured = source
            await new Promise((resolve) => setTimeout(resolve, 1800))
            return { revision: String(captured.length), tracks: captured }
          })
          if (request.cursor) await new Promise((resolve) => setTimeout(resolve, 900))
          return page
        },
      })
      returned.loader.subscribeLibraryEvents()
      const first = returned.loader.loadLibraryData('foreground')
      for (let i = 0; i < 60; i += 1) {
        source = [...source, createTrack(5002 + i)]
        await returned.emitLibraryChanged(reason)
        await vi.advanceTimersByTimeAsync(500)
        if (i === 5) {
          expect(returned.onSnapshotCommitted).toHaveBeenCalledOnce()
          expect(returned.tracks.value.map((track) => track.id)).toEqual(
            initial.map((track) => track.id),
          )
          expect(returned.isLoading.value).toBe(false)
        }
      }
      expect(await first).toBe('committed')
      expect(returned.onSnapshotCommitted.mock.calls.length).toBeGreaterThan(2)
      expect(returned.tracks.value.length).toBeGreaterThan(5000)
      for (const [snapshot] of returned.onSnapshotCommitted.mock.calls) {
        expect(snapshot.tracks.map((track: TrackListItem) => track.id)).toEqual(
          Array.from({ length: snapshot.tracks.length }, (_, i) => i + 1),
        )
      }
      await vi.advanceTimersByTimeAsync(15000)
      expect(returned.tracks.value.map((track) => track.id)).toEqual(
        source.map((track) => track.id),
      )
      expect(returned.loader.initialLoadError.value).toBeNull()
      returned.dispose()
    },
  )

  it.each(['track-missing', 'metadata-refresh'])(
    'does not publish pre-change data after %s invalidates a slow import snapshot',
    async (reason) => {
      const gate = deferred<LibraryTrackPage>()
      let source = [createTrack(1), createTrack(2)]
      const getTrackPage = vi
        .fn()
        .mockImplementationOnce(() => gate.promise)
        .mockImplementation(async () => createPage(source))
      const returned = createLoader({ getTrackPage })
      returned.loader.subscribeLibraryEvents()
      const foreground = returned.loader.loadLibraryData('foreground')
      source =
        reason === 'track-missing'
          ? [createTrack(1)]
          : [{ ...createTrack(1), title: 'Edited' }, createTrack(2)]
      await returned.emitLibraryChanged(reason)
      gate.resolve(createPage([createTrack(1), createTrack(2)]))
      expect(await foreground).toBe('committed')
      await vi.waitFor(() => expect(returned.onSnapshotCommitted).toHaveBeenCalledTimes(2))
      for (const [snapshot] of returned.onSnapshotCommitted.mock.calls) {
        expect(snapshot.tracks).toEqual(source)
      }
      returned.dispose()
    },
  )

  it('refreshes during continuous imports and cancels pending timers on dispose', async () => {
    vi.useFakeTimers()
    const { loader, getTrackPage, emitLibraryChanged, dispose } = createLoader()
    loader.subscribeLibraryEvents()
    for (let i = 0; i < 4; i++) {
      await emitLibraryChanged('track-relocated')
      await vi.advanceTimersByTimeAsync(800)
    }
    expect(getTrackPage).toHaveBeenCalledOnce()
    await emitLibraryChanged('track-added')
    dispose()
    await vi.runAllTimersAsync()
    expect(getTrackPage).toHaveBeenCalledOnce()
  })

  it('keeps missing-track refresh immediate and absorbs a pending import refresh', async () => {
    vi.useFakeTimers()
    const { loader, getTrackPage, emitLibraryChanged, dispose } = createLoader()
    loader.subscribeLibraryEvents()
    await emitLibraryChanged('track-added')
    await emitLibraryChanged('track-missing')
    expect(getTrackPage).toHaveBeenCalledOnce()
    await vi.runAllTimersAsync()
    expect(getTrackPage).toHaveBeenCalledOnce()
    dispose()
  })

  it('keeps a complete prior snapshot and identity visible after a failed reload', async () => {
    const getTrackPage = vi
      .fn()
      .mockResolvedValueOnce(createPage([createTrack(1)]))
      .mockRejectedValueOnce(new Error('query failed'))
    const { loader, tracks, pageIdentity, isLoading } = createLoader({ getTrackPage })
    await loader.loadLibraryData()
    await loader.retryInitialLoad()
    expect(tracks.value.map((track) => track.id)).toEqual([1])
    expect(pageIdentity.value).toEqual({ kind: 'library' })
    expect(isLoading.value).toBe(false)
    expect(loader.initialLoadError.value).toBe('load failed')
  })
  it('queues background refresh while foreground is in flight and flushes after finish', async () => {
    const gate = deferred<LibraryTrackPage>()
    const getTrackPage = vi
      .fn()
      .mockImplementationOnce(() => gate.promise)
      .mockResolvedValueOnce(createPage([createTrack(3)]))
    const { loader, tracks, onSnapshotCommitted } = createLoader({ getTrackPage })

    const foreground = loader.loadLibraryData('foreground')
    await Promise.resolve()
    const background = await loader.loadLibraryData('background')
    expect(background).toBe('queued')
    expect(getTrackPage).toHaveBeenCalledOnce()

    gate.resolve(createPage([createTrack(1), createTrack(2)]))
    expect(await foreground).toBe('committed')
    expect(tracks.value.map((track) => track.id)).toEqual([1, 2])

    await vi.waitFor(() => {
      expect(getTrackPage).toHaveBeenCalledTimes(2)
    })
    await vi.waitFor(() => {
      expect(tracks.value.map((track) => track.id)).toEqual([3])
    })
    expect(onSnapshotCommitted).toHaveBeenCalledTimes(2)
  })

  it('does not reload on play-stats library events', async () => {
    const { loader, getTrackPage, emitLibraryChanged } = createLoader()
    loader.subscribeLibraryEvents()

    await emitLibraryChanged('play-stats-updated')
    await emitLibraryChanged('play-stats-reset')
    expect(getTrackPage).not.toHaveBeenCalled()

    await emitLibraryChanged('file-change')
    await vi.waitFor(() => {
      expect(getTrackPage).toHaveBeenCalledOnce()
    })
  })

  it('does not commit a stale generation after a newer request starts', async () => {
    const first = deferred<LibraryTrackPage>()
    const getTrackPage = vi.fn().mockImplementationOnce(() => first.promise)
    const { loader, tracks, onSnapshotCommitted, scrollToPlaybackTrack } = createLoader({
      getTrackPage,
    })

    const stale = loader.loadLibraryData('foreground')
    await Promise.resolve()
    const latest = loader.loadLibraryData('foreground')
    await Promise.resolve()

    first.resolve(createPage([createTrack(1)]))
    expect(await stale).toBe('stale')
    expect(await latest).toBe('committed')
    expect(getTrackPage).toHaveBeenCalledOnce()
    expect(onSnapshotCommitted).toHaveBeenCalledOnce()
    expect(tracks.value.map((track) => track.id)).toEqual([1])
    expect(scrollToPlaybackTrack).toHaveBeenCalledOnce()
  })
})
