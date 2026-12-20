// @vitest-environment node
//
// The phase-1 parity gate for the Rust part and assembly mirror: every
// regression corpus document, every oracle recipe, every stored historical
// fixture and every checked-in regression recipe loads through the same TS
// loader as the app, then survives the Rust deserialise/re-serialise byte for
// byte, with both hashes equal. A document the mirror cannot read fails by
// name.

import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { loadPartDoc, loadAssemblyDoc, loadPartDocText, loadAssemblyDocText } from '@/persistence/docSchema'
import {
  ALL_HISTORICAL_ASSEMBLY_DOCS,
  ALL_HISTORICAL_PART_DOCS,
} from '@/persistence/__fixtures__/historicalDocs'
import { listOracleCases } from '@/oracle/corpus'
import { partSpecFromText } from '@/utils/partExport'
import { authoredHashOf, docHashOf } from '@/drive/docHash'
import type { AssemblyDoc, PartDoc } from '@/types/cad'
import { pkgNodeExists, PKG_DOC } from '@/wasm-kernel/loadPkgNode'
import { checkAssemblyDocParity, checkPartDocParity, partParityOps } from '@/wasm-kernel/partParity'

const describeReal = pkgNodeExists(PKG_DOC) ? describe : describe.skip

const CORPUS = JSON.parse(
  readFileSync(join(__dirname, '../../wasm-kernel/regression-baseline.json'), 'utf8'),
) as Array<{ label: string; spec: Record<string, unknown> }>
const MANIFEST = JSON.parse(
  readFileSync(join(__dirname, '../../wasm-kernel/corpus-manifest.json'), 'utf8'),
) as { cases: Record<string, unknown> }

function regressionRecipes(): Array<{ name: string; recipe: string }> {
  const root = join(__dirname, '../../../regressions')
  return readdirSync(root)
    .filter(name => statSync(join(root, name)).isDirectory())
    .map(name => ({ name, recipe: readFileSync(join(root, name, 'recipe.yaml'), 'utf8') }))
}

function partFromCorpus(name: string, spec: Record<string, unknown>): PartDoc {
  const loaded = loadPartDoc(spec)
  if (!loaded.ok) throw new Error(`${name}: the loader refuses the corpus document (${loaded.error.field} ${loaded.error.message})`)
  return loaded.doc as PartDoc
}

describe('part-core parity coverage', () => {
  it('covers every corpus case the manifest names', () => {
    const labels = new Set(CORPUS.map(entry => entry.label))
    const missing = Object.keys(MANIFEST.cases).filter(name => !labels.has(name))
    expect(missing).toEqual([])
  })
})

