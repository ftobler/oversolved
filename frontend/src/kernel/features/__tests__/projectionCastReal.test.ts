// @vitest-environment node
//
// A projection against a real B-rep keeps the geometry its source last resolved
// to when the body disappears. The edge projection's initial block and the face
// projection's cast boundary become free sketch geometry, the solve reports them
// dormant, and the authored hash ignores both derived facts. Re-adding the
// source (the undo) resolves both again and clears the flag.
import { describe, it, expect } from 'vitest'
import { applyAddSketch } from '@/utils/yamlMutations/featureAdmin'
import { applyAddProjectedEntity } from '@/utils/yamlMutations/sketch'
import { applySolveToDoc } from '@/drive/solveWriteBack'
import { authoredHashOf } from '@/drive/docHash'
import { createHeadlessPart } from '@/drive/headlessPart'
import { loadOcc } from '@/kernel/occ/loadOcc'
import { setOccLoader } from '@/kernel/solveLocally'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { faceBoundaryFromParts, faceProjectionConstraintId } from '../projectionMembers'
import {
  BOX_EXTRUDE_ID, BOX_PART_ID,
  projectionBaseDoc, projectionTestHarness, sketchOut, solveBytes, oc,
  type SketchOut,
} from './projectionRealSupport'
import type { SketchFeature } from '@/types/cad'

if (oc && solveBytes) {
  setOccLoader(loadOcc)
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}

type CastSketchOut = SketchOut & {
  dof?: number
  projection_dormant?: string[]
  solver_warning?: string
  projection_members?: Record<string, {
    members: Record<string, string>
    entities: Array<{ id: string; kind: string; params: number[] }>
    orphans: string[]
  }>
}

const { h, base } = projectionTestHarness()

function projectionId(feature: SketchFeature): string {
  const constraint = (feature.constraints ?? []).find(candidate => candidate.kind === 'projection')
  if (constraint === undefined) throw new Error('no projection')
  return constraint.id
}

