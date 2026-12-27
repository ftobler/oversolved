import type { PartFeature, PartInstance } from '@/types/cad'
import type { AssemblySolveStatus } from '@/kernel/solveAssembly'
import { partInstanceLabel } from '@/utils/instanceLabel'
import { featureRowName } from '@/utils/core/displayNames'

/** One line of the rebuild timing popover: a stable key, the label the user
 *  sees, and the phase's duration. */
export interface TimingRow {
  id: string
  label: string
  ms: number
}

/**
 * The part editor's rows: one per feature the last solve timed, in feature
 * order, named exactly as the feature tree names them (`extrude 2`,
 * `sketch 'Base profile'`, `width`). A feature missing from the timing table
 * (a feature that never ran) contributes no row.
 */
export function featureTimingRows(
  featureTimings: Record<string, number>,
  features: readonly PartFeature[],
): TimingRow[] {
  return features
    .filter(f => f.id in featureTimings)
    .map(f => ({ id: f.id, label: featureRowName(f, features), ms: featureTimings[f.id] }))
}

/**
 * The assembly's rows: one per part instance in tree order, then the shared
 * mate phase. A cache hit is called out because it explains why an ordinary
 * solve is cheap while a rebuild is not. A status with no timing table (an old
 * worker, or a solve that failed before measuring) yields no rows, so the
 * button and popover hide exactly as they did before.
 */
export function assemblyTimingRows(
  status: AssemblySolveStatus | null | undefined,
  instances: readonly PartInstance[],
  labelFor?: (handle: string) => string | undefined,
): TimingRow[] {
  const timings = status?.timings
  if (!timings) return []
  const cached = new Set(timings.cached)
  const rows: TimingRow[] = []
  for (const inst of instances) {
    const ms = timings.parts[inst.handle]
    if (ms === undefined) continue
    const label = partInstanceLabel(instances, inst, labelFor)
    rows.push({
      id: inst.handle,
      label: cached.has(inst.handle) ? `${label} (cached)` : label,
      ms,
    })
  }
  if (timings.subassemblies !== undefined && timings.subassemblies > 0) {
    rows.push({ id: 'subassemblies', label: 'Sub-assemblies', ms: timings.subassemblies })
  }
  rows.push({ id: 'mates', label: 'Mates', ms: timings.mates })
  return rows
}
