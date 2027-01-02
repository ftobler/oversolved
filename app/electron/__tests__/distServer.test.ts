import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createDistHandler,
  isAssetPath,
  mimeType,
  normalizeDistPath,
} from '../distServer'

const EXPECTED_CSP = "default-src 'self' blob:; script-src 'self' blob: 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const tmpRoot = path.join(appDir, '..', 'tmp')
let fixtureRoot = ''
let distRoot = ''

const indexHtml = '<!doctype html><html><body>spa</body></html>\n'

beforeAll(() => {
  mkdirSync(tmpRoot, { recursive: true })
  fixtureRoot = mkdtempSync(path.join(tmpRoot, 'dist-server-test-'))
  distRoot = path.join(fixtureRoot, 'dist')
  mkdirSync(path.join(distRoot, 'assets'), { recursive: true })
  mkdirSync(path.join(distRoot, 'occ'), { recursive: true })
  mkdirSync(path.join(distRoot, 'wasm'), { recursive: true })
  writeFileSync(path.join(distRoot, 'index.html'), indexHtml)
  writeFileSync(path.join(distRoot, 'assets', 'index-abc.js'), 'console.log("app")\n')
  writeFileSync(path.join(distRoot, 'assets', 'style.css'), 'body{}\n')
  writeFileSync(path.join(distRoot, 'occ', 'present.wasm'), 'wasm-bytes')
  writeFileSync(path.join(distRoot, 'wasm', 'sketch_solver_bg.wasm'), 'solver-bytes')
})

afterAll(() => {
  if (fixtureRoot) rmSync(fixtureRoot, { recursive: true, force: true })
})

describe('normalizeDistPath', () => {
  it('maps the root and asset paths to relative dist paths', () => {
    expect(normalizeDistPath('/')).toBe('index.html')
    expect(normalizeDistPath('/assets/index-abc.js')).toBe('assets/index-abc.js')
    expect(normalizeDistPath('/occ/occt.wasm')).toBe('occ/occt.wasm')
    expect(normalizeDistPath('/wasm/sketch_solver_bg.wasm')).toBe('wasm/sketch_solver_bg.wasm')
  })

  it('handles query strings and trailing directory slashes', () => {
    expect(normalizeDistPath('/assets/index-abc.js?v=1')).toBe('assets/index-abc.js')
    expect(normalizeDistPath('/assets/')).toBe('assets')
  })

  it('keeps extensionless routes as relative paths so the handler can fall back', () => {
    expect(normalizeDistPath('/workspaces/ws/entries/e1')).toBe('workspaces/ws/entries/e1')
  })

  it('refuses traversal, encoded separators, backslashes, NUL and drive paths', () => {
    for (const bad of [
      '/../secret',
      '/assets/../secret',
      '/..%2fsecret',
      '/..%252fsecret',
      '/assets%2f..%2fsecret',
      '/%2e%2e/secret',
      '/assets\\..\\secret',
      '/assets\0.js',
      '/C:/Windows/win.ini',
      'C:/Windows/win.ini',
      '//server/share/file',
      '/%252e%252e/secret',
      '/%255csecret',
      '/%00',
      '/etc/passwd',
      '/%E0%A4%A',
    ]) {
      expect(normalizeDistPath(bad), bad).toBeNull()
    }
  })
})

describe('mimeType and isAssetPath', () => {
  it('returns the MIME type for known extensions case-insensitively', () => {
    expect(mimeType('occ/occt.wasm')).toBe('application/wasm')
    expect(mimeType('assets/index.js')).toBe('text/javascript')
    expect(mimeType('assets/STYLE.CSS')).toBe('text/css')
    expect(mimeType('index.html')).toBe('text/html')
    expect(mimeType('favicon.svg')).toBe('image/svg+xml')
    expect(mimeType('icon.png')).toBe('image/png')
    expect(mimeType('manifest.json')).toBe('application/json')
    expect(mimeType('README.md')).toBe('text/markdown')
    expect(mimeType('font.woff')).toBe('font/woff')
    expect(mimeType('font.woff2')).toBe('font/woff2')
    expect(mimeType('favicon.ico')).toBe('image/x-icon')
    expect(mimeType('env.hdr')).toBe('application/octet-stream')
    expect(mimeType('occt.d.ts')).toBe('application/octet-stream')
    expect(mimeType('app.js.map')).toBe('application/octet-stream')
    expect(mimeType('ASSETS/INDEX.JS')).toBe('text/javascript')
  })

  it('treats a last segment with an extension as an asset', () => {
    expect(isAssetPath('assets/index-abc.js')).toBe(true)
    expect(isAssetPath('occ/occt.wasm')).toBe(true)
    expect(isAssetPath('workspaces/ws/entries/e1')).toBe(false)
    expect(isAssetPath('assets/')).toBe(false)
  })
})

describe('createDistHandler', () => {
  async function fetchPath(pathname: string): Promise<Response> {
    const handler = createDistHandler(distRoot)
    return handler(new Request(`app://oversolved${pathname}`))
  }

  it('serves index.html at the root and deep routes with the fallback', async () => {
    for (const route of ['/', '/workspaces/ws/entries/e1']) {
      const response = await fetchPath(route)
      expect(response.status, route).toBe(200)
      expect(response.headers.get('content-type')).toBe('text/html')
      expect(await response.text()).toBe(indexHtml)
    }
  })

  it('serves real files with length, MIME, no-cache and security headers', async () => {
    const response = await fetchPath('/occ/present.wasm')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/wasm')
    expect(response.headers.get('content-length')).toBe('10')
    expect(response.headers.get('cache-control')).toBe('no-cache')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('content-security-policy')).toBe(EXPECTED_CSP)
    expect(await response.text()).toBe('wasm-bytes')

    const js = await fetchPath('/assets/index-abc.js?v=1')
    expect(js.status).toBe(200)
    expect(js.headers.get('content-type')).toBe('text/javascript')
    expect(js.headers.get('content-security-policy')).toBe(EXPECTED_CSP)
  })

  it('returns 404 for missing assets instead of falling back', async () => {
    for (const missing of ['/assets/missing.js', '/occ/occt.wasm']) {
      const response = await fetchPath(missing)
      // The request is valid but an asset path never gets the SPA fallback.
      expect(response.status).toBe(404)
      expect(response.headers.get('x-content-type-options')).toBe('nosniff')
      expect(response.headers.get('content-security-policy')).toBe(EXPECTED_CSP)
    }
  })

  it('serves a trailing slash on a directory as the SPA fallback', async () => {
    const response = await fetchPath('/assets/')
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(indexHtml)
  })

  it('refuses unsafe paths with 403 and never reads outside the root', async () => {
    for (const bad of ['/..%2fsecret', '/..%252fsecret', '/C:/Windows/win.ini', '/%2e%2e%2fsecret', '/etc/passwd', '/%255csecret', '/%00']) {
      const response = await fetchPath(bad)
      expect(response.status, bad).toBe(403)
      expect(response.headers.get('content-security-policy')).toBe(EXPECTED_CSP)
    }
  })

  it('refuses a symlink that escapes the dist root', async () => {
    const outside = path.join(fixtureRoot, 'outside.txt')
    writeFileSync(outside, 'secret')
    const link = path.join(distRoot, 'assets', 'escape.txt')
    try {
      symlinkSync(outside, link)
    } catch {
      // Windows without symlink privilege cannot build this fixture.
      return
    }
    const response = await fetchPath('/assets/escape.txt')
    expect(response.status).toBe(404)
    expect(await response.text()).not.toContain('secret')
  })
})
