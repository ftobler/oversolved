// @vitest-environment node
//
// Writes and drift-checks the real-OCC `DVP1` golden fixtures under
// `drawing-core/tests/fixtures/`. Each fixture is a part built through the real
// build pipeline, projected in four named views with hidden lines on, and
// encoded by `projectViews`; its `.json` twin is the TS decoder's reading of the
// same bytes, so the Rust tests can compare row counts without a second build.
//
// `DVP_UPDATE=1` (the `just drawing-fixtures` recipe) rewrites them. Otherwise a
// changed byte fails here: the fixtures are the contract the Rust decoder and
// every later drawing step test against.
//
// hlr_ms is normalised to 0 in the fixture: it is a measurement, not geometry,
// and would drift every run. The real-time values are the bench's business.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { projectViews } from '../projectViews'
import { decodeDvp, encodeDvp, type DvpProjection } from '../dvpCodec'
import { DVP_VERSION } from '../types'
import { boxDoc, FOUR_VIEWS, FRAMES, fixtureSpecs, installProjectionKernel, oc, solveBytes } from './projectTestUtils'
import { makeTransform } from '@/utils/transform3d'

const FIXTURE_DIR = fileURLToPath(new URL('../../../../../drawing-core/tests/fixtures/', import.meta.url))
const UPDATE = process.env.DVP_UPDATE === '1'
const VIEW_NAMES = ['front', 'top', 'right', 'iso'] as const

/** Normalised decoded projection: the measured time is not fixture data. */
function normalise(projection: DvpProjection): DvpProjection {
  return { ...projection, hlrMs: 0 }
}

/**
 * The JSON twin: the decoder's reading of the same bytes in the wire's own
 * snake_case field names, so it reads as the format specification it is.
 */
function twinJson(projection: DvpProjection): string {
  const view = {
    version: DVP_VERSION,
    unit_to_mm: projection.unitToMm,
    frame: projection.frame,
    strings: projection.strings ?? [],
    bodies: projection.bodies.map((body) => ({ id: body.id, instance_path: body.instancePath })),
    edges: projection.edges.map((edge) => ({ body: edge.body, query: edge.query, geom: edge.geom })),
    vertices: projection.vertices.map((vertex) => ({ body: vertex.body, query: vertex.query, point: vertex.point })),
    faces: projection.faces.map((face) => ({
      body: face.body, query: face.query, surface: face.surface,
      centroid: face.centroid, normal: face.normal, frame: face.frame,
    })),
    segments: projection.segments.map((segment) => ({
      class: segment.cls, source_kind: segment.sourceKind, source: segment.source,
      curve: segment.curve, params: segment.params,
    })),
    threads: (projection.threads ?? []).map((thread) => ({
      face: thread.face, center: thread.center, axis: thread.axis,
      length: thread.length, wall: thread.wall, minor: thread.minor, major: thread.major,
      external: thread.external, mark: thread.mark,
    })),
    depth_near: projection.depthNear,
    depth_far: projection.depthFar,
    hlr_ms: projection.hlrMs,
  }
  return `${JSON.stringify(view, null, 2)}\n`
}

describeReal('DVP1 golden fixtures (real OCC)', { deps: { oc, solver: solveBytes } }, () => {
  beforeAll(() => {
    installProjectionKernel()
  })

  it('writes or drift-checks every fixture', async () => {
    mkdirSync(FIXTURE_DIR, { recursive: true })
    const specs = await fixtureSpecs()
    const failures: string[] = []

    for (const [name, { spec, unitToMm }] of Object.entries(specs)) {
      const result = await projectViews(spec, undefined, FOUR_VIEWS, [], unitToMm)
      expect(result, `${name}: OCC unavailable`).not.toBeNull()
      const projections = result!.projections
      expect(projections.length, `${name}: one projection per frame`).toBe(FOUR_VIEWS.length)
      expect(result!.notes, `${name}: fixtures must not hide a view finding`).toEqual([])

      for (let frame = 0; frame < projections.length; frame++) {
        const view = VIEW_NAMES[frame]
        let decoded: DvpProjection
        try {
          decoded = normalise(decodeDvp(projections[frame]!))
        } catch (e) {
          throw new Error(`${name}-${view}: ${e instanceof Error ? e.message : String(e)}`)
        }
        const dvpPath = `${FIXTURE_DIR}${name}-${view}.dvp`
        const jsonPath = `${FIXTURE_DIR}${name}-${view}.json`
        const dvpBytes = encodeDvp(decoded)
        const json = twinJson(decoded)
        if (UPDATE) {
          writeFileSync(dvpPath, dvpBytes)
          writeFileSync(jsonPath, json)
          continue
        }
        const oldDvp = existsSync(dvpPath) ? readFileSync(dvpPath) : null
        const oldJson = existsSync(jsonPath) ? readFileSync(jsonPath, 'utf8') : null
        if (oldDvp === null || !Buffer.from(dvpBytes).equals(oldDvp)) {
          failures.push(`${name}-${view}.dvp differs (run just drawing-fixtures)`)
        }
        if (oldJson === null || oldJson !== json) {
          failures.push(`${name}-${view}.json differs (run just drawing-fixtures)`)
        }
      }
    }

    expect(failures, failures.join('\n')).toEqual([])
  }, 600_000)

  it('writes or drift-checks the assembly body-path fixture', async () => {
    const parts = [
      { path: 'near', spec: { ...boxDoc(10, 10, 10), id: 'part-a' }, transform: makeTransform([0, 0, 0], [0, 0, 0, 1]) },
      { path: 'far', spec: { ...boxDoc(10, 10, 10), id: 'part-b' }, transform: makeTransform([0, 0, 10], [0, 0, 0, 1]) },
    ]
    const result = await projectViews({}, undefined, [FRAMES.front], [], 1, { kind: 'assembly', parts })
    expect(result, 'two-boxes-assembly: OCC unavailable').not.toBeNull()
    const decoded = normalise(decodeDvp(result!.projections[0]!))
    expect(decoded.bodies.map(body => body.instancePath)).toEqual(['near', 'far'])
    const dvpPath = `${FIXTURE_DIR}two-boxes-assembly-front.dvp`
    const jsonPath = `${FIXTURE_DIR}two-boxes-assembly-front.json`
    const dvpBytes = encodeDvp(decoded)
    const json = twinJson(decoded)
    if (UPDATE) {
      writeFileSync(dvpPath, dvpBytes)
      writeFileSync(jsonPath, json)
      return
    }
    const oldDvp = existsSync(dvpPath) ? readFileSync(dvpPath) : null
    const oldJson = existsSync(jsonPath) ? readFileSync(jsonPath, 'utf8') : null
    const failures: string[] = []
    if (oldDvp === null || !Buffer.from(dvpBytes).equals(oldDvp)) {
      failures.push('two-boxes-assembly-front.dvp differs (run just drawing-fixtures)')
    }
    if (oldJson === null || oldJson !== json) {
      failures.push('two-boxes-assembly-front.json differs (run just drawing-fixtures)')
    }
    expect(failures, failures.join('\n')).toEqual([])
  }, 180_000)
})
