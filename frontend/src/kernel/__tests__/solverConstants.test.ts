import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  GPROP_EPS,
  OCC_ANGULAR,
  OCC_CONFUSION,
  TOL_LENGTH_SLACK,
  TOL_LOOP_CLOSURE,
  TOL_MOVE_FACE_TANGENT,
  TOL_NEAR_ZERO_AREA,
  TOL_PREVIEW_CELL,
  TOL_SELECT_DIRECTION,
  TOL_SURFACE_IDENTITY,
  TOL_SURFACE_PARALLEL,
  TOL_SHEET_ANGULAR,
  TOL_SHEET_IMPORTED_CAP_FACTOR,
  TOL_SHEET_LINEAR_FACTOR,
  TOL_TOPOLOGY_EPS,
  TOL_TOPOLOGY_MERGE,
  TOL_TOPOLOGY_SPLIT,
  TOL_VOLUME_DEGENERATE,
  TOL_VOLUME_SUM,
} from '../solverConstants'
import { DEFAULT_MEASURE_TOLERANCE } from '../occ/measureTolerance'

// The topology tolerances are mirrored by value into geom-core/src/lib.rs (the
// pure geometry crate); float parity there is load-bearing (vertex-merge order
// feeds the query strings). This guard parses the Rust source directly so
// either side drifting fails here instead of in geometry.
const RUST_TOPOLOGY_MOD = join(__dirname, '../../../../geom-core/src/lib.rs')
// The kernel precision contract's twins live in the tolerance ladder itself:
// the solver's finish phase and this side must target the same OCC values.
const RUST_TOLERANCE = join(__dirname, '../../../../sketch-solver/src/tolerance.rs')

function rustTolerances(): Map<string, number> {
  const src = readFileSync(RUST_TOPOLOGY_MOD, 'utf8')
  const found = new Map<string, number>()
  for (const [, name, value] of src.matchAll(/pub const (TOL_[A-Z_]+): f64 = ([0-9.e+-]+);/g)) {
    found.set(name, Number(value))
  }
  return found
}

function rustConstants(path: string, pattern: RegExp): Map<string, number> {
  const src = readFileSync(path, 'utf8')
  const found = new Map<string, number>()
  for (const [, name, value] of src.matchAll(pattern)) {
    found.set(name, Number(value))
  }
  return found
}