describeReal('part-core parity', () => {
  const wasm = partParityOps()

  it('round-trips every regression corpus document', () => {
    const failures: string[] = []
    for (const entry of CORPUS) {
      try {
        checkPartDocParity(wasm, entry.label, partFromCorpus(entry.label, entry.spec))
      } catch (error) {
        failures.push((error as Error).message)
      }
    }
    expect(failures).toEqual([])
  })

  it('round-trips every checked-in regression recipe', () => {
    const failures: string[] = []
    for (const { name, recipe } of regressionRecipes()) {
      try {
        checkPartDocParity(wasm, name, partSpecFromText(recipe) as PartDoc)
      } catch (error) {
        failures.push((error as Error).message)
      }
    }
    expect(failures).toEqual([])
  })

  it('round-trips every oracle recipe', () => {
    const failures: string[] = []
    for (const oracleCase of listOracleCases()) {
      try {
        checkPartDocParity(wasm, oracleCase.name, partSpecFromText(oracleCase.recipe) as PartDoc)
      } catch (error) {
        failures.push((error as Error).message)
      }
    }
    expect(failures).toEqual([])
  })

  it('round-trips every stored historical part fixture', () => {
    const failures: string[] = []
    for (const fixture of ALL_HISTORICAL_PART_DOCS) {
      try {
        const loaded = loadPartDocText(fixture.text)
        if (!loaded.ok) throw new Error(`${fixture.name}: the loader refuses the fixture (${loaded.error.field} ${loaded.error.message})`)
        checkPartDocParity(wasm, fixture.name, loaded.doc as PartDoc)
      } catch (error) {
        failures.push((error as Error).message)
      }
    }
    expect(failures).toEqual([])
  })

  it('round-trips every stored historical assembly fixture', () => {
    const failures: string[] = []
    for (const fixture of ALL_HISTORICAL_ASSEMBLY_DOCS) {
      try {
        const loaded = loadAssemblyDocText(fixture.text)
        if (!loaded.ok) throw new Error(`${fixture.name}: the loader refuses the fixture (${loaded.error.field} ${loaded.error.message})`)
        checkAssemblyDocParity(wasm, fixture.name, loaded.doc as AssemblyDoc)
      } catch (error) {
        failures.push((error as Error).message)
      }
    }
    expect(failures).toEqual([])
  })

  it('pins the authored projection fixture in both hash forms', () => {
    // `initial`, `part_style`, a projection's `members`, `cast` and `dormant`,
    // and the resolved kind of a held entity are solver facts; `excluded` is
    // authored. Both fixtures are valid loader documents (a face projection is
    // targetless), and the two rows differ only in the derived fields, so
    // `doc_hash` moves and `authored_hash` must not, in both languages.
    const FACE = '?8;@u|e_abc:flatface'
    const TOKEN = 'u|e_abc'
    const MEMBER = 'proj_face.eabc'
    const authored: PartDoc = {
      version: 10,
      kind: 'part',
      features: [{
        id: 'sk1',
        kind: 'sketch',
        plane: '@builtin_plane_front',
        initial: { l1: [0, 0, 10, 0], p1: [0, 5, 0, 5] },
        entities: [{ id: 'l1', kind: 'line' }, { id: 'p1', kind: 'line' }],
        constraints: [
          { id: 'c1', kind: 'projection', target: '$p1', source: '?@ex1:flatface' },
          {
            id: 'proj_face', kind: 'projection', source: FACE,
            members: { [TOKEN]: MEMBER }, excluded: ['u|e_skip'],
            cast: { [TOKEN]: { kind: 'line', params: [0, 0, 10, 0] } },
            dormant: true,
          },
          { id: 'c2', kind: 'horizontal', a: '$l1' },
        ],
      }],
      part_style: { body_ex1: { color: '#4f8a8b', visible: true } },
    }
    const baked: PartDoc = {
      ...authored,
      features: [{
        ...authored.features![0],
        initial: { l1: [0, 0, 10, 0], p1: [0, 5, 0, 5], p2: [10, 10, 10, 10] },
        entities: [{ id: 'l1', kind: 'line' }, { id: 'p1', kind: 'circle' }],
        constraints: [
          { id: 'c1', kind: 'projection', target: '$p1', source: '?@ex1:flatface' },
          {
            id: 'proj_face', kind: 'projection', source: FACE,
            members: { [TOKEN]: MEMBER }, excluded: ['u|e_skip'],
            cast: { [TOKEN]: { kind: 'line', params: [5, 5, 15, 5] } },
          },
          { id: 'c2', kind: 'horizontal', a: '$l1' },
        ],
      }],
      part_style: { body_ex1: { color: '#123456' } },
    } as PartDoc
    expect(loadPartDoc(authored).ok).toBe(true)
    expect(loadPartDoc(baked).ok).toBe(true)
    checkPartDocParity(wasm, 'authored projection', authored)
    checkPartDocParity(wasm, 'baked projection', baked)
    expect(docHashOf(authored)).not.toBe(docHashOf(baked))
    expect(authoredHashOf(authored)).toBe(authoredHashOf(baked))
  })

  it('ignores the stored edit frame in both hash forms, in both languages', () => {
    const base: PartDoc = {
      version: 10,
      kind: 'part',
      features: [{
        id: 'sk1',
        kind: 'sketch',
        plane: '?8;@u|e_abc:flatface',
        initial: { l1: [0, 0, 10, 0] },
      }],
    }
    const framed: PartDoc = {
      ...base,
      features: [{
        ...base.features![0],
        edit_frame: {
          rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
          origin: [1, 2, 3],
        },
      }],
    } as PartDoc
    expect(loadPartDoc(base).ok).toBe(true)
    expect(loadPartDoc(framed).ok).toBe(true)
    checkPartDocParity(wasm, 'authored sketch', base)
    checkPartDocParity(wasm, 'framed sketch', framed)
    expect(docHashOf(framed)).not.toBe(docHashOf(base))
    expect(authoredHashOf(framed)).toBe(authoredHashOf(base))
  })

  it('round-trips a full and a minimal derive fixture in both hash forms', () => {
    const full: PartDoc = {
      version: 10,
      kind: 'part',
      features: [{
        id: 'dv1', kind: 'derive_part', label: 'Cutter',
        derive_part: {
          source: 'cutter-part', targets: ['@sk1', '?v1'], orientation: 'fixed',
          rotation: 90, flip: true, operation: 'subtract', target_body: '@body_ex1',
        },
      }],
    }
    const minimal: PartDoc = {
      version: 10,
      kind: 'part',
      features: [{ id: 'dv2', kind: 'derive_part', derive_part: { source: 'src' } }],
    }
    checkPartDocParity(wasm, 'full derive', full)
    checkPartDocParity(wasm, 'minimal derive', minimal)
    expect(docHashOf(full)).not.toBe(docHashOf(minimal))
    expect(authoredHashOf(full)).not.toBe(authoredHashOf(minimal))
  })

  it('round-trips the empty and current documents', () => {
    const part: PartDoc = { version: 1, kind: 'part', features: [] }
    checkPartDocParity(wasm, 'empty part', part)
    const assembly: AssemblyDoc = { version: 1, kind: 'assembly', features: [] }
    checkAssemblyDocParity(wasm, 'empty assembly', assembly)
    expect(loadAssemblyDoc(assembly).ok).toBe(true)
  })
})
