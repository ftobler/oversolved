// The bridge's cross-family contracts: the finite-number gate on every ported
// payload, the array-identity rule the session's no-op and undo comparisons
// rely on, and the two small Rust tables the drive and the naming code read.
import { describe, it, expect } from 'vitest'
import type { PartDoc } from '@/types/cad'
import { applyPortedMutation, applyPortedMutationReport, reconcile } from '@/session/partMutationBridge'
import { getIdSource, setIdScope, setIdSource } from '@/utils/yamlMutations/helpers'
import { mutationHandlers } from '@/hooks/mutationDispatch'
import { PICK_FIELD_NAMES } from '@/utils/yamlMutations/featureAdmin'
import { CONSTRAINTS } from '@/registry/constraintRegistry'
import { constraintEntityKindGroups } from '@/utils/constraintApplicability'
import { makeDoc, makeSketch } from '@/utils/core/testFixture'
import { entityDisplayName } from '@/utils/core/displayNames'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'

function planeDoc(): PartDoc {
  return makeDoc({ id: 'p1', kind: 'plane', definition: { mode: 'offset', offset: 5 } })
}

function planeOffset(doc: PartDoc): unknown {
  const feature = doc.features?.find(feature => feature.id === 'p1') as
    | { definition?: { offset?: unknown } }
    | undefined
  return feature?.definition?.offset
}

// `Number('1e999')` overflows to Infinity: the drive's JSON parser would reject
// the literal, but the editor can hand a computed value to the dispatch path.
const OVERFLOW = Number('1e999')

describe('the finite-number gate on the dispatch path', () => {
  it.each([Number.NaN, Number.POSITIVE_INFINITY, OVERFLOW])(
    'refuses a non-finite plane definition value (%s) before the crossing',
    value => {
      const doc = planeDoc()
      mutationHandlers.set_plane_definition_field(doc, {
        type: 'set_plane_definition_field', featureId: 'p1', field: 'offset', value,
      })
      expect(planeOffset(doc)).toBe(5)
    },
  )

  it.each([Number.NaN, Number.POSITIVE_INFINITY, OVERFLOW])(
    'refuses a non-finite part style value (%s) before the crossing',
    value => {
      const doc = makeDoc()
      mutationHandlers.set_part_transparency(doc, {
        type: 'set_part_transparency', bodyId: 'body_1', transparency: value,
      })
      expect(doc.part_style).toBeUndefined()
    },
  )

  it('refuses a nested non-finite plane origin before the crossing', () => {
    const doc = makeDoc()
    mutationHandlers.add_plane(doc, {
      type: 'add_plane', featureId: 'p1',
      definition: { mode: 'origin_rotation', origin: [Number.NaN, 0, 0] },
    })
    expect(doc.features).toHaveLength(0)
  })
})

