// @vitest-environment node
//
// Real-kernel parity for a sub-assembly: a rigid child (plate + pin) under a
// non-identity top transform, carrying faces and leaf identities in its
// composite, resolved through `resolveLeafPick` into the leaf part builds the
// measure worker places. The plate face inside the sub-assembly measures the
// same 6000 mm2 as a top-level plate, and a whole sub-assembly clearance to a
// top-level part compounds its leaves.
//
// Skips when OCC.js or the Rust sketch solver is absent.
import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import { loadOcc } from '../occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { resetSketchSolver, setSketchSolver } from '../features/sketch'
import {
  clearAssemblyMeasureCacheForTest,
  measureAssemblyPicksLocally,
  runEphemeralBuild,
  setSolveLocalsForTest,
} from '../solveLocally'
import { solveAssembly } from '../solveAssembly'
import {
  scaleBundleToMillimetres,
  toPartBundle,
  type PartBundle,
} from '../partBundle'
import { buildAssemblyBundle, type AssemblyLeaf } from '../assemblyBundle'
import { partSolvePayload } from '@/drive/solveWriteBack'
import { docHashOf } from '@/drive/docHash'
import { lengthUnitOf, partToAssemblyScale } from '@/utils/lengthUnit'
import { planLeafPicks, resolveLeafPick, workerPickOf, type CompositeLeafIdentity } from '@/utils/assemblyLeafPicks'
import type { RelayService } from '../worker/solverProtocol'
import type { PartDoc, PartInstance, PartResult, SketchData, Transform3D } from '@/types/cad'
import { IDENTITY_TRANSFORM, makeTransform, quatFromAxisAngle } from '@/utils/transform3d'

const oc = await loadOcc()
const solveBytes = loadSolver()
const describeReal = oc && solveBytes ? describe : describe.skip

function rectSketch(id: string, w: number, h: number) {
  return {
    id, kind: 'sketch' as const, label: 'Rectangle', plane: '@builtin_plane_front',
    entities: [
      { id: 'bottom', kind: 'line' as const }, { id: 'right', kind: 'line' as const },
      { id: 'top', kind: 'line' as const }, { id: 'left', kind: 'line' as const },
    ],
    initial: { bottom: [0, 0, w, 0], right: [w, 0, w, h], top: [w, h, 0, h], left: [0, h, 0, 0] },
    constraints: [
      { id: 'c1', kind: 'coincident' as const, a: { entity: 'bottom', point: 'end' as const }, b: { entity: 'right', point: 'start' as const } },
      { id: 'c2', kind: 'coincident' as const, a: { entity: 'right', point: 'end' as const }, b: { entity: 'top', point: 'start' as const } },
      { id: 'c3', kind: 'coincident' as const, a: { entity: 'top', point: 'end' as const }, b: { entity: 'left', point: 'start' as const } },
      { id: 'c4', kind: 'coincident' as const, a: { entity: 'left', point: 'end' as const }, b: { entity: 'bottom', point: 'start' as const } },
      { id: 'c5', kind: 'horizontal' as const, target: { entity: 'bottom' } },
      { id: 'c6', kind: 'horizontal' as const, target: { entity: 'top' } },
      { id: 'c7', kind: 'vertical' as const, target: { entity: 'right' } },
      { id: 'c8', kind: 'vertical' as const, target: { entity: 'left' } },
      { id: 'c9', kind: 'length' as const, target: { entity: 'bottom' }, value: w },
      { id: 'c10', kind: 'length' as const, target: { entity: 'left' }, value: h },
    ],
  }
}

function extrude(id: string, distance: number) {
  return { id, kind: 'extrude' as const, extrude: { sketch: '$sk1', distance, direction: 'normal', operation: 'new' } }
}

function plateDoc(): PartDoc {
  return { version: 1, kind: 'part', features: [rectSketch('sk1', 100, 60), extrude('ex1', 10)] } as unknown as PartDoc
}

function pinDoc(): PartDoc {
  return {
    version: 1, kind: 'part',
    features: [
      {
        id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front',
        entities: [{ id: 'c1', kind: 'circle' }],
        initial: { c1: [0, 0, 5] },
      },
      extrude('ex1', 20),
    ],
  } as unknown as PartDoc
}

