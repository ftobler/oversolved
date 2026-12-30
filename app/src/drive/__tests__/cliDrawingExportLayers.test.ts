// @vitest-environment node
//
// The drive CLI's --layers flag for a drawing DXF export: comma-separated
// and repeated spellings both reach the kernel filter, and only the named
// layers survive in the file.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { BOX_SCRIPT, TMP_DIR, drive, driveUnavailable } from './driveCliHarness'

describe.skipIf(driveUnavailable)('drive CLI drawing export --layers', () => {
  it('filters a DXF export to the named layers', async () => {
    mkdirSync(TMP_DIR, { recursive: true })
    const partScript = path.join(TMP_DIR, 'layers-part-script.json')
    const partDoc = path.join(TMP_DIR, 'layers-part.yaml')
    const drawingScript = path.join(TMP_DIR, 'layers-drawing-script.json')
    const drawingDoc = path.join(TMP_DIR, 'layers-drawing.yaml')
    writeFileSync(partScript, JSON.stringify(BOX_SCRIPT, null, 1))
    const built = await drive('run', partScript, '--out', partDoc)
    expect(built.status).toBe(0)
    expect(built.payload.ok).toBe(true)

    writeFileSync(drawingScript, JSON.stringify({
      steps: [{
        mutation: {
          type: 'add_base_view', id: 'v1', sheet: '@s1',
          source: { doc_id: 'part-1', kind: 'part' },
          orientation: { named: 'front' }, at: [160, 180],
        },
      }],
    }, null, 1))
    const source = `part-1=${partDoc}`
    const drawn = await drive('run', drawingScript, '--kind', 'drawing', '--source', source, '--out', drawingDoc)
    expect(drawn.status).toBe(0)
    expect(drawn.payload.ok).toBe(true)

    const commaFile = path.join(TMP_DIR, 'layers-comma.dxf')
    const comma = await drive(
      'export', drawingDoc, '--kind', 'drawing', '--format', 'dxf',
      '--source', source, '--out', commaFile, '--layers', 'VISIBLE,HIDDEN',
    )
    expect(comma.status).toBe(0)
    expect(comma.payload).toMatchObject({ ok: true, kind: 'drawing', format: 'dxf' })
    const commaText = readFileSync(commaFile, 'utf8')
    expect(commaText).toContain('2\nVISIBLE\n')
    expect(commaText).toContain('2\nHIDDEN\n')
    expect(commaText).not.toContain('2\nFRAME\n')
    expect(commaText).not.toContain('2\nTEXT\n')

    const repeatedFile = path.join(TMP_DIR, 'layers-repeated.dxf')
    const repeated = await drive(
      'export', drawingDoc, '--kind', 'drawing', '--format', 'dxf',
      '--source', source, '--out', repeatedFile, '--layers', 'VISIBLE', '--layers', 'HIDDEN',
    )
    expect(repeated.status).toBe(0)
    const repeatedText = readFileSync(repeatedFile, 'utf8')
    expect(repeatedText).toContain('2\nHIDDEN\n')
    expect(repeatedText).not.toContain('2\nFRAME\n')

    const onlyVisibleFile = path.join(TMP_DIR, 'layers-visible.dxf')
    const onlyVisible = await drive(
      'export', drawingDoc, '--kind', 'drawing', '--format', 'dxf',
      '--source', source, '--out', onlyVisibleFile, '--layers', 'VISIBLE',
    )
    expect(onlyVisible.status).toBe(0)
    const onlyVisibleText = readFileSync(onlyVisibleFile, 'utf8')
    expect(onlyVisibleText).toContain('2\nVISIBLE\n')
    expect(onlyVisibleText).not.toContain('2\nHIDDEN\n')
    expect(onlyVisibleText).not.toContain('2\nFRAME\n')
  }, 240_000)
})
