import { describe, it, expect } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { remapTree } from '../import'
import { addReference } from '../refs'
import { refsInSpec } from '../docRefs'
import { documentEntry, fileEntry, bytesOf, treeWith } from './fixtures'

// remapTree is the one id re-mint pass: entry ids, the references in each
// document's text, and trash go through the map in the same pass, and the
// workspace id is always replaced.

const assemblyRefText = (partId: string) => [
  'kind: assembly',
  'features:',
  '  - id: f1',
  '    kind: part_instance',
  '    instance:',
  '      handle: h1',
  `      doc_id: ${partId}`,
  '      doc_rev: 1',
  '',
].join('\n')

const stepRefText = (fileId: string) => [
  'kind: part',
  'features:',
  '  - id: is1',
  '    kind: import_step',
  `    file_id: ${fileId}`,
  '',
].join('\n')

function source() {
  const tree = treeWith([
    documentEntry('a', 'A', { text: 'kind: part\n' }),
    fileEntry('b', 'b.step', bytesOf([1, 2, 3]), 'application/step'),
    documentEntry('c', 'C', { docKind: 'assembly', text: assemblyRefText('a') }),
    documentEntry('d', 'D', { docKind: 'part', text: stepRefText('b') }),
  ], 'old-ws')
  addReference(tree, 'c', 'a')
  addReference(tree, 'd', 'b')
  tree.manifest.trash = ['b']
  return tree
}

function specOf(text: string | undefined): Record<string, unknown> {
  return parseYaml(text ?? '') as Record<string, unknown>
}

