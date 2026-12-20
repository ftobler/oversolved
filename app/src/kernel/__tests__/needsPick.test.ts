// @vitest-environment node
//
// An unstarted feature throws the typed NeedsPickError from its leaf, and the
// builder records the incomplete `needs_pick` verdict with the message as its
// warning, never an exception. These features all fail before any OCC work, so
// a null kernel drives them.
import { describe, it, expect } from 'vitest'
import { build } from '../builder'
import { makeDeps } from '../builderTestUtils'
import { createFeatureSolver } from '../solverRegistry'
import { NeedsPickError } from '../errors'
import { resolvePatternAxis } from '../features/circularPattern'
import { buildCurvePatternCopies, resolveNormalRef } from '../features/curvePattern'
import { solveInstancePattern } from '../features/instancePattern'
import { resolvePatternDirection } from '../features/linearPattern'
import { solveFeaturePattern } from '../features/patternFeature'
import { solveRevolve } from '../features/revolve'
import { solveSweep } from '../features/sweep'
import { solveMirror } from '../features/transformMirror'
import { HandleTable } from '../occ/handleTable'
import { Repository } from '../query'
import type { PartSolid } from '../types3d'

const deps = makeDeps({
  trySolveFeature: createFeatureSolver(null as never, null as never, new HandleTable()),
})

function shapedPart(id: string): PartSolid {
  return {
    id,
    created_by: 'ex',
    modified_by: [],
    shape: 1 as never,
    sketch_id: 'sk',
    brep_diff: null,
    profile_queries: [],
  }
}

const emptyFeatures: Array<[id: string, kind: string, spec: Record<string, unknown>]> = [
  ['bo_u', 'boolean', { boolean: { operation: 'union', target: '', tools: [] } }],
  ['bo_s', 'boolean', { boolean: { operation: 'subtract', target: '', tools: [] } }],
  ['bo_i', 'boolean', { boolean: { operation: 'intersect', target: '', tools: [] } }],
  ['ex1', 'extrude', { extrude: { sketch: [], distance: 10 } }],
  ['rev1', 'revolve', { revolve: { sketch: [], angle: 360 } }],
  ['sw1', 'sweep', { sweep: { sketch: [], path: [] } }],
  ['wr1', 'wrap', { wrap: { sketch: '', height: 1 } }],
  ['fl1', 'fillet', { fillet: { edges: [], radius: 1 } }],
  ['ch1', 'chamfer', { chamfer: { edges: [], distance: 1 } }],
  ['sh1', 'shell', { shell: { faces: [], thickness: 1 } }],
  ['mf1', 'move_face', { move_face: { faces: [], distance: 1 } }],
  ['df1', 'delete_face', { delete_face: { faces: [] } }],
  ['h1', 'hole', { hole: { sketch: '' } }],
  ['tr1', 'transform', { transform: { bodies: [] } }],
  ['mi1', 'mirror', { mirror: { subject: 'body', body: '', plane: '' } }],
  ['mif1', 'mirror', { mirror: { subject: 'feature', source_features: [], plane: '' } }],
  ['lp1', 'linear_pattern', { linear_pattern: { subject: 'body', source_body: '' } }],
  ['cp1', 'circular_pattern', { circular_pattern: { subject: 'body', source_body: '' } }],
  ['cu1', 'curve_pattern', { curve_pattern: { subject: 'body', source_body: '', path: [] } }],
  ['ip1', 'instance_pattern', { instance_pattern: { subject: 'body', source_body: '', targets: [] } }],
  ['sp1', 'split', { split: { bodies: [], plane: '' } }],
  ['hx1', 'helix', { helix: { reference: '' } }],
  ['sm1', 'sheet_metal_start', { sheet_metal_start: { fixed_face: '' } }],
  ['ef1', 'sheet_edge_flange', { sheet_edge_flange: { edges: [] } }],
  ['sb1', 'sheet_bend', { sheet_bend: { line: '' } }],
]

