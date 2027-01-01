// @vitest-environment node
//
// A projected view names its geometry by the same minted query the document
// stores (architecture R4). Changing an extrude distance moves geometry but no
// construction slot, so every recorded query must still be present and name the
// same topological edge, moved only along the extrude axis. Suppressing the
// hole removes its rim; those queries resolve unresolved, and nothing else
// changes.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import { projectViews } from '../projectViews'
import { decodeDvp, type DvpEdge, type DvpProjection } from '../dvpCodec'
import type { AnchorResolution } from '../types'
import { FRAMES, installProjectionKernel, oc, plateWithHole, solveBytes } from './projectTestUtils'

function byQuery(projection: DvpProjection): Map<string, { edge: DvpEdge; index: number }> {
  const out = new Map<string, { edge: DvpEdge; index: number }>()
  projection.edges.forEach((edge, index) => {
    if (edge.query !== '') out.set(edge.query, { edge, index })
  })
  return out
}

function isRim(edge: DvpEdge): boolean {
  return (edge.geom.kind === 'circle' || edge.geom.kind === 'arc') && Math.abs(edge.geom.radius - 4) < 1e-6
}

/** The z values of a row's representative geometry, for the move-only-Z check. */
function zValues(edge: DvpEdge): number[] {
  switch (edge.geom.kind) {
    case 'line': return [edge.geom.start[2], edge.geom.end[2]]
    case 'circle':
    case 'arc': return [edge.geom.center[2]]
    case 'ellipse': return [edge.geom.center[2]]
    case 'spline': return edge.geom.points.map((point) => point[2])
  }
}

function xyValues(edge: DvpEdge): number[] {
  switch (edge.geom.kind) {
    case 'line': return [...edge.geom.start.slice(0, 2), ...edge.geom.end.slice(0, 2)]
    case 'circle':
    case 'arc': return edge.geom.center.slice(0, 2)
    case 'ellipse': return edge.geom.center.slice(0, 2)
    case 'spline': return edge.geom.points.flatMap((point) => point.slice(0, 2))
  }
}

