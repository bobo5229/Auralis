import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import type Database from 'better-sqlite3'
import { ipcChannels } from '@shared/ipc/channels'
import type { SpectrumSubscription } from '@shared/types/playbackSpectrum'
import { domainIpcPayloadPolicies } from '@main/ipc/ipcPayloadValidation'
import { DatabaseWriteAdmission } from '@main/database/databaseWriteAdmission'
import { registerMainWindow } from './mainWindowRegistry'
import { createMainRuntime } from './createMainRuntime'

const fixture = vi.hoisted(() => {
  const services: Record<string, Record<string, Mock>> = {}
  const argumentsByService: Record<string, unknown[]> = {}
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>()
  const windows: BrowserWindow[] = []
  const history: string[] = []
  return {
    services,
    argumentsByService,
    handlers,
    windows,
    history,
    recovery: vi.fn(async () => {}),
    construct: (name: string) =>
      vi.fn(function (...args: unknown[]) {
        argumentsByService[name] = args
        return services[name] ?? {}
      }),
  }
})
vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => 'D:/isolated-auralis', getVersion: () => 'test' },
  BrowserWindow: {
    getAllWindows: () => fixture.windows,
    fromWebContents: (sender: unknown) =>
      fixture.windows.find((w) => w.webContents === sender) ?? null,
  },
  ipcMain: {
    handle: (
      channel: string,
      listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown,
    ) => {
      if (fixture.handlers.has(channel)) throw new Error(`Duplicate channel ${channel}`)
      fixture.handlers.set(channel, listener)
    },
  },
  dialog: {},
  shell: {},
}))
vi.mock('@main/logging/logger', () => ({ logger: { warn: vi.fn(), debug: vi.fn() } }))
vi.mock('@main/database/connection', () => ({ getDatabasePath: () => 'isolated.sqlite' }))
vi.mock('@main/database/databaseBackupService', () => ({
  exportDatabaseBackup: vi.fn(),
  stageDatabaseRestore: vi.fn(),
}))
vi.mock('@main/logging/diagnosticExport', () => ({ exportDiagnostics: vi.fn() }))
vi.mock('@main/features/metadata/tagWriteRecovery', () => ({
  runTagWriteRecovery: fixture.recovery,
  resolveTagRecoveryTrackIds: (path: string, lookup: (path: string) => number[]) => lookup(path),
}))
vi.mock('@main/features/libraryCatalog/libraryCatalogWorkerHost', () => ({
  LibraryCatalogWorkerHost: fixture.construct('LibraryCatalogWorkerHost'),
}))
vi.mock('@main/repositories/badgeAchievementRepository', () => ({
  BadgeAchievementRepository: fixture.construct('BadgeAchievementRepository'),
}))
vi.mock('@main/features/artwork/artworkCacheGarbageCollector', () => ({
  ArtworkCacheGarbageCollector: fixture.construct('ArtworkCacheGarbageCollector'),
}))
vi.mock('@main/features/artwork/artworkCacheMaintenanceService', () => ({
  ArtworkCacheMaintenanceService: fixture.construct('ArtworkCacheMaintenanceService'),
}))
vi.mock('@main/features/artwork/artworkCacheMigrationService', () => ({
  ArtworkCacheMigrationService: fixture.construct('ArtworkCacheMigrationService'),
}))
vi.mock('@main/features/audio/nativePlaybackService', () => ({
  NativePlaybackService: fixture.construct('NativePlaybackService'),
}))
vi.mock('@main/features/audio/playbackSpectrumService', () => ({
  PlaybackSpectrumService: fixture.construct('PlaybackSpectrumService'),
}))
vi.mock('@main/features/libraryScan/libraryIncrementalImportService', () => ({
  LibraryIncrementalImportService: fixture.construct('LibraryIncrementalImportService'),
}))
vi.mock('@main/features/libraryScan/libraryScanService', () => ({
  LibraryScanService: fixture.construct('LibraryScanService'),
}))
vi.mock('@main/features/libraryScan/libraryScanSettlementHost', () => ({
  LibraryScanSettlementHost: fixture.construct('LibraryScanSettlementHost'),
}))
vi.mock('@main/features/metadata/metadataRefreshService', () => ({
  MetadataRefreshService: fixture.construct('MetadataRefreshService'),
}))
vi.mock('@main/features/metadata/metadataWatchService', () => ({
  MetadataWatchService: fixture.construct('MetadataWatchService'),
}))
vi.mock('@main/repositories/libraryRepository', () => ({
  LibraryRepository: fixture.construct('LibraryRepository'),
}))
vi.mock('@main/repositories/libraryRootRepository', () => ({
  LibraryRootRepository: fixture.construct('LibraryRootRepository'),
}))
vi.mock('@main/repositories/metadataRefreshRepository', () => ({
  MetadataRefreshRepository: fixture.construct('MetadataRefreshRepository'),
}))
vi.mock('@main/repositories/playlistRepository', () => ({
  PlaylistRepository: fixture.construct('PlaylistRepository'),
}))
vi.mock('@main/repositories/playStatsRepository', () => ({
  PlayStatsRepository: fixture.construct('PlayStatsRepository'),
}))
vi.mock('@main/repositories/smartPlaylistRepository', () => ({
  SmartPlaylistRepository: fixture.construct('SmartPlaylistRepository'),
}))
vi.mock('@main/repositories/trackRepository', () => ({
  TrackRepository: fixture.construct('TrackRepository'),
}))
vi.mock('@main/services/libraryService', () => ({
  LibraryService: fixture.construct('LibraryService'),
}))
vi.mock('@main/services/playbackResourceService', () => ({
  PlaybackResourceService: fixture.construct('PlaybackResourceService'),
}))
vi.mock('@main/services/playlistService', () => ({
  PlaylistService: fixture.construct('PlaylistService'),
}))
vi.mock('@main/services/playStatsService', () => ({
  PlayStatsService: fixture.construct('PlayStatsService'),
}))
vi.mock('@main/services/smartPlaylistService', () => ({
  SmartPlaylistService: fixture.construct('SmartPlaylistService'),
}))

