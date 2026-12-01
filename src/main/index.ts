import { app, BrowserWindow } from 'electron'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createWindow } from './app/createWindow'
import { closeDatabase, initializeDatabase } from './database/connection'
import { DatabaseWriteAdmission } from './database/databaseWriteAdmission'
import { createMainRuntime } from './app/createMainRuntime'
import { ensureArtworkCacheDir } from './features/artwork/artworkCache'
import { registerArtworkProtocol } from './features/artwork/artworkProtocol'
import {
  registerAudioProtocol,
  registerPrivilegedMediaSchemes,
} from './features/audio/audioProtocol'
import { LibraryRootRepository } from './repositories/libraryRootRepository'
import { TrackRepository } from './repositories/trackRepository'
import { initializeLogger, logger, shutdownLogger } from './logging/logger'
import { installMainProcessDiagnostics } from './logging/mainProcessDiagnostics'
import { ipcChannels } from '@shared/ipc/channels'
import { configureElectronSmokeEnvironment } from './app/smoke/electronSmokeEnvironment'
import { runElectronSmokeTest } from './app/smoke/runElectronSmokeTest'
import { createAppShutdownHandler } from './app/appShutdown'
import { createRendererEventSender } from './ipc/rendererEvents'
import { createWindowBehaviorPreference } from './app/windowBehaviorPreference'
import { createWindowBehaviorController } from './app/windowBehaviorController'
import { createSystemTray } from './app/systemTray'
import { createAudioMissingHandler } from './features/audio/audioMissingHandler'

// Custom media scheme privileges must be registered before app.ready (single call).
registerPrivilegedMediaSchemes()

app.setName('Auralis')
const isElectronSmokeTest = configureElectronSmokeEnvironment(app)
// Keep Windows taskbar / jump-list identity stable so shell uses the app icon, not Electron's.
app.setAppUserModelId('com.bobo.auralis')

const useSoftwareRendering = !app.isPackaged && process.env.AURALIS_SOFTWARE_RENDERING === '1'

if (process.platform === 'win32' && !useSoftwareRendering && !isElectronSmokeTest) {
  app.commandLine.appendSwitch('force_high_performance_gpu')
}

if (!app.isPackaged && !isElectronSmokeTest) {
  process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = '1'
  const devUserDataPath = join(app.getAppPath(), 'data', 'user-data')
  const devCachePath = join(devUserDataPath, 'cache')
  const useHardwareVideoProcessing = process.env.AURALIS_HARDWARE_VIDEO_PROCESSING === '1'
  const disableDirectComposition = process.env.AURALIS_DISABLE_DIRECT_COMPOSITION === '1'
  const quietGpuLogs = process.env.AURALIS_QUIET_GPU_LOGS === '1'
  const disabledFeatures: string[] = []
  mkdirSync(devUserDataPath, { recursive: true })
  mkdirSync(devCachePath, { recursive: true })
  app.setPath('userData', devUserDataPath)
  app.setPath('cache', devCachePath)

  if (!useHardwareVideoProcessing) {
    app.commandLine.appendSwitch('disable-accelerated-video-decode')
    disabledFeatures.push('DirectCompositionVideoOverlays')
  }

  if (disableDirectComposition) {
    app.commandLine.appendSwitch('disable-direct-composition')
  }

  if (quietGpuLogs) {
    app.commandLine.appendSwitch('log-level', '3')
  }

  if (useSoftwareRendering) {
    app.disableHardwareAcceleration()
    app.commandLine.appendSwitch('disable-gpu')
    app.commandLine.appendSwitch('disable-gpu-sandbox')
    app.commandLine.appendSwitch('disable-gpu-compositing')
    app.commandLine.appendSwitch('disable-accelerated-2d-canvas')
    disabledFeatures.push('UseSkiaRenderer', 'Vulkan', 'CanvasOopRasterization')
    app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')
  }

  if (disabledFeatures.length > 0) {
    app.commandLine.appendSwitch('disable-features', disabledFeatures.join(','))
  }

  app.commandLine.appendSwitch('disk-cache-dir', devCachePath)
  app.once('gpu-info-update', () => {
    void app
      .getGPUInfo('basic')
      .then((gpuInfo) => {
        logger.info(
          {
            hardwareAcceleration: app.isHardwareAccelerationEnabled(),
            featureStatus: app.getGPUFeatureStatus(),
            gpuInfo,
          },
          'GPU diagnostics',
        )
      })
      .catch((error: unknown) => {
        logger.warn({ error }, 'Failed to collect GPU diagnostics')
      })
  })
}

