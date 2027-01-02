// Permission policy for the Electron shell, kept free of Electron imports so
// the allowlist can be unit-tested and checked against Electron's own types.

export const DEV_SERVER_ORIGIN = 'http://localhost:5173'
const APP_PROTOCOL = 'app:'
const APP_HOST = 'oversolved'

// Electron 45's permission names. The renderer writes through the async
// clipboard API (`clipboard-sanitized-write`) and reads with `clipboard-read`;
// `clipboard-write` is not an Electron 45 permission name and is not allowed.
export const CLIPBOARD_PERMISSIONS = ['clipboard-read', 'clipboard-sanitized-write'] as const
// File System Access routes through Electron's single `fileSystem` permission;
// the request details carry the readable/writable access type.
export const FILE_SYSTEM_PERMISSIONS = ['fileSystem'] as const
export const ALLOWED_PERMISSION_NAMES = [
  ...CLIPBOARD_PERMISSIONS,
  ...FILE_SYSTEM_PERMISSIONS,
] as const

export interface PermissionContext {
  url: string
  devMode: boolean
}

function parseUrl(url: string): URL | null {
  try {
    return new URL(url)
  } catch {
    return null
  }
}

export function isAppOrigin(url: string): boolean {
  const parsed = parseUrl(url)
  return parsed !== null && parsed.protocol === APP_PROTOCOL && parsed.host === APP_HOST
}

export function isDevServerOrigin(url: string): boolean {
  const parsed = parseUrl(url)
  return parsed !== null && parsed.origin === DEV_SERVER_ORIGIN
}

export function isClipboardPermission(permission: string): boolean {
  return (CLIPBOARD_PERMISSIONS as readonly string[]).includes(permission)
}

export function isPermissionAllowed(permission: string, context: PermissionContext): boolean {
  if (isClipboardPermission(permission)) return true
  if (!(FILE_SYSTEM_PERMISSIONS as readonly string[]).includes(permission)) return false
  if (isAppOrigin(context.url)) return true
  return context.devMode && isDevServerOrigin(context.url)
}
