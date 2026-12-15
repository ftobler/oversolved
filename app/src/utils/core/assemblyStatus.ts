/**
 * The one place "what did the assembly solve decide?" is read for display.
 *
 * The assembly counterpart of `featureFailure.ts`. Every row mark and the one
 * banner ask these pure predicates, so no consumer re-derives failure from a
 * partial signal (`stale`, a throw, solveError) the way the tree used to.
 *
 * `AssemblySolveStatus` already carries the whole verdict: the Rust overall
 * status, the per-mate marks and the per-part bundle marks. These functions
 * translate that object into a row mark, plus the document's own unfinished
 * state that never reaches the solve (an unpicked mate ref), no React, no
 * store, no viewport.
 */
import { EMPTY_PART_ERROR, type AssemblySolveStatus } from '@/kernel/solveAssembly'
import type { MateRef } from '@/types/cad'
import { isMateRefEmpty } from '@/utils/mateKinds'
import { NO_MARK, type StatusMark } from './statusMark'

/**
 * The rigid-mate acceptance tolerance for one mate's weighted residual norm
 * (mm, or dimensionless for axes), matching the plan's user-set 1e-4. The Rust
 * solver's overall `mate_status` reads each row in its own units instead:
 * length rows relative to the drawing's characteristic length and angular rows
 * against `RESIDUAL_ANGLE_TOL` in `mate-solver/src/tolerance.rs`. This per-mate
 * mark stays one absolute acceptance for the whole block.
 */
export const MATE_RESIDUAL_TOL = 1e-4

/** The shared item mark (utils/core/statusMark.ts) plus the assembly's cause. */
export interface AssemblyMark extends StatusMark {
  // Why the row marked, so a consumer can word the cause without re-deriving it
  // from a partial signal. Every cause renders the same way: the row's icon
  // takes the level's badge, exactly like a part editor feature row. `empty` is
  // a part that loaded with no solid body: red, but a mate to its frame anchors
  // is fine.
  cause?: 'error' | 'stale' | 'part' | 'incomplete' | 'empty'
}

const OK: AssemblyMark = NO_MARK

/**
 * Whether mate `id` failed in the last solve, and why.
 *
 * A model cause wins over a stale reference: a solver trap or an unsupported
 * mate kind is a real error the user can act on, and it must mark even though
 * `stale` is unset on the trap path. Only a bare unresolved reference falls
 * through to the re-pick advice.
 *
 * `refs`, when given, are the mate's two authored references. One with no pick
 * is decided here, from the document, before the solve is read: an empty mate
 * is not sent to the solver at all (utils/assemblySolveInput.ts), and a
 * half-picked one would otherwise reach the stale branch and tell the user to
 * re-pick a slot that was never filled. The referenced part handles are read
 * from the same object, so a mate whose reference names a part that failed to
 * load names that cause instead of telling the user to re-pick geometry that is
 * actually fine. An empty part is skipped in that check: its frame anchors
 * still solve, and a ref into its geometry already reports stale on its own. */
export function mateFailure(
  id: string,
  status: AssemblySolveStatus | null,
  refs?: { ref_a: MateRef; ref_b: MateRef },
): AssemblyMark {
  if (refs) {
    const missingA = isMateRefEmpty(refs.ref_a)
    const missingB = isMateRefEmpty(refs.ref_b)
    if (missingA || missingB) {
      const message = missingA && missingB
        ? 'Pick both references.'
        : `Pick reference ${missingA ? 'A' : 'B'}.`
      return { failed: true, level: 'error', message, cause: 'incomplete' }
    }
  }

  const result = status?.mates[id]
  if (!result) return OK

  if (result.error) return { failed: true, level: 'error', message: result.error, cause: 'error' }

  const refPartFailed = refs !== undefined &&
    [refs.ref_a.part, refs.ref_b.part].some(part => {
      const mark = partFailure(part, status)
      return mark.failed && mark.cause !== 'empty'
    })
  if (refPartFailed) {
    return { failed: true, level: 'error', message: 'The referenced part failed to load.', cause: 'part' }
  }

  if (result.stale) {
    return { failed: true, level: 'error', message: 'A reference no longer resolves; re-pick it.', cause: 'stale' }
  }

  // The solver's per-mate residual norm rides the output wire; a real mate that
  // did not converge inside the acceptance tolerance is marked here rather than
  // only in the overall verdict. A non-finite value is the solver's "dropped
  // mate" sentinel and is not a failure. This branch outranks the limit mark: a
  // joint that is past a bound AND not holding is a conflict, not a resting
  // stop, and it must join the problem list. A stop reached exactly has a zero
  // residual and falls through to the limit branch below.
  if (
    typeof result.residual === 'number' &&
    Number.isFinite(result.residual) &&
    result.residual > MATE_RESIDUAL_TOL
  ) {
    // A non-converged solve is a reseed problem, not a conflict: say so, so
    // the user does not start deleting mates.
    if (status?.verdict === 'not_converged') {
      return {
        failed: true,
        level: 'warning',
        message: 'The solver did not reach this mate from the seed; reseed the part or check flip.',
        cause: 'error',
      }
    }
    return {
      failed: true,
      level: 'error',
      message: 'The mate is not holding to tolerance.',
      cause: 'error',
    }
  }

  // A joint resting on an authored bound is a valid solve, so this is a warning
  // that has not failed. What the user needs to know is which bound the joint
  // is against, which the residual cannot say at a stop reached exactly.
  if (result.limit !== undefined) {
    const min = result.limit === 'min' || result.limit === 'both'
    const max = result.limit === 'max' || result.limit === 'both'
    const where = min && max ? 'at a bound on both ends' : min ? 'at the minimum' : 'at the maximum'
    return {
      failed: false,
      level: 'warning',
      message: `The joint is ${where} of its range.`,
    }
  }
  return OK
}

