import { describe, it, expect, beforeEach, beforeAll } from 'vitest'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { IdbWorkspaceStore } from '../store'
import { createWorkspaceSession } from '../session'
import { buildZipBytes } from '../zipCarrier'
import { readZipBag, importBag, remapTree } from '../import'
import { addReference } from '../refs'
import { refsInSpec, type SpecRefs } from '../docRefs'
import { treeWith, documentEntry, fileEntry, bytesOf } from './fixtures'
import { resetWorkspaceIdb } from './idbHarness'
import { getFileRegistry, fileIdsInSpec } from '@/persistence/fileRegistry'
import { resolveFilesSessionFirst } from '@/persistence/fileRegistry/resolve'
import { appendPartInstance, emptyAssemblyDoc } from '@/utils/assemblyMutations'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '@/drawing/engine'
import { openDrawingSession } from '@/drawing/session'

// A workspace whose references live in the document text must keep pointing at
// its own entries after an id re-mint (duplicate, zip join, archive re-import).

const docWasm = loadDocWasmNode()

const PART_TEXT = 'kind: part\nfeatures: []\n'

function assemblyText(partId: string): string {
  let doc = emptyAssemblyDoc()
  doc = appendPartInstance(doc, partId, 1)
  doc = appendPartInstance(doc, partId, 1)
  return stringifyYaml(doc)
}

