import { app, BrowserWindow, dialog } from 'electron'
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import { ipcChannels } from '@shared/ipc/channels'
import { isRegisteredMainWindow } from '@main/app/mainWindowRegistry'
import { getWindowVisibility } from '@main/app/windowVisibility'
import { claimCdStartupEntry } from '@main/app/cdStartupSession'
import { getNativeUiMessages, setNativeUiLocale } from '@main/app/uiLocale'
import type { WindowBehaviorController } from '@main/app/windowBehaviorController'
import { getDatabasePath } from '@main/database/connection'
import { exportDatabaseBackup, stageDatabaseRestore } from '@main/database/databaseBackupService'
import { exportDiagnostics } from '@main/logging/diagnosticExport'
import {
  registerLibraryIpcHandlers,
  type LibraryIpcDependencies,
} from './registerLibraryIpcHandlers'
import {
  registerPlaylistIpcHandlers,
  type PlaylistIpcDependencies,
} from './registerPlaylistIpcHandlers'
import {
  registerPlaybackArchiveIpcHandlers,
  type PlaybackArchiveIpcDependencies,
} from './registerPlaybackArchiveIpcHandlers'
import {
  registerMetadataIpcHandlers,
  type MetadataIpcDependencies,
} from './registerMetadataIpcHandlers'
import { registerBadgeAchievementIpcHandlers } from './registerBadgeAchievementIpcHandlers'
import type { IpcHandlerRegistrar } from './validatedIpcRegistrar'

interface MainIpcDependencies {
  db: Database.Database
  windowBehavior: WindowBehaviorController
  library: LibraryIpcDependencies
  playlists: PlaylistIpcDependencies
  playbackArchive: PlaybackArchiveIpcDependencies
  metadata: MetadataIpcDependencies
  badgeAchievements: Parameters<typeof registerBadgeAchievementIpcHandlers>[1]
  onBadgeAchievementsChanged(): void
}

export function registerIpcHandlers(
  electronIpcRegistrar: IpcHandlerRegistrar,
  writeIpcRegistrar: IpcHandlerRegistrar,
  dependencies: MainIpcDependencies,
): void {
  const { db, windowBehavior } = dependencies
  electronIpcRegistrar.handle(ipcChannels.app.claimCdStartupEntry, claimCdStartupEntry)
  electronIpcRegistrar.handle(ipcChannels.app.setLocale, (_event, payload) => {
    setNativeUiLocale(payload.locale)
  })
  electronIpcRegistrar.handle(ipcChannels.app.getInfo, () => ({
    name: 'Auralis',
    version: app.getVersion(),
    databasePath: getDatabasePath(),
  }))
  electronIpcRegistrar.handle(ipcChannels.app.exportDiagnostics, async (event) => {
    const parentWindow = BrowserWindow.fromWebContents(event.sender)
    if (!parentWindow) return { status: 'failed' as const }

    return exportDiagnostics({
      appVersion: app.getVersion(),
      logsDirectory: join(app.getPath('userData'), 'logs'),
      showSaveDialog: (options) => dialog.showSaveDialog(parentWindow, options),
    })
  })
  electronIpcRegistrar.handle(ipcChannels.database.exportBackup, async (event) => {
    const parentWindow = BrowserWindow.fromWebContents(event.sender)
    if (!parentWindow) return { status: 'failed' as const, error: 'Window unavailable' }

    return exportDatabaseBackup({
      db,
      databasePath: getDatabasePath(),
      showSaveDialog: (options) =>
        dialog.showSaveDialog(parentWindow, {
          ...options,
          title: getNativeUiMessages().exportBackup,
          filters: options.filters?.map((filter) => ({
            ...filter,
            name: getNativeUiMessages().backupFilter,
          })),
        }),
    })
  })
  electronIpcRegistrar.handle(ipcChannels.database.restoreBackup, async (event) => {
    const parentWindow = BrowserWindow.fromWebContents(event.sender)
    if (!parentWindow) return { status: 'failed' as const, error: 'Window unavailable' }

    return stageDatabaseRestore({
      currentDbPath: getDatabasePath(),
      showOpenDialog: (options) =>
        dialog.showOpenDialog(parentWindow, {
          ...options,
          title: getNativeUiMessages().restoreBackup,
          filters: options.filters?.map((filter) => ({
            ...filter,
            name: getNativeUiMessages().backupFilter,
          })),
        }),
    })
  })
  electronIpcRegistrar.handle(ipcChannels.window.getMaximized, (event) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window || !isRegisteredMainWindow(window)) {
      throw new Error('Main window controls are unavailable.')
    }
    return { isMaximized: window.isMaximized() }
  })
  electronIpcRegistrar.handle(ipcChannels.window.getVisibility, (event) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window || !isRegisteredMainWindow(window)) {
      throw new Error('Main window visibility is unavailable.')
    }
    return getWindowVisibility(window)
  })
  electronIpcRegistrar.handle(ipcChannels.window.getCloseBehavior, () => windowBehavior.getState())
  electronIpcRegistrar.handle(ipcChannels.window.setCloseBehavior, (_event, payload) =>
    windowBehavior.setBehavior(payload.behavior),
  )
  electronIpcRegistrar.handle(ipcChannels.window.control, (event, payload) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window || !isRegisteredMainWindow(window)) {
      throw new Error('Main window controls are unavailable.')
    }
    switch (payload.action) {
      case 'minimize':
        window.minimize()
        break
      case 'toggle-maximize':
        if (window.isMaximized()) window.unmaximize()
        else window.maximize()
        break
      case 'close':
        setImmediate(() => {
          if (!window.isDestroyed()) window.close()
        })
        break
    }
    return { isMaximized: window.isMaximized() }
  })

  registerLibraryIpcHandlers(electronIpcRegistrar, dependencies.library)
  registerPlaylistIpcHandlers(writeIpcRegistrar, dependencies.playlists)
  registerBadgeAchievementIpcHandlers(
    writeIpcRegistrar,
    dependencies.badgeAchievements,
    dependencies.onBadgeAchievementsChanged,
  )
  registerPlaybackArchiveIpcHandlers(writeIpcRegistrar, dependencies.playbackArchive)
  registerMetadataIpcHandlers(writeIpcRegistrar, dependencies.metadata)
}
