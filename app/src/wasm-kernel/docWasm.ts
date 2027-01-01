/**
 * The main-thread document package (`doc-wasm`).
 *
 * The drawing editor and headless drawing runs load it; neither solver Worker
 * ever fetches it. This is the browser module only: the Node `--target nodejs`
 * path lives in `loadDocWasmNode.ts`, so importing this file never pulls
 * `node:module` or `node:fs` into the Vite bundle. The browser path is lazy and
 * memoizes one promise, so the first document open pays the download and every
 * later call shares it.
 */

import { DEFAULT_WASM_BASE, loadWasmPackage } from './solverWasm'

/** One live drawing document, owned by Rust. */
export interface DrawingWasmEngine {
  execute(mutationJson: string): string
  preview(mutationJson: string): string
  execute_group(mutationsJson: string): string
  undo(): boolean
  redo(): boolean
  can_undo(): boolean
  can_redo(): boolean
  begin(kind: string): string
  commit(id: string, label?: string): string
  cancel(id: string): string
  version(): number
  doc_json(): string
  // The document as it is saved: authored plus each annotation's last good state.
  saved_json(): string
  doc_hash(): string
  history_json(): string
  id_cursor(): number
  reseed(seed: number): void
  projection_requests(): string
  set_projection(key: string, generation: string, bytes: Uint8Array): string
  set_resolutions(sourceDocId: string, generation: string, tableJson: string): string
  forget_projection(key: string): string
  derive(): string
  render(mode: string): string
  export_svg(sheet: string): string
  export_pdf(): Uint8Array
  export_dxf(sheet: string, layersJson?: string): Uint8Array
  export_notes(): string
  pick_info(pick: string): string
  view_line_options(): string
  dimensions(): string
  centre_marks(): string
  notes(): string
  anchor_at(pick: string, sheetX: number, sheetY: number): string
  leader_at(pick: string, sheetX: number, sheetY: number): string
  snap_dimension_text(id: string, sheetX: number, sheetY: number, tolMm: number): string
  dimension_kind_at(view: string, aJson: string, bJson: string, sheetX: number, sheetY: number): string
  detail_spot_at(view: string, sheetX: number, sheetY: number): string
  section_line_at(view: string, sheetX: number, sheetY: number, mmPerPixel: number, free: boolean): string
  section_line_preview(parent: string, section: string, orientation: string, coordinate: number, from: string): string
  section_grips(section: string): string
  section_end_drag(section: string, which: string, sheetX: number, sheetY: number, mmPerPixel: number, free: boolean): string
  section_place(section: string): string
  section_move(section: string, sheetX: number, sheetY: number): string
  section_bodies(section: string): string
  section_body_at(section: string, pick: string): string
  local_cut_border(view: string, boundaryJson: string): string
  local_cut_border_of(cut: string): string
  local_cut_grab(boundaryJson: string, sheetX: number, sheetY: number, mmPerPixel: number): string
  local_cut_drag(view: string, boundaryJson: string, grabJson: string, sheetX: number, sheetY: number, mmPerPixel: number): string
  local_cut_view(sheet: string, fromX: number, fromY: number, toX: number, toY: number): string
  local_cut_thickness(view: string): string
  local_cut_unit_scale(view: string): string
  view_at(sheet: string, sheetX: number, sheetY: number): string
  select_anchors(view: string, predicateJson: string): string
  view_origin(view: string): string
  grab_shapes(id: string): string
  angle_rays(id: string): string
  // Absent in a package that predates lenient opens; treated as no skips.
  skipped_json?: () => string
  free(): void
}

/** The wasm class; the constructors are static methods on it. */
export interface DrawingEngineClass {
  open(docJson: string, idSeed: Uint8Array): DrawingWasmEngine
  // Open by dropping feature entries the typed reader cannot accept.
  open_skipping?: (docJson: string, idSeed: Uint8Array) => DrawingWasmEngine
  new_default(idSeed: Uint8Array): DrawingWasmEngine
}

