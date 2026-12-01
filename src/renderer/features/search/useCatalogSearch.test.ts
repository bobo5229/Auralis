import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, shallowRef } from 'vue'
import type { TrackListItem } from '@shared/types/libraryScan'
import * as librarySearchIndex from '@renderer/features/library/utils/librarySearchIndex'
import * as albumCatalogIndex from '@renderer/shared/catalog/albumCatalogIndex'
import { useCatalogSearch } from './useCatalogSearch'

const track = (id: number, patch: Partial<TrackListItem> = {}): TrackListItem => ({
  id,
  title: `Song ${id}`,
  artist: 'Artist',
  albumArtist: 'Artist',
  album: 'Album',
  trackNo: id,
  discNo: 1,
  releaseDate: null,
  copyright: null,
  composer: null,
  bitrateBps: null,
  durationSeconds: 180,
  artworkCacheKey: null,
  genre: null,
  availability: 'available',
  playCount: 0,
  lastPlayedAt: null,
  createdAt: '2026-01-01',
  ...patch,
})
let scope: ReturnType<typeof effectScope>
beforeEach(() => {
  vi.useFakeTimers()
  scope = effectScope()
})
afterEach(() => {
  scope.stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
})
function setup(source: TrackListItem[], text: string) {
  const tracks = shallowRef(source)
  const query = ref(text)
  const search = scope.run(() => useCatalogSearch(tracks, query))!
  return { ...search, tracks, query }
}
async function settle() {
  await nextTick()
  await vi.runAllTimersAsync()
  await nextTick()
}

it('does not search or return the entire catalog for blank input', async () => {
  const result = setup([track(1)], '  ')
  await settle()
  expect(result.songs.value).toEqual([])
  expect(result.albums.value).toEqual([])
  expect(result.busy.value).toBe(false)
})
it('matches substrings, case and displayed Chinese scripts without altering metadata', async () => {
  const result = setup(
    [
      track(1, { title: '夜曲回憶', album: 'A', artist: 'Singer' }),
      track(2, { title: 'Keep Going', album: 'B' }),
    ],
    '回忆',
  )
  await settle()
  expect(result.songs.value.map((song) => song.id)).toEqual([1])
  expect(result.songs.value[0].title).toBe('夜曲回憶')
  result.query.value = 'GOING'
  await settle()
  expect(result.songs.value.map((song) => song.id)).toEqual([2])
})
it('matches album artists in both categories and keeps same-name albums separate', async () => {
  const result = setup(
    [track(1, { albumArtist: 'Alpha', artist: 'Guest' }), track(2, { albumArtist: 'Beta' })],
    'Album',
  )
  await settle()
  expect(result.albums.value).toHaveLength(2)
  result.query.value = 'alpha'
  await settle()
  expect(result.albums.value.map((album) => album.albumArtist)).toEqual(['Alpha'])
  expect(result.songs.value.map((song) => song.id)).toEqual([1])
})
it('ranks exact original and displayed song titles first while preserving order in both groups', async () => {
  const result = setup(
    [
      track(1, { album: '看着你' }),
      track(2, { title: '看著你', album: '看着你' }),
      track(3, { title: '看着你 (Live)' }),
      track(4, { artist: '看著你' }),
      track(5, { title: '看着你' }),
    ],
    '看着你',
  )
  await settle()
  expect(result.songs.value.map((song) => song.id)).toEqual([2, 5, 1, 3, 4])
  expect(result.albums.value.map((album) => album.title)).toEqual(['看着你'])
})
it('commits only the latest query and latest snapshot', async () => {
  const result = setup([track(1)], 'Song 1')
  await nextTick()
  await vi.advanceTimersByTimeAsync(160)
  result.query.value = 'replacement'
  result.tracks.value = [track(2, { title: 'replacement' })]
  await settle()
  expect(result.songs.value.map((song) => song.id)).toEqual([2])
  result.query.value = 'missing'
  await settle()
  expect(result.songs.value).toEqual([])
})
it('keeps all matching results for playback and category pagination', async () => {
  const result = setup(
    Array.from({ length: 120 }, (_, i) => track(i + 1)),
    'Song',
  )
  await settle()
  expect(result.songs.value).toHaveLength(120)
  expect(result.songs.value.at(-1)?.id).toBe(120)
})
it('cancels pending work when the page scope leaves', async () => {
  const result = setup([track(1)], 'Song')
  scope.stop()
  await settle()
  expect(result.songs.value).toEqual([])
})

