// The surface mark shading data: which body faces carry a thread or knurl
// mark, and the per-vertex frame the mark program needs to draw ridges on them.
//
// A cosmetic mark changes no geometry. A hole's thread or a surface mark
// reports each marked wall (where the run starts, its axis, how far it goes)
// together with the UUID it minted for that wall face, and the viewport shades
// the faces whose query carries that UUID. The match is by identity only, never
// by comparing radii or axes: a cylinder that merely looks like the wall is not
// marked.
//
// Pure: no three.js, no React, so the data path tests without a canvas. The
// shader that consumes the attributes is ThreadProgram (partAnalysisMaterial.ts).

import type { Mesh3D } from '@/types/cad'
import type { BundleThreadFace } from '@/kernel/partBundle'
import { markedFaces, type ThreadSite, type ThreadSiteIndex } from '@/kernel/markSites'
import { knurlPatternCode, knurlRidgeCount } from '@/kernel/markTable'
import { buildPartGeometry } from './partGeometry'

type Vec3 = [number, number, number]

// The site records live in the kernel (the drawing projection and the bundle
// builder read the same ones).
export { collectMarkSites, markedFaces } from '@/kernel/markSites'
export type { ThreadSiteIndex }
export type ShadedThreadSite = ThreadSite
// The part of a site the shader reads. The assembly bundle carries only this
// run (plus a knurl's pattern and wall radius), so the writer asks for no more.
export type ThreadRun = Pick<ThreadSite, 'center' | 'axis' | 'length' | 'pitch'> & {
  mark?: ThreadSite['mark']
  // A knurl's finished wall radius; absent on a thread.
  wall?: number
}

/**
 * A content key for a site index, '' for none. Every solve hands the viewport a
 * new result object, so the index is rebuilt each time; going through this key
 * (`threadSitesFromKey`) keeps one index identity while the threads are
 * unchanged, and a threaded body does not rebuild its surface geometry on an
 * unrelated edit.
 */
export function threadSitesKey(index: ThreadSiteIndex | null): string {
  return index === null ? '' : JSON.stringify([...index])
}

/** The index a `threadSitesKey` names. */
export function threadSitesFromKey(key: string): ThreadSiteIndex | null {
  return key === '' ? null : new Map(JSON.parse(key) as [string, ShadedThreadSite][])
}

/** The vertex attributes the mark program reads. */
export interface ThreadAttributes {
  // (u, v, s, sMax) per vertex: u, v the position across the wall axis in a
  // fixed right-handed frame (u x v = axis), s the distance along the axis from
  // the marked run's start in pitches, sMax the run's length in pitches.
  // sMax < 0 marks a vertex the program leaves plain.
  coord: Float32Array
  // The wall axis per vertex (model space).
  axis: Float32Array
  // (pattern, ridgeCount) per vertex: pattern 0 is a thread, 1..4 are the four
  // knurl patterns, and ridgeCount is the whole number of knurl ridges around
  // the wall.
  mark: Float32Array
}

/** A unit vector perpendicular to `axis`, and the third axis completing a
 *  right-handed frame: e1 x e2 = axis. */
function crossFrame(axis: Vec3): [Vec3, Vec3] {
  // Seed with the world axis least aligned with the wall, so the cross product
  // never degenerates.
  const ax = Math.abs(axis[0]), ay = Math.abs(axis[1]), az = Math.abs(axis[2])
  const seed: Vec3 = ax <= ay && ax <= az ? [1, 0, 0] : ay <= az ? [0, 1, 0] : [0, 0, 1]
  const cross = (a: Vec3, b: Vec3): Vec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
  const raw = cross(seed, axis)
  const n = Math.hypot(raw[0], raw[1], raw[2])
  const e1: Vec3 = [raw[0] / n, raw[1] / n, raw[2] / n]
  return [e1, cross(axis, e1)]
}

/**
 * The thread attributes for the INDEXED body geometry (the form Part3D builds
 * before `toNonIndexed`, which then copies them per split vertex like the
 * normals), or null when the body has no marked face.
 *
 * Indexed works because the worker's mesh never shares a vertex across a B-rep
 * face boundary, so each vertex belongs to exactly one face and takes that
 * face's site. The angle around the axis is NOT computed here: a per-vertex
 * angle jumps from 2 pi to 0 on the cylinder seam and would smear a triangle
 * across it. The program takes atan2 of the interpolated (u, v) per fragment.
 */
