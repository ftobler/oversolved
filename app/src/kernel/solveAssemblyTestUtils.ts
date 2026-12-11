import { vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { IDBFactory } from 'fake-indexeddb'
import { resetBundleDbConnection } from './bundleCache'
import { anchorIdFor, BUNDLE_SCHEMA, PART_FRAME_ANCHORS, type Anchor, type PartBundle } from './partBundle'
import type { Transform3D } from '../types/cad'
import type { RelayService } from './worker/solverProtocol'

// Shared fixtures for the solveAssembly suites: a fake relay, fake solver
// functions that run on the main thread, and bundle builders. Split out so each
// suite file stays under the size limit without duplicating the scaffolding.

export function freshDb(): void {
  globalThis.indexedDB = new IDBFactory()
  resetBundleDbConnection()
}

/**
 * The shared mate-wire fixture (tests/fixtures/mate_wire.txt), also read by the
 * Rust wire tests. Magic and stride drift between the two languages fails here
 * instead of silently mis-solving.
 */
export function readMateWireFixture(): Record<string, number> {
  // Derived from this module's own location, the way loadPkgNode.ts finds its
  // build artifacts, not from the process cwd. A `new URL(relative,
  // import.meta.url)` here is rewritten by Vite's asset handling and does not
  // survive as a file URL for a path outside the frontend root.
  const here = path.dirname(fileURLToPath(import.meta.url))
  const text = readFileSync(path.resolve(here, '../../../tests/fixtures/mate_wire.txt'), 'utf8')
  const out: Record<string, number> = {}
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq < 0) continue
    const key = line.slice(0, eq).trim()
    const value = line.slice(eq + 1).trim()
    out[key] = value.startsWith('0x') ? parseInt(value, 16) : Number(value)
  }
  return out
}

export function identityTransform(): Transform3D {
  return { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 }
}

export function translationTransform(tx: number, ty: number, tz: number): Transform3D {
  return { tx, ty, tz, qx: 0, qy: 0, qz: 0, qw: 1 }
}

export function makeBundle(doc_id: string, content_hash: string, overrides?: Partial<PartBundle>): PartBundle {
  return {
    doc_id,
    content_hash,
    schema: BUNDLE_SCHEMA,
    bodies: [
      {
        mesh: {
          vertices: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0, 10, 10, 0]),
          indices: new Uint32Array([0, 1, 2, 1, 3, 2]),
          faceIdsPerTriangle: new Uint32Array([0, 0]),
        },
        edges: [],
        entityAnchors: { faces: [], edges: [], vertices: [] },
      },
    ],
    anchors: {
      a1: {
        kind: 'point',
        point: [0, 0, 0],
        axis: [0, 0, 1],
        geom_hash: '@gdf|0.000|0.000|0.000|0.000|0.000|1.000',
        created_by: 'feat1',
      },
      a2: {
        kind: 'point',
        point: [10, 0, 0],
        axis: [0, 0, 1],
        geom_hash: '@gdf|10.000|0.000|0.000|0.000|0.000|1.000',
        created_by: 'feat1',
      },
    },
    ...overrides,
  }
}

// A bundle whose anchor ids are the deterministic shortHash(geom_hash + kind),
// standing in for a bundle built by the post-deterministic-id production code.
export function makeDeterministicBundle(doc_id: string, content_hash: string): PartBundle {
  const bundle = makeBundle(doc_id, content_hash)
  const anchors: Record<string, Anchor> = {}
  for (const a of Object.values(bundle.anchors)) {
    anchors[anchorIdFor(a.geom_hash, a.kind)] = a
  }
  return { ...bundle, anchors }
}

/**
 * A part with no solid body: no meshes, only the part frame anchors every
 * bundle mints (`toPartBundle` adds them even when there is no geometry). A
 * mate to one of those anchors still resolves, which is what keeps the empty
 * instance placed and usable.
 */
export function makeEmptyBundle(doc_id: string, content_hash: string): PartBundle {
  const anchors: Record<string, Anchor> = {}
  for (const anchor of Object.values(PART_FRAME_ANCHORS)) {
    anchors[anchorIdFor(anchor.geom_hash, anchor.kind)] = {
      ...anchor,
      point: [...anchor.point] as [number, number, number],
      axis: [...anchor.axis] as [number, number, number],
    }
  }
  return { doc_id, content_hash, schema: BUNDLE_SCHEMA, bodies: [], anchors }
}

// A bundle whose a1 carries a real axis (a plane), for the wire tests that
// exercise an axis-reading mate. `makeBundle`'s a1 is a vertex, whose axis is
// the placeholder [0, 0, 1] the solve now refuses for an axis reader.
export function makeAxialBundle(doc_id: string, content_hash: string): PartBundle {
  return makeBundle(doc_id, content_hash, {
    anchors: {
      a1: { kind: 'plane', point: [0, 0, 0], axis: [0, 0, 1], geom_hash: '@gdf|a1', created_by: 'feat1' },
      a2: { kind: 'point', point: [10, 0, 0], axis: [0, 0, 1], geom_hash: '@gdf|a2', created_by: 'feat1' },
    },
  })
}

