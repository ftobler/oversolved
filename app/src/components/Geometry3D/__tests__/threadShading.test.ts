// The cosmetic thread's shading data, without a canvas: which faces a body
// shades (by the bore uuid the hole minted, never by geometry), and the
// per-vertex frame the thread program reads.
import { describe, it, expect } from 'vitest'
import type { FaceData, Mesh3D, SketchData } from '@/types/cad'
import { constructionUuidToken, makeAncestryQuery } from '@/kernel/queryWire'
import {
  buildThreadAttributes, collectMarkSites, perFaceFromBundle, markedFaces, threadSitesFromKey, threadSitesKey,
  writeThreadAttributes, type ThreadSiteIndex,
} from '../threadShading'
import { buildPartGeometry } from '../partGeometry'

const solved = { solved: true } as unknown as SketchData
const holeResult = (sites: object[]): SketchData =>
  ({ ...solved, thread: { sites } }) as unknown as SketchData
const boreSite = (uuid: string | string[], over: Record<string, unknown> = {}) => ({
  mark: { type: 'thread', nominal: 6, pitch: 1 }, center: [0, 0, 10], axis: [0, 0, -1], radius: 2.5,
  length: 6, external: false, wall_uuids: Array.isArray(uuid) ? uuid : [uuid], ...over,
})

/** A face query naming one construction uuid plus the drill entity, the shape
 *  the kernel's face registration emits. */
const faceQuery = (uuid: string) => makeAncestryQuery([constructionUuidToken(uuid), '@sk/p1'])

const cylinder: FaceData = { centroid: [0, 0, 7], normal: [1, 0, 0], surface_type: 'cylinderface' }
const plane: FaceData = { centroid: [0, 0, 10], normal: [0, 0, 1], surface_type: 'flatface' }

