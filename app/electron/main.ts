// Main process for the Electron desktop shell. It serves the same app/dist
// build the web build produces over app://oversolved/ and gives the renderer no
// Node privileges: no preload, no IPC, sandboxed Chromium with only web APIs.
// In dev mode it loads the Vite dev server instead so `just dev` drives it.

import { app, BrowserWindow, Menu, protocol, session, shell } from 'electron'
import path from 'node:path'
import { createDistHandler } from './distServer'

const APP_SCHEME = 'app'
const APP_HOST = 'oversolved'
const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`
const APP_URL = `${APP_ORIGIN}/`
const DEV_SERVER_URL = 'http://localhost:5173'
const DEV_SERVER_ORIGIN = new URL(DEV_SERVER_URL).origin

// Permission names the app actually uses. Electron 45 routes File System
// Access through `fileSystem`; the read/write names are accepted too because
// Electron has used them across versions and they stay scoped to the app
// origin either way.
const CLIPBOARD_PERMISSIONS = new Set(['clipboard-read', 'clipboard-write'])
const FILE_SYSTEM_PERMISSIONS = new Set(['fileSystem', 'fileSystemRead', 'fileSystemWrite'])

function devMode(): boolean {
  return !app.isPackaged && process.env.OVERSOLVED_DESKTOP_DEV === '1'
}

function startUrl(): string {
  return devMode() ? DEV_SERVER_URL : APP_URL
}

// With asarUnpack the renderer files sit beside the archive under
// resources/app.asar.unpacked/dist while __dirname is inside app.asar.
function distRoot(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked', 'dist')
    : path.join(__dirname, '..', 'dist')
}

function urlParts(url: string): URL | null {
  try {
    return new URL(url)
  } catch {
    return null
  }
}

function isAppOrigin(url: string): boolean {
  const parsed = urlParts(url)
  return parsed !== null && parsed.protocol === `${APP_SCHEME}:` && parsed.host === APP_HOST
}

function isAllowedNavigation(url: string): boolean {
  if (devMode()) {
    const parsed = urlParts(url)
    return parsed !== null && parsed.origin === DEV_SERVER_ORIGIN
  }
  return isAppOrigin(url)
}

function isExternalHttpUrl(url: string): boolean {
  const parsed = urlParts(url)
  return parsed !== null && (parsed.protocol === 'http:' || parsed.protocol === 'https:')
}

function configurePermissions(): void {
  const sess = session.defaultSession

  sess.setPermissionRequestHandler((webContents, permission, callback, details) => {
    if (CLIPBOARD_PERMISSIONS.has(permission)) {
      callback(true)
      return
    }
    const requestingUrl = details.requestingUrl || webContents.getURL()
    if (FILE_SYSTEM_PERMISSIONS.has(permission) && isAppOrigin(requestingUrl)) {
      callback(true)
      return
    }
    callback(false)
  })

  sess.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    if (CLIPBOARD_PERMISSIONS.has(permission)) return true
    if (!FILE_SYSTEM_PERMISSIONS.has(permission)) return false
    const candidates = [
      requestingOrigin,
      (details as { requestingUrl?: string }).requestingUrl,
      webContents?.getURL(),
    ]
    return candidates.some(candidate => candidate !== undefined && candidate !== '' && isAppOrigin(candidate))
  })
}

function createWindow(url: string): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    backgroundColor: '#000',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      // Removed from newer Electron types but still honoured by older
      // Chromium builds; false states the policy explicitly.
      enableRemoteModule: false,
      // A packaged build never gets DevTools; development opts in explicitly.
      devTools: !app.isPackaged && process.env.OVERSOLVED_DESKTOP_DEVTOOLS === '1',
    } as Electron.WebPreferences,
  })

  window.webContents.setWindowOpenHandler(({ url: target }) => {
    if (isAppOrigin(target)) {
      createWindow(target)
      return { action: 'deny' }
    }
    if (devMode() && isAllowedNavigation(target)) {
      createWindow(target)
      return { action: 'deny' }
    }
    if (isExternalHttpUrl(target)) {
      void shell.openExternal(target)
      return { action: 'deny' }
    }
    return { action: 'deny' }
  })

  window.webContents.on('will-navigate', (details) => {
    if (!isAllowedNavigation(details.url)) details.preventDefault()
  })
  window.webContents.on('will-redirect', (details) => {
    if (!isAllowedNavigation(details.url)) details.preventDefault()
  })
  window.webContents.on('will-attach-webview', (event) => event.preventDefault())

  void window.loadURL(url)
  return window
}

function focusExistingWindow(): void {
  const [window] = BrowserWindow.getAllWindows()
  if (!window || window.isDestroyed()) return
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

// The custom scheme must be declared before the ready event so fetch, dynamic
// import, module workers and IndexedDB all see a standard secure origin.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true },
    },
  ])

  app.on('second-instance', () => {
    focusExistingWindow()
  })

  app.whenReady().then(() => {
    protocol.handle(APP_SCHEME, createDistHandler(distRoot()))
    configurePermissions()
    Menu.setApplicationMenu(null)
    createWindow(startUrl())
  }).catch((error) => {
    console.error('Failed to start Oversolved desktop:', error)
    app.quit()
  })

  app.on('window-all-closed', () => {
    app.quit()
  })
}
