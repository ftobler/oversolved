// The environment map preload only helps if the viewports ask drei for the
// exact URL it filled, so both read ENV_HDR_URL and neither spells the path.
// The preload downloads first (what the splash waits on, and what fills the
// HTTP cache), then registers drei's parse under that key.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const preload = vi.fn()
vi.mock('@react-three/drei', () => ({ useEnvironment: { preload } }))

const { ENV_HDR_URL, preloadEnvironmentMap } = await import('@/components/Viewport/envMap')

const VIEWPORT = join(__dirname, '..')
const FRONTEND = join(VIEWPORT, '..', '..', '..')

afterEach(() => {
  preload.mockReset()
  vi.unstubAllGlobals()
})

describe('environment map', () => {
  it('is one public file both viewports light with', () => {
    expect(existsSync(join(FRONTEND, 'public', ENV_HDR_URL))).toBe(true)
    for (const file of ['index.tsx', 'AssemblyViewport.tsx']) {
      const source = readFileSync(join(VIEWPORT, file), 'utf8')
      expect(source, file).toMatch(/<Environment files=\{ENV_HDR_URL\}/)
      expect(source, file).not.toMatch(/env\.hdr/)
    }
  })

  it('downloads the file, then registers drei\'s parse under the same URL', async () => {
    const order: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      order.push(`fetch ${url}`)
      return { ok: true, status: 200, arrayBuffer: async () => { order.push('body'); return new ArrayBuffer(0) } }
    }))
    preload.mockImplementation(() => order.push('preload'))

    await preloadEnvironmentMap()

    expect(order).toEqual([`fetch ${ENV_HDR_URL}`, 'body', 'preload'])
    expect(preload).toHaveBeenCalledWith({ files: ENV_HDR_URL })
  })

  it('rejects on a failed fetch and leaves drei to its lazy load', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) })))
    await expect(preloadEnvironmentMap()).rejects.toThrow('404')
    expect(preload).not.toHaveBeenCalled()
  })
})