/** One live assembly document, owned by Rust. */
export interface AssemblyWasmEngine {
  execute(mutationJson: string): string
  preview(mutationJson: string): string
  execute_group(mutationsJson: string): string
  undo(): boolean
  redo(): boolean
  can_undo(): boolean
  can_redo(): boolean
  begin(kind: string): string
  commit(id: string, label?: string): string
  cancel(id: string): string
  version(): number
  doc_json(): string
  doc_hash(): string
  authored_hash(): string
  history_json(): string
  id_cursor(): number
  seek_id(index: number): void
  reseed(seed: number): void
  clear_history(): void
  free(): void
}

/** The assembly engine class; `open(doc, seed, cap)` is static. */
export interface AssemblyEngineClass {
  open(docJson: string, idSeed: Uint8Array, cap: number): AssemblyWasmEngine
}

/** One opened part or assembly document: the phase-2 load gate's handle. */
export interface PartLoadEngine {
  doc_json(): string
  doc_hash(): string
  migrations_json(): string
  logs_json(): string
  // Absent in a package that predates lenient opens; treated as no skips.
  skipped_json?: () => string
  kind(): string
  free(): void
}

/** The live session methods the part editor uses. `open_live` owns the
 *  document, history, transactions and id source; the host reconciles its
 *  snapshot into its own object once per version. */
export interface PartSessionEngine extends PartLoadEngine {
  set_context(contextJson: string): string
  execute(mutationJson: string): string
  preview(mutationJson: string): string
  execute_group(mutationsJson: string): string
  undo(): boolean
  redo(): boolean
  can_undo(): boolean
  can_redo(): boolean
  last_move_json(): string
  begin(kind: string, optionsJson?: string): string
  commit(id: string, label?: string, metaJson?: string): string
  cancel(id: string): string
  version(): number
  history_json(): string
  history_entries_json(): string
  transactions_json(): string
  id_cursor(): number
  seek_id(index: number): void
  reseed(seed: number): void
  authored_hash(): string
  apply_derived(docJson: string, baseVersion: number, pruneStyle: boolean): string
  push_undo(label: string, docJson: string, metaJson?: string): string
}

/** The id source a Rust part reducer draws from: `bytes` random bytes as a
 *  base64url id. The editor binds it to `randomId`. */
export interface PartIdMint {
  mint(bytes: number): string
}

/** The part engine class; `open`, `migrate`, `apply` and
 *  `mutation_idempotent` are static methods on it. */
export interface PartLoadEngineClass {
  open(docJson: string, kind: string): PartLoadEngine
  // Open by dropping feature entries the per-kind check refuses.
  open_skipping?: (docJson: string, kind: string) => PartLoadEngine
  // Open the live editor session. Absent in a package built before phase 4.
  open_live?: (docJson: string, kind: string, idSeed: Uint8Array, historyCap: number) => PartSessionEngine
  migrate(docJson: string, fromVersion: number): PartLoadEngine
  // Apply one typed mutation; the answer is the `{ doc, result }` envelope JSON
  // and a refusal throws the `{ok:false,...}` text. `ids.mint` is called for
  // every id a reducer draws. Absent in a package built before phase 3.
  apply?: (docJson: string, mutationJson: string, contextJson: string, ids: PartIdMint) => string
  // `true`, `false` or `unported` for one mutation payload.
  mutation_idempotent?: (mutationJson: string) => string
  // The undo label for one mutation payload.
  mutation_label?: (mutationJson: string) => string
  // Which duplicate pairs of one sketch the cleanup would merge: a JSON list
  // of booleans. It changes nothing.
  mergeable_duplicates?: (docJson: string, sketchId: string, pairsJson: string) => string
  // The closed pick-field key set, as a JSON array of strings.
  pick_field_names?: () => string
  // `{ kind: word }` for the constraint names a refusal uses.
  constraint_kind_words?: () => string
  // `{ kind: { label, operands, groups } }`: the registry facts the Rust
  // `add_constraint` shape rules read.
  constraint_registry?: () => string
}

/** One parsed JSON value held in Rust by the phase-0 crossing bench. */
export interface JsonSnapshotHandle {
  clone_value(): void
  has_snapshot(): boolean
  snapshot_json(): string
  free(): void
}

export interface JsonSnapshotClass {
  from_json(json: string): JsonSnapshotHandle
}

