import { createRendererShutdownBarrier } from '@main/app/rendererShutdown'
import { LibraryCatalogWorkerHost } from '@main/features/libraryCatalog/libraryCatalogWorkerHost'
import { app, BrowserWindow, shell } from 'electron'
import type { PlaylistChangedEvent } from '@shared/types/playlistEvents'
import { ipcChannels } from '@shared/ipc/channels'
import { isRegisteredMainWindow } from '@main/app/mainWindowRegistry'
import type { DatabaseWriteAdmission } from '@main/database/databaseWriteAdmission'
import { ArtworkCacheGarbageCollector } from '@main/features/artwork/artworkCacheGarbageCollector'
import { ArtworkCacheMaintenanceService } from '@main/features/artwork/artworkCacheMaintenanceService'
import { ArtworkCacheMigrationService } from '@main/features/artwork/artworkCacheMigrationService'
import { NativePlaybackService } from '@main/features/audio/nativePlaybackService'
import { PlaybackSpectrumService } from '@main/features/audio/playbackSpectrumService'
import { PlaybackFileCoordinator } from '@main/features/audio/playbackFileCoordinator'
import { RendererReadLeaseOwner } from '@main/features/audio/rendererReadLeaseOwner'
import { resolveAudioRuntimePaths } from '@main/features/audio/audioRuntimePaths'
import { LibraryIncrementalImportService } from '@main/features/libraryScan/libraryIncrementalImportService'
import { selectLibraryDirectory } from '@main/app/selectLibraryDirectory'
import { createLibraryScanEvents } from '@main/ipc/libraryScanEvents'
import { LibraryScanService } from '@main/features/libraryScan/libraryScanService'
import { LibraryScanSettlementHost } from '@main/features/libraryScan/libraryScanSettlementHost'
import { MetadataRefreshService } from '@main/features/metadata/metadataRefreshService'
import { MetadataWatchService } from '@main/features/metadata/metadataWatchService'
import { logger } from '@main/logging/logger'
import { LibraryRepository } from '@main/repositories/libraryRepository'
import { LibraryRootRepository } from '@main/repositories/libraryRootRepository'
import { MetadataRefreshRepository } from '@main/repositories/metadataRefreshRepository'
import { PlaylistRepository } from '@main/repositories/playlistRepository'
import { PlayStatsRepository } from '@main/repositories/playStatsRepository'
import { SmartPlaylistRepository } from '@main/repositories/smartPlaylistRepository'
import { TrackRepository } from '@main/repositories/trackRepository'
import { LibraryService } from '@main/services/libraryService'
import { PlaybackResourceService } from '@main/services/playbackResourceService'
import { PlaylistService } from '@main/services/playlistService'
import { PlayStatsService } from '@main/services/playStatsService'
import { SmartPlaylistService } from '@main/services/smartPlaylistService'
import type Database from 'better-sqlite3'
import type { WindowBehaviorController } from '@main/app/windowBehaviorController'
import { createWriteAdmissionRegistrar } from '@main/ipc/writeAdmissionRegistrar'
import { createRendererEventSender } from '@main/ipc/rendererEvents'
import { createMetadataRefreshEvents } from '@main/ipc/metadataRefreshEvents'
import {
  resolveTagRecoveryTrackIds,
  runTagWriteRecovery,
} from '@main/features/metadata/tagWriteRecovery'
import { stat } from 'node:fs/promises'
import { createMainIpcRegistrar } from '@main/ipc/createMainIpcRegistrar'
import type { IpcHandlerRegistrar } from '@main/ipc/validatedIpcRegistrar'
import type { IpcInvokeChannel } from '@shared/ipc/contracts'
import { registerIpcHandlers } from '@main/ipc/registerIpcHandlers'
import { registerPlaybackIpcHandlers } from '@main/ipc/registerPlaybackIpcHandlers'

