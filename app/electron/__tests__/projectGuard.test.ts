import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const electronDir = path.join(appDir, 'electron')

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) {
      if (name !== '__tests__') out.push(...sourceFiles(full))
    } else if (/\.(?:ts|tsx)$/.test(name) && !name.endsWith('.test.ts')) {
      out.push(full)
    }
  }
  return out
}

describe('electron vitest project', () => {
  // The app setup file installs jest-dom and loads the Rust/WASM builds. The
  // electron project is a plain Node project and must run on a fresh checkout
  // with no WASM or OCC builds present.
  it('runs as a node project without the app test setup', () => {
    expect(typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver).toBe('undefined')
    expect(typeof (globalThis as { window?: unknown }).window).toBe('undefined')
  })

  it('is declared as its own project with node environment and no setup files', () => {
    const config = readFileSync(path.join(appDir, 'vitest.config.ts'), 'utf8')
    const start = config.indexOf("name: 'electron'")
    expect(start).toBeGreaterThan(-1)
    const block = config.slice(start, config.indexOf('},', start) + 2)
    expect(block).toContain("environment: 'node'")
    expect(block).toContain('setupFiles: []')
    expect(block).toContain("include: ['electron/**/*.test.ts']")
  })

  it('does not import WASM or OCC artifacts in the main process sources', () => {
    for (const file of sourceFiles(electronDir)) {
      const text = readFileSync(file, 'utf8')
      expect(text, file).not.toMatch(/pkg-node|public\/wasm|sketch_solver|mate_solver|doc_wasm|occt\.(?:js|wasm)/)
    }
  })

  it('disables electron-builder default node_modules collection', async () => {
    const config = readFileSync(path.join(appDir, 'electron-builder.yml'), 'utf8')
    expect(config).toContain('beforeBuild: ./scripts/electronBeforeBuild.cjs')
    const hook = require(path.join(appDir, 'scripts', 'electronBeforeBuild.cjs'))
    expect(await hook()).toBe(false)
  })
})
