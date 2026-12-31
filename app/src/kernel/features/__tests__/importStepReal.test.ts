// @vitest-environment node
//
// Gated real-OCC parity gate for the import_step leaf (features/importStep.ts +
// occ/stepIo.ts). Feeds the same base64 STEP box as
// the now-removed gen_importstep_fixture.py through solveImportStep at scale 1
// and scale 2, and asserts the result dict + imported body volume match Python.
// Exercises the emscripten-FS STEP read path (write/export is deferred to phase 3).
//
// Skips when the OCC build is absent. The fixture is a frozen golden snapshot;
// its generator (gen_importstep_fixture.py) was deleted with the Python kernel
// in phase 4d.
//
// Also gates the multi-part split: a STEP holding several parts must land as one
// body per solid, both at the leaf and through a full build.

import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../../occ/loadOcc'
import { DisposeScope } from '../../occ/disposeScope'
import { HandleTable } from '../../occ/handleTable'
import { exploreSolids, volumeOf } from '../../occ/booleans'
import { makeBoxAt } from '../../occ/primitives'
import { makeRotationTrsf, makeTranslationTrsf } from '../../occ/transforms'
import { stepBytesToShapeWithIdentity, stepShapeToBytes, base64ToBytes } from '../../occ/stepIo'
import { canonicalFaces } from '../../occ/partNames'
import { shapeBbox } from '../../occ/faceBounds'
import { SharedHarness } from '../../occ/sharedHarness'
import { repoFromSnapshot } from '../../builder'
import { readFileSync } from 'node:fs'
import { Repository } from '../../query'
import { solveImportStep } from '../importStep'
import { splitSolids } from '../partSplit'
import type { PartSolid } from '../../types3d'
import type { OccModule, OccShape } from '../../occ/occTypes'
import { noProgress } from '../../occ/defaultArgs'
import fixture from '../../occ/__fixtures__/importStep.json'

const oc = await loadOcc()

type Case = { name: string; scale: number; feature_id: string; result: Record<string, unknown>; volume: number }
const fx = fixture as unknown as { file_data: string; cases: Case[] }
// The fixture keeps a raw base64 STEP payload; decode it once into the map the
// kernel now reads from.
const fixtureBytes = base64ToBytes(fx.file_data)

/** A solve file map keyed by the one feature id that references it. */
function filesFor(id: string, bytes: Uint8Array): Map<string, Uint8Array> {
  return new Map([[id, bytes]])
}

/** Bytes -> base64, the form `file_data` carries (no Buffer, this also runs in a Worker). */
function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin)
}

/**
 * A STEP file holding two disjoint boxes (volumes 1000 and 125), which is what a
 * multi-part STEP looks like once read back: a single compound of two solids.
 * Built here rather than checked in so the volumes stay readable in the asserts.
 */
function twoBoxStepB64(occ: OccModule): string {
  const scope = new DisposeScope()
  try {
    const big = makeBoxAt(occ, scope, [0, 0, 0], 10, 10, 10)
    const small = makeBoxAt(occ, scope, [30, 0, 0], 5, 5, 5)  // far apart, so nothing could fuse them
    const builder = scope.track(new occ.BRep_Builder())
    const compound = scope.track(new occ.TopoDS_Compound())
    builder.MakeCompound(compound)
    builder.Add(compound, big)
    builder.Add(compound, small)
    return bytesToBase64(stepShapeToBytes(occ, scope, compound))
  } finally {
    scope.dispose()
  }
}

/**
 * A STEP file holding TWO placements of the SAME part (a repeated assembly
 * instance): one 10^3 box placed at the identity and one rotated 90 degrees
 * about Z then translated +20 in X. Both copies share their TShape, so the file
 * gives them the same face entities -- the case the per-solid index exists for.
 * The rotated copy's matrix starts with r11 = 0 (before the identity copy's
 * r11 = 1), while its centroid sits at x = 15 (after the identity copy's x = 5)
 * and the identity copy is added first, so placement order differs from both
 * centroid order and explorer order.
 */
