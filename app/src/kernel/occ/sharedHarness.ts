// @vitest-environment node
//
// Shared test harness for multi-build Real OCC tests (persistent HandleTable).
//
// Each test suite creates one HandleTable and one run() function per-spec;
// the table survives across builds so OccHandles from a prior build's
// prevState remain valid for the next build. A fresh DisposeScope is created
// per build (transient builders/explorers).

import type { OccModule } from '../occ/occTypes'
import { DisposeScope } from '../occ/disposeScope'
import { HandleTable } from '../occ/handleTable'
import {
  type BuildResponse,
  type BuildDeps,
  build,
  RESTORE_OWNER,
} from '../builder'
import type { BuildState } from '../types3d'
import { initGlobalRepo } from '../query'
import { createFeatureSolver } from '../solverRegistry'
import type { DerivedSourceLookup } from '../derivedSourceTypes'
import type { LengthUnit } from '@/types/cad'
import { postRegister } from '../features/postRegister'
import { solidToMesh, solidToEdges, solidToVertices, solidToFaceEdgeQueries, hiddenSubShapeIndices } from '../occ/tessellation'
import { extractBrepMetadata } from '../solveLocally'
import { copyShape } from '../occ/transforms'
import { assertOneSolidPerPart } from '../features/partSplit'
import type { OccShape } from '../occ/occTypes'
import { indexModifierDiffs, newIndexSets } from './modifierAttribution'
import { swallowUnlessTrap } from '../errors'
import { sheetsOfStore } from '../sheet/sheetState'

export class SharedHarness {
  readonly oc: OccModule
  readonly table = new HandleTable()

  /** Feature ids the last `run` solved, in solve order. An incremental test checks its
   *  clean prefix is missing here, which proves the build restored it from the
   *  checkpoint instead of quietly falling back to a full build. */
  lastSolved: string[] = []

  constructor(oc: OccModule) { this.oc = oc }

  run(
    spec: Record<string, unknown>,
    opts?: {
      prevState?: BuildState | null
      pickBoundary?: number | null
      rollbackPosition?: number | null
      files?: ReadonlyMap<string, Uint8Array>
      derivedSources?: DerivedSourceLookup
      lengthUnit?: LengthUnit
    },
  ): BuildResponse {
    const scope = new DisposeScope()
    const deps = this.makeDeps(scope, this.table, opts?.files, opts?.derivedSources, opts?.lengthUnit)
    const solved: string[] = []
    this.lastSolved = solved
    try {
      const response = build(spec, {
        prevState: opts?.prevState ?? null,
        pickBoundary: opts?.pickBoundary ?? null,
        rollbackPosition: opts?.rollbackPosition ?? null,
      }, {
        ...deps,
        trySolveFeature: (feature, ...rest) => {
          solved.push(String(feature.id))
          return deps.trySolveFeature(feature, ...rest)
        },
      })
      // Production parity (spine, K7): the `sheets` map is built from the final
      // body store on every build, outside mesh reuse.
      const state = response._build_state
      const last = state.feature_order[state.feature_order.length - 1]
      response.sheets = sheetsOfStore(last === undefined ? {} : state.checkpoints[last]?.body_store_snapshot ?? {})
      return response
    } finally {
      scope.dispose()
    }
  }

