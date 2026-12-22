// A vertex pick measures through its anchor. The store keeps anchors part-local;
// the readout poses them at the pose the facts were baked at and then applies the
// same settling offset the face and edge facts take, so a part a snap or a drag
// moved ahead of its solve measures where it is drawn: not where the solve left
// it, not at its part-frame coordinates, and not offset twice.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'

vi.mock('@/hooks/useAssemblyKernelMeasure', () => ({
  useAssemblyKernelMeasure: () => ({ lines: [], pending: false }),
}))
vi.mock('@/components/layout/MeasurementList', () => ({
  default: ({ measurements }: { measurements: string[] }) => (
    <div data-testid="readout">{measurements.join('|')}</div>
  ),
}))

import AssemblyMeasurementDisplay from '../AssemblyMeasurementDisplay'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA } from '@/stores/assemblyStore'
import { assemblyBuiltinEntityKey, assemblyEntityKey } from '@/utils/anchorCandidates'
import { buildAnchorTable } from '@/utils/anchorGizmos'
import { ASSEMBLY_FRONT_ID, ASSEMBLY_HANDLE } from '@/utils/assemblyBuiltins'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'

const VERT = assemblyEntityKey('p1', 0, 'vertex', 0)
const FRONT = assemblyBuiltinEntityKey(ASSEMBLY_FRONT_ID)

// The last solve put p1 5 mm up; the vertex sits 7 mm up in the part frame.
const SOLVED = { ...IDENTITY_TRANSFORM, tz: 5 }

beforeEach(() => {
  useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
  useAssemblyStore.setState({
    entityMateRefs: {
      [VERT]: [{ part: 'p1', anchor: 'a_v' }],
      [FRONT]: [{ part: ASSEMBLY_HANDLE, anchor: ASSEMBLY_FRONT_ID }],
    },
    localAnchors: buildAnchorTable({ p1: { a_v: { kind: 'point', point: [1, 2, 7], axis: [0, 0, 1] } } }),
    shapeFacts: {},
    transforms: { p1: SOLVED },
    pickGeometryPose: { p1: SOLVED },
    settlingOffsets: {},
    entitySelection: new Set([VERT, FRONT]),
  })
})

function readout(container: HTMLElement): string {
  return container.querySelector('[data-testid="readout"]')?.textContent ?? ''
}

describe('AssemblyMeasurementDisplay anchor picks', () => {
  it('measures a vertex at the solved pose when nothing settles', () => {
    const { container } = render(<AssemblyMeasurementDisplay />)
    expect(readout(container)).toBe('distance 12.000 mm')
  })

  it('measures a settling part\'s vertex where it is drawn, offset once', () => {
    useAssemblyStore.setState({ settlingOffsets: { p1: { ...IDENTITY_TRANSFORM, tz: 3 } } })
    const { container } = render(<AssemblyMeasurementDisplay />)
    expect(readout(container)).toBe('distance 15.000 mm')
  })

  it('follows a live triangulation drag the same way', () => {
    const current = { ...SOLVED, tz: 8 }
    useAssemblyStore.setState({ manipulation: { handle: 'p1', seed: SOLVED, base: SOLVED, current } })
    const { container } = render(<AssemblyMeasurementDisplay />)
    expect(readout(container)).toBe('distance 15.000 mm')
  })
})
