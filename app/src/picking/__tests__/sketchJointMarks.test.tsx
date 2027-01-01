import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, renderHook, cleanup } from '@testing-library/react'
import * as THREE from 'three'
import type { Sketch, PartConstraint } from '@/types/cad'
import { buildSketchVertices } from '../sketchIdBuilders'
import { IdPipeline } from '../IdPipeline'
import { setLivePipeline } from '../IdPipelineContext'
import { useSketchIdRegistration } from '../useSketchIdRegistration'
import { sketchPointGroups } from '@/utils/geometry/sketchPointGroups'
import report from './fixtures/coveredEndpointSketch.json'

const MockDot = vi.fn((_props: Record<string, unknown>) => null)
vi.mock('@/components/Geometry3D/VertexDots', () => ({
  VertexDot: (props: Record<string, unknown>) => { MockDot(props); return null },
  Dot: () => null,
}))

vi.mock('@/kernel/isDevBuild', () => ({ isDevBuild: () => false, isDevOrTestBuild: () => false }))

const identity = new THREE.Matrix4()

// The report stores a solved sketch: a line is [x1, y1, x2, y2], a point [x, y].
const reportSketch = Object.fromEntries(Object.entries(report.initial).map(([id, p]) => [
  id, p.length === 4 ? { start: [p[0], p[1]], end: [p[2], p[3]] } : { x: p[0], y: p[1] },
])) as unknown as Sketch

const cell = (v: readonly number[]) => `${v[0].toFixed(3)},${v[1].toFixed(3)}`

describe('one point group per coordinate', () => {
  afterEach(() => { setLivePipeline(null); cleanup(); MockDot.mockClear() })

  it('report 20261227_2124: every query registers and one dot is drawn per place', async () => {
    const all = buildSketchVertices(report.id, reportSketch, identity)
    const index = sketchPointGroups(report.id, reportSketch)

    // Every real member stays pickable by its own query.
    const memberIds = index.groups.flatMap(g => g.memberIds)
    expect(new Set(memberIds)).toEqual(new Set(all.vertexQueries))
    // One group per distinct place, and each group anchor names that place.
    const places = index.groups.map(g => cell([g.position[0], g.position[1]]))
    expect(new Set(places).size).toBe(places.length)
    // The end the user could not select is registered and is a group anchor.
    expect(all.vertexQueries).toContain(`vertex:${report.id}:yhrq3VFumw8E9xf_:start`)
    expect(index.groups.length).toBeLessThan(all.vertexQueries.length)

    const { SketchVertexDots } = await import('@/components/Geometry3D/SketchVertexDots')
    render(<SketchVertexDots pointGroups={index} color="#aaa" />)
    expect(MockDot).toHaveBeenCalledTimes(index.groups.length)
  })

  const chain = [
    { kind: 'coincident', a: '$a1end', b: '$lineCstart' },
    { kind: 'coincident', a: '$lineCstart', b: '$lineBend' },
  ]
  const shown = {
    lineB: { start: [0, 0], end: [5, 0] },
    lineC: { start: [5, 0], end: [5, 5] },
  } as unknown as Sketch

  it('a joint is grouped by geometry and anchored by the first member entry', () => {
    const index = sketchPointGroups('S1', shown)
    const group = index.groupOf('vertex:S1:lineC:start')!
    expect(group.anchorId).toBe('vertex:S1:lineB:end')
    expect([...group.memberIds].sort()).toEqual(['vertex:S1:lineB:end', 'vertex:S1:lineC:start'])
    const ids = buildSketchVertices('S1', shown, identity).vertexQueries
    expect(ids).toContain('vertex:S1:lineB:end')
    expect(ids).toContain('vertex:S1:lineC:start')
  })

  it('registration keeps every member of a co-located corner', () => {
    const p = new IdPipeline({ width: 16, height: 16 })
    setLivePipeline(p)
    renderHook(() => useSketchIdRegistration({
      featureId: 'S1', sketch: shown, constraints: chain as unknown as PartConstraint[],
    }))
    expect(p.registry.lookupKey('sketchVertex', 'vertex:S1:lineB:end')).toBeDefined()
    expect(p.registry.lookupKey('sketchVertex', 'vertex:S1:lineC:start')).toBeDefined()
    p.dispose()
  })

  it('a failed registration is reported in a production build', () => {
    const p = new IdPipeline({ width: 16, height: 16 })
    setLivePipeline(p)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(p.sketchVertexLayer, 'registerPart').mockImplementation(() => { throw new Error('exhausted') })
    renderHook(() => useSketchIdRegistration({ featureId: 'S1', sketch: shown }))
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
    p.dispose()
  })
})
