// The shared direction-step law is the linear pattern's and the transform's
// one source: the pattern wrapper folds its side keys into a descriptor, and
// both modes must produce the same vector for the same pick and length.

import { describe, it, expect } from 'vitest'
import { resolveLinearStep } from '../../linearPattern'
import { resolveDirectionStep } from '../directionStep'
import { Repository } from '../../../query'
import type { PartSolid } from '../../../types3d'

type Dict = Record<string, unknown>
const store: Record<string, PartSolid> = {}

function repoWith(payloads: Record<string, Dict>): Repository {
  const repo = new Repository()
  for (const [ref, payload] of Object.entries(payloads)) {
    repo.register(ref.startsWith('@') ? ref.slice(1) : ref, payload)
  }
  return repo
}

describe('shared direction step parity with the linear pattern', () => {
  it('matches direction_distance, directive_length and manual steps', () => {
    const repo = repoWith({
      '@ex1/edge0': { start: [0, 0, 0], end: [3, 4, 0] },
      '@ex1/face0': { type: 'flatface', normal: [0, 0, 1], centroid: [0, 0, 0] },
    })
    const cases: { sub: Dict; spec: Parameters<typeof resolveDirectionStep>[0] }[] = [
      {
        sub: { direction: [1, 0, 0], pitch: 7, invert: true },
        spec: { mode: 'direction_distance', query: '', storedDirection: [1, 0, 0], invert: true, pitch: 7 },
      },
      {
        sub: { direction_query: '@ex1/edge0', pitch: 10 },
        spec: { mode: 'direction_distance', query: '@ex1/edge0', storedDirection: undefined, invert: false, pitch: 10 },
      },
      {
        sub: { direction_mode: 'directive_length', direction_query: '@ex1/edge0' },
        spec: { mode: 'directive_length', query: '@ex1/edge0', storedDirection: undefined, invert: false, pitch: 0 },
      },
      {
        sub: { direction_mode: 'manual', direction: [10, 0, 5], invert: true },
        spec: { mode: 'manual', query: '', storedDirection: [10, 0, 5], invert: true, pitch: 0 },
      },
    ]
    for (const { sub, spec } of cases) {
      expect(resolveLinearStep(sub, 1, repo, store)).toEqual(
        resolveDirectionStep(spec, {
          leaf: 'pattern', label: 'direction', globalRepo: repo, partStore: store,
        }),
      )
    }
  })

  it('keeps the linear pattern directive_length hint and gives the transform its own', () => {
    expect(() => resolveLinearStep({ direction_mode: 'directive_length' }, 1, new Repository(), store))
      .toThrow(/pattern: direction needs a pick with a length in directive_length mode; a stored vector has none/)
    expect(() => resolveLinearStep({ direction_mode: 'directive_length' }, 1, new Repository(), store))
      .toThrow(/needs a pick with a length in directive_length mode/)
    expect(() => resolveLinearStep({ direction_mode: 'directive_length' }, 1, new Repository(), store))
      .not.toThrow(/store a direction vector/)
    expect(() => resolveDirectionStep(
      { mode: 'directive_length', query: '', storedDirection: undefined, invert: false, pitch: 0 },
      {
        leaf: 'transform', label: 'direction', globalRepo: new Repository(), partStore: store,
        directiveLengthHint: 'pick a straight edge, sketch line, cylinder or cone',
      },
    )).toThrow(/transform: direction needs a pick with a length in directive_length mode; pick a straight edge, sketch line, cylinder or cone/)
  })

  it('names the leaf in a refused pick', () => {
    const repo = repoWith({ f: { type: 'flatface', normal: [0, 0, 1], centroid: [0, 0, 0] } })
    expect(() => resolveDirectionStep(
      { mode: 'directive_length', query: '@f', storedDirection: undefined, invert: false, pitch: 0 },
      { leaf: 'transform', label: 'direction', globalRepo: repo, partStore: store },
    )).toThrow(/^transform: directive length needs a pick with a length.*a planar face has none/)
  })
})
