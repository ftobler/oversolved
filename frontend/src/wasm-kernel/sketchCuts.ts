/**
 * The TS facade over the trim cut query and the extend query
 * (`geom_core::sketch_cuts`, exported as `sketch_cuts_bytes`): where the rest
 * of a solved sketch cuts one entity, and where one entity's own continuation
 * first meets another curve.
 *
 * There is no TS approximation behind it. All curve-curve intersection lives
 * in Rust with its near-tangent budgets and arc sweep rules; a second copy here
 * would drift from the area builder. When the export is not installed the
 * caller is told (`sketchCutsAvailable`) and the trim and extend tools stay
 * disabled ("geometry kernel still loading"); the queries themselves throw.
 *
 * Input is the SOLVED sketch (the render entity map a solve produces, derived
 * projection members included). Every entity except the origin is a cutter,
 * construction and projected geometry included: the boundaries a trim or an
 * extension sees are every curve the user sees.
 */

import type { Entity, EntityKind, Point, Sketch } from '@/types/cad'
import { getEntityKind } from '@/types/cad'
import { ORIGIN_ID } from './lowerSketch'
import type { SketchCutsBytes } from './wasmTypes'

/** The wire version, checked on both sides; `SKETCH_CUTS_VERSION` in
 *  `sketch-solver/src/sketch_cuts.rs` carries the same number. */
export const SKETCH_CUTS_VERSION = 2

/** One boundary on the target entity, sorted along it. `param` is the
 *  target's native parameter (line and Bezier t in [0, 1]; arc radians
 *  increasing from its start; circle and ellipse radians in [0, 2pi); a fit
 *  spline's chord parameter). `by` names the cutting entity, null for the
 *  target's own crossing (a figure-eight spline). */
export interface EntityCut {
  param: number
  at: Point
  by: string | null
}

let installed: SketchCutsBytes | null = null

/** Install the loaded `sketch_cuts_bytes` export. Null uninstalls, so a
 *  trapped instance does not leave a stale function behind. */
export function setSketchCutsBytes(bytes: SketchCutsBytes | null): void {
  installed = bytes
}

/** Whether the cut query is wired: false while the WASM package loads, or on
 *  a build that predates the export. */
export function sketchCutsAvailable(): boolean {
  return installed !== null
}

/** A curve record on the wire: its kind tag plus that kind's fields. */
export type WireCurve = { kind: EntityKind } & { [field: string]: unknown }

/** One render entity in the wire shape (the topology payload's field names,
 *  every record `kind`-tagged). */
export function cutCurveOf(entity: Entity): WireCurve {
  const kind = getEntityKind(entity)
  switch (kind) {
    case 'line': {
      const e = entity as { start: Point; end: Point }
      return { kind, start: e.start, end: e.end }
    }
    case 'arc': {
      const e = entity as { center: Point; radius: number; angle_start: number; angle_end: number }
      return { kind, center: e.center, radius: e.radius, angle_start: e.angle_start, angle_end: e.angle_end }
    }
    case 'circle': {
      const e = entity as { center: Point; radius: number }
      return { kind, center: e.center, radius: e.radius }
    }
    case 'ellipse': {
      const e = entity as { center: Point; a: number; b: number; theta: number }
      return { kind, center: e.center, a: e.a, b: e.b, theta: e.theta }
    }
    case 'spline': {
      const e = entity as { p1: Point; p2: Point; p3: Point; p4: Point }
      return { kind, start: e.p1, c1: e.p2, c2: e.p3, end: e.p4 }
    }
    case 'fit_spline': {
      const e = entity as { points: Point[]; handleStart?: Point; handleEnd?: Point }
      return {
        kind,
        points: e.points,
        ...(e.handleStart ? { handle_start: e.handleStart } : {}),
        ...(e.handleEnd ? { handle_end: e.handleEnd } : {}),
      }
    }
    case 'point': {
      const e = entity as { x: number; y: number }
      return { kind, x: e.x, y: e.y }
    }
  }
}

interface WireCut {
  param: number
  x: number
  y: number
  by: string | null
}

/** Every cut on `entityId` in the solved `sketch`, sorted along it. Throws
 *  when the query is not installed, on a stale js/wasm pairing, or for an id
 *  the sketch does not hold. */
export function entityCuts(sketch: Sketch, entityId: string): EntityCut[] {
  if (installed === null) {
    throw new Error('sketch cuts: Rust core not initialised (run `just wasm`)')
  }
  if (!(entityId in sketch) || entityId === ORIGIN_ID) {
    throw new Error(`sketch cuts: no entity '${entityId}' in the sketch`)
  }
  const curves = Object.entries(sketch)
    .filter(([id]) => id !== ORIGIN_ID)
    .map(([id, entity]) => [id, cutCurveOf(entity)])
  const payload = { version: SKETCH_CUTS_VERSION, target: entityId, curves }
  const reply = JSON.parse(
    new TextDecoder().decode(installed(new TextEncoder().encode(JSON.stringify(payload)))),
  ) as { version: number; cuts: WireCut[] }
  if (reply.version !== SKETCH_CUTS_VERSION) {
    throw new Error(
      `sketch cuts: reply version ${reply.version}, expected ${SKETCH_CUTS_VERSION} (run \`just wasm\`)`,
    )
  }
  return reply.cuts.map(c => ({ param: c.param, at: [c.x, c.y], by: c.by }))
}

/** Which open end of a curve an extension grows. */
export type CurveEnd = 'start' | 'end'

/** The first boundary on a curve's continuation: the point, the curve that
 *  stops it, and the target's native parameter there (unwrapped beyond the
 *  end, so a line's t runs past 1 and an arc's radians stay continuous). */
export interface ExtensionHit {
  at: Point
  by: string
  param: number
}

interface WireHit {
  x: number
  y: number
  param: number
  by: string
}

/** Where `entityId`'s own continuation from `end` first meets another curve
 *  of the solved `sketch`, or null when nothing stands in the way. Only a line
 *  and an arc have a continuation; every other kind is null. Throws when the
 *  query is not installed, on a stale js/wasm pairing, or for an id the sketch
 *  does not hold. */
export function extensionHit(sketch: Sketch, entityId: string, end: CurveEnd): ExtensionHit | null {
  if (installed === null) {
    throw new Error('sketch cuts: Rust core not initialised (run `just wasm`)')
  }
  if (!(entityId in sketch) || entityId === ORIGIN_ID) {
    throw new Error(`sketch cuts: no entity '${entityId}' in the sketch`)
  }
  const curves = Object.entries(sketch)
    .filter(([id]) => id !== ORIGIN_ID)
    .map(([id, entity]) => [id, cutCurveOf(entity)])
  const payload = { version: SKETCH_CUTS_VERSION, op: 'extend', target: entityId, end, curves }
  const reply = JSON.parse(
    new TextDecoder().decode(installed(new TextEncoder().encode(JSON.stringify(payload)))),
  ) as { version: number; hit: WireHit | null }
  if (reply.version !== SKETCH_CUTS_VERSION) {
    throw new Error(
      `sketch cuts: reply version ${reply.version}, expected ${SKETCH_CUTS_VERSION} (run \`just wasm\`)`,
    )
  }
  return reply.hit === null ? null : { at: [reply.hit.x, reply.hit.y], by: reply.hit.by, param: reply.hit.param }
}
