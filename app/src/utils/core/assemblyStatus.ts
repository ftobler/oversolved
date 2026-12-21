/**
 * The one place "what did the assembly solve decide?" is read for display.
 *
 * The assembly counterpart of `featureFailure.ts`. Every row mark, the status
 * cards and the solver toast ask these pure predicates, so no consumer
 * re-derives failure from a partial signal (`stale`, a throw, solveError) the
 * way the tree used to.
 *
 * `AssemblySolveStatus` already carries the whole verdict: the Rust overall
 * status, the per-mate marks and the per-part bundle marks. These functions
 * translate that object into a row mark, plus the document's own unfinished
 * state that never reaches the solve (an unpicked mate ref), no React, no
 * store, no viewport.
 */
import { EMPTY_PART_ERROR, type AssemblySolveStatus, type MateResult } from '@/kernel/solveAssembly'
import type { MateFeatureDef } from '@/types/cad'
import { isMateRefEmpty } from '@/utils/mateKinds'
import { mateSolveKey, type MateSolveKeyInput } from '@/utils/mateSolveKey'
import { NO_MARK, type RowLevel, type StatusMark } from './statusMark'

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
 * The solve result for `mate`, but only while it still describes the mate the
 * document holds. The editor defers solves while a pick chip is armed, so the
 * stored result may have been computed before the last ref or parameter edit;
 * `undefined` is the pending state and every reader treats it as no verdict.
 *
 * `solvedKey` is optional on older replies, which read as matching today's
 * behaviour.
 */
export function currentMateResult(
  status: AssemblySolveStatus | null | undefined,
  mate: { id: string } & MateSolveKeyInput,
): MateResult | undefined {
  const result = status?.mates[mate.id]
  if (!result) return undefined
  if (result.solvedKey === undefined) return result
  return result.solvedKey === mateSolveKey(mate) ? result : undefined
}

/**
 * The mates an overconstrained verdict names: every current, non-stale mate in
 * the solve result. Both the whole-assembly wording and the per-mate conflict
 * mark read this list, so the toast and the row badges cannot disagree on who
 * is in the conflict.
 */
export function overconstrainedMateIds(
  status: AssemblySolveStatus | null,
  mateFor?: (id: string) => ({ id: string } & MateSolveKeyInput) | undefined,
): string[] {
  if (status?.verdict !== 'overconstrained') return []
  return Object.keys(status.mates ?? {}).filter(id => {
    // When the caller supplies current definitions, an id missing from them was
    // deleted from the document and cannot be named in the conflict; without
    // them the solve result itself is the only membership list.
    if (!mateFor) {
      const result = status.mates[id]
      return result !== undefined && !result.stale
    }
    const mate = mateFor(id)
    if (!mate) return false
    const result = currentMateResult(status, mate)
    return result !== undefined && !result.stale
  })
}

/**
 * Whether mate `id` failed in the last solve, and why.
 *
 * A model cause wins over a stale reference: a solver trap or an unsupported
 * mate kind is a real error the user can act on, and it must mark even though
 * `stale` is unset on the trap path. Only a bare unresolved reference falls
 * through to the re-pick advice.
 *
 * `mate`, when given, is the document's mate definition. One ref with no pick
 * is decided here, from the document, before the solve is read: an empty mate
 * is not sent to the solver at all (utils/assemblySolveInput.ts), and a
 * half-picked one would otherwise reach the stale branch and tell the user to
 * re-pick a slot that was never filled. The referenced part handles are read
 * from the same object, so a mate whose reference names a part that failed to
 * load names that cause instead of telling the user to re-pick geometry that is
 * actually fine. An empty part is skipped in that check: its frame anchors
 * still solve, and a ref into its geometry already reports stale on its own.
 * The result is read through `currentMateResult`, so a verdict computed for
 * older refs or params is pending rather than a failure.
 *
 * Under an overconstrained verdict a named mate always carries an error mark,
 * even when its own residual is under tolerance: the conflict has no other
 * persistent surface once the toast fades, and opening the mate shows why it is
 * part of it. `nameFor` and `mateFor` word that conflict with the display
 * labels and current definitions the caller already has. */
