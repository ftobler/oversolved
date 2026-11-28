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
 * The build bench's edit: append to one feature's label, which is part of the
 * checkpoint spec `findFirstDirty` hashes, so the feature (and only it) turns
 * dirty while the geometry stays identical. Shared with the pure dirty test so
 * the bench cannot drift from the thing that test pins.
 */
export function labelAppendEdit(
  features: Array<BenchFeature>,
  index: number,
): Array<BenchFeature> {
  return features.map((feature, i) => i === index
    ? { ...feature, label: `${String(feature.label ?? '')} bench` }
    : feature)
}