const hasInstanceLock = app.requestSingleInstanceLock()
if (!hasInstanceLock) app.exit(0)

initializeLogger({
  development: !app.isPackaged,
  logsDirectory: join(app.getPath('userData'), 'logs'),
  persistToFile: app.isPackaged,
  transportPath: join(__dirname, 'logging/rollingLogTransport.js'),
})
const mainProcessDiagnostics = installMainProcessDiagnostics({ app, process, logger })
let runtime: ReturnType<typeof createMainRuntime> | undefined
let shuttingDown = false
let systemTray: ReturnType<typeof createSystemTray> | undefined
const windowBehavior = createWindowBehaviorController({
  preference: createWindowBehaviorPreference(app.getPath('userData'), (error) =>
    logger.warn({ error }, 'Unable to read or save window close preference'),
  ),
  trayAvailable: () => systemTray?.isAvailable() ?? false,
  quit: () => app.quit(),
})
app.on('second-instance', () => {
  if (!shuttingDown) windowBehavior.restoreWindow()
})

void app
  .whenReady()
  .then(() => {
    if (!hasInstanceLock || shuttingDown) return
    const artworkCacheDir = ensureArtworkCacheDir(app.getPath('userData'))
    registerArtworkProtocol(artworkCacheDir)
    const db = initializeDatabase()
    const writeAdmission = new DatabaseWriteAdmission()
    const trackRepository = new TrackRepository(db)
    const libraryRootRepository = new LibraryRootRepository(db)
    const sendToRenderer = createRendererEventSender(() => BrowserWindow.getAllWindows())
    const onFileMissing = createAudioMissingHandler({
      tracks: trackRepository,
      getRootPaths: () => libraryRootRepository.list().map((root) => root.path),
      admission: writeAdmission,
      changed: (event) => sendToRenderer(ipcChannels.library.changed, event),
    })

    systemTray = createSystemTray({
      restoreWindow: () => {
        windowBehavior.restoreWindow()
      },
      quit: windowBehavior.requestQuit,
      reportError: (error) => logger.warn({ error }, 'System tray is unavailable'),
    })
    runtime = createMainRuntime(db, artworkCacheDir, windowBehavior, writeAdmission, onFileMissing)
    void runtime.libraryReady.catch(mainProcessDiagnostics.reportStartupFailure)
    registerAudioProtocol({
      getFilePathByTrackId: (trackId) =>
        db.open ? trackRepository.getFilePathById(trackId) : null,
      getLibraryRootPaths: () =>
        db.open ? libraryRootRepository.list().map((root) => root.path) : [],
      onFileMissing: runtime.confirmFileMissing,
      pendingFileRecovery: runtime.pendingFileRecovery,
    })
    const mainWindow = createWindow()
    windowBehavior.attachWindow(mainWindow)
    if (mainWindow.isVisible()) runtime.startRecovery()
    else mainWindow.once('show', runtime.startRecovery)

    if (isElectronSmokeTest) {
      void runElectronSmokeTest(mainWindow)
    } else {
      app.on('activate', () => {
        if (windowBehavior.restoreWindow() || shuttingDown) return
        windowBehavior.attachWindow(createWindow({ showSplash: false }))
      })
    }
  })
  .catch(mainProcessDiagnostics.reportStartupFailure)

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

const handleShutdown = createAppShutdownHandler({
  shutdownServices: async () => {
    shuttingDown = true
    await runtime?.shutdown()
  },
  closeResources: () => {
    closeDatabase()
    runtime?.finishShutdown()
    logger.info('Auralis shutdown complete')
    mainProcessDiagnostics.dispose()
    shutdownLogger()
  },
  quit: () => {
    windowBehavior.allowWindowClose()
    app.quit()
  },
  reportError: (error) => {
    shuttingDown = false
    runtime?.resumeAfterFailedShutdown()
    windowBehavior.shutdownFailed()
    logger.error({ error }, 'Unable to finish shutdown; resources remain open')
  },
})
app.on('before-quit', (event) => {
  windowBehavior.beginQuit()
  handleShutdown(event)
})
app.once('will-quit', () => {
  systemTray?.dispose()
  windowBehavior.dispose()
})
