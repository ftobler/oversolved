// @vitest-environment jsdom
//
// A section on an assembly face stands on the face where the part is drawn, so
// it follows a drag or a settle, and turns itself off when the face is gone.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { poseAnchorTable } from '@/kernel/anchorPose'
import { DEFAULT_SECTION_STATE, SECTION_SOURCE_GONE_REASON, useSectionStore } from '@/stores/sectionStore'
import type { Mesh3D, Transform3D } from '@/types/cad'
import { buildAnchorTable, type AnchorTable } from '@/utils/anchorGizmos'
import { makeTransform, quatFromAxisAngle, type Quat } from '@/utils/transform3d'
import { assemblySectionBounds } from '@/viewport/assemblySectionBounds'
import { useAssemblySectionFrame } from '@/viewport/useAssemblySectionFrame'
import { useSectionPipelineEffects } from '@/viewport/useSection'

const LOCAL = buildAnchorTable({
  inst_a: {
    top: { kind: 'plane', point: [1, 0, 2], axis: [0, 0, 1] },
    bore: { kind: 'cylinder',point: [0, 0, 0], axis: [0, 0, 1] },
  },
})
const posed = (pose: Transform3D) => poseAnchorTable(LOCAL, { inst_a: pose })
const NO_TURN: Quat = [0, 0, 0, 1]

function near(actual: readonly number[] | undefined, expected: readonly number[]): void {
  expect(actual).toBeDefined()
  expected.forEach((value, i) => expect(actual![i]).toBeCloseTo(value, 9))
}

beforeEach(() => {
  useSectionStore.setState({
    ...DEFAULT_SECTION_STATE, enabled: true, plane: { kind: 'mate_ref', ref: { part: 'inst_a', anchor: 'top' } },
  })
})
afterEach(() => {
  cleanup()
  useSectionStore.setState({ ...DEFAULT_SECTION_STATE })
})

describe('useAssemblySectionFrame', () => {
  it('gives the posed normal and point of the picked face, and follows the instance', () => {
    const { result, rerender } = renderHook(
      ({ anchors }) => useAssemblySectionFrame(anchors),
      { initialProps: { anchors: posed(makeTransform([10, 0, 0], quatFromAxisAngle([0, 1, 0], Math.PI / 2))) } },
    )
    // A quarter turn about Y takes +Z to +X and +X to -Z.
    near(result.current?.normal, [1, 0, 0])
    near(result.current?.point, [12, 0, -1])

    rerender({ anchors: posed(makeTransform([0, 5, 0], NO_TURN)) })
    near(result.current?.normal, [0, 0, 1])
    near(result.current?.point, [1, 5, 2])
  })

  it('refuses an anchor that is not a plane', () => {
    act(() => { useSectionStore.getState().setPlane({ kind: 'mate_ref', ref: { part: 'inst_a', anchor: 'bore' } }) })
    const { result } = renderHook(() => useAssemblySectionFrame(LOCAL))
    expect(result.current).toBeNull()
  })

  it('turns the section off with a reason when the face stops resolving', () => {
    const { rerender } = renderHook(
      ({ anchors }: { anchors: AnchorTable }) => {
        useSectionPipelineEffects(useAssemblySectionFrame(anchors), () => {})
      },
      { initialProps: { anchors: LOCAL as AnchorTable } },
    )
    expect(useSectionStore.getState().enabled).toBe(true)
    rerender({ anchors: {} })
    expect(useSectionStore.getState().enabled).toBe(false)
    expect(useSectionStore.getState().disabledReason).toBe(SECTION_SOURCE_GONE_REASON)
  })
})

describe('assemblySectionBounds', () => {
  const mesh: Mesh3D = { vertices: [[0, 0, 0], [2, 4, 6]], faces: [] }
  const group = (position: [number, number, number], visible = true, quaternion: Quat = NO_TURN) => ({
    position, quaternion, items: [{ mesh, visible }] as never,
  })

  it('measures each body where its group is drawn', () => {
    expect(assemblySectionBounds([group([10, 0, 0]), group([0, 0, 0])])).toEqual({ min: [0, 0, 0], max: [12, 4, 6] })
    const turned = assemblySectionBounds([group([0, 0, 0], true, quatFromAxisAngle([0, 0, 1], Math.PI / 2))])!
    near(turned.min, [-4, 0, 0])
    near(turned.max, [0, 2, 6])
  })

  it('skips a hidden body while another is in view, and is null with nothing', () => {
    expect(assemblySectionBounds([group([10, 0, 0], false), group([0, 0, 0])])!.max[0]).toBe(2)
    expect(assemblySectionBounds([group([10, 0, 0], false)])!.max[0]).toBe(12)
    expect(assemblySectionBounds([])).toBeNull()
  })
})