function twoPlacementStepBytes(occ: OccModule): Uint8Array {
  const scope = new DisposeScope()
  try {
    const part = makeBoxAt(occ, scope, [0, 0, 0], 10, 10, 10)
    const placement = scope.track(new occ.gp_Trsf_1())
    // Multiply order: the right factor acts on the point first, so rotate then
    // translate.
    placement.Multiply(makeTranslationTrsf(occ, scope, 20, 0, 0))
    placement.Multiply(makeRotationTrsf(occ, scope, [0, 0, 0], [0, 0, 1], Math.PI / 2))
    const mover = scope.track(new occ.BRepBuilderAPI_Transform_2(part, placement, false, false))
    mover.Build(noProgress(occ))
    const builder = scope.track(new occ.BRep_Builder())
    const compound = scope.track(new occ.TopoDS_Compound())
    builder.MakeCompound(compound)
    builder.Add(compound, part)
    builder.Add(compound, mover.Shape())
    return stepShapeToBytes(occ, scope, compound)
  } finally {
    scope.dispose()
  }
}

function twoPlacementStepB64(occ: OccModule): string {
  return bytesToBase64(twoPlacementStepBytes(occ))
}

/**
 * A near-tie shape: a long anchor bar plus two tiny disjoint solids whose
 * normalized centroid separation is below SPLIT_EPS, each far above the debris
 * volume budget. The right solid is added before the left one, so STEP
 * entity-id order is the reverse of centroid order.
 */
function nearTieStepBytes(occ: OccModule): Uint8Array {
  const scope = new DisposeScope()
  try {
    const anchor = makeBoxAt(occ, scope, [0, 0, 0], 1000, 10, 10)
    const left = makeBoxAt(occ, scope, [500, 20, 0], 0.2, 0.2, 0.2)
    const right = makeBoxAt(occ, scope, [500.5, 20, 0], 0.2, 0.2, 0.2)
    const builder = scope.track(new occ.BRep_Builder())
    const compound = scope.track(new occ.TopoDS_Compound())
    builder.MakeCompound(compound)
    builder.Add(compound, anchor)
    builder.Add(compound, right)
    builder.Add(compound, left)
    return stepShapeToBytes(occ, scope, compound)
  } finally {
    scope.dispose()
  }
}

/** Two solids with the same STEP face signature and the same placement. */
function duplicatePlacementStepBytes(occ: OccModule): Uint8Array {
  const scope = new DisposeScope()
  try {
    const part = makeBoxAt(occ, scope, [0, 0, 0], 10, 10, 10)
    const builder = scope.track(new occ.BRep_Builder())
    const compound = scope.track(new occ.TopoDS_Compound())
    builder.MakeCompound(compound)
    builder.Add(compound, part)
    builder.Add(compound, part)
    return stepShapeToBytes(occ, scope, compound)
  } finally {
    scope.dispose()
  }
}

interface ImportRun {
  partIds: string[]
  volumes: number[]
  boxes: number[][]
  faceUuids: (string | null)[][]
}

/** Solve one imported STEP leaf and read back what the parts landed as. */
function runImport(occ: OccModule, bytes: Uint8Array, id: string, scale?: number): ImportRun {
  const scope = new DisposeScope()
  const table = new HandleTable()
  try {
    const partStore: Record<string, PartSolid> = {}
    const result = solveImportStep(
      occ, scope, table,
      { id, file_id: id, ...(scale !== undefined ? { scale } : {}) },
      new Repository(), partStore, filesFor(id, bytes),
    )
    const partIds = result.body_ids
    return {
      partIds,
      volumes: partIds.map((bid) => volumeOf(occ, scope, table.get<OccShape>(partStore[bid].shape!))),
      boxes: partIds.map((bid) => shapeBbox(occ, scope, table.get<OccShape>(partStore[bid].shape!))),
      faceUuids: partIds.map((bid) => [...(partStore[bid].face_uuids ?? [])]),
    }
  } finally {
    table.disposeAll()
    scope.dispose()
  }
}