const methods = {
  LibraryRootRepository: ['list'],
  TrackRepository: ['getFilePathById', 'isLiveAlbum'],
  MetadataRefreshRepository: ['queueLegacyMetadataRecovery', 'listPendingTagRecoveryPaths'],
  ArtworkCacheMaintenanceService: [
    'scheduleStartupMaintenance',
    'runAfterScanGarbageCollection',
    'shutdown',
  ],
  LibraryScanService: ['setScanLifecycleHooks', 'setRootChangeHooks', 'shutdown'],
  MetadataWatchService: [
    'start',
    'enqueueRestoredPaths',
    'pauseFlush',
    'resumeFlush',
    'syncRoots',
    'stop',
  ],
  MetadataRefreshService: [
    'startLegacyLyricsRecovery',
    'pauseLegacyLyricsRecovery',
    'resumeLegacyLyricsRecovery',
    'shutdown',
    'refreshTrack',
  ],
  LibraryService: ['dispose', 'getTracks'],
  NativePlaybackService: ['getSpectrumSource', 'command', 'dispose'],
  PlaybackSpectrumService: ['subscribe', 'syncNative', 'dispose'],
  PlaybackResourceService: ['resolveTrack', 'getAudioUrl'],
  PlaylistService: ['create'],
}
const service = (name: keyof typeof methods) => fixture.services[name]
function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
function makeWindow(id = 1, registered = true) {
  const sender = Object.assign(new EventEmitter(), {
    id,
    mainFrame: {},
    isDestroyed: vi.fn(() => false),
    getURL: vi.fn(() => 'http://localhost:5173/'),
    send: vi.fn(),
  })
  const window = Object.assign(new EventEmitter(), {
    webContents: sender,
    isDestroyed: vi.fn(() => false),
  }) as unknown as BrowserWindow
  fixture.windows.push(window)
  if (registered) registerMainWindow(window)
  const invoke = (channel: string, ...args: unknown[]) => {
    const listener = fixture.handlers.get(channel)
    if (!listener) throw new Error(`Missing channel ${channel}`)
    return listener(
      { sender, senderFrame: sender.mainFrame } as unknown as IpcMainInvokeEvent,
      ...args,
    )
  }
  sender.send.mockImplementation((channel: string) => {
    if (channel === ipcChannels.app.prepareShutdown) {
      fixture.history.push('renderer.prepare')
      invoke(ipcChannels.app.shutdownReady, { ok: true })
    }
  })
  return { sender, window, invoke }
}
function start(admission = new DatabaseWriteAdmission()) {
  return createMainRuntime(
    { name: 'isolated.sqlite' } as Database.Database,
    'isolated-artwork',
    {} as Parameters<typeof createMainRuntime>[2],
    admission,
    vi.fn(async () => {}),
  )
}
beforeEach(() => {
  vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:5173/')
  fixture.handlers.clear()
  fixture.windows.length = 0
  fixture.history.length = 0
  fixture.recovery.mockReset().mockResolvedValue(undefined)
  for (const [name, names] of Object.entries(methods)) {
    fixture.services[name] = Object.fromEntries(
      names.map((method) => [
        method,
        vi.fn(() => {
          fixture.history.push(`${name}.${method}`)
          return undefined
        }),
      ]),
    )
  }
  service('LibraryRootRepository').list.mockReturnValue([{ path: 'D:/isolated-music' }])
  service('MetadataRefreshRepository').listPendingTagRecoveryPaths.mockReturnValue([
    'restored.flac',
  ])
  service('TrackRepository').getFilePathById.mockReturnValue('D:/isolated-music/song.flac')
  service('ArtworkCacheMaintenanceService').runAfterScanGarbageCollection.mockResolvedValue(
    undefined,
  )
  service('NativePlaybackService').getSpectrumSource.mockReturnValue(null)
  service('NativePlaybackService').command.mockResolvedValue({ accepted: true })
  service('PlaybackSpectrumService').subscribe.mockResolvedValue({ accepted: true })
  service('PlaylistService').create.mockReturnValue({ id: 7, name: 'New' })
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('main runtime and IPC integration', () => {
  it('waits for recovery before starting writers and exposes every invoke channel once', async () => {
    const recovery = deferred()
    fixture.recovery.mockReturnValueOnce(recovery.promise)
    const pending = start()
    expect(fixture.handlers.size).toBe(0)
    expect(service('MetadataWatchService').start).not.toHaveBeenCalled()
    recovery.resolve()
    const runtime = await pending
    expect([...fixture.handlers.keys()].sort()).toEqual(
      Object.keys(domainIpcPayloadPolicies).sort(),
    )
    expect([...fixture.handlers.keys()].slice(0, 6)).toEqual([
      ipcChannels.app.shutdownReady,
      ipcChannels.playback.spectrumSubscribe,
      ipcChannels.playback.nativeAvailability,
      ipcChannels.playback.nativeCommand,
      ipcChannels.playback.acquireReadLease,
      ipcChannels.playback.releaseReadLease,
    ])
    expect(service('MetadataWatchService').enqueueRestoredPaths).toHaveBeenCalledWith([
      'restored.flac',
    ])
    expect(
      fixture.history.indexOf('MetadataRefreshRepository.queueLegacyMetadataRecovery'),
    ).toBeLessThan(fixture.history.indexOf('MetadataWatchService.start'))
    expect(fixture.history.indexOf('MetadataWatchService.enqueueRestoredPaths')).toBeLessThan(
      fixture.history.indexOf('MetadataRefreshService.startLegacyLyricsRecovery'),
    )
    await runtime.shutdown()
  })

  it('does not start services or register IPC after recovery fails', async () => {
    fixture.recovery.mockRejectedValueOnce(new Error('recovery failed'))
    await expect(start()).rejects.toThrow('recovery failed')
    expect(fixture.handlers.size).toBe(0)
    expect(service('MetadataWatchService').start).not.toHaveBeenCalled()
  })

  it('preserves scan and root-change pause/resume ordering and defers cache collection', async () => {
    const runtime = await start()
    type Hooks = { onStart(): Promise<void>; onEnd(): void }
    const scan = service('LibraryScanService').setScanLifecycleHooks.mock.calls[0][0] as Hooks
    const roots = service('LibraryScanService').setRootChangeHooks.mock.calls[0][0] as Hooks
    const pause = deferred()
    service('MetadataWatchService').pauseFlush.mockReturnValueOnce(pause.promise)
    let paused = false
    const pending = scan.onStart().then(() => {
      paused = true
    })
    await Promise.resolve()
    expect(paused).toBe(false)
    expect(service('MetadataRefreshService').pauseLegacyLyricsRecovery).toHaveBeenCalledOnce()
    pause.resolve()
    await pending
    fixture.history.length = 0
    scan.onEnd()
    expect(fixture.history).toEqual([
      'MetadataWatchService.resumeFlush',
      'MetadataRefreshService.resumeLegacyLyricsRecovery',
    ])
    await Promise.resolve()
    expect(
      service('ArtworkCacheMaintenanceService').runAfterScanGarbageCollection,
    ).toHaveBeenCalledOnce()
    await roots.onStart()
    fixture.history.length = 0
    roots.onEnd()
    expect(fixture.history).toEqual([
      'MetadataWatchService.syncRoots',
      'MetadataWatchService.resumeFlush',
      'MetadataRefreshService.resumeLegacyLyricsRecovery',
    ])
    await runtime.shutdown()
  })

  it('keeps sender, frame, URL and payload validation ahead of playback side effects', async () => {
    const runtime = await start()
    const trusted = makeWindow()
    const stranger = makeWindow(2, false)
    const channel = ipcChannels.playback.nativeCommand
    const command = { action: 'stop', session: 1 }
    expect(() => stranger.invoke(channel, command)).toThrow('untrusted sender')
    const listener = fixture.handlers.get(channel)!
    expect(() =>
      listener(
        { sender: trusted.sender, senderFrame: {} } as unknown as IpcMainInvokeEvent,
        command,
      ),
    ).toThrow('untrusted sender')
    trusted.sender.getURL.mockReturnValueOnce('https://untrusted.invalid/')
    expect(() => trusted.invoke(channel, command)).toThrow('untrusted sender')
    expect(() => trusted.invoke(channel, { action: 'stop', session: -1 })).toThrow()
    expect(service('NativePlaybackService').command).not.toHaveBeenCalled()
    expect(trusted.sender.listenerCount('destroyed')).toBe(0)
    await expect(trusted.invoke(channel, command)).resolves.toEqual({ accepted: true })
    await runtime.shutdown()
    expect(stranger.sender.send).not.toHaveBeenCalled()
  })

  it('keeps mutating IPC behind write admission', async () => {
    const admission = new DatabaseWriteAdmission()
    const runtime = await start(admission)
    const renderer = makeWindow()
    const exclusive = await admission.acquireExclusive()
    const created = renderer.invoke(ipcChannels.playlists.create)
    expect(service('PlaylistService').create).not.toHaveBeenCalled()
    exclusive.release()
    await expect(created).resolves.toEqual({ id: 7, name: 'New' })
    await runtime.shutdown()
  })

  it.each(['navigation', 'destroyed', 'render-process-gone'])(
    'releases only subscribed playback services on renderer %s, with one listener per service',
    async (event) => {
      const runtime = await start()
      const renderer = makeWindow()
      const command = { action: 'stop', session: 1 }
      await renderer.invoke(ipcChannels.playback.nativeCommand, command)
      await renderer.invoke(ipcChannels.playback.nativeCommand, command)
      expect(renderer.sender.listenerCount('destroyed')).toBe(1)
      renderer.sender.emit('did-start-navigation', {}, '', true, true)
      renderer.sender.emit('did-start-navigation', {}, '', false, false)
      expect(service('NativePlaybackService').dispose).not.toHaveBeenCalled()
      expect(service('PlaybackSpectrumService').dispose).not.toHaveBeenCalled()
      if (event === 'navigation') renderer.sender.emit('did-start-navigation', {}, '', false, true)
      else renderer.sender.emit(event)
      expect(service('NativePlaybackService').dispose).toHaveBeenCalledOnce()
      expect(service('PlaybackSpectrumService').dispose).not.toHaveBeenCalled()
      const spectrum: SpectrumSubscription = {
        subscriptionId: 1,
        revision: 1,
        enabled: false,
        trackId: null,
        currentTime: 0,
        isPlaying: false,
      }
      await renderer.invoke(ipcChannels.playback.spectrumSubscribe, spectrum)
      await renderer.invoke(ipcChannels.playback.spectrumSubscribe, { ...spectrum, revision: 2 })
      expect(renderer.sender.listenerCount('render-process-gone')).toBe(2)
      renderer.sender.emit('render-process-gone')
      expect(service('PlaybackSpectrumService').dispose).toHaveBeenCalledOnce()
      await runtime.shutdown()
    },
  )

  it('shares the native source with spectrum subscriptions and forwards native events before syncing', async () => {
    const runtime = await start()
    const renderer = makeWindow()
    const source = {
      trackId: 4,
      path: 'track.flac',
      currentTime: 20,
      isPlaying: true,
      timelineOffset: 0,
    }
    service('NativePlaybackService').getSpectrumSource.mockReturnValue(source)
    const request: SpectrumSubscription = {
      subscriptionId: 1,
      revision: 1,
      enabled: true,
      trackId: 4,
      currentTime: 20,
      isPlaying: true,
    }
    await renderer.invoke(ipcChannels.playback.spectrumSubscribe, request)
    expect(service('PlaybackSpectrumService').subscribe).toHaveBeenCalledWith(request, source)
    const options = fixture.argumentsByService.NativePlaybackService[0] as {
      emit(event: unknown): void
    }
    const event = { kind: 'state', session: 1 }
    service('PlaybackSpectrumService').syncNative.mockImplementation(() => {
      expect(renderer.sender.send).toHaveBeenCalledWith(ipcChannels.playback.nativeEvent, event)
    })
    options.emit(event)
    expect(service('PlaybackSpectrumService').syncNative).toHaveBeenCalledWith(source)
    await runtime.shutdown()
  })

  it('keeps read leases owned by their renderer and releases them before waiting for IPC', async () => {
    const admission = new DatabaseWriteAdmission()
    const runtime = await start(admission)
    const renderer = makeWindow()
    const other = makeWindow(2)
    const options = fixture.argumentsByService.NativePlaybackService[0] as {
      coordinator: {
        isReadLeaseForTrack(id: string, trackId: number, path: string): boolean
      }
    }
    const path = 'D:/isolated-music/song.flac'
    const lease = (await renderer.invoke(ipcChannels.playback.acquireReadLease, {
      trackId: 4,
    })) as { leaseId: string }
    expect(options.coordinator.isReadLeaseForTrack(lease.leaseId, 4, path)).toBe(true)
    other.invoke(ipcChannels.playback.releaseReadLease, lease)
    expect(options.coordinator.isReadLeaseForTrack(lease.leaseId, 4, path)).toBe(true)
    const read = deferred()
    service('LibraryService').getTracks.mockReturnValueOnce(read.promise)
    const pending = renderer.invoke(ipcChannels.library.getTracks)
    const stopping = runtime.shutdown()
    await vi.waitFor(() =>
      expect(options.coordinator.isReadLeaseForTrack(lease.leaseId, 4, path)).toBe(false),
    )
    expect(service('LibraryService').dispose).not.toHaveBeenCalled()
    read.resolve()
    await pending
    await stopping
  })

  it('waits for producers and pending IPC before disposing services and closing admission', async () => {
    const admission = new DatabaseWriteAdmission()
    const stopAccepting = vi.spyOn(admission, 'stopAccepting')
    const runtime = await start(admission)
    const renderer = makeWindow()
    const producer = deferred()
    const read = deferred<string[]>()
    service('MetadataWatchService').stop.mockReturnValueOnce(producer.promise)
    service('LibraryService').getTracks.mockReturnValueOnce(read.promise)
    const pendingRead = renderer.invoke(ipcChannels.library.getTracks)
    const stopping = runtime.shutdown()
    await Promise.resolve()
    expect(renderer.sender.send).not.toHaveBeenCalled()
    producer.resolve()
    await vi.waitFor(() =>
      expect(renderer.sender.send).toHaveBeenCalledWith(ipcChannels.app.prepareShutdown),
    )
    expect(service('LibraryService').dispose).not.toHaveBeenCalled()
    expect(stopAccepting).not.toHaveBeenCalled()
    read.resolve(['complete'])
    await expect(pendingRead).resolves.toEqual(['complete'])
    await stopping
    expect(service('NativePlaybackService').dispose).toHaveBeenCalledOnce()
    expect(service('PlaybackSpectrumService').dispose).toHaveBeenCalledOnce()
    expect(stopAccepting).toHaveBeenCalledOnce()
    expect(() => renderer.invoke(ipcChannels.app.getInfo)).toThrow('shutting down')
    await expect(admission.runWrite(() => {})).rejects.toMatchObject({ reason: 'closed' })
  })

  it('keeps IPC available when a producer fails and allows shutdown retry', async () => {
    const runtime = await start()
    const renderer = makeWindow()
    service('MetadataWatchService').stop.mockRejectedValueOnce(new Error('writer busy'))
    await expect(runtime.shutdown()).rejects.toThrow('Unable to stop library writers')
    expect(renderer.sender.send).not.toHaveBeenCalled()
    expect(service('NativePlaybackService').dispose).not.toHaveBeenCalled()
    expect(renderer.invoke(ipcChannels.app.getInfo)).toMatchObject({ name: 'Auralis' })
    await runtime.shutdown()
    expect(service('MetadataWatchService').stop).toHaveBeenCalledTimes(2)
  })

  it('does not dispose services after a renderer refuses to drain and retries the barrier', async () => {
    const runtime = await start()
    const renderer = makeWindow()
    renderer.sender.send.mockImplementationOnce(() =>
      renderer.invoke(ipcChannels.app.shutdownReady, { ok: false }),
    )
    await expect(runtime.shutdown()).rejects.toThrow('Renderer did not finish shutdown')
    expect(service('LibraryService').dispose).not.toHaveBeenCalled()
    expect(renderer.invoke(ipcChannels.app.getInfo)).toMatchObject({ name: 'Auralis' })
    await runtime.shutdown()
    expect(renderer.sender.send).toHaveBeenCalledTimes(2)
  })

  it('collects disposal failures, leaves admission open and reuses the renderer acknowledgement on retry', async () => {
    const admission = new DatabaseWriteAdmission()
    const stopAccepting = vi.spyOn(admission, 'stopAccepting')
    const runtime = await start(admission)
    const renderer = makeWindow()
    const errors = [new Error('library'), new Error('spectrum'), new Error('native')]
    service('LibraryService').dispose.mockImplementationOnce(() => {
      throw errors[0]
    })
    service('PlaybackSpectrumService').dispose.mockRejectedValueOnce(errors[1])
    service('NativePlaybackService').dispose.mockRejectedValueOnce(errors[2])
    await expect(runtime.shutdown()).rejects.toMatchObject({
      message: 'Service shutdown failed',
      errors,
    })
    expect(stopAccepting).not.toHaveBeenCalled()
    await runtime.shutdown()
    expect(renderer.sender.send).toHaveBeenCalledTimes(1)
    expect(stopAccepting).toHaveBeenCalledOnce()
  })
})
