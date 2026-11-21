import type { TrackListItem } from '@shared/types/libraryScan'
import type { AlbumSummary } from '@shared/types/albumSummary'
import {
  createAlbumGrouping,
  moreAlbumsByArtist,
  selectAlbumTracks,
} from '@shared/utils/albumGrouping'
import { albumIdentityKey } from '@shared/utils/albumIdentity'

interface AlbumCatalogIndex {
  readonly albums: readonly Readonly<AlbumSummary>[]
  selectTracks(artist: string, title: string): readonly Readonly<TrackListItem>[]
  moreAlbums(artist: string, title: string): readonly Readonly<AlbumSummary>[]
}

/** Catalog arrays are immutable snapshots: replace the array when metadata changes. */
const indexes = new WeakMap<readonly TrackListItem[], AlbumCatalogIndex>()

function* buildIndex(tracks: readonly TrackListItem[]): Generator<void, AlbumCatalogIndex> {
  const groups = createAlbumGrouping()
  let processed = 0
  for (const track of tracks) {
    groups.append(Object.isFrozen(track) ? track : Object.freeze({ ...track }))
    if (++processed % 256 === 0) yield
  }

  const albums: AlbumSummary[] = []
  const byIdentity = new Map<string, AlbumSummary>()
  const byArtist = new Map<string, AlbumSummary[]>()
  const sortedTracks = new Map<string, readonly Readonly<TrackListItem>[]>()
  const relatedAlbums = new Map<string, readonly Readonly<AlbumSummary>[]>()
  for (const album of groups.values()) {
    Object.freeze(album.tracks)
    Object.freeze(album)
    albums.push(album)
    byIdentity.set(album.key, album)
    const siblings = byArtist.get(album.albumArtist)
    if (siblings) siblings.push(album)
    else byArtist.set(album.albumArtist, [album])
    if (++processed % 256 === 0) yield
  }

  return Object.freeze({
    albums: Object.freeze(albums),
    selectTracks(artist: string, title: string): readonly Readonly<TrackListItem>[] {
      const key = albumIdentityKey(artist, title)
      let selected = sortedTracks.get(key)
      if (!selected) {
        selected = Object.freeze(
          selectAlbumTracks(byIdentity.get(key)?.tracks ?? [], artist, title),
        )
        sortedTracks.set(key, selected)
      }
      return selected
    },
    moreAlbums(artist: string, title: string): readonly Readonly<AlbumSummary>[] {
      const key = albumIdentityKey(artist, title)
      let related = relatedAlbums.get(key)
      if (!related) {
        related = Object.freeze(moreAlbumsByArtist(byArtist.get(artist) ?? [], artist, title))
        relatedAlbums.set(key, related)
        // Bound copies of large same-artist galleries during long browsing sessions.
        if (relatedAlbums.size > 16) {
          const oldest = relatedAlbums.keys().next().value
          if (oldest !== undefined) relatedAlbums.delete(oldest)
        }
      }
      return related
    },
  })
}

export function getAlbumCatalogIndex(tracks: readonly TrackListItem[]) {
  const cached = indexes.get(tracks)
  if (cached) return cached
  const build = buildIndex(tracks)
  let step = build.next()
  while (!step.done) step = build.next()
  indexes.set(tracks, step.value)
  return step.value
}

export async function getAlbumCatalogIndexIncrementally(
  tracks: readonly TrackListItem[],
  isCurrent: () => boolean,
) {
  const build = buildIndex(tracks)
  while (isCurrent()) {
    // A synchronous catalog consumer may have finished this snapshot between slices.
    const cached = indexes.get(tracks)
    if (cached) return cached
    const deadline = performance.now() + 6
    do {
      const step = build.next()
      if (step.done) {
        indexes.set(tracks, step.value)
        return step.value
      }
    } while (performance.now() < deadline)
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }
  return null
}
