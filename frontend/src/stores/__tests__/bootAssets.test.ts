// The startup asset gate: ready until a preload starts, then waiting until
// every loader settles, and never longer than the ceiling, so a failed or
// stalled asset cannot hold the app behind the splash.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  BOOT_ASSET_CEILING_MS,
  getBootAssetsReady,
  resetBootAssetsForTest,
  startBootAssetPreload,
  subscribeBootAssets,
} from '@/stores/bootAssets'

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (e: unknown) => void } {
  let resolve: () => void = () => {}
  let reject: (e: unknown) => void = () => {}
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

// Lets Promise.allSettled's continuation run.
async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  resetBootAssetsForTest()
  vi.useRealTimers()
})

describe('boot assets', () => {
  it('reports ready while nothing preloads', () => {
    expect(getBootAssetsReady()).toBe(true)
  })

  it('waits for every loader, then reports ready and notifies', async () => {
    const env = deferred()
    const icons = deferred()
    const listener = vi.fn()
    subscribeBootAssets(listener)

    startBootAssetPreload([() => env.promise, () => icons.promise])
    expect(getBootAssetsReady()).toBe(false)

    env.resolve()
    await flush()
    expect(getBootAssetsReady()).toBe(false)

    icons.resolve()
    await flush()
    expect(getBootAssetsReady()).toBe(true)
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('counts a rejected or throwing loader as settled', async () => {
    startBootAssetPreload([
      () => Promise.reject(new Error('404')),
      () => { throw new Error('no fonts') },
    ])
    await flush()
    expect(getBootAssetsReady()).toBe(true)
  })

  it('stops waiting at the ceiling', async () => {
    startBootAssetPreload([() => new Promise(() => {})])
    await vi.advanceTimersByTimeAsync(BOOT_ASSET_CEILING_MS - 1)
    expect(getBootAssetsReady()).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(getBootAssetsReady()).toBe(true)
  })

  it('preloads once per page', async () => {
    const second = vi.fn(() => Promise.resolve())
    startBootAssetPreload([() => Promise.resolve()])
    startBootAssetPreload([second])
    await flush()
    expect(second).not.toHaveBeenCalled()
  })

  it('is started at app startup with the env map and the icon fonts', () => {
    const main = readFileSync(join(__dirname, '../../main.tsx'), 'utf8')
    expect(main).toContain('startBootAssetPreload([preloadEnvironmentMap, preloadIconFonts])')
  })
})
