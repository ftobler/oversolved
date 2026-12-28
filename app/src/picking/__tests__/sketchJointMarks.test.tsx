import { describe, it, expect, afterEach, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import * as THREE from 'three'
import type { Sketch, PartConstraint } from '@/types/cad'
import { buildSketchVertices, sketchJointMarks } from '../sketchIdBuilders'
import { IdPipeline } from '../IdPipeline'
import { setLivePipeline } from '../IdPipelineContext'
import { useSketchIdRegistration } from '../useSketchIdRegistration'
import report from './fixtures/coveredEndpointSketch.json'

vi.mock('@/kernel/isDevBuild', () => ({ isDevBuild: () => false, isDevOrTestBuild: () => false }))

const identity = new THREE.Matrix4()

// The report stores a solved sketch: a line is [x1, y1, x2, y2], a point [x, y].
const reportSketch = Object.fromEntries(Object.entries(report.initial).map(([id, p]) => [
  id, p.length === 4 ? { start: [p[0], p[1]], end: [p[2], p[3]] } : { x: p[0], y: p[1] },
])) as unknown as Sketch
const reportConstraints = report.constraints as unknown as PartConstraint[]

const cell = (v: readonly number[]) => `${v[0].toFixed(3)},${v[1].toFixed(3)}`

describe('one mark per joint', () => {
  afterEach(() => { setLivePipeline(null) })

  it('report 20261227_2124: every place of the sketch has exactly one pickable point', () => {
    const { suppressed } = sketchJointMarks(reportConstraints, report.id, reportSketch)
    const all = buildSketchVertices(report.id, reportSketch, identity)
    const marked = buildSketchVertices(report.id, reportSketch, identity, suppressed)

    const places = marked.vertices.map(cell)
    expect(new Set(places).size).toBe(places.length)
    expect(new Set(places)).toEqual(new Set(all.vertices.map(cell)))
    // The end the user could not select.
    expect(marked.vertexQueries).toContain(`vertex:${report.id}:yhrq3VFumw8E9xf_:start`)
  })

  // a1 leads by name but the shown sketch has no such entity.
  const chain = [
    { kind: 'coincident', a: '$a1end', b: '$lineCstart' },
    { kind: 'coincident', a: '$lineCstart', b: '$lineBend' },
  ]
  const shown = {
    lineB: { start: [0, 0], end: [5, 0] },
    lineC: { start: [5, 0], end: [5, 5] },
  } as unknown as Sketch

  it('a joint whose leading point is missing from the sketch is marked by the next one', () => {
    const { suppressed, standIns } = sketchJointMarks(chain, 'S1', shown)
    const ids = buildSketchVertices('S1', shown, identity, suppressed).vertexQueries
    expect(ids).toContain('vertex:S1:lineB:end')
    expect(ids).not.toContain('vertex:S1:lineC:start')
    // The drawn dot answers for the partners it hides.
    expect([...standIns.get('vertex:S1:lineB:end')!].sort()).toEqual(['a1:end', 'lineC:start'])
  })

  it('registration takes the same choice', () => {
    const p = new IdPipeline({ width: 16, height: 16 })
    setLivePipeline(p)
    renderHook(() => useSketchIdRegistration({
      featureId: 'S1', sketch: shown, constraints: chain as unknown as PartConstraint[],
    }))
    expect(p.registry.lookupKey('sketchVertex', 'vertex:S1:lineB:end')).toBeDefined()
    expect(p.registry.lookupKey('sketchVertex', 'vertex:S1:lineC:start')).toBeUndefined()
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