export function mateFailure(
  id: string,
  status: AssemblySolveStatus | null,
  mate?: MateFeatureDef,
  options?: {
    nameFor?: (id: string) => string | undefined
    mateFor?: (id: string) => ({ id: string } & MateSolveKeyInput) | undefined
  },
): AssemblyMark {
  if (mate) {
    const missingA = isMateRefEmpty(mate.ref_a)
    const missingB = isMateRefEmpty(mate.ref_b)
    if (missingA || missingB) {
      const message = missingA && missingB
        ? 'Pick both references.'
        : `Pick reference ${missingA ? 'A' : 'B'}.`
      return { failed: true, level: 'error', message, cause: 'incomplete' }
    }
  }

  const result = mate ? currentMateResult(status, { id, ...mate }) : status?.mates[id]
  if (!result) return OK

  if (result.error) return { failed: true, level: 'error', message: result.error, cause: 'error' }

  const refPartFailed = mate !== undefined &&
    [mate.ref_a.part, mate.ref_b.part].some(part => {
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

  // A participating mate at a small residual still belongs to the conflict: the
  // verdict names it, so its row must carry an error badge and its status card
  // must say what it conflicts with. This outranks a limit warning because the
  // mate is past being a resting stop.
  if (status?.verdict === 'overconstrained') {
    const named = overconstrainedMateIds(status, options?.mateFor)
    if (named.includes(id)) {
      const others = named
        .filter(other => other !== id)
        .map(other => options?.nameFor?.(other) ?? other)
      return {
        failed: true,
        level: 'error',
        message: others.length > 0
          ? `This mate conflicts with: ${others.join(', ')}.`
          : 'This mate conflicts with the rest of the assembly.',
        cause: 'error',
      }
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

/** A part row's badge: its failure mark, or the `free` dot (statusMark.ts
 *  `RowLevel`) when nothing failed and the part can still move. */
export interface PartRowMark extends Omit<AssemblyMark, 'level' | 'cause'> {
  level: RowLevel | null
  cause?: AssemblyMark['cause'] | 'free'
}

/**
 * How many independent ways the last measured solve says part `handle` can
 * still move, or undefined when it was not measured (no solve yet, a failed
 * or poisoned solve, a bundle that never entered the solver). Undefined is
 * unknown, never held: the triad gate shows on it.
 */
export function partFreeDof(handle: string, status: AssemblySolveStatus | null): number | undefined {
  return status?.freeDof?.[handle]
}

/**
 * The assembly part row's badge. Failure outranks freedom: an error or a
 * warning keeps its own dot, and only a healthy part that the last solve
 * measured as still movable takes the blue `free` dot. A fully held, fixed or
 * unmeasured part has none.
 */
export function partRowMark(handle: string, status: AssemblySolveStatus | null): PartRowMark {
  const failure = partFailure(handle, status)
  if (failure.level !== null) return failure
  const free = partFreeDof(handle, status)
  if (free === undefined || free <= 0) return failure
  return {
    failed: false,
    level: 'free',
    message: `Free to move: ${free} ${free === 1 ? 'degree' : 'degrees'} of freedom.`,
    cause: 'free',
  }
}

/**
 * The overall solve verdict as one mark for the solver toast and the drive
 * reply; the mate rows carry their own marks through `mateFailure`.
 *
 * Overconstrained, failed and unavailable are hard errors. Underconstrained is
 * informational: the assembly is valid, it just still has freedom, which is
 * normal for a moving assembly. It carries no mark (`level: null`) but keeps
 * the verdict and the DOF count for the viewport readout. A trivial or absent
 * solve is no mark.
 *
 * `nameFor`, when given, turns a mate id into its display label so the
 * overconstrained message names the mates the user sees. `mateFor`, when
 * given, supplies the current mate definition so a stale verdict from an
 * older solve is ignored through `currentMateResult`.
 */
export function assemblyVerdict(
  status: AssemblySolveStatus | null,
  nameFor?: (id: string) => string | undefined,
  mateFor?: (id: string) => ({ id: string } & MateSolveKeyInput) | undefined,
): AssemblyMark & { verdict: string } {
  const verdict = status?.verdict ?? 'none'

  if (verdict === 'overconstrained') {
    // Name the mates that participated: every one that is not itself stale is
    // part of the conflict the user has to resolve. A pending result has no
    // current verdict, so it is not named, matching `mateFailure`'s badges.
    const ids = overconstrainedMateIds(status, mateFor)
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
