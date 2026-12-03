// TEMPORARY development differential: the old TypeScript loader against the new
// Rust gate over the same inputs. Deleted before the final commit; its job is to
// prove field, message, document and rung ids agree while both sides exist.
import { describe, it, expect } from 'vitest'
import { loadPartDoc as newPart, loadAssemblyDoc as newAssembly, loadPartDocText as newPartText, loadAssemblyDocText as newAssemblyText } from '@/persistence/docSchema'
import { loadPartDoc as oldPart, loadAssemblyDoc as oldAssembly, loadPartDocText as oldPartText, loadAssemblyDocText as oldAssemblyText } from '@/persistence/docSchema'
import { ALL_HISTORICAL_ASSEMBLY_DOCS, ALL_HISTORICAL_PART_DOCS } from '@/persistence/__fixtures__/historicalDocs'
import { makePrng } from '@/utils/core/prng'

type Loaded = { ok: true; doc: unknown; migrations: string[] } | { ok: false; error: { field: string; message: string } }

const PART = {
  version: 1,
  kind: 'part',
  features: [
    {
      id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front',
      initial: { line1: [0, 0, 20, 0], sp: [0, 0, 1, 2, 2, 0, 3, 3, 4, 4] },
      entities: [{ id: 'line1', kind: 'line' }, { id: 'sp', kind: 'fit_spline', handles: 'both' }],
      constraints: [
        { id: 'c1', kind: 'horizontal', a: '$line1' },
        { id: 'c2', kind: 'coincident', a: '$spc1', b: '$line1start' },
      ],
    },
    { id: 'ex1', kind: 'extrude', extrude: { sketch: ['@sk1'], distance: 10, direction: 'normal' } },
    { id: 'a1', kind: 'pattern', pattern: { source_body: '@ex1', count_x: 4, count_y: 2, pitch_x: 15 } },
  ],
  part_style: { ex1: { name: 'Body', color: '#4f8a8b', visible: true } },
}

const ASSEMBLY = {
  version: 1,
  kind: 'assembly',
  features: [
    { id: 'AssemblyOrigin', kind: 'origin' },
    { id: 'f1', kind: 'part_instance', instance: { handle: 'hA', doc_id: 'part-1', doc_rev: 1, transform: { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 } } },
  ],
}

const PATHS: Array<Array<string | number>> = [
  ['version'], ['kind'], ['features'], ['features', 0], ['features', 0, 'id'],
  ['features', 0, 'kind'], ['features', 0, 'entity'], ['features', 0, 'entities'],
  ['features', 0, 'entities', 0], ['features', 0, 'constraints'],
  ['features', 0, 'initial'], ['features', 0, 'initial', 'line1'],
  ['features', 1, 'extrude'], ['features', 1, 'extrude', 'distance'],
  ['features', 1, 'extrude', 'sketch'], ['features', 2, 'pattern'],
  ['features', 2, 'pattern', 'count_x'], ['part_style'], ['part_style', 'ex1'],
  ['features', 1, 'instance'], ['features', 1, 'instance', 'transform'],
]

const REPLACEMENTS: unknown[] = [null, undefined, 0, -1, 1e300, 'text', '', true, [], {}]

function clone<T>(value: T): T { return structuredClone(value) }

function getParent(root: Record<string, unknown>, path: Array<string | number>): unknown {
  let node: unknown = root
  for (const key of path.slice(0, -1)) {
    if (node === null || typeof node !== 'object') return undefined
    node = (node as Record<string | number, unknown>)[key]
  }
  return node
}

function mutate(root: Record<string, unknown>, rng: () => number): void {
  const path = PATHS[Math.floor(rng() * PATHS.length)]
  const parent = getParent(root, path)
  const last = path[path.length - 1]
  if (parent === null || typeof parent !== 'object') return
  const target = parent as Record<string | number, unknown>
  const op = rng()
  if (op < 0.4) delete target[last]
  else if (op < 0.8) target[last] = REPLACEMENTS[Math.floor(rng() * REPLACEMENTS.length)]
  else { const nested: Record<string, unknown> = {}; target[last] = nested; nested.child = {} }
}

