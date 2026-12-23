import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import {
  REF_FIELDS,
  closureKey,
  refsInSpec,
  rewriteRefs,
  workspaceDocGraph,
  type DocGraph,
  type DocumentSpec,
} from '../docRefs'
import { assemblyBundleKey, partBundleKey } from '../contentHash'
import { ORACLE_DIR } from '@/oracle/corpus'
import { REGRESSIONS_DIR } from '@/regressions/corpus'
import { TRANSLATIONS_DIR } from '@/translations/corpus'

function corpusRecipes(): string[] {
  const texts: string[] = []
  for (const root of [ORACLE_DIR, REGRESSIONS_DIR, TRANSLATIONS_DIR]) {
    for (const name of readdirSync(root)) {
      const recipe = join(root, name, 'recipe.yaml')
      if (existsSync(recipe)) texts.push(readFileSync(recipe, 'utf8'))
    }
  }
  return texts
}

const SAMPLE_ASSEMBLY = [
  'kind: assembly',
  'features:',
  '  - id: f1',
  '    kind: part_instance',
  '    instance:',
  '      doc_id: part-b',
  '  - id: f2',
  '    kind: part_instance',
  '    instance:',
  '      doc_id: part-a',
  '  - id: f3',
  '    kind: part_instance',
  '    instance:',
  '      doc_id: part-b',
  '',
].join('\n')

const SAMPLE_DRAWING = [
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
  '        doc_id: part-c',
  '        kind: part',
  '      orientation:',
  '        named: front',
  '      at: [100, 100]',
  '',
].join('\n')

const SAMPLE_STEP_PART = [
  'kind: part',
  'features:',
  '  - id: is1',
  '    kind: import_step',
  '    file_id: file-1',
  '',
].join('\n')

interface FakeNode {
  kind?: string
  contentHash?: string
  trashed?: boolean
  spec?: DocumentSpec | null
}

interface ReadCounts {
  entry: Record<string, number>
  spec: Record<string, number>
}

function fakeGraph(nodes: Record<string, FakeNode>, counts?: ReadCounts): DocGraph {
  return {
    entry(id) {
      if (counts) counts.entry[id] = (counts.entry[id] ?? 0) + 1
      const node = nodes[id]
      if (!node) return null
      return {
        kind: node.kind ?? 'part',
        contentHash: node.contentHash ?? `h-${id}`,
        trashed: node.trashed === true,
      }
    },
    async spec(id) {
      if (counts) counts.spec[id] = (counts.spec[id] ?? 0) + 1
      const node = nodes[id]
      if (!node) return null
      if (node.spec !== undefined) return node.spec
      return { kind: node.kind ?? 'part', features: [] }
    },
  }
}

function refsSpec(documents: string[] = [], files: string[] = []): DocumentSpec {
  return {
    features: [
      ...documents.map((doc_id, index) => ({
        id: `d${index}`,
        kind: 'part_instance',
        instance: { doc_id },
      })),
      ...files.map((file_id, index) => ({
        id: `f${index}`,
        kind: 'import_step',
        file_id,
      })),
    ],
  }
}

describe('REF_FIELDS', () => {
  it('names the four reference fields and their target classes', () => {
    expect(REF_FIELDS).toEqual([
      { kind: 'part_instance', path: ['instance', 'doc_id'], target: 'document' },
      { kind: 'base_view', path: ['base_view', 'source', 'doc_id'], target: 'document' },
      { kind: 'derive_part', path: ['derive_part', 'source'], target: 'document' },
      { kind: 'import_step', path: ['file_id'], target: 'file' },
    ])
  })
})

