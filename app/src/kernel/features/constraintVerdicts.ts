/**
 * One verdict per authored constraint, from all of its solver rows.
 *
 * Most constraints lower to one row, but a group lowers to one row per member,
 * all carrying the same id. The solver answers per row, so reading any single
 * row judges the whole constraint by one member: a group whose last member
 * alone was redundant used to be cleaned up although the others held the
 * sketch.
 */

import { CONSTRAINT_FLAG, ConstraintKindCode, Role, type FlatConstraint, type FlatInput, type SolverOutput } from '@/wasm-kernel/codec'
import type { EntityLayout } from '@/wasm-kernel/lowerSketch'

export interface ConstraintVerdict {
  // Every row that states an equation is redundant, and there is one.
  redundant: boolean
  // The largest miss of its rows.
  residual: number
  // Any of its rows carries an unsatisfied solve's miss.
  culprit: boolean
  // Any of its rows holds its direction only at an arc's extreme.
  atExtreme: boolean
  // The wire rows the solver had to ignore.
  droppedRows: number[]
  // True when the solver ignored some of its rows and used the others. A guard:
  // no real solve is known to produce it, because the lowering already drops a
  // whole group for one member it cannot resolve.
  partial: boolean
}

/**
 * True for a group's anchor point: the row every other member is measured
 * from, which states no equation of its own. The solver never calls such a row
 * redundant, so counting it would keep a group that holds nothing.
 */
function statesNothing(row: FlatConstraint | undefined, layout: readonly EntityLayout[]): boolean {
  if (row?.kind !== ConstraintKindCode.group) return false
  const target = row.refs.find(entry => entry.role === Role.target)?.ref
  const anchor = row.refs.find(entry => entry.role === Role.a)?.ref
  if (target?.kind !== 'entity' || anchor?.kind !== 'entity' || target.index !== anchor.index) return false
  return target.point === anchor.point || layout[target.index]?.kind === 'point'
}

/**
 * The verdicts keyed by authored id, in wire order. `culprits` is empty on a
 * satisfied solve; the redundancy bits are only meaningful there, so an
 * unsatisfied solve passes `satisfied: false` and gets none.
 */
export function constraintVerdicts(
  out: Pick<SolverOutput, 'constraintFlags' | 'constraintMiss'>,
  input: Pick<FlatInput, 'constraints'>,
  layout: readonly EntityLayout[],
  constraintIds: ReadonlyArray<string | null>,
  satisfied: boolean,
  culprits: ReadonlySet<number>,
): Map<string, ConstraintVerdict> {
  const rowsById = new Map<string, number[]>()
  constraintIds.forEach((cid, wire) => {
    if (cid === null) return
    const rows = rowsById.get(cid)
    if (rows === undefined) rowsById.set(cid, [wire])
    else rows.push(wire)
  })
  const has = (wire: number, flag: number) => (out.constraintFlags[wire] & flag) !== 0
  const verdicts = new Map<string, ConstraintVerdict>()
  for (const [cid, rows] of rowsById) {
    const stating = rows.filter(wire => !statesNothing(input.constraints[wire], layout))
    const droppedRows = rows.filter(wire => has(wire, CONSTRAINT_FLAG.dropped))
    verdicts.set(cid, {
      redundant: satisfied && stating.length > 0
        && stating.every(wire => has(wire, CONSTRAINT_FLAG.redundant)),
      residual: rows.reduce((worst, wire) => Math.max(worst, out.constraintMiss[wire] ?? 0), 0),
      culprit: rows.some(wire => culprits.has(wire)),
      atExtreme: satisfied && rows.some(wire => has(wire, CONSTRAINT_FLAG.atExtreme)),
      droppedRows,
      partial: droppedRows.length > 0 && droppedRows.length < rows.length,
    })
  }
  return verdicts
}
