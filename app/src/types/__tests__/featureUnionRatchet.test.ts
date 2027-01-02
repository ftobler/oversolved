/**
 * The feature-union ratchet.
 *
 * PartFeature is a discriminated union, solver dispatch is a mapped type tied
 * to it, and call sites narrow by `kind` instead of probing payload fields.
 * The two tokens below are how the old erosion grows back: a loose
 * `Record<string, unknown>` feature record, and an `as unknown as` double cast
 * that erases whatever the type system proved. Neither is banned outright --
 * the worker boundary legitimately carries untyped clones -- so this counts the
 * non-test occurrences and pins them: the counts may only go down. Lowering one
 * means lowering its baseline here in the same commit, which keeps the
 * allowance from turning into slack that a later change can spend.
 *
 * The scan skips `__tests__/`, `*.test.*` and `testing/` (test support code):
 * this ratchets production code. Comments are stripped first, exactly as in
 * noBackend.test.ts, so prose about a token cannot count as the token.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve, relative, sep } from 'node:path'

// src/ root, derived from this file's location (src/types/__tests__/<this>).
const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

interface Ratchet {
  token: string
  baseline: number
}

// The baselines track the whole tree, so every merge that brings new code
// re-measures them; the counts above are from the tree the folder regression
// corpus landed on (its loader validates untyped JSON and the runner reads
// solve results, which are legitimate loose records). A merge that adds a
// token is allowed to raise a baseline (the new kinds add their leaf
// `partStore` records, the generic sub-dict accessor and a couple of casts),
// but a change to union-affected code is not: that growth is exactly what this
// test is for.
const RATCHETS: Ratchet[] = [
  {
    token: 'as unknown as',
    // 45 after removing the measurement registry, whose three casts read a
    // sketch entity through a loose record. The table-driven measurement core
    // never erases a primitive.
    // 44: the origin link removal deleted `workspace/originResolver.ts`, whose
    // handle read was the last cast of this shape. measure-kernel-pairs adds no
    // double cast (the measurement core narrows by primitive type).
    // 40: the phase-2 load gate deleted `utils/yamlMigrations.ts`, whose four
    // rung helpers were the last double casts of this shape.
    // 41: the centred-rectangle fillet helper reads a sketch constraint
    // through a loose record in `utils/yamlMutations/sketchFillet.ts`, the
    // same boundary read its sibling helpers spend.
    // 40: the full-side fillet work replaced that loose-record read in
    // `resolveField` with the constraint's typed fields, removing the
    // double cast it spent.
    baseline: 40,
  },
  {
    // 362 after the mutation catalog's family filter stopped constraining a
    // generic to Record<string, unknown>; the filter now yields a typed partial
    // family map. The earlier 363 baseline also recorded the batch B inline adds: featureDefs'
    // generic mergeInlineFields and setFeatureField take the definition object
    // and name the write bag (FieldBag) once instead of spelling a loose record
    // per call. Same boundary looseness, one token fewer. The array and circular
    // array leaves folded into one pattern leaf: its dispatch record, the body
    // subject and the shared patternSubject accessor keep the three removed
    // array records' total, so the baseline stayed 363 until this change.
    // 362: the face-projection work needed no loose record -- `authoredHashOf`
    // narrows a sketch by `kind` and the headless freeze names the response's
    // own `BuildResponse['result']` type.
    // 363: patternSplit keeps one `Dict` alias for the payload it rewrites; the
    // new-kind rows themselves narrow by `kind`. (The version-9 fold's raw
    // retired `pattern` row moved to part-core in phase 2.)
    // 365: the linear pattern's axis-sense resolver reads the face's repo
    // payload (query result by name: type, axis, indices) through one alias,
    // because a face query resolves to a different payload per surface kind.
    // 369: the instance pattern's three new kernel modules (pickTarget,
    // sketchPointSites, instancePattern) each spell one `Dict` alias for the
    // heterogeneous pick/sketch payload they read from the repository, and the
    // shared drill-site wording names that same bag. The union rows themselves
    // are narrowed by `kind`; these records are the repository boundary, the
    // same allowance the other leaf leaves already spend.
    // 367: two changes each dropped one record. The origin link removal took
    // the provenance read in `workspace/originResolver.ts` (deleted); the
    // instance pattern's one-target-list work removed the drive's two-form
    // value rule, whose helper read the pair as a raw record, so the boundary
    // now checks the list's refs alone.
    // 368: the measurement registry, the origin link and the instance pattern's
    // two-form value rule each took one away (367); the wrap leaf's one `Dict`
    // alias for its sub-definition and the repository payloads it reads, as the
    // revolve leaf it is modelled on, brings it back to 368. Kernel-pairs keeps
    // the count where it is: its one loose record is the named `PartSolveSpec`
    // alias in kernel/solveLocally.ts, and the HUD's solve map is typed through
    // `MeasureContext` instead of a second record.
    // 366: the variable scope typed `solveVariable`'s input as `VariableSolveInput`
    // and its sub-def read, replacing two raw-record reads with the shipped shape.
    // 365: the move-face slab/sequential route was deleted; its `Dict` alias was
    // the one raw record the direct-only leaf no longer needs.
    // 360: the builder's mesh-reuse helpers moved to kernel/builderMeshReuse.ts
    // behind a named `MeshRecord` alias.
    // 359: the solve wire typed `bodies`/`pick_bodies` as `Partial<PartResult>`
    // to carry `mesh_rev`, replacing one raw record. 360: the sketch-extend
    // query helper takes its payload as one record across both queries.
    // 357: the build bench's label helpers take a `BenchFeature` shape instead
    // of raw records, so the bench adds no loose record to the count.
    // 372: the sheet-metal End leaf and the flat-DXF path add loose records; the
    // each for the sub-definition and leaf-result bags they read (the same
    // allowance every other leaf spends), and the schema/select additions add
    // their own row. The sheet's model, flat and role tables are typed.
    // 369: the edge flange's leaf keeps one `Dict` alias for the raw feature
    // record the dispatcher hands every leaf, the same allowance its sibling
    // sheet leaves spend. The flange's own parameters and result are typed.
    // 380: the DVP1 projection codec, its source tables and the resolver read
    // the wire's per-body and per-anchor rows as loose records, the same
    // allowance the worker boundary spends; the minted queries stay strings.
    // 379: the drawing command payloads, the projection host and the
    // workspace's document-edge scan each keep one named `Dict` (or
    // `DocumentSpec`) alias instead of one record per parse, and the store's
    // edge scan states a path exactly once.
    // 377: the loose-import reference scan reuses one `DocumentSpec` alias for
    // its feature, instance and drawing-source reads.
    // 375: the feature admin adapter takes the plane definition as the typed
    // `PlaneDefInput` instead of a loose record (the Rust reducer owns its
    // parse); the part mutation catalog reads the generated schema's branches
    // with one named shape.
    // 366: the axis resolvers' two new line helpers take the `Dict` alias the
    // file already carries instead of spelling their own loose record; the
    // public resolver signatures are unchanged.
    // 373: the assembly solve relay hands a part document as an object across
    // the worker boundary, so its two request slots name no loose record; the
    // drawing assembly spec reuses `BuildSpec`.
    // 368: the feature-definition reducers moved to part-core; the adapters in
    // featureDefs.ts hand one payload record to the bridge, so the reducers'
    // own field bags left with them.
    // 367: patternSplit.ts moved to testing/ (its production callers are Rust
    // now), so its `Dict` alias left the counted tree.
    // 363: builder validation (both the synchronous and stepped paths) shares
    // one helper and takes `BuildResponse['result']`/`BuildSpec` instead of
    // re-spelling loose records.
    // 360: workspace/store.ts and workspace/import.ts reuse docRefs'
    // `DocumentSpec` alias instead of each spelling their own loose record,
    // and the deleted fileIdsInSpec signature no longer spells one.
    // 362: the derive_part leaf keeps one `Dict` alias for the raw feature
    // record the dispatcher hands every leaf, the same allowance its sibling
    // leaves spend; the source/build boundary reads typed shapes instead.
    // 363: the centred-rectangle fillet helper reads one sketch constraint
    // through a loose record in `utils/yamlMutations/sketchFillet.ts`, the
    // same boundary read its sibling helpers spend.
    // 362: the full-side fillet work replaced that loose-record read in
    // `resolveField` with the constraint's typed fields.
    // 363: the shared point-ref rules moved into `kernel/features/shared/pointRefs.ts`,
    // which keeps one `Dict` alias for the feature rows its refusal helpers read,
    // the same repository-boundary allowance as the sibling pick-target modules.
    // 360: the non-strict direction and axis query resolvers were deleted; each
    // spelled its own loose `partStore` record.
    // 359: the live bridge's shared JsonObject alias covers all its new live
    // records and replaced two loose records in drive/mcpServer.ts, one fewer
    // than the alias definition itself.
    token: 'Record<string, unknown>',
    baseline: 359,
  },
]

function sourceFiles(): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = resolve(dir, name)
      if (statSync(full).isDirectory()) {
        if (name === '__tests__' || name === 'testing') continue
        walk(full)
        continue
      }
      if (!/\.(ts|tsx)$/.test(name)) continue
      if (/\.test\.(ts|tsx)$/.test(name)) continue
      if (name.endsWith('.d.ts')) continue
      out.push(full)
    }
  }
  walk(SRC_DIR)
  return out
}

// Mirrors noBackend.test.ts's stripper: block and line comments go, while a `//`
// that is not a comment (inside a string literal, or the scheme separator in a
// URL) is kept so a real line of code cannot be truncated.
function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map(line => {
      const i = line.indexOf('//')
      if (i < 0) return line
      const before = line.slice(0, i)
      if (before.endsWith(':')) return line  // https:// and friends
      const quotes = (before.match(/(?<!\\)['"`]/g) ?? []).length
      if (quotes % 2 === 1) return line  // inside a string literal
      return before
    })
    .join('\n')
}

function countOccurrences(text: string, token: string): number {
  let count = 0
  let at = text.indexOf(token)
  while (at >= 0) {
    count += 1
    at = text.indexOf(token, at + token.length)
  }
  return count
}

function countToken(token: string): Map<string, number> {
  const perFile = new Map<string, number>()
  for (const full of sourceFiles()) {
    const count = countOccurrences(stripComments(readFileSync(full, 'utf8')), token)
    if (count > 0) perFile.set(relative(SRC_DIR, full).split(sep).join('/'), count)
  }
  return perFile
}

describe('feature-union ratchet', () => {
  it('scans a non-empty source tree', () => {
    // Guards the guard: a broken walk would report a clean tree forever.
    expect(sourceFiles().length).toBeGreaterThan(150)
  })

  it.each(RATCHETS)('$token occurrences match the baseline', ({ token, baseline }) => {
    const perFile = countToken(token)
    const total = [...perFile.values()].reduce((sum, n) => sum + n, 0)
    const detail = [...perFile.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([file, n]) => `  ${n} ${file}`)
      .join('\n')
    expect(
      total,
      `The ${token} count moved from ${baseline} to ${total}:\n${detail}\n\n` +
        `Feature shapes narrow by kind now; a loose record or a double cast is ` +
        `the old erasure growing back. If this change legitimately lowered the ` +
        `count, lower its baseline in this file to ${total}; if it raised it, ` +
        `the change is the regression this test exists for.`,
    ).toBe(baseline)
  })

  // The acceptance bar for the union work, pinned where it cannot drift: the
  // dispatch table replaced its `as unknown as` entry adapters with the mapped
  // type above, and nothing in that module may reintroduce one.
  it('solver dispatch carries no erased double cast', () => {
    const source = stripComments(readFileSync(resolve(SRC_DIR, 'kernel', 'solverRegistry.ts'), 'utf8'))
    expect(source).not.toContain('as unknown as')
  })
})