  /**
   * Wire the builder deps for one scope/table pair. Parameterized so the
   * ``_validate`` comparison build can receive identical wiring bound to
   * throwaway resources instead of the harness's persistent table -- mirroring
   * the production ``buildDeps`` in solveLocally.
   */
  private makeDeps(
    scope: DisposeScope,
    table: HandleTable,
    files?: ReadonlyMap<string, Uint8Array>,
    derivedSources?: DerivedSourceLookup,
    lengthUnit?: LengthUnit,
  ): BuildDeps {
    const context = {
      ...(derivedSources !== undefined && { derivedSources }),
      ...(lengthUnit !== undefined && { lengthUnit }),
    }
    return {
      trySolveFeature: createFeatureSolver(
        this.oc, scope, table, files, context,
      ),
      postRegister, initGlobalRepo,
      tessellateParts: (partStore) => {
        // The one-Part-one-solid gate, at the point every real-OCC build test
        // already passes through: a leaf that produces a multi-solid body
        // fails its own test rather than shipping one Parts row that is
        // really N parts. See features/partSplit.ts.
        assertOneSolidPerPart(this.oc, scope, table, partStore)
        const out: Record<string, Record<string, unknown>> = {}
        for (const [, body] of Object.entries(partStore)) {
          if (!body.shape) continue
          try {
            const mesh = solidToMesh(this.oc, table, body.shape, {
              createdBy: body.created_by || '',
              partId: body.id,
              faceAncestry: body.face_ancestry ?? null,
              faceCapAncestry: body.face_cap_ancestry ?? null,
              faceUuids: body.face_uuids ?? null,
              faceOwner: body.face_owner ?? null,
              profileQueries: body.profile_queries ?? [],
              newElements: newIndexSets(body.brep_new, body.shape),
              modifiedBy: body.modified_by,
            })
            const edgeResult = solidToEdges(this.oc, table, body.shape, {
              createdBy: body.created_by || '',
              partId: body.id,
              profileQueries: body.profile_queries ?? [],
              edgeAncestry: body.edge_ancestry ?? null,
              edgeUuids: body.edge_uuids ?? null,
              edgeOwner: body.edge_owner ?? null,
              faceNames: body,
              newElements: newIndexSets(body.brep_new, body.shape),
              modifiedBy: body.modified_by,
            })
            const vertexResult = solidToVertices(this.oc, table, body.shape, {
              createdBy: body.created_by || '',
              partId: body.id,
              profileQueries: body.profile_queries ?? [],
              faceUuids: body.face_uuids ?? null,
              edgeUuids: body.edge_uuids ?? null,
              newElements: newIndexSets(body.brep_new, body.shape),
              modifiedBy: body.modified_by,
            })
            // The same per-face boundary and seam arrays production tessellateParts
            // emits, so selector tests through this harness see the same data.
            const faceEdgeData = solidToFaceEdgeQueries(this.oc, table, body.shape, edgeResult.edge_queries)
            mesh.face_edge_queries = faceEdgeData.face_edge_queries
            mesh.face_seam_queries = faceEdgeData.face_seam_queries
            // Production's sparse display indices, so a harness-driven render
            // payload hides the same seams the real worker does.
            const hidden = hiddenSubShapeIndices(this.oc, table, body.shape)
            out[body.id] = {
              mesh,
              edges: edgeResult.edges,
              edge_queries: edgeResult.edge_queries,
              edge_vertices: edgeResult.edge_vertices,
              edge_uuids: edgeResult.edge_uuids,
              edge_created_by: edgeResult.edge_created_by,
              ...(edgeResult.edge_ends && { edge_ends: edgeResult.edge_ends }),
              vertices: vertexResult.vertices,
              vertex_queries: vertexResult.vertex_queries,
              vertex_uuids: vertexResult.vertex_uuids,
              vertex_created_by: vertexResult.vertex_created_by,
              hidden_edges: hidden.hidden_edges,
              hidden_vertices: hidden.hidden_vertices,
              // Mirror production tessellateParts: the per-body creator and
              // modifier tags are part of the render payload, not just inputs.
              created_by: body.created_by ?? '',
              modified_by: body.modified_by ?? [],
              ...(body.import_color ? { import_color: body.import_color } : {}),
            }
          } catch (e) {
            swallowUnlessTrap(e)  // a trap here means the render copy is not the only loss
          }
        }
        return out
      },
      // Wire the real production metadata extractor so the build-level tests
      // exercise the mesh-free in-loop registration path (not the fallback).
      extractBrepMetadata: (partStore) => extractBrepMetadata(this.oc, table, partStore),
      indexModifierDiffs: (partStore) => indexModifierDiffs(this.oc, table, partStore),
      retainCheckpointShape: (h, owner) => table.retain(h, owner),
      copyPartShape: (h, owner) =>
        table.register(copyShape(this.oc, scope, table.get<OccShape>(h)), owner),
      // Mirrors the production wiring: a discarded generation loses its
      // checkpoint retain AND its base body registrations (partSplit tags
      // those with the producing feature id) -- or superseded solids strand
      // across an incremental test sequence.
      releaseCheckpoint: (fid) => {
        table.releaseOwner('cp:' + fid)
        table.releaseOwner(fid)
      },
      releaseRestoreCopies: () => table.releaseOwner(RESTORE_OWNER),
      // Production parity: the validation build owns a full second generation
      // it discards afterwards, so it must not mint it into `table`.
      isolatedValidationDeps: () => {
        const isoScope = new DisposeScope()
        const isoTable = new HandleTable()
        return {
          deps: this.makeDeps(isoScope, isoTable, files, derivedSources, lengthUnit),
          dispose: () => {
            isoScope.dispose()
            isoTable.disposeAll()
          },
        }
      },
    }
  }

  res(result: BuildResponse, featureId: string): Record<string, unknown> {
    return (result.result as Record<string, Record<string, unknown>>)[featureId] ?? {}
  }

  part(result: BuildResponse, partId: string): Record<string, unknown> {
    return (result.bodies as Record<string, Record<string, unknown>>)[partId] ?? {}
  }
}
