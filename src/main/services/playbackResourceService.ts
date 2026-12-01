import type { AudioDecodeProbe, AudioResource } from '@shared/types/audioDecode'
import type { TrackRepository } from '@main/repositories/trackRepository'
import type { PlaybackFileCoordinator } from '@main/features/audio/playbackFileCoordinator'
import { isPathUnderAnyRoot } from '@main/features/audio/audioPathGuard'
import { probeAudioDecode } from '@main/features/audio/audioDecodeProbe'
import { isPlayableAudioExtension, buildAudioTrackUrl } from '@main/features/audio/audioProtocol'
import { DatabaseWriteAdmissionError } from '@main/database/databaseWriteAdmission'
import { isMissingFileError, statAudioFile } from '@main/features/audio/audioMissingHandler'

interface PlaybackResourceDependencies {
  tracks: Pick<TrackRepository, 'getFilePathById'>
  getRootPaths(): string[]
  files: Pick<PlaybackFileCoordinator, 'acquireReadLease' | 'releaseReadLease'>
  onFileMissing(trackId: number, filePath: string): Promise<void>
  pendingFileRecovery?: () => Promise<boolean> | undefined
}

/** Resolves playable library resources while retaining file access and missing-track policy. */
export class PlaybackResourceService {
  constructor(private readonly dependencies: PlaybackResourceDependencies) {}

  private async resolveResource(
    trackId: number,
    includeDecodeProbe: boolean,
  ): Promise<{ filePath: string; decodeProbe: AudioDecodeProbe | null } | null> {
    const filePath = this.dependencies.tracks.getFilePathById(trackId)

    if (!filePath || !isPlayableAudioExtension(filePath)) return null
    if (!isPathUnderAnyRoot(filePath, this.dependencies.getRootPaths())) return null

    const pendingRecovery = this.dependencies.pendingFileRecovery?.()
    const isCurrent = () =>
      this.dependencies.tracks.getFilePathById(trackId) === filePath &&
      isPathUnderAnyRoot(filePath, this.dependencies.getRootPaths())
    const probeLease = await this.dependencies.files.acquireReadLease(filePath, 'audio-probe')
    try {
      if (
        !(await statAudioFile(filePath, pendingRecovery, isCurrent, () =>
          this.dependencies.onFileMissing(trackId, filePath),
        ))
      )
        return null
      const decodeProbe = includeDecodeProbe ? await probeAudioDecode(filePath) : null
      if (!isCurrent()) return null
      return { filePath, decodeProbe }
    } catch (error) {
      if (error instanceof DatabaseWriteAdmissionError) throw error
      if (isMissingFileError(error)) await this.dependencies.onFileMissing(trackId, filePath)
      return null
    } finally {
      this.dependencies.files.releaseReadLease(probeLease.leaseId)
    }
  }

  async getAudioUrl(trackId: number): Promise<AudioResource | null> {
    const result = await this.resolveResource(trackId, true)
    return result ? { url: buildAudioTrackUrl(trackId), decodeProbe: result.decodeProbe } : null
  }

  async resolveTrack(trackId: number): Promise<string> {
    const result = await this.resolveResource(trackId, false)
    if (!result) throw new Error('Audio file is unavailable')
    return result.filePath
  }
}
