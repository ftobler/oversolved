// The pattern_entities applier: repeat a set of sketch entities as ordinary
// authored geometry, along a line, over a grid, around a centre, or as one
// transformed copy (optionally into another sketch on the same plane). The
// reducer and its carry policy are Rust (part-core/src/mutations/sketch/
// pattern.rs); this file keeps the plan every caller shares for its refusal
// reasons (the drive rule, the command and the applier warn in the same
// words), on the math in utils/geometry/sketchPattern.

import type { PartDoc, SketchFeature } from '@/types/cad'
import { warn, findFeature, findSketchFeature } from './helpers'
import { normalizePlaneQuery } from '@/kernel/solverConstants'
import { entityDisplayName, featureDisplayName } from '@/utils/core/displayNames'
import { applyPortedMutation } from '@/session/partMutationBridge'
import {
  instanceTransforms, transformEntityParams, MAX_SKETCH_ENTITIES, type SketchPatternFields,
} from '@/utils/geometry/sketchPattern'

/** The authored step, as the Mutation variant carries it. */
export type PatternEntitiesStep = SketchPatternFields & {
  featureId: string
  sourceIds: string[]
  targetFeatureId?: string
}

/** The step's verdict when it would write: the sketch the copies land in. */
export interface PatternEntitiesPlan {
  targetId: string
}

export type PatternEntitiesRefusal = { reason: string; code: 'invalid' | 'unknown-target' }

/** A sketch's plane ref in one spelling: `Front`, `builtin_plane_front` and
 *  `@builtin_plane_front` are one plane, as are `pl1` and `@pl1`. A face query
 *  (`?`) compares as the exact stored string, since the mutation layer has no
 *  solve to resolve it. An absent plane stays empty and matches only another
 *  absent plane, matching the Rust planner. */
function normalizedPlane(plane: string | undefined): string {
  return normalizePlaneQuery(plane)
}

/**
 * The checked plan for one step, or the reason it is refused. The drive rule,
 * the command and the applier all call this, so a refusal at the boundary and a
 * no-op in the applier are the same verdict with the same words. The Rust
 * reducer re-plans the same rules and writes nothing on a refusal.
 */
export function planPatternEntities(doc: PartDoc, step: PatternEntitiesStep): PatternEntitiesPlan | PatternEntitiesRefusal {
  const rows = doc.features ?? []
  const source = findSketchFeature(doc, step.featureId)
  if (source === undefined) {
    const other = findFeature(doc, step.featureId)
    return {
      reason: other === undefined
        ? 'names no feature in this document'
        : `${featureDisplayName(other, rows)} is not a sketch`,
      code: 'unknown-target',
    }
  }

  let target: SketchFeature = source
  if (step.targetFeatureId !== undefined && step.targetFeatureId !== step.featureId) {
    if (step.mode !== 'copy') {
      return { reason: `targetFeatureId is a copy-mode field; a ${step.mode} pattern repeats inside its own sketch`, code: 'invalid' }
    }
    const other = findSketchFeature(doc, step.targetFeatureId)
    if (other === undefined) {
      const named = findFeature(doc, step.targetFeatureId)
      return {
        reason: named === undefined
          ? 'targetFeatureId names no feature in this document'
          : `targetFeatureId names ${featureDisplayName(named, rows)}, which is not a sketch`,
        code: 'unknown-target',
      }
    }
    if (normalizedPlane(source.plane) !== normalizedPlane(other.plane)) {
      const planeName = (ref: unknown): string => {
        const text = String(ref ?? '')
        const id = text.replace(/^@/, '')
        if (id.startsWith('builtin_plane_')) {
          const suffix = id.slice('builtin_plane_'.length)
          return suffix.charAt(0).toUpperCase() + suffix.slice(1)
        }
        if (text.startsWith('?') || text.startsWith('face:') || text.startsWith('edge:')
          || /\/face\/|\/edge\//.test(text)) return 'a face query'
        const row = findFeature(doc, id)
        if (row !== undefined) return featureDisplayName(row, rows)
        return 'an unlisted plane'
      }
      return {
        reason: `cannot map between different sketch planes (${planeName(source.plane)} and ${planeName(other.plane)}); `
          + 'author the geometry in the target or use add_projected_entity for a part edge',
        code: 'invalid',
      }
    }
    const frameRule = (sketch: SketchFeature): string => sketch.frame_rule === 'legacy' ? 'legacy' : 'world-up'
    if (frameRule(source) !== frameRule(other)) {
      return {
        reason: `cannot map between sketches with different frame rules (${featureDisplayName(source, rows)} and ${featureDisplayName(other, rows)}); `
          + 'their in-plane axes differ on the same plane query; re-pick one sketch\'s plane to adopt the world-up rule or author the geometry in the target',
        code: 'invalid',
      }
    }
    target = other
  }

  const built = instanceTransforms(step, { crossSketch: target !== source })
  if ('reason' in built) return { reason: built.reason, code: 'invalid' }
  const { transforms } = built

  if (!Array.isArray(step.sourceIds) || step.sourceIds.length === 0) {
    return { reason: 'sourceIds must name at least one entity', code: 'invalid' }
  }
  const byId = new Map((source.entities ?? []).map(e => [e.id, e]))
  const seen = new Set<string>()
  for (const id of step.sourceIds) {
    if (seen.has(id)) continue  // a source listed twice is copied once
    seen.add(id)
    const def = byId.get(id)
    if (def === undefined) {
      return {
        reason: `the picked source names no entity in ${featureDisplayName(source, rows)}; use a bare entity id from that sketch`,
        code: 'unknown-target',
      }
    }

    const block = source.initial?.[id] ?? []
    for (const t of transforms) {
      if (transformEntityParams(def.kind, block, t, def.handles) === null) {
        return {
          reason: `${entityDisplayName(source, id) ?? 'the picked source'} has no copyable parameter block`,
          code: 'invalid',
        }
      }
    }
  }

  const adding = transforms.length * seen.size
  const holding = (target.entities ?? []).length
  if (holding + adding > MAX_SKETCH_ENTITIES) {
    return {
      reason: `would add ${adding} entities to the ${holding} already in ${featureDisplayName(target, rows)}; the sketch holds at most ${MAX_SKETCH_ENTITIES}`,
      code: 'invalid',
    }
  }
  return { targetId: target.id }
}

/**
 * pattern_entities: copy `sourceIds` of the sketch `featureId` once per
 * instance transform as authored geometry, carrying the constraints among the
 * sources onto each copy. A refused step warns and leaves the document
 * untouched; the drive boundary is the user-visible refusal.
 */
export function applyPatternEntities(doc: PartDoc, step: PatternEntitiesStep): void {
  const plan = planPatternEntities(doc, step)
  if ('reason' in plan) {
    warn(`pattern_entities: ${plan.reason}`, { featureId: step.featureId })
    return
  }
  applyPortedMutation(doc, { ...step, type: 'pattern_entities' })
}