function drawingText(partId: string): string {
  return [
    'oversolved: 1',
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
}

function stepPartText(fileId: string): string {
  return [
    'kind: part',
    'features:',
    '  - id: is1',
    '    kind: import_step',
    `    file_id: ${fileId}`,
    '',
  ].join('\n')
}

function fixtureTree(workspace = 'fixture-ws') {
  const tree = treeWith([
    documentEntry('part-1', 'Plate', { docKind: 'part', text: PART_TEXT }),
    documentEntry('asm-1', 'Gearbox', { docKind: 'assembly', text: assemblyText('part-1') }),
    documentEntry('dwg-1', 'Sheet', { docKind: 'drawing', text: drawingText('part-1') }),
    documentEntry('step-part', 'Bracket', { docKind: 'part', text: stepPartText('step-file') }),
    fileEntry('step-file', 'Bracket.step', bytesOf([1, 2, 3]), 'application/step'),
  ], workspace)
  addReference(tree, 'asm-1', 'part-1')
  addReference(tree, 'dwg-1', 'part-1')
  addReference(tree, 'step-part', 'step-file')
  return tree
}

function specOf(text: string): Record<string, unknown> {
  return parseYaml(text) as Record<string, unknown>
}

function refsOfText(text: string): SpecRefs {
  return refsInSpec(specOf(text))
}

function flatRefs(refs: SpecRefs): string[] {
  return [...new Set([...refs.documents, ...refs.files])].sort()
}

function edgesOfText(text: string): string[] {
  return flatRefs(refsOfText(text))
}

async function expectEdgesMatchText(store: IdbWorkspaceStore, workspace: string, ids: string[]): Promise<void> {
  const tree = (await store.open(workspace)).tree
  for (const id of ids) {
    const text = (await store.readEntry(workspace, id)).text ?? ''
    expect(tree.manifest.references[id] ?? []).toEqual(edgesOfText(text))
  }
}

async function seedWorkspace(store: IdbWorkspaceStore, name: string): Promise<string> {
  const { workspace } = await store.create(name, { docKind: 'part' })
  const tree = fixtureTree(workspace)
  await store.save(workspace, tree)
  return workspace
}

function byName<T extends { name: string }>(entries: T[], name: string): T {
  const found = entries.find(entry => entry.name === name)
  if (!found) throw new Error(`No entry named ${name}`)
  return found
}

const ARCHIVE_IDS = ['part-1', 'asm-1', 'dwg-1', 'step-part', 'step-file']

describe('remapping references in document text', () => {
  beforeAll(() => {
    if (docWasm) installDrawingWasm(docWasm)
  })

  beforeEach(async () => {
    resetWorkspaceIdb()
    await getFileRegistry().clear()
  })

  it('duplicate rewrites every reference to the copy ids', async () => {
    const store = new IdbWorkspaceStore()
    const source = await seedWorkspace(store, 'Source')
    const { workspace: copy } = await store.duplicate(source, 'Copy')

    const entries = await store.listEntries(copy)
    expect(entries).toHaveLength(5)
    const plate = byName(entries, 'Plate')
    const assembly = byName(entries, 'Gearbox')
    const drawing = byName(entries, 'Sheet')
    const stepPart = byName(entries, 'Bracket')
    const stepFile = byName(entries, 'Bracket.step')
    for (const entry of entries) expect(ARCHIVE_IDS).not.toContain(entry.id)

    const plateText = (await store.readEntry(copy, plate.id)).text ?? ''
    expect(plateText).toBe(PART_TEXT)

    const assemblySource = (await store.readEntry(copy, assembly.id)).text ?? ''
    expect(refsOfText(assemblySource)).toEqual({ documents: [plate.id], files: [] })
    const assemblyLines = assemblySource.split('\n').map(line => line.trim())
    expect(assemblyLines).toContain(`doc_id: ${plate.id}`)
    expect(assemblyLines).not.toContain('doc_id: part-1')

    const drawingSource = (await store.readEntry(copy, drawing.id)).text ?? ''
    expect(refsOfText(drawingSource)).toEqual({ documents: [plate.id], files: [] })
    const drawingLines = drawingSource.split('\n').map(line => line.trim())
    expect(drawingLines).toContain(`doc_id: ${plate.id}`)
    expect(drawingLines).not.toContain('doc_id: part-1')

    const stepSource = (await store.readEntry(copy, stepPart.id)).text ?? ''
    expect(refsOfText(stepSource)).toEqual({ documents: [], files: [stepFile.id] })
    const stepLines = stepSource.split('\n').map(line => line.trim())
    expect(stepLines).toContain(`file_id: ${stepFile.id}`)
    expect(stepLines).not.toContain('file_id: step-file')

    expect((await store.open(copy)).tree.manifest.references).toEqual({
      [assembly.id]: [plate.id],
      [drawing.id]: [plate.id],
      [stepPart.id]: [stepFile.id],
    })
    await expectEdgesMatchText(store, copy, [plate.id, assembly.id, drawing.id, stepPart.id])

    // The assembly and drawing sources resolve to a live part entry in the copy,
    // and the rewritten drawing opens in the Rust engine.
    const copyEntries = new Map(entries.map(entry => [entry.id, entry]))
    expect(copyEntries.get(plate.id)).toMatchObject({ kind: 'document', docKind: 'part' })
    if (docWasm) {
      const opened = openDrawingSession(drawingSource)
      expect(opened.ok).toBe(true)
      if (opened.ok) {
        const view = opened.session.doc().features.find(feature => feature.id === 'v1')
        expect(view?.kind === 'base_view' && view.base_view.source.doc_id).toBe(plate.id)
        opened.session.dispose()
      }
    }

    // The flat staging registry is empty: the copy must find its own STEP bytes.
    expect(await getFileRegistry().getBytes(stepFile.id)).toBeUndefined()
    const session = createWorkspaceSession(copy, store)
    const fileIds = fileIdsInSpec(specOf(stepSource))
    expect(fileIds).toEqual([stepFile.id])
    const resolved = await resolveFilesSessionFirst(session, getFileRegistry(), fileIds)
    expect(Object.keys(resolved)).toEqual([stepFile.id])
    expect(Array.from(resolved[stepFile.id])).toEqual([1, 2, 3])
  })

  it('a zip join rewrites every reference and leaves the destination untouched', async () => {
    const store = new IdbWorkspaceStore()
    const destination = await store.create('Destination', { docKind: 'part' })
    const ownText = 'kind: part\n# destination\n'
    await store.writeEntry(destination.workspace, {
      id: destination.workspace, kind: 'document', name: 'Destination', docKind: 'part', text: ownText,
    })
    const bytes = await buildZipBytes(fixtureTree('archive-ws'))
    const result = await importBag(await readZipBag(bytes), { into: destination.workspace }, store)
    expect(result.mode).toBe('join')
    expect(result.unparseable).toEqual([])

    const entries = await store.listEntries(destination.workspace)
    expect(entries).toHaveLength(6)
    const own = entries.find(entry => entry.id === destination.workspace)!
    expect(own).toMatchObject({ kind: 'document', docKind: 'part', name: 'Destination' })
    expect((await store.readEntry(destination.workspace, own.id)).text).toBe(ownText)
    expect((await store.open(destination.workspace)).tree.manifest.references[own.id] ?? []).toEqual([])

    const imported = entries.filter(entry => entry.id !== destination.workspace)
    expect(imported).toHaveLength(5)
    for (const entry of imported) expect(ARCHIVE_IDS).not.toContain(entry.id)
    const plate = byName(imported, 'Plate')
    const assembly = byName(imported, 'Gearbox')
    const drawing = byName(imported, 'Sheet')
    const stepPart = byName(imported, 'Bracket')
    const stepFile = byName(imported, 'Bracket.step')

    const assemblySource = (await store.readEntry(destination.workspace, assembly.id)).text ?? ''
    expect(refsOfText(assemblySource)).toEqual({ documents: [plate.id], files: [] })
    const drawingSource = (await store.readEntry(destination.workspace, drawing.id)).text ?? ''
    expect(refsOfText(drawingSource)).toEqual({ documents: [plate.id], files: [] })
    const stepSource = (await store.readEntry(destination.workspace, stepPart.id)).text ?? ''
    expect(refsOfText(stepSource)).toEqual({ documents: [], files: [stepFile.id] })

    expect((await store.open(destination.workspace)).tree.manifest.references).toEqual({
      [assembly.id]: [plate.id],
      [drawing.id]: [plate.id],
      [stepPart.id]: [stepFile.id],
    })
    await expectEdgesMatchText(store, destination.workspace, [
      own.id, plate.id, assembly.id, drawing.id, stepPart.id,
    ])
    if (docWasm) {
      const opened = openDrawingSession(drawingSource)
      expect(opened.ok).toBe(true)
      if (opened.ok) {
        const view = opened.session.doc().features.find(feature => feature.id === 'v1')
        expect(view?.kind === 'base_view' && view.base_view.source.doc_id).toBe(plate.id)
        opened.session.dispose()
      }
    }

    expect(await getFileRegistry().getBytes(stepFile.id)).toBeUndefined()
    const session = createWorkspaceSession(destination.workspace, store)
    const resolved = await resolveFilesSessionFirst(
      session, getFileRegistry(), fileIdsInSpec(specOf(stepSource)),
    )
    expect(Object.keys(resolved)).toEqual([stepFile.id])
    expect(Array.from(resolved[stepFile.id])).toEqual([1, 2, 3])
  })

  it('importing an archive into its own origin yields two of everything, each with its own references', async () => {
    const store = new IdbWorkspaceStore()
    const bytes = await buildZipBytes(fixtureTree('archive-ws'))
    const first = await importBag(await readZipBag(bytes), {}, store)
    const workspace = first.workspace

    const original = await store.listEntries(workspace)
    expect(original.map(entry => entry.id).sort()).toEqual([...ARCHIVE_IDS].sort())
    const originalTexts = new Map<string, string>()
    for (const entry of original) {
      if (entry.kind === 'document') {
        originalTexts.set(entry.id, (await store.readEntry(workspace, entry.id)).text ?? '')
      }
    }

    const second = await importBag(await readZipBag(bytes), { into: workspace }, store)
    expect(second.mode).toBe('join')
    const entries = await store.listEntries(workspace)
    expect(entries).toHaveLength(10)

    for (const entry of original) {
      if (entry.kind !== 'document') continue
      expect((await store.readEntry(workspace, entry.id)).text).toBe(originalTexts.get(entry.id))
    }

    const copies = entries.filter(entry => !ARCHIVE_IDS.includes(entry.id))
    expect(copies).toHaveLength(5)
    const copPlate = byName(copies, 'Plate')
    const copAssembly = byName(copies, 'Gearbox')
    const copDrawing = byName(copies, 'Sheet')
    const copStepPart = byName(copies, 'Bracket')
    const copStepFile = byName(copies, 'Bracket.step')

    expect(refsOfText((await store.readEntry(workspace, copAssembly.id)).text ?? ''))
      .toEqual({ documents: [copPlate.id], files: [] })
    expect(refsOfText((await store.readEntry(workspace, copDrawing.id)).text ?? ''))
      .toEqual({ documents: [copPlate.id], files: [] })
    expect(refsOfText((await store.readEntry(workspace, copStepPart.id)).text ?? ''))
      .toEqual({ documents: [], files: [copStepFile.id] })

    expect(refsOfText(originalTexts.get('asm-1')!)).toEqual({ documents: ['part-1'], files: [] })
    expect(refsOfText(originalTexts.get('dwg-1')!)).toEqual({ documents: ['part-1'], files: [] })
    expect(refsOfText(originalTexts.get('step-part')!)).toEqual({ documents: [], files: ['step-file'] })

    const references = (await store.open(workspace)).tree.manifest.references
    expect(references).toEqual({
      'asm-1': ['part-1'],
      'dwg-1': ['part-1'],
      'step-part': ['step-file'],
      [copAssembly.id]: [copPlate.id],
      [copDrawing.id]: [copPlate.id],
      [copStepPart.id]: [copStepFile.id],
    })
    await expectEdgesMatchText(store, workspace, [
      ...original.filter(entry => entry.kind === 'document').map(entry => entry.id),
      copPlate.id, copAssembly.id, copDrawing.id, copStepPart.id,
    ])

    // Each copy resolves its own file, and the original still resolves its own.
    expect(await getFileRegistry().getBytes(copStepFile.id)).toBeUndefined()
    const session = createWorkspaceSession(workspace, store)
    for (const fileId of [copStepFile.id, 'step-file']) {
      expect(Array.from((await session.resolveFile(fileId)) ?? [])).toEqual([1, 2, 3])
    }
  })

  it('copies a malformed document verbatim and reports it on join, new import and duplicate', async () => {
    const store = new IdbWorkspaceStore()
    const malformed = '[unparseable\n'
    const bytes = await buildZipBytes(treeWith([
      documentEntry('bad', 'Broken', { docKind: 'part', text: malformed }),
    ], 'archive-ws'))

    // New workspace: ids are kept, the malformed document is still reported.
    const created = await importBag(await readZipBag(bytes), {}, store)
    expect(created.mode).toBe('new')
    const createdEntries = await store.listEntries(created.workspace)
    const createdBad = byName(createdEntries, 'Broken')
    expect(createdBad.id).toBe('bad')
    expect((await store.readEntry(created.workspace, createdBad.id)).text).toBe(malformed)
    expect(created.unparseable).toEqual(['bad'])

    // Join: ids are re-minted, and the report names the landed id.
    const destination = await store.create('Destination', { docKind: 'part' })
    const joined = await importBag(await readZipBag(bytes), { into: destination.workspace }, store)
    expect(joined.mode).toBe('join')
    const joinedEntries = await store.listEntries(destination.workspace)
    const joinedBad = byName(joinedEntries, 'Broken')
    expect(joinedBad.id).not.toBe('bad')
    expect((await store.readEntry(destination.workspace, joinedBad.id)).text).toBe(malformed)
    expect(joined.unparseable).toEqual([joinedBad.id])

    // Duplicate: reported on the result alongside the copy workspace id.
    const duplicated = await store.duplicate(created.workspace, 'Copy')
    expect(duplicated.unparseable).toHaveLength(1)
    const copyEntries = await store.listEntries(duplicated.workspace)
    const copyBad = byName(copyEntries, 'Broken')
    expect(copyBad.id).not.toBe('bad')
    expect(duplicated.unparseable).toEqual([copyBad.id])
    expect((await store.readEntry(duplicated.workspace, copyBad.id)).text).toBe(malformed)
  })

  it.skipIf(!docWasm)('rewritten drawing text still loads in the Rust drawing engine', () => {
    const tree = treeWith([
      documentEntry('part-1', 'Plate', { docKind: 'part', text: PART_TEXT }),
      documentEntry('dwg-1', 'Sheet', { docKind: 'drawing', text: drawingText('part-1') }),
    ], 'ws')
    const { tree: mapped, idMap } = remapTree(tree, { workspace: 'ws2', mintIds: true })
    const text = mapped.contents.get(idMap.get('dwg-1')!)?.text ?? ''
    const opened = openDrawingSession(text)
    expect(opened.ok).toBe(true)
    if (!opened.ok) return
    const view = opened.session.doc().features.find(feature => feature.id === 'v1')
    expect(view?.kind).toBe('base_view')
    if (view?.kind === 'base_view') {
      expect(view.base_view.source.doc_id).toBe(idMap.get('part-1'))
    }
    opened.session.dispose()
  })
})
