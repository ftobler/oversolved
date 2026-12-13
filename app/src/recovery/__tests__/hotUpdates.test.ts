// The dev hot update tracker: a fake `vite:afterUpdate` records when it landed
// and which source paths it replaced, an install listens on the dev server's hot
// context, and a production build records nothing at all. The env case imports a
// fresh module with `DEV` stubbed off, the only way to reach the production
// folding the production bundle relies on.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  HMR_TRACKING,
  hotUpdateSummary,
  installHotUpdateTracking,
  lastHotUpdate,
  noteHotUpdate,
  resetHotUpdates,
  type HotContext,
  type HotUpdateEvent,
} from '@/recovery/hotUpdates'

beforeEach(() => {
  resetHotUpdates()
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('the dev hot update tracker', () => {
  it('records the time and the changed paths of a fake hot event', () => {
    noteHotUpdate({ updates: [{ path: '/src/a.ts' }, { path: '/src/b.tsx' }] }, 1000)

    expect(lastHotUpdate()).toEqual({ at: 1000, paths: ['/src/a.ts', '/src/b.tsx'] })
  })

  it('drops the cache-busting query and repeats inside one update', () => {
    noteHotUpdate({
      updates: [
        { path: '/src/a.ts?t=1700000000000' },
        { path: '/src/a.ts?t=1700000000000' },
        { path: '/src/b.css?direct' },
      ],
    }, 2000)

    expect(lastHotUpdate()?.paths).toEqual(['/src/a.ts', '/src/b.css'])
  })

  it('keeps only the most recent update', () => {
    noteHotUpdate({ updates: [{ path: '/src/a.ts' }] }, 1000)
    noteHotUpdate({ updates: [{ path: '/src/b.ts' }] }, 2000)

    expect(lastHotUpdate()).toEqual({ at: 2000, paths: ['/src/b.ts'] })
  })

  it('ignores an update that changed no source path', () => {
    noteHotUpdate({ updates: [] }, 1000)

    expect(lastHotUpdate()).toBeNull()
  })

  it('subscribes to the dev server and records what it emits', () => {
    const listeners: Array<(payload: HotUpdateEvent) => void> = []
    const hot: HotContext = {
      on(event, listener) {
        expect(event).toBe('vite:afterUpdate')
        listeners.push(listener)
      },
    }
    installHotUpdateTracking(hot)

    expect(listeners).toHaveLength(1)
    listeners[0]({ updates: [{ path: '/src/c.ts' }] })
    expect(lastHotUpdate()?.paths).toEqual(['/src/c.ts'])
  })

  it('says when the update landed, for the dialog and the report', () => {
    // A local time set on the day of the run, so the clock zone cannot move it.
    const at = new Date(2026, 11, 13, 14, 3, 52).getTime()
    noteHotUpdate({ updates: [{ path: '/src/a.ts' }] }, at)

    expect(hotUpdateSummary(lastHotUpdate()!)).toBe('at 14:03:52: /src/a.ts')
  })
})

describe('the dev hot update tracker in a production build', () => {
  it('is absent: no record, no subscription', async () => {
    expect(HMR_TRACKING).toBe(true)

    vi.stubEnv('DEV', false)
    vi.resetModules()
    const production = await import('@/recovery/hotUpdates')

    expect(production.HMR_TRACKING).toBe(false)
    production.noteHotUpdate({ updates: [{ path: '/src/a.ts' }] }, 1000)
    expect(production.lastHotUpdate()).toBeNull()

    const on = vi.fn()
    production.installHotUpdateTracking({ on })
    expect(on).not.toHaveBeenCalled()
  })

  it('tolerates a dev hot context that is not there', () => {
    expect(() => installHotUpdateTracking(undefined)).not.toThrow()
  })
})