describe('needs_pick feature status', () => {
  it('reports needs_pick for every empty required pick, with no exception', () => {
    const response = build(
      { features: emptyFeatures.map(([id, kind, spec]) => ({ id, kind, ...spec })) },
      {},
      deps,
    )
    for (const [id] of emptyFeatures) {
      const result = response.result[id] as { status?: unknown; exception?: unknown; solver_warning?: unknown }
      expect(result.status, `${id}: ${String(result.exception ?? result.solver_warning ?? '')}`).toBe('needs_pick')
      expect(result.exception, id).toBeUndefined()
      expect(typeof result.solver_warning, id).toBe('string')
      expect(String(result.solver_warning).length, id).toBeGreaterThan(0)
    }
  })

  it('keeps a partially filled boolean a plain build problem', () => {
    const response = build(
      { features: [{ id: 'bo1', kind: 'boolean', boolean: { operation: 'union', target: 'body_t', tools: [] } }] },
      {},
      deps,
    )
    expect(response.result.bo1).toMatchObject({
      status: 'exception',
      exception: 'boolean: pick at least one tool part to join',
    })
  })

  it('throws NeedsPickError for an empty feature-pattern source list', () => {
    expect(() => solveFeaturePattern(
      null as never, null as never, null as never,
      { id: 'mi1', kind: 'mirror' },
      { subject: 'feature', source_features: [], plane: '' },
      new Repository(), {}, {},
      { variables: {}, laterVariables: {} },
      [], [],
      {},
      { noun: 'mirror', opName: 'mirror' },
    )).toThrow(NeedsPickError)
  })
})

describe('converted later required-pick sites', () => {
  it('linear pattern direction is required', () => {
    const repo = new Repository()
    expect(() => resolvePatternDirection('', undefined, false, 'direction', repo, null))
      .toThrow(NeedsPickError)
    expect(() => resolvePatternDirection('', undefined, true, 'direction 2', repo, null))
      .toThrow(NeedsPickError)
  })

  it('circular pattern axis is required', () => {
    expect(() => resolvePatternAxis('', undefined, undefined, new Repository(), {}))
      .toThrow(NeedsPickError)
  })

  it('curve pattern path and normal_ref are required', () => {
    const repo = new Repository()
    expect(() => buildCurvePatternCopies(
      null as never, null as never, { count: 1, path: [] }, repo, {},
    )).toThrow(NeedsPickError)
    expect(() => resolveNormalRef('', repo, {})).toThrow(NeedsPickError)
    expect(() => buildCurvePatternCopies(
      null as never, null as never,
      { count: 1, path: ['@sk'], orientation: 'normal_to', normal_ref: '' },
      repo, {},
    )).toThrow(NeedsPickError)
  })

  it('mirror plane is required for both subjects', () => {
    expect(() => solveMirror(
      null as never, null as never, null as never,
      { id: 'm', mirror: { subject: 'body', body: 'body_s', plane: '' } },
      new Repository(), { body_s: shapedPart('body_s') },
    )).toThrow(NeedsPickError)
    expect(() => solveMirror(
      null as never, null as never, null as never,
      { id: 'm', mirror: { subject: 'feature', source_features: ['@ex'], plane: '' } },
      new Repository(), {},
    )).toThrow(NeedsPickError)
  })

  it('revolve profile is required even after an axis pick', () => {
    expect(() => solveRevolve(
      null as never, null as never, null as never,
      { id: 'r', revolve: { sketch: [], angle: 360, axis: '@builtin_plane_front' } },
      new Repository(), {},
    )).toThrow(NeedsPickError)
  })

  it('sweep path is required even after a profile pick', () => {
    expect(() => solveSweep(
      null as never, null as never, null as never,
      { id: 's', sweep: { sketch: ['@sk'], path: [] } },
      new Repository(), {},
    )).toThrow(NeedsPickError)
  })

  it('instance pattern targets are required after the source part is picked', () => {
    expect(() => solveInstancePattern(
      null as never, null as never, null as never,
      { id: 'ip', instance_pattern: { subject: 'body', source_body: 'body_s', operation: 'new', targets: [] } },
      new Repository(), { body_s: shapedPart('body_s') },
    )).toThrow(NeedsPickError)
  })
})
