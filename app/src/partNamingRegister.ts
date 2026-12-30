// The keeps-body register: every place the code still says body, with why.
//
// The product vocabulary is part. This register is the only place the word
// body is allowed to survive in a declaration or a file name, and each entry
// is a stored key, a wire field, a fixture shape or a third-party name that a
// rename would migrate or break. `partNaming.test.ts` fails on a body
// declaration that is not listed here. Add a stored key here with its reason;
// name a user part `part`.
//
// File patterns are relative to `src/` and use `**` for any directory depth
// and `*` for one path segment.

/** The declaration a register entry covers. */
export type PartNamingKind =
  | 'variable'
  | 'function'
  | 'class'
  | 'interface'
  | 'type'
  | 'enum'
  | 'enumMember'
  | 'parameter'
  | 'property'
  | 'method'
  | 'binding'
  | 'typeParameter'
  | 'file'

export interface PartNamingKeep {
  // The exact identifier, or the file's basename for kind `file`.
  name: string
  // Kinds the entry covers; absent means every kind.
  kinds?: readonly PartNamingKind[]
  // Files the entry covers; absent means every file.
  files?: readonly string[]
  // Why the word stays: the stored key, the wire field, the DOM, ...
  reason: string
}

// Formats that are stored, cached or handed across the worker or MCP boundary.
// Their property names are spelled in the data, not in the code, so a rename
// here is a storage or wire migration.
const WIRE_FILES = [
  'types/cad.ts',
  'types/generated/part.ts',
  'kernel/types3d.ts',
  'kernel/builderTypes.ts',
  'kernel/worker/solverProtocol.ts',
  'kernel/partBundle.ts',
  'drive/driveSurface.ts',
  'drive/headlessOps.ts',
  'drive/headlessPart.ts',
  'drive/mcpDocRef.ts',
  'drive/headlessAssembly.ts',
  'drive/solveWriteBack.ts',
  'drive/featureDeltas.ts',
  'drive/mcpServer.ts',
  'drive/kernelWorker.ts',
  'drive/featureOutcome.ts',
  'kernel/solveAssembly.ts',
  'kernel/sheet/sheetState.ts',
  'kernel/sheet/__fixtures__/trackedParts.ts',
  'regressions/corpus.ts',
  'oracle/corpus.ts',
  'testing/robustnessFuzz/chain.ts',
  'testing/robustnessFuzz/recipe.ts',
  'utils/yamlMutations/featureDefs.ts',
] as const

// Test fixtures build document literals and wire payloads by hand, so a local
// interface property that mirrors a stored key must keep the key's spelling.
const TEST_FILES = ['**/__tests__/**', '**/*.test.ts', '**/*.test.tsx'] as const

const STORED_PROPERTY_FILES = [...WIRE_FILES, ...TEST_FILES]

