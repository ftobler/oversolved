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
import { authoredHashOf, docHashOf } from '@/drive/docHash'
import { faceBoundaryFromParts, faceProjectionConstraintId } from '../projectionMembers'
import {
  BOX_EXTRUDE_ID, BOX_PART_ID, HOLE_EXTRUDE_ID,
  projectionBaseDoc, projectionTestHarness, sketchOut, solveBytes, oc,
  type SketchOut,
} from './projectionRealSupport'
import type { SketchFeature } from '@/types/cad'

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
  it('keeps the edge and face casts free after the body dies and reattaches them on undo', () => {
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

    // Delete the body: both sources stop resolving.
    const deadDoc = structuredClone(liveDoc)
    deadDoc.features = deadDoc.features!.filter(f => f.id !== BOX_EXTRUDE_ID && f.id !== HOLE_EXTRUDE_ID)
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

    // The write-back installs cast and dormant, neither of which is authored.
    const deadWritten = applySolveToDoc(deadDoc, dead)
    const writtenEdge = deadWritten.doc.features!.find(f => f.id === 'skP') as SketchFeature
    expect(writtenEdge.constraints![0].dormant).toBe(true)
    expect(authoredHashOf(deadWritten.doc)).toBe(authoredHashOf(deadDoc))
    expect(docHashOf(deadWritten.doc)).not.toBe(docHashOf(deadDoc))

    // Undo the delete: put the source features back in order. Both resolve
    // again, dormant clears, and the geometry matches the live source.
    const baseFeatures = projectionBaseDoc().features!
    const restored = structuredClone(deadWritten.doc)
    const byId = new Map(restored.features!.map(feature => [feature.id, feature]))
    restored.features = [
      ...baseFeatures.map(feature => byId.get(feature.id) ?? feature),
      ...restored.features!.filter(feature => !baseFeatures.some(base => base.id === feature.id)),
    ]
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
    const backWritten = applySolveToDoc(restored, back).doc
    const restoredEdge = backWritten.features!.find(f => f.id === 'skP') as SketchFeature
    expect(restoredEdge.constraints![0].dormant).toBeUndefined()
  }, 180_000)
})
