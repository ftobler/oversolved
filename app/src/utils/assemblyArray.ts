// One-shot linear and circular arrays of assembly part instances. The part
// editor's pattern angle law, count rule and coincidence check are shared, so
// an array dialog refuses exactly what the part pattern would; the copies are
// ordinary part_instance rows, never a persisted pattern feature.

import type { Transform3D } from '@/types/cad'
import type { AddPartInput } from '@/utils/assemblyOperations'
import { MAX_ARRAY_COUNT } from '@/utils/core/arrayLimits'
import type { Vec3 } from '@/utils/transform3d'
import { rotateTransformAboutPoint, translateTransform } from '@/utils/transform3d'
import {
  circularCoincidentRefusal, circularStep, generatedCount, instanceIndices, instanceTotalProblem,
  patternCountProblem,
} from '@/kernel/features/patternInstances'

export type ArrayMode = 'linear' | 'circular'
export type ArrayAxis = 'x' | 'y' | 'z'

export interface LinearArrayParams {
  count: number
  pitch: number
  axis: ArrayAxis
  invert: boolean
  centered: boolean
}

export interface CircularArrayParams {
  count: number
  angle: number
  equalSpacing: boolean
  centered: boolean
  axis: ArrayAxis
  invertAxis: boolean
}

export type ArrayParams = LinearArrayParams | CircularArrayParams

export interface ArraySource {
  handle: string
  docId: string
  docRev: number
  transform: Transform3D
}

export type ArrayValidation = { ok: true } | { ok: false; error: string }
export type ArrayPlan = { ok: true; parts: AddPartInput[] } | { ok: false; error: string }

const AXIS_VECTORS: Record<ArrayAxis, Vec3> = {
  x: [1, 0, 0],
  y: [0, 1, 0],
  z: [0, 0, 1],
}

function axisVector(axis: unknown): Vec3 | null {
  if (typeof axis !== 'string') return null
  return AXIS_VECTORS[axis.toLowerCase() as ArrayAxis] ?? null
}

function signedAxis(axis: unknown, invert: boolean): Vec3 | null {
  const vector = axisVector(axis)
  if (vector === null) return null
  return invert ? [-vector[0], -vector[1], -vector[2]] : vector
}

function countLimitProblem(count: number, centered: boolean, sourceCount: number): string | null {
  if (!Number.isInteger(sourceCount) || sourceCount < 1) return 'select a part to array first'
  const countProblem = patternCountProblem(count)
  if (countProblem !== null) return countProblem
  const generated = generatedCount(count, centered)
  const totalProblem = instanceTotalProblem(generated)
  if (totalProblem !== null) return totalProblem
  const copies = Math.max(0, generated - 1) * sourceCount
  if (copies > MAX_ARRAY_COUNT) {
    return `the array would add ${copies} copies across ${sourceCount} parts; the limit is ${MAX_ARRAY_COUNT}`
  }
  return null
}

/**
 * The one pure validation both the dialog and the planner run. The count and
 * generated total follow the part pattern rules; the cross-source cap counts
 * only the new copies. A circular step error comes back as a refusal instead
 * of throwing, and the shared coincidence check catches a step that reuses a
 * source's or another copy's angle.
 */
