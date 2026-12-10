// Feature visibility is reference geometry only. A body-producing feature is
// build history: a legacy `visible` flag on it is inert, the reducer refuses a
// new one, and hiding a sketch is still one undo entry each way. The body axis
// is `part_style` alone.
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act } from '@testing-library/react'
import { renderHookStrict } from '@/testing/renderHookStrict'
import { usePartDoc } from '@/hooks/usePartDoc'
import type { PartDoc, PartResult } from '@/types/cad'
import { getPartsToRender } from '@/utils/partRender'
import { docRef, resetHarness } from './usePartDoc.undoHarness'

vi.mock('@/hooks/useDocumentState', async () => {
  const { documentStateMock } = await import('./usePartDoc.undoHarness')
  return documentStateMock()
})

vi.mock('@/hooks/useSolver', async () => {
  const { solverMock } = await import('./usePartDoc.undoHarness')
  return solverMock()
})

const sweptDoc = (): PartDoc => ({
  version: 1,
  kind: 'part',
  features: [
    { id: 'sk1', kind: 'sketch' },
    { id: 'sw1', kind: 'sweep', sweep: { sketch: '$sk1', path: '$hx1' } },
  ],
} as unknown as PartDoc)

// The sweep created this body; its own `created_by` is the only link the body
// renderer reads, and the feature log no longer supplies a visibility axis.
const parts: Record<string, PartResult> = {
  body_sw1: {
    id: 'body_sw1',
    created_by: 'sw1',
    modified_by: [],
    mesh: { vertices: [], faces: [], face_data: [], face_queries: [] },
  } as unknown as PartResult,
}

const drawnParts = () => getPartsToRender(parts, docRef.current.features ?? [], undefined, undefined)
const featureOf = (id: string) => docRef.current.features!.find(f => f.id === id) as { visible?: boolean }

describe('feature visibility of reference geometry', () => {
  beforeEach(() => {
    resetHarness()
    docRef.current = sweptDoc()
  })

  it('draws the body of a sweep carrying a stale visible flag', () => {
    featureOf('sw1').visible = false
    expect(drawnParts()[0].visible).toBe(true)
  })

  it('refuses a visibility write on the sweep and records no undo entry', () => {
    const { result } = renderHookStrict(() => usePartDoc('u', { solveOnLoad: false }))
    const before = structuredClone(docRef.current)

    const answers: Array<{ ok: boolean; message?: string } | null> = []
    act(() => {
      answers.push(result.current.handleMutation({
        type: 'set_feature_visibility', featureId: 'sw1', visible: false,
      }) as { ok: boolean; message?: string } | null)
    })

    const refusal = answers[0]
    expect(refusal?.ok).toBe(false)
    expect(refusal?.message).toContain('Only a sketch, helix, plane or the origin')
    expect(docRef.current).toEqual(before)
    expect(result.current.undoStack).toHaveLength(0)
  })

  it('hides and shows a sketch as one undo entry each', () => {
    const { result } = renderHookStrict(() => usePartDoc('u', { solveOnLoad: false }))

    act(() => {
      result.current.handleMutation({ type: 'set_feature_visibility', featureId: 'sk1', visible: false })
    })
    expect(featureOf('sk1').visible).toBe(false)
    expect(result.current.undoStack).toHaveLength(1)

    act(() => {
      result.current.handleMutation({ type: 'set_feature_visibility', featureId: 'sk1', visible: true })
    })
    expect('visible' in featureOf('sk1')).toBe(false)
    // Hide and show are two real edits, not an idempotent no-op.
    expect(result.current.undoStack).toHaveLength(2)

    act(() => { result.current.handleUndo() })
    expect(featureOf('sk1').visible).toBe(false)
    expect(result.current.undoStack).toHaveLength(1)
  })
})
