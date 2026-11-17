import { toRaw } from 'vue'
import type { PlaybackTrack } from '../types'
import type { PlaybackDiagnosticsLogger, PlaybackDependencies } from './playbackDependencies'

interface PlaybackMetadataSyncOptions {
  getPlaybackTrack: PlaybackDependencies['getPlaybackTrack']
  diagnostics: PlaybackDiagnosticsLogger
  visitTargets(
    visitTrack: (track: PlaybackTrack) => void,
    visitQueue: (queue: PlaybackTrack[]) => void,
  ): void
}

/** Refreshes display metadata without changing queue identity or audio scheduling. */
export function createPlaybackMetadataSync(options: PlaybackMetadataSyncOptions) {
  const revisions = new Map<number, number>()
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
    if (!getPlaybackTrack) return
    const requested = new Set(trackIds)
    const relevant = new Set<number>()
    visitTracks((track) => {
      if (requested.has(track.id)) relevant.add(track.id)
    })
    const results = await Promise.all(
      [...relevant].map(async (id) => {
        const revision = (revisions.get(id) ?? 0) + 1
        revisions.set(id, revision)
        try {
          const metadata = await getPlaybackTrack(id)
          return metadata?.id === id ? { id, revision, metadata } : undefined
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
        result && revisions.get(result.id) === result.revision
          ? [[result.id, result.metadata] as const]
          : [],
      ),
    )
    if (updates.size === 0) return
    // Re-read current targets after IPC: navigation may have changed while it
    // was pending. Two queue passes per batch, not two passes per changed ID.
    visitTracks((track) => {
      const metadata = updates.get(track.id)
      if (metadata)
        Object.assign(track, {
          title: metadata.title,
          artist: metadata.artist,
          album: metadata.album,
          albumArtist: metadata.albumArtist,
          artworkCacheKey: metadata.artworkCacheKey,
        })
    })
  }

  function dispose(): void {
    disposed = true
    revisions.clear()
  }

  return { refresh, dispose }
}
