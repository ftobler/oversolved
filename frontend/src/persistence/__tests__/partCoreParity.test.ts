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

describeReal('part-core parity', () => {
  const wasm = partParityOps()

  it('covers every corpus case the manifest names', () => {
    const labels = new Set(CORPUS.map(entry => entry.label))
    const missing = Object.keys(MANIFEST.cases).filter(name => !labels.has(name))
    expect(missing).toEqual([])
  })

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

  it('round-trips the empty and current documents', () => {
    const part: PartDoc = { version: 1, kind: 'part', features: [] }
    checkPartDocParity(wasm, 'empty part', part)
    const assembly: AssemblyDoc = { version: 1, kind: 'assembly', features: [] }
    checkAssemblyDocParity(wasm, 'empty assembly', assembly)
    expect(loadAssemblyDoc(assembly).ok).toBe(true)
  })
})
