// Always-on coverage for applyPartOperation's OCC-free control-flow branches
// (no boolean is reached, so no real OCC module is needed). The geometry-bearing
// add/cut/new paths are gated against Python in bodyOpsReal.test.ts.

import { describe, it, expect } from 'vitest'
import { HandleTable } from '../../occ/handleTable'
import { DisposeScope } from '../../occ/disposeScope'
import { applyPartOperation } from '../partOps'
import type { OccModule, OccShape } from '../../occ/occTypes'

// applyPartOperation never touches `oc` or `toolShape` on these branches.
const oc = null as unknown as OccModule
const toolShape = null as unknown as OccShape

describe('applyPartOperation OCC-free branches', () => {
  it('cut against an empty store with no target throws', () => {
    // A cut removes material from an existing part; with no part at all there
    // is nothing to cut into, so the feature is a named rebuild error. Neither
    // handle is touched.
    expect(() =>
      applyPartOperation(oc, new DisposeScope(), new HandleTable(), {
        toolShape,
        partStore: {},
        operation: 'cut',
        mergeTarget: null,
        partId: 'body_f',
        featureId: 'featF',
        sketchId: 'skF',
        opName: 'extrude',
      }),
    ).toThrow(/extrude: cut has no existing part to cut into; .*use operation: new to create one/)
  })

  it('cut against an empty store with a merge target keeps the unknown-target refusal', () => {
    // An explicit target is resolved before the empty-store rule, so it still
    // names the missing part instead of the missing store.
    expect(() =>
      applyPartOperation(oc, new DisposeScope(), new HandleTable(), {
        toolShape,
        partStore: {},
        operation: 'cut',
        mergeTarget: 'body_t',
        partId: 'body_f',
        featureId: 'featF',
        sketchId: 'skF',
        opName: 'extrude',
      }),
    ).toThrow(/extrude: merge target 'body_t' not found/)
  })

  it('cut with an unknown merge target throws', () => {
    const store = {
      body_t: {
        id: 'body_t',
        created_by: 'featT',
        modified_by: [],
        shape: null,
        sketch_id: '',
        brep_diff: null,
        profile_queries: [],
      },
    }
    expect(() =>
      applyPartOperation(oc, new DisposeScope(), new HandleTable(), {
        toolShape,
        partStore: store,
        operation: 'cut',
        mergeTarget: 'nope',
        partId: 'body_f',
        featureId: 'featF',
        sketchId: 'skF',
        opName: 'extrude',
      }),
    ).toThrow(/extrude: merge target 'nope' not found/)
  })

  it('cut skips a target body with no shape instead of dereferencing it', () => {
    // A target still in the store but not yet given a shape cannot be cut; the
    // loop must skip it and report the no-intersection failure rather than read
    // a null shape through the handle table.
    const store = {
      body_t: {
        id: 'body_t',
        created_by: 'featT',
        modified_by: [],
        shape: null,
        sketch_id: '',
        brep_diff: null,
        profile_queries: [],
      },
    }
    expect(() =>
      applyPartOperation(oc, new DisposeScope(), new HandleTable(), {
        toolShape,
        partStore: store,
        operation: 'cut',
        mergeTarget: 'body_t',
        partId: 'body_f',
        featureId: 'featF',
        sketchId: 'skF',
        opName: 'extrude',
      }),
    ).toThrow(/cut does not intersect any target part/)
  })

  it('an add that must extend existing material refuses an empty store', () => {
    // Extrude's flag: there is no body to add to, so the feature is a named
    // rebuild error rather than a silent first body. Neither handle is touched.
    expect(() =>
      applyPartOperation(oc, new DisposeScope(), new HandleTable(), {
        toolShape,
        partStore: {},
        operation: 'add',
        mergeTarget: null,
        partId: 'body_f',
        featureId: 'featF',
        sketchId: 'skF',
        opName: 'extrude',
        addRequiresExisting: true,
      }),
    ).toThrow(/extrude: add has no existing part to extend; use operation: new to create one/)
  })

  it('an add that must extend existing material refuses a store it reaches none of', () => {
    // A body entry with no shape is still a store key, so this takes the
    // "reaches no body" road rather than the empty-store one, and again before
    // any material is minted.
    const store = {
      body_t: {
        id: 'body_t',
        created_by: 'featT',
        modified_by: [],
        shape: null,
        sketch_id: '',
        brep_diff: null,
        profile_queries: [],
      },
    }
    expect(() =>
      applyPartOperation(oc, new DisposeScope(), new HandleTable(), {
        toolShape,
        partStore: store,
        operation: 'add',
        mergeTarget: null,
        partId: 'body_f',
        featureId: 'featF',
        sketchId: 'skF',
        opName: 'extrude',
        addRequiresExisting: true,
      }),
    ).toThrow(/extrude: add does not merge with any existing part/)
    expect(Object.keys(store)).toEqual(['body_t'])
  })

  it('add with a shape-less merge target fails loud instead of dropping the tool', () => {
    // The explicit merge target resolved but has no shape, so nothing can fuse.
    // The tool must not silently become its own body against an explicit target.
    const store = {
      body_t: {
        id: 'body_t',
        created_by: 'featT',
        modified_by: [],
        shape: null,
        sketch_id: '',
        brep_diff: null,
        profile_queries: [],
      },
    }
    expect(() =>
      applyPartOperation(oc, new DisposeScope(), new HandleTable(), {
        toolShape,
        partStore: store,
        operation: 'add',
        mergeTarget: 'body_t',
        partId: 'body_f',
        featureId: 'featF',
        sketchId: 'skF',
        opName: 'extrude',
      }),
    ).toThrow(/add could not fuse with any target part/)
  })
})
