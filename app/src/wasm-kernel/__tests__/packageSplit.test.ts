/**
 * Locks the sketch/mate/document WASM package split.
 *
 * The three packages ship as separate crates and separate binaries so each host
 * fetches and compiles only what it calls, and so their wire formats can
 * version independently. That is easy to undo by accident -- re-exporting
 * `solve_mate_bytes` from the sketch crate would "work" everywhere and quietly
 * re-merge them -- so the boundary is asserted here rather than left to review.
 */
import { describe, it, expect } from 'vitest'
import { loadPkgNodeExport, pkgNodeExists, PKG_SKETCH, PKG_MATE, PKG_DOC } from '../loadPkgNode'

// All pkg-node builds are gitignored artifacts; skip on a fresh checkout the
// same way the other solver-boundary tests do (`just wasm` provisions them). A
// present package must expose its exports: only the whole artifact may be
// absent, never one entry within it.
const packagesPresent = pkgNodeExists(PKG_SKETCH) && pkgNodeExists(PKG_MATE) && pkgNodeExists(PKG_DOC)
const describeReal = packagesPresent ? describe : describe.skip

describeReal('wasm package split', () => {
  it('exposes each package from its own binary', () => {
    expect(typeof loadPkgNodeExport('solve_sketch_bytes', PKG_SKETCH)).toBe('function')
    expect(typeof loadPkgNodeExport('solve_mate_bytes', PKG_MATE)).toBe('function')
    expect(typeof loadPkgNodeExport('doc_hash_json', PKG_DOC)).toBe('function')
    expect(typeof loadPkgNodeExport('doc_wasm_version', PKG_DOC)).toBe('function')
    expect(typeof loadPkgNodeExport('DrawingEngine', PKG_DOC)).toBe('function')
    expect(typeof loadPkgNodeExport('part_round_trip', PKG_DOC)).toBe('function')
    expect(typeof loadPkgNodeExport('assembly_round_trip', PKG_DOC)).toBe('function')
  })

  it('keeps the mate solver out of the sketch package', () => {
    expect(loadPkgNodeExport('solve_mate_bytes', PKG_SKETCH)).toBeNull()
  })

  it('keeps the sketch solver and topology builder out of the mate package', () => {
    expect(loadPkgNodeExport('solve_sketch_bytes', PKG_MATE)).toBeNull()
    expect(loadPkgNodeExport('detect_topology_bytes', PKG_MATE)).toBeNull()
    // The pure-geometry family rides the sketch package with the area builder;
    // the anchor worker must not grow it by accident.
    expect(loadPkgNodeExport('profile_loops_bytes', PKG_MATE)).toBeNull()
  })

  it('keeps the document hash out of both solver packages', () => {
    expect(loadPkgNodeExport('doc_hash_json', PKG_SKETCH)).toBeNull()
    expect(loadPkgNodeExport('doc_hash_json', PKG_MATE)).toBeNull()
    expect(loadPkgNodeExport('part_round_trip', PKG_SKETCH)).toBeNull()
    expect(loadPkgNodeExport('assembly_round_trip', PKG_MATE)).toBeNull()
    expect(loadPkgNodeExport('doc_wasm_version', PKG_SKETCH)).toBeNull()
  })

  it('keeps both solvers out of the document package', () => {
    expect(loadPkgNodeExport('solve_sketch_bytes', PKG_DOC)).toBeNull()
    expect(loadPkgNodeExport('solve_mate_bytes', PKG_DOC)).toBeNull()
    expect(loadPkgNodeExport('detect_topology_bytes', PKG_DOC)).toBeNull()
  })

  it('rejects a buffer carrying the other format\'s magic', () => {
    const solveMate = loadPkgNodeExport<(input: Uint8Array) => Uint8Array>(
      'solve_mate_bytes',
      PKG_MATE,
    )!
    // A sketch input magic ("SKG6", little-endian), frozen on purpose: the mate
    // package must reject a sketch buffer whatever revision stamped it.
    const sketchMagic = Uint8Array.from([0x53, 0x4b, 0x47, 0x36, ...new Array(32).fill(0)])
    expect(() => solveMate(sketchMagic)).toThrow()
  })
})