it('reuses both completed indexes after remount and rebuilds them for a replacement snapshot', async () => {
  const buildSongs = vi.spyOn(librarySearchIndex, 'createLibrarySearchIndexIncrementally')
  const collectAlbums = vi.spyOn(albumCatalogIndex, 'getAlbumCatalogIndexIncrementally')
  const source = [track(1, { album: 'Old album' })]
  const first = setup(source, 'old')
  await settle()
  expect(first.songs.value.map((song) => song.id)).toEqual([1])
  expect(first.albums.value.map((album) => album.title)).toEqual(['Old album'])
  scope.stop()

  scope = effectScope()
  const returned = setup(source, 'album')
  await settle()
  expect(returned.songs.value.map((song) => song.id)).toEqual([1])
  expect(returned.albums.value.map((album) => album.title)).toEqual(['Old album'])
  expect(buildSongs).toHaveBeenCalledTimes(1)
  expect(collectAlbums).toHaveBeenCalledTimes(1)

  returned.tracks.value = [track(1, { album: 'Renamed album' })]
  returned.query.value = 'renamed'
  await settle()
  expect(returned.songs.value.map((song) => song.id)).toEqual([1])
  expect(returned.albums.value.map((album) => album.title)).toEqual(['Renamed album'])
  expect(buildSongs).toHaveBeenCalledTimes(2)
  expect(collectAlbums).toHaveBeenCalledTimes(2)
})

it('rebuilds a snapshot if the previous page left during indexing', async () => {
  const buildSongs = vi.spyOn(librarySearchIndex, 'createLibrarySearchIndexIncrementally')
  const source = [track(1)]
  const first = setup(source, 'song')
  await vi.advanceTimersByTimeAsync(160)
  expect(buildSongs).toHaveBeenCalledTimes(1)
  scope.stop()

  scope = effectScope()
  const returned = setup(source, 'album')
  await settle()
  expect(first.songs.value).toEqual([])
  expect(returned.songs.value.map((song) => song.id)).toEqual([1])
  expect(returned.albums.value.map((album) => album.title)).toEqual(['Album'])
  expect(buildSongs).toHaveBeenCalledTimes(2)
})

it('finishes one cold index when the query changes during construction', async () => {
  let resume!: () => void
  const gate = new Promise<void>((resolve) => {
    resume = resolve
  })
  const build = librarySearchIndex.createLibrarySearchIndexIncrementally
  const builder = vi
    .spyOn(librarySearchIndex, 'createLibrarySearchIndexIncrementally')
    .mockImplementation((tracks, options) => build(tracks, { ...options, yieldToMain: () => gate }))
  const result = setup([track(1), track(2)], 'Song 1')
  await vi.advanceTimersByTimeAsync(160)
  expect(builder).toHaveBeenCalledTimes(1)
  result.query.value = 'Song 2'
  await nextTick()
  await vi.advanceTimersByTimeAsync(160)
  expect(result.busy.value).toBe(true)
  expect(result.songs.value).toEqual([])
  resume()
  await settle()
  expect(builder).toHaveBeenCalledTimes(1)
  expect(result.songs.value.map((song) => song.id)).toEqual([2])
})

it('stops the cold build on blank input even if another query starts before the old slice resumes', async () => {
  let resume!: () => void
  const gate = new Promise<void>((resolve) => {
    resume = resolve
  })
  const oldSlice = vi.fn()
  const build = librarySearchIndex.createLibrarySearchIndexIncrementally
  const builder = vi
    .spyOn(librarySearchIndex, 'createLibrarySearchIndexIncrementally')
    .mockImplementationOnce((tracks, options) =>
      build(tracks, {
        ...options,
        yieldToMain: () => gate,
        onChunk: oldSlice,
      }),
    )
  const result = setup([track(1), track(2)], 'Song 1')
  await vi.advanceTimersByTimeAsync(160)
  expect(builder).toHaveBeenCalledTimes(1)
  result.query.value = '  '
  await nextTick()
  expect(result.busy.value).toBe(false)
  result.query.value = 'Song 2'
  await settle()
  expect(builder).toHaveBeenCalledTimes(2)
  expect(result.songs.value.map((song) => song.id)).toEqual([2])
  resume()
  await settle()
  expect(oldSlice).not.toHaveBeenCalled()
  expect(result.failed.value).toBe(false)
  expect(result.songs.value.map((song) => song.id)).toEqual([2])
})
