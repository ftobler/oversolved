// Shared fixtures for the split builder test files. Not a test file itself, so
// vitest does not collect it.

import { Repository } from './query'
import { type BuildDeps, type FeatureResult } from './builder'
import type { FeatureCheckpoint } from './types3d'
import type { FeatureBase } from '../types/cad'

/** The only feature fields the bench's label edit and sweep read; kind stays open for fixtures. */
export type BenchFeature = FeatureBase & { kind: string }

export function makeDeps(overrides?: Partial<BuildDeps>): BuildDeps {
  return {
    trySolveFeature: (_feature, _repo, _partStore, _featuresById): FeatureResult => ({ status: 'ok' }),
    postRegister: () => {},
    initGlobalRepo: () => new Repository(),
    tessellateParts: () => ({}),
    ...overrides,
  }
}

export function checkpoint(spec: Record<string, unknown>): FeatureCheckpoint {
  return {
    spec,
    result: {},
    repo_snapshot: { elements: {}, ancestral: {}, byUuid: {} },
    body_store_snapshot: {},
    bodies_snapshot: {},
  }
}

export const makeTrackerDeps = () => makeDeps({
  trySolveFeature: (feature): FeatureResult => ({ status: 'ok', solved: feature.id }),
})

/**
 * The build bench's edit: append `suffix` to one feature's label, which is part
 * of the checkpoint spec `findFirstDirty` hashes, so the feature (and only it)
 * turns dirty while the geometry stays identical. A second call with a different
 * suffix is a second keystroke on the same feature, not a re-solve of the same
 * spec (that would be a fully-clean rebuild). Shared with the pure dirty test so
 * the bench cannot drift from the thing that test pins.
 */
export function labelAppendEdit(
  features: Array<BenchFeature>,
  index: number,
  suffix = 'bench',
): Array<BenchFeature> {
  return features.map((feature, i) => i === index
    ? { ...feature, label: `${String(feature.label ?? '')} ${suffix}` }
    : feature)
}

/**
 * The feature indices a label-append sweep may touch: at most `max` of them,
 * every ceil(n/max)-th on a long list, and always the last eligible one, which
 * is the tail every edit pays for. A `variable` is skipped, with a line saying
 * so: its label is the name it publishes, so appending would rename it and break
 * every downstream expression that names it. The sweep must measure an edit
 * without changing what the document means.
 */
export function labelAppendSweepIndices(
  features: ReadonlyArray<BenchFeature>,
  max = 12,
  log: (line: string) => void = console.log,
): number[] {
  const eligible: number[] = []
  features.forEach((feature, index) => {
    if (feature.kind === 'variable') {
      log(`[build bench] skip sweep feature ${index} (variable ${String(feature.label ?? feature.id ?? '')}): its label is its name`)
      return
    }
    eligible.push(index)
  })
  if (eligible.length <= max) return eligible
  const step = Math.ceil(eligible.length / max)
  const indices: number[] = []
  for (let i = 0; i < eligible.length; i += step) indices.push(eligible[i])
  const last = eligible[eligible.length - 1]
  if (indices[indices.length - 1] !== last) indices.push(last)
  return indices
}
