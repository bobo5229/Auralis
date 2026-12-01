import type { AlbumShuffleContext, PlaybackTrack } from '../types'
import type { PlaybackAudioCallbacks, PlaybackAudioRuntime } from '../audio/playbackAudioRuntime'
import { auralis } from '@renderer/shared/ipc/client'
import { rendererDiagnostics } from '@renderer/shared/diagnostics/rendererDiagnostics'
import { createNativePlaybackRuntime } from '../audio/nativePlaybackRuntime'

export interface PlaybackStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export interface PlaybackDiagnosticsLogger {
  warn(event: { scope: string; message: string; cause?: unknown }): void
  error(event: {
    scope: string
    message: string
    context?: Record<string, unknown>
    cause?: unknown
  }): void
}

export interface PlaybackDependencies {
  onPrepareShutdown?: (callback: () => Promise<void>, resume: () => void) => () => void
  getPlaybackTracks?: (trackIds: number[]) => Promise<PlaybackTrack[]>
  getRandomTrack(excludeTrackId?: number): Promise<PlaybackTrack | null | undefined>
  getAlbumTracks(albumKey: {
    albumArtist: string
    album: string
  }): Promise<AlbumShuffleContext | null | undefined>
  getRandomAlbumTracks(excludeAlbumKey?: {
    albumArtist: string
    album: string
  }): Promise<AlbumShuffleContext | null | undefined>
  onLibraryChanged(
    callback: (event: { reason: string; trackIds: number[]; filePaths: string[] }) => void,
  ): () => void
  recordEffectivePlay(payload: {
    trackId: number
    sessionId: string
    playedAtIso: string
  }): Promise<{ ok: boolean }>
  storage: PlaybackStorage
  diagnostics: PlaybackDiagnosticsLogger
  createAudioRuntime: (callbacks: PlaybackAudioCallbacks) => PlaybackAudioRuntime
}

export function createBrowserPlaybackDependencies(): PlaybackDependencies {
  return {
    onPrepareShutdown: (callback, resume) => {
      let activeAttempt = 0
      let previous = Promise.resolve()
      const prepare = auralis.app.onPrepareShutdown(({ attempt }) => {
        activeAttempt = attempt
        const drain = previous.then(callback)
        previous = drain.catch(() => {})
        void drain
          .then(
            () => auralis.app.shutdownReady({ attempt, ok: true }),
            () => auralis.app.shutdownReady({ attempt, ok: false }),
          )
          .catch((cause) =>
            rendererDiagnostics.warn({
              scope: 'playback.shutdown',
              message: 'Unable to acknowledge shutdown',
              cause,
            }),
          )
      })
      const cancel = auralis.app.onShutdownCancelled(({ attempt }) => {
        if (attempt === activeAttempt) previous = previous.then(resume)
      })
      return () => {
        prepare()
        cancel()
      }
    },
    getPlaybackTracks: (trackIds) => auralis.playback.getTracks(trackIds),
    createAudioRuntime: (callbacks) =>
      createNativePlaybackRuntime(callbacks, auralis.playback, (cause) =>
        rendererDiagnostics.warn({
          scope: 'playback.native',
          message: 'Native playback warning',
          cause,
        }),
      ),
    getRandomTrack: (excludeTrackId) =>
      auralis.playback.getRandomTrack(excludeTrackId) as Promise<PlaybackTrack | null | undefined>,
    getAlbumTracks: (albumKey) =>
      auralis.playback.getAlbumTracks(albumKey) as Promise<AlbumShuffleContext | null | undefined>,
    getRandomAlbumTracks: (excludeAlbumKey) =>
      auralis.playback.getRandomAlbumTracks(excludeAlbumKey) as Promise<
        AlbumShuffleContext | null | undefined
      >,
    onLibraryChanged: (callback) => auralis.library.onChanged(callback),
    recordEffectivePlay: (payload) => auralis.playback.recordEffectivePlay(payload),
    storage: {
      getItem: (key) => localStorage.getItem(key),
      setItem: (key, value) => localStorage.setItem(key, value),
    },
    diagnostics: {
      warn: (event) => rendererDiagnostics.warn(event),
      error: (event) => rendererDiagnostics.error(event),
    },
  }
}
