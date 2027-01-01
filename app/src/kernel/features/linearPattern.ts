// The linear pattern leaf. One direction repeats the subject along a picked
// edge or face; turning the second direction on adds the grid the retired
// rectangular mode built, with direction 1 as the column and direction 2 as the
// row. The instance keys and their order are the instance model's, so a
// rectangular document keeps every copy UUID when it migrates.
//
// Each direction has a step mode (LinearDirectionMode in types/cad.ts):
// - direction_distance (the default, and what a document written before the
//   field means): the pick or the stored vector gives the unit direction and
//   `pitch` the spacing.
// - directive_length: the pick's own length IS the spacing, so a 15 mm edge puts
//   neighbours 15 mm apart; `pitch` is not read. A pick without a length (a
//   planar face, a circle, an arc, a plane) is refused by name.
// - manual: `direction` is the step vector itself, direction and spacing in one,
//   so its magnitude is the spacing. No pick and no pitch.
// Instance i translates by i * step (the second direction by j * step2), and the
// instance model and its keys are unchanged whichever mode produced the step.
//
// The direction-step law is shared with the transform (shared/directionStep.ts);
// the shared subject dispatch and instance filtering are pattern.ts.

import type { DisposeScope } from '../occ/disposeScope'
import type { OccModule } from '../occ/occTypes'
import type { HandleTable } from '../occ/handleTable'
import type { PartSolid } from '../types3d'
import type { Repository } from '../query'
import { makeTranslationTrsf } from '../occ/transforms'
import {
  resolveDirectionStep, resolvePatternDirection, type DirectionStepOcc, type DirectionStepSpec,
} from './shared/directionStep'
import type { LinearDirectionMode } from '@/types/cad'
import { isLinearDirectionMode } from '@/utils/core/linearPatternModes'
import {
  generatedCount, instanceIndices, rectangularIndices, toInstances,
} from './patternInstances'
import {
  keptInstances, patternCountOf, patternNumber, solvePatternInstances,
  type Dict, type PatternCopy, type PatternHandleFactory,
} from './pattern'
import type { PatternResult } from './patternFeature'
import type { PartPatternResult } from './patternPart'
import { linearHandle } from './featureHandles'

export { resolvePatternDirection, lengthPickRefusal } from './shared/directionStep'

/** What resolving a direction's pick needs from the OCC side, beyond the repo.
 *  Optional so a pure caller of the copy builders keeps working: without it an
 *  axis carrier keeps its raw OCC axis sense, and a directive-length pick on a
 *  face is refused because its extent cannot be read. */
export type LinearOccContext = DirectionStepOcc

/** The stored keys one direction owns. */
interface DirectionSide {
  mode: string
  query: string
  stored: string
  invert: string
  pitch: string
  label: string
}

const SIDES: Record<1 | 2, DirectionSide> = {
  1: {
    mode: 'direction_mode', query: 'direction_query', stored: 'direction',
    invert: 'invert', pitch: 'pitch', label: 'direction',
  },
  2: {
    mode: 'direction_2_mode', query: 'direction_2_query', stored: 'direction_2',
    invert: 'invert_2', pitch: 'pitch_2', label: 'direction 2',
  },
}

/** The stored mode, or the default. An unknown spelling is refused here rather
 *  than folded to the default, so a direct leaf caller hears about it. */
function directionModeOf(sub: Dict, side: DirectionSide): LinearDirectionMode {
  const raw = sub[side.mode]
  if (raw === undefined || raw === null) return 'direction_distance'
  if (!isLinearDirectionMode(raw)) {
    throw new Error(
      `pattern: ${side.mode} must be direction_distance, directive_length or manual, got ${JSON.stringify(raw)}`,
    )
  }
  return raw
}

function invertOf(sub: Dict, side: DirectionSide): boolean {
  return (sub[side.invert] as boolean) ?? false
}

/** The stored keys one direction owns, folded into the shared step descriptor. */
function linearStepSpec(sub: Dict, keys: DirectionSide): DirectionStepSpec {
  const mode = directionModeOf(sub, keys)
  return {
    mode,
    query: (sub[keys.query] as string) ?? '',
    storedDirection: sub[keys.stored],
    invert: invertOf(sub, keys),
    pitch: mode === 'direction_distance' ? patternNumber(sub, keys.pitch, 20) : 0,
  }
}

/**
 * The step vector for one direction, one branch per mode. `invert` flips the
 * sense in every mode; the magnitude is the spacing and never changes sign.
 */
export function resolveLinearStep(
  sub: Dict,
  side: 1 | 2,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
  occ: LinearOccContext | null = null,
  featuresById: Record<string, Dict> = {},
): number[] {
  const keys = SIDES[side]
  return resolveDirectionStep(
    linearStepSpec(sub, keys),
    {
      leaf: 'pattern',
      label: keys.label,
      globalRepo,
      partStore,
      occ,
      featuresById,
    },
  )
}

/**
 * The unit drag direction of a direction_distance side. A non-zero pitch is
 * carried by the resolved step itself; pitch 0 leaves a zero step, so the
 * direction is resolved again (invert included) rather than dropping the
 * arrow: the schema allows 0 and a drag grows it from there.
 */