describe('refsInSpec', () => {
  it('reads assembly parts, a drawing source and a STEP file id, deduped and sorted', () => {
    const spec = parseYaml([
      'kind: assembly',
      'features:',
      '  - id: f1',
      '    kind: part_instance',
      '    instance:',
      '      doc_id: part-b',
      '  - id: f2',
      '    kind: part_instance',
      '    instance:',
      '      doc_id: part-a',
      '  - id: f3',
      '    kind: part_instance',
      '    instance:',
      '      doc_id: part-b',
      '  - id: f4',
      '    kind: import_step',
      '    file_id: file-2',
      '  - id: f5',
      '    kind: import_step',
      '    file_id: file-1',
      '  - id: f6',
      '    kind: base_view',
      '    base_view:',
      '      source:',
      '        doc_id: part-c',
      '',
    ].join('\n')) as DocumentSpec
    expect(refsInSpec(spec)).toEqual({
      documents: ['part-a', 'part-b', 'part-c'],
      files: ['file-1', 'file-2'],
    })
  })

  it('reads a part with an import, an assembly with a repeated part and a drawing', () => {
    expect(refsInSpec(parseYaml(SAMPLE_STEP_PART) as DocumentSpec)).toEqual({
      documents: [],
      files: ['file-1'],
    })
    expect(refsInSpec(parseYaml(SAMPLE_ASSEMBLY) as DocumentSpec)).toEqual({
      documents: ['part-a', 'part-b'],
      files: [],
    })
    expect(refsInSpec(parseYaml(SAMPLE_DRAWING) as DocumentSpec)).toEqual({
      documents: ['part-c'],
      files: [],
    })
  })

  it('reads a derive source as a document reference', () => {
    const spec = {
      features: [
        { id: 'derive1', kind: 'derive_part', derive_part: { source: 'part-src', targets: ['@sk1'] } },
        { id: 'derive2', kind: 'derive_part', derive_part: { source: 'part-src' } },
      ],
    }
    expect(refsInSpec(spec)).toEqual({ documents: ['part-src'], files: [] })
  })

  it('ignores missing features, malformed rows and absent or empty ids', () => {
    expect(refsInSpec({})).toEqual({ documents: [], files: [] })
    expect(refsInSpec({ features: 'no' })).toEqual({ documents: [], files: [] })
    expect(refsInSpec({ features: [
      null,
      'not-an-object',
      { kind: 'part_instance' },
      { kind: 'part_instance', instance: null },
      { kind: 'part_instance', instance: { doc_id: '' } },
      { kind: 'part_instance', instance: { doc_id: 7 } },
      { kind: 'base_view', base_view: {} },
      { kind: 'base_view', base_view: { source: null } },
      { kind: 'base_view', base_view: { source: { doc_id: '' } } },
      { kind: 'import_step', file_id: '' },
      { kind: 'import_step', file_id: 12 },
      { kind: 'sketch', file_id: 'not-a-ref' },
    ] })).toEqual({ documents: [], files: [] })
  })

  it('reads every corpus recipe without throwing', () => {
    const corpus = corpusRecipes()
    expect(corpus.length).toBeGreaterThan(50)
    for (const text of corpus) {
      const spec = parseYaml(text) as DocumentSpec
      const refs = refsInSpec(spec)
      expect(Array.isArray(refs.documents)).toBe(true)
      expect(Array.isArray(refs.files)).toBe(true)
    }
  })
})

