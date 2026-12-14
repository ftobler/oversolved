/**
 * The one sentence a sketch's underconstrained state is stated in.
 *
 * Two surfaces read it and must not drift: the kernel's stored warning
 * (`kernel/features/sketch.ts` `underconstrainedWarning`, which MCP and the
 * regression baseline pin) and the status card's brief line
 * (`utils/core/featureFailure.ts` `summary`). This module carries no kernel
 * code, so the card can compose the head without pulling the sketch feature
 * into the tree's import graph.
 */
export function underconstrainedHead(dof: number): string {
  return `Underconstrained: ${dof} degree${dof === 1 ? '' : 's'} of freedom.`
}

/** The verdict a sketch reports when it has no plane pick: an incomplete edit,
 *  not a failed solve. It is skipped before the solver runs and draws nothing. */
export const SKETCH_NEEDS_PLANE_STATUS = 'needs_plane'
export const SKETCH_NEEDS_PLANE_WARNING = 'Unplaced: the sketch has no plane; pick a plane to place it.'
