import { describe, it, expect, beforeEach } from 'vitest'
import { IdbWorkspaceStore, edgesMatchText } from '../store'
import { IdbCarrier } from '../idbCarrier'
import { closureKey, workspaceDocGraph } from '../docRefs'
import { partBundleKey } from '../contentHash'
import { importBag, readZipBag } from '../import'
import { buildZipBytes } from '../zipCarrier'
import { addReference } from '../refs'
import { stringify as stringifyYaml } from 'yaml'
import { getFileRegistry } from '@/persistence/fileRegistry'
import { appendPartInstance, removeInstance, emptyAssemblyDoc } from '@/utils/assemblyMutations'
import type { AssemblyDoc } from '@/types/cad'
import { resetWorkspaceIdb } from './idbHarness'
import { addEntry, createTree } from '../tree'
import { emptyManifest } from '../manifest'
import { bytesOf, documentEntry, fileEntry } from './fixtures'

const PART_TEXT = 'kind: part\nfeatures: []\n'

function importPartText(fileId: string): string {
  return [
    'kind: part',
    'features:',
    '  - id: is1',
    '    kind: import_step',
    `    file_id: ${fileId}`,
    '',
  ].join('\n')
}

function assemblyText(partId: string): string {
  return stringifyYaml(appendPartInstance(emptyAssemblyDoc(), partId, 1))
}

