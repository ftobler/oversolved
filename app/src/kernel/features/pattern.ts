// The pattern core the two pattern kinds share: a body pattern copies a whole
// body, a feature pattern repeats earlier features' own add or cut. Each kind's
// leaf (linearPattern.ts, circularPattern.ts) builds the instance list and the
// rigid transform that places each one; here the list becomes geometry.
//
// - `body` copies a whole body. `operation: add` fuses the copies into the
//   source body and `operation: new` mints one body per copy; that half lives in
//   patternPart.ts.
// - `feature` repeats one or more earlier solid-producing features' own add or
//   cut inside the body each feature already shaped. A body array plus a boolean
//   can produce the same geometry, but it needs the material as its own body
//   first and a merge afterwards; this subject asks the kernel for each source
//   feature's tool once and applies those tools at each copy position through the
//   same `applyPartOperation` every producer uses.
//
// Each source feature's tool is obtained by re-solving the source feature with
// its operation forced to `new` into a throwaway body store: the same leaf, the
// same profile resolution and the same names, with no second geometry builder.
// Those scratch bodies are released at the end of this solve; they never enter
// the real store, so no part row or checkpoint sees them.
//
// Several sources are a union: every source's tool is applied at every grid
// instance, in the order the sources sit in the feature log (then each source's
// own output order). The first source's first produced body is the instance-0
// seed, because the grid always leaves the seed slot to the sources. A source
// that no longer exists or now sits after the pattern is dropped with a named
// warning on the result; a pattern left with no source is refused by name.

import type { DisposeScope } from '../occ/disposeScope'
import type { OccModule, OccShape, OccTrsf } from '../occ/occTypes'
import type { HandleTable } from '../occ/handleTable'
import type { PartSolid } from '../types3d'
import { clearConsumedPartAncestry, type Repository } from '../query'
import type { Vec3 } from '@/utils/vec3'
import {
  applyPartPattern, applyPartPatternCut, resolvePatternSourcePart, type PartPatternResult,
} from './patternPart'
import { solveFeaturePattern, type PatternResult } from './patternFeature'
import { resolvePatternTargetPart } from './patternTarget'
import { NeedsPickError } from '../errors'
import { subjectReferenceCentre } from './patternReference'
import { FoldedWalls, markSitesOfPart, markedWalls } from './markCarry'
import type { FeatureHandle } from './featureHandles'
import { patternSubject } from '@/utils/core/patternSubject'
import { canonicalSkip, skipValue, type SkipEntry } from '@/utils/core/patternSkip'
import {
  filterSkippedInstances,
  instanceTotalProblem,
  staleSkipWarnings,
  type PatternInstance,
} from './patternInstances'

export type Dict = Record<string, unknown>

/** One copy to build: its naming key and the rigid transform that places it.
 *  The key, not the array position, is what `arrayInstancePath` records, so a
 *  skipped or reverse-side instance cannot renumber its siblings. */
export interface PatternCopy {
  key: string
  trsf: OccTrsf
}

/** The stored skip list, canonical. A text spelling is accepted here too: the
 *  drive parses it before it stores, but a direct leaf caller may not. */
export function skipOf(sub: Dict): SkipEntry[] {
  const raw = sub.skip
  if (raw === undefined || raw === null) return []
  const value = skipValue(raw)
  if ('error' in value) throw new Error(`pattern: skip ${value.error}`)
  return canonicalSkip(value.skip)
}

/** The generated instances after the skip list, plus the warning a stale skip
 *  entry earns. The cap is checked on the generated total before skips, so a
 *  centered count cannot slip past it by skipping half the copies. */
export function keptInstances(
  generated: PatternInstance[],
  sub: Dict,
  total: number,
  setting: string,
): { kept: PatternInstance[]; warnings: string[] } {
  const cap = instanceTotalProblem(total)
  if (cap !== null) throw new Error(`pattern: ${cap}`)
  const filtered = filterSkippedInstances(generated, skipOf(sub))
  return { kept: filtered.kept, warnings: staleSkipWarnings(filtered.stale, setting) }
}

/** The count rule every axis shares: a whole number of at least 1 and within
 *  the cap. A string is an expression and is judged after it resolves, so only
 *  a literal number can be refused here. */
export function patternCountOf(sub: Dict, key: string, fallback: number): number {
  const count = Number(sub[key] ?? fallback)
  const value = Number.isFinite(count) ? count : NaN
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`pattern: ${key} must be a whole number of at least 1; 1 keeps only the original, got ${sub[key]}`)
  }
  return value
}

/** A required finite number with a default, shared by the pitch and angle
 *  fields. The expression resolver has already turned a string into a number. */
export function patternNumber(sub: Dict, key: string, fallback: number): number {
  const n = Number(sub[key] ?? fallback)
  if (!Number.isFinite(n)) throw new Error(`pattern: ${key} must be a finite number, got ${sub[key]}`)
  return n
}

/** Builds the drag handles a kind offers once the shared dispatch has the
 *  source subject's reference point. Kept out of `extra` so no function ever
 *  rides the result payload. */
export type PatternHandleFactory = (reference: Vec3) => FeatureHandle[]

/** The copies a kind built, plus the computed values a result reports back to
 *  the editor (the pattern's resolved spacing) and its handle factory. */
export interface PatternCopies {
  copies: PatternCopy[]
  warnings: string[]
  extra?: Dict
  handles?: PatternHandleFactory
}

/** Attach the kind's handles to a result when the reference resolved and the
 *  kind offered at least one arrow. */
function withHandles<T extends { handles?: FeatureHandle[] }>(
  result: T,
  handles: readonly FeatureHandle[],
): T {
  return handles.length === 0 ? result : { ...result, handles: [...handles] }
}