describe('closureKey', () => {
  it('changes with the document text, a referenced file and a grandchild text', async () => {
    const base = {
      a: { kind: 'assembly', contentHash: 'a-h', spec: refsSpec(['b']) },
      b: { kind: 'assembly', contentHash: 'b-h', spec: refsSpec(['c']) },
      c: { kind: 'part', contentHash: 'c-h', spec: refsSpec([], ['f']) },
      f: { kind: 'file', contentHash: 'file-h' },
    }
    const key = await closureKey(fakeGraph(base), 'a')
    expect(key).toBeDefined()

    const editedOwn = await closureKey(fakeGraph({
      ...base,
      a: { ...base.a, contentHash: 'a-h2' },
    }), 'a')
    expect(editedOwn).not.toBe(key)

    const editedText = await closureKey(fakeGraph({
      ...base,
      c: { ...base.c, contentHash: 'c-h2' },
    }), 'a')
    expect(editedText).not.toBe(key)

    const editedFile = await closureKey(fakeGraph({
      ...base,
      f: { kind: 'file', contentHash: 'file-h2' },
    }), 'a')
    expect(editedFile).not.toBe(key)

    const editedGrandchild = await closureKey(fakeGraph({
      ...base,
      c: { ...base.c, spec: refsSpec([], []) },
    }), 'a')
    expect(editedGrandchild).not.toBe(key)
  })

  it('is stable under instance reordering', async () => {
    const forward = await closureKey(fakeGraph({
      asm: { kind: 'assembly', contentHash: 'asm-h', spec: refsSpec(['p1', 'p2']) },
      p1: { kind: 'part', contentHash: 'p1-h' },
      p2: { kind: 'part', contentHash: 'p2-h' },
    }), 'asm')
    const reversed = await closureKey(fakeGraph({
      asm: { kind: 'assembly', contentHash: 'asm-h', spec: refsSpec(['p2', 'p1']) },
      p1: { kind: 'part', contentHash: 'p1-h' },
      p2: { kind: 'part', contentHash: 'p2-h' },
    }), 'asm')
    expect(forward).toBeDefined()
    expect(reversed).toBe(forward)
  })

  it('hashes a diamond child once per walk', async () => {
    const counts: ReadCounts = { entry: {}, spec: {} }
    const graph = fakeGraph({
      a: { kind: 'assembly', spec: refsSpec(['b', 'c']) },
      b: { kind: 'assembly', spec: refsSpec(['d']) },
      c: { kind: 'assembly', spec: refsSpec(['d']) },
      d: { kind: 'part' },
    }, counts)
    const key = await closureKey(graph, 'a')
    expect(key).toBeDefined()
    expect(counts.spec.d).toBe(1)
    expect(counts.entry.d).toBe(1)
  })

  it('gives undefined up the chain for missing, trashed, unparsable and cyclic nodes', async () => {
    const missing = await closureKey(fakeGraph({
      a: { kind: 'assembly', spec: refsSpec(['gone']) },
    }), 'a')
    expect(missing).toBeUndefined()
    expect(await closureKey(fakeGraph({}), 'gone')).toBeUndefined()

    const trashed = await closureKey(fakeGraph({
      a: { kind: 'assembly', spec: refsSpec(['t']) },
      t: { kind: 'part', trashed: true },
    }), 'a')
    expect(trashed).toBeUndefined()

    const unparsable = await closureKey(fakeGraph({
      a: { kind: 'assembly', spec: refsSpec(['u']) },
      u: { kind: 'part', spec: null },
    }), 'a')
    expect(unparsable).toBeUndefined()

    const wrongKind = await closureKey(fakeGraph({
      a: { kind: 'assembly', spec: refsSpec([], ['d']) },
      d: { kind: 'part' },
    }), 'a')
    expect(wrongKind).toBeUndefined()

    const cycle = fakeGraph({
      root: { kind: 'assembly', spec: refsSpec(['x']) },
      x: { kind: 'assembly', spec: refsSpec(['y']) },
      y: { kind: 'assembly', spec: refsSpec(['x']) },
    })
    expect(await closureKey(cycle, 'x')).toBeUndefined()
    expect(await closureKey(cycle, 'y')).toBeUndefined()
    expect(await closureKey(cycle, 'root')).toBeUndefined()
  })

  it('moves a derive closure key when the deepest derived source changes', async () => {
    const deriveSpec = (source: string): DocumentSpec => ({
      features: [{ id: 'derive1', kind: 'derive_part', derive_part: { source } }],
    })
    const nodes = (cHash: string) => ({
      a: { kind: 'part', contentHash: 'a-h', spec: deriveSpec('b') },
      b: { kind: 'part', contentHash: 'b-h', spec: deriveSpec('c') },
      c: { kind: 'part', contentHash: cHash },
    })
    const first = await closureKey(fakeGraph(nodes('c-h')), 'a')
    expect(first).toBeDefined()
    expect(await closureKey(fakeGraph(nodes('c-h2')), 'a')).not.toBe(first)
    expect(await closureKey(fakeGraph(nodes('c-h')), 'a')).toBe(first)
  })

  it('gives undefined for a derive cycle and every ancestor of one', async () => {
    const deriveSpec = (source: string): DocumentSpec => ({
      features: [{ id: 'derive1', kind: 'derive_part', derive_part: { source } }],
    })
    const graph = fakeGraph({
      a: { kind: 'part', spec: deriveSpec('b') },
      b: { kind: 'part', spec: deriveSpec('a') },
      host: { kind: 'assembly', spec: refsSpec(['a']) },
    })
    expect(await closureKey(graph, 'a')).toBeUndefined()
    expect(await closureKey(graph, 'b')).toBeUndefined()
    expect(await closureKey(graph, 'host')).toBeUndefined()
  })

  it('refuses depth 33 and accepts depth 32', async () => {
    const chain = (edges: number): Record<string, FakeNode> => {
      const nodes: Record<string, FakeNode> = {}
      for (let i = 0; i <= edges; i++) {
        nodes[`d${i}`] = {
          kind: i === edges ? 'part' : 'assembly',
          spec: i === edges ? refsSpec() : refsSpec([`d${i + 1}`]),
        }
      }
      return nodes
    }
    expect(await closureKey(fakeGraph(chain(32)), 'd0')).toBeDefined()
    expect(await closureKey(fakeGraph(chain(33)), 'd0')).toBeUndefined()
  })

  it('folds the kind so a part and an assembly with the same text differ', async () => {
    const text = refsSpec(['leaf'])
    const partKey = await closureKey(fakeGraph({
      doc: { kind: 'part', contentHash: 'same', spec: text },
      leaf: { kind: 'part', contentHash: 'leaf-h' },
    }), 'doc')
    const assemblyKey = await closureKey(fakeGraph({
      doc: { kind: 'assembly', contentHash: 'same', spec: text },
      leaf: { kind: 'part', contentHash: 'leaf-h' },
    }), 'doc')
    expect(partKey).toBeDefined()
    expect(assemblyKey).toBeDefined()
    expect(partKey).not.toBe(assemblyKey)
  })

  it('pins the part and assembly wrappers to the closure cases', async () => {
    const part = await closureKey(fakeGraph({
      part: { kind: 'part', contentHash: 'part-h', spec: refsSpec([], ['f1', 'f2']) },
      f1: { kind: 'file', contentHash: 'f1-h' },
      f2: { kind: 'file', contentHash: 'f2-h' },
    }), 'part')
    expect(part).toBe(partBundleKey('part-h', ['f1-h', 'f2-h']))

    const childKeys = [partBundleKey('p1-h', []), partBundleKey('p2-h', [])]
    const assembly = await closureKey(fakeGraph({
      asm: { kind: 'assembly', contentHash: 'asm-h', spec: refsSpec(['p1', 'p2']) },
      p1: { kind: 'part', contentHash: 'p1-h' },
      p2: { kind: 'part', contentHash: 'p2-h' },
    }), 'asm')
    expect(assembly).toBe(assemblyBundleKey('asm-h', childKeys))
  })
})