describe('workspace reference edges stay derived from the text', () => {
  beforeEach(async () => {
    resetWorkspaceIdb()
    await getFileRegistry().clear()
  })

  it('holds after writing a document and adopting its referenced file', async () => {
    const store = new IdbWorkspaceStore()
    const file = await getFileRegistry().create({
      name: 'b.step', kind: 'step', mime: 'application/step', bytes: bytesOf([1, 2, 3]),
    })
    const { workspace } = await store.create('Part', { docKind: 'part' })
    await store.writeEntry(workspace, {
      id: workspace, kind: 'document', name: 'Part', docKind: 'part', text: importPartText(file.id),
    })
    expect(await new IdbCarrier(workspace).referencesOf(workspace)).toEqual([file.id])
    expect(await edgesMatchText(workspace, store)).toBe(true)
  })

  it('does not record a file ref that names a document entry', async () => {
    const store = new IdbWorkspaceStore()
    const { workspace } = await store.create('Part', { docKind: 'part' })
    await store.addEntry(workspace, {
      id: 'other', kind: 'document', name: 'Other', docKind: 'part', text: PART_TEXT,
    })
    await store.writeEntry(workspace, {
      id: workspace, kind: 'document', name: 'Part', docKind: 'part', text: importPartText('other'),
    })
    expect(await new IdbCarrier(workspace).referencesOf(workspace)).toEqual([])
    expect(await edgesMatchText(workspace, store)).toBe(true)
  })

  it('holds after clone', async () => {
    const store = new IdbWorkspaceStore()
    const file = await getFileRegistry().create({
      name: 'b.step', kind: 'step', mime: 'application/step', bytes: bytesOf([1, 2, 3]),
    })
    const { workspace } = await store.create('Part', { docKind: 'part' })
    await store.writeEntry(workspace, {
      id: workspace, kind: 'document', name: 'Part', docKind: 'part', text: importPartText(file.id),
    })
    const cloneId = await store.cloneEntry(workspace, workspace)
    expect(await new IdbCarrier(workspace).referencesOf(cloneId)).toEqual([file.id])
    expect(await edgesMatchText(workspace, store)).toBe(true)
  })

  it('holds after moving a part with its file and an assembly with its parts', async () => {
    const store = new IdbWorkspaceStore()
    const { workspace: from } = await store.create('Bench', { docKind: 'part' })
    const { workspace: to } = await store.create('Shop', { docKind: 'part' })
    await store.addEntry(from, { id: 'f', kind: 'file', name: 'b.step', mime: 'application/step', bytes: bytesOf([1, 2, 3]) })
    await store.addEntry(from, { id: 'p', kind: 'document', name: 'P', docKind: 'part', text: importPartText('f') })
    await store.addEntry(from, { id: 'asm', kind: 'document', name: 'A', docKind: 'assembly', text: assemblyText('p') })
    expect(await edgesMatchText(from, store)).toBe(true)

    await store.moveEntry(from, 'asm', to)
    expect(await edgesMatchText(from, store)).toBe(true)
    expect(await edgesMatchText(to, store)).toBe(true)
  })

  it('holds after duplicate and after a zip join', async () => {
    const store = new IdbWorkspaceStore()
    const tree = createTree(emptyManifest('archive-ws'))
    addEntry(tree, documentEntry('part-1', 'Plate', { docKind: 'part', text: PART_TEXT }))
    addEntry(tree, documentEntry('asm-1', 'Gearbox', { docKind: 'assembly', text: assemblyText('part-1') }))
    addEntry(tree, documentEntry('step-part', 'Bracket', { docKind: 'part', text: importPartText('step-file') }))
    addEntry(tree, fileEntry('step-file', 'Bracket.step', bytesOf([1, 2, 3]), 'application/step'))
    addReference(tree, 'asm-1', 'part-1')
    addReference(tree, 'step-part', 'step-file')

    const created = await importBag(await readZipBag(await buildZipBytes(tree)), {}, store)
    expect(await edgesMatchText(created.workspace, store)).toBe(true)

    const { workspace: copy } = await store.duplicate(created.workspace, 'Copy')
    expect(await edgesMatchText(copy, store)).toBe(true)

    const destination = await store.create('Destination', { docKind: 'part' })
    await importBag(await readZipBag(await buildZipBytes(tree)), { into: destination.workspace }, store)
    expect(await edgesMatchText(destination.workspace, store)).toBe(true)
  })

  it('holds after a manifest-less loose import records its text references', async () => {
    const store = new IdbWorkspaceStore()
    const encode = (text: string) => new TextEncoder().encode(text)
    const result = await importBag({
      items: [
        { path: 'Asm.yaml', bytes: encode(assemblyText('missing-part')) },
        { path: 'Plate.yaml', bytes: encode(PART_TEXT) },
      ],
    }, {}, store)
    expect(await edgesMatchText(result.workspace, store)).toBe(true)
  })

  it('holds after an assembly edit and its undo', async () => {
    const store = new IdbWorkspaceStore()
    const { workspace } = await store.create('Part', { docKind: 'part' })
    const empty: AssemblyDoc = { kind: 'assembly', features: [] }
    await store.addEntry(workspace, {
      id: 'asm-1', kind: 'document', name: 'Gearbox', docKind: 'assembly', text: stringifyYaml(empty),
    })
    const appended = appendPartInstance(empty, workspace, 1)
    await store.writeEntry(workspace, {
      id: 'asm-1', kind: 'document', name: 'Gearbox', docKind: 'assembly', text: stringifyYaml(appended),
    })
    expect(await new IdbCarrier(workspace).referencesOf('asm-1')).toEqual([workspace])
    expect(await edgesMatchText(workspace, store)).toBe(true)

    const handle = appended.features![0].instance!.handle
    await store.writeEntry(workspace, {
      id: 'asm-1', kind: 'document', name: 'Gearbox', docKind: 'assembly',
      text: stringifyYaml(removeInstance(appended, handle)),
    })
    expect(await new IdbCarrier(workspace).referencesOf('asm-1')).toEqual([])
    expect(await edgesMatchText(workspace, store)).toBe(true)
  })

  it('holds after an entry is trashed and restored', async () => {
    const store = new IdbWorkspaceStore()
    const { workspace } = await store.create('Part', { docKind: 'part' })
    await store.addEntry(workspace, {
      id: 'asm-1', kind: 'document', name: 'Gearbox', docKind: 'assembly', text: assemblyText(workspace),
    })
    await store.removeEntry(workspace, 'asm-1')
    expect(await edgesMatchText(workspace, store)).toBe(true)
    await store.restoreEntry(workspace, 'asm-1')
    expect(await edgesMatchText(workspace, store)).toBe(true)
    expect(await new IdbCarrier(workspace).referencesOf('asm-1')).toEqual([workspace])
  })

  it('keys from the text when the stored edges are stale, and the next write repairs them', async () => {
    const store = new IdbWorkspaceStore()
    const file = await getFileRegistry().create({
      name: 'b.step', kind: 'step', mime: 'application/step', bytes: bytesOf([1, 2, 3]),
    })
    const { workspace } = await store.create('Part', { docKind: 'part' })
    const entry = {
      id: workspace, kind: 'document' as const, name: 'Part', docKind: 'part', text: importPartText(file.id),
    }
    await store.writeEntry(workspace, entry)
    const carrier = new IdbCarrier(workspace)
    await carrier.removeReference(workspace, file.id)  // stale: text still names the file
    expect(await carrier.referencesOf(workspace)).toEqual([])
    expect(await edgesMatchText(workspace, store)).toBe(false)

    const entries = await store.listEntries(workspace)
    const partEntry = entries.find(row => row.id === workspace)!
    const fileEntryMeta = entries.find(row => row.id === file.id)!
    const graph = workspaceDocGraph(entries, id => store.readEntry(workspace, id))
    expect(await closureKey(graph, workspace)).toBe(
      partBundleKey(partEntry.contentHash!, [fileEntryMeta.contentHash!]),
    )

    // The next write re-derives the edges from the same text.
    await store.writeEntry(workspace, entry)
    expect(await carrier.referencesOf(workspace)).toEqual([file.id])
    expect(await edgesMatchText(workspace, store)).toBe(true)
  })
})
