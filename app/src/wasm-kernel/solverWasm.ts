/**
 * Browser entry points for the Rust WASM packages (wasm-pack `--target web`
 * builds).
 *
 * There are two solver packages, not one: `sketch_solver` (sketch solve +
 * topology) and `mate_solver` (assembly mates). They are separate crates
 * compiled to separate binaries so each Worker downloads and compiles only what
 * it calls -- the OCC/sketch builder Worker never pays for the mate solver, and
 * the anchor solver Worker never pays for the sketch solver or the topology
 * builder. Their wire formats are independent too (separate magics, separate
 * codecs), so either can version without dragging the other along. The generic
 * `loadWasmPackage` also serves the third package, `doc_wasm`, which
 * `docWasm.ts` loads on the main thread.
 *
 * Loading is lazy, per-package, and failure-tolerant: the `--target web`
 * packages are gitignored build artifacts served from a configurable base
 * (default `/wasm/`, populated by `scripts/copyWasm.mjs`). If one is absent this
 * resolves to `null` and the caller degrades rather than throwing.
 *
 * The dynamic `import` is `@vite-ignore`d so the production build does not try
 * to resolve or bundle the artifact (which may be absent at build time); the
 * URL is fetched at runtime instead.
 */

import type { MateSolveBytes, ProfileLoopsBytes, SheetCodesBytes, SheetFlatDxfBytes, SheetRecognizeBytes, SketchCutsBytes, SolveBytes, TopologyBytes } from './wasmTypes'

/** wasm-bindgen's init signature since 0.2.93: one options object. The
 *  positional wasm path is still accepted but logs the deprecation warning on
 *  every package load, so this loader must use the object form. */
type WasmInit = (input?: { module_or_path?: unknown }) => Promise<unknown>

interface SketchModule {
  default: WasmInit
  solve_sketch_bytes: SolveBytes
  detect_topology_bytes: TopologyBytes
  profile_loops_bytes: ProfileLoopsBytes
  // Optional: a build that predates the trim cut query lacks it.
  sketch_cuts_bytes?: SketchCutsBytes
  // Optional: a build that predates the sheet recognizer lacks it.
  sheet_recognize_bytes?: SheetRecognizeBytes
  sheet_codes_bytes?: SheetCodesBytes
  sheet_flat_dxf_bytes?: SheetFlatDxfBytes
}

interface MateModule {
  default: WasmInit
  solve_mate_bytes: SolveBytes
  // The live-drag entry point beside the full solve. A build that predates it
  // returns undefined, which the loader surfaces as null and the worker falls
  // back to the full solve for.
  solve_mate_bytes_live?: MateSolveBytes
}

/** Base URL the `--target web` pkgs are served from. Override per deployment. */
export const DEFAULT_WASM_BASE = `${import.meta.env?.BASE_URL ?? '/'}wasm/`  // plain Node (solve-timeout runner) has no import.meta.env

/** One entry per package, so a Worker that only mates never inits the sketch
 *  wasm. Keyed by `${base}${stem}`: a test can reload from a different base
 *  without hitting a stale entry. */
const moduleCache = new Map<string, Promise<unknown>>()

/** Load + init one wasm-pack `--target web` package, once per key.
 *  Exported for the document package (`docWasm.ts`): the cache key is the base
 *  plus the stem, so `doc_wasm` is an entry of its own and no Worker ever inits
 *  it. */
export function loadWasmPackage<M>(stem: string, base: string): Promise<M | null> {
  const key = `${base}${stem}`
  const hit = moduleCache.get(key)
  if (hit) return hit as Promise<M | null>
  const pending = (async () => {
    try {
      const mod = (await import(  /* @vite-ignore */ `${base}${stem}.js`)) as M & {
        default: WasmInit
      }
      // The web build needs its init() called once (fetches the .wasm).
      await mod.default({ module_or_path: `${base}${stem}_bg.wasm` })
      return mod
    } catch (e) {
      // A failed load must not be memoized: a transient fetch or compile failure
      // would otherwise degrade the whole session until reload or HMR. Dropping
      // the entry lets the next call retry. An absent artifact also retries,
      // which is one failed dynamic import per call on an already-broken build.
      moduleCache.delete(key)
      console.error(`[solverWasm] loading ${stem} failed:`, e)
      return null
    }
  })()
  moduleCache.set(key, pending)
  return pending
}