describe('collectMarkSites', () => {
  it('indexes every tapped bore of every hole by its uuid', () => {
    const sites = collectMarkSites(
      [{ id: 'h1', kind: 'hole' }, { id: 'h2', kind: 'hole' }, { id: 'e1', kind: 'extrude' }],
      { h1: holeResult([boreSite('u_a'), boreSite('u_b')]), h2: holeResult([boreSite('u_c')]), e1: solved },
      'mm',
    )
    expect([...sites!.keys()]).toEqual(['u_a', 'u_b', 'u_c'])
    expect(sites!.get('u_a')).toMatchObject({ length: 6, pitch: 1 })
  })

  it('indexes a pattern result that carries its own thread block', () => {
    // A hole as a pattern source gives the pattern result the copies' runs; the
    // shading reads the block, not the feature kind.
    const sites = collectMarkSites(
      [{ id: 'h1', kind: 'hole' }, { id: 'pt1', kind: 'circular_pattern' }],
      { h1: holeResult([boreSite('u_src')]), pt1: holeResult([boreSite('u_copy')]) },
      'mm',
    )
    expect([...sites!.keys()]).toEqual(['u_src', 'u_copy'])
  })

  it('indexes every piece of a split bore as the one site', () => {
    const sites = collectMarkSites([{ id: 'h1', kind: 'hole' }], { h1: holeResult([boreSite(['u_p0', 'u_p1'])]) }, 'mm')
    expect(sites!.get('u_p0')).toBe(sites!.get('u_p1'))
  })

  it('round-trips through its content key, so equal threads keep one identity downstream', () => {
    const results = { h1: holeResult([boreSite(['u_p0', 'u_p1']), boreSite('u_b')]) }
    const a = threadSitesKey(collectMarkSites([{ id: 'h1', kind: 'hole' }], results, 'mm'))
    // A second solve hands a new result object with the same content.
    const b = threadSitesKey(collectMarkSites([{ id: 'h1', kind: 'hole' }], structuredClone(results), 'mm'))
    expect(b).toBe(a)
    expect([...threadSitesFromKey(a)!.keys()]).toEqual(['u_p0', 'u_p1', 'u_b'])
    expect(threadSitesKey(null)).toBe('')
    expect(threadSitesFromKey('')).toBeNull()
  })

  it('lets a later feature restate the same bore, so a part moved in place shades where it is now', () => {
    const features = [{ id: 'h1', kind: 'hole' }, { id: 't1', kind: 'transform' }]
    const results = {
      h1: holeResult([boreSite(['u_a', 'u_b'])]),
      t1: holeResult([boreSite('u_a', { center: [50, 0, 10] })]),
    }
    const sites = collectMarkSites(features, results, 'mm')
    expect(sites!.get('u_a')!.center).toEqual([50, 0, 10])
    // The piece the later feature did not touch stays with the hole.
    expect(sites!.get('u_b')!.center).toEqual([0, 0, 10])
    // The feature order decides, not the order of the results object.
    const swapped = collectMarkSites([...features].reverse(), results, 'mm')
    expect(swapped!.get('u_a')!.center).toEqual([0, 0, 10])
  })

  it('forgets a bore a later feature dropped', () => {
    const scaled = { ...solved, thread: { sites: [], dropped: ['u_a'] } } as unknown as SketchData
    const features = [{ id: 'h1' }, { id: 't1' }]
    expect([...collectMarkSites(features, { h1: holeResult([boreSite('u_a'), boreSite('u_b')]), t1: scaled }, 'mm')!.keys()])
      .toEqual(['u_b'])
  })

  it('gives each bore of one feature its own thread size', () => {
    const block = holeResult([boreSite('u_a'), boreSite('u_b', { mark: { type: 'thread', nominal: 4, pitch: 0.7 } })])
    const sites = collectMarkSites([{ id: 'm1', kind: 'mirror' }], { m1: block }, 'mm')!
    expect(sites.get('u_a')).toMatchObject({ major: 3, pitch: 1 })
    expect(sites.get('u_b')).toMatchObject({ major: 2, pitch: 0.7 })
  })

  it('scales the millimetre pitch to an inch document', () => {
    const sites = collectMarkSites(
      [{ id: 'h1', kind: 'hole' }],
      { h1: holeResult([boreSite('u_a', { mark: { type: 'thread', nominal: 6.35, pitch: 1.27 } })]) },
      'inch',
    )
    expect(sites!.get('u_a')!.pitch).toBeCloseTo(0.05, 12)
  })

  it('is null with no threads, for a hidden hole, and for a payload without sites', () => {
    expect(collectMarkSites([{ id: 'h1', kind: 'hole' }], { h1: solved }, 'mm')).toBeNull()
    // The viewport filters hidden and rolled-back features out before the call.
    expect(collectMarkSites([], { h1: holeResult([boreSite('u_a')]) }, 'mm')).toBeNull()
    // A result cached by an older build carried `helices`, not `sites`.
    const legacy = { ...solved, thread: { mark: { type: 'thread', nominal: 6, pitch: 1 }, helices: [] } } as unknown as SketchData
    expect(collectMarkSites([{ id: 'h1', kind: 'hole' }], { h1: legacy }, 'mm')).toBeNull()
    expect(collectMarkSites([{ id: 'h1', kind: 'hole' }], undefined, 'mm')).toBeNull()
  })
})

/** A mesh of named faces with no geometry: markedFaces reads metadata only. */
const faceMesh = (faces: Array<{ data: FaceData; query: string }>): Mesh3D => ({
  vertices: [], faces: [],
  face_data: faces.map(f => f.data),
  face_queries: faces.map(f => f.query),
})

describe('markedFaces', () => {
  const sites: ThreadSiteIndex = new Map([['u_bore', { center: [0, 0, 10], axis: [0, 0, -1], length: 6, pitch: 1, wall: 2.5, minor: 2.5, major: 3, name: 'M6x1', mark: { type: 'thread', nominal: 6, pitch: 1 }, external: false }]])

  it('shades the cylinder carrying the bore uuid and nothing that only looks like it', () => {
    const perFace = markedFaces(faceMesh([
      { data: cylinder, query: faceQuery('u_bore') },
      // Same radius, same axis, a different feature's face: not threaded.
      { data: cylinder, query: faceQuery('u_other') },
      { data: plane, query: faceQuery('u_floor') },
    ]), sites)
    expect(perFace!.map(s => s !== null)).toEqual([true, false, false])
  })

  it('shades both pieces of a bore that crossed a gap, each under its own split uuid', () => {
    const shared = sites.get('u_bore')!
    const split: ThreadSiteIndex = new Map([['u_piece0', shared], ['u_piece1', shared]])
    const perFace = markedFaces(faceMesh([
      { data: cylinder, query: faceQuery('u_piece0') },
      { data: cylinder, query: faceQuery('u_piece1') },
    ]), split)
    expect(perFace!.every(s => s === shared)).toBe(true)
  })

  it('ignores a non-cylinder face even when it carries the uuid', () => {
    expect(markedFaces(faceMesh([{ data: plane, query: faceQuery('u_bore') }]), sites)).toBeNull()
  })

  it('degrades a malformed or unnamed query to plain', () => {
    expect(markedFaces(faceMesh([
      { data: cylinder, query: '?zz;broken' },
      { data: cylinder, query: '@body_1/face3' },
    ]), sites)).toBeNull()
    expect(markedFaces(faceMesh([{ data: cylinder, query: faceQuery('u_bore') }]), null)).toBeNull()
  })
})

