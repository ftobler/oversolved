// The shared direction/axis resolvers read a plane pick as an axis: the line
// through the plane's origin along its normal. These cases pin the branch in
// resolveCircularReference and, beside it, that a flat B-rep face still reaches
// its own planar-face fallback. Repo records only, no OCC.

import { describe, it, expect } from 'vitest'
import { initGlobalRepo, type Repository } from '@/kernel/query'
import { BUILTIN_PLANES } from '../../../solverConstants'
import {
  resolveAxisCarrierRef,
  resolveAxisQueryStrict,
  resolveCircularReference,
  resolveDirectionQueryStrict,
} from '../directionQuery'

type Dict = Record<string, unknown>

function repoWith(entries: Record<string, Dict> = {}): Repository {
  const repo = initGlobalRepo()
  for (const [id, payload] of Object.entries(entries)) repo.register(id, payload)
  return repo
}

describe('a plane pick as a circular/axis reference', () => {
  it('resolves a builtin plane to its normal through the origin, with no radius or extent', () => {
    const ref = resolveCircularReference('@builtin_plane_right', repoWith(), null)
    expect(ref).not.toBeNull()
    expect(ref!.kind).toBe('plane_axis')
    expect(ref!.axis).toEqual([1, 0, 0])
    expect(ref!.origin).toEqual([0, 0, 0])
    expect(ref!.xAxis).toEqual(BUILTIN_PLANES.builtin_plane_right.x_axis)
    expect(ref!.radius).toBeUndefined()
    expect(ref!.extent).toBeUndefined()
  })

  it('resolves the bare Top name where the repo only holds builtin_plane_top', () => {
    expect(resolveAxisQueryStrict('Top', repoWith())).toEqual([[0, 0, 0], [0, 1, 0]])
    expect(resolveDirectionQueryStrict('Right', repoWith())).toEqual([1, 0, 0])
  })

  it('is not an axis carrier, so no free-end sense is applied to it', () => {
    expect(resolveAxisCarrierRef('@builtin_plane_front', repoWith(), null)).toBeNull()
  })

  it('still sends a flat face through the planar-face fallback at its centroid', () => {
    const repo = repoWith({ f1: { type: 'flatface', centroid: [4, 5, 6], normal: [0, 1, 0] } })
    expect(resolveAxisQueryStrict('@f1', repo)).toEqual([[4, 5, 6], [0, 1, 0]])
  })
})
