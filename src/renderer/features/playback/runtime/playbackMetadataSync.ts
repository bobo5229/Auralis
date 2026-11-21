import { toRaw } from 'vue'
import { getAlbumIdentity } from '../core/playbackAlbumIdentity'
import type { PlaybackTrack } from '../types'
import type { PlaybackDiagnosticsLogger, PlaybackDependencies } from './playbackDependencies'

interface PlaybackMetadataSyncOptions {
  getPlaybackTrack: PlaybackDependencies['getPlaybackTrack']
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
    const getPlaybackTrack = options.getPlaybackTrack
    if (disposed || !trackIds.length) return
    const unownedIds = new Set(trackIds)
    const relevant = new Set<number>()
    visitTracks((track) => {
      if (unownedIds.delete(track.id)) relevant.add(track.id)
    })
    const reads = new Map<number, PendingRead>()
    if (getPlaybackTrack) {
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
    if (!getPlaybackTrack || !reads.size) return
    const results = await Promise.all(
      [...reads].map(async ([id, read]) => {
        try {
          const metadata = await getPlaybackTrack(id)
          return metadata?.id === id ? { id, read, metadata } : undefined
        } catch (cause) {
          options.diagnostics.warn({
            scope: 'playback.metadata',
            message: 'Unable to refresh playback metadata',
            cause,
          })
          return undefined
        }
      }),
    )
    if (disposed) return
    const updates = new Map(
      results.flatMap((result) =>
        result && pending.get(result.id) === result.read
          ? [[result.id, result.metadata] as const]
          : [],
      ),
    )
    // Re-read current targets after IPC: navigation may have changed while it
    // was pending. Two queue passes per batch, not two passes per changed ID.
    const changedAlbums = new Set<string | null>()
    if (updates.size)
      visitTracks((track) => {
        const metadata = updates.get(track.id)
        if (!metadata) return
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
