import { createRendererShutdownBarrier } from '@main/app/rendererShutdown'
import { LibraryCatalogWorkerHost } from '@main/features/libraryCatalog/libraryCatalogWorkerHost'
import { BadgeAchievementRepository } from '@main/repositories/badgeAchievementRepository'
import { resetListeningHistory } from '@main/services/resetListeningHistory'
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
import { registerIpcHandlers } from '@main/ipc/registerIpcHandlers'
import { registerPlaybackIpcHandlers } from '@main/ipc/registerPlaybackIpcHandlers'

export async function createMainRuntime(
  db: Database.Database,
  artworkCacheDir: string,
  windowBehavior: WindowBehaviorController,
  writeAdmission: DatabaseWriteAdmission,
): Promise<{ shutdown(): Promise<void> }> {
  const trackRepository = new TrackRepository(db)
  const libraryRootRepository = new LibraryRootRepository(db)
  const metadataRepository = new MetadataRefreshRepository(db)
  await runTagWriteRecovery(
    libraryRootRepository.list().map((root) => root.path),
    (root) => trackRepository.getWatchRecoveryTracks(root).map((track) => track.filePath),
    (path) =>
      metadataRepository.queueTagRecoveryRefresh(
        resolveTagRecoveryTrackIds(path, (audioPath) =>
          trackRepository.getTrackIdsByPlaybackPath(audioPath),
        ),
      ),
  )
  metadataRepository.queueLegacyMetadataRecovery()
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
    writeAdmission,
    libraryChanged: (event) => sendToRenderer(ipcChannels.library.changed, event),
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
  // Migrate legacy artwork caches in the background without blocking the window.
  artworkMaintenanceService.scheduleStartupMaintenance()

  // Pause watch flush during full scan so concurrent imports are not marked missing.
  libraryScanService.setScanLifecycleHooks({
    onStart: () =>
      Promise.all([
        metadataWatchService.pauseFlush(),
        metadataRefreshService.pauseLegacyLyricsRecovery(),
      ]).then(() => undefined),
    onEnd: () => {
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
      metadataWatchService.syncRoots()
      metadataWatchService.resumeFlush()
      metadataRefreshService.resumeLegacyLyricsRecovery()
    },
  })

  const playStatsRepository = new PlayStatsRepository(db)
  const badgeAchievementRepository = new BadgeAchievementRepository(db)
  const playStatsService = new PlayStatsService(playStatsRepository, () =>
    resetListeningHistory(db, playStatsRepository, badgeAchievementRepository),
  )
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
  const writeIpcRegistrar = createWriteAdmissionRegistrar(electronIpcRegistrar, writeAdmission)

  const rendererShutdown = createRendererShutdownBarrier((message) => logger.warn(message))
  electronIpcRegistrar.handle(ipcChannels.app.shutdownReady, (event, payload) => {
    rendererShutdown.acknowledge(event.sender.id, payload.ok)
  })

  metadataWatchService.start()
  metadataWatchService.enqueueRestoredPaths(metadataRepository.listPendingTagRecoveryPaths())
  metadataRefreshService.startLegacyLyricsRecovery()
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

  registerIpcHandlers(electronIpcRegistrar, writeIpcRegistrar, {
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
    badgeAchievements: badgeAchievementRepository,
    onBadgeAchievementsChanged: () =>
      sendToRenderer(ipcChannels.archive.badgeAchievementsChanged, undefined),
    playbackArchive: { libraryService, playStatsService, getAudioUrl, notifyLibraryChanged },
    metadata: { metadataRefreshService },
  })

  return {
    async shutdown() {
      // Stop producers before asking renderers to flush final listening evidence.
      // They may resume each other during scan cleanup, so stop is idempotent.
      const producers = await Promise.allSettled([
        artworkMaintenanceService.shutdown(),
        libraryScanService.shutdown(),
        writeAdmission.stopExclusive(),
        metadataRefreshService.shutdown(),
        metadataWatchService.stop(),
      ])
      const producerFailures = producers.filter((result) => result.status === 'rejected')
      if (producerFailures.length > 0) {
        throw new AggregateError(
          producerFailures.map((result) => result.reason),
          'Unable to stop library writers',
        )
      }
      await rendererShutdown.prepare(
        BrowserWindow.getAllWindows()
          .filter((window) => isRegisteredMainWindow(window))
          .map((window) => ({
            id: window.webContents.id,
            isDestroyed: () => window.isDestroyed() || window.webContents.isDestroyed(),
            send: () => window.webContents.send(ipcChannels.app.prepareShutdown),
          })),
      )
      rendererLeaseOwners.dispose()
      const early = await Promise.allSettled([electronIpcRegistrar.shutdown()])
      const library = await Promise.allSettled([
        Promise.resolve().then(() => libraryService.dispose()),
      ])
      const playback = await Promise.allSettled([
        spectrum.dispose(),
        Promise.resolve().then(() => nativePlayback.dispose()),
      ])
      const failures = [...early, ...library, ...playback].filter(
        (result) => result.status === 'rejected',
      )
      if (failures.length > 0) {
        throw new AggregateError(
          failures.map((result) => result.reason),
          'Service shutdown failed',
        )
      }
      await writeAdmission.drain()
      writeAdmission.stopAccepting()
    },
  }
}
