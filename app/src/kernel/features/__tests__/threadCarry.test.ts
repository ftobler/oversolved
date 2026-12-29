// The record of tapped bores the feature solver keeps: what one feature's report
// and one feature's cut do to it, without a kernel.
import { describe, expect, it } from 'vitest'
import type { ThreadSiteData } from '@/types/cad'
import type { PartSolid } from '../../types3d'
import { initGlobalRepo } from '../../query'
import { mintPieceUuid } from '../../constructionName'
import { FoldedWalls, markSitesOfPart as threadSitesOfPart, settleMarkSites as settleThreadSites } from '../markCarry'
import { SubShapeMap } from '../../occ/subshapeIdentity'
import type { OccSubShape } from '../../occ/occTypes'

const site = (uuid: string, x = 0): ThreadSiteData => ({
  mark: { type: 'thread', nominal: 6, pitch: 1 },
  center: [x, 0, 0], axis: [0, 0, 1], radius: 2.5, length: 8, external: false, wall_uuids: [uuid],
})
const part = (...uuids: string[]) => ({ face_uuids: uuids }) as unknown as PartSolid
const child = (uuid: string, i: number) => mintPieceUuid(uuid, `u_${i}`)

describe('settleThreadSites', () => {
  it('hands a part only the bores it carries', () => {
    const repo = initGlobalRepo()
    settleThreadSites(repo, { a: part('u_a'), b: part('u_b') }, { thread: { sites: [site('u_a'), site('u_b', 5)] } })
    expect(threadSitesOfPart(repo, part('u_b', 'u_other'))).toEqual([site('u_b', 5)])
    expect(threadSitesOfPart(repo, part('u_other'))).toEqual([])
  })

  it('restates an older bore on the feature that split it', () => {
    const repo = initGlobalRepo()
    settleThreadSites(repo, { a: part('u_a') }, { thread: { sites: [site('u_a')] } })
    const pieces = [child('u_a', 0), child('u_a', 1)]
    const cut: { thread?: unknown } = {}
    settleThreadSites(repo, { a: part(...pieces) }, cut)
    expect(cut.thread).toEqual({ sites: [{ ...site('u_a'), wall_uuids: pieces }] })
    // The next feature touches no bore and says nothing.
    const later: { thread?: unknown } = {}
    settleThreadSites(repo, { a: part(...pieces) }, later)
    expect(later).toEqual({})
  })

  it('forgets a bore no part carries any more', () => {
    const repo = initGlobalRepo()
    settleThreadSites(repo, { a: part('u_a') }, { thread: { sites: [site('u_a')] } })
    const filled: { thread?: unknown } = {}
    settleThreadSites(repo, { a: part('u_other') }, filled)
    expect(filled).toEqual({})
    expect(threadSitesOfPart(repo, part('u_a'))).toEqual([])
  })

  it('leaves the lists an earlier checkpoint holds untouched', () => {
    const repo = initGlobalRepo()
    settleThreadSites(repo, { a: part('u_a') }, { thread: { sites: [site('u_a')] } })
    const held = threadSitesOfPart(repo, part('u_a'))
    const snapshot = new Map(repo.elements)
    settleThreadSites(repo, { a: part('u_a') }, { thread: { sites: [site('u_a', 9)] } })
    expect(threadSitesOfPart(repo, part('u_a'))).toEqual([site('u_a', 9)])
    repo.elements.clear()
    for (const [key, value] of snapshot) repo.elements.set(key, value)
    expect(threadSitesOfPart(repo, part('u_a'))).toEqual(held)
  })
})

describe('FoldedWalls', () => {
  const face = (): OccSubShape => {
    const self = { IsSame: (other: unknown) => other === self }
    return self as unknown as OccSubShape
  }
  // A boolean that merged the tool's bore `u_bore` into each of `walls`.
  const merged = (walls: string[], tapped: string[] = []) => {
    const bore = face()
    const outputs = walls.map(() => face())
    const toolNames = new SubShapeMap<string>()
    toolNames.set(bore, 'u_bore')
    const names = new SubShapeMap<string>()
    outputs.forEach((output, i) => names.set(output, walls[i]))
    const folded = new FoldedWalls(tapped)
    folded.note(outputs.map((output) => ({ output, source: output, fromTool: false, folded: [bore] })), toolNames, names)
    return folded
  }

  it('puts a site on every wall its bore went into, beside its own name', () => {
    expect(merged(['u_a', 'u_b']).carry([site('u_bore')])[0].wall_uuids).toEqual(['u_bore', 'u_a', 'u_b'])
  })

  it('leaves a wall that is tapped already alone, a piece of one included', () => {
    const piece = child('u_a', 0)
    expect(merged(['u_a', 'u_b'], ['u_a']).carry([site('u_bore')])[0].wall_uuids).toEqual(['u_bore', 'u_b'])
    const own = site('u_bore')
    expect(merged([piece], ['u_a']).carry([own])[0]).toBe(own)
  })

  // Which bore gets there first is up to the order of the booleans, not to the
  // order the tools were picked in.
  it('gives a wall one thread when two tapped bores go into it', () => {
    const names = (...entries: [OccSubShape, string][]) => {
      const map = new SubShapeMap<string>()
      for (const [shape, uuid] of entries) map.set(shape, uuid)
      return map
    }
    const [upper, lower, wall] = [face(), face(), face()]
    const folded = new FoldedWalls()
    folded.note(
      [{ output: wall, source: wall, fromTool: false, folded: [upper, lower] }],
      names([upper, 'u_upper'], [lower, 'u_lower']), names([wall, 'u_wall']),
    )
    const carried = folded.carry([site('u_upper'), site('u_lower', 5)])
    expect(carried.filter((s) => s.wall_uuids.includes('u_wall'))).toHaveLength(1)
  })
})