describe.skipIf(!oc)('solveImportStep (real OCC)', () => {
  let occ: OccModule
  beforeAll(() => {
    if (!oc) throw new Error('unreachable: skipIf guards this')
    occ = oc
  })

  for (const c of fx.cases) {
    it(`${c.name}: result + imported volume match Python`, () => {
      const scope = new DisposeScope()
      const table = new HandleTable()
      try {
        const partStore: Record<string, PartSolid> = {}
        const result = solveImportStep(
          occ,
          scope,
          table,
          { id: c.feature_id, file_id: c.feature_id, scale: c.scale },
          new Repository(),
          partStore,
          filesFor(c.feature_id, fixtureBytes),
        )
        // The fixture predates `body_ids`; a one-solid file yields the single body it named.
        expect(result).toEqual({ ...c.result, body_ids: [c.result.body_id] })
        const part = partStore[c.result.body_id as string]
        expect(volumeOf(occ, scope, table.get<OccShape>(part.shape!))).toBeCloseTo(c.volume, 2)
      } finally {
        scope.dispose()
      }
    })
  }

  /**
   * A STEP file holding several parts arrives as one compound. Each solid in it
   * is one of our parts, so the import must land as one body per solid -- the
   * user sees N entries in the Parts list, not one welded blob.
   */
  /**
   * An inch document has to bring a millimetre STEP in at inch numbers. The
   * reader normalises the file to millimetres, so the authored `import_step.scale`
   * of 1/25.4 is what turns a 100 mm file into 100/25.4 document units. This
   * pins the documented workaround, not an automatic conversion: the unit lives
   * on the part document, which the leaf solver does not read.
   */
  it('reads a millimetre STEP into inch numbers at scale 1/25.4', () => {
    const scope = new DisposeScope()
    const table = new HandleTable()
    try {
      const partStore: Record<string, PartSolid> = {}
      const base = fx.cases.find((c) => c.scale === 1) ?? fx.cases[0]
      const result = solveImportStep(
        occ,
        scope,
        table,
        { id: 'imp_inch', file_id: 'imp_inch', scale: 1 / 25.4 },
        new Repository(),
        partStore,
        filesFor('imp_inch', fixtureBytes),
      )
      const part = partStore[result.body_id as string]
      const volume = volumeOf(occ, scope, table.get<OccShape>(part.shape!))
      expect(volume).toBeCloseTo(base.volume / 25.4 ** 3, 6)
    } finally {
      scope.dispose()
      table.disposeAll()
    }
  })

  it('splits a multi-solid STEP into one body per solid', () => {
    const scope = new DisposeScope()
    const table = new HandleTable()
    try {
      const fileData = twoBoxStepB64(occ)
      const partStore: Record<string, PartSolid> = {}
      const result = solveImportStep(
        occ,
        scope,
        table,
        { id: 'imp1', file_id: 'imp1' },
        new Repository(),
        partStore,
        filesFor('imp1', base64ToBytes(fileData)),
      )

      expect(result.body_ids).toEqual(['body_imp1', 'body_imp1_1'])
      expect(result.body_id).toBe('body_imp1')
      expect(Object.keys(partStore)).toEqual(['body_imp1', 'body_imp1_1'])
      const volumes = result.body_ids
        .map(id => volumeOf(occ, scope, table.get<OccShape>(partStore[id].shape!)))
        .sort((a, b) => a - b)
      expect(volumes[0]).toBeCloseTo(125, 3)
      expect(volumes[1]).toBeCloseTo(1000, 3)
      for (const id of result.body_ids) {
        expect(partStore[id].imported).toBe(true)
        expect(partStore[id].created_by).toBe('imp1')
      }
    } finally {
      scope.dispose()
    }
  })

  it('scales every solid of a multi-solid STEP', () => {
    const scope = new DisposeScope()
    const table = new HandleTable()
    try {
      const fileData = twoBoxStepB64(occ)
      const partStore: Record<string, PartSolid> = {}
      const result = solveImportStep(
        occ,
        scope,
        table,
        { id: 'imp2', file_id: 'imp2', scale: 2 },
        new Repository(),
        partStore,
        filesFor('imp2', base64ToBytes(fileData)),
      )

      const volumes = result.body_ids
        .map(id => volumeOf(occ, scope, table.get<OccShape>(partStore[id].shape!)))
        .sort((x, y) => x - y)
      expect(volumes[0]).toBeCloseTo(125 * 8, 2)
      expect(volumes[1]).toBeCloseTo(1000 * 8, 2)
    } finally {
      scope.dispose()
    }
  })

  it("rejects a pre-cut inline file_data by name", () => {
    const scope = new DisposeScope()
    const table = new HandleTable()
    try {
      expect(() =>
        solveImportStep(
          occ, scope, table,
          { id: 'x', file_id: 'f-missing', file_data: 'SVNPLTEwMzAz' },
          new Repository(), {},
        ),
      ).toThrow(/inline 'file_data' is no longer supported/)
    } finally {
      scope.dispose()
    }
  })

  it("rejects a missing file_id", () => {
    const scope = new DisposeScope()
    const table = new HandleTable()
    try {
      expect(() =>
        solveImportStep(occ, scope, table, { id: 'x' }, new Repository(), {}),
      ).toThrow(/requires 'file_id'/)
    } finally {
      scope.dispose()
    }
  })

  it("rejects a file_id absent from the solve file map", () => {
    const scope = new DisposeScope()
    const table = new HandleTable()
    try {
      expect(() =>
        solveImportStep(
          occ, scope, table,
          { id: 'x', file_id: 'not-in-map' },
          new Repository(), {},
          filesFor('other', fixtureBytes),
        ),
      ).toThrow(/file 'not-in-map' is not present in the solve file set/)
    } finally {
      scope.dispose()
    }
  })
})

