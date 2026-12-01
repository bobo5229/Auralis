import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'

const startup = vi.hoisted(() => ({
  createWindow: vi.fn(),
  startRecovery: vi.fn(),
  confirmFileMissing: vi.fn(),
  pendingFileRecovery: vi.fn(),
  registerAudioProtocol: vi.fn(),
  startupError: vi.fn(),
  appOn: vi.fn(),
  quit: vi.fn(),
  shutdown: vi.fn(),
  resume: vi.fn(),
  closeDatabase: vi.fn(),
  database: { open: true },
  trackPath: vi.fn(() => 'isolated/song.flac'),
}))
vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    setName: vi.fn(),
    setAppUserModelId: vi.fn(),
    commandLine: { appendSwitch: vi.fn() },
    requestSingleInstanceLock: () => true,
    getPath: () => 'isolated',
    on: startup.appOn,
    quit: startup.quit,
    once: vi.fn(),
    whenReady: () => Promise.resolve(),
  },
  BrowserWindow: {},
}))
vi.mock('./createWindow', () => ({ createWindow: startup.createWindow }))
vi.mock('./createMainRuntime', () => ({
  createMainRuntime: () => ({
    startRecovery: startup.startRecovery,
    libraryReady: new Promise<void>(() => {}),
    confirmFileMissing: startup.confirmFileMissing,
    pendingFileRecovery: startup.pendingFileRecovery,
    shutdown: startup.shutdown,
    resumeAfterFailedShutdown: startup.resume,
    finishShutdown: vi.fn(),
  }),
}))
vi.mock('./windowBehaviorPreference', () => ({ createWindowBehaviorPreference: vi.fn() }))
vi.mock('./systemTray', () => ({ createSystemTray: vi.fn() }))
vi.mock('./smoke/electronSmokeEnvironment', () => ({
  configureElectronSmokeEnvironment: () => false,
}))
vi.mock('./smoke/runElectronSmokeTest', () => ({ runElectronSmokeTest: vi.fn() }))
vi.mock('@main/logging/logger', () => ({
  initializeLogger: vi.fn(),
  shutdownLogger: vi.fn(),
  logger: { error: vi.fn(), info: vi.fn() },
}))
vi.mock('@main/logging/mainProcessDiagnostics', () => ({
  installMainProcessDiagnostics: () => ({
    reportStartupFailure: startup.startupError,
    dispose: vi.fn(),
  }),
}))
vi.mock('@main/database/connection', () => ({
  initializeDatabase: () => startup.database,
  closeDatabase: startup.closeDatabase,
}))
vi.mock('@main/repositories/trackRepository', () => ({
  TrackRepository: class {
    getFilePathById = startup.trackPath
  },
}))
vi.mock('@main/repositories/libraryRootRepository', () => ({
  LibraryRootRepository: class {
    list() {
      return [{ path: 'isolated' }]
    }
  },
}))
vi.mock('@main/features/artwork/artworkCache', () => ({ ensureArtworkCacheDir: () => 'cache' }))
vi.mock('@main/features/artwork/artworkProtocol', () => ({ registerArtworkProtocol: vi.fn() }))
vi.mock('@main/features/audio/audioProtocol', () => ({
  registerPrivilegedMediaSchemes: vi.fn(),
  registerAudioProtocol: startup.registerAudioProtocol,
}))

it('opens before recovery and restores the same window and audio resolver after a failed before-quit', async () => {
  const window = Object.assign(new EventEmitter(), {
    isVisible: () => false,
    isDestroyed: () => false,
    isMinimized: () => false,
    show: vi.fn(),
    focus: vi.fn(),
  })
  startup.createWindow.mockReturnValue(window)
  await import('../index')
  expect(startup.startupError).not.toHaveBeenCalled()
  expect(startup.createWindow).toHaveBeenCalledOnce()
  expect(startup.startRecovery).not.toHaveBeenCalled()
  expect(startup.registerAudioProtocol).toHaveBeenCalledWith(
    expect.objectContaining({
      onFileMissing: startup.confirmFileMissing,
      pendingFileRecovery: startup.pendingFileRecovery,
    }),
  )
  window.emit('show')
  window.emit('show')
  expect(startup.startRecovery).toHaveBeenCalledOnce()
  const beforeQuit = startup.appOn.mock.calls.find(([name]) => name === 'before-quit')![1]
  const audio = startup.registerAudioProtocol.mock.calls[0][0]
  const first = Promise.withResolvers<void>()
  startup.shutdown.mockReturnValueOnce(first.promise).mockResolvedValue(undefined)
  const event = { preventDefault: vi.fn() }
  beforeQuit(event)
  await vi.waitFor(() => expect(startup.shutdown).toHaveBeenCalledOnce())
  expect(audio.getFilePathByTrackId(1)).toBe('isolated/song.flac')
  expect(audio.getLibraryRootPaths()).toEqual(['isolated'])
  first.reject(new Error('Renderer did not finish shutdown'))
  await vi.waitFor(() => expect(window.focus).toHaveBeenCalledOnce())
  expect(audio.getFilePathByTrackId(1)).toBe('isolated/song.flac')
  expect(audio.getLibraryRootPaths()).toEqual(['isolated'])
  expect(startup.closeDatabase).not.toHaveBeenCalled()
  startup.closeDatabase.mockImplementation(() => {
    startup.database.open = false
  })
  beforeQuit(event)
  await vi.waitFor(() => expect(startup.quit).toHaveBeenCalledOnce())
  expect(startup.closeDatabase).toHaveBeenCalledOnce()
  expect(audio.getFilePathByTrackId(1)).toBeNull()
  expect(audio.getLibraryRootPaths()).toEqual([])
})