describe('workspaceDocGraph', () => {
  it('caches parsed specs and treats trashed or unparsable documents as absent', async () => {
    let reads = 0
    const graph = workspaceDocGraph([
      { id: 'p', kind: 'document', docKind: 'part', contentHash: 'p-h' },
      { id: 't', kind: 'document', docKind: 'part', contentHash: 't-h', trashed: true },
      { id: 'bad', kind: 'document', docKind: 'part', contentHash: 'bad-h' },
      { id: 'f', kind: 'file', contentHash: 'f-h' },
    ], async (id) => {
      reads++
      if (id === 'p') return { kind: 'document', text: SAMPLE_STEP_PART }
      if (id === 'bad') return { kind: 'document', text: '[unparseable\n' }
      return { kind: 'document', text: 'kind: part\n' }
    })
    expect(graph.entry('t')).toEqual({ kind: 'part', contentHash: 't-h', trashed: true })
    expect(graph.entry('f')).toEqual({ kind: 'file', contentHash: 'f-h', trashed: false })
    expect(await graph.spec('p')).toEqual(parseYaml(SAMPLE_STEP_PART))
    expect(await graph.spec('p')).toEqual(parseYaml(SAMPLE_STEP_PART))
    expect(reads).toBe(1)
    expect(await graph.spec('t')).toBeNull()
    expect(await graph.spec('bad')).toBeNull()
  })
})