export const PART_NAMING_KEEP: readonly PartNamingKeep[] = [
  {
    name: 'body',
    kinds: ['property'],
    files: STORED_PROPERTY_FILES,
    reason: 'stored key: the mirror feature def and the delete_body/transform def share the singular body pick the loader migrations read',
  },
  {
    name: 'bodies',
    kinds: ['property'],
    files: STORED_PROPERTY_FILES,
    reason: 'stored and wire key: feature pick lists, the solve BuildResponse, the PartBundle cache and the drive/MCP inspect reply',
  },
  {
    name: 'bodies',
    kinds: ['property'],
    files: ['types/generated/drawing.ts'],
    reason: 'stored drawing document key: a base view lists the part bodies to show, and the Rust document writes this exact key',
  },
  {
    name: 'bodies',
    kinds: ['property'],
    files: ['drawing/engine.ts'],
    reason: 'projection request wire field: the view\'s stored body filter rides from Rust to the OCC Worker for the depth extent',
  },
  {
    name: 'bodies',
    kinds: ['property'],
    files: ['kernel/assemblyBundle.ts', 'kernel/assemblyComposite.ts'],
    reason: 'the composite reads the solve reply\'s own bodies field; its payload types mirror that wire shape rather than naming the parts again',
  },
  {
    name: 'bodies',
    kinds: ['property'],
    files: ['kernel/occ/measure.ts', 'kernel/occ/measureTolerance.ts'],
    reason: 'measure result and expectation field: the oracle, drive and regression manifest count bodies under this key (app/scripts/regressions.ts reads it)',
  },
  {
    name: 'perBody',
    kinds: ['property'],
    files: ['kernel/occ/measure.ts'],
    reason: 'MCP and CLI measure output field: the per-body rows of the measure reply',
  },
  {
    name: 'bodyA',
    kinds: ['property'],
    files: ['kernel/solveAssembly.ts'],
    reason: 'mate solver rigid-body index: the Rust mate ABI names its two bodies A and B, and the record mirrors it',
  },
  {
    name: 'bodyB',
    kinds: ['property'],
    files: ['kernel/solveAssembly.ts'],
    reason: 'mate solver rigid-body index beside bodyA',
  },
  {
    name: 'body_id',
    kinds: ['property'],
    reason: 'wire result field: FeaturePartsResult and the solve write-back report the part a feature made',
  },
  {
    name: 'body_ids',
    kinds: ['property'],
    reason: 'wire result field: every body a feature made, body_id being the first',
  },
  {
    name: 'source_body',
    kinds: ['property'],
    reason: 'stored feature key of the pattern, mirror and wrap sources',
  },
  {
    name: 'target_body',
    kinds: ['property'],
    reason: 'stored feature key of the pattern and mirror merge target',
  },
  {
    name: 'delete_body',
    kinds: ['property'],
    reason: 'stored feature sub-def key and the delete_body feature kind spelling',
  },
  {
    name: 'pick_bodies',
    kinds: ['property'],
    reason: 'wire key of the solve checkpoint and BuildResponse pick-result map',
  },
  {
    name: 'body_store_snapshot',
    kinds: ['property'],
    reason: 'worker checkpoint payload key: the per-feature body store handed through _build_state',
  },
  {
    name: 'bodies_snapshot',
    kinds: ['property'],
    reason: 'worker checkpoint payload key beside body_store_snapshot',
  },
  {
    name: 'deleted_body_ids',
    kinds: ['property'],
    reason: 'feature result field the delete_body leaf reports to the builder',
  },
  {
    name: 'bodyId',
    kinds: ['property'],
    files: [
      'types/cad.ts',
      'kernel/worker/solverProtocol.ts',
      'drive/kernelWorker.ts',
      'drive/featureOutcome.ts',
      'utils/partExport.ts',
      'kernel/solveLocally.ts',
      'hooks/mutationIdempotence.ts',
    ],
    reason: 'mutation and worker field: the drive/MCP mutation catalog names a stored part with bodyId, and the kernel host reports it',
  },
  {
    name: 'leaf_body',
    kinds: ['property'],
    files: ['types/cad.ts'],
    reason: 'wire result field: the solved assembly body carries its leaf part\'s own body index beside leaf_path for kernel measure resolution',
  },
  {
    name: 'leafBody',
    kinds: ['property'],
    files: ['kernel/partBundle.ts', 'kernel/solveAssembly.ts', 'utils/assemblyLeafPicks.ts'],
    reason: 'composite body wire/payload field: the body index in the leaf part build, matching PartResult.leaf_body; the measure leaf resolver carries it into the worker pick partIndex',
  },
  {
    name: 'body_name',
    kinds: ['property'],
    files: ['wasm-kernel/sheetCodec.ts', 'kernel/sheet/flatDxf.ts'],
    reason: 'SHD1 wire and request field: the flat DXF names the body whose blank it writes',
  },
  {
    name: 'bodyName',
    kinds: ['property'],
    reason: 'wire and file field: the flat DXF request names the body whose blank the file writes, and the file name uses it',
  },
  {
    name: 'bodyIds',
    kinds: ['property'],
    files: ['kernel/worker/solverProtocol.ts', 'utils/partExport.ts', 'kernel/solveLocally.ts'],
    reason: 'worker protocol field carrying every part a result names; the export options and the drive CLI share the spelling',
  },
  {
    name: 'bodyQuery',
    kinds: ['property'],
    files: ['types/cad.ts'],
    reason: 'drive/MCP mutation field of the add_*_body_ref and add_*_body mutations',
  },
  {
    name: 'bodyVolume',
    kinds: ['property'],
    files: ['drive/featureDeltas.ts'],
    reason: 'drive/MCP feature delta field: the volume of the part a feature changed',
  },
  {
    name: 'changedBodyCount',
    kinds: ['property'],
    files: ['drive/featureDeltas.ts'],
    reason: 'drive/MCP feature delta field: how many live parts the feature changed',
  },
  {
    name: 'PlaneBody',
    kinds: ['function', 'variable'],
    files: [
      'components/Viewport/PlaneBody.tsx',
      'components/Viewport/ReferencePlane.tsx',
      'components/Viewport/UserDefinedPlane.tsx',
    ],
    reason: 'a plane mesh, not a user part: the component is the shared visual for datum and user planes, and the plane components lazy-load it under its own name',
  },
  {
    name: 'PlaneBody.tsx',
    kinds: ['file'],
    files: ['components/Viewport/PlaneBody.tsx'],
    reason: 'file of the plane-mesh component above, named after the plane body it draws',
  },
  {
    name: 'PlaneBody.test.tsx',
    kinds: ['file'],
    files: ['components/Viewport/__tests__/PlaneBody.test.tsx'],
    reason: 'test of the plane-mesh component, whose file keeps its name',
  },
  {
    name: 'PlaneBody',
    kinds: ['variable'],
    files: ['components/Viewport/__tests__/PlaneBody.test.tsx'],
    reason: 'the test lazy-loads the plane-mesh component under its own name',
  },
  {
    name: 'buildBaselineBody',
    kinds: ['function'],
    files: ['wasm-kernel/baselineBody.ts'],
    reason: 'imported by app/scripts/regenCorpus.ts, which this refactor must not touch',
  },
  {
    name: 'baselineBody.ts',
    kinds: ['file'],
    files: ['wasm-kernel/baselineBody.ts'],
    reason: 'the module app/scripts/regenCorpus.ts imports buildBaselineBody from',
  },
  {
    name: 'feature-delete-body.svg',
    kinds: ['file'],
    files: ['assets/icons/feature-delete-body.svg'],
    reason: 'generated by oversolved/icons; the icon id is referenced outside the frontend tree',
  },
  {
    name: 'recognizeBody.ts',
    kinds: ['file'],
    files: ['kernel/sheet/recognizeBody.ts', 'kernel/sheet/__tests__/recognizeBodyReal.test.ts'],
    reason: 'the sheet metal phase-1 plan names the one recognizer entry recognizeBody; the module is the plan API',
  },
  {
    name: 'recognizeBody',
    kinds: ['function'],
    files: ['kernel/sheet/recognizeBody.ts', 'kernel/sheet/__tests__/recognizeBodyReal.test.ts', 'kernel/sheet/__tests__/idInheritanceReal.test.ts', 'kernel/sheet/__tests__/partDocFixturesReal.test.ts'],
    reason: 'the sheet metal phase-1 plan names the one recognizer entry recognizeBody',
  },
  {
    name: 'SheetBody',
    kinds: ['interface'],
    files: ['kernel/sheet/recognizeBody.ts'],
    reason: 'the sheet metal plan calls the recognizer input a body; the interface is the plan API',
  },
  {
    name: 'SheetBodyResult',
    kinds: ['type'],
    files: ['kernel/sheet/recognizeBody.ts'],
    reason: 'the sheet metal plan return type of recognizeBody',
  },
  {
    name: 'bodyOf',
    kinds: ['function'],
    files: ['kernel/sheet/__fixtures__/harness.ts', 'kernel/sheet/__tests__/sheetFactsReal.test.ts', 'kernel/sheet/__tests__/recognizeBodyReal.test.ts', 'kernel/sheet/__tests__/idInheritanceReal.test.ts', 'kernel/sheet/__tests__/partDocFixturesReal.test.ts'],
    reason: 'the fixture harness names the body the recognizer reads, matching recognizeBody',
  },
  {
    name: 'Body',
    kinds: ['typeParameter', 'interface', 'type'],
    files: ['kernel/sheet/recognizeBody.ts'],
    reason: 'no current binding; reserved for the plan naming above',
  },
  {
    name: 'recognizeBodyReal.test.ts',
    kinds: ['file'],
    files: ['kernel/sheet/__tests__/recognizeBodyReal.test.ts'],
    reason: 'the sheet metal phase-1 plan names the recognizer test recognizeBodyReal',
  },
  {
    name: 'body',
    kinds: ['parameter'],
    files: ['kernel/sheet/recognizeBody.ts'],
    reason: 'the sheet metal plan calls the recognizer input a body',
  },
  {
    name: 'body',
    files: ['kernel/drawing/**'],
    reason: 'DVP1 projection wire: a view row names the solid body of the part it came from, which is not the part itself',
  },
  {
    name: 'bodies',
    files: ['kernel/drawing/**'],
    reason: 'DVP1 projection wire: the per-body table and the resolver walk the part\'s solid bodies',
  },
  {
    name: 'bodyId',
    files: ['kernel/drawing/**'],
    reason: 'DVP1 body row and the source table: the body id string is stored in the projection buffer',
  },
  {
    name: 'bodyIndex',
    files: ['kernel/drawing/**'],
    reason: 'DVP1 body row ordinal, the index the projection buffer stores beside a segment source',
  },
  {
    name: 'DvpBody',
    files: ['kernel/drawing/**'],
    reason: 'the DVP1 body row shape, named after the wire block it decodes',
  },
  {
    name: 'BodySourcePayload',
    files: ['kernel/drawing/**'],
    reason: 'the host payload carrying one body\'s minted queries and hidden edges into the projection',
  },
  {
    name: 'BodySourceTable',
    files: ['kernel/drawing/**'],
    reason: 'the per-body lookup the projection maps canonical indices through',
  },
  {
    name: 'bodyResult',
    files: ['kernel/drawing/**'],
    reason: 'the projection\'s per-body intermediate before the buffers are joined',
  },
  {
    name: 'sourceTableForBody',
    files: ['kernel/drawing/**'],
    reason: 'builds the canonical index table for one solid body of the projected part',
  },
  {
    name: 'edgeRowByBodyEdge',
    files: ['kernel/drawing/**'],
    reason: 'the per-body map from a canonical edge to its DVP1 row',
  },
  {
    name: 'vertexRowByBodyVertex',
    files: ['kernel/drawing/**'],
    reason: 'the per-body map from a canonical vertex to its DVP1 row',
  },
  {
    name: 'body',
    kinds: ['variable'],
    files: ['kernel/occ/__tests__/hlrReal.test.ts'],
    reason: 'the parity test names the OCC solid whose pieces it measures against the stock compounds',
  },
  {
    name: 'faceRowByBodyFace',
    files: ['kernel/drawing/**'],
    reason: 'the per-body map from a canonical face to its DVP1 row',
  },
  {
    name: 'faceCanonByBody',
    files: ['kernel/drawing/**'],
    reason: 'the per-body map from a render face back to its canonical order, beside the DVP row tables',
  },
]
