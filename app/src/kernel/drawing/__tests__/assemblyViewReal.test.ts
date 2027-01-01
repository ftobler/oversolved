// @vitest-environment node
//
// An assembly base view over the real OCC kernel: two boxes are projected as
// one HLR scene, so the nearer box hides the farther one and the shared face is
// not drawn twice. Every body row keeps the instance path its handle names.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import { projectViews } from '../projectViews'
import { decodeDvp, type DvpProjection } from '../dvpCodec'
import { boxDoc, extrude, FRAMES, installProjectionKernel, oc, rectSketch, solveBytes } from './projectTestUtils'
import { makeTransform } from '@/utils/transform3d'
import type { AssemblyProjectionPart } from '../types'


function box(spec: Record<string, unknown>, id: string): Record<string, unknown> {
  return { ...spec, id }
}

const NEAR = box(boxDoc(20, 20, 20), 'part-a')
const FAR = box(boxDoc(10, 10, 10), 'part-b')

/** Every rendered segment's body instance path, or null when its row is bad. */
function segmentPaths(projection: DvpProjection): (string | null)[] {
  return projection.segments.map((segment) => {
    const body = segment.sourceKind === 0
      ? projection.edges[segment.source]?.body
      : projection.faces[segment.source]?.body
    if (body === undefined) return null
    return projection.bodies[body]?.instancePath ?? null
  })
}

function linePoints(segment: DvpProjection['segments'][number]): [number, number][] {
  if (segment.curve !== 0) return []
  const p = segment.params
  return [[p[0], p[1]], [p[2], p[3]]]
}

describeReal('an assembly view (real OCC)', { deps: { oc, solver: solveBytes } }, () => {
  beforeAll(() => {
    installProjectionKernel()
  })

  it('projects two boxes as one scene with instance-path bodies', async () => {
    const parts: AssemblyProjectionPart[] = [
      { path: 'near', spec: NEAR, transform: makeTransform([0, 0, 0], [0, 0, 0, 1]) },
      // The far box is offset half out of the near box's silhouette.
      { path: 'far', spec: FAR, transform: makeTransform([15, 5, 20], [0, 0, 0, 1]) },
    ]
    const result = await projectViews({}, undefined, [FRAMES.front], [], 1, { kind: 'assembly', parts })
    expect(result).not.toBeNull()
    const projection = decodeDvp(result!.projections[0]!)
    expect(projection.bodies.map(body => body.instancePath)).toEqual(['near', 'far'])
    expect(segmentPaths(projection).every(path => path === 'near' || path === 'far')).toBe(true)

    // The far box is visible only where the near box does not cover it (the
    // near box spans x 0..10; the far one starts at 15 and is 10 wide).
    const farVisible = projection.segments
      .map((segment, index) => ({ segment, path: segmentPaths(projection)[index] }))
      .filter(entry => entry.path === 'far' && (entry.segment.cls & 0x01) !== 0)
    expect(farVisible.length).toBeGreaterThan(0)
    for (const entry of farVisible) {
      for (const point of linePoints(entry.segment)) {
        expect(point[0]).toBeGreaterThan(10 - 1e-6)
      }
    }

    // A far edge under the near box is hidden, never drawn visible.
    const farHidden = projection.segments
      .map((segment, index) => ({ segment, path: segmentPaths(projection)[index] }))
      .filter(entry => entry.path === 'far' && (entry.segment.cls & 0x01) === 0)
    expect(farHidden.length).toBeGreaterThan(0)
  }, 180_000)

  it('projects only the selected part of a multi-part document', async () => {
    const TWO_BOXES = {
      version: 12,
      kind: 'part',
      features: [
        rectSketch('sk1', 10, 10),
        extrude('sk1', 'ex1', 10, 'new'),
        rectSketch('sk2', 10, 10, '@builtin_plane_front', { offsetX: 30 }),
        extrude('sk2', 'ex2', 10, 'new'),
      ],
    }
    const result = await projectViews({}, undefined, [FRAMES.front], [], 1, {
      kind: 'assembly',
      parts: [{
        path: 'leaf',
        partId: 'body_ex2',
        spec: TWO_BOXES,
        transform: makeTransform([0, 0, 0], [0, 0, 0, 1]),
      }],
    })
    expect(result).not.toBeNull()
    const projection = decodeDvp(result!.projections[0]!)
    expect(projection.bodies.map(body => body.instancePath)).toEqual(['leaf'])
    const xs: number[] = []
    for (const segment of projection.segments) {
      if (segment.curve !== 0) continue
      const [x0, , x1] = segment.params
      xs.push(x0, x1)
    }
    // Only body_ex2 (x 30..40) is drawn; the sibling box at 0..10 is absent.
    expect(Math.min(...xs)).toBeGreaterThan(29)
    expect(Math.max(...xs)).toBeLessThan(41)
  }, 180_000)

  it('draws the shared face once, not doubled as two visible edges', async () => {
    const same = box(boxDoc(10, 10, 10), 'part-c')
    const parts: AssemblyProjectionPart[] = [
      { path: 'front', spec: same, transform: makeTransform([0, 0, 0], [0, 0, 0, 1]) },
      { path: 'back', spec: { ...same, id: 'part-d' }, transform: makeTransform([0, 0, 10], [0, 0, 0, 1]) },
    ]
    const result = await projectViews({}, undefined, [FRAMES.front], [], 1, { kind: 'assembly', parts })
    const projection = decodeDvp(result!.projections[0]!)
    const visible = projection.segments.filter(segment => (segment.cls & 0x01) !== 0)
    const keys = new Map<string, number>()
    for (const segment of visible) {
      if (segment.curve !== 0) continue
      const points = linePoints(segment).map(point => point.map(value => Math.round(value * 1e6) / 1e6))
      const key = points
        .map(point => `${point[0]},${point[1]}`)
        .sort()
        .join('|')
      keys.set(key, (keys.get(key) ?? 0) + 1)
    }
    expect([...keys.values()].every(count => count === 1)).toBe(true)
  }, 180_000)
})