describe.skipIf(!oc)('imported multi-solid STEP identity order (real OCC)', () => {
  let occ: OccModule
  beforeAll(() => {
    if (!oc) throw new Error('unreachable: skipIf guards this')
    occ = oc
  })

  it('imports a near-tie shape in STEP identity order, not centroid order', () => {
    const bytes = nearTieStepBytes(occ)
    const scope = new DisposeScope()
    try {
      const read = stepBytesToShapeWithIdentity(occ, scope, bytes)
      const shape = scope.track(read.shape)
      // The old geometric order still refuses this shape: the fixture really
      // reproduces the near-tie bug.
      expect(() => splitSolids(occ, scope, shape)).toThrow(/near-tie/)
    } finally {
      scope.dispose()
    }

    const run = runImport(occ, bytes, 'impTie')
    expect(run.partIds).toEqual(['body_impTie', 'body_impTie_1', 'body_impTie_2'])
    expect(run.volumes[0]).toBeCloseTo(100000, 2)
    expect(run.volumes[1]).toBeCloseTo(0.008, 6)
    expect(run.volumes[2]).toBeCloseTo(0.008, 6)
    // The right thin solid was added before the left one: STEP identity order
    // is right then left, while centroid order would put the left one first.
    expect(run.boxes[1][0]).toBeGreaterThan(run.boxes[2][0])
    const uuids = run.faceUuids.flat().filter((u): u is string => u !== null)
    expect(uuids).toHaveLength(18)
    expect(new Set(uuids).size).toBe(uuids.length)
  })

  it('repeats the near-tie import identically across runs', () => {
    const bytes = nearTieStepBytes(occ)
    const first = runImport(occ, bytes, 'impTie')
    const second = runImport(occ, bytes, 'impTie')
    expect(second).toEqual(first)
  })

  it('orders a repeated instance by exact placement transform and keeps copies disjoint', () => {
    const bytes = twoPlacementStepBytes(occ)
    const scope = new DisposeScope()
    try {
      const read = stepBytesToShapeWithIdentity(occ, scope, bytes)
      const shape = scope.track(read.shape)
      const solids = exploreSolids(occ, scope, shape)
      expect(solids).toHaveLength(2)
      const signatures = solids.map((solid) =>
        canonicalFaces(occ, scope, solid)
          .map((face) => read.faceStepIds.get(face) ?? 0)
          .sort((a, b) => a - b),
      )
      // One part definition placed twice: the face signatures are identical, so
      // only the exact placement transform can order the copies.
      expect(signatures[0]).toEqual(signatures[1])
      expect(signatures[0]).toHaveLength(6)
    } finally {
      scope.dispose()
    }

    const base = runImport(occ, bytes, 'impRepeat')
    const scaled = runImport(occ, bytes, 'impRepeat', 2.5)
    for (const [run, factor] of [[base, 1], [scaled, 2.5]] as const) {
      expect(run.partIds).toEqual(['body_impRepeat', 'body_impRepeat_1'])
      // The rotated copy's matrix sorts first (r11 = 0 before 1), while its
      // centroid (x = 15) and explorer position sort after the identity copy's
      // (x = 5): only the exact placement transform puts it first.
      expect(run.boxes[0][0]).toBeCloseTo(10 * factor, 6)
      expect(run.boxes[1][0]).toBeCloseTo(0, 6)
      const uuids0 = run.faceUuids[0].filter((u): u is string => u !== null)
      const uuids1 = run.faceUuids[1].filter((u): u is string => u !== null)
      expect(uuids0).toHaveLength(6)
      expect(uuids1).toHaveLength(6)
      expect(new Set([...uuids0, ...uuids1]).size).toBe(12)
      // The same file and feature id mint the same UUIDs on a rebuild.
      expect(run.faceUuids).toEqual(base.faceUuids)
    }
    // The scale copy is a separate shape path; TopLoc_Location survives it, so
    // the placement order and per-part UUIDs stay identical.
    expect(scaled.partIds).toEqual(base.partIds)
    expect(scaled.faceUuids).toEqual(base.faceUuids)
  })

  it('refuses two solids with the same STEP face signature and exact placement', () => {
    const bytes = duplicatePlacementStepBytes(occ)
    const scope = new DisposeScope()
    const table = new HandleTable()
    try {
      const partStore: Record<string, PartSolid> = {}
      expect(() => solveImportStep(
        occ, scope, table,
        { id: 'impDup', file_id: 'impDup' },
        new Repository(), partStore, filesFor('impDup', bytes),
      )).toThrow(/same STEP face identity and placement transform/)
      expect(Object.keys(partStore)).toEqual([])
    } finally {
      table.disposeAll()
      scope.dispose()
    }
  })
})

