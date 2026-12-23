import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { IdbWorkspaceStore, edgesMatchText } from '../store'
import { IdbCarrier } from '../idbCarrier'
import { EntryReferencedError } from '../errors'
import { parseDocumentSpec, refsInSpec } from '../docRefs'
import { resetWorkspaceIdb } from './idbHarness'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '@/drawing/engine'
import { openDrawingSession } from '@/drawing/session'

const docWasm = loadDocWasmNode()

const drawingText = (partId: string): string => [
  'oversolved: 1',
  'kind: drawing',
  'features:',
  '  - id: s1',
  '    kind: sheet',
  '    sheet:',
  '      size: A3',
  '      orientation: landscape',
  '      scale: [1, 1]',
  '      title_block:',
  "        title: ''",
  "        subtitle: ''",
  "        number: ''",
  "        revision: ''",
  "        material: ''",
  "        tolerances: ''",
  "        surface_finish: ''",
  "        drawn_by: ''",
  "        checked_by: ''",
  "        approved_by: ''",
  '  - id: v1',
  '    kind: base_view',
  '    base_view:',
  "      sheet: '@s1'",
  '      source:',
  `        doc_id: ${partId}`,
  '        kind: part',
  '      orientation:',
  '        named: front',
  '      at: [100, 100]',
  '',
].join('\n')

describe('drawing reference edges', () => {
  beforeAll(() => {
    if (docWasm) installDrawingWasm(docWasm)
  })

  beforeEach(() => {
    resetWorkspaceIdb()
  })

  it('reads a drawing base view source as a reference', () => {
    const spec = parseDocumentSpec(drawingText('part-1'))
    expect(spec).not.toBeNull()
    const refs = refsInSpec(spec ?? {})
    expect([...new Set([...refs.documents, ...refs.files])].sort()).toEqual(['part-1'])
  })

  it('records a base view source as an outgoing edge and drops it with the text', async () => {
    const store = new IdbWorkspaceStore()
    const { workspace } = await store.create('Bracket', { docKind: 'part' })
    const carrier = new IdbCarrier(workspace)
    await store.addEntry(workspace, {
      id: 'dwg-1', kind: 'document', name: 'Sheet', docKind: 'drawing', text: drawingText(workspace),
    })
    expect(await carrier.referencesOf('dwg-1')).toEqual([workspace])
    expect(await edgesMatchText(workspace, store)).toBe(true)

    await store.writeEntry(workspace, {
      id: 'dwg-1', kind: 'document', name: 'Sheet', docKind: 'drawing',
      text: drawingText(workspace).replace(/ {2}- id: v1[\s\S]*$/, ''),
    })
    expect(await carrier.referencesOf('dwg-1')).toEqual([])
    expect(await edgesMatchText(workspace, store)).toBe(true)
  })

  it('refuses to delete a part a live drawing references and names the drawing', async () => {
    const store = new IdbWorkspaceStore()
    const { workspace } = await store.create('Bracket', { docKind: 'part' })
    await store.addEntry(workspace, {
      id: 'dwg-1', kind: 'document', name: 'Sheet', docKind: 'drawing', text: drawingText(workspace),
    })

    let thrown: unknown
    try {
      await store.removeEntry(workspace, workspace)
    } catch (e) {
      thrown = e
    }
    expect(thrown).toBeInstanceOf(EntryReferencedError)
    expect((thrown as EntryReferencedError).referrers).toEqual([{ id: 'dwg-1', name: 'Sheet' }])
    expect((await store.listEntries(workspace)).map(entry => entry.id)).toContain(workspace)
  })

  it.skipIf(!docWasm)('clones a drawing with its reference edges and the clone opens', async () => {
    const store = new IdbWorkspaceStore()
    const { workspace } = await store.create('Bracket', { docKind: 'part' })
    await store.addEntry(workspace, {
      id: 'dwg-1', kind: 'document', name: 'Sheet', docKind: 'drawing', text: drawingText(workspace),
    })

    const cloneId = await store.cloneEntry(workspace, 'dwg-1', 'Sheet copy')
    const clone = await store.readEntry(workspace, cloneId)
    expect(clone.docKind).toBe('drawing')
    expect(clone.name).toBe('Sheet copy')
    expect(await new IdbCarrier(workspace).referencesOf(cloneId)).toEqual([workspace])

    const opened = openDrawingSession(clone.text ?? '')
    expect(opened.ok).toBe(true)
    if (opened.ok) {
      expect(opened.session.doc().features.map(feature => feature.id)).toEqual(['s1', 'v1'])
      opened.session.dispose()
    }
  })

  it('refuses a move that would break a drawing reference and names the drawing', async () => {
    const store = new IdbWorkspaceStore()
    const source = await store.create('Bracket', { docKind: 'part' })
    const target = await store.create('Elsewhere', { docKind: 'part' })
    await store.addEntry(source.workspace, {
      id: 'dwg-1', kind: 'document', name: 'Sheet', docKind: 'drawing', text: drawingText(source.workspace),
    })

    const plan = await store.planMove(source.workspace, source.workspace, target.workspace)
    expect(plan.ok).toBe(false)
    if (plan.ok) return
    expect(plan.refused).toContain('Sheet')
  })
})