function cubeDoc(): PartDoc {
  return { version: 1, kind: 'part', features: [rectSketch('sk1', 10, 10), extrude('ex1', 10)] } as unknown as PartDoc
}

async function partBundle(docId: string, doc: PartDoc): Promise<PartBundle> {
  const built = await runEphemeralBuild(partSolvePayload(doc, docId), undefined, ({ response }) => (
    scaleBundleToMillimetres(
      toPartBundle(
        docId,
        docHashOf(doc),
        response.bodies as Record<string, PartResult>,
        doc.part_style,
        response.sheets,
        response.result as Record<string, SketchData>,
        lengthUnitOf(doc.length_unit),
      ),
      partToAssemblyScale(doc),
    )
  ))
  if (built === null) throw new Error('OCC unavailable')
  return built
}

function at(tx: number, ty: number, tz: number): Transform3D {
  return { ...IDENTITY_TRANSFORM, tx, ty, tz }
}

const paperRelay: RelayService = {
  requestPartDoc: async () => { throw new Error('prebuilt bundles only') },
  requestBuildBundle: async () => { throw new Error('prebuilt bundles only') },
}

describeReal('sub-assembly measurement through leaf parts', () => {
  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes!)
    setSolveLocalsForTest(async () => oc)
  })
  afterAll(() => {
    clearAssemblyMeasureCacheForTest()
    setSolveLocalsForTest(null)
    resetSketchSolver()
  })

  it('measures a nested plate face and the whole sub-assembly clearance', async () => {
    const plate = plateDoc()
    const pin = pinDoc()
    const cube = cubeDoc()
    const [plateBundle, pinBundle, cubeBundle] = await Promise.all([
      partBundle('plate', plate),
      partBundle('pin', pin),
      partBundle('cube', cube),
    ])

    const childInstances: PartInstance[] = [
      { handle: 'plate', doc_id: 'plate', doc_rev: 1, transform: IDENTITY_TRANSFORM },
      { handle: 'pin', doc_id: 'pin', doc_rev: 1, transform: at(30, 30, 10) },
    ]
    const child = await solveAssembly(
      childInstances.map(inst => ({
        handle: inst.handle,
        doc_id: inst.doc_id,
        transform: inst.transform,
        bundle: inst.handle === 'plate' ? plateBundle : pinBundle,
      })),
      {}, [], paperRelay, null,
    )
    const childBundle = buildAssemblyBundle('child-hash', childInstances, {
      transforms: child.transforms,
      bodies: child.bodies,
      localAnchors: child.localAnchors,
      anchorDescriptors: child.anchorDescriptors,
      leaves: child.leaves,
      status: child.status,
    })

    // A non-identity top placement: rotate 90 degrees about Z and translate.
    const topTransform = makeTransform([200, 100, 50], quatFromAxisAngle([0, 0, 1], Math.PI / 2))
    const cubeTransform = at(170, 130, 90)
    const parent = await solveAssembly(
      [
        { handle: 'sub', doc_id: 'child', transform: topTransform, bundle: childBundle },
        { handle: 'top', doc_id: 'cube', transform: cubeTransform, bundle: cubeBundle },
      ],
      {}, [], paperRelay, null,
    )

    const leafIdentities: Record<string, CompositeLeafIdentity> = {}
    for (const [handle, meshes] of Object.entries(parent.bodies)) {
      meshes.forEach((mesh, partIndex) => {
        if (mesh.leafPath === undefined && mesh.leafBody === undefined) return
        leafIdentities[`${handle}:body_${partIndex}`] = {
          ...(mesh.leafPath !== undefined && { leafPath: mesh.leafPath }),
          ...(mesh.leafBody !== undefined && { leafBody: mesh.leafBody }),
        }
      })
    }
    const leaves = parent.leaves ?? {}
    const ctx = { transforms: parent.transforms, leaves, identities: leafIdentities }

    // The nested plate leaf is placed at the composed top transform.
    const plateLeaf = leaves.sub.find((leaf: AssemblyLeaf) => leaf.path === 'plate')
    expect(plateLeaf).toBeDefined()
    expect(plateLeaf!.transform.tx).toBeCloseTo(200, 6)
    expect(plateLeaf!.transform.ty).toBeCloseTo(100, 6)
    expect(plateLeaf!.transform.tz).toBeCloseTo(50, 6)

    const platePartIndex = parent.bodies.sub.findIndex((mesh) => mesh.leafPath === 'plate')
    expect(platePartIndex).toBeGreaterThanOrEqual(0)
    const platePart = parent.bodies.sub[platePartIndex]
    let faceIndex = -1
    let largest = -1
    platePart.faces?.forEach((face, index) => {
      if ((face.surface_type ?? 'flatface') !== 'flatface') return
      const area = face.area ?? 0
      if (area > largest) {
        largest = area
        faceIndex = index
      }
    })
    expect(faceIndex).toBeGreaterThanOrEqual(0)

    const resolved = resolveLeafPick(
      { handle: 'sub', partIndex: platePartIndex, kind: 'face', index: faceIndex },
      ctx,
    )
    expect(resolved).not.toBeNull()
    if (resolved === null || resolved.kind === 'group') throw new Error('expected one leaf pick')
    expect(resolved).toEqual({
      handle: 'sub/plate',
      doc_id: 'plate',
      transform: plateLeaf!.transform,
      partIndex: 0,
      part_id: 'body_ex1',
      kind: 'face',
      index: faceIndex,
    })
    const area = await measureAssemblyPicksLocally(
      [{
        handle: resolved.handle,
        spec: partSolvePayload(plate, 'plate'),
        transform: resolved.transform,
      }],
      'area',
      [workerPickOf(resolved)],
    )
    expect(area).toMatchObject({ ok: true })
    if (!area.ok) return
    expect(area.value).toBeCloseTo(6000, 6)
    const topArea = await measureAssemblyPicksLocally(
      [{
        handle: 'plate',
        spec: partSolvePayload(plate, 'plate'),
        transform: IDENTITY_TRANSFORM,
      }],
      'area',
      [{ handle: 'plate', partIndex: 0, kind: 'face', index: faceIndex }],
    )
    expect(topArea).toMatchObject({ ok: true })
    if (!topArea.ok) return
    expect(area.value).toBeCloseTo(topArea.value, 6)

    // Whole sub-assembly body pick compounds its visible leaves.
    const plan = planLeafPicks([
      { handle: 'sub', kind: 'body' },
      { handle: 'top', kind: 'body' },
    ], ctx)
    expect(plan).not.toBeNull()
    expect(plan!.picks).toEqual([
      { kind: 'group', handles: ['sub/plate', 'sub/pin'] },
      { handle: 'top', kind: 'body' },
    ])
    const docs = new Map<string, PartDoc>([['plate', plate], ['pin', pin], ['cube', cube]])
    const leafSpecs = plan!.parts.map((leaf) => {
      const doc = docs.get(leaf.doc_id)
      if (!doc) throw new Error(`missing doc ${leaf.doc_id}`)
      return { handle: leaf.handle, spec: partSolvePayload(doc, leaf.doc_id), transform: leaf.transform }
    })
    const clearance = await measureAssemblyPicksLocally(leafSpecs, 'clearance', plan!.picks)
    expect(clearance).toMatchObject({ ok: true })
    if (!clearance.ok) return
    expect(clearance.value).toBeCloseTo(10, 4)

    // And the group volume sums the plate and pin inside the sub-assembly.
    const subLeaves = plan!.parts.filter(leaf => leaf.handle.startsWith('sub/'))
    const volume = await measureAssemblyPicksLocally(
      subLeaves.map((leaf) => {
        const doc = docs.get(leaf.doc_id)!
        return { handle: leaf.handle, spec: partSolvePayload(doc, leaf.doc_id), transform: leaf.transform }
      }),
      'volume',
      [{ kind: 'group', handles: subLeaves.map(leaf => leaf.handle) }],
    )
    expect(volume).toMatchObject({ ok: true })
    if (!volume.ok) return
    expect(volume.value).toBeCloseTo(6000 * 10 + Math.PI * 25 * 20, 3)
  }, 300_000)
})