describe('solverConstants', () => {
  const toleranceConstants = [
    GPROP_EPS,
    OCC_ANGULAR,
    OCC_CONFUSION,
    TOL_LOOP_CLOSURE,
    TOL_NEAR_ZERO_AREA,
    TOL_TOPOLOGY_EPS,
    TOL_TOPOLOGY_MERGE,
    TOL_TOPOLOGY_SPLIT,
    TOL_SELECT_DIRECTION,
    TOL_SURFACE_IDENTITY,
    TOL_SURFACE_PARALLEL,
    TOL_LENGTH_SLACK,
    TOL_VOLUME_DEGENERATE,
    TOL_VOLUME_SUM,
    TOL_PREVIEW_CELL,
    TOL_SHEET_LINEAR_FACTOR,
    TOL_SHEET_ANGULAR,
    TOL_SHEET_IMPORTED_CAP_FACTOR,
  ]

  // All tolerance constants are importable, finite, and positive.
  it('all tolerance constants are finite and positive', () => {
    for (const c of toleranceConstants) {
      expect(typeof c).toBe('number')
      expect(Number.isFinite(c)).toBe(true)
      expect(c).toBeGreaterThan(0)
    }
  })

  // TOL_TOPOLOGY_MERGE > TOL_TOPOLOGY_EPS (merge threshold must exceed coincidence threshold).
  it('TOL_TOPOLOGY_MERGE exceeds TOL_TOPOLOGY_EPS', () => {
    expect(TOL_TOPOLOGY_MERGE).toBeGreaterThan(TOL_TOPOLOGY_EPS)
  })

  // Python tests test_loop_closure_used_in_profile_loops and
  // test_topology_uses_constants use `inspect.getsource` to verify
  // imports, Python code hygiene, n/a for TS.

  it('the four topology tolerances equal their Rust mirrors', () => {
    const rust = rustTolerances()
    const mirrored: Array<[string, number]> = [
      ['TOL_TOPOLOGY_EPS', TOL_TOPOLOGY_EPS],
      ['TOL_TOPOLOGY_MERGE', TOL_TOPOLOGY_MERGE],
      ['TOL_TOPOLOGY_SPLIT', TOL_TOPOLOGY_SPLIT],
      ['TOL_NEAR_ZERO_AREA', TOL_NEAR_ZERO_AREA],
    ]
    // Exact count: a rename on the Rust side must break this loudly, not
    // shrink the comparison set silently.
    expect(rust.size).toBe(mirrored.length)
    for (const [name, tsValue] of mirrored) {
      expect(rust.get(name), name).toBeDefined()
      expect(rust.get(name)).toBe(tsValue)
    }
  })

  it('the sheet tolerances equal their Rust mirrors', () => {
    const path = join(__dirname, '../../../../sheet-core/src/tolerance.rs')
    const rust = rustConstants(path, /pub const (TOL_SHEET_[A-Z_]+): f64 = ([0-9.e+-]+);/g)
    const mirrored: Array<[string, number]> = [
      ['TOL_SHEET_LINEAR_FACTOR', TOL_SHEET_LINEAR_FACTOR],
      ['TOL_SHEET_ANGULAR', TOL_SHEET_ANGULAR],
      ['TOL_SHEET_IMPORTED_CAP_FACTOR', TOL_SHEET_IMPORTED_CAP_FACTOR],
    ]
    expect(rust.size).toBe(mirrored.length)
    for (const [name, tsValue] of mirrored) {
      expect(rust.get(name), name).toBeDefined()
      expect(rust.get(name)).toBe(tsValue)
    }
  })

  // The relationship the profile handoff actually depends on, and the one thing
  // no test stated before: three different predicates decide "closed", and they
  // run in the order loosest-first. TOL_TOPOLOGY_MERGE decides an area EXISTS,
  // TOL_LOOP_CLOSURE decides a loop is emitted from it, OCC_CONFUSION decides
  // whether the kernel will connect the resulting edges. Ordered the other way
  // round, every area the user can see would be one the kernel accepts; ordered
  // as they are, the band in between is a sketch that looks closed and is not.
  //
  // Deliberately its own `it`: the topology mirror test above asserts an exact
  // Rust count, and these two are OCC's compiled-in values (their Rust twins
  // live in the sketch solver's tolerance module, pinned separately below).
  it('the tolerance ladder holds: OCC confusion < loop closure <= topology merge', () => {
    expect(OCC_CONFUSION).toBeLessThan(TOL_LOOP_CLOSURE)
    expect(TOL_LOOP_CLOSURE).toBeLessThanOrEqual(TOL_TOPOLOGY_MERGE)
  })

  // The kernel precision contract, both halves: the solver's finish targets
  // OCC's compiled-in pair, and this side must read the SAME values or the two
  // disagree about what "parallel" means -- which is the bug this contract
  // exists to close. Parsed from the Rust source (not a copied literal) so a
  // one-sided edit fails here. `CONTRACT_POSITIONAL_REL` is pinned too, so the
  // positional target is derived from the same number OCC reads.
  it('the kernel precision contract equals its Rust twins', () => {
    const rust = rustConstants(RUST_TOLERANCE, /pub const (OCC_[A-Z_]+|CONTRACT_POSITIONAL_REL): f64 = ([0-9.e+-]+);/g)
    expect(rust.get('OCC_CONFUSION')).toBe(OCC_CONFUSION)
    expect(rust.get('OCC_ANGULAR')).toBe(OCC_ANGULAR)
    // The solver's positional target is two orders under the confusion width;
    // this side reads the same share to know what the report means.
    expect(rust.get('CONTRACT_POSITIONAL_REL')).toBe(1e-2)
    expect(OCC_CONFUSION * 1e-2).toBe(1e-9)
  })

  // Case A's gate (an axis distance whose value equals the arc's own radius)
  // compares the two host-evaluated numbers with the solver's `LENGTH_SLACK`.
  // The two values must agree, or the host could author a row the solver reads
  // as a different length and the row would silently stay the stationary one.
  it('the case A length slack mirrors its Rust twin', () => {
    const rust = rustConstants(
      RUST_TOLERANCE,
      /pub(?:\(crate\))? const (LENGTH_SLACK): f64 = ([0-9.e+-]+);/g,
    )
    expect(rust.get('LENGTH_SLACK')).toBe(TOL_LENGTH_SLACK)
  })

  // The rung order the contract depends on: the solver's angular target is
  // tighter than the kernel-side surface-parallel rung, so a solve that meets
  // its contract cannot be read as "different surfaces" by the axis check. The
  // reverse would let a contract-passing solve still fail the kernel's own
  // comparison.
  it('OCC_ANGULAR sits under the surface-parallel rung and above f64 noise', () => {
    expect(OCC_ANGULAR).toBeLessThan(TOL_SURFACE_PARALLEL)
    expect(OCC_ANGULAR).toBeGreaterThan(0)
    // 1000x above the direction a 100 mm line resolves in f64 (eps * 100 / 80).
    const floor = Number.EPSILON * 100 / 80
    expect(OCC_ANGULAR).toBeGreaterThan(100 * floor)
  })

  // Asserting `!rust.has('OCC_CONFUSION')` would test the regex, not the code:
  // the mirror parser only ever matches `TOL_*`. What actually needs pinning is
  // the TS side of that contract -- every TOL_ constant declared here is either
  // mirrored in Rust or is a declared frontend-side rung. Renaming OCC_CONFUSION
  // to TOL_OCC_CONFUSION would then fail here instead of silently breaking the
  // exact-count assertion above.
  //
  // The two kinds are the whole ladder: the four sketch-topology rungs mirror
  // Rust because vertex-merge order feeds the query strings on both sides, and
  // the rungs below judge OCC reads (surface identity, direction, volume
  // budgets) or OCC tessellation (the preview lattice), which the sketch solver
  // never sees. A new rung joins one of the two lists deliberately; the exact
  // count in the mirror test is what makes an unlisted rename fail.
  const TS_ONLY_TOLERANCES = [
    'TOL_LOOP_CLOSURE',  // the loop chaining lives only on the TS side of the split
    'TOL_MOVE_FACE_TANGENT',
    'TOL_SELECT_DIRECTION',
    'TOL_SURFACE_IDENTITY',
    'TOL_SURFACE_PARALLEL',
    'TOL_LENGTH_SLACK',
    'TOL_VOLUME_DEGENERATE',
    'TOL_VOLUME_SUM',
    'TOL_PREVIEW_CELL',
    // Mirrored in sheet-core/src/tolerance.rs instead of geom-core; the sheet
    // mirror test below holds the values equal.
    'TOL_SHEET_LINEAR_FACTOR',
    'TOL_SHEET_ANGULAR',
    'TOL_SHEET_IMPORTED_CAP_FACTOR',
  ]

  it('every TOL_ constant is mirrored in Rust or listed as a TS-side rung', () => {
    const src = readFileSync(join(__dirname, '../solverConstants.ts'), 'utf8')
    const declared = [...src.matchAll(/export const (TOL_[A-Z_]+)\s*=/g)].map((m) => m[1])
    expect(declared.length).toBeGreaterThan(0)
    const rust = rustTolerances()
    const unmirrored = declared.filter((n) => !rust.has(n))
    expect(unmirrored).toEqual(TS_ONLY_TOLERANCES)
  })

  // The order of the rungs is the claim the ladder comments make, and the one
  // thing a value edit can break silently. Length and angle rungs are world
  // quantities and compare with each other and with OCC's compiled-in confusion;
  // the volume budgets are fractions of the volume they judge, so they only
  // compare with each other.
  it('the TS-side rungs hold their stated order', () => {
    expect(TOL_LENGTH_SLACK).toBeLessThan(OCC_CONFUSION)  // f64 noise, under the kernel floor
    expect(OCC_CONFUSION).toBeLessThan(TOL_SURFACE_IDENTITY)  // kernel floor, under authored identity
    expect(TOL_SURFACE_IDENTITY).toBe(TOL_LOOP_CLOSURE)  // one scale for "this point is on this geometry"
    expect(TOL_SURFACE_PARALLEL).toBeLessThan(TOL_SURFACE_IDENTITY)  // analytic axes: noise only
    expect(TOL_VOLUME_DEGENERATE).toBeLessThan(TOL_VOLUME_SUM)  // empty vs additive closure
    // The read's accuracy target must sit under the budget it feeds, or the
    // guard would be judging the integrator's own error.
    expect(GPROP_EPS).toBeLessThan(TOL_VOLUME_SUM)
    expect(TOL_PREVIEW_CELL).toBe(TOL_MOVE_FACE_TANGENT)  // the two coarse rendering-side rungs stand level
    expect(TOL_PREVIEW_CELL).toBeGreaterThan(TOL_SURFACE_IDENTITY)  // a rendering coincidence, not a solver decision
    // select's position clauses (extreme, center, within) lean on the measure
    // floor spelled in occ/measureTolerance; if it drifts off the ladder, the
    // selector answers on a rung this file no longer names.
    expect(DEFAULT_MEASURE_TOLERANCE.abs).toBe(TOL_SURFACE_IDENTITY)
  })

  // The ladder's whole point is that a rung is declared once. These are the
  // modules the tolerance sweep migrated: each carried private literals
  // (SURFACE_TOL, UV_TOL, TOOL_FACE_TOL, SHAPE_TOL, VOLUME_EPS, DIRECTION_EPS,
  // a bare `* 1000` quantizer). A new module-level `const NAME = 1e-x` in one of
  // them is a rung that bypassed this file, and it fails here rather than in
  // geometry two features later.
  const MIGRATED_MODULES = [
    '../select/select.ts',
    '../occ/offsetShape.ts',
    '../occ/moveFace.ts',
    '../occ/moveFaceSurfaces.ts',
    '../features/splitByPlane.ts',
    '../features/hole.ts',
    '../features/shell.ts',
    '../features/sweep.ts',
    '../../components/Geometry3D/PreviewEdgeOverlay.tsx',
  ]

  it('the migrated modules declare no private tolerance literals', () => {
    for (const rel of MIGRATED_MODULES) {
      const src = readFileSync(join(__dirname, rel), 'utf8')
      const literals = [...src.matchAll(/^(?:const|let) ([A-Z][A-Z0-9_]*) = 1e-/gm)].map((m) => m[1])
      expect(literals, `${rel} declares private tolerance literal(s)`).toEqual([])
    }
  })
})
