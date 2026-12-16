// @vitest-environment node
//
// Real-OCC check that the factory's print/printErr sink captures the STEP
// writer report and keeps it off the console. Gated on the provisioned artifact
// like the other *Real suites.
import { describe, it, expect, vi } from 'vitest'
import { loadOcc } from '../loadOcc'
import { DisposeScope } from '../disposeScope'
import { makeBox } from '../primitives'
import { stepShapeToBytes } from '../stepIo'
import { WARM_UP_STEPS, type WarmUpState } from '../warmUp'
import { recentOccLog, setOccLogEcho } from '../occLog'
import type { OccModule } from '../occTypes'

const oc = await loadOcc()

describe.skipIf(!oc)('OCCT console sink (real OCC)', () => {
  it('captures the STEP writer report without console.log/info/warn', () => {
    const occ = oc as OccModule
    setOccLogEcho(false)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const scope = new DisposeScope()
      try {
        const box = scope.track(makeBox(occ, scope, 5, 5, 5))
        stepShapeToBytes(occ, scope, box)
      } finally {
        scope.dispose()
      }
      const state: WarmUpState = {}
      for (const step of WARM_UP_STEPS) step(occ, state)

      const consoleLines = [log, info, warn, error].flatMap(spy =>
        spy.mock.calls.map(args => args.map(String).join(' ')),
      )
      expect(consoleLines.some(line => line.includes('Statistics on Transfer'))).toBe(false)
      expect(consoleLines.some(line => line.includes('Write  Done'))).toBe(false)
      // The ring proves the output reached our sink rather than being lost.
      expect(recentOccLog().some(line => line.includes('Write  Done'))).toBe(true)
    } finally {
      log.mockRestore()
      info.mockRestore()
      warn.mockRestore()
      error.mockRestore()
    }
  })
})
