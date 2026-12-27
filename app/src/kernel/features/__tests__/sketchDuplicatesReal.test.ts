// @vitest-environment node
//
// Merging duplicate elements in a whole part: a side drawn twice under an
// extrude, and two projected faces of one box that share an edge. Real kernel
// and real sketch solver; skips when either is absent.

import { describe, it, expect } from 'vitest'
import { applyAddProjectedEntity } from '@/utils/yamlMutations/sketch'
import { applyAddSketch } from '@/utils/yamlMutations/featureAdmin'
import { applySolveToDoc } from '@/drive/solveWriteBack'
import { applyPortedMutation } from '@/session/partMutationBridge'
import { hasDanglingContentInDoc } from '@/utils/yamlMutations/solveResult'
import { unflattenGeometry } from '@/utils/geometry/geometryMapping'
import { featureById } from '@/testing/featureAccess'
import type { PartDoc, SketchData } from '@/types/cad'
import type { BuildResponse } from '../../builder'
import { extrude, onlyFace, PLATE, probe, repoAfter, sketch, type Feature, type FaceRow } from '../../occ/__tests__/capPickDocs'
import { faceBoundaryFromParts, faceProjectionConstraintId, type ProjectionMemberReport } from '../projectionMembers'
import { hasCleanupWork, planSketchCleanup } from '../sketchCleanup'
import type { SketchResult } from '../sketch'
import {
  BOX_PART_ID, oc, partVolume, projectionBaseDoc, projectionTestHarness, solveBytes,
} from './projectionRealSupport'

const { h, base } = projectionTestHarness()

const run = (doc: PartDoc) => h.run(doc as unknown as Record<string, unknown>)
const part = (...features: Feature[]) => ({ version: 12, kind: 'part', features }) as unknown as PartDoc
const out = (built: BuildResponse, id: string) => h.res(built, id) as unknown as SketchResult

/** What the page holds for a solved sketch. */
function dataOf(doc: PartDoc, built: BuildResponse, id: string): SketchData {
  const solved = out(built, id)
  const members = Object.values((solved.projection_members ?? {}) as Record<string, ProjectionMemberReport>)
  const entities = [...(featureById(doc, id, 'sketch').entities ?? []), ...members.flatMap(m => m.entities)]
  return {
    ...solved,
    solved: unflattenGeometry(solved.geometry ?? {}, entities as never),
    features: Object.fromEntries(Object.entries(solved.features ?? {}).map(([eid, { status }]) => [eid, status])),
  } as unknown as SketchData
}

/** Clean one sketch as the menu does and build again. */
function cleanUp(doc: PartDoc, built: BuildResponse, id: string) {
  const { plan } = planSketchCleanup(doc, id, { [id]: dataOf(doc, built, id) })
  expect(hasDanglingContentInDoc(doc, { [id]: plan })).toBe(true)
  applyPortedMutation(doc, { type: 'remove_dangling_content', features: { [id]: plan } })
  const after = run(doc)
  expect(hasCleanupWork(doc, id, { [id]: dataOf(doc, after, id) })).toBe(false)
  return { plan, after }
}

const bottom = (f: FaceRow) => Math.abs(f.normal[1]) > 0.99 && f.centroid[1] < 1

describe.skipIf(!oc || !solveBytes)('merging duplicates in a part (real OCC + Rust solver)', () => {
  it.each([['the same way', false], ['the other way', true]])(
    'an extrude keeps its shape and its picks when a side was drawn twice, %s', (_, reversed) => {
      const again = reversed ? [40, 0, 0, 0] : [0, 0, 40, 0]
      const features = [sketch('sk1', { ...PLATE, again }), extrude('ex1', 'sk1')]
      const picked = onlyFace(run(part(...features)), bottom).query
      const doc = part(...features, probe('sk2', picked))
      const before = run(doc)
      expect(out(before, 'sk2').geometry?.mark).toBeDefined()
      const { plan, after } = cleanUp(doc, before, 'sk1')
      expect(plan.duplicates).toEqual([{ remove: 'again', keep: 'pb', turn: reversed ? 2 : 0 }])
      expect(partVolume(h, after, 'ex1', 'body_ex1')).toBeCloseTo(40 * 30 * 10, 6)
      expect(onlyFace(after, bottom).uuid).toBe(onlyFace(before, bottom).uuid)
      expect(repoAfter(after, 'ex1').query(picked)).toBeTruthy()
      expect(out(after, 'sk2')).toMatchObject({ geometry: out(before, 'sk2').geometry })
    },
  )

  it('two projected faces sharing an edge keep one copy of it, and the others do not return', () => {
    // Seen from the front the top face is a line, the front face's upper side:
    // its front and its back edge both lie on that side.
    const { result, geometry } = base()
    const doc = projectionBaseDoc()
    applyAddSketch(doc, 'skP', 'Projection', '@builtin_plane_front')
    const facts = { faceBoundary: faceBoundaryFromParts(() => ({ [BOX_PART_ID]: h.part(result, BOX_PART_ID) })) }
    const [front, top] = [geometry.frontFace, geometry.topFace].map((face) => {
      applyAddProjectedEntity(doc, 'skP', '', face, undefined, undefined, facts)
      return faceProjectionConstraintId(face)!
    })
    const before = run(doc)
    const settled = applySolveToDoc(doc, before).doc
    const topMembers = () => out(run(settled), 'skP').projection_members![top].entities
    const lines = topMembers().filter(member => member.kind === 'line').map(member => member.id)
    expect(lines).toHaveLength(2)

    const { plan, after } = cleanUp(settled, before, 'skP')
    expect(plan.duplicates?.map(pair => pair.remove).sort()).toEqual([...lines].sort())
    const kept = new Set(plan.duplicates?.map(pair => pair.keep))
    expect(kept.size).toBe(1)
    expect(Object.values(out(before, 'skP').projection_members![front].members)).toContain([...kept][0])
    const constraints = featureById(settled, 'skP', 'sketch').constraints ?? []
    expect(constraints.find(c => c.id === top)?.excluded).toHaveLength(2)

    // The next solves and their write-back leave them out.
    const next = applySolveToDoc(settled, after).doc
    expect(topMembers().some(member => lines.includes(member.id))).toBe(false)
    expect(Object.keys(out(run(next), 'skP').geometry ?? {}).some(id => lines.includes(id))).toBe(false)
  })
})
