// Serves the static app build for the Electron shell over the custom app://
// protocol. Nothing here imports Electron so the path rules, MIME table,
// security headers and file fallback can be tested in a plain Node process, and
// the same handler runs inside the packaged main process.

import { createReadStream } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'

// Every response, including 403, 404 and the SPA fallback, carries these. The
// CSP is set here rather than through webRequest because webRequest's
// applicability to protocol.handle responses is not guaranteed.
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self' blob:",
  "script-src 'self' blob: 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "worker-src 'self' blob:",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join('; ')

const COMMON_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
}

// Host filesystem roots that no dist path or app route uses. A pathname naming
// one is refused as an attempted absolute host path rather than resolved as a
// relative dist path.
const POSIX_SYSTEM_ROOTS = new Set([
  'bin', 'boot', 'dev', 'etc', 'home', 'lib', 'lib64', 'media', 'mnt',
  'opt', 'proc', 'root', 'run', 'sbin', 'srv', 'sys', 'tmp', 'usr', 'var',
])

const MIME_TYPES: Record<string, string> = {
  '.wasm': 'application/wasm',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
}

function withoutQueryOrHash(pathname: string): string {
  const cut = pathname.search(/[?#]/)
  return cut === -1 ? pathname : pathname.slice(0, cut)
}

// Turns a URL pathname into a path relative to the dist root, or null when it
// is unsafe. Decoding happens once; a residual encoded dot or separator means
// the caller double-encoded it, and a Windows drive prefix or NUL byte is never
// a valid dist path. The root path maps to index.html so a request for / and
// a direct request for index.html take the same route.
export function normalizeDistPath(pathname: string): string | null {
  const bare = withoutQueryOrHash(pathname)
  let decoded: string
  try {
    decoded = decodeURIComponent(bare)
  } catch {
    return null
  }
  if (decoded.includes('\0')) return null
  if (decoded.includes('\\')) return null
  if (/%2e|%2f|%5c/i.test(decoded)) return null
  if (/^[A-Za-z]:/.test(decoded)) return null
  // A pathname from a URL starts with one slash; a protocol-relative or
  // UNC-like prefix is refused rather than collapsed into the root.
  if (!decoded.startsWith('/') || decoded.startsWith('//')) return null

  const segments: string[] = []
  for (const segment of decoded.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') return null
    if (/^[A-Za-z]:/.test(segment)) return null
    segments.push(segment)
  }
  if (segments.length === 0) return 'index.html'
  if (POSIX_SYSTEM_ROOTS.has(segments[0])) return null
  const relative = segments.join('/')
  if (/^[A-Za-z]:/.test(relative)) return null
  return relative
}

export function mimeType(pathname: string): string {
  const bare = withoutQueryOrHash(pathname)
  const dot = bare.lastIndexOf('.')
  if (dot === -1) return 'application/octet-stream'
  return MIME_TYPES[bare.slice(dot).toLowerCase()] ?? 'application/octet-stream'
}

// A missing path with an extension is a real 404 (a missing WASM must fail
// loudly); a missing extensionless path is a client route and falls back to
// index.html.
export function isAssetPath(pathname: string): boolean {
  const bare = withoutQueryOrHash(pathname).replace(/\/+$/, '')
  const last = bare.slice(bare.lastIndexOf('/') + 1)
  const dot = last.lastIndexOf('.')
  return dot > 0 && dot < last.length - 1
}

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative !== ''
    && relative !== '..'
    && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative)
}

async function regularFileInside(root: string, candidate: string): Promise<{ file: string; size: number } | null> {
  try {
    const file = await realpath(candidate)
    if (!isInside(root, file)) return null
    const info = await stat(file)
    if (!info.isFile()) return null
    return { file, size: info.size }
  } catch {
    return null
  }
}

function errorResponse(status: number, message: string): Response {
  return new Response(`${message}\n`, {
    status,
    headers: {
      ...COMMON_HEADERS,
      'Content-Type': 'text/plain; charset=utf-8',
    },
  })
}

async function fileResponse(file: string, size: number, displayPath: string): Promise<Response> {
  const stream = Readable.toWeb(createReadStream(file)) as unknown as ReadableStream<Uint8Array>
  return new Response(stream, {
    status: 200,
    headers: {
      ...COMMON_HEADERS,
      'Content-Type': mimeType(displayPath),
      'Content-Length': String(size),
      'Cache-Control': 'no-cache',
    },
  })
}

// The protocol handler itself. It resolves the URL pathname against the dist
// root, checks realpath containment so a symlink cannot escape the root, and
// serves only regular files. Every request is a GET-backed URL fetch; the
// method is not used to choose a file.
export function createDistHandler(distRoot: string): (request: Request) => Promise<Response> {
  const root = path.resolve(distRoot)
  return async (request: Request): Promise<Response> => {
    let url: URL
    try {
      url = new URL(request.url)
    } catch {
      return errorResponse(400, 'Bad request URL')
    }
    const normalized = normalizeDistPath(url.pathname)
    if (normalized === null) return errorResponse(403, 'Forbidden path')

    let realRoot: string
    try {
      realRoot = await realpath(root)
    } catch {
      return errorResponse(404, 'Missing dist root')
    }

    const target = await regularFileInside(realRoot, path.resolve(realRoot, normalized))
    if (target) return fileResponse(target.file, target.size, normalized)

    if (isAssetPath(normalized)) return errorResponse(404, `Not found: ${normalized}`)

    const index = await regularFileInside(realRoot, path.join(realRoot, 'index.html'))
    if (!index) return errorResponse(404, 'Missing index.html')
    return fileResponse(index.file, index.size, 'index.html')
  }
}
