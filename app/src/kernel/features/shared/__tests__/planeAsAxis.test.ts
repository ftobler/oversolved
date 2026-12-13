// A plane pick read as an axis: the line through the plane's origin along its
// normal. This is the one rule every axis field shares, so the three builtin
// planes stand in for the model axes and a datum plane gives its own normal
// through its own origin. Repo records only, no OCC.

import { describe, it, expect } from 'vitest'
import { initGlobalRepo } from '@/kernel/query'
import { BUILTIN_PLANES } from '../../../solverConstants'
import { axisOfPlaneRecord, planeAsAxis } from '../planes'

type Dict = Record<string, unknown>

function repoWith(entries: Record<string, Dict> = {}) {
  const repo = initGlobalRepo()
  for (const [id, payload] of Object.entries(entries)) repo.register(id, payload)
  return repo
}

function expectAxis(
  actual: ReturnType<typeof planeAsAxis>,
  origin: number[],
  direction: number[],
): void {
  expect(actual).not.toBeNull()
  actual!.origin.forEach((v, i) => expect(v).toBeCloseTo(origin[i], 9))
  actual!.direction.forEach((v, i) => expect(v).toBeCloseTo(direction[i], 9))
}

describe('planeAsAxis: the three builtin planes', () => {
  it('reads each builtin ref as its normal through the origin', () => {
    const repo = repoWith()
    expectAxis(planeAsAxis(repo, '@builtin_plane_front', null), [0, 0, 0], [0, 0, 1])
    expectAxis(planeAsAxis(repo, '@builtin_plane_top', null), [0, 0, 0], [0, 1, 0])
    expectAxis(planeAsAxis(repo, '@builtin_plane_right', null), [0, 0, 0], [1, 0, 0])
  })

  it('carries the plane frame x_axis as the zero direction', () => {
    const repo = repoWith()
    for (const id of ['builtin_plane_front', 'builtin_plane_top', 'builtin_plane_right']) {
      const axis = planeAsAxis(repo, `@${id}`, null)
      expect(axis!.xAxis).toEqual(BUILTIN_PLANES[id].x_axis)
    }
  })

  it('resolves the bare Front/Top/Right names identically to the refs', () => {
    const repo = repoWith()
    for (const [bare, ref] of [
      ['Front', '@builtin_plane_front'],
      ['Top', '@builtin_plane_top'],
      ['Right', '@builtin_plane_right'],
    ]) {
      const named = planeAsAxis(repo, bare, null)
      const tagged = planeAsAxis(repo, ref, null)
      expect(named).toEqual(tagged)
    }
  })
})

describe('planeAsAxis: datum planes', () => {
  it('reads a tilted datum plane offset from the origin as its own axis', () => {
    const half = Math.SQRT1_2
    const repo = repoWith({
      pl1: {
        type: 'plane',
        origin: [0, 0, 10],
        x_axis: [1, 0, 0],
        y_axis: [0, half, half],
        normal: [0, -half, half],
      },
    })
    const axis = planeAsAxis(repo, '@pl1', null)
    expectAxis(axis, [0, 0, 10], [0, -half, half])
    expect(axis!.xAxis).toEqual([1, 0, 0])
  })

  it('accepts a bare frame record with no type tag', () => {
    const repo = repoWith({
      frame1: { origin: [5, 0, 0], x_axis: [0, 1, 0], y_axis: [0, 0, 1], normal: [1, 0, 0] },
    })
    expectAxis(planeAsAxis(repo, '@frame1', null), [5, 0, 0], [1, 0, 0])
  })
})

describe('planeAsAxis: records that are not planes', () => {
  it('reads a record directly, without a repository lookup', () => {
    expect(axisOfPlaneRecord({
      origin: [0, 0, 2], x_axis: [1, 0, 0], y_axis: [0, -1, 0], normal: [0, 0, -2],
    })?.direction).toEqual([0, 0, -1])
    expect(axisOfPlaneRecord({ type: 'flatface', origin: [0, 0, 0], normal: [0, 0, 1] })).toBeNull()
    expect(axisOfPlaneRecord(null)).toBeNull()
  })

  it('rejects a flat B-rep face, which keeps its own consumer behaviour', () => {
    const repo = repoWith({ f1: { type: 'flatface', origin: [1, 2, 3], normal: [0, 0, 1] } })
    expect(planeAsAxis(repo, '@f1', null)).toBeNull()
  })

  it('rejects a sketch line, an edge and an unknown ref', () => {
    const repo = repoWith({
      'sk1/l1': { external_params: [0, 0, 12, 0], kind: 'line', sketch_id: 'sk1' },
      'ex1/e0': { start: [0, 0, 0], end: [1, 0, 0] },
    })
    expect(planeAsAxis(repo, '@sk1/l1', null)).toBeNull()
    expect(planeAsAxis(repo, '@ex1/e0', null)).toBeNull()
    expect(planeAsAxis(repo, '@nothing', null)).toBeNull()
  })

  it('rejects a zero normal', () => {
    const repo = repoWith({
      pl1: { type: 'plane', origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 0] },
    })
    expect(planeAsAxis(repo, '@pl1', null)).toBeNull()
  })
})
