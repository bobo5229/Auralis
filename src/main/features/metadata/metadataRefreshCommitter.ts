import { stat } from 'node:fs/promises'
import { statSync } from 'node:fs'
import type { MetadataRefreshRepository } from '@main/repositories/metadataRefreshRepository'
import {
  DatabaseWriteAdmissionError,
  type DatabaseWriteAdmission,
} from '@main/database/databaseWriteAdmission'
import { logger } from '@main/logging/logger'
import { isCurrentScanSnapshot } from '../libraryScan/libraryScanSnapshot'
import { assertMetadataFingerprint } from './readStableMetadata'
import { getLyricsSidecarFingerprintSync } from './resolveLyricsForFile'
import type { MetadataRefreshEvents } from './metadataRefreshEvents'
import type {
  MetadataRefreshWorkerInput,
  MetadataRefreshWorkerMessage,
  MetadataRefreshWorkerResult,
} from './metadataRefreshTypes'

interface Options {
  input: MetadataRefreshWorkerInput
  repository: Pick<
    MetadataRefreshRepository,
    | 'getLegacyTtmlFilePath'
    | 'getTrackFilePath'
    | 'updateLegacyTtmlLyrics'
    | 'updateTrackLyrics'
    | 'updateTrackMetadata'
    | 'addFailure'
    | 'markTrackMissing'
  >
  events: Pick<MetadataRefreshEvents, 'libraryChanged'>
  isWorkerCurrent(): boolean
  isJobCurrent(): boolean
  writeAdmission?: DatabaseWriteAdmission
}

/** Owns result validation, commits and the counts actually persisted by this job. */
export function createMetadataRefreshCommitter(options: Options) {
  const { input, repository, events, isWorkerCurrent, isJobCurrent, writeAdmission } = options
  const expectedTracks = new Map(input.tracks.map((track) => [track.trackId, track]))
  let failed = 0
  let committed = 0
  const committedTrackIds: number[] = []
  const write = <T>(operation: () => T): T | Promise<T> =>
    writeAdmission ? writeAdmission.runWriteMaybe(operation) : operation()

  async function commitResult(r: MetadataRefreshWorkerResult): Promise<void> {
    try {
      const matches = () =>
        r.jobId === input.jobId &&
        expectedTracks.get(r.trackId)?.filePath === r.sourceFilePath &&
        isWorkerCurrent() &&
        (input.writeMode === 'legacy-ttml'
          ? repository.getLegacyTtmlFilePath(r.trackId)
          : repository.getTrackFilePath(r.trackId)) === r.sourceFilePath
      if (!matches()) throw new Error('Stale metadata result or changed track identity')
      await assertMetadataFingerprint(r)
      await write(() => {
        if (!matches()) throw new Error('Stale metadata result or changed track identity')
        if (writeAdmission && !isCurrentScanSnapshot({ ...r, filePath: r.sourceFilePath }, true))
          throw new Error('Metadata source changed before commit')
        if (input.writeMode === 'legacy-ttml') {
          if (
            !r.lyricsSidecarFingerprint ||
            r.lyricsSidecarFingerprint !== getLyricsSidecarFingerprintSync(r.sourceFilePath)
          )
            throw new Error('Lyrics sidecar changed before commit')
          if (!repository.updateLegacyTtmlLyrics(r, r.lyricsSidecarFingerprint))
            throw new Error('Legacy lyrics already changed')
        } else if (input.writeMode === 'lyrics') repository.updateTrackLyrics(r)
        else repository.updateTrackMetadata(r)
        committed++
        committedTrackIds.push(r.trackId)
      })
    } catch (error) {
      if (error instanceof DatabaseWriteAdmissionError) throw error
      const reason = error instanceof Error ? error.message : 'Metadata commit failed'
      await write(() => {
        if (!isJobCurrent()) return
        failed++
        repository.addFailure(input.jobId, r.trackId, r.sourceFilePath, reason)
      })
      logger.warn(
        { err: error, jobId: input.jobId, trackId: r.trackId },
        'Metadata result was not committed',
      )
    }
  }

  async function recordFailure(
    f: Extract<MetadataRefreshWorkerMessage, { type: 'failure' }>['payload'],
  ): Promise<void> {
    const source = expectedTracks.get(f.trackId)
    if (f.jobId !== input.jobId || !source || source.filePath !== f.filePath) return
    const matches = () => isJobCurrent() && repository.getTrackFilePath(f.trackId) === f.filePath
    const confirmedMissing =
      input.writeMode !== 'legacy-ttml' &&
      isMissingFileFailure(f.reason) &&
      matches() &&
      (await isConfirmedMissing(f.filePath))
    await write(() => {
      if (!isJobCurrent()) return
      failed += 1
      let stillMissing = confirmedMissing
      if (stillMissing && writeAdmission) {
        try {
          statSync(f.filePath)
          stillMissing = false
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          stillMissing = code === 'ENOENT' || code === 'ENOTDIR'
        }
      }
      if (stillMissing && matches()) {
        repository.markTrackMissing(f.trackId)
        events.libraryChanged({ trackIds: [f.trackId], filePaths: [], reason: 'track-missing' })
      } else {
        repository.addFailure(f.jobId, f.trackId, f.filePath, f.reason)
      }
    })
  }

  function isMissingFileFailure(reason: string): boolean {
    return /\bENOENT\b|\bENOTDIR\b|no such file or directory/i.test(reason)
  }

  async function isConfirmedMissing(filePath: string): Promise<boolean> {
    try {
      await stat(filePath)
      return false
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      return code === 'ENOENT' || code === 'ENOTDIR'
    }
  }

  return {
    commitResult,
    recordFailure,
    get committed() {
      return committed
    },
    get failed() {
      return failed
    },
    get committedTrackIds(): readonly number[] {
      return committedTrackIds
    },
  }
}