/** Browser loader for the Rust sketch solver (`solve_sketch_bytes`). */
export function loadSolverWasm(base = DEFAULT_WASM_BASE): Promise<SolveBytes | null> {
  return loadWasmPackage<SketchModule>('sketch_solver', base).then((m) => m?.solve_sketch_bytes ?? null)
}

/** Browser loader for the Rust area builder (`detect_topology_bytes`). Shares
 *  the sketch package: topology and solve cross the boundary independently but
 *  ship in one binary, both being sketch-side concerns. */
export function loadTopologyWasm(base = DEFAULT_WASM_BASE): Promise<TopologyBytes | null> {
  return loadWasmPackage<SketchModule>('sketch_solver', base).then((m) => m?.detect_topology_bytes ?? null)
}

/** Browser loader for the pure profile-loop family (`profile_loops_bytes`), the
 *  same sketch package. A build that predates the export resolves to null, so
 *  the caller leaves the module unwired and the facade throws its own clear
 *  "run `just wasm`" error rather than this loader failing the solve. */
export function loadProfileLoopsWasm(base = DEFAULT_WASM_BASE): Promise<ProfileLoopsBytes | null> {
  return loadWasmPackage<SketchModule>('sketch_solver', base).then((m) => m?.profile_loops_bytes ?? null)
}

/** Browser loader for the trim cut query (`sketch_cuts_bytes`), the same sketch
 *  package. Unlike the profile loops it is wanted on the UI main thread, where
 *  the trim tool computes its hover preview; the drag solver already loads
 *  this package there, so it costs no second download. A build that predates
 *  the export resolves to null and the tool stays disabled. */
export function loadSketchCutsWasm(base = DEFAULT_WASM_BASE): Promise<SketchCutsBytes | null> {
  return loadWasmPackage<SketchModule>('sketch_solver', base).then((m) => m?.sketch_cuts_bytes ?? null)
}

/** Browser loader for the sheet recognizer (`sheet_recognize_bytes`), the same
 *  sketch package. A build that predates it resolves to null, so the facade
 *  throws "sheet core not loaded" rather than the loader failing a solve. */
export function loadSheetRecognizeWasm(base = DEFAULT_WASM_BASE): Promise<SheetRecognizeBytes | null> {
  return loadWasmPackage<SketchModule>('sketch_solver', base).then((m) => m?.sheet_recognize_bytes ?? null)
}

/** Browser loader for the K6 code list (`sheet_codes_bytes`), the same package. */
export function loadSheetCodesWasm(base = DEFAULT_WASM_BASE): Promise<SheetCodesBytes | null> {
  return loadWasmPackage<SketchModule>('sketch_solver', base).then((m) => m?.sheet_codes_bytes ?? null)
}

/** Browser loader for the flat DXF writer (`sheet_flat_dxf_bytes`), the same
 *  sketch package: the worker that owns the flat pattern already has it. */
export function loadSheetFlatDxfWasm(base = DEFAULT_WASM_BASE): Promise<SheetFlatDxfBytes | null> {
  return loadWasmPackage<SketchModule>('sketch_solver', base).then((m) => m?.sheet_flat_dxf_bytes ?? null)
}

/** Browser loader for the Rust mate solver (`solve_mate_bytes`), a separate
 *  package from the sketch one -- see the module header. */
export function loadMateWasm(base = DEFAULT_WASM_BASE): Promise<SolveBytes | null> {
  return loadWasmPackage<MateModule>('mate_solver', base).then((m) => m?.solve_mate_bytes ?? null)
}

/** Browser loader for the mate solver's live-drag entry point
 *  (`solve_mate_bytes_live`), the same package as `loadMateWasm`. Returns null
 *  when the build predates the entry point; the caller falls back to the full
 *  solve. */
export function loadMateWasmLive(base = DEFAULT_WASM_BASE): Promise<MateSolveBytes | null> {
  return loadWasmPackage<MateModule>('mate_solver', base).then((m) => m?.solve_mate_bytes_live ?? null)
}

/** Reset every memoized package loader (tests / hot-reload). */
export function resetSolverWasm(): void {
  moduleCache.clear()
}