describe('rewriteRefs', () => {
  it('rewrites every reference class through the map and reports a change', () => {
    const spec = parseYaml([
      'kind: assembly',
      'label: kept',
      'features:',
      '  - id: f1',
      '    kind: part_instance',
      '    instance:',
      '      handle: h1',
      '      doc_id: part-a',
      '      doc_rev: 1',
      '  - id: f2',
      '    kind: import_step',
      '    label: kept too',
      '    file_id: file-a',
      '  - id: f3',
      '    kind: base_view',
      '    base_view:',
      '      source:',
      '        doc_id: part-b',
      '        kind: part',
      '',
    ].join('\n')) as DocumentSpec
    const idMap = new Map([
      ['part-a', 'part-new'],
      ['part-b', 'view-new'],
      ['file-a', 'file-new'],
    ])
    expect(rewriteRefs(spec, idMap)).toBe(true)
    expect(refsInSpec(spec)).toEqual({
      documents: ['part-new', 'view-new'],
      files: ['file-new'],
    })
    expect(spec.label).toBe('kept')
    const features = spec.features as DocumentSpec[]
    expect(Object.keys(features[0])).toEqual(['id', 'kind', 'instance'])
    expect(features[0].label).toBeUndefined()
    expect(features[1].label).toBe('kept too')
    expect((features[0].instance as DocumentSpec).handle).toBe('h1')
    expect((features[0].instance as DocumentSpec).doc_rev).toBe(1)
  })

  it('leaves a dangling reference and an absent path untouched and reports no change', () => {
    const spec = parseYaml([
      'kind: assembly',
      'features:',
      '  - id: f1',
      '    kind: part_instance',
      '    instance:',
      '      doc_id: outside-id',
      '  - id: f2',
      '    kind: part_instance',
      '  - id: f3',
      '    kind: import_step',
      '',
    ].join('\n')) as DocumentSpec
    const before = JSON.stringify(spec)
    expect(rewriteRefs(spec, new Map([['part-a', 'part-new']]))).toBe(false)
    expect(JSON.stringify(spec)).toBe(before)
    expect(refsInSpec(spec)).toEqual({ documents: ['outside-id'], files: [] })
  })

  it('rewrites a derive_part source through the same table', () => {
    const spec = {
      features: [
        { id: 'derive1', kind: 'derive_part', derive_part: { source: 'part-a', targets: ['@sk1'] } },
      ],
    }
    expect(rewriteRefs(spec, new Map([['part-a', 'part-new']]))).toBe(true)
    expect((spec.features[0].derive_part as DocumentSpec).source).toBe('part-new')
    expect(refsInSpec(spec)).toEqual({ documents: ['part-new'], files: [] })
  })

  it('treats an identity mapping as no change', () => {
    const spec = { features: [{ kind: 'import_step', file_id: 'file-a' }] }
    expect(rewriteRefs(spec, new Map([['file-a', 'file-a']]))).toBe(false)
  })
})