export function makeRelay(): { relay: RelayService; partDocs: Map<string, Record<string, unknown>> } {
  const partDocs = new Map<string, Record<string, unknown>>()
  return {
    relay: {
      requestPartDoc: vi.fn().mockImplementation(async (doc_id: string) => {
        const doc = partDocs.get(doc_id)
        if (!doc) throw new Error(`part doc not found: ${doc_id}`)
        return doc
      }),
      requestBuildBundle: vi.fn().mockImplementation(async (doc_id: string, content_hash: string, _spec: Record<string, unknown>) => {
        return makeBundle(doc_id, content_hash)
      }),
    },
    partDocs,
  }
}

/** Build a no-op solver that echoes the input transforms unchanged. */
export function makeEchoSolver(): (input: Uint8Array) => Uint8Array {
  return (input: Uint8Array): Uint8Array => {
    // Decode the input to get the initial params.
    // The input header is: magic(4) + n_bodies(4) + n_params(4) + n_mates(4) + n_fixed(4)
    // Then n_bodies * 4 bytes of body indices, then paramsInitial (f64 each).
    const view = new DataView(input.buffer, input.byteOffset, input.byteLength)
    const nParts = view.getUint32(4, true)
    const nParams = nParts * 7
    const paramsOffset = 20 + nParts * 4
    const params: number[] = []
    for (let i = 0; i < nParams; i++) {
      params.push(view.getFloat64(paramsOffset + i * 8, true))
    }

    // Build output: magic(4) + n_params(4) + status(1) + params(nParams*8)
    // + n_mates(4) + moved(nBodies) + diagnostics(28)
    const outSize = 4 + 4 + 1 + nParams * 8 + 4 + nParts + 28
    const outBuf = new ArrayBuffer(outSize)
    const out = new DataView(outBuf)
    let pos = 0
    out.setUint32(pos, 0x3552544D, true); pos += 4  // MATE_MAGIC_OUT (MTR5)
    out.setUint32(pos, nParams, true); pos += 4
    out.setUint8(pos, 0); pos += 1  // fully constrained
    for (let i = 0; i < nParams; i++) {
      out.setFloat64(pos, params[i], true); pos += 8
    }
    out.setUint32(pos, 0, true); pos += 4  // n_mates
    // The echo solver moved nothing: every body's moved byte is 0.
    for (let i = 0; i < nParts; i++) out.setUint8(pos + i, 0)
    pos += nParts
    out.setFloat64(pos, 0.0, true); pos += 8  // residual_norm
    out.setUint32(pos, 13, true); pos += 4  // rank
    out.setUint32(pos, 1, true); pos += 4  // dof
    out.setUint32(pos, 1, true); pos += 4  // iters
    out.setFloat64(pos, 0.001, true); pos += 8  // ms
    return new Uint8Array(outBuf)
  }
}

/**
 * An echo solver that rewrites only the wire status byte, leaving the geometry
 * untouched. It exists for decode-surface tests: it proves nothing about a
 * verdict the real solver would reach.
 */
export function makeWireStatusSolver(status: number): (input: Uint8Array) => Uint8Array {
  const echo = makeEchoSolver()
  return (input: Uint8Array): Uint8Array => {
    const out = echo(input)
    out[8] = status  // the status byte follows the magic and n_params u32s
    return out
  }
}

/** Build a solver that translates body1 by (dx,0,0). */
export function makeTranslateSolver(dx: number): (input: Uint8Array) => Uint8Array {
  return (input: Uint8Array): Uint8Array => {
    const view = new DataView(input.buffer, input.byteOffset, input.byteLength)
    const nParts = view.getUint32(4, true)
    const nParams = nParts * 7
    const paramsOffset = 20 + nParts * 4
    const params: number[] = []
    for (let i = 0; i < nParams; i++) {
      params.push(view.getFloat64(paramsOffset + i * 8, true))
    }
    // Translate the second body (indices 7-13)
    if (nParts >= 2) {
      params[7] += dx
    }

    const outSize = 4 + 4 + 1 + nParams * 8 + 4 + nParts + 28
    const outBuf = new ArrayBuffer(outSize)
    const out = new DataView(outBuf)
    let pos = 0
    out.setUint32(pos, 0x3552544D, true); pos += 4
    out.setUint32(pos, nParams, true); pos += 4
    out.setUint8(pos, 0); pos += 1
    for (let i = 0; i < nParams; i++) {
      out.setFloat64(pos, params[i], true); pos += 8
    }
    out.setUint32(pos, 0, true); pos += 4  // n_mates
    // Part 1 is the one this stand-in moved.
    for (let i = 0; i < nParts; i++) out.setUint8(pos + i, i === 1 && dx !== 0 ? 1 : 0)
    pos += nParts
    out.setFloat64(pos, 0.0, true); pos += 8
    out.setUint32(pos, 13, true); pos += 4
    out.setUint32(pos, 1, true); pos += 4
    out.setUint32(pos, 1, true); pos += 4
    out.setFloat64(pos, 0.001, true); pos += 8
    return new Uint8Array(outBuf)
  }
}