describe('buildThreadAttributes', () => {
  // Bore of radius 2.5 down the -Z axis from z=10, tapped 6 deep at pitch 1.
  const sites: ThreadSiteIndex = new Map([['u_bore', { center: [0, 0, 10], axis: [0, 0, -1], length: 6, pitch: 1, wall: 2.5, minor: 2.5, major: 3, name: 'M6x1', mark: { type: 'thread', nominal: 6, pitch: 1 }, external: false }]])
  // Face 0: one bore triangle straddling the +X direction (where a seam would
  // sit), face 1: one triangle of the top plane.
  const mesh: Mesh3D = {
    vertices: [
      [2.5, -0.5, 10], [2.5, 0.5, 10], [2.5, 0, 7],
      [5, 5, 10], [6, 5, 10], [5, 6, 10],
    ],
    faces: [[0, 1, 2], [3, 4, 5]],
    triangle_to_face: [0, 1],
    face_data: [cylinder, plane],
    face_queries: [faceQuery('u_bore'), faceQuery('u_top')],
  }

  it('writes the axial run in pitches and the run length on the bore vertices', () => {
    const attrs = buildThreadAttributes(mesh, sites)!
    // z=10 is the run start, z=7 is three pitches down the -Z axis.
    expect(attrs.coord[0 * 4 + 2]).toBeCloseTo(0, 9)
    expect(attrs.coord[2 * 4 + 2]).toBeCloseTo(3, 9)
    for (const v of [0, 1, 2]) {
      expect(attrs.coord[v * 4 + 3]).toBe(6)
      expect([...attrs.axis.slice(v * 3, v * 3 + 3)]).toEqual([0, 0, -1])
    }
  })

  it('puts (u, v) on the bore circle so the program can take the angle per fragment', () => {
    const attrs = buildThreadAttributes(mesh, sites)!
    for (const v of [0, 1, 2]) {
      const [x, y] = (mesh.vertices as number[][])[v]
      expect(Math.hypot(attrs.coord[v * 4], attrs.coord[v * 4 + 1])).toBeCloseTo(Math.hypot(x, y), 6)
    }
  })

  it('builds a right-handed frame: u x v is the bore axis', () => {
    // The vertex on +X and a second bore vertex on +Y: the angle from the
    // first to the second must turn positively about the axis.
    const quarter: Mesh3D = {
      vertices: [[2.5, 0, 10], [0, 2.5, 10], [2.5, 0, 9]],
      faces: [[0, 1, 2]],
      triangle_to_face: [0],
      face_data: [cylinder],
      face_queries: [faceQuery('u_bore')],
    }
    const attrs = buildThreadAttributes(quarter, sites)!
    const angle = (v: number) => Math.atan2(attrs.coord[v * 4 + 1], attrs.coord[v * 4])
    // About -Z, going from +X to +Y is a negative turn (right-hand rule).
    let delta = angle(1) - angle(0)
    if (delta > Math.PI) delta -= 2 * Math.PI
    if (delta < -Math.PI) delta += 2 * Math.PI
    expect(delta).toBeCloseTo(-Math.PI / 2, 6)
  })

  it('marks the untapped vertices plain', () => {
    const attrs = buildThreadAttributes(mesh, sites)!
    for (const v of [3, 4, 5]) expect(attrs.coord[v * 4 + 3]).toBe(-1)
  })

  it('writes the same attributes from the part path and from the assembly bundle list', () => {
    // The parity guard: the part path derives its per-face table from the site
    // index, the assembly path from the sparse bundle list. Same mesh, same
    // frames, so the two must never drift apart.
    const fromPart = buildThreadAttributes(mesh, sites)!
    const { positions, indices } = buildPartGeometry(mesh)
    const site = sites.get('u_bore')!
    const perFace = perFaceFromBundle(2, [{ face: 0, ...site }])
    const fromBundle = writeThreadAttributes(positions, indices, Uint32Array.from(mesh.triangle_to_face!), perFace)!
    expect([...fromBundle.coord]).toEqual([...fromPart.coord])
    expect([...fromBundle.axis]).toEqual([...fromPart.axis])
    expect([...fromBundle.mark]).toEqual([...fromPart.mark])
  })

  it('writes a whole knurl ridge count and the pattern code on every vertex of the face', () => {
    const knurlSites: ThreadSiteIndex = new Map([['u_bore', {
      center: [0, 0, 10], axis: [0, 0, -1], length: 6, pitch: 0.8, wall: 2.5,
      minor: 2.5, major: 2.5, name: 'DIN 82 RGE 0.8', external: false,
      mark: { type: 'knurl', pattern: 'diamond', pitch: 0.8 },
    }]])
    for (const wall of [2.5, 3.1, 4.7, 5]) {
      const set: ThreadSiteIndex = new Map([['u_bore', { ...knurlSites.get('u_bore')!, wall }]])
      const attrs = buildThreadAttributes(mesh, set)!
      const expected = Math.round(2 * Math.PI * wall / 0.8)
      for (const v of [0, 1, 2]) {
        expect(attrs.mark[v * 2]).toBe(4)
        expect(attrs.mark[v * 2 + 1]).toBe(expected)
        expect(Number.isInteger(attrs.mark[v * 2 + 1])).toBe(true)
      }
      // Exercise the shader's phase formula on both sides of the seam: a
      // whole ridge count makes the wave meet at theta = -pi and +pi, while a
      // fractional count visibly breaks it.
      const count = attrs.mark[1]!
      expect(Number.isInteger(count)).toBe(true)
      const step = (edge: number, x: number) => (x >= edge ? 1 : 0)
      const wave = (pattern: number, ridges: number, x: number, y: number, z: number): number => {
        const theta = Math.atan2(y, x + 1e-4)
        const diag = step(1.5, pattern)
        const diamond = step(3.5, pattern)
        const direction = 1 - 2 * step(2.5, pattern)
        const tilt = 0.577350269 * diag * direction
        const base = (ridges * theta) / (2 * Math.PI)
        const waveA = Math.sin(2 * Math.PI * (base + tilt * z))
        const waveB = Math.sin(2 * Math.PI * (base - tilt * z))
        return waveA * (1 - diamond) + 0.5 * (waveA + waveB) * diamond
      }
      for (const pattern of [1, 2, 3, 4]) {
        for (const z of [0, 0.37, -1.1]) {
          const left = wave(pattern, count, -1, 1e-9, z)
          const right = wave(pattern, count, -1, -1e-9, z)
          expect(left, `pattern ${pattern} z ${z}`).toBeCloseTo(right, 6)
          const brokenLeft = wave(pattern, count + 0.5, -1, 1e-9, z)
          const brokenRight = wave(pattern, count + 0.5, -1, -1e-9, z)
          expect(Math.abs(brokenLeft - brokenRight)).toBeGreaterThan(0.1)
        }
      }
    }
  })

  it('marks a straight knurl with its pattern code and a thread with the thread code', () => {
    const straight: ThreadSiteIndex = new Map([['u_bore', {
      ...sites.get('u_bore')!,
      name: 'DIN 82 RAA 1',
      mark: { type: 'knurl', pattern: 'straight', pitch: 1 },
    }]])
    expect(buildThreadAttributes(mesh, straight)!.mark[0]).toBe(1)
    expect(buildThreadAttributes(mesh, sites)!.mark[0]).toBe(0)
  })

  it('ignores a bundle face index past the mesh', () => {
    expect(perFaceFromBundle(2, [{ face: 5, center: [0, 0, 0], axis: [0, 0, 1], length: 1, pitch: 1 }])).toEqual([null, null])
  })

  it('is null for a body with no tapped face', () => {
    expect(buildThreadAttributes(mesh, null)).toBeNull()
    expect(buildThreadAttributes({ ...mesh, face_queries: [faceQuery('u_x'), faceQuery('u_top')] }, sites)).toBeNull()
  })
})
