import { beforeEach, describe, expect, it } from 'vitest'
import { IdbWorkspaceStore } from '../store'
import { IdbCarrier } from '../idbCarrier'
import { EntryReferencedError } from '../errors'
import { resetWorkspaceIdb } from './idbHarness'

const drawingText = (partId: string): string => [
  'kind: drawing',
  'standard: iso',
  'features:',
  '  - id: s1',
  '    kind: sheet',
  '    sheet:',
  '      size: A3',
  '      orientation: landscape',
  '      scale: [1, 1]',
  '      title_block:',
  "        title: ''",
  "        number: ''",
  "        revision: ''",
  "        material: ''",
  "        drawn_by: ''",
  "        checked_by: ''",
  "        date: ''",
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
  beforeEach(() => {
    resetWorkspaceIdb()
  })

  it('records a base view source as an outgoing edge and drops it with the text', async () => {
    const store = new IdbWorkspaceStore()
    const { workspace } = await store.create('Bracket', { docKind: 'part' })
    const carrier = new IdbCarrier(workspace)
    await store.addEntry(workspace, {
      id: 'dwg-1', kind: 'document', name: 'Sheet', docKind: 'drawing', text: drawingText(workspace),
    })
    expect(await carrier.referencesOf('dwg-1')).toEqual([workspace])

    await store.writeEntry(workspace, {
      id: 'dwg-1', kind: 'document', name: 'Sheet', docKind: 'drawing',
      text: drawingText(workspace).replace(/ {2}- id: v1[\s\S]*$/, ''),
    })
    expect(await carrier.referencesOf('dwg-1')).toEqual([])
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