function distanceDirection(
  sub: Dict,
  side: 1 | 2,
  step: number[],
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
  occ: LinearOccContext | null,
  featuresById: Record<string, Dict>,
): number[] | null {
  if (directionModeOf(sub, SIDES[side]) !== 'direction_distance') return null
  const length = Math.hypot(step[0], step[1], step[2])
  if (length >= 1e-12) return step.map((c) => c / length)
  const keys = SIDES[side]
  return resolvePatternDirection(
    (sub[keys.query] as string) ?? '',
    sub[keys.stored],
    invertOf(sub, keys),
    keys.label,
    globalRepo,
    partStore,
    occ,
    featuresById,
  )
}

/**
 * The drag handles a linear pattern offers: a `pitch` arrow on the last
 * instance of direction 1, plus `pitch_2` on the last instance of direction 2
 * for a grid. Only direction_distance stores a scalar a drag can write, and a
 * count below 2 has no last instance, so those combinations emit nothing.
 * Excluded instances do not move an arrow: the anchor is the step * (count - 1)
 * position even when that copy is skipped.
 */
function linearHandles(
  sub: Dict,
  sides: readonly { side: 1 | 2; count: number; step: number[]; direction: number[] }[],
): PatternHandleFactory | undefined {
  if (sides.length === 0) return undefined
  return (reference) => {
    const out = []
    for (const entry of sides) {
      const side = SIDES[entry.side]
      const n = entry.count - 1
      const pitch = patternNumber(sub, side.pitch, 20)
      const anchor = [
        reference[0] + entry.step[0] * n,
        reference[1] + entry.step[1] * n,
        reference[2] + entry.step[2] * n,
      ]
      const handle = linearHandle(side.pitch, anchor, entry.direction, pitch, n)
      if (handle !== null) out.push(handle)
    }
    return out
  }
}

/** The copies a linear pattern generates, each with its naming key and the
 *  translation that places it. Count 1 (and 1x1) generate an empty list: the
 *  caller's quiet no-op. */
export function buildLinearCopies(
  oc: OccModule,
  scope: DisposeScope,
  sub: Dict,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
  table: HandleTable | null = null,
  featuresById: Record<string, Dict> = {},
): { copies: PatternCopy[]; warnings: string[]; extra?: Dict; handles?: PatternHandleFactory } {
  const count = patternCountOf(sub, 'count', 2)
  const centered = sub.centered === true
  const occ: LinearOccContext | null = table === null ? null : { oc, scope, table }
  const step = resolveLinearStep(sub, 1, globalRepo, partStore, occ, featuresById)
  const extra: Dict = { resolved_pitch: Math.hypot(step[0], step[1], step[2]) }
  const direction1 = count >= 2
    ? distanceDirection(sub, 1, step, globalRepo, partStore, occ, featuresById)
    : null

  if (sub.second_direction === true) {
    const count2 = patternCountOf(sub, 'count_2', 2)
    const centered2 = sub.centered_2 === true
    const total = generatedCount(count, centered) * generatedCount(count2, centered2)
    const generated = toInstances(rectangularIndices(count, count2, centered, centered2))
    const { kept, warnings } = keptInstances(generated, sub, total, `count ${count} by count_2 ${count2}`)
    const step2 = resolveLinearStep(sub, 2, globalRepo, partStore, occ, featuresById)
    extra.resolved_pitch_2 = Math.hypot(step2[0], step2[1], step2[2])
    const direction2 = count2 >= 2
      ? distanceDirection(sub, 2, step2, globalRepo, partStore, occ, featuresById)
      : null
    const sides: { side: 1 | 2; count: number; step: number[]; direction: number[] }[] = []
    if (direction1 !== null) sides.push({ side: 1, count, step, direction: direction1 })
    if (direction2 !== null) sides.push({ side: 2, count: count2, step: step2, direction: direction2 })
    const handles = linearHandles(sub, sides)
    const copies = kept.map((instance) => {
      const [i, j] = instance.index as readonly [number, number]
      // The seed cell (0,0) is the source slot, never a copy.
      return {
        key: instance.key,
        trsf: makeTranslationTrsf(
          oc,
          scope,
          step[0] * i + step2[0] * j,
          step[1] * i + step2[1] * j,
          step[2] * i + step2[2] * j,
        ),
      }
    })
    return { copies, warnings, extra, ...(handles !== undefined && { handles }) }
  }

  const generated = toInstances(instanceIndices(count, centered))
  const { kept, warnings } = keptInstances(generated, sub, generatedCount(count, centered), `count ${count}`)
  const handles = linearHandles(
    sub,
    direction1 === null ? [] : [{ side: 1, count, step, direction: direction1 }],
  )
  const copies = kept.map((instance) => {
    const i = instance.index as number
    return {
      key: instance.key,
      trsf: makeTranslationTrsf(oc, scope, step[0] * i, step[1] * i, step[2] * i),
    }
  })
  return { copies, warnings, extra, ...(handles !== undefined && { handles }) }
}

/** The `linear_pattern` leaf entry. */
export function solveLinearPattern(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  feature: Dict,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
  featuresById: Record<string, Dict> = {},
  solveContext: { variables: Record<string, number>; laterVariables: Record<string, number> } = {
    variables: {}, laterVariables: {},
  },
): PatternResult | PartPatternResult {
  const sub = (feature.linear_pattern as Dict) ?? {}
  return solvePatternInstances(
    oc, scope, table, feature, sub, globalRepo, partStore, featuresById, solveContext,
    () => buildLinearCopies(oc, scope, sub, globalRepo, partStore, table, featuresById),
  )
}
