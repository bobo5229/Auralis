import { onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue'
import type { TrackListItem } from '@shared/types/libraryScan'
import type { AlbumSummary } from '@shared/types/albumSummary'
import { getAlbumCatalogIndexIncrementally } from '@renderer/shared/catalog/albumCatalogIndex'
import { createDisplaySearchKeys } from '@renderer/shared/search/displaySearchKeys'
import { normalizeSearchText } from '@renderer/shared/search/normalizeSearchText'
import { createLibrarySearchIndexIncrementally } from '@renderer/features/library/utils/librarySearchIndex'
import type { LibrarySearchRecord } from '@renderer/features/library/utils/librarySearchScan'

interface CatalogSearchIndex {
  records: readonly LibrarySearchRecord[]
  albumRecords: readonly { album: AlbumSummary; keys: readonly string[] }[]
}

// The catalog replaces its immutable track array when metadata changes.
const completedIndexes = new WeakMap<readonly TrackListItem[], CatalogSearchIndex>()

export function matchesCatalogRecord(record: LibrarySearchRecord, query: string): boolean {
  return [
    record.title,
    record.artist,
    record.albumArtist,
    record.album,
    ...record.artistParts,
    ...record.albumArtistParts,
    ...(record.displayAliases ?? []),
  ].some((key) => key.includes(query))
}

export function useCatalogSearch(tracks: Readonly<Ref<TrackListItem[]>>, query: Ref<string>) {
  const songs = shallowRef<TrackListItem[]>([])
  const albums = shallowRef<AlbumSummary[]>([])
  const busy = ref(false)
  const failed = ref(false)
  let generation = 0
  let disposed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const yieldTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

  let pending:
    | { source: TrackListItem[]; task: Promise<CatalogSearchIndex | undefined> }
    | undefined
  let buildGeneration = 0

  async function buildIndex(
    source: TrackListItem[],
    revision: number,
  ): Promise<CatalogSearchIndex | undefined> {
    const current = () => !disposed && tracks.value === source && revision === buildGeneration
    const records = await createLibrarySearchIndexIncrementally(source, { isCurrent: current })
    if (!current()) return
    const catalog = await getAlbumCatalogIndexIncrementally(source, current)
    if (!catalog || !current()) return
    const albumRecords: CatalogSearchIndex['albumRecords'][number][] = []
    for (let i = 0; i < catalog.albums.length; i++) {
      if (i % 128 === 0) {
        await yieldTask()
        if (!current()) return
      }
      const album = catalog.albums[i]
      albumRecords.push({
        album,
        keys: [
          ...createDisplaySearchKeys(album.title),
          ...createDisplaySearchKeys(album.albumArtist, true),
          ...createDisplaySearchKeys(album.indexArtist, true),
        ],
      })
    }
    const index = { records, albumRecords }
    completedIndexes.set(source, index)
    return index
  }

  function indexFor(source: TrackListItem[]) {
    const cached = completedIndexes.get(source)
    if (cached) return cached
    if (pending?.source === source) return pending.task
    const task = buildIndex(source, ++buildGeneration).finally(() => {
      if (pending?.task === task) pending = undefined
    })
    pending = { source, task }
    return task
  }

  async function run(): Promise<void> {
    const revision = ++generation
    const source = tracks.value
    const normalized = normalizeSearchText(query.value.trim())
    const current = () => !disposed && generation === revision && source === tracks.value
    songs.value = []
    albums.value = []
    failed.value = false
    busy.value = !!normalized
    if (!normalized) return
    try {
      const index = await indexFor(source)
      if (!index || !current()) return
      const { records, albumRecords } = index
      const exactTitleMatches: TrackListItem[] = []
      const otherSongMatches: TrackListItem[] = []
      const foundAlbums: AlbumSummary[] = []
      for (let i = 0; i < records.length; i++) {
        if (i % 512 === 0) {
          await yieldTask()
          if (!current()) return
        }
        const record = records[i]
        if (record.title === normalized || record.titleDisplayKeys?.includes(normalized)) {
          exactTitleMatches.push(source[i])
        } else if (matchesCatalogRecord(record, normalized)) {
          otherSongMatches.push(source[i])
        }
      }
      for (let i = 0; i < albumRecords.length; i++) {
        if (i % 512 === 0) {
          await yieldTask()
          if (!current()) return
        }
        if (albumRecords[i].keys.some((key) => key.includes(normalized)))
          foundAlbums.push(albumRecords[i].album)
      }
      if (current()) {
        songs.value = exactTitleMatches.concat(otherSongMatches)
        albums.value = foundAlbums
      }
    } catch {
      if (current()) failed.value = true
    } finally {
      if (current()) busy.value = false
    }
  }
  watch(
    [tracks, query],
    () => {
      generation++
      clearTimeout(timer)
      songs.value = []
      albums.value = []
      busy.value = !!query.value.trim()
      if (!busy.value) {
        buildGeneration++
        pending = undefined
        failed.value = false
        return
      }
      timer = setTimeout(() => void run(), 160)
    },
    { immediate: true },
  )
  onScopeDispose(() => {
    disposed = true
    generation++
    clearTimeout(timer)
  })
  return { songs, albums, busy, failed, retry: run }
}