// The leaf tests above prove the body store splits; this proves the split
// survives the whole build, which is what fills the Parts list and the viewport.
describe.skipIf(!oc)('multi-part STEP through a full build', () => {
  it('renders one selectable body per part', () => {
    const occ = oc!
    const h = new SharedHarness(occ)
    const IMP = 'stepimp1'
    const r = h.run({
      features: [{ id: IMP, kind: 'import_step', file_id: IMP, label: 'two_boxes.step' }],
    }, { files: filesFor(IMP, base64ToBytes(twoBoxStepB64(occ))) })

    expect(h.res(r, IMP).status).toBe('ok')
    const partIds = Object.keys(r.bodies as Record<string, unknown>)
    expect(partIds).toEqual([`body_${IMP}`, `body_${IMP}_1`])
    for (const bid of partIds) {
      const mesh = h.part(r, bid).mesh as { vertices?: unknown[]; faces?: unknown[] } | undefined
      expect(mesh?.faces?.length).toBeGreaterThan(0)
      // Each part must own its faces, or picking one would select the other.
      expect((h.part(r, bid).mesh as { face_queries?: string[] }).face_queries?.length).toBe(6)
    }
  }, 60000)
})

// ─── imported faces are individually selectable (imported-face-naming) ───
//
// The bug: with nothing symbolic to name an imported face by, `buildFaceQuery`
// collapsed to `@<feature>@<body>` -- the SAME string for every face of the body.
// Picking one matched all of them and the resolver threw AmbiguousQueryError
// ("Query matched 56 elements"). Faces are now named from the STEP file's own
// entity ids, so each one carries a distinct `@u|` token.

/** The checked-in fixture (7 faces, one cylindrical) as `file_data` base64. */
function holeStepB64(): string {
  const bytes = readFileSync(new URL('../../occ/__fixtures__/double_with_hole.step', import.meta.url))
  let bin = ''
  for (const b of new Uint8Array(bytes)) bin += String.fromCharCode(b)
  return btoa(bin)
}

/** The `@u|<uuid>` token of a query string, or null when it carries none. */
function uuidToken(query: string): string | null {
  const m = /@u\|([A-Za-z0-9_]+)/.exec(query)
  return m ? m[1] : null
}