export function validateArrayParams(
  mode: 'linear',
  params: LinearArrayParams,
  sourceCount: number,
): ArrayValidation
export function validateArrayParams(
  mode: 'circular',
  params: CircularArrayParams,
  sourceCount: number,
): ArrayValidation
export function validateArrayParams(
  mode: ArrayMode,
  params: ArrayParams,
  sourceCount: number,
): ArrayValidation
export function validateArrayParams(
  mode: ArrayMode,
  params: ArrayParams,
  sourceCount: number,
): ArrayValidation {
  if (mode === 'linear') {
    const linear = params as LinearArrayParams
    const count = Number(linear.count)
    const centered = linear.centered === true
    const limit = countLimitProblem(count, centered, sourceCount)
    if (limit !== null) return { ok: false, error: limit }
    if (signedAxis(linear.axis, linear.invert === true) === null) {
      return { ok: false, error: 'axis must be X, Y or Z' }
    }
    if (!Number.isFinite(linear.pitch)) {
      return { ok: false, error: 'pitch must be a finite number' }
    }
    if (linear.pitch < 0) return { ok: false, error: 'pitch must be 0 or more' }
    return { ok: true }
  }
  const circular = params as CircularArrayParams
  const count = Number(circular.count)
  const centered = circular.centered === true
  const equalSpacing = circular.equalSpacing !== false
  const limit = countLimitProblem(count, centered, sourceCount)
  if (limit !== null) return { ok: false, error: limit }
  if (signedAxis(circular.axis, circular.invertAxis === true) === null) {
    return { ok: false, error: 'axis must be X, Y or Z' }
  }
  if (!Number.isFinite(circular.angle)) {
    return { ok: false, error: 'angle must be a finite number of degrees; reverse the sense with Invert axis' }
  }
  if (circular.angle <= 0) {
    return { ok: false, error: 'angle must be a positive number of degrees; reverse the sense with Invert axis' }
  }
  let step: number
  try {
    step = circularStep(circular.angle, equalSpacing, count, centered)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  const coincident = circularCoincidentRefusal(
    instanceIndices(count, centered),
    step,
  )
  if (coincident !== null) return { ok: false, error: coincident }
  return { ok: true }
}

function transformProblem(transform: Transform3D | undefined, index: number): string | null {
  if (transform === undefined || transform === null || typeof transform !== 'object') {
    return `array source ${index + 1} has no transform`
  }
  for (const key of ['tx', 'ty', 'tz', 'qx', 'qy', 'qz', 'qw'] as const) {
    if (typeof transform[key] !== 'number' || !Number.isFinite(transform[key])) {
      return `array source ${index + 1} has a non-finite ${key}`
    }
  }
  return null
}

function sourceProblem(source: ArraySource, index: number, seen: Set<string>): string | null {
  if (source === null || typeof source !== 'object') return `array source ${index + 1} is malformed`
  if (typeof source.handle !== 'string' || source.handle === '') {
    return `array source ${index + 1} has no handle`
  }
  if (seen.has(source.handle)) return `array source ${index + 1} repeats handle "${source.handle}"`
  seen.add(source.handle)
  if (typeof source.docId !== 'string' || source.docId === '') {
    return `array source ${index + 1} has no document id`
  }
  if (typeof source.docRev !== 'number' || !Number.isFinite(source.docRev)) {
    return `array source ${index + 1} has a non-finite document revision`
  }
  return transformProblem(source.transform, index)
}

/**
 * Plan the copies one array confirms. Every generated instance index is mapped
 * across every source in order, so a multi-source selection stays one rigid
 * group. Each copy is a plain part_instance input: same document and revision,
 * moved from the source's settled pose, never fixed and carrying no mates.
 */
export function planPartArray(sources: readonly ArraySource[], params: LinearArrayParams): ArrayPlan
export function planPartArray(sources: readonly ArraySource[], params: CircularArrayParams): ArrayPlan
export function planPartArray(sources: readonly ArraySource[], params: ArrayParams): ArrayPlan
export function planPartArray(sources: readonly ArraySource[], params: ArrayParams): ArrayPlan {
  const mode: ArrayMode = 'pitch' in params ? 'linear' : 'circular'
  const validation = mode === 'linear'
    ? validateArrayParams('linear', params as LinearArrayParams, sources.length)
    : validateArrayParams('circular', params as CircularArrayParams, sources.length)
  if (!validation.ok) return validation
  const seen = new Set<string>()
  for (const [index, source] of sources.entries()) {
    const problem = sourceProblem(source, index, seen)
    if (problem !== null) return { ok: false, error: problem }
  }
  const count = Number(params.count)
  const centered = params.centered === true
  const indices = instanceIndices(count, centered)
  let linearAxis: Vec3 | null = null
  let circularAxis: Vec3 | null = null
  let step = 0
  if (mode === 'linear') {
    const linear = params as LinearArrayParams
    linearAxis = signedAxis(linear.axis, linear.invert === true)
  } else {
    const circular = params as CircularArrayParams
    circularAxis = signedAxis(circular.axis, circular.invertAxis === true)
    step = circularStep(circular.angle, circular.equalSpacing !== false, count, centered)
  }
  const parts: AddPartInput[] = []
  for (const offset of indices) {
    for (const source of sources) {
      let transform: Transform3D
      if (mode === 'linear' && linearAxis !== null) {
        const pitch = (params as LinearArrayParams).pitch
        const delta: Vec3 = [
          linearAxis[0] * pitch * offset,
          linearAxis[1] * pitch * offset,
          linearAxis[2] * pitch * offset,
        ]
        transform = translateTransform(source.transform, delta)
      } else {
        const axis: Vec3 = circularAxis ?? [0, 0, 1]
        transform = rotateTransformAboutPoint(
          source.transform,
          axis,
          (step * offset * Math.PI) / 180,
          [0, 0, 0],
        )
      }
      parts.push({ docId: source.docId, docRev: source.docRev, transform })
    }
  }
  return { ok: true, parts }
}
