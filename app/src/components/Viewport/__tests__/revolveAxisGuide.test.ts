// Pure tests for the revolve axis guide: the main-thread record tables, the
// accepted-kind resolver table shared with the kernel resolver, and the
// screen-scaled dash-dot line geometry.
import { describe, it, expect } from 'vitest'
import type { PartFeature, PartResult, SketchData } from '@/types/cad'
import {
  collectRevolveAxisRecords,
  revolveAxisFromRecords,
  revolveAxisGuidePoints,
  type RevolveAxisRecords,
} from '@/components/Viewport/revolveAxisGuide'
import {
  REVOLVE_AXIS_GUIDE_DASH_PX,
  REVOLVE_AXIS_GUIDE_MARGIN_PX,
} from '@/components/Viewport/revolveAxisGuide'
import { CONSTRUCTION_DASH_PX } from '@/components/Geometry3D/constants'

function emptyRecords(overrides: Partial<RevolveAxisRecords> = {}): RevolveAxisRecords {
  return {
    faces: new Map(),
    edges: new Map(),
    sketchEntities: new Map(),
    sketchPlanes: new Map(),
    planes: new Map(),
    ...overrides,
  }
}

describe('revolveAxisFromRecords accepted kinds', () => {
  it('reads a straight edge from start and end, keeping its own direction', () => {
    const records = emptyRecords({
      edges: new Map([['?e', { kind: 'line', start: [1, 2, 3], end: [1, 2, 8] }]]),
    })
    expect(revolveAxisFromRecords('?e', records)).toEqual({
      origin: [1, 2, 3], direction: [0, 0, 1],
    })
    const reversed = emptyRecords({
      edges: new Map([['?e', { kind: 'line', start: [1, 2, 8], end: [1, 2, 3] }]]),
    })
    expect(revolveAxisFromRecords('?e', reversed)).toEqual({
      origin: [1, 2, 8], direction: [0, 0, -1],
    })
  })

  it('reads a circular edge from center and normalized plane axis', () => {
    const records = emptyRecords({
      edges: new Map([['?arc', { kind: 'arc', center: [5, 5, 5], axis: [0, 0, -2] }]]),
    })
    expect(revolveAxisFromRecords('?arc', records)).toEqual({
      origin: [5, 5, 5], direction: [0, 0, -1],
    })
  })

  it('prefers center/axis over start/end on a dual-payload record', () => {
    const records = emptyRecords({
      edges: new Map([['@dual', {
        center: [0, 0, 5], axis: [0, 2, 0], start: [1, 0, 5], end: [1, 0, 15],
      }]]),
    })
    expect(revolveAxisFromRecords('@dual', records)).toEqual({
      origin: [0, 0, 5], direction: [0, 1, 0],
    })
  })

  it('lifts a sketch line through its solved sketch plane', () => {
    const records = emptyRecords({
      sketchEntities: new Map([['@sk/l1', { kind: 'line', params: [0, 0, 2, 0], sketchId: 'sk' }]]),
      sketchPlanes: new Map([['sk', {
        origin: [10, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1],
      }]]),
    })
    expect(revolveAxisFromRecords('@sk/l1', records)).toEqual({
      origin: [10, 0, 0], direction: [1, 0, 0],
    })
    expect(revolveAxisFromRecords('entity:sk:l1', records)).toEqual({
      origin: [10, 0, 0], direction: [1, 0, 0],
    })
  })

  it('reads a sketch circle and arc as their center and plane normal', () => {
    const plane = new Map([['sk', {
      origin: [10, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, -2],
    }]])
    const circle = emptyRecords({
      sketchEntities: new Map([['entity:sk:c1', { kind: 'circle', params: [2, 3, 5], sketchId: 'sk' }]]),
      sketchPlanes: plane,
    })
    expect(revolveAxisFromRecords('entity:sk:c1', circle)).toEqual({
      origin: [12, 3, 0], direction: [0, 0, -1],
    })
    const arc = emptyRecords({
      sketchEntities: new Map([['entity:sk:a1', { kind: 'arc', params: [2, 3, 5, 0, 90], sketchId: 'sk' }]]),
      sketchPlanes: plane,
    })
    expect(revolveAxisFromRecords('entity:sk:a1', arc)).toEqual({
      origin: [12, 3, 0], direction: [0, 0, -1],
    })
  })

  it('reads a cylinder face from its analytic surface frame, not its centroid', () => {
    const records = emptyRecords({
      faces: new Map([['?cyl', {
        surface_type: 'cylinderface',
        centroid: [9, 9, 0],
        normal: [1, 0, 0],
        surface_frame: { origin: [1, 2, 3], axis: [0, 0, 2], radius: 4 },
      }]]),
    })
    expect(revolveAxisFromRecords('?cyl', records)).toEqual({
      origin: [1, 2, 3], direction: [0, 0, 1],
    })
  })

  it('reads builtin, bare and datum planes as their normal through the origin', () => {
    const records = collectRevolveAxisRecords({
      features: [{ id: 'pl1', kind: 'plane' } as PartFeature],
      solveResults: {
        pl1: {
          solved: {},
          plane: {
            origin: [0, 0, 10], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1],
          },
        } as SketchData,
      },
    })
    expect(revolveAxisFromRecords('@builtin_plane_top', records)).toEqual({
      origin: [0, 0, 0], direction: [0, 1, 0],
    })
    expect(revolveAxisFromRecords('Top', records)).toEqual({
      origin: [0, 0, 0], direction: [0, 1, 0],
    })
    expect(revolveAxisFromRecords('Right', records)).toEqual({
      origin: [0, 0, 0], direction: [1, 0, 0],
    })
    expect(revolveAxisFromRecords('@pl1', records)).toEqual({
      origin: [0, 0, 10], direction: [0, 0, 1],
    })
  })
})

