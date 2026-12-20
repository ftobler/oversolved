// Derive source references in the workspace: the reference table adopts the
// host-to-source edge, the delete guard protects the source, duplicate remaps
// the source id, a zip export carries the source, and an archive without the
// source still imports with the host closure naming the missing part.
import { describe, it, expect, beforeEach } from 'vitest'
import { IdbWorkspaceStore, edgesMatchText } from '../store'
import { EntryReferencedError } from '../errors'
import { IdbCarrier } from '../idbCarrier'
import { parseDocumentSpec, refsInSpec } from '../docRefs'
import { workspaceDeriveClosure } from '../deriveSources'
import { buildZipBytes, readZipTree } from '../zipCarrier'
import { readZipBag, importBag } from '../import'
import { treeWith, documentEntry } from './fixtures'
import { resetWorkspaceIdb } from './idbHarness'

function derivePartText(sourceId: string, label = 'Copy'): string {
  return [
    'version: 10',
    'kind: part',
    'features:',
    '  - id: dv1',
    '    kind: derive_part',
    `    label: ${label}`,
    '    derive_part:',
    `      source: ${sourceId}`,
    '',
  ].join('\n')
}

describe('derive source workspace references', () => {
  beforeEach(resetWorkspaceIdb)

  it('adopts the source edge, protects the source and remaps it on duplicate', async () => {
    const store = new IdbWorkspaceStore()
    const { workspace: sourceId } = await store.create('Bracket', { docKind: 'part' })
    await store.addEntry(sourceId, {
      id: 'host-1', kind: 'document', name: 'Host', docKind: 'part',
      text: derivePartText(sourceId),
    })
    const carrier = new IdbCarrier(sourceId)
    expect(await carrier.referencesOf('host-1')).toEqual([sourceId])
    expect(await edgesMatchText(sourceId, store)).toBe(true)

    let thrown: unknown
    try {
      await store.removeEntry(sourceId, sourceId)
    } catch (e) {
      thrown = e
    }
    expect(thrown).toBeInstanceOf(EntryReferencedError)
    expect((thrown as EntryReferencedError).referrers).toEqual([{ id: 'host-1', name: 'Host' }])

    const { workspace: copy } = await store.duplicate(sourceId, 'Host copy')
    const entries = await store.listEntries(copy)
    const host = entries.find(entry => entry.name === 'Host')!
    const bracket = entries.find(entry => entry.name === 'Bracket')!
    expect(bracket.id).not.toBe(sourceId)
    const hostText = (await store.readEntry(copy, host.id)).text ?? ''
    expect(refsInSpec(parseDocumentSpec(hostText) ?? {}).documents).toEqual([bracket.id])
    expect((await new IdbCarrier(copy).referencesOf(host.id))).toEqual([bracket.id])
    expect(await edgesMatchText(copy, store)).toBe(true)
  })

  it('carries the source through a zip export and imports a host without its source', async () => {
    const store = new IdbWorkspaceStore()
    const { workspace: sourceId } = await store.create('Bracket', { docKind: 'part' })
    await store.addEntry(sourceId, {
      id: 'host-1', kind: 'document', name: 'Host', docKind: 'part',
      text: derivePartText(sourceId),
    })
    const tree = (await store.open(sourceId)).tree
    const zip = await readZipTree(await buildZipBytes(tree))
    expect(zip.contents.size).toBe(2)
    expect(zip.contents.get(sourceId)).toBeDefined()
    expect(zip.contents.get('host-1')?.text).toContain(sourceId)

    const missing = await importBag(
      await readZipBag(await buildZipBytes(treeWith([
        documentEntry('host-1', 'Host', { text: derivePartText('missing-src') }),
      ]))),
      {},
      store,
    )
    const entries = await store.listEntries(missing.workspace)
    expect(entries.map(entry => entry.name)).toEqual(['Host'])
    const host = await store.readEntry(missing.workspace, 'host-1')
    expect(host.text).toContain('missing-src')
    const spec = parseDocumentSpec(host.text ?? '') ?? {}
    const closure = await workspaceDeriveClosure(
      spec, 'host-1', 'Host', entries, id => store.readEntry(missing.workspace, id),
    )
    expect(closure.sources).toHaveLength(1)
    expect(closure.sources[0].docId).toBe('missing-src')
    expect(closure.sources[0].error).toContain('is not in this workspace')
  })
})
