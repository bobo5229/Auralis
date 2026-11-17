import { BrowserWindow, ipcMain } from 'electron'
import { join } from 'node:path'
import { isRegisteredMainWindow } from '@main/app/mainWindowRegistry'
import { isTrustedRendererUrl } from '@main/app/webContentsSecurity'
import {
  createTrustedMainWindowSourcePolicy,
  createValidatedIpcRegistrar,
  type ValidatedIpcRegistrar,
} from './validatedIpcRegistrar'

export function createMainIpcRegistrar(): ValidatedIpcRegistrar {
  const rendererEntry = process.env.ELECTRON_RENDERER_URL
    ? process.env.ELECTRON_RENDERER_URL
    : join(__dirname, '../renderer/index.html')
  const electronIpcRegistrar = createValidatedIpcRegistrar({
    register: (channel, listener) => ipcMain.handle(channel, listener),
    isTrustedSender: createTrustedMainWindowSourcePolicy({
      fromWebContents: (sender) => BrowserWindow.fromWebContents(sender),
      isAllowedWindow: (window) => isRegisteredMainWindow(window as Electron.BrowserWindow),
      isTrustedRendererUrl: (url) => isTrustedRendererUrl(url, rendererEntry),
    }),
  })
  return electronIpcRegistrar
}