describe.skipIf(!oc)('imported face queries are individually selectable', () => {
  it('gives every face of an imported body its own query string', () => {
    const h = new SharedHarness(oc!)
    const IMP = 'stepimp2'
    const r = h.run({ features: [{ id: IMP, kind: 'import_step', file_id: IMP }] }, { files: filesFor(IMP, base64ToBytes(holeStepB64())) })

    expect(h.res(r, IMP).status).toBe('ok')
    const queries = (h.part(r, `body_${IMP}`).mesh as { face_queries?: string[] }).face_queries ?? []
    expect(queries.length).toBeGreaterThan(1)
    // Pre-change every entry here was the same string, and none was empty --
    // which is exactly why the failure was invisible until a pick was resolved.
    expect(new Set(queries).size).toBe(queries.length)
    for (const q of queries) expect(q).not.toBe('')
    for (const q of queries) expect(uuidToken(q), `no @u| token in ${q}`).not.toBeNull()
  }, 60000)

  it('resolves each face query to exactly that one face', () => {
    const h = new SharedHarness(oc!)
    const IMP = 'stepimp3'
    const r = h.run({ features: [{ id: IMP, kind: 'import_step', file_id: IMP }] }, { files: filesFor(IMP, base64ToBytes(holeStepB64())) })
    const bid = `body_${IMP}`
    const mesh = h.part(r, bid).mesh as { face_queries: string[]; face_data: { classifiers?: string[] }[] }

    const repo = repoFromSnapshot(
      (r._build_state.checkpoints[IMP] as unknown as { repo_snapshot: Record<string, unknown> }).repo_snapshot,
    )
    // An interior face carries no spatial classifier, so it is the one the old
    // naming could not separate; the bounding-box extremes were already
    // distinguishable and would carry this test on their own.
    const interior = mesh.face_data.filter((fd) => (fd.classifiers ?? []).length === 0)
    expect(interior.length).toBeGreaterThan(0)

    for (let i = 0; i < mesh.face_data.length; i++) {
      const hit = repo.query(mesh.face_queries[i], null, null, null) as { face_index?: number; body_id?: string } | null
      expect(hit, `face ${i} did not resolve`).not.toBeNull()
      expect(hit!.body_id).toBe(bid)
      expect(hit!.face_index).toBe(i)
    }
  }, 60000)

  it('mints the same face UUIDs on a rebuild and at a different scale', () => {
    const h = new SharedHarness(oc!)
    const file = holeStepB64()
    const tokensFor = (id: string, scale?: number): string[] => {
      const r = h.run({ features: [{ id, kind: 'import_step', file_id: id, ...(scale ? { scale } : {}) }] }, { files: filesFor(id, base64ToBytes(file)) })
      const q = (h.part(r, `body_${id}`).mesh as { face_queries: string[] }).face_queries
      const tokens = q.map(uuidToken)
      // Without this the whole test passes vacuously on all-null token lists.
      expect(tokens.length).toBeGreaterThan(1)
      for (const t of tokens) expect(t).not.toBeNull()
      return tokens as string[]
    }
    // Same feature id twice: byte-identical queries, or a reload would lose picks.
    expect(tokensFor('imp')).toEqual(tokensFor('imp'))
    // The file's entity ids do not move when the geometry does, so scaling the
    // import must not renumber a single face.
    expect(new Set(tokensFor('imp', 3))).toEqual(new Set(tokensFor('imp')))
  }, 60000)

  it('separates two placements of the SAME part by body', () => {
    // A repeated instance shares its TShape, so the file gives both copies the
    // same face entities. Each solid's faces get a per-placement index in their
    // UUID path (importedInstanceFacePath), so the two copies mint DISJOINT
    // `@u|` tokens -- before the per-solid index they shared six UUIDs and the
    // resolver's UUID tier threw "collision by construction" on every pick
    // (`@<bodyId>` only narrows the ancestral tier, which is never reached).
    const occ = oc!
    const file = twoPlacementStepB64(occ)

    const h = new SharedHarness(occ)
    const IMP = 'stepimp5'
    const r = h.run({ features: [{ id: IMP, kind: 'import_step', file_id: IMP }] }, { files: filesFor(IMP, base64ToBytes(file)) })
    const partIds = Object.keys(r.bodies as Record<string, unknown>)
    expect(partIds.length).toBe(2)

    const perPart = partIds.map((bid) => (h.part(r, bid).mesh as { face_queries: string[] }).face_queries)
    for (const queries of perPart) {
      expect(queries.length).toBe(6)
      for (const q of queries) expect(uuidToken(q)).not.toBeNull()
    }
    // The placements do NOT share their UUIDs any more, and no whole query may
    // repeat, or a pick would hit both copies.
    expect(new Set(perPart[0].map(uuidToken))).not.toEqual(new Set(perPart[1].map(uuidToken)))
    expect(new Set([...perPart[0], ...perPart[1]]).size).toBe(12)

    // A real resolve: every face query of both bodies resolves in the UUID
    // tier to exactly the queried body's face. Pre-fix the shared-uuid faces
    // threw AmbiguousQueryError ("collision by construction").
    const repo = repoFromSnapshot(
      (r._build_state.checkpoints[IMP] as unknown as { repo_snapshot: Record<string, unknown> }).repo_snapshot,
    )
    for (const bid of partIds) {
      const mesh = h.part(r, bid).mesh as { face_queries: string[] }
      for (let i = 0; i < mesh.face_queries.length; i++) {
        const hit = repo.query(mesh.face_queries[i], null, null, null) as
          { face_index?: number; body_id?: string } | null
        expect(hit, `face ${i} of ${bid} did not resolve`).not.toBeNull()
        expect(hit!.body_id).toBe(bid)
        expect(hit!.face_index).toBe(i)
      }
    }
  }, 60000)

  it('mints the same per-placement UUIDs on a rebuild of the same file', () => {
    // The per-solid index comes from the imported-solid STEP identity order
    // (face entity-id tuple, then exact placement transform), so a reload must
    // hand the SAME uuid to the same (placement, face) -- or persisted picks
    // would break. Per-BODY comparison (not one flattened multiset) also pins
    // that a rebuild cannot swap which placement gets index 0 vs index 1.
    const occ = oc!
    const file = twoPlacementStepB64(occ)
    const h = new SharedHarness(occ)
    const tokensByPart = (): Record<string, string[]> => {
      const r = h.run({ features: [{ id: 'impA', kind: 'import_step', file_id: 'impA' }] }, { files: filesFor('impA', base64ToBytes(file)) })
      const partIds = Object.keys(r.bodies as Record<string, unknown>)
      expect(partIds.length).toBe(2)
      const out: Record<string, string[]> = {}
      for (const bid of partIds) {
        const tokens: string[] = []
        const queries = (h.part(r, bid).mesh as { face_queries: string[] }).face_queries
        for (const q of queries) {
          const t = uuidToken(q)
          expect(t, `no @u| token in ${q}`).not.toBeNull()
          tokens.push(t as string)
        }
        out[bid] = tokens.sort()
      }
      return out
    }
    expect(tokensByPart()).toEqual(tokensByPart())
  }, 60000)

  it('keeps two parts of a multi-solid STEP in disjoint name sets', () => {
    const h = new SharedHarness(oc!)
    const IMP = 'stepimp4'
    const r = h.run({ features: [{ id: IMP, kind: 'import_step', file_id: IMP }] }, { files: filesFor(IMP, base64ToBytes(twoBoxStepB64(oc!))) })
    const partIds = Object.keys(r.bodies as Record<string, unknown>)
    expect(partIds.length).toBe(2)

    const seen = new Set<string>()
    for (const bid of partIds) {
      const queries = (h.part(r, bid).mesh as { face_queries: string[] }).face_queries
      expect(queries.length).toBe(6)
      for (const q of queries) {
        expect(uuidToken(q)).not.toBeNull()
        // A query shared across two bodies would let a pick on one part select
        // the other -- the split-sibling narrowing in `namesForSolid` is what
        // prevents it.
        expect(seen.has(q), `query shared across bodies: ${q}`).toBe(false)
        seen.add(q)
      }
    }
  }, 60000)
})