describe('the array-identity contract', () => {
  it('keeps an untouched feature object identical when a feature is added', () => {
    const doc = makeDoc(makeSketch('s1', { entities: [{ id: 'l1', kind: 'line' }] }))
    const first = doc.features![0]
    applyPortedMutation(doc, { type: 'add_sketch', featureId: 's2' })
    expect(doc.features).toHaveLength(2)
    expect(doc.features![0]).toBe(first)
  })

  it('keeps the surviving feature objects identical when one is deleted', () => {
    const doc = makeDoc(
      makeSketch('s1', { entities: [{ id: 'l1', kind: 'line' }] }),
      makeSketch('s2', { entities: [{ id: 'l2', kind: 'line' }] }),
      makeSketch('s3', { entities: [{ id: 'l3', kind: 'line' }] }),
    )
    const [first, , third] = doc.features!
    applyPortedMutation(doc, { type: 'delete_feature', featureId: 's2' })
    expect(doc.features).toHaveLength(2)
    expect(doc.features![0]).toBe(first)
    expect(doc.features![1]).toBe(third)
  })

  it('keeps an untouched feature object identical when the log is reordered', () => {
    const doc = makeDoc(
      { id: 'Origin', kind: 'origin' },
      { id: 'Top', kind: 'plane' },
      { id: 'Front', kind: 'plane' },
      { id: 'Right', kind: 'plane' },
      makeSketch('s1', { entities: [{ id: 'l1', kind: 'line' }] }),
      makeSketch('s2', { entities: [{ id: 'l2', kind: 'line' }] }),
      makeSketch('s3', { entities: [{ id: 'l3', kind: 'line' }] }),
    )
    const first = doc.features![4]
    const second = doc.features![5]
    const third = doc.features![6]
    applyPortedMutation(doc, { type: 'reorder_features', featureId: 's3', toIndex: 4 })
    expect(doc.features![4]).toBe(third)
    expect(doc.features![5]).toBe(first)
    expect(doc.features![6]).toBe(second)
  })

  it('reconciles a nested definition object in place', () => {
    const doc = planeDoc()
    const feature = doc.features![0] as { definition?: { offset?: unknown } }
    const definition = feature.definition
    applyPortedMutation(doc, {
      type: 'set_plane_definition_field', featureId: 'p1', field: 'offset', value: 7,
    })
    expect(doc.features![0]).toBe(feature)
    expect(feature.definition).toBe(definition)
    expect(feature.definition?.offset).toBe(7)
  })

  it('drops a duplicate id row and keeps the last one consistent', () => {
    const target = {
      features: [{ id: 'x', value: 1 }, { id: 'x', value: 2 }, { id: 'y', value: 3 }],
    }
    reconcile(target, { features: [{ id: 'x', value: 9 }, { id: 'y', value: 3 }] })
    expect(target.features).toEqual([{ id: 'x', value: 9 }, { id: 'y', value: 3 }])
  })

  // Regression (fuzz cap pin, seed 13): a refused fillet_corners on a doc with
  // two features both `f1` came back key-sorted for the first duplicate, so a
  // step that wrote nothing changed the JSON and earned an undo entry.
  it('pairs duplicate id rows in order and keeps each one key order', () => {
    const first = { id: 'f1', kind: 'fillet', fillet: { radius: 1 } }
    const second = { id: 'f1', kind: 'fillet', fillet: { radius: 2 } }
    const target = { features: [first, second] }
    const before = JSON.stringify(target)
    reconcile(target, JSON.parse(JSON.stringify({
      features: [
        { fillet: { radius: 1 }, id: 'f1', kind: 'fillet' },
        { fillet: { radius: 2 }, id: 'f1', kind: 'fillet' },
      ],
    })))
    expect(JSON.stringify(target)).toBe(before)
    expect(target.features[0]).toBe(first)
    expect(target.features[1]).toBe(second)
  })

  it('does not leak a write between aliased keys', () => {
    const shared = { value: 1 }
    const target: { a: unknown; b: unknown } = { a: shared, b: shared }
    reconcile(target, { a: { value: 1, extra: true }, b: { value: 1 } })
    expect(target.a).toEqual({ value: 1, extra: true })
    expect(target.b).toEqual({ value: 1 })
    expect(target.a).not.toBe(target.b)
  })

  // The Rust map is sorted, so a multi-entity add (mirror, pattern, paste)
  // returns its `initial` blocks in id order; a reader walking
  // `Object.entries(initial)` expects creation order, which is the row order.
  it('adds new initial blocks in entity row order, existing or fresh', () => {
    const rows = [{ id: 'a', kind: 'line' }, { id: 'zz', kind: 'line' }, { id: 'b', kind: 'line' }]
    const sorted = { a: [1], b: [3], zz: [2] }
    const held = { entities: [rows[0]], initial: { a: [1] } }
    reconcile(held, { entities: rows, initial: sorted })
    expect(Object.keys(held.initial)).toEqual(['a', 'zz', 'b'])
    const bare: { entities?: unknown; initial?: unknown } = {}
    reconcile(bare, { entities: rows, initial: sorted })
    expect(Object.keys(bare.initial as object)).toEqual(['a', 'zz', 'b'])
  })
})