export interface DocWasm {
  doc_wasm_version(): string
  doc_hash_json(json: string): string
  DrawingEngine: DrawingEngineClass
  // The assembly session. Absent in a package that predates it; the loader then
  // reports the rebuild instead of starting a session without a document.
  AssemblyEngine?: AssemblyEngineClass
  // The phase-2 part load gate. Absent in a package that predates it; the
  // loader then answers its own named refusal.
  PartEngine?: PartLoadEngineClass
  // Bench-only symmetric with `JSON.parse(JSON.stringify(doc))`; absent in a
  // build that predates the phase-0 scaffold.
  json_roundtrip?: (json: string) => string
  // Bench-only Rust counterpart of `structuredClone(doc)`; same optionality.
  JsonSnapshot?: JsonSnapshotClass
  // Part-schema parity helpers: typed round trip and the two hashes. Absent in
  // a package that predates the part mirror.
  part_round_trip?: (json: string) => string
  part_doc_hash?: (json: string) => string
  part_authored_hash?: (json: string) => string
  assembly_round_trip?: (json: string) => string
  assembly_doc_hash?: (json: string) => string
  assembly_authored_hash?: (json: string) => string
}

interface DocModule {
  default: (input?: { module_or_path?: unknown }) => Promise<unknown>
  doc_wasm_version(): string
  doc_hash_json(json: string): string
  DrawingEngine: DrawingEngineClass
  AssemblyEngine?: AssemblyEngineClass
  PartEngine?: PartLoadEngineClass
  json_roundtrip?: (json: string) => string
  JsonSnapshot?: JsonSnapshotClass
  part_round_trip?: (json: string) => string
  part_doc_hash?: (json: string) => string
  part_authored_hash?: (json: string) => string
  assembly_round_trip?: (json: string) => string
  assembly_doc_hash?: (json: string) => string
  assembly_authored_hash?: (json: string) => string
}

let pending: Promise<DocWasm | null> | null = null

/** Browser loader for the document package, one promise for the whole session. */
export function loadDocWasm(base = DEFAULT_WASM_BASE): Promise<DocWasm | null> {
  if (pending) return pending
  pending = loadWasmPackage<DocModule>('doc_wasm', base).then((module) => {
    if (!module) {
      // A failed load is retried by the caller; loadWasmPackage already evicted
      // its own cache entry, so dropping ours keeps that retry reachable.
      pending = null
      return null
    }
    const roundtrip = module.json_roundtrip
    // A build that predates the part gate has no export; the spread keeps the
    // optional surface absent rather than undefined.
    const partEngine = module.PartEngine
    return {
      doc_wasm_version: () => module.doc_wasm_version(),
      doc_hash_json: json => module.doc_hash_json(json),
      DrawingEngine: module.DrawingEngine,
      ...(module.AssemblyEngine !== undefined && { AssemblyEngine: module.AssemblyEngine }),
      ...(partEngine !== undefined && { PartEngine: partEngine }),
      ...(roundtrip !== undefined && { json_roundtrip: (json: string) => roundtrip(json) }),
      ...(module.JsonSnapshot !== undefined && { JsonSnapshot: module.JsonSnapshot }),
      ...(module.part_round_trip !== undefined && { part_round_trip: (json: string) => module.part_round_trip!(json) }),
      ...(module.part_doc_hash !== undefined && { part_doc_hash: (json: string) => module.part_doc_hash!(json) }),
      ...(module.part_authored_hash !== undefined && { part_authored_hash: (json: string) => module.part_authored_hash!(json) }),
      ...(module.assembly_round_trip !== undefined && { assembly_round_trip: (json: string) => module.assembly_round_trip!(json) }),
      ...(module.assembly_doc_hash !== undefined && { assembly_doc_hash: (json: string) => module.assembly_doc_hash!(json) }),
      ...(module.assembly_authored_hash !== undefined && { assembly_authored_hash: (json: string) => module.assembly_authored_hash!(json) }),
    }
  })
  return pending
}

/** Reset the browser memo (tests and hot reload). */
export function resetDocWasm(): void {
  pending = null
}