describeReal('projection identity across an edit (real OCC)', { deps: { oc, solver: solveBytes } }, () => {
  beforeAll(() => {
    installProjectionKernel()
  })

  it('keeps every query, moves only along Z, then loses exactly the rim on suppression', async () => {
    const first = await projectViews(plateWithHole(10), undefined, [FRAMES.front], [], 1)
    expect(first).not.toBeNull()
    const before = decodeDvp(first!.projections[0]!)
    const beforeRows = byQuery(before)
    expect(beforeRows.size, 'the front view names its edges').toBeGreaterThan(0)

    const secondDoc = plateWithHole(12)
    const rimQueries = [...beforeRows.values()].filter(({ edge }) => isRim(edge)).map(({ edge }) => edge.query)
    expect(rimQueries.length, 'the hole rim is a circle pair in the front view').toBeGreaterThan(0)

    const second = await projectViews(secondDoc, undefined, [FRAMES.front], [], 1)
    expect(second).not.toBeNull()
    const afterRows = byQuery(decodeDvp(second!.projections[0]!))

    for (const [query, old] of beforeRows) {
      const now = afterRows.get(query)
      expect(now, `query disappeared after the distance edit: ${query}`).toBeDefined()
      expect(now!.edge.geom.kind, `kind changed for ${query}`).toBe(old.edge.geom.kind)
      const oldZ = zValues(old.edge)
      const newZ = zValues(now!.edge)
      expect(newZ.length).toBe(oldZ.length)
      for (let i = 0; i < oldZ.length; i++) {
        const dz = newZ[i] - oldZ[i]
        expect(Math.abs(dz) < 1e-9 || Math.abs(dz - 2) < 1e-9, `query ${query} moved off the extrude axis`).toBe(true)
      }
      const oldXY = xyValues(old.edge)
      const newXY = xyValues(now!.edge)
      for (let i = 0; i < oldXY.length; i++) expect(newXY[i]).toBeCloseTo(oldXY[i], 9)
    }

    // Suppressing the hole: the rim is gone, every other edge still names itself.
    const suppressed = plateWithHole(10)
    const features = suppressed.features as Record<string, unknown>[]
    const hole = features.find((feature) => feature.kind === 'hole')
    expect(hole).toBeDefined()
    hole!.suppressed = true

    // Re-project the suppressed build: it must lose exactly the hole's pieces.
    const suppressedProjection = await projectViews(suppressed, undefined, [FRAMES.front], [], 1)
    expect(suppressedProjection).not.toBeNull()
    const afterSuppression = decodeDvp(suppressedProjection!.projections[0]!)
    const queryOf = (projection: DvpProjection, segment: DvpProjection['segments'][number]): string =>
      segment.sourceKind === 0 ? projection.edges[segment.source].query : projection.faces[segment.source].query
    const signature = (projection: DvpProjection, segment: DvpProjection['segments'][number]): string =>
      `${queryOf(projection, segment)}|${segment.curve}|${JSON.stringify(segment.params)}`

    const beforeNonRim = before.segments
      .filter((segment) => !(segment.sourceKind === 0 && isRim(before.edges[segment.source])))
      .map((segment) => signature(before, segment))
      .sort()
    const afterSignatures = afterSuppression.segments
      .map((segment) => signature(afterSuppression, segment))
      .sort()
    expect(afterSignatures, 'suppression removes every non-hole piece unchanged').toEqual(beforeNonRim)
    for (const segment of afterSuppression.segments) {
      if (segment.sourceKind !== 0) continue
      expect(rimQueries, 'no surviving segment names the hole rim').not.toContain(afterSuppression.edges[segment.source].query)
    }

    const allQueries = [...beforeRows.keys()]
    const resolveOnly = await projectViews(suppressed, undefined, [], allQueries, 1)
    expect(resolveOnly).not.toBeNull()
    const answers = new Map(resolveOnly!.resolutions.map((answer: AnchorResolution) => [answer.query, answer]))
    for (const query of rimQueries) {
      expect(answers.get(query)?.status, `suppressed rim must be unresolved: ${query}`).toBe('unresolved')
    }
    const uuidOf = (query: string): string | null => /@u\|([^@:\s]+)/.exec(query)?.[1] ?? null
    for (const query of allQueries.filter((candidate) => !rimQueries.includes(candidate))) {
      const answer = answers.get(query)
      expect(answer?.status, `non-rim query must still resolve: ${query}`).toBe('resolved')
      // The current minted query is the same element: it carries the same
      // construction UUID. Ancestral token order may differ between builds,
      // which is why the uuid is the identity and the string is not parsed.
      expect(uuidOf(answer!.minted!), `non-rim query keeps its element: ${query}`).toBe(uuidOf(query))
    }
  }, 600_000)

  it('publishes a drill point tip in the side view under one query across angle and depth', async () => {
    const tipOf = async (angle: number, depth: number, queries: string[] = []) => {
      const doc = plateWithHole(20)
      const hole = (doc.features as Record<string, unknown>[]).find((feature) => feature.kind === 'hole')
      hole!.hole = {
        ...(hole!.hole as Record<string, unknown>),
        depth_mode: 'blind', depth, tip: 'drill_point', tip_angle: angle,
      }
      const result = await projectViews(doc, undefined, [FRAMES.right], queries, 1)
      expect(result).not.toBeNull()
      const onAxis = decodeDvp(result!.projections[0]!).vertices.filter((vertex) =>
        Math.abs(vertex.point[0] - 20) < 1e-6 && Math.abs(vertex.point[1] - 15) < 1e-6)
      expect(onAxis, 'the tip is the only vertex on the hole axis').toHaveLength(1)
      const height = 4 / Math.tan((angle * Math.PI) / 360)
      expect(onAxis[0].point[2]).toBeCloseTo(depth + height, 6)
      return { query: onAxis[0].query, resolutions: result!.resolutions }
    }

    const { query } = await tipOf(118, 10)
    expect(query).not.toBe('')
    const edited = await tipOf(90, 12, [query])
    expect(edited.query).toBe(query)
    // The stored pick lands on the vertex checked at the new depth just above.
    expect(edited.resolutions).toMatchObject([{ query, status: 'resolved', minted: edited.query }])
  }, 600_000)
})