describe('the Rust tables the TypeScript side reads', () => {
  it('offers the same pick-field key set as the drive rule', () => {
    const engine = loadDocWasmNode()?.PartEngine
    expect(engine?.pick_field_names, 'run `just wasm`').toBeDefined()
    expect(JSON.parse(engine!.pick_field_names!())).toEqual([...PICK_FIELD_NAMES])
  })

  it('names constraint kinds with the registry labels', () => {
    // A Rust refusal (freeze_projection) says `projection 2` the way the UI
    // does; a relabel in the registry must reach the Rust table too.
    const engine = loadDocWasmNode()?.PartEngine
    expect(engine?.constraint_kind_words, 'run `just wasm`').toBeDefined()
    const expected = Object.fromEntries(CONSTRAINTS.map(def => [def.kind, def.label.toLowerCase()]))
    expect(JSON.parse(engine!.constraint_kind_words!())).toEqual(expected)
  })

  it('judges add_constraint picks by the TypeScript constraint registry', () => {
    // The Rust shape rules read label, arity and kind groups from their own
    // table; a new kind, relabel or group here must reach that table too.
    const engine = loadDocWasmNode()?.PartEngine
    expect(engine?.constraint_registry, 'run `just wasm`').toBeDefined()
    const expected = Object.fromEntries(CONSTRAINTS.map(def => [def.kind, {
      label: def.label,
      operands: def.operands,
      groups: constraintEntityKindGroups(def.kind) ?? [],
    }]))
    expect(JSON.parse(engine!.constraint_registry!())).toEqual(expected)
  })

  it.each(['line', 'circle', 'arc', 'ellipse', 'spline', 'fit_spline', 'point', 'project'])(
    'names a %s entity in a refusal the way the entity registry does',
    kind => {
      const source = makeSketch('s1', { entities: [{ id: 'src', kind }] })
      const consumer = makeSketch('s2', {
        constraints: [{ id: 'p1', kind: 'projection', target: '$t', source: '@s1/src' }],
      })
      const doc = makeDoc(
        { id: 'Origin', kind: 'origin' },
        { id: 'Top', kind: 'plane' },
        { id: 'Front', kind: 'plane' },
        { id: 'Right', kind: 'plane' },
        source,
        consumer,
      )
      const expected = entityDisplayName(source, 'src')
      expect(expected).not.toBeNull()
      let message = ''
      try {
        applyPortedMutation(doc, { type: 'reorder_features', featureId: 's2', before: 's1' })
      } catch (error) {
        message = (error as Error).message
      }
      expect(message).toContain(`projects ${expected}`)
    },
  )
})

describe('ids a Rust reducer mints', () => {
  // The drive's seeded source and the session's per-apply id scope only hold if
  // a Rust reducer draws through `randomId`, exactly as the TypeScript applier
  // did: a journal replay or a chunked drive run must mint the same ids.
  it('draws from the installed id source and redraws past the id scope', () => {
    const draws = ['taken', 'fresh', 'unused']
    const seen: number[] = []
    const previousSource = getIdSource()
    setIdSource(bytes => {
      seen.push(bytes)
      return draws.shift() ?? 'exhausted'
    })
    const previousScope = setIdScope(new Set(['taken']))
    try {
      const doc = makeDoc(makeSketch('s1'))
      const added = applyPortedMutationReport(doc, {
        type: 'add_entity', featureId: 's1', kind: 'line', params: [0, 0, 2, 0],
      })
      expect(added).toBe('fresh')
      expect(seen).toEqual([12, 12])
      const sketch = doc.features?.find(feature => feature.id === 's1') as
        | { entities?: Array<{ id: string }> }
        | undefined
      expect(sketch?.entities?.map(entity => entity.id)).toEqual(['fresh'])
    } finally {
      setIdScope(previousScope)
      setIdSource(previousSource)
    }
  })

  it('reports null for a refused add and mints nothing', () => {
    const seen: number[] = []
    const previousSource = getIdSource()
    setIdSource(bytes => {
      seen.push(bytes)
      return 'never'
    })
    try {
      const doc = makeDoc(makeSketch('s1'))
      const added = applyPortedMutationReport(doc, {
        type: 'add_entity', featureId: 's1', kind: 'line', params: [1, 1, 1, 1],
      })
      expect(added).toBeNull()
      expect(seen).toEqual([])
    } finally {
      setIdSource(previousSource)
    }
  })

  it('rethrows a throw from the id source instead of refusing the change', () => {
    // An exhausted redraw is an invariant failure (failLoud), and it stayed one
    // while the applier was TypeScript; the Rust crossing must not fold it
    // into a MutationRefusal the caller would show as a user message.
    const previousSource = getIdSource()
    const boom = new Error('id source exhausted')
    setIdSource(() => {
      throw boom
    })
    try {
      const doc = makeDoc(makeSketch('s1'))
      const before = JSON.stringify(doc)
      expect(() => applyPortedMutationReport(doc, {
        type: 'add_entity', featureId: 's1', kind: 'line', params: [0, 0, 2, 0],
      })).toThrow(boom)
      expect(JSON.stringify(doc)).toBe(before)
    } finally {
      setIdSource(previousSource)
    }
  })
})
