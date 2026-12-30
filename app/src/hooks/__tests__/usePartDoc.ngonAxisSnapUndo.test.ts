// @vitest-environment jsdom
//
// An axis-snapped n-gon click emits the shape and its spoke constraint as one
// gesture batch, so one undo removes both and redo restores both.

import { describe, it, expect, vi } from 'vitest'
import type { PartDoc } from '@/types/cad'
import { computeDrawClick, type DrawSnapState } from '@/utils/geometry/drawLogic'
import { runPartTranscript } from './historyTranscript'

vi.mock('@/hooks/useDocumentState', async () => {
  const { documentStateMock } = await import('./usePartDoc.undoHarness')
  return documentStateMock()
})

vi.mock('@/hooks/useSolver', async () => {
  const { solverMock } = await import('./usePartDoc.undoHarness')
  return solverMock()
})

function emptySketchDoc(): PartDoc {
  return {
    features: [{
      id: 'sk', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [], initial: {}, constraints: [],
    }],
  }
}

describe('usePartDoc n-gon axis snap history', () => {
  it('one undo removes the n-gon and its spoke constraint, and redo restores both', () => {
    const pre = emptySketchDoc()
    const snap: DrawSnapState = {
      hoveredVertexId: null,
      hoveredVertexPosition: null,
      hoveredSnapKind: null,
      hoveredSelectionId: null,
      drawSnapRefs: [],
      alignmentSnapPoint: [0, 0],
      alignmentSnapKind: 'kinda_horizontal',
      ngonSides: 6,
    }
    const ids = ['L0', 'L1', 'L2', 'L3', 'L4', 'L5', 'C']
    let next = 0
    const result = computeDrawClick('ngon', [[0, 0]], [8, 1], snap, 'sk', () => ids[next++])
    expect(result.mutations).toHaveLength(2)

    const snapshots: (PartDoc | null)[] = []
    const run = runPartTranscript(pre, [
      { kind: 'group', mutations: result.mutations },
      { kind: 'undo' },
      { kind: 'redo' },
    ], { onStep: doc => { snapshots.push(doc) } })

    const [forward, undone, redone] = snapshots
    const feature = forward?.features?.[0]
    if (feature?.kind !== 'sketch') throw new Error('expected sketch')
    const entities = feature.entities ?? []
    expect(entities.filter(entity => entity.kind === 'line')).toHaveLength(6)
    expect(entities.filter(entity => entity.kind === 'circle')).toHaveLength(1)
    expect(feature.constraints?.some(constraint => constraint.kind === 'ngon')).toBe(true)
    expect(feature.constraints?.some(constraint => constraint.kind === 'horizontal')).toBe(true)
    expect(undone).toEqual(pre)
    expect(redone).toEqual(forward)
    expect(run.undoLabels).toHaveLength(1)
    expect(run.redoLabels).toHaveLength(0)
  })
})
