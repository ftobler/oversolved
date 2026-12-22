/**
 * The bytes-in/bytes-out shape every Rust/WASM solver entry point shares.
 *
 * Declared once here rather than beside each loader: the sketch solver, the
 * topology builder and the mate solver are deliberately separate crates with
 * independent wire formats, so a type declared in the sketch codec module
 * (codec.ts) would couple the mate-side glue to the sketch crate for a purely
 * nominal reason.
 */

/** A solver entry point: flat typed-array bytes in, flat typed-array bytes out. */
export type SolveBytes = (input: Uint8Array) => Uint8Array

/** The mate solve. The live entry point also takes the pose the descent begins
 *  at (7 params per body); the full solve ignores it and begins at the seeds. */
export type MateSolveBytes = (input: Uint8Array, start?: Float64Array) => Uint8Array

/** The topology/area-builder entry point (`detect_topology_bytes`). */
export type TopologyBytes = (input: Uint8Array) => Uint8Array

/** The pure profile-loop family (`profile_loops_bytes`): sampling, area,
 *  centroid, containment, subdivision, bytes in and bytes out. */
export type ProfileLoopsBytes = (input: Uint8Array) => Uint8Array

/** The trim cut query (`sketch_cuts_bytes`): versioned JSON bytes in and out. */
export type SketchCutsBytes = (input: Uint8Array) => Uint8Array

/** The sheet recognizer (`sheet_recognize_bytes`): SHT1 bytes in and out. */
export type SheetRecognizeBytes = (input: Uint8Array) => Uint8Array

/** The K6 code list and default K (`sheet_codes_bytes`): little-endian u32
 *  code lists followed by the f64 default K-factor. */
export type SheetCodesBytes = (input: Uint8Array) => Uint8Array

/** The sheet flat DXF (`sheet_flat_dxf_bytes`): SHD1 bytes in, DXF text out. */
export type SheetFlatDxfBytes = (input: Uint8Array) => Uint8Array

/**
 * The sketch solver and the area builder that shares its wasm instance, as one
 * load hands them back. They must come from the SAME instance: `solve_sketch_bytes`
 * and `detect_topology_bytes` are exports of one package and one heap. The
 * profile-loop family and the sheet recognizer ride the same instance for the
 * same reason.
 */
export interface SketchSolverBundle {
  solve: SolveBytes
  topology: TopologyBytes | null
  profileLoops: ProfileLoopsBytes | null
  sheetRecognize: SheetRecognizeBytes | null
  sheetCodes: SheetCodesBytes | null
  sheetFlatDxf: SheetFlatDxfBytes | null
}

/**
 * The named exports a fresh require of the sketch package's nodejs entry is
 * read for. Declared rather than a loose record so a typo in an export name is
 * a compile error, and both exports are known to belong to one instance.
 */
export interface SketchPkgNodeModule {
  solve_sketch_bytes?: SolveBytes
  detect_topology_bytes?: TopologyBytes
  profile_loops_bytes?: ProfileLoopsBytes
  sketch_cuts_bytes?: SketchCutsBytes
  sheet_recognize_bytes?: SheetRecognizeBytes
  sheet_codes_bytes?: SheetCodesBytes
  sheet_flat_dxf_bytes?: SheetFlatDxfBytes
}