/**
 * An echo solver that scales `bodyIndex`'s whole quaternion by `scale` before
 * returning it -- a stand-in for a wire carrying a non-unit quaternion at all
 * (the mate solver now emits unit quaternions by construction, but a stale
 * worker, a cached build or a hand-rolled solver can still hand one over, and
 * the decode boundary must not care).
 */
export function makeScaledQwSolver(partIndex: number, scale: number): (input: Uint8Array) => Uint8Array {
  return (input: Uint8Array): Uint8Array => {
    const view = new DataView(input.buffer, input.byteOffset, input.byteLength)
    const nParts = view.getUint32(4, true)
    const nParams = nParts * 7
    const paramsOffset = 20 + nParts * 4
    const params: number[] = []
    for (let i = 0; i < nParams; i++) {
      params.push(view.getFloat64(paramsOffset + i * 8, true))
    }
    for (let c = 3; c < 7; c++) params[partIndex * 7 + c] *= scale

    const outSize = 4 + 4 + 1 + nParams * 8 + 4 + nParts + 28
    const outBuf = new ArrayBuffer(outSize)
    const out = new DataView(outBuf)
    let pos = 0
    out.setUint32(pos, 0x3552544D, true); pos += 4
    out.setUint32(pos, nParams, true); pos += 4
    out.setUint8(pos, 0); pos += 1
    for (let i = 0; i < nParams; i++) {
      out.setFloat64(pos, params[i], true); pos += 8
    }
    out.setUint32(pos, 0, true); pos += 4  // n_mates
    // Only the scaled body's pose is meant to have changed.
    for (let i = 0; i < nParts; i++) out.setUint8(pos + i, i === partIndex && scale !== 1 ? 1 : 0)
    pos += nParts
    out.setFloat64(pos, 0.0, true); pos += 8
    out.setUint32(pos, 13, true); pos += 4
    out.setUint32(pos, 1, true); pos += 4
    out.setUint32(pos, 1, true); pos += 4
    out.setFloat64(pos, 0.001, true); pos += 8
    return new Uint8Array(outBuf)
  }
}

export interface DecodedMateRecord {
  kindCode: number
  partA: number
  partB: number
  anchorKindA: number
  anchorKindB: number
  pointA: [number, number, number]
  axisA: [number, number, number]
  pointB: [number, number, number]
  axisB: [number, number, number]
  offset: [number, number, number]
  angle: number
  limitMin: number
  limitMax: number
  weight: number
}

export interface DecodedInput {
  nParts: number
  fixedMask: number[]
  mates: DecodedMateRecord[]
}

/** Decode a mate-solver input buffer far enough to inspect bodies + mate records. */
export function decodeInput(input: Uint8Array): DecodedInput {
  const v = new DataView(input.buffer, input.byteOffset, input.byteLength)
  const nParts = v.getUint32(4, true)
  const nParams = v.getUint32(8, true)
  const nMates = v.getUint32(12, true)
  let pos = 20 + nParts * 4 + nParams * 8
  const maskLen = Math.ceil(nParts / 8)
  const fixedMask: number[] = []
  for (let i = 0; i < maskLen; i++) fixedMask.push(v.getUint8(pos + i))
  pos += maskLen
  const readVec = (): [number, number, number] => {
    const out: [number, number, number] = [
      v.getFloat64(pos, true), v.getFloat64(pos + 8, true), v.getFloat64(pos + 16, true),
    ]
    pos += 24
    return out
  }
  const mates: DecodedMateRecord[] = []
  for (let i = 0; i < nMates; i++) {
    const kindCode = v.getUint8(pos); pos += 1
    const partA = v.getUint32(pos, true); pos += 4
    const partB = v.getUint32(pos, true); pos += 4
    const anchorKindA = v.getUint8(pos); pos += 1
    const anchorKindB = v.getUint8(pos); pos += 1
    const pointA = readVec()
    const axisA = readVec()
    const pointB = readVec()
    const axisB = readVec()
    pos += 1  // flags
    const offset = readVec()
    pos += 8 + 8  // ratio + radius
    const angle = v.getFloat64(pos, true); pos += 8
    const limitMin = v.getFloat64(pos, true); pos += 8
    const limitMax = v.getFloat64(pos, true); pos += 8
    pos += 48  // perp_a (3 f64) + perp_b (3 f64)
    const weight = v.getFloat64(pos, true); pos += 8
    mates.push({ kindCode, partA, partB, anchorKindA, anchorKindB, pointA, axisA, pointB, axisB, offset, angle, limitMin, limitMax, weight })
  }
  return { nParts, fixedMask, mates }
}

/** An echo solver that also captures the decoded input for inspection. */
export function makeCaptureSolver(): { solver: (input: Uint8Array) => Uint8Array; captured: { input?: DecodedInput } } {
  const echo = makeEchoSolver()
  const captured: { input?: DecodedInput } = {}
  return {
    solver: (input: Uint8Array) => {
      captured.input = decodeInput(input)
      return echo(input)
    },
    captured,
  }
}
