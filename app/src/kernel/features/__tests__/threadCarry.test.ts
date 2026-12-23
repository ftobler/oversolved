// The record of tapped bores the feature solver keeps: what one feature's report
// and one feature's cut do to it, without a kernel.
import { describe, expect, it } from 'vitest'
import type { ThreadSiteData } from '@/types/cad'
import type { PartSolid } from '../../types3d'
import { initGlobalRepo } from '../../query'
import { mintFaceUuid, splitFacePath } from '../../constructionName'
import { settleThreadSites, threadSitesOfPart } from '../threadCarry'

const site = (uuid: string, x = 0): ThreadSiteData => ({
  designation: 'M6x1', nominal: 6, pitch: 1,
  center: [x, 0, 0], axis: [0, 0, 1], radius: 2.5, length: 8, bore_uuids: [uuid],
})
const part = (...uuids: string[]) => ({ face_uuids: uuids }) as unknown as PartSolid
const child = (uuid: string, i: number) => mintFaceUuid(splitFacePath(uuid, i))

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
    expect(cut.thread).toEqual({ sites: [{ ...site('u_a'), bore_uuids: pieces }] })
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
