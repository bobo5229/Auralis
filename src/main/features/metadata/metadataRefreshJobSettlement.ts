import type { MetadataRefreshRepository } from '@main/repositories/metadataRefreshRepository'
import { logger } from '@main/logging/logger'
import type { MetadataRefreshEvents } from './metadataRefreshEvents'
import type { MetadataRefreshProgress } from './metadataRefreshTypes'
import type { createMetadataRefreshCommitter } from './metadataRefreshCommitter'

interface Options {
  jobId: number
  totalTracks: number
  changedReason: 'metadata-refresh' | 'file-change'
  results: Pick<
    ReturnType<typeof createMetadataRefreshCommitter>,
    'committed' | 'failed' | 'committedTrackIds'
  >
  repository: Pick<MetadataRefreshRepository, 'updateJobProgress' | 'completeJob'>
  events: MetadataRefreshEvents
  isCurrent(): boolean
  cleanup(): void
  write<T>(operation: () => T): T | Promise<T>
  enqueue(operation: () => void | Promise<void>): void
}

/** Owns progress timing and terminal persistence; the host owns worker termination/retry. */
export function createMetadataRefreshJobSettlement(options: Options) {
  const {
    jobId,
    totalTracks,
    changedReason,
    results,
    repository,
    events,
    isCurrent,
    cleanup,
    write,
    enqueue,
  } = options
  let terminal = false
  let progressTimer: ReturnType<typeof setTimeout> | null = null
  let lastProgress: { committed: number; failed: number } | null = null

  function cancelProgress(): void {
    if (progressTimer) clearTimeout(progressTimer)
  }

  function finalizeNow(reason?: string, interrupted = false): void {
    if (terminal || (!interrupted && !isCurrent())) return
    cancelProgress()
    progressTimer = null
    const recordError = (error: unknown): void => {
      logger.error({ err: error, jobId }, 'Metadata refresh finalization failed')
    }
    repository.updateJobProgress(jobId, results.committed, results.failed)
    if (reason === undefined) repository.completeJob(jobId)
    else repository.completeJob(jobId, reason)
    terminal = true
    try {
      // A job failure does not roll back metadata already committed to the library.
      try {
        if (results.committedTrackIds.length)
          events.libraryChanged({
            trackIds: [...new Set(results.committedTrackIds)],
            filePaths: [],
            reason: changedReason,
          })
      } catch (error) {
        recordError(error)
      }
      try {
        pushProgress(reason === undefined ? 'completed' : 'failed')
      } catch (error) {
        recordError(error)
      }
    } finally {
      cleanup()
    }
  }

  function scheduleProgress(): void {
    if (!progressTimer) {
      progressTimer = setTimeout(() => {
        progressTimer = null
        enqueue(() =>
          write(() => {
            if (terminal || !isCurrent()) return
            const { committed, failed } = results
            if (lastProgress?.committed === committed && lastProgress.failed === failed) return
            repository.updateJobProgress(jobId, committed, failed)
            pushProgress('running')
            lastProgress = { committed, failed }
          }),
        )
      }, 200)
    }
  }

  function pushProgress(status: MetadataRefreshProgress['status']): void {
    events.refreshProgress({
      jobId,
      status,
      totalTracks,
      processedTracks: results.committed + results.failed,
      failedTracks: results.failed,
    })
  }

  return {
    finalizeNow,
    scheduleProgress,
    cancelProgress,
    get terminal() {
      return terminal
    },
  }
}
