// The projections of one sketch whose source is gone, as the open sketch editor
// shows them: which elements to paint red and what the tile on them says. The
// solve's `projection_dormant` is the one answer to "is the source missing"; a
// second projection the solve refused on a live element is not in it.

import type { PartConstraint, SketchFeature } from '@/types/cad'
import { constraintDisplayName } from '@/utils/core/displayNames'

export interface BrokenProjection {
  constraint: PartConstraint
  // The projected element, or every kept member of a face outline.
  entityIds: string[]
  // What the tile tells the user, by name and without an id.
  message: string
}

/** The two lists of a sketch's solve result this reads. */
export interface BrokenProjectionReport {
  projection_dormant?: readonly string[]
  projection_unpositioned?: readonly string[]
}

function projectedEntityIds(constraint: PartConstraint): string[] {
  if (constraint.target !== undefined) return [String(constraint.target).replace(/^\$/, '')]
  const excluded = new Set(constraint.excluded ?? [])
  return Object.entries(constraint.members ?? {})
    .filter(([token]) => !excluded.has(token))
    .map(([, memberId]) => memberId)
}

export function brokenProjections(
  sketch: SketchFeature | undefined,
  report: BrokenProjectionReport | null | undefined,
): BrokenProjection[] {
  const dormant = new Set(report?.projection_dormant ?? [])
  if (sketch === undefined || dormant.size === 0) return []
  const unpositioned = new Set(report?.projection_unpositioned ?? [])
  return (sketch.constraints ?? [])
    .filter(constraint => constraint.kind === 'projection' && dormant.has(constraint.id))
    .map(constraint => {
      const name = constraintDisplayName(sketch, constraint.id) ?? 'the projection'
      const state = unpositioned.has(constraint.id)
        ? 'It has no geometry.'
        : 'The geometry stays where it was.'
      return {
        constraint,
        entityIds: projectedEntityIds(constraint),
        message: `${name.charAt(0).toUpperCase()}${name.slice(1)}: source is gone. ${state}`,
      }
    })
}
