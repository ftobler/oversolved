// @vitest-environment node
//
// The Node loader's factory config must route OCCT's print and printErr into
// the shared occLog sink. The factory import is replaced through the module
// seam and the artifact read is stubbed, so this runs without the gitignored
// OCC download.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('node:fs', () => ({
  existsSync: () => true,
  readFileSync: () => new Uint8Array([1, 2, 3]),
}))

import { loadOcc, resetOcc, setOccFactoryImporterForTest } from '../loadOcc'
import { occPrint, occPrintErr, recentOccLog, setOccLogEcho } from '../occLog'
import type { OccModule } from '../occTypes'

describe('loadOcc factory config', () => {
  beforeEach(() => {
    resetOcc()
    setOccFactoryImporterForTest(null)
    setOccLogEcho(false)
  })

  afterEach(() => {
    setOccFactoryImporterForTest(null)
    resetOcc()
    setOccLogEcho(false)
  })

  it('passes print and printErr wired to the occLog sink', async () => {
    const seen: Array<{
      wasmBinary: Uint8Array
      print: (line: string) => void
      printErr: (line: string) => void
    }> = []
    const fakeModule = { fake: true } as unknown as OccModule
    setOccFactoryImporterForTest(async () => async (config) => {
      seen.push(config)
      return fakeModule
    })

    expect(await loadOcc()).toBe(fakeModule)
    expect(seen).toHaveLength(1)
    expect(seen[0].wasmBinary).toEqual(new Uint8Array([1, 2, 3]))
    expect(seen[0].print).toBe(occPrint)
    expect(seen[0].printErr).toBe(occPrintErr)

    seen[0].print('from factory out')
    seen[0].printErr('from factory err')
    expect(recentOccLog()).toContain('from factory out')
    expect(recentOccLog()).toContain('from factory err')
  })
})
