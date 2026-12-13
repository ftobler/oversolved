// @vitest-environment node
// The dev server's hot-update switch. A long agent run must be able to say "do
// not swap code under the open editor" without editing vite.config.ts, so
// OVERSOLVED_DEV_HMR=0 from the environment or the gitignored repo-root .env
// gives `server.hmr: false` and anything else leaves Vite's default on.
import { describe, it, expect } from 'vitest'
import { devServerHmr } from '../../scripts/devHmr.mjs'

describe('devServerHmr', () => {
  it('turns HMR off for OVERSOLVED_DEV_HMR=0', () => {
    expect(devServerHmr({ env: { OVERSOLVED_DEV_HMR: '0' }, dotenv: {} })).toEqual({ hmr: false })
  })

  it('reads the gitignored .env when the environment is silent', () => {
    expect(devServerHmr({ env: {}, dotenv: { OVERSOLVED_DEV_HMR: '0' } })).toEqual({ hmr: false })
  })

  it('leaves Vite s own default on otherwise', () => {
    expect(devServerHmr({ env: {}, dotenv: {} })).toEqual({ hmr: true })
    expect(devServerHmr({ env: { OVERSOLVED_DEV_HMR: '1' }, dotenv: {} })).toEqual({ hmr: true })
    expect(devServerHmr({ env: { OVERSOLVED_DEV_HMR: '' }, dotenv: {} })).toEqual({ hmr: true })
  })

  it('spells off the same way in either source', () => {
    for (const value of ['false', 'off', ' OFF ']) {
      expect(devServerHmr({ env: { OVERSOLVED_DEV_HMR: value }, dotenv: {} }), value).toEqual({ hmr: false })
    }
  })

  it('lets the environment win over the .env', () => {
    expect(devServerHmr({
      env: { OVERSOLVED_DEV_HMR: '1' },
      dotenv: { OVERSOLVED_DEV_HMR: '0' },
    })).toEqual({ hmr: true })
  })
})
