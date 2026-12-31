// A tapped bore reaches the assembly through the bundle: the faces are matched
// by construction uuid once, where the face queries still exist, and carried as
// a sparse list that the unit scale and the instance pose then move.
import { describe, it, expect } from 'vitest'
import type { FaceData, PartResult, SketchData } from '@/types/cad'
import { constructionUuidToken, makeAncestryQuery } from '../queryWire'
import { scaleBundleToMillimetres, toPartBundle } from '../partBundle'

const cylinder: FaceData = { centroid: [2.5, 0, 8.5], normal: [1, 0, 0], surface_type: 'cylinderface' }
const plane: FaceData = { centroid: [5, 5, 10], normal: [0, 0, 1], surface_type: 'flatface' }
const query = (uuid: string) => makeAncestryQuery([constructionUuidToken(uuid), '@sk/p1'])

/** A body with a bore face (index 0), and a second face of the given class
 *  carrying whichever uuid the test hands it. */
function partWithBore(boreUuid: string, otherData: FaceData = plane, otherUuid = 'u_top'): PartResult {
  return {
    id: 'body_1', created_by: 'h1', modified_by: [],
    mesh: {
      vertices: [[2.5, -0.5, 10], [2.5, 0.5, 10], [2.5, 0, 7], [5, 5, 10], [6, 5, 10], [5, 6, 10]],
      faces: [[0, 1, 2], [3, 4, 5]],
      triangle_to_face: [0, 1],
      face_data: [cylinder, otherData],
      face_queries: [query(boreUuid), query(otherUuid)],
    },
  }
}

const results = (pitch = 1): Record<string, SketchData> => ({
  h1: {
    solved: true,
    thread: {
      sites: [{
        mark: { type: 'thread', nominal: 6, pitch }, center: [0, 0, 10], axis: [0, 0, -1], radius: 2.5,
        length: 6, external: false, wall_uuids: ['u_bore'],
      }],
    },
  } as unknown as SketchData,
})

describe('toPartBundle thread faces', () => {
  it('names the tapped cylinder face by its index', () => {
    const bundle = toPartBundle('doc', 'h', { b: partWithBore('u_bore') }, undefined, undefined, results())
    expect(bundle.bodies[0].threads).toEqual([
      { face: 0, center: [0, 0, 10], axis: [0, 0, -1], length: 6, pitch: 1 },
    ])
  })

  it('shades no plane that happens to carry the bore uuid', () => {
    const bundle = toPartBundle('doc', 'h', { b: partWithBore('u_other', plane, 'u_bore') }, undefined, undefined, results())
    expect(bundle.bodies[0]).not.toHaveProperty('threads')
  })

  it('has no threads key for a part without a thread, or when no results are passed', () => {
    expect(toPartBundle('doc', 'h', { b: partWithBore('u_bore') }).bodies[0]).not.toHaveProperty('threads')
    const plain = { h1: { solved: true } as unknown as SketchData }
    expect(toPartBundle('doc', 'h', { b: partWithBore('u_bore') }, undefined, undefined, plain).bodies[0])
      .not.toHaveProperty('threads')
  })

  it('carries a knurl pattern and finished wall through the bundle', () => {
    const knurl = {
      h1: {
        solved: true,
        thread: {
          sites: [{
            mark: { type: 'knurl', pattern: 'diagonal_left', pitch: 0.8 }, center: [0, 0, 10], axis: [0, 0, -1],
            radius: 2.5, length: 6, external: false, wall_uuids: ['u_bore'],
          }],
        },
      } as unknown as SketchData,
    }
    const bundle = toPartBundle('doc', 'h', { b: partWithBore('u_bore') }, undefined, undefined, knurl)
    expect(bundle.bodies[0].threads).toEqual([{
      face: 0, center: [0, 0, 10], axis: [0, 0, -1], length: 6, pitch: 0.8,
      pattern: 'diagonal_left', wall: 2.5,
    }])
    scaleBundleToMillimetres(bundle, 25.4)
    expect(bundle.bodies[0].threads![0].wall).toBeCloseTo(2.5 * 25.4, 9)
    expect(bundle.bodies[0].threads![0].pattern).toBe('diagonal_left')
  })

  it('divides the millimetre pitch by the unit, then scales every length back to millimetres', () => {
    // An inch part: the table's 1.27 mm pitch is 0.05 in in the part frame.
    const bundle = toPartBundle('doc', 'h', { b: partWithBore('u_bore') }, undefined, undefined, results(1.27), 'inch')
    expect(bundle.bodies[0].threads![0].pitch).toBeCloseTo(0.05, 12)
    scaleBundleToMillimetres(bundle, 25.4)
    const thread = bundle.bodies[0].threads![0]
    expect(thread.pitch).toBeCloseTo(1.27, 9)
    expect(thread.length).toBeCloseTo(6 * 25.4, 9)
    expect(thread.center[2]).toBeCloseTo(10 * 25.4, 9)
    // A unit vector is not a length.
    expect(thread.axis).toEqual([0, 0, -1])
  })
})
