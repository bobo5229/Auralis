import { statSync, type Stats } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { DatabaseWriteAdmission } from '@main/database/databaseWriteAdmission'
import type { TrackRepository } from '@main/repositories/trackRepository'
import type { LibraryChangedEvent } from '@shared/types/libraryEvents'
import { isPathUnderAnyRoot } from './audioPathGuard'

export function isMissingFileError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/** A miss from before startup recovery finished gets one fresh lookup for the same library file. */
export async function statAudioFile(
  path: string,
  pendingRecovery: Promise<boolean> | undefined,
  isCurrent: () => boolean,
  confirmMissing: () => void | Promise<void>,
): Promise<Stats | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0 && !isCurrent()) return null
    let info: Stats | undefined
    try {
      info = await stat(path)
    } catch (error) {
      if (!isMissingFileError(error)) return null
    }
    if (attempt > 0 && !isCurrent()) return null
    if (info?.isFile()) return info
    if (attempt === 0 && pendingRecovery) {
      if (!(await pendingRecovery)) return null
    } else {
      await confirmMissing()
      return null
    }
  }
  return null
}

/** Confirm the observation again after gaining write admission. */
export function createAudioMissingHandler(options: {
  tracks: Pick<TrackRepository, 'getFilePathById' | 'markMissingByFilePaths'>
  getRootPaths(): string[]
  admission: Pick<DatabaseWriteAdmission, 'runWrite'>
  changed(event: LibraryChangedEvent): void
}) {
  return (trackId: number, filePath: string): Promise<void> =>
    options.admission.runWrite(() => {
      if (options.tracks.getFilePathById(trackId) !== filePath) return
      if (!isPathUnderAnyRoot(filePath, options.getRootPaths())) return
      try {
        if (statSync(filePath).isFile()) return
      } catch (error) {
        if (!isMissingFileError(error)) throw error
      }
      const trackIds = options.tracks.markMissingByFilePaths([filePath])
      if (trackIds.length)
        options.changed({ reason: 'track-missing', trackIds, filePaths: [filePath] })
    })
}
