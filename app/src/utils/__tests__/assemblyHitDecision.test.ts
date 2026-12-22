// T3: the one assembly highlight decision. The assembly equivalent of the part
// editor's highlightSymmetry test: hover and click must resolve the same
// primitive into their respective colour slots, and a gizmo handle occludes the
// entity behind it for both.

import { describe, it, expect } from 'vitest'
import {
  EDGE_LAYER_NAME, FACE_LAYER_NAME, FEATURE_HANDLE_LAYER_NAME, GIZMO_HANDLE_LAYER_NAME,
  ORIGIN_LAYER_NAME, PLANE_LAYER_NAME, VERTEX_LAYER_NAME,
} from '@/picking'
import { decideAssemblyHit, entityHitsOf, type AssemblyHit } from '@/utils/assemblyHitDecision'
import { buildAssemblySelectionGeometry } from '@/utils/assemblySelectionGeometry'
import type { AssemblyPickPart } from '@/utils/assemblyPick'

describe('decideAssemblyHit through the one layer set', () => {
  // The divergence the shared decision removes: hover and click used to resolve
  // over different layer sets, so the gizmo layer only occluded one of them.
  // Both are asserted against the same decision here, not against each other.
  for (const layer of [FACE_LAYER_NAME, EDGE_LAYER_NAME, VERTEX_LAYER_NAME, PLANE_LAYER_NAME, ORIGIN_LAYER_NAME]) {
    it(`names the top entity for both framings on layer '${layer}'`, () => {
      const decision = decideAssemblyHit([{ entityKey: 'k', layer }])
      expect(decision).toEqual({ gizmoHandle: null, sectionHandle: null, entityKey: 'k' })
      expect(decision.entityKey).toBe('k')
    })
  }

  it('a handle on top occludes the entity behind it for both framings', () => {
    const hits: AssemblyHit[] = [
      { entityKey: 'gizmo', layer: GIZMO_HANDLE_LAYER_NAME },
      { entityKey: 'k', layer: FACE_LAYER_NAME },
    ]
    const decision = decideAssemblyHit(hits)
    expect(decision.gizmoHandle).toBe('gizmo')
    expect(decision.entityKey).toBeNull()
    // A click resolving the old no-gizmo layer set would have named 'k'; the
    // shared decision is what makes both framings agree on null.
    expect(decision.entityKey).toBeNull()
  })

  it('reports a section handle as neither an entity nor a triad handle', () => {
    const hits: AssemblyHit[] = [
      { entityKey: 'fhandle:__section__:offset', layer: FEATURE_HANDLE_LAYER_NAME },
      { entityKey: 'k', layer: FACE_LAYER_NAME },
    ]
    expect(decideAssemblyHit(hits)).toEqual({
      gizmoHandle: null, sectionHandle: 'fhandle:__section__:offset', entityKey: null,
    })
  })

  it('strips both handle kinds from what the mate picker sees', () => {
    const face: AssemblyHit = { entityKey: 'k', layer: FACE_LAYER_NAME }
    expect(entityHitsOf([
      { entityKey: 'gizmo', layer: GIZMO_HANDLE_LAYER_NAME },
      { entityKey: 'fhandle:__section__:offset', layer: FEATURE_HANDLE_LAYER_NAME },
      face,
    ])).toEqual([face])
  })

  it('an empty hit list names nothing in either framing', () => {
    const decision = decideAssemblyHit([])
    expect(decision.entityKey).toBeNull()
    expect(decision.gizmoHandle).toBeNull()
  })

  it('the top entity wins, not a lower one', () => {
    const hits: AssemblyHit[] = [
      { entityKey: 'top', layer: EDGE_LAYER_NAME },
      { entityKey: 'below', layer: FACE_LAYER_NAME },
    ]
    const decision = decideAssemblyHit(hits)
    expect(decision.entityKey).toBe('top')
  })
})

// One face with two triangles, the minimal pick body that lights a primitive.
function part(): AssemblyPickPart {
  return {
    handle: 'B',
    partKey: 'B',
    faces: {
      positions: new Float32Array([
        0, 0, 0, 1, 0, 0, 0, 1, 0,
        2, 0, 0, 3, 0, 0, 2, 1, 0,
      ]),
      triangleToFace: new Uint32Array([0, 0]),
      faceQueries: ['k'],
    },
    edges: null,
    vertices: null,
    faceBoundaries: null,
  }
}

describe('assembly highlight geometry parity', () => {
  // The regression pin: the same primitive must light the selected and hovered
  // slots identically, the parity the part editor's highlightSymmetry test
  // locks for its two builders.
  it('the same primitive lights the selected and hovered slots', () => {
    const selected = buildAssemblySelectionGeometry([part()], new Set(['k']), null)
    const hovered = buildAssemblySelectionGeometry([part()], new Set(), 'k')
    expect(selected.selectedFaces.length).toBeGreaterThan(0)
    expect(hovered.hoveredFaces.length).toBeGreaterThan(0)
    // Same triangles, different colour slot: the decision feeds one build shape.
    expect(Array.from(hovered.hoveredFaces)).toEqual(Array.from(selected.selectedFaces))
  })
})