describe('revolveAxisFromRecords excluded kinds', () => {
  it('returns null for a planar face', () => {
    const records = emptyRecords({
      faces: new Map([['?flat', {
        surface_type: 'flatface',
        centroid: [0, 0, 0],
        normal: [0, 0, 1],
        surface_frame: { origin: [0, 0, 0], axis: [0, 0, 1] },
      }]]),
    })
    expect(revolveAxisFromRecords('?flat', records)).toBeNull()
  })

  it('excludes a cone face even though it carries a surface frame', () => {
    const records = emptyRecords({
      faces: new Map([['?cone', {
        surface_type: 'coneface',
        centroid: [0, 0, 0],
        normal: [1, 0, 0],
        surface_frame: { origin: [0, 0, 0], axis: [0, 0, 1], radius: 2, semi_angle: 0.5 },
      }]]),
    })
    expect(revolveAxisFromRecords('?cone', records)).toBeNull()
  })

  it('returns null for an arbitrary curve such as a spline edge', () => {
    const records = emptyRecords({
      edges: new Map([['?spline', {
        kind: 'spline',
        points: [[0, 0, 0], [1, 0, 1], [2, 0, 0]],
      }]]),
    })
    expect(revolveAxisFromRecords('?spline', records)).toBeNull()
  })

  it('returns null for degenerate edges, a missing sketch plane and unknown refs', () => {
    const records = emptyRecords({
      edges: new Map([
        ['?flat', { kind: 'line', start: [1, 1, 1], end: [1, 1, 1] }],
        ['?zero', { kind: 'circle', center: [0, 0, 0], axis: [0, 0, 0] }],
      ]),
      sketchEntities: new Map([['@sk/l1', { kind: 'line', params: [0, 0, 1, 0], sketchId: 'gone' }]]),
    })
    expect(revolveAxisFromRecords('?flat', records)).toBeNull()
    expect(revolveAxisFromRecords('?zero', records)).toBeNull()
    expect(revolveAxisFromRecords('@sk/l1', records)).toBeNull()
    expect(revolveAxisFromRecords('@missing', records)).toBeNull()
    expect(revolveAxisFromRecords('', records)).toBeNull()
  })
})

