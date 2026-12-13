import { describe, it, expect } from 'vitest'
import { resolveDrawPressSnap } from '@/utils/geometry/drawPressSnap'
import type { Entity } from '@/types/cad'
import {
  EDGE_LAYER_NAME, FACE_LAYER_NAME, ORIGIN_LAYER_NAME, SKETCH_ENTITY_LAYER_NAME,
  SKETCH_VERTEX_LAYER_NAME, VERTEX_LAYER_NAME,
} from '@/picking/layerNames'

// The press snap is built from the id-buffer hit at the press pixel, never from
// the async store hover, so every drawing tool commits from the pixel the user
// pressed. These pin what each layer contributes to that snap.

const SKETCH: Record<string, Entity> = {
  L1: { start: [0, 0], end: [10, 0] } as Entity,
}
const GEO = { sketch: SKETCH }

describe('resolveDrawPressSnap', () => {
  it('carries a sketch vertex id and the position of the entity it names', () => {
    expect(resolveDrawPressSnap(
      { layer: SKETCH_VERTEX_LAYER_NAME, entityKey: 'vertex:S1:L1:end' },
      [0, 0],
      GEO,
    )).toEqual({
      hoveredVertexId: 'vertex:S1:L1:end',
      hoveredVertexPosition: [10, 0],
      hoveredSnapKind: 'vertex',
      hoveredSelectionId: 'vertex:S1:L1:end',
      hoveredPickKey: null,
    })
  })

  it('finds a foreign sketch vertex through the geometry it was handed', () => {
    expect(resolveDrawPressSnap(
      { layer: SKETCH_VERTEX_LAYER_NAME, entityKey: 'vertex:S2:L1:end' },
      [0, 0],
      { otherSketches: { S2: SKETCH } },
    ).hoveredVertexPosition).toEqual([10, 0])
  })

  it('publishes the active origin frame position for the origin marker', () => {
    expect(resolveDrawPressSnap(
      { layer: ORIGIN_LAYER_NAME, entityKey: '@builtin_origin' },
      [-37.5, 12.25],
      GEO,
    )).toEqual({
      hoveredVertexId: '@builtin_origin',
      hoveredVertexPosition: [-37.5, 12.25],
      hoveredSnapKind: 'vertex',
      hoveredSelectionId: '@builtin_origin',
      hoveredPickKey: null,
    })
  })

  it('reads a sketch curve hit as a selection only, with no vertex claim', () => {
    expect(resolveDrawPressSnap(
      { layer: SKETCH_ENTITY_LAYER_NAME, entityKey: 'entity:S1:L1' },
      [0, 0],
      GEO,
    )).toEqual({
      hoveredVertexId: null,
      hoveredVertexPosition: null,
      hoveredSnapKind: null,
      hoveredSelectionId: 'entity:S1:L1',
      hoveredPickKey: null,
    })
  })

  it('reads a B-rep hit as a selection only, which the project tool lowers', () => {
    expect(resolveDrawPressSnap(
      { layer: EDGE_LAYER_NAME, entityKey: '?4,4;@bxx@fyy:edge' },
      [0, 0],
      GEO,
    )).toEqual({
      hoveredVertexId: null,
      hoveredVertexPosition: null,
      hoveredSnapKind: null,
      hoveredSelectionId: '?4,4;@bxx@fyy:edge',
      hoveredPickKey: null,
    })
  })

  it('carries a B-rep hit pickKey into the paired hover field', () => {
    // The draw-press publish writes query and pickKey together, so the
    // highlight it leaves behind names the exact primitive the press resolved,
    // not just a sibling that shares the ancestral query.
    const snap = resolveDrawPressSnap(
      { layer: EDGE_LAYER_NAME, entityKey: '?4,4;@bxx@fyy:edge', pickKey: 'ex1/b0#edge#3' },
      [0, 0],
      GEO,
    )
    expect(snap.hoveredSelectionId).toBe('?4,4;@bxx@fyy:edge')
    expect(snap.hoveredPickKey).toBe('ex1/b0#edge#3')
  })

  it('normalises a hit whose pickKey equals its query to a null pair half', () => {
    // Planes, the origin, sketch surfaces and feature handles have no
    // per-primitive identity: the same rule the hover adapters apply.
    const snap = resolveDrawPressSnap(
      { layer: ORIGIN_LAYER_NAME, entityKey: '@builtin_origin', pickKey: '@builtin_origin' },
      [0, 0],
      GEO,
    )
    expect(snap.hoveredPickKey).toBeNull()
  })

  it('answers a miss with no snap and no selection', () => {
    expect(resolveDrawPressSnap(null, [0, 0], GEO)).toEqual({
      hoveredVertexId: null,
      hoveredVertexPosition: null,
      hoveredSnapKind: null,
      hoveredSelectionId: null,
      hoveredPickKey: null,
    })
  })

  type PartSnapEntry = Entity & { partSource?: { query: string; role: string; kind: string } }
  const PART: Record<string, PartSnapEntry> = {
    bv0: { x: 1, y: 2, partSource: { query: '?vp', role: 'point', kind: 'point' } },
    be0: {
      start: [0, 0], end: [10, 0],
      partSource: { query: '?ep', role: 'line', kind: 'line' },
    },
  }
  const PART_GEO = { otherSketches: { __body__b1: PART as Record<string, Entity> } }

  it('a body vertex hit publishes the projected position and the query', () => {
    expect(resolveDrawPressSnap(
      { layer: VERTEX_LAYER_NAME, entityKey: '?vp' },
      [0, 0],
      PART_GEO,
    )).toEqual({
      hoveredVertexId: '?vp',
      hoveredVertexPosition: [1, 2],
      hoveredSnapKind: 'vertex',
      hoveredSelectionId: '?vp',
      hoveredPickKey: null,
    })
  })

  it('a body edge hit resolves the foot of the press on the projected edge', () => {
    expect(resolveDrawPressSnap(
      { layer: EDGE_LAYER_NAME, entityKey: '?ep' },
      [0, 0],
      PART_GEO,
      [4, 3],
    )).toEqual({
      hoveredVertexId: null,
      hoveredVertexPosition: [4, 0],
      hoveredSnapKind: 'path',
      hoveredSelectionId: '?ep',
      hoveredPickKey: null,
    })
  })

  it('a face hit stays no snap even beside a body snap set', () => {
    expect(resolveDrawPressSnap(
      { layer: FACE_LAYER_NAME, entityKey: '?face' },
      [0, 0],
      PART_GEO,
      [4, 3],
    )).toMatchObject({
      hoveredVertexId: null,
      hoveredVertexPosition: null,
      hoveredSnapKind: null,
    })
  })

  it('keeps the vertex id when the entity cannot be resolved, without inventing a position', () => {
    // A ref the geometry does not hold still names the point; the click then
    // lands on the raw press point and the coincident pulls it onto the vertex.
    expect(resolveDrawPressSnap(
      { layer: SKETCH_VERTEX_LAYER_NAME, entityKey: 'vertex:S1:GONE:end' },
      [0, 0],
      GEO,
    )).toMatchObject({
      hoveredVertexId: 'vertex:S1:GONE:end',
      hoveredVertexPosition: null,
      hoveredSnapKind: 'vertex',
    })
  })
})