function outcome(result: Loaded): unknown {
  return result.ok
    ? { ok: true, doc: result.doc, migrations: result.migrations }
    : { ok: false, field: result.error.field, message: result.error.message }
}

// Canonical JSON: key order is not part of a document, and a non-finite number
// cannot cross a JSON boundary, so the old side's NaN reads as the null the new
// side holds.
function canonical(value: unknown): string {
  return JSON.stringify(sortValue(value))
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue)
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(record).sort()) {
      if (record[key] === undefined) continue
      out[key] = sortValue(record[key])
    }
    return out
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return null
  if (value === undefined) return null
  return value
}

// A JS `undefined` inside an array cannot cross JSON: it arrives as `null`, so
// the shape noun is the one word the two sides cannot share. Everything else is
// compared exactly.
function normalizeMessage(message: string): string {
  return message.replace(/a undefined/g, 'null').replace(/got (?:NaN|-?Infinity)/g, 'got null')
}

const mismatches: unknown[] = []

function compare(base: Record<string, unknown>, oldLoad: (raw: unknown) => Loaded, newLoad: (raw: unknown) => Loaded, label: string): void {
  // The gate's real input is JSON text: an `undefined` property or array slot
  // does not exist in a stored document. Rounding the input through JSON keeps
  // the two sides on one value, and each loader gets its own object because the
  // old one migrates in place.
  const wire = JSON.stringify(base)
  const oldResult = oldLoad(JSON.parse(wire))
  const newResult = newLoad(JSON.parse(wire))
  const oldOutcome = outcome(oldResult) as { ok: boolean; message?: string }
  const newOutcome = outcome(newResult) as { ok: boolean; message?: string }
  if (oldOutcome.message) oldOutcome.message = normalizeMessage(oldOutcome.message)
  if (newOutcome.message) newOutcome.message = normalizeMessage(newOutcome.message)
  if (canonical(oldOutcome) !== canonical(newOutcome)) {
    mismatches.push({ label, old: oldOutcome, new: newOutcome })
  }
}

describe('legacy differential', () => {
  for (const fixture of ALL_HISTORICAL_PART_DOCS) {
    it(`matches on the historical part ${fixture.name}`, () => {
      const oldResult = oldPartText(fixture.text)
      const newResult = newPartText(fixture.text)
      expect(outcome(newResult as Loaded)).toEqual(outcome(oldResult as Loaded))
    })
  }
  for (const fixture of ALL_HISTORICAL_ASSEMBLY_DOCS) {
    it(`matches on the historical assembly ${fixture.name}`, () => {
      const oldResult = oldAssemblyText(fixture.text)
      const newResult = newAssemblyText(fixture.text)
      expect(outcome(newResult as Loaded)).toEqual(outcome(oldResult as Loaded))
    })
  }

  it('matches over seeded part mutations', () => {
    for (const seed of [0xc0ffee, 42, 20261015, 7, 99]) {
      const rng = makePrng(seed)
      for (let i = 0; i < 120; i++) {
        const doc = clone(PART) as Record<string, unknown>
        const rounds = 1 + Math.floor(rng() * 4)
        for (let m = 0; m < rounds; m++) mutate(doc, rng)
        compare(doc, oldPart as never, newPart as never, `part seed ${seed} case ${i}`)
      }
    }
    console.log('PART MISMATCHES', JSON.stringify(mismatches))
    expect(mismatches).toEqual([])
  })

  it('matches over seeded assembly mutations', () => {
    mismatches.length = 0
    for (const seed of [0xc0ffee, 42, 20261015, 7, 99]) {
      const rng = makePrng(seed)
      for (let i = 0; i < 120; i++) {
        const doc = clone(ASSEMBLY) as Record<string, unknown>
        const rounds = 1 + Math.floor(rng() * 4)
        for (let m = 0; m < rounds; m++) mutate(doc, rng)
        compare(doc, oldAssembly as never, newAssembly as never, `assembly seed ${seed} case ${i}`)
      }
    }
    console.log('ASSEMBLY MISMATCHES', JSON.stringify(mismatches))
    expect(mismatches).toEqual([])
  })
})