describe('collectRevolveAxisRecords', () => {
  it('builds face, edge, sketch and plane records from the main-thread stores', () => {
    const part = {
      id: 'body_ex1',
      created_by: 'ex1',
      modified_by: [],
      mesh: {
        vertices: [[-1, -1, -1], [1, 1, 1]],
        faces: [],
        face_data: [{
          centroid: [0, 0, 0],
          normal: [1, 0, 0],
          surface_type: 'cylinderface',
          surface_frame: { origin: [0, 2, 0], axis: [1, 0, 0], radius: 1 },
        }],
        face_queries: ['?1;@ex1:cylinderface'],
      },
      edges: [{ kind: 'line', start: [0, 0, 0], end: [0, 0, 5] }],
      edge_queries: ['?2;@ex1:straightedge'],
    } as unknown as PartResult
    const sketchFeature = {
      id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front', entities: [], initial: {},
    } as unknown as PartFeature
    const records = collectRevolveAxisRecords({
      parts: { body_ex1: part },
      pickParts: {},
      features: [sketchFeature, { id: 'rev1', kind: 'revolve' } as PartFeature],
      solveResults: {
        sk1: {
          solved: {
            l1: { start: [0, 0], end: [0, 4] },
            c1: { center: [2, 3], radius: 1 },
          },
          status: 'ok',
          plane_transform: { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], origin: [0, 0, 0] },
        } as unknown as SketchData,
      },
      sketchFrames: {},
    })
    expect(revolveAxisFromRecords('?1;@ex1:cylinderface', records)).toEqual({
      origin: [0, 2, 0], direction: [1, 0, 0],
    })
    expect(revolveAxisFromRecords('?2;@ex1:straightedge', records)).toEqual({
      origin: [0, 0, 0], direction: [0, 0, 1],
    })
    expect(revolveAxisFromRecords('entity:sk1:l1', records)).toEqual({
      origin: [0, 0, 0], direction: [0, 1, 0],
    })
    expect(revolveAxisFromRecords('@sk1/c1', records)).toEqual({
      origin: [2, 3, 0], direction: [0, 0, 1],
    })
    expect(revolveAxisFromRecords('@body_ex1/face/0', records)).toEqual({
      origin: [0, 2, 0], direction: [1, 0, 0],
    })
    expect(revolveAxisFromRecords('@builtin_plane_front', records)).toEqual({
      origin: [0, 0, 0], direction: [0, 0, 1],
    })
  })
})

describe('revolveAxisGuidePoints', () => {
  const axis = { origin: [0, 0, 0] as [number, number, number], direction: [0, 1, 0] as [number, number, number] }
  const bounds = {
    min: [-2, -1, -2] as [number, number, number],
    max: [2, 3, 2] as [number, number, number],
  }

  it('draws a dash-dot line through the origin along the axis', () => {
    const points = revolveAxisGuidePoints(axis, bounds, 1)
    expect(points.length).toBeGreaterThan(0)
    expect(points.length % 2).toBe(0)
    for (const point of points) {
      expect(point[0]).toBeCloseTo(0, 9)
      expect(point[2]).toBeCloseTo(0, 9)
    }
  })

  it('extends past the part by the screen-scaled margin on both sides', () => {
    const worldPerPx = 0.5
    const points = revolveAxisGuidePoints(axis, bounds, worldPerPx)
    let minY = Infinity
    let maxY = -Infinity
    for (const point of points) {
      minY = Math.min(minY, point[1])
      maxY = Math.max(maxY, point[1])
    }
    const margin = REVOLVE_AXIS_GUIDE_MARGIN_PX * worldPerPx
    expect(minY).toBeCloseTo(bounds.min[1] - margin, 6)
    expect(maxY).toBeCloseTo(bounds.max[1] + margin, 6)

    const zoomed = revolveAxisGuidePoints(axis, bounds, worldPerPx / 2)
    let zoomedMin = Infinity
    let zoomedMax = -Infinity
    for (const point of zoomed) {
      zoomedMin = Math.min(zoomedMin, point[1])
      zoomedMax = Math.max(zoomedMax, point[1])
    }
    expect(zoomedMin).toBeCloseTo(bounds.min[1] - margin / 2, 6)
    expect(zoomedMax).toBeCloseTo(bounds.max[1] + margin / 2, 6)
  })

  it('uses the shared construction dash length for its screen-space pattern', () => {
    expect(REVOLVE_AXIS_GUIDE_DASH_PX).toBe(CONSTRUCTION_DASH_PX)
    const pxScale = 10
    const points = revolveAxisGuidePoints(axis, null, pxScale)
    // The first dash runs from the start of the line for dashPx world units.
    const startY = points[0][1]
    const firstEndY = points[1][1]
    expect(firstEndY - startY).toBeCloseTo(REVOLVE_AXIS_GUIDE_DASH_PX * pxScale, 6)
    // The next drawn run is the dot after one gap.
    const dashEndY = points[1][1]
    const dotStartY = points[2][1]
    expect(dotStartY - dashEndY).toBeCloseTo(REVOLVE_AXIS_GUIDE_DASH_PX * 0.4 * pxScale, 6)
  })
})
