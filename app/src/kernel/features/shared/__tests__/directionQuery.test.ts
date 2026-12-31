// The shared direction/axis resolvers read a plane pick as an axis: the line
// through the plane's origin along its normal. Beside that branch this pins the
// rule the axis consumers rest on: a face's axis and origin come only from its
// analytic surface frame, a centroid is never an axis point, a flat face is a
// direction only, and no resolver guesses the world origin. Repo records only,
// no OCC.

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
})

describe('a face gives a direction, never an axis', () => {
  it('refuses a flat face as an axis and names what to pick instead', () => {
    const repo = repoWith({ f1: { type: 'flatface', centroid: [4, 5, 6], normal: [0, 1, 0] } })
    // The flat face's centroid used to become an arbitrary rotation line.
    expect(() => resolveAxisQueryStrict('@f1', repo))
      .toThrow('pattern: a flat face gives a direction, not an axis; '
        + 'pick a cylinder face, a circular edge or a straight edge')
    // A direction needs no origin, so the normal still resolves.
    expect(resolveDirectionQueryStrict('@f1', repo)).toEqual([0, 1, 0])
  })

  it('names the calling leaf in the refusal', () => {
    const repo = repoWith({ f1: { type: 'flatface', centroid: [4, 5, 6], normal: [0, 1, 0] } })
    expect(() => resolveAxisQueryStrict('@f1', repo, null, 'transform'))
      .toThrow(/^transform: a flat face gives a direction, not an axis/)
  })

  it('never resolves a cylinder face without its frame to the centroid', () => {
    // A cylinder payload without a surface frame is the old hand-built shape:
    // its centroid is not on the axis, so there is no axis to give.
    const repo = repoWith({
      c1: { type: 'cylinderface', axis: [0, 0, 1], centroid: [9, 9, 0], normal: [1, 0, 0] },
    })
    expect(resolveCircularReference('@c1', repo, null)).toBeNull()
    // The caller names it in its own sentence; the resolver never returns the
    // centroid as an axis point.
    expect(resolveAxisQueryStrict('@c1', repo)).toBeNull()
    // A direction needs no origin, so the bare axis still resolves through the
    // carrier branch, not the normal.
    expect(resolveDirectionQueryStrict('@c1', repo)).toEqual([0, 0, 1])
  })

  it('resolves a cylinder face axis and origin from its surface frame only', () => {
    const repo = repoWith({
      c1: {
        type: 'cylinderface', axis: [0, 0, 1], centroid: [9, 9, 0], normal: [1, 0, 0],
        surface_frame: { origin: [1, 2, 0], axis: [0, 0, 1], radius: 2 },
      },
    })
    const ref = resolveCircularReference('@c1', repo, null)
    expect(ref).not.toBeNull()
    expect(ref!.kind).toBe('cylinderface')
    expect(ref!.origin).toEqual([1, 2, 0])
    expect(ref!.axis).toEqual([0, 0, 1])
    expect(ref!.radius).toBe(2)
    expect(resolveAxisQueryStrict('@c1', repo)).toEqual([[1, 2, 0], [0, 0, 1]])
  })

  it('files a cylinder frame origin that disagrees with the bare axis under the frame', () => {
    // The payload's bare `axis` is a cross-check for other consumers; the
    // frame is the analytic answer and wins.
    const repo = repoWith({
      c1: {
        type: 'cylinderface', axis: [1, 0, 0], centroid: [0, 0, 0], normal: [0, 0, 1],
        surface_frame: { origin: [0, 0, 5], axis: [0, 1, 0], radius: 3 },
      },
    })
    expect(resolveAxisQueryStrict('@c1', repo)).toEqual([[0, 0, 5], [0, 1, 0]])
  })
})
