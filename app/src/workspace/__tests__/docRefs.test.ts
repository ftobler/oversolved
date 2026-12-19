import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { REF_FIELDS, refsInSpec, rewriteRefs } from '../docRefs'
import { extractReferenceIds } from '../import'
import { fileIdsInSpec } from '@/persistence/fileRegistry/resolve'
import { ORACLE_DIR } from '@/oracle/corpus'
import { REGRESSIONS_DIR } from '@/regressions/corpus'
import { TRANSLATIONS_DIR } from '@/translations/corpus'

type DocumentSpec = Record<string, unknown>

// The three scans refsInSpec replaces, kept here as independent references for
// the parity check until those scans are deleted.
function oldPartDocIds(spec: DocumentSpec): string[] {
  const features = spec.features
  if (!Array.isArray(features)) return []
  const ids = new Set<string>()
  for (const f of features) {
    if (!f || typeof f !== 'object') continue
    const feature = f as DocumentSpec
    if (feature.kind === 'part_instance') {
      const instance = feature.instance
      if (!instance || typeof instance !== 'object') continue
      const id = (instance as DocumentSpec).doc_id
      if (typeof id === 'string' && id) ids.add(id)
      continue
    }
    if (feature.kind === 'base_view') {
      const view = feature.base_view
      if (!view || typeof view !== 'object') continue
      const source = (view as DocumentSpec).source
      if (!source || typeof source !== 'object') continue
      const id = (source as DocumentSpec).doc_id
      if (typeof id === 'string' && id) ids.add(id)
    }
  }
  return [...ids]
}

function oldFileIds(spec: DocumentSpec): string[] {
  const features = spec.features
  if (!Array.isArray(features)) return []
  const ids = new Set<string>()
  for (const f of features) {
    if (!f || typeof f !== 'object') continue
    const feature = f as DocumentSpec
    if (feature.kind !== 'import_step') continue
    const id = feature.file_id
    if (typeof id === 'string' && id) ids.add(id)
  }
  return [...ids]
}

function oldExtractIds(text: string): string[] {
  let raw: unknown
  try {
    raw = parseYaml(text)
  } catch {
    return []
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return []
  const spec = raw as DocumentSpec
  const ids = new Set<string>()
  for (const id of oldFileIds(spec)) ids.add(id)
  for (const id of oldPartDocIds(spec)) ids.add(id)
  return [...ids]
}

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

describe('REF_FIELDS', () => {
  it('names the three reference fields and their target classes', () => {
    expect(REF_FIELDS).toEqual([
      { kind: 'part_instance', path: ['instance', 'doc_id'], target: 'document' },
      { kind: 'base_view', path: ['base_view', 'source', 'doc_id'], target: 'document' },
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

  it('agrees with the three scans it replaces on the corpus and sample documents', () => {
    const corpus = corpusRecipes()
    expect(corpus.length).toBeGreaterThan(50)
    const texts = [...corpus, SAMPLE_ASSEMBLY, SAMPLE_DRAWING, SAMPLE_STEP_PART]
    for (const text of texts) {
      const spec = parseYaml(text) as DocumentSpec
      const refs = refsInSpec(spec)
      expect(refs.documents).toEqual([...new Set(oldPartDocIds(spec))].sort())
      expect(refs.files).toEqual([...new Set(oldFileIds(spec))].sort())
      const flat = [...new Set([...refs.documents, ...refs.files])].sort()
      expect(flat).toEqual([...new Set(oldExtractIds(text))].sort())
      // The three delegates agree with the table.
      expect(fileIdsInSpec(spec)).toEqual(refs.files)
      expect(extractReferenceIds(text)).toEqual(flat)
    }
    // The sample docs exercise all three reference classes.
    expect(refsInSpec(parseYaml(SAMPLE_ASSEMBLY) as DocumentSpec).documents)
      .toEqual(['part-a', 'part-b'])
    expect(refsInSpec(parseYaml(SAMPLE_DRAWING) as DocumentSpec).documents)
      .toEqual(['part-c'])
    expect(refsInSpec(parseYaml(SAMPLE_STEP_PART) as DocumentSpec).files)
      .toEqual(['file-1'])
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

  it('treats an identity mapping as no change', () => {
    const spec = { features: [{ kind: 'import_step', file_id: 'file-a' }] }
    expect(rewriteRefs(spec, new Map([['file-a', 'file-a']]))).toBe(false)
  })
})