describe.skipIf(!oc || !solveBytes)('projection cast against a real body (real OCC + Rust solver)', () => {
  it('keeps the edge and face casts free after the body dies and reattaches them on undo', async () => {
    const { result: baseResult, geometry } = base()
    const doc = projectionBaseDoc()
    applyAddSketch(doc, 'skP', 'Edge', '@builtin_plane_front')
    applyAddProjectedEntity(doc, 'skP', 'line', geometry.topFrontEdge, 'edge')
    applyAddSketch(doc, 'skF', 'Face', '@builtin_plane_top')
    applyAddProjectedEntity(doc, 'skF', '', geometry.topFace, undefined, undefined, {
      faceBoundary: faceBoundaryFromParts(() => ({ [BOX_PART_ID]: h.part(baseResult, BOX_PART_ID) })),
    })
    const faceCid = faceProjectionConstraintId(geometry.topFace)
    if (faceCid === null) throw new Error('the top face query carries no construction UUID')

    const live = h.run(doc as unknown as Record<string, unknown>)
    const liveP = sketchOut(h, live, 'skP') as CastSketchOut
    const liveF = sketchOut(h, live, 'skF') as CastSketchOut
    expect(liveP.projection_errors).toBeUndefined()
    expect(liveF.projection_errors).toBeUndefined()
    expect(liveP.dof).toBe(0)
    expect(liveF.dof).toBe(0)
    const liveFaces = liveF.projection_members?.[faceCid]
    expect(liveFaces).toBeDefined()
    expect(liveFaces!.entities.length).toBeGreaterThan(0)

    // The document the live solve leaves behind: the edge's initial block and
    // the face's cast.
    const liveDoc = applySolveToDoc(doc, live).doc
    const edgeFeature = liveDoc.features!.find(f => f.id === 'skP') as SketchFeature
    const bakedEdge = [...(edgeFeature.initial?.edge ?? [])]
    const cast = (liveDoc.features!.find(f => f.id === 'skF') as SketchFeature)
      .constraints!.find(c => c.id === faceCid)!.cast!
    expect(Object.keys(cast).sort()).toEqual(Object.keys(liveFaces!.members).sort())

    // Delete the body through the real session: its settle writes the derived
    // cast/dormant back, and undo restores the engine snapshot the same way.
    const authoredBefore = authoredHashOf(liveDoc)
    const part = createHeadlessPart({ doc: liveDoc, docId: 'cast' })
    const deadRun = await part.run([
      { mutation: { type: 'delete_feature', featureId: BOX_EXTRUDE_ID } },
    ])
    expect(deadRun.steps[0].ok).toBe(true)
    const deadDoc = part.getDoc()!
    const deadEdgeFeature = deadDoc.features!.find(f => f.id === 'skP') as SketchFeature
    const deadFaceFeature = deadDoc.features!.find(f => f.id === 'skF') as SketchFeature
    expect(deadEdgeFeature.constraints![0].dormant).toBe(true)
    expect(deadFaceFeature.constraints!.find(c => c.id === faceCid)!.dormant).toBe(true)
    // The write-back's cast/dormant are not authored: removing them from a
    // copy of the deleted document leaves the authored hash unchanged.
    const withoutDerived = structuredClone(deadDoc)
    for (const feature of withoutDerived.features ?? []) {
      if (feature.kind !== 'sketch') continue
      for (const constraint of feature.constraints ?? []) {
        delete constraint.cast
        delete constraint.dormant
      }
    }
    expect(authoredHashOf(deadDoc)).toBe(authoredHashOf(withoutDerived))

    const dead = h.run(deadDoc as unknown as Record<string, unknown>)
    const deadP = sketchOut(h, dead, 'skP') as CastSketchOut
    const deadF = sketchOut(h, dead, 'skF') as CastSketchOut
    expect(deadP.projection_dormant).toEqual([projectionId(edgeFeature)])
    expect(deadF.projection_dormant).toEqual([faceCid])
    expect(deadP.geometry?.edge).toEqual(bakedEdge)
    expect(deadP.dof).toBeGreaterThan(liveP.dof ?? 0)
    expect(deadF.dof).toBeGreaterThan(liveF.dof ?? 0)
    expect(deadP.solver_warning).toContain(
      'the geometry stays in the sketch as free geometry and the link resumes if the source returns',
    )
    expect(deadF.solver_warning).toContain(
      'its cast boundary stays in the sketch as free geometry and the link follows the face again if it returns',
    )
    for (const [token, memberId] of Object.entries(deadF.projection_members![faceCid].members)) {
      const row = deadF.projection_members![faceCid].entities.find(entity => entity.id === memberId)
      expect(row).toBeDefined()
      expect(row!.kind).toBe(cast[token].kind)
      expect(row!.params).toEqual(cast[token].params)
      expect(deadF.geometry?.[memberId]).toEqual(cast[token].params)
    }

    // Undo the delete. Both projections resolve again, dormant clears, and the
    // authored hash is the one the live document had.
    expect(part.session.undo()).toBe(true)
    if (part.solve.owed()) await part.solve.flush()
    const restored = part.getDoc()!
    const restoredEdge = restored.features!.find(f => f.id === 'skP') as SketchFeature
    const restoredFace = restored.features!.find(f => f.id === 'skF') as SketchFeature
    expect(restoredEdge.constraints![0].dormant).toBeUndefined()
    expect(restoredFace.constraints!.find(c => c.id === faceCid)!.dormant).toBeUndefined()
    expect(authoredHashOf(restored)).toBe(authoredBefore)

    const back = h.run(restored as unknown as Record<string, unknown>)
    const backP = sketchOut(h, back, 'skP') as CastSketchOut
    const backF = sketchOut(h, back, 'skF') as CastSketchOut
    expect(backP.projection_dormant).toBeUndefined()
    expect(backF.projection_dormant).toBeUndefined()
    expect(backP.projection_errors).toBeUndefined()
    expect(backF.projection_errors).toBeUndefined()
    expect(backP.dof).toBe(0)
    expect(backF.dof).toBe(0)
    expect(backP.geometry?.edge).toEqual(bakedEdge)
    for (const [token, memberId] of Object.entries(backF.projection_members![faceCid].members)) {
      const row = backF.projection_members![faceCid].entities.find(entity => entity.id === memberId)
      expect(row!.kind).toBe(cast[token].kind)
      expect(row!.params).toEqual(cast[token].params)
    }
  }, 180_000)
})