export function createMainRuntime(
  db: Database.Database,
  artworkCacheDir: string,
  windowBehavior: WindowBehaviorController,
  writeAdmission: DatabaseWriteAdmission,
  onFileMissing: (trackId: number, filePath: string) => Promise<void>,
) {
  let recoveryController = new AbortController()
  const trackRepository = new TrackRepository(db)
  const libraryRootRepository = new LibraryRootRepository(db)
  const metadataRepository = new MetadataRefreshRepository(db)
  const sendToRenderer = createRendererEventSender(() => BrowserWindow.getAllWindows())
  const audioPaths = resolveAudioRuntimePaths({
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
  })
  const libraryService = new LibraryService(
    new LibraryRepository(db),
    new TrackRepository(db),
    new LibraryCatalogWorkerHost(db.name),
  )
  const scanEvents = createLibraryScanEvents(sendToRenderer)
  const libraryScanService = new LibraryScanService(
    db,
    artworkCacheDir,
    selectLibraryDirectory,
    scanEvents,
    undefined,
    writeAdmission,
    new LibraryScanSettlementHost(db, writeAdmission, scanEvents),
  )
  const playbackFileCoordinator = new PlaybackFileCoordinator({
    getTrackFilePath: (trackId) => trackRepository.getFilePathById(trackId),
  })
  const metadataRefreshService = new MetadataRefreshService(
    metadataRepository,
    artworkCacheDir,
    createMetadataRefreshEvents(sendToRenderer),
    writeAdmission,
  )
  const incrementalImportService = new LibraryIncrementalImportService(
    trackRepository,
    artworkCacheDir,
    scanEvents.changed,
    writeAdmission,
  )

  const notifyLibraryChanged = (data: {
    reason: 'play-stats-updated' | 'play-stats-reset'
    trackIds: number[]
    filePaths: string[]
    playDate?: string
  }) => sendToRenderer(ipcChannels.library.changed, data)
  const playbackResources = new PlaybackResourceService({
    tracks: trackRepository,
    getRootPaths: () => libraryRootRepository.list().map((root) => root.path),
    files: playbackFileCoordinator,
    onFileMissing: confirmFileMissing,
    pendingFileRecovery,
  })
  const getAudioUrl = (trackId: number) => playbackResources.getAudioUrl(trackId)
  const metadataWatchService = new MetadataWatchService(
    libraryRootRepository,
    trackRepository,
    metadataRefreshService,
    incrementalImportService,
    (event) => sendToRenderer(ipcChannels.library.changed, event),
    writeAdmission,
  )

  const artworkMaintenanceService = new ArtworkCacheMaintenanceService(
    new ArtworkCacheMigrationService(db, artworkCacheDir, undefined, writeAdmission),
    new ArtworkCacheGarbageCollector(db, artworkCacheDir, writeAdmission),
    {
      isScanActive: () => libraryScanService.isScanActive(),
      isRefreshActive: () => metadataRefreshService.hasActiveJob(),
      isImportActive: () => incrementalImportService.isImportActive(),
    },
  )
  // Pause watch flush during full scan so concurrent imports are not marked missing.
  libraryScanService.setScanLifecycleHooks({
    onStart: () =>
      Promise.all([
        metadataWatchService.pauseFlush(),
        metadataRefreshService.pauseLegacyLyricsRecovery(),
      ]).then(() => undefined),
    onEnd: () => {
      if (recoveryController.signal.aborted) return
      metadataWatchService.resumeFlush()
      metadataRefreshService.resumeLegacyLyricsRecovery()
      // A full scan re-derives all artwork keys — sweep the cache afterwards
      // (gated internally against any writer still being active).
      // The synchronous end hook returns before scan ownership is released.
      queueMicrotask(() => {
        void artworkMaintenanceService.runAfterScanGarbageCollection().catch((error) => {
          logger.warn({ error }, 'Failed to run after-scan artwork garbage collection')
        })
      })
    },
  })

  libraryScanService.setRootChangeHooks({
    onStart: () =>
      Promise.all([
        metadataWatchService.pauseFlush(),
        metadataRefreshService.pauseLegacyLyricsRecovery(),
      ]).then(() => undefined),
    onEnd: () => {
      if (recoveryController.signal.aborted) return
      metadataWatchService.syncRoots()
      metadataWatchService.resumeFlush()
      metadataRefreshService.resumeLegacyLyricsRecovery()
    },
  })

  const playStatsRepository = new PlayStatsRepository(db)
  const playStatsService = new PlayStatsService(playStatsRepository)
  const playlistRepository = new PlaylistRepository(db)
  const smartPlaylistRepository = new SmartPlaylistRepository(db)
  const publishPlaylistChange = (event: PlaylistChangedEvent) =>
    sendToRenderer(ipcChannels.playlists.changed, event)
  const smartPlaylistService = new SmartPlaylistService(
    smartPlaylistRepository,
    trackRepository,
    publishPlaylistChange,
    () => libraryService.getTracks(),
  )
  const playlistService = new PlaylistService(
    playlistRepository,
    smartPlaylistRepository,
    publishPlaylistChange,
  )

  const getSmartTrackCounts = async () =>
    new Map(
      (await smartPlaylistService.listTrackCountsAsync()).map(
        (item) => [item.playlistId, item.trackCount] as const,
      ),
    )

  const electronIpcRegistrar = createMainIpcRegistrar()
  let libraryStarted = false
  const { promise: firstWindowShown, resolve: startRecovery } = Promise.withResolvers<void>()
  async function recoverLibrary(signal: AbortSignal) {
    if (signal.aborted) return
    await runTagWriteRecovery(
      libraryRootRepository.list().map((root) => root.path),
      (root) => trackRepository.getWatchRecoveryTracks(root).map((track) => track.filePath),
      (path) =>
        metadataRepository.queueTagRecoveryRefresh(
          resolveTagRecoveryTrackIds(path, (audioPath) =>
            trackRepository.getTrackIdsByPlaybackPath(audioPath),
          ),
        ),
      signal,
    )
    if (signal.aborted) return
    metadataRepository.queueLegacyMetadataRecovery()
    artworkMaintenanceService.scheduleStartupMaintenance()
    metadataWatchService.start()
    metadataWatchService.resumeFlush()
    metadataWatchService.enqueueRestoredPaths(metadataRepository.listPendingTagRecoveryPaths())
    metadataRefreshService.startLegacyLyricsRecovery()
    libraryStarted = true
  }
  let pendingAudioRecovery: Promise<boolean> | undefined
  function scheduleRecovery() {
    const { signal } = recoveryController
    const ready = firstWindowShown.then(() => recoverLibrary(signal))
    pendingAudioRecovery = ready.then(
      () => {
        pendingAudioRecovery = undefined
        return !signal.aborted
      },
      () => false,
    )
    return ready
  }
  let libraryReady = scheduleRecovery()
  function pendingFileRecovery() {
    return pendingAudioRecovery
  }
  async function confirmFileMissing(trackId: number, path: string): Promise<void> {
    await libraryReady
    if (!recoveryController.signal.aborted) await onFileMissing(trackId, path)
  }
  const fileCommands = new Set<IpcInvokeChannel>([
    ipcChannels.library.selectRoot,
    ipcChannels.library.startScan,
    ipcChannels.metadata.refreshTrack,
    ipcChannels.metadata.refreshTracks,
    ipcChannels.metadata.refreshLyricsMissing,
  ])
  // Wait outside write admission so a slow filesystem cannot consume a queued DB write's timeout.
  const startupRegistrar: IpcHandlerRegistrar = {
    handle(channel, listener) {
      if (!fileCommands.has(channel)) return electronIpcRegistrar.handle(channel, listener)
      electronIpcRegistrar.handle(channel, async (event, payload) => {
        await libraryReady
        if (recoveryController.signal.aborted) throw new Error('Application is shutting down')
        return listener(event, payload)
      })
    },
  }
  const writeIpcRegistrar = createWriteAdmissionRegistrar(startupRegistrar, writeAdmission)

  const rendererShutdown = createRendererShutdownBarrier((message) => logger.warn(message))
  electronIpcRegistrar.handle(ipcChannels.app.shutdownReady, (event, payload) => {
    rendererShutdown.acknowledge(event.sender.id, payload.attempt, payload.ok)
  })

  const resolvePlaybackTrack = (trackId: number) => playbackResources.resolveTrack(trackId)
  const spectrum = new PlaybackSpectrumService({
    ffmpegPath: audioPaths.ffmpegPath,
    resolveTrack: resolvePlaybackTrack,
    coordinator: playbackFileCoordinator,
    emit: (frame) => sendToRenderer(ipcChannels.playback.spectrumFrame, frame),
    warn: (error) => logger.warn({ error }, 'Playback spectrum analysis failed'),
  })
  const nativePlayback = new NativePlaybackService({
    ...audioPaths,
    isLiveAlbum: (trackId) => trackRepository.isLiveAlbum(trackId),
    resolveTrack: resolvePlaybackTrack,
    coordinator: playbackFileCoordinator,
    emit: (event) => {
      sendToRenderer(ipcChannels.playback.nativeEvent, event)
      spectrum.syncNative(nativePlayback.getSpectrumSource())
    },
    warn: (error) => logger.warn({ error }, 'Native playback operation failed'),
    onBoundaryStatus: (event) => logger.debug(event, 'Digital silence boundary analysis'),
  })
  const rendererLeaseOwners = new RendererReadLeaseOwner(playbackFileCoordinator)
  registerPlaybackIpcHandlers(electronIpcRegistrar, {
    spectrum,
    nativePlayback,
    rendererLeaseOwners,
    mpvPath: audioPaths.mpvPath,
    getFilePathById: (trackId) => trackRepository.getFilePathById(trackId),
  })

  registerIpcHandlers(startupRegistrar, writeIpcRegistrar, {
    db,
    windowBehavior,
    library: {
      libraryService,
      libraryScanService,
      metadataWatchService,
      revealInExplorer: {
        getFilePathById: (trackId) => trackRepository.getFilePathById(trackId),
        getRootPaths: () => libraryRootRepository.list().map((root) => root.path),
        stat,
        showItemInFolder: (filePath) => {
          shell.showItemInFolder(filePath)
        },
        openPath: (directoryPath) => shell.openPath(directoryPath),
      },
    },
    playlists: { playlistService, smartPlaylistService, getSmartTrackCounts },
    playbackArchive: { libraryService, playStatsService, getAudioUrl, notifyLibraryChanged },
    metadata: { metadataRefreshService },
  })

  let shutdownWindows: BrowserWindow[] | null = null
  function resumeAfterFailedShutdown() {
    if (!shutdownWindows) return
    if (recoveryController.signal.aborted) {
      recoveryController = new AbortController()
      writeAdmission.resumeAfterFailedShutdown()
      libraryScanService.resumeAfterFailedShutdown()
      metadataRefreshService.resumeAfterFailedShutdown()
      artworkMaintenanceService.resumeAfterFailedShutdown()
      libraryService.resumeAfterFailedShutdown()
      electronIpcRegistrar.resumeAfterFailedShutdown()
      nativePlayback.resumeAfterFailedShutdown()
      if (libraryStarted) {
        artworkMaintenanceService.scheduleStartupMaintenance()
        metadataWatchService.start()
        metadataWatchService.enqueueRestoredPaths(metadataRepository.listPendingTagRecoveryPaths())
        if (!libraryScanService.isScanActive()) {
          metadataWatchService.resumeFlush()
          metadataRefreshService.resumeLegacyLyricsRecovery()
        }
      } else {
        libraryReady = scheduleRecovery()
        void libraryReady.catch((error) =>
          logger.error({ error }, 'Unable to resume library recovery'),
        )
      }
    }
    createRendererEventSender(() => shutdownWindows ?? [])(ipcChannels.app.shutdownCancelled, {
      attempt: rendererShutdown.attempt,
    })
    shutdownWindows = null
  }

  async function shutdown() {
    shutdownWindows = BrowserWindow.getAllWindows().filter(isRegisteredMainWindow)
    try {
      // A renderer can refuse exit while saving a play. Keep playback and writers live until it agrees.
      await rendererShutdown.prepare(
        shutdownWindows.map((window) => ({
          id: window.webContents.id,
          isDestroyed: () => window.isDestroyed() || window.webContents.isDestroyed(),
          send: (attempt) => window.webContents.send(ipcChannels.app.prepareShutdown, { attempt }),
        })),
      )
      recoveryController.abort()
      startRecovery()
      // An interrupted restore finishes the current file before storage can close.
      await libraryReady.catch(() => {})
      const producers = await Promise.allSettled([
        artworkMaintenanceService.shutdown(),
        libraryScanService.shutdown(),
        writeAdmission.stopExclusive(),
        metadataRefreshService.shutdown(),
        metadataWatchService.pauseFlush(),
      ])
      const producerFailures = producers.filter((result) => result.status === 'rejected')
      if (producerFailures.length > 0) {
        throw new AggregateError(
          producerFailures.map((result) => result.reason),
          'Unable to stop library writers',
        )
      }
      await electronIpcRegistrar.shutdown()
      await libraryService.dispose()
      await writeAdmission.drain()
      await metadataWatchService.stop()
      // Leave the current decoder and its read leases intact if storage or another service vetoes exit.
      await spectrum.dispose()
      await nativePlayback.shutdown()
      writeAdmission.stopAccepting()
    } catch (error) {
      resumeAfterFailedShutdown()
      throw error
    }
  }
  return {
    startRecovery,
    get libraryReady() {
      return libraryReady
    },
    confirmFileMissing,
    pendingFileRecovery,
    shutdown,
    resumeAfterFailedShutdown,
    finishShutdown: () => rendererLeaseOwners.dispose(),
  }
}