/** Merge the instance model's warnings and the leaf's computed values into a
 *  leaf result. */
function withWarnings<T extends { solver_warning?: string }>(
  result: T,
  warnings: readonly string[],
  extra?: Dict,
): T {
  const merged = extra === undefined ? result : { ...result, ...extra }
  if (warnings.length === 0) return merged
  const joined = [result.solver_warning, ...warnings].filter((part): part is string => !!part).join('; ')
  return { ...merged, solver_warning: joined }
}

/**
 * Solve a pattern of either subject from the copies one kind built. A body
 * pattern copies a body through the grid; a feature pattern reapplies an earlier
 * feature's own add or cut.
 */
export function solvePatternInstances(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  feature: Dict,
  sub: Dict,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
  featuresById: Record<string, Dict>,
  solveContext: { variables: Record<string, number>; laterVariables: Record<string, number> },
  // Lazy so the subject's own diagnosis (a missing source body, a source that
  // names several) still comes before any direction or axis is resolved, the
  // order the single-kind leaf used to have.
  build: () => PatternCopies,
): PatternResult | PartPatternResult {
  const featureId = (feature.id as string) ?? ''
  // A document authored before the subject field is read from the source it
  // actually names. The editor and the boolean leaf share this one rule, so an
  // old feature pattern is not silently edited or expanded as a body pattern.
  const subject = patternSubject(sub)

  if (subject === 'body') {
    const part = resolvePatternSourcePart(sub, partStore)
    const operation = (sub.operation as string) ?? 'add'
    // The handle reference is the source part's bounding-box centre before any
    // copy transform. Read only when a kind offered an arrow so patterns
    // without one never touch OCC for it (and count 1 never touches the
    // source shape at all).
    const copyHandles = (built: PatternCopies) => built.handles === undefined
      ? []
      : (() => {
          if (part.shape === null) return []
          const reference = subjectReferenceCentre(oc, scope, [table.get<OccShape>(part.shape)])
          return reference === null ? [] : built.handles(reference)
        })()

    // Cut is an instance pattern's body option: the placed copies subtract
    // from the target part instead of fusing into it or minting bodies.
    if (operation === 'cut') {
      if (feature.kind !== 'instance_pattern') {
        throw new Error('pattern: cut is only supported on an instance pattern')
      }
      const targetRef = (sub.target_body as string) ?? ''
      if (targetRef.trim() === '') {
        throw new NeedsPickError('pattern: target part is required; pick a part to cut')
      }
      const target = resolvePatternTargetPart(targetRef, partStore, 'pattern')
      const built = build()
      const handles = copyHandles(built)
      if (built.copies.length === 0) {
        const noop: PartPatternResult = {
          status: 'ok',
          body_id: target.id,
          body_ids: [target.id],
          operation: 'cut',
        }
        return withHandles(withWarnings(noop, built.warnings, built.extra), handles)
      }
      const result = applyPartPatternCut(
        oc, scope, table, part, target, built.copies, featureId, partStore,
      )
      return withHandles(withWarnings(result, built.warnings, built.extra), handles)
    }

    // The merge target is an Add field: "new" mints independent parts and
    // ignores whatever the target row still stores (the mirror's
    // keep_original/merge precedent for a field one mode ignores). A target
    // that resolves to the source itself is the fuse-into-the-source path, so
    // a stale pick stays harmless.
    const targetRef = (sub.target_body as string) ?? ''
    const resolvedTarget = operation === 'add' && targetRef !== ''
      ? resolvePatternTargetPart(targetRef, partStore, 'pattern')
      : null
    const distinctTarget = resolvedTarget !== null && resolvedTarget.id !== part.id ? resolvedTarget : null
    const built = build()
    const handles = copyHandles(built)
    // Count 1, 1x1, or a skip list covering every generated instance, leaves the
    // source exactly as it was: ok, no warning, and `new` mints nothing. A
    // distinct target still fuses the source alone into it, because the user
    // asked for this part into that one.
    if (built.copies.length === 0 && distinctTarget === null) {
      const noop: PartPatternResult = {
        status: 'ok',
        body_id: part.id,
        body_ids: operation === 'new' ? [] : [part.id],
        operation,
      }
      return withHandles(withWarnings(noop, built.warnings, built.extra), handles)
    }
    const result = applyPartPattern(
      oc, scope, table, part, built.copies, operation, featureId, partStore, distinctTarget,
      markSitesOfPart(globalRepo, part), new FoldedWalls(markedWalls(globalRepo)),
    )
    // Delete original is an instance pattern's body-new option. The body add
    // path and the feature subject ignore a stored flag, as do the other
    // pattern kinds sharing this dispatch.
    if (
      feature.kind === 'instance_pattern'
      && operation === 'new'
      && built.copies.length > 0
      && sub.delete_original === true
    ) {
      // The copy bodies keep their handles; only the source part row and its
      // producer's claim on the shape go, the same bookkeeping delete_body
      // uses so later picks on the source fail like any deleted body.
      if (part.shape !== null) {
        table.releaseFor(part.shape, part.modified_by.at(-1) ?? part.created_by)
      }
      clearConsumedPartAncestry(globalRepo, part.id, part.created_by || '')
      delete partStore[part.id]
    }
    return withHandles(withWarnings(result, built.warnings, built.extra), handles)
  }

  if (subject === 'feature') {
    const built = build()
    return solveFeaturePattern(
      oc, scope, table, feature, sub, globalRepo, partStore, featuresById, solveContext,
      built.copies, built.warnings, built.extra,
      built.handles === undefined ? {} : { handles: built.handles },
    )
  }

  throw new Error(`pattern: unknown subject '${subject}'; choose body or feature`)
}
