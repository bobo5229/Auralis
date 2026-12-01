import { toRaw } from 'vue'
import { PLAYBACK_METADATA_BATCH_SIZE } from '@shared/types/playback'
import { getAlbumIdentity } from '../core/playbackAlbumIdentity'
import type { PlaybackTrack } from '../types'
import type { PlaybackDiagnosticsLogger, PlaybackDependencies } from './playbackDependencies'

interface PlaybackMetadataSyncOptions {
  getPlaybackTracks: PlaybackDependencies['getPlaybackTracks']
  diagnostics: PlaybackDiagnosticsLogger
  onAlbumGroupingChanged(changedAlbums: ReadonlySet<string | null>): void
  onCatalogRefresh(unownedIds: ReadonlySet<number>): void
  visitTargets(
    visitTrack: (track: PlaybackTrack) => void,
    visitQueue: (queue: PlaybackTrack[]) => void,
  ): void
}

/** Applies metadata to the owned playback copies and reports changes to album membership. */
export function createPlaybackMetadataSync(options: PlaybackMetadataSyncOptions) {
  interface PendingRead {
    applied: Promise<void>
    finish: () => void
  }
  const pending = new Map<number, PendingRead>()
  let disposed = false

  function visitTracks(visit: (track: PlaybackTrack) => void): void {
    const queues = new Set<PlaybackTrack[]>()
    options.visitTargets(visit, (queue) => {
      const key = toRaw(queue)
      if (queues.has(key)) return
      queues.add(key)
      for (const track of queue) visit(track)
    })
  }

  async function refresh(trackIds: number[]): Promise<void> {
    const getPlaybackTracks = options.getPlaybackTracks
    if (disposed || !trackIds.length) return
    const unownedIds = new Set(trackIds)
    const relevant = new Set<number>()
    visitTracks((track) => {
      if (unownedIds.delete(track.id)) relevant.add(track.id)
    })
    const reads = new Map<number, PendingRead>()
    if (getPlaybackTracks) {
      for (const id of relevant) {
        let finish!: PendingRead['finish']
        const applied = new Promise<void>((resolve) => {
          finish = resolve
        })
        // Wake readers so they can follow the replacement immediately.
        pending.get(id)?.finish()
        const read = { applied, finish }
        pending.set(id, read)
        reads.set(id, read)
      }
    }
    options.onCatalogRefresh(unownedIds)
    if (!getPlaybackTracks || !reads.size) return
    const updates = new Map<number, PlaybackTrack>()
    const ids = [...reads.keys()]
    for (let offset = 0; offset < ids.length; offset += PLAYBACK_METADATA_BATCH_SIZE) {
      if (disposed) return
      const batch = ids
        .slice(offset, offset + PLAYBACK_METADATA_BATCH_SIZE)
        .filter((id) => pending.get(id) === reads.get(id))
      if (!batch.length) continue
      try {
        const requested = new Set(batch)
        for (const track of await getPlaybackTracks(batch)) {
          if (requested.has(track.id)) updates.set(track.id, track)
        }
      } catch (cause) {
        options.diagnostics.warn({
          scope: 'playback.metadata',
          message: 'Unable to refresh playback metadata',
          cause,
        })
      }
    }
    if (disposed) return
    // Navigation may replace the queue during IPC. Apply all batches to the current targets in one pass.
    const changedAlbums = new Set<string | null>()
    if (updates.size)
      visitTracks((track) => {
        const metadata = updates.get(track.id)
        if (!metadata || pending.get(track.id) !== reads.get(track.id)) return
        const previousAlbum = getAlbumIdentity(track)
        const nextAlbum = getAlbumIdentity(metadata)
        if (previousAlbum !== nextAlbum) {
          changedAlbums.add(previousAlbum)
          changedAlbums.add(nextAlbum)
        }
        Object.assign(track, {
          title: metadata.title,
          artist: metadata.artist,
          album: metadata.album,
          albumArtist: metadata.albumArtist,
          artworkCacheKey: metadata.artworkCacheKey,
        })
      })
    if (changedAlbums.size) options.onAlbumGroupingChanged(changedAlbums)
    for (const [id, read] of reads) {
      if (pending.get(id) !== read) continue
      pending.delete(id)
      read.finish()
    }
  }

  function dispose(): void {
    disposed = true
    for (const read of pending.values()) read.finish()
    pending.clear()
  }

  function pendingRefresh(): Promise<void[]> | undefined {
    return pending.size
      ? Promise.all([...pending.values()].map(({ applied }) => applied))
      : undefined
  }

  return { refresh, pendingRefresh, hasPendingRefresh: () => pending.size > 0, dispose }
}