/**
 * Whether part instance `handle` failed to load or loaded empty. Absent means
 * healthy; only a bundle that failed, or that holds no solid body, records an
 * entry. An empty part is a red error mark even though `failed` on its result
 * stays false: the row is not what the user asked for, but the instance itself
 * is placed and its frame anchors are matable.
 */
export function partFailure(handle: string, status: AssemblySolveStatus | null): AssemblyMark {
  const result = status?.parts[handle]
  if (!result) return OK
  if (result.empty) {
    return {
      failed: true,
      level: 'error',
      message: result.error || EMPTY_PART_ERROR,
      cause: 'empty',
    }
  }
  if (!result.failed) {
    // A rigid sub-assembly whose own solve did not converge still entered at
    // its solved poses; the row warns with the child's verdict instead of
    // reddening the parent's placement.
    if (result.warning) return { failed: false, level: 'warning', message: result.warning, cause: 'part' }
    return OK
  }
  return { failed: true, level: 'error', message: result.error || 'The part failed to load.', cause: 'part' }
}

/**
 * The overall solve verdict as one mark for the assembly root row and banner.
 *
 * Overconstrained, failed and unavailable are hard errors. Underconstrained is
 * informational: the assembly is valid, it just still has freedom, which is
 * normal for a moving assembly. It carries no mark (`level: null`) but keeps
 * the verdict and the DOF count for the viewport readout. A trivial or absent
 * solve is no mark.
 *
 * `nameFor`, when given, turns a mate id into its display label so the
 * overconstrained message names the mates the user sees.
 */
export function assemblyVerdict(
  status: AssemblySolveStatus | null,
  nameFor?: (id: string) => string | undefined,
): AssemblyMark & { verdict: string } {
  const verdict = status?.verdict ?? 'none'

  if (verdict === 'overconstrained') {
    // Name the mates that participated: every one that is not itself stale is
    // part of the conflict the user has to resolve.
    const ids = Object.keys(status?.mates ?? {}).filter(id => !status?.mates[id]?.stale)
    const names = ids.map(id => nameFor?.(id) ?? id)
    const which = names.length > 0 ? `: ${names.join(', ')}` : ''
    return {
      failed: true,
      level: 'error',
      message: `The mates cannot all be satisfied${which}.`,
      verdict,
      cause: 'error',
    }
  }
  if (verdict === 'not_converged') {
    return {
      failed: true,
      level: 'warning',
      message: 'The solver did not converge from the current seed; reseed a part or check flip.',
      verdict,
      cause: 'error',
    }
  }
  if (verdict === 'failed') {
    return {
      failed: true,
      level: 'error',
      message: status?.error || 'The mate solver failed.',
      verdict,
      cause: 'error',
    }
  }
  if (verdict === 'unavailable') {
    return {
      failed: true,
      level: 'error',
      message: status?.error || 'The mate solver is not available.',
      verdict,
      cause: 'error',
    }
  }
  if (verdict === 'underconstrained') {
    const dof = status?.dof ?? 0
    // No level: a moving assembly is normally underconstrained, so it is no
    // mark. The viewport's quiet DOF readout shows the count.
    return {
      failed: false,
      level: null,
      message: `Underconstrained: ${dof} degree${dof === 1 ? '' : 's'} of freedom.`,
      verdict,
    }
  }
  return { ...OK, verdict }
}
