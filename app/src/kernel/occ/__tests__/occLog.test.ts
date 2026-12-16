// The OCCT console sink: every print/printErr line stays in a bounded ring and
// the console stays quiet unless the opt-in echo is on. Node reads
// OVERSOLVED_OCC_LOG=1; the explicit setter is what the browser store and the
// Worker init message use.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

async function freshOccLog() {
  vi.resetModules()
  return import('../occLog')
}

describe('occLog', () => {
  beforeEach(() => {
    vi.stubEnv('OVERSOLVED_OCC_LOG', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('records print and printErr lines in arrival order', async () => {
    const { occPrint, occPrintErr, recentOccLog } = await freshOccLog()
    occPrint('first')
    occPrintErr('second')
    expect(recentOccLog()).toEqual(['first', 'second'])
  })

  it('keeps only the last 200 lines', async () => {
    const { occPrint, recentOccLog, OCC_LOG_LIMIT } = await freshOccLog()
    expect(OCC_LOG_LIMIT).toBe(200)
    for (let i = 0; i < 250; i++) occPrint(`line ${i}`)
    const ring = recentOccLog()
    expect(ring).toHaveLength(200)
    expect(ring[0]).toBe('line 50')
    expect(ring[199]).toBe('line 249')
  })

  it('echoes nothing to the console while the flag is off', async () => {
    const { occPrint, occPrintErr, recentOccLog } = await freshOccLog()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    occPrint('quiet out')
    occPrintErr('quiet err')

    expect(log).not.toHaveBeenCalled()
    expect(debug).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
    expect(recentOccLog()).toEqual(['quiet out', 'quiet err'])
  })

  it('echoes print to debug and printErr to warn when OVERSOLVED_OCC_LOG=1', async () => {
    vi.stubEnv('OVERSOLVED_OCC_LOG', '1')
    const { occPrint, occPrintErr, recentOccLog } = await freshOccLog()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    occPrint('out line')
    occPrintErr('err line')

    expect(debug).toHaveBeenCalledTimes(1)
    expect(debug).toHaveBeenCalledWith('out line')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith('err line')
    expect(log).not.toHaveBeenCalled()
    expect(recentOccLog()).toEqual(['out line', 'err line'])
  })

  it('follows the explicit setter used by the store and Worker init', async () => {
    const { occPrint, occPrintErr, setOccLogEcho } = await freshOccLog()
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    setOccLogEcho(true)
    occPrint('on out')
    occPrintErr('on err')
    expect(debug).toHaveBeenCalledWith('on out')
    expect(warn).toHaveBeenCalledWith('on err')

    setOccLogEcho(false)
    occPrint('off out')
    occPrintErr('off err')
    expect(debug).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledTimes(1)
  })
})