export function buildThreadAttributes(mesh: Mesh3D, sites: ThreadSiteIndex | null): ThreadAttributes | null {
  const perFace = markedFaces(mesh, sites)
  const triToFace = mesh.triangle_to_face
  if (perFace === null || !triToFace) return null
  const { positions, indices } = buildPartGeometry(mesh)
  return writeThreadAttributes(positions, indices, triToFace, perFace)
}

/**
 * The bundle's sparse marked-face list as the per-face table the writer reads.
 * One record per entry, so the frame cache stays per site; two entries naming
 * the same face keep the later one.
 */
export function perFaceFromBundle(
  faceCount: number,
  threads: readonly BundleThreadFace[],
): (ThreadRun | null)[] {
  const out: (ThreadRun | null)[] = new Array(faceCount).fill(null)
  for (const t of threads) {
    if (t.face < 0 || t.face >= faceCount) continue
    out[t.face] = {
      center: t.center,
      axis: t.axis,
      length: t.length,
      pitch: t.pitch,
      ...(t.pattern !== undefined && {
        mark: { type: 'knurl' as const, pattern: t.pattern, pitch: t.pitch },
      }),
      ...(t.wall !== undefined && { wall: t.wall }),
    }
  }
  return out
}

/**
 * The attribute writer both viewports share: the part path builds `perFace`
 * from `markedFaces`, the assembly path from the posed bundle list.
 * `triToFace` is the per-triangle B-rep face index; positions and indices are
 * the indexed body geometry.
 */
export function writeThreadAttributes(
  positions: Float32Array,
  indices: Uint32Array,
  triToFace: ArrayLike<number>,
  perFace: readonly (ThreadRun | null)[],
): ThreadAttributes | null {
  const vertexCount = positions.length / 3
  const coord = new Float32Array(vertexCount * 4)
  const axisOut = new Float32Array(vertexCount * 3)
  const mark = new Float32Array(vertexCount * 2)
  for (let i = 0; i < vertexCount; i++) coord[i * 4 + 3] = -1
  const frames = new Map<ThreadRun, [Vec3, Vec3]>()
  const patterns = new Map<ThreadRun, [number, number]>()
  const triangles = indices.length / 3
  for (let tri = 0; tri < triangles; tri++) {
    const site = perFace[triToFace[tri]] ?? null
    if (site === null) continue
    let frame = frames.get(site)
    if (frame === undefined) {
      frame = crossFrame(site.axis)
      frames.set(site, frame)
    }
    let pattern = patterns.get(site)
    if (pattern === undefined) {
      if (site.mark?.type === 'knurl') {
        let radius = site.wall
        if (radius === undefined) {
          const v0 = indices[tri * 3]
          const offset = [0, 1, 2].map(i => positions[v0 * 3 + i] - site.center[i])
          const along = offset[0]! * site.axis[0] + offset[1]! * site.axis[1] + offset[2]! * site.axis[2]
          radius = Math.hypot(
            offset[0]! - along * site.axis[0],
            offset[1]! - along * site.axis[1],
            offset[2]! - along * site.axis[2],
          )
        }
        pattern = [knurlPatternCode(site.mark.pattern), knurlRidgeCount(radius, site.pitch)]
      } else {
        pattern = [0, 0]
      }
      patterns.set(site, pattern)
    }
    const [e1, e2] = frame
    for (let k = 0; k < 3; k++) {
      const v = indices[tri * 3 + k]
      const dx = positions[v * 3] - site.center[0]
      const dy = positions[v * 3 + 1] - site.center[1]
      const dz = positions[v * 3 + 2] - site.center[2]
      coord[v * 4] = dx * e1[0] + dy * e1[1] + dz * e1[2]
      coord[v * 4 + 1] = dx * e2[0] + dy * e2[1] + dz * e2[2]
      coord[v * 4 + 2] = (dx * site.axis[0] + dy * site.axis[1] + dz * site.axis[2]) / site.pitch
      coord[v * 4 + 3] = site.length / site.pitch
      axisOut[v * 3] = site.axis[0]
      axisOut[v * 3 + 1] = site.axis[1]
      axisOut[v * 3 + 2] = site.axis[2]
      mark[v * 2] = pattern[0]
      mark[v * 2 + 1] = pattern[1]
    }
  }
  return { coord, axis: axisOut, mark }
}
