import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ALLOWED_PERMISSION_NAMES,
  CLIPBOARD_PERMISSIONS,
  DEV_SERVER_ORIGIN,
  FILE_SYSTEM_PERMISSIONS,
  isPermissionAllowed,
} from '../permissions'

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

function electronPermissionNames(): Set<string> {
  const dts = readFileSync(path.join(appDir, 'node_modules', 'electron', 'electron.d.ts'), 'utf8')
  const line = dts.split('\n').find(candidate =>
    candidate.includes('setPermissionCheckHandler(handler: ((webContents:'))
  expect(line, 'setPermissionCheckHandler permission union not found in electron.d.ts').toBeTruthy()
  return new Set([...line!.matchAll(/'([^']+)'/g)].map(match => match[1]))
}

describe('desktop permission allowlist', () => {
  it('only names permissions Electron 45 actually declares', () => {
    const names = electronPermissionNames()
    expect(names.has('clipboard-sanitized-write')).toBe(true)
    for (const permission of ALLOWED_PERMISSION_NAMES) {
      expect(names.has(permission), `${permission} is not an Electron permission name`).toBe(true)
    }
    expect(CLIPBOARD_PERMISSIONS).toEqual(['clipboard-read', 'clipboard-sanitized-write'])
    expect(FILE_SYSTEM_PERMISSIONS).toEqual(['fileSystem'])
  })

  it('allows clipboard read and sanitized write and denies unknown permissions', () => {
    for (const permission of CLIPBOARD_PERMISSIONS) {
      expect(isPermissionAllowed(permission, { url: 'https://example.com', devMode: false })).toBe(true)
    }
    expect(isPermissionAllowed('clipboard-write', { url: 'app://oversolved/', devMode: false })).toBe(false)
    expect(isPermissionAllowed('camera', { url: 'app://oversolved/', devMode: false })).toBe(false)
    expect(isPermissionAllowed('notifications', { url: 'app://oversolved/', devMode: false })).toBe(false)
  })

  it('scopes File System Access to the app origin and the Vite dev origin in dev mode', () => {
    const permission = 'fileSystem'
    expect(isPermissionAllowed(permission, { url: 'app://oversolved/', devMode: false })).toBe(true)
    expect(isPermissionAllowed(permission, { url: 'app://oversolved/workspaces/x', devMode: true })).toBe(true)
    expect(isPermissionAllowed(permission, { url: `${DEV_SERVER_ORIGIN}/`, devMode: true })).toBe(true)
    expect(isPermissionAllowed(permission, { url: `${DEV_SERVER_ORIGIN}/workspaces/x`, devMode: true })).toBe(true)
    expect(isPermissionAllowed(permission, { url: `${DEV_SERVER_ORIGIN}/`, devMode: false })).toBe(false)
    expect(isPermissionAllowed(permission, { url: 'http://localhost:5174/', devMode: true })).toBe(false)
    expect(isPermissionAllowed(permission, { url: 'https://example.com/', devMode: true })).toBe(false)
    expect(isPermissionAllowed(permission, { url: 'file:///etc/passwd', devMode: false })).toBe(false)
  })
})