describe('remapTree', () => {
  it('keeps entry ids when mintIds is false but always re-mints the workspace', () => {
    const { tree } = remapTree(source(), { workspace: 'new-ws', mintIds: false })
    expect(tree.manifest.workspace).toBe('new-ws')
    expect(Object.keys(tree.manifest.entries).sort()).toEqual(['a', 'b', 'c', 'd'])
    expect(tree.manifest.references).toEqual({ c: ['a'], d: ['b'] })
  })

  it('mints fresh ids and remaps references in text, edges and trash', () => {
    const { tree, idMap } = remapTree(source(), { workspace: 'new-ws', mintIds: true })
    const oldIds = ['a', 'b', 'c', 'd']
    for (const id of oldIds) {
      expect(idMap.get(id)).toBeDefined()
      expect(idMap.get(id)).not.toBe(id)
      expect(tree.manifest.entries[id]).toBeUndefined()
    }
    const mappedA = idMap.get('a')!
    const mappedB = idMap.get('b')!
    const mappedC = idMap.get('c')!
    const mappedD = idMap.get('d')!
    expect(tree.manifest.references).toEqual({
      [mappedC]: [mappedA],
      [mappedD]: [mappedB],
    })
    expect(tree.manifest.trash).toEqual([mappedB])
    expect(tree.contents.get(mappedB)?.bytes).toEqual(bytesOf([1, 2, 3]))

    const assembly = tree.contents.get(mappedC)?.text ?? ''
    expect(refsInSpec(specOf(assembly))).toEqual({ documents: [mappedA], files: [] })
    const assemblyLines = assembly.split('\n').map(line => line.trim())
    expect(assemblyLines).toContain(`doc_id: ${mappedA}`)
    expect(assemblyLines).not.toContain('doc_id: a')

    const stepPart = tree.contents.get(mappedD)?.text ?? ''
    expect(refsInSpec(specOf(stepPart))).toEqual({ documents: [], files: [mappedB] })
    const stepLines = stepPart.split('\n').map(line => line.trim())
    expect(stepLines).toContain(`file_id: ${mappedB}`)
    expect(stepLines).not.toContain('file_id: b')
  })

  it('merges extraEdges before remapping so both endpoints resolve', () => {
    const tree = treeWith([
      documentEntry('a', 'A', { text: 'kind: part\n' }),
      documentEntry('c', 'C', { text: 'kind: assembly\n' }),
    ], 'ws')
    const { tree: mapped, idMap } = remapTree(tree, {
      workspace: 'ws2',
      mintIds: true,
      extraEdges: { c: ['a'] },
    })
    expect(mapped.manifest.references).toEqual({ [idMap.get('c')!]: [idMap.get('a')!] })
  })

  it('derives the edges from the text rather than remapping stale manifest edges', () => {
    const tree = treeWith([
      documentEntry('a', 'A', { text: 'kind: part\n' }),
      documentEntry('b', 'B', { text: 'kind: part\n' }),
      documentEntry('c', 'C', { docKind: 'assembly', text: assemblyRefText('a') }),
    ], 'ws')
    addReference(tree, 'c', 'a')
    addReference(tree, 'c', 'b')  // stale: the text names only a
    const { tree: mapped, idMap } = remapTree(tree, { workspace: 'ws2', mintIds: true })
    expect(mapped.manifest.references).toEqual({ [idMap.get('c')!]: [idMap.get('a')!] })
  })

  it('derives the edges from the text when ids are kept and drops stale manifest edges', () => {
    const tree = treeWith([
      documentEntry('a', 'A', { text: 'kind: part\n' }),
      documentEntry('c', 'C', { docKind: 'assembly', text: assemblyRefText('a') }),
    ], 'ws')
    addReference(tree, 'c', 'b')  // stale: b is not in the tree and not in the text
    addReference(tree, 'a', 'c')  // stale: a's text names nothing
    const { tree: mapped } = remapTree(tree, { workspace: 'ws2', mintIds: false })
    expect(mapped.manifest.references).toEqual({ c: ['a'] })
  })

  it('omits a dangling file target from the edges but keeps a dangling document target', () => {
    const tree = treeWith([
      documentEntry('d', 'D', { docKind: 'part', text: stepRefText('no-such-file') }),
      documentEntry('a', 'A', { docKind: 'assembly', text: assemblyRefText('outside-doc') }),
    ], 'ws')
    const { tree: mapped, idMap } = remapTree(tree, { workspace: 'ws2', mintIds: true })
    expect(mapped.manifest.references).toEqual({ [idMap.get('a')!]: ['outside-doc'] })
  })

  it('copies a document with no references byte-identically', () => {
    const text = 'kind: part\n# odd   spacing\nscale: [1, 1]\n'
    const tree = treeWith([documentEntry('a', 'A', { text })], 'ws')
    const { tree: mapped, idMap } = remapTree(tree, { workspace: 'ws2', mintIds: true })
    expect(mapped.contents.get(idMap.get('a')!)?.text).toBe(text)
    expect(mapped.manifest.references).toEqual({})
  })

  it('leaves a dangling reference as written', () => {
    const text = [
      'kind: assembly',
      'features:',
      '  - id: f1',
      '    kind: part_instance',
      '    instance:',
      '      doc_id: outside-id',
      '',
    ].join('\n')
    const tree = treeWith([documentEntry('a', 'A', { docKind: 'assembly', text })], 'ws')
    const { tree: mapped, idMap } = remapTree(tree, { workspace: 'ws2', mintIds: true })
    expect(mapped.contents.get(idMap.get('a')!)?.text).toBe(text)
    expect(mapped.manifest.references).toEqual({ [idMap.get('a')!]: ['outside-id'] })
  })

  it('rewrites a known reference and keeps a dangling one beside it', () => {
    const text = [
      'kind: assembly',
      'features:',
      '  - id: f1',
      '    kind: part_instance',
      '    instance:',
      '      doc_id: p',
      '  - id: f2',
      '    kind: part_instance',
      '    instance:',
      '      doc_id: outside-id',
      '',
    ].join('\n')
    const tree = treeWith([
      documentEntry('p', 'P', { text: 'kind: part\n' }),
      documentEntry('a', 'A', { docKind: 'assembly', text }),
    ], 'ws')
    const { tree: mapped, idMap } = remapTree(tree, { workspace: 'ws2', mintIds: true })
    const rewritten = mapped.contents.get(idMap.get('a')!)?.text ?? ''
    expect(refsInSpec(specOf(rewritten)).documents).toEqual([idMap.get('p')!, 'outside-id'].sort())
    expect(mapped.manifest.references).toEqual({
      [idMap.get('a')!]: [idMap.get('p')!, 'outside-id'].sort(),
    })
  })

  it('rewrites a reference without disturbing the rest of the document text', () => {
    const text = [
      '# keep the lead comment',
      'kind: drawing',
      'features:',
      '  - id: s1',
      '    kind: sheet',
      "    note: '@s1'",
      '    long: ' + 'x'.repeat(100),
      '  - id: v1',
      '    kind: base_view',
      '    base_view:',
      '        source:',
      '            doc_id: p  # keep the inline comment',
      '            kind: part',
      '        at: [100, 100]',
      '',
    ].join('\n')
    const tree = treeWith([
      documentEntry('p', 'P', { text: 'kind: part\n' }),
      documentEntry('d', 'D', { docKind: 'drawing', text }),
    ], 'ws')
    const { tree: mapped, idMap } = remapTree(tree, { workspace: 'ws2', mintIds: true })
    const rewritten = mapped.contents.get(idMap.get('d')!)?.text ?? ''
    expect(rewritten).toBe(text.replace('doc_id: p  #', `doc_id: ${idMap.get('p')}  #`))
    expect(refsInSpec(specOf(rewritten)).documents).toEqual([idMap.get('p')!])
  })

  it('copies a malformed document verbatim and reports it', () => {
    const malformed = '[unparseable\n'
    const tree = treeWith([
      documentEntry('bad', 'Bad', { text: malformed }),
      documentEntry('a', 'A', { text: 'kind: part\n' }),
    ], 'ws')
    const { tree: mapped, idMap, unparseable } = remapTree(tree, { workspace: 'ws2', mintIds: true })
    expect(mapped.contents.get(idMap.get('bad')!)?.text).toBe(malformed)
    expect(unparseable).toEqual([idMap.get('bad')!])
  })
})
