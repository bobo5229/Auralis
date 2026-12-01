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
    'resumeAfterFailedShutdown',
  ],
  LibraryScanService: [
    'setScanLifecycleHooks',
    'setRootChangeHooks',
    'startScan',
    'shutdown',
    'resumeAfterFailedShutdown',
    'isScanActive',
  ],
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
    'resumeAfterFailedShutdown',
  ],
  LibraryService: ['dispose', 'getTracks', 'resumeAfterFailedShutdown'],
  NativePlaybackService: [
    'getSpectrumSource',
    'command',
    'dispose',
    'shutdown',
    'resumeAfterFailedShutdown',
  ],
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
  sender.send.mockImplementation((channel: string, payload: { attempt: number }) => {
    if (channel === ipcChannels.app.prepareShutdown) {
      fixture.history.push('renderer.prepare')
      invoke(ipcChannels.app.shutdownReady, { ...payload, ok: true })
    }
  })
  return { sender, window, invoke }
}
function createRuntime(
  admission = new DatabaseWriteAdmission(),
  onFileMissing = vi.fn(async () => {}),
) {
  return createMainRuntime(
    { name: 'isolated.sqlite' } as Database.Database,
    'isolated-artwork',
    {} as Parameters<typeof createMainRuntime>[2],
    admission,
    onFileMissing,
  )
}
async function start(admission = new DatabaseWriteAdmission()) {
  const runtime = createRuntime(admission)
  runtime.startRecovery()
  await runtime.libraryReady
  return runtime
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
  it('serves the first window while disk recovery is pending and holds conflicting file operations', async () => {
    const recovery = deferred()
    fixture.recovery.mockReturnValueOnce(recovery.promise)
    const onMissing = vi.fn(async () => {})
    const runtime = createRuntime(new DatabaseWriteAdmission(), onMissing)
    expect(fixture.recovery).not.toHaveBeenCalled()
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
    runtime.startRecovery()
    const renderer = makeWindow()
    service('LibraryService').getTracks.mockReturnValue(['cached track'])
    expect(renderer.invoke(ipcChannels.app.getInfo)).toMatchObject({ name: 'Auralis' })
    expect(renderer.invoke(ipcChannels.library.getTracks)).toEqual(['cached track'])
    const scan = renderer.invoke(ipcChannels.library.startScan, { rootId: 1 })
    const refresh = renderer.invoke(ipcChannels.metadata.refreshTrack, { trackId: 2 })
    const missing = runtime.confirmFileMissing(2, 'restored.flac')
    const pendingFileRecovery = runtime.pendingFileRecovery()
    expect(pendingFileRecovery).toBeInstanceOf(Promise)
    expect(fixture.argumentsByService.PlaybackResourceService[0]).toMatchObject({
      onFileMissing: runtime.confirmFileMissing,
      pendingFileRecovery: runtime.pendingFileRecovery,
    })
    await Promise.resolve()
    expect(service('MetadataWatchService').start).not.toHaveBeenCalled()
    expect(service('LibraryScanService').startScan).not.toHaveBeenCalled()
    expect(service('MetadataRefreshService').refreshTrack).not.toHaveBeenCalled()
    expect(onMissing).not.toHaveBeenCalled()
    recovery.resolve()
    await Promise.all([scan, refresh, missing])
    await expect(pendingFileRecovery).resolves.toBe(true)
    expect(runtime.pendingFileRecovery()).toBeUndefined()
    expect(service('LibraryScanService').startScan).toHaveBeenCalledWith(1)
    expect(service('MetadataRefreshService').refreshTrack).toHaveBeenCalledWith(2)
    expect(onMissing).toHaveBeenCalledOnce()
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

  it('reports a recovery failure without starting disk writers', async () => {
    fixture.recovery.mockRejectedValueOnce(new Error('recovery failed'))
    await expect(start()).rejects.toThrow('recovery failed')
    expect(service('MetadataWatchService').start).not.toHaveBeenCalled()
  })

  it('drains an in-flight restore on quit without starting deferred work', async () => {
    const recovery = deferred()
    const aborted = deferred()
    fixture.recovery.mockImplementationOnce((...args: unknown[]) => {
      ;(args[3] as AbortSignal).addEventListener('abort', () => aborted.resolve(), { once: true })
      return recovery.promise
    })
    const runtime = createRuntime()
    const renderer = makeWindow()
    runtime.startRecovery()
    await Promise.resolve()
    const scan = renderer.invoke(ipcChannels.library.startScan, { rootId: 1 })
    let closed = false
    const closing = runtime.shutdown().then(() => {
      closed = true
    })
    await aborted.promise
    expect(closed).toBe(false)
    recovery.resolve()
    await expect(scan).rejects.toThrow('shutting down')
    await closing
    expect(service('LibraryScanService').startScan).not.toHaveBeenCalled()
    expect(service('MetadataWatchService').start).not.toHaveBeenCalled()
  })

  it('retries interrupted startup recovery before opening file writes after a later shutdown failure', async () => {
    fixture.recovery.mockImplementationOnce(
      (...args: unknown[]) =>
        new Promise<void>((resolve) => {
          const signal = args[3] as AbortSignal
          signal.addEventListener('abort', () => resolve(), { once: true })
        }),
    )
    const restarted = deferred()
    fixture.recovery.mockReturnValueOnce(restarted.promise)
    const runtime = createRuntime()
    const renderer = makeWindow()
    runtime.startRecovery()
    await Promise.resolve()
    service('LibraryService').dispose.mockRejectedValueOnce(new Error('catalog busy'))
    await expect(runtime.shutdown()).rejects.toThrow('catalog busy')
    const scan = renderer.invoke(ipcChannels.library.startScan, { rootId: 1 })
    expect(fixture.recovery).toHaveBeenCalledTimes(2)
    expect(service('MetadataWatchService').start).not.toHaveBeenCalled()
    expect(service('LibraryScanService').startScan).not.toHaveBeenCalled()
    restarted.resolve()
    await scan
    expect(service('LibraryScanService').startScan).toHaveBeenCalledOnce()
    expect(service('MetadataWatchService').start).toHaveBeenCalledOnce()
    await runtime.shutdown()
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

  it('keeps renderer-owned leases until storage closes after in-flight IPC', async () => {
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
    await vi.waitFor(() => expect(service('LibraryScanService').shutdown).toHaveBeenCalled())
    expect(options.coordinator.isReadLeaseForTrack(lease.leaseId, 4, path)).toBe(true)
    expect(service('LibraryService').dispose).not.toHaveBeenCalled()
    read.resolve()
    await pending
    await stopping
    runtime.finishShutdown()
    expect(options.coordinator.isReadLeaseForTrack(lease.leaseId, 4, path)).toBe(false)
  })

  it('waits for producers and pending IPC before disposing services and closing admission', async () => {
    const admission = new DatabaseWriteAdmission()
    const stopAccepting = vi.spyOn(admission, 'stopAccepting')
    const runtime = await start(admission)
    const renderer = makeWindow()
    const producer = deferred()
    const read = deferred<string[]>()
    service('MetadataWatchService').pauseFlush.mockReturnValueOnce(producer.promise)
    service('LibraryService').getTracks.mockReturnValueOnce(read.promise)
    const pendingRead = renderer.invoke(ipcChannels.library.getTracks)
    const stopping = runtime.shutdown()
    expect(renderer.sender.send).toHaveBeenCalledWith(ipcChannels.app.prepareShutdown, {
      attempt: 1,
    })
    await vi.waitFor(() => expect(service('MetadataWatchService').pauseFlush).toHaveBeenCalled())
    expect(service('LibraryService').dispose).not.toHaveBeenCalled()
    producer.resolve()
    await vi.waitFor(() => expect(service('LibraryScanService').shutdown).toHaveBeenCalled())
    expect(service('LibraryService').dispose).not.toHaveBeenCalled()
    expect(stopAccepting).not.toHaveBeenCalled()
    read.resolve(['complete'])
    await expect(pendingRead).resolves.toEqual(['complete'])
    await stopping
    expect(service('NativePlaybackService').shutdown).toHaveBeenCalledOnce()
    expect(service('PlaybackSpectrumService').dispose).toHaveBeenCalledOnce()
    expect(stopAccepting).toHaveBeenCalledOnce()
    expect(() => renderer.invoke(ipcChannels.app.getInfo)).toThrow('shutting down')
    await expect(admission.runWrite(() => {})).rejects.toMatchObject({ reason: 'closed' })
  })

  it('keeps IPC available when a producer fails and allows shutdown retry', async () => {
    const runtime = await start()
    const renderer = makeWindow()
    service('MetadataWatchService').pauseFlush.mockRejectedValueOnce(new Error('writer busy'))
    await expect(runtime.shutdown()).rejects.toThrow('Unable to stop library writers')
    expect(renderer.sender.send).toHaveBeenCalledWith(ipcChannels.app.shutdownCancelled, {
      attempt: 1,
    })
    expect(service('NativePlaybackService').shutdown).not.toHaveBeenCalled()
    expect(renderer.invoke(ipcChannels.app.getInfo)).toMatchObject({ name: 'Auralis' })
    await renderer.invoke(ipcChannels.library.startScan, { rootId: 1 })
    expect(service('LibraryScanService').startScan).toHaveBeenCalledWith(1)
    await runtime.shutdown()
    expect(service('MetadataWatchService').pauseFlush).toHaveBeenCalledTimes(2)
  })

  it('does not dispose services after a renderer refuses to drain and retries the barrier', async () => {
    const runtime = await start()
    const renderer = makeWindow()
    renderer.sender.send.mockImplementationOnce((_channel, payload) =>
      renderer.invoke(ipcChannels.app.shutdownReady, { ...payload, ok: false }),
    )
    await expect(runtime.shutdown()).rejects.toThrow('Renderer did not finish shutdown')
    expect(service('MetadataWatchService').stop).not.toHaveBeenCalled()
    expect(service('LibraryScanService').shutdown).not.toHaveBeenCalled()
    expect(service('LibraryService').dispose).not.toHaveBeenCalled()
    expect(renderer.invoke(ipcChannels.app.getInfo)).toMatchObject({ name: 'Auralis' })
    await renderer.invoke(ipcChannels.library.startScan, { rootId: 1 })
    expect(service('LibraryScanService').startScan).toHaveBeenCalledWith(1)
    await runtime.shutdown()
    expect(renderer.sender.send).toHaveBeenCalledWith(ipcChannels.app.prepareShutdown, {
      attempt: 2,
    })
  })

  it.each(['catalog', 'spectrum', 'native'] as const)(
    'restores IPC, retains renderer leases and drains new playback after a %s disposal failure',
    async (stage) => {
      const admission = new DatabaseWriteAdmission()
      const stopAccepting = vi.spyOn(admission, 'stopAccepting')
      const runtime = await start(admission)
      const renderer = makeWindow()
      const disposals = {
        catalog: service('LibraryService').dispose,
        spectrum: service('PlaybackSpectrumService').dispose,
        native: service('NativePlaybackService').shutdown,
      }
      disposals[stage].mockRejectedValueOnce(new Error(stage))
      const lease = (await renderer.invoke(ipcChannels.playback.acquireReadLease, {
        trackId: 4,
      })) as { leaseId: string }
      const { coordinator } = fixture.argumentsByService.NativePlaybackService[0] as {
        coordinator: { isReadLeaseForTrack(id: string, trackId: number, path: string): boolean }
      }
      await expect(runtime.shutdown()).rejects.toThrow(stage)
      expect(stopAccepting).not.toHaveBeenCalled()
      expect(renderer.invoke(ipcChannels.app.getInfo)).toMatchObject({ name: 'Auralis' })
      expect(coordinator.isReadLeaseForTrack(lease.leaseId, 4, 'D:/isolated-music/song.flac')).toBe(
        true,
      )
      if (stage !== 'native') expect(disposals.native).not.toHaveBeenCalled()
      renderer.invoke(ipcChannels.playback.releaseReadLease, lease)
      const writer = await admission.acquireExclusive()
      writer.release()
      await renderer.invoke(ipcChannels.library.startScan, { rootId: 1 })
      expect(service('LibraryScanService').startScan).toHaveBeenCalledWith(1)
      expect(renderer.sender.send).toHaveBeenCalledWith(ipcChannels.app.shutdownCancelled, {
        attempt: 1,
      })
      await runtime.shutdown()
      expect(renderer.sender.send).toHaveBeenCalledWith(ipcChannels.app.prepareShutdown, {
        attempt: 2,
      })
      expect(stopAccepting).toHaveBeenCalledOnce()
    },
  )
})
