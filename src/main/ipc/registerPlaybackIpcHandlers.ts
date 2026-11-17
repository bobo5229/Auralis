import { existsSync } from 'node:fs'
import { ipcChannels } from '@shared/ipc/channels'
import type { NativePlaybackService } from '@main/features/audio/nativePlaybackService'
import type { PlaybackSpectrumService } from '@main/features/audio/playbackSpectrumService'
import type { RendererReadLeaseOwner } from '@main/features/audio/rendererReadLeaseOwner'
import type { IpcHandlerRegistrar } from './validatedIpcRegistrar'

interface PlaybackIpcDependencies {
  spectrum: Pick<PlaybackSpectrumService, 'subscribe' | 'dispose'>
  nativePlayback: Pick<NativePlaybackService, 'getSpectrumSource' | 'command' | 'dispose'>
  rendererLeaseOwners: Pick<RendererReadLeaseOwner, 'acquire' | 'release'>
  mpvPath: string
  getFilePathById(trackId: number): string | null
}

export function registerPlaybackIpcHandlers(
  registrar: IpcHandlerRegistrar,
  dependencies: PlaybackIpcDependencies,
): void {
  const { spectrum, nativePlayback, rendererLeaseOwners, mpvPath, getFilePathById } = dependencies
  const spectrumOwners = new WeakSet<Electron.WebContents>()
  registrar.handle(ipcChannels.playback.spectrumSubscribe, (event, request) => {
    if (!spectrumOwners.has(event.sender)) {
      spectrumOwners.add(event.sender)
      event.sender.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
        if (isMainFrame && !isInPlace) void spectrum.dispose()
      })
      event.sender.once('destroyed', () => {
        void spectrum.dispose()
      })
      event.sender.on('render-process-gone', () => {
        void spectrum.dispose()
      })
    }
    return spectrum.subscribe(request, nativePlayback.getSpectrumSource())
  })
  const nativeOwners = new WeakSet<Electron.WebContents>()
  registrar.handle(ipcChannels.playback.nativeAvailability, () => {
    const available = existsSync(mpvPath)
    return { available, ...(!available ? { reason: 'mpv runtime is not installed' } : {}) }
  })
  registrar.handle(ipcChannels.playback.nativeCommand, (event, request) => {
    if (!nativeOwners.has(event.sender)) {
      nativeOwners.add(event.sender)
      event.sender.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
        if (isMainFrame && !isInPlace) nativePlayback.dispose()
      })
      event.sender.once('destroyed', () => nativePlayback.dispose())
      event.sender.on('render-process-gone', () => nativePlayback.dispose())
    }
    return nativePlayback.command(request)
  })

  registrar.handle(ipcChannels.playback.acquireReadLease, async (event, payload) => {
    const filePath = getFilePathById(payload.trackId)
    if (!filePath) throw new Error(`Audio file not found for track ${payload.trackId}`)
    return rendererLeaseOwners.acquire(event.sender, filePath)
  })
  registrar.handle(ipcChannels.playback.releaseReadLease, (event, payload) => {
    rendererLeaseOwners.release(event.sender, payload.leaseId)
    return { ok: true }
  })
}
